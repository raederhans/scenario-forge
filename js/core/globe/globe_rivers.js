import { yieldToBackground } from "../background_yield.js";
import { createRegionalLineClip } from "../renderer/regional_backdrop.js";
import { getScenarioRegion } from "../scenario/scenario_region.js";
import {
  getRiverVisibilityProfile, getRiverZoomStyleFactors, RIVER_MIN_ZOOM,
} from "../renderer/river_layer_render_owner.js";
import { getAtlantropaGeography, hasAtlantropaLayers, loadAtlantropaGeography } from "../scenario/tno_layers.js";
import { appendEstuaries } from "./globe_estuaries.js";
import { readStroke } from "./globe_line_layers.js";

const detailPacks = new WeakMap();
const memberCuts = new WeakMap();

function regionalClip(state, region) {
  // Same member collection as the flat-map clip. Retain only the resulting
  // runs for repeat bakes. The packed polygon and edge index are short-lived.
  const land = state.landData;
  if (!land?.features?.length) return null;
  let cache = memberCuts.get(land);
  const revision = state.contextLayerRevision;
  if (!cache || cache.region !== region || cache.revision !== revision || cache.members !== land.features) {
    cache = { region, revision, members: land.features, paths: new WeakMap() };
    memberCuts.set(land, cache);
  }
  let clip;
  return path => {
    if (!cache.paths.has(path)) {
      if (clip === undefined) clip = createRegionalLineClip(land, { bounds: region.bounds });
      cache.paths.set(path, clip?.(path) || []);
    }
    return cache.paths.get(path);
  };
}

// Only the worldwide pack includes the three basins. A project subset may
// preserve the original numeric ids while deliberately omitting other rivers.
function hasGlobalCoverage(features) {
  const names = new Set(features.map(f => f.properties?.name_en));
  return names.has("Amazon") && names.has("Nile") && names.has("Yangtze");
}

// The startup decode can precede the layer resolver. Check provenance against
// the topology itself rather than treating every missing classification as a
// request to replace an imported or deliberately empty collection.
function topologySource(state, collection) {
  const selected = state.contextLayerSourceByName?.rivers;
  const primary = state.topologyPrimary || state.topology;
  for (const [name, topology] of [["primary", primary], ["detail", state.topologyDetail]]) {
    if (selected && selected !== name) continue;
    const items = topology?.objects?.rivers?.geometries;
    if (!items?.length || items.length !== collection.features.length) continue;
    if (items.every((item, i) => {
      const f = collection.features[i];
      return item.properties === f.properties || (item.id != null && item.id === f.id
        && item.properties?.name === f.properties?.name);
    })) return name;
  }
  return null;
}

async function riverSource(state, signal) {
  const external = state.contextLayerExternalDataByName?.rivers;
  const selected = state.riversData ?? external;
  if (!state.showRivers || !selected?.features?.length) return null;
  const topology = selected !== external && topologySource(state, selected);
  if (!topology) {
    const global = selected === external && hasGlobalCoverage(selected.features)
      && selected.features.every(f => /^river_\d+$/.test(f.properties?.id));
    return { features: selected.features, layer: global ? "external" : "custom" };
  }
  const classified = selected.features.some(f => getRiverVisibilityProfile(f).classKind !== "unknown");
  const global = hasGlobalCoverage(selected.features);
  const original = { features: selected.features, layer: global ? topology : "custom" };
  if (classified && !global) return original;
  // The normal deferred loader skips any layer present in the topology.
  // The overview topology snaps thousands of bends to the same grid and an
  // older variant contains only id/name. Use the unsimplified linework for
  // both views, without replacing the flat editor's layer or revision.
  let pack = external;
  if (!pack) {
    if (!detailPacks.has(selected)) {
      const { loadContextLayerPack } = await import("../data_loader/context_pack_loader.js");
      signal?.throwIfAborted();
      if (!detailPacks.has(selected)) detailPacks.set(selected, loadContextLayerPack("rivers", globalThis.d3));
    }
    pack = await detailPacks.get(selected);
    if (!pack) detailPacks.delete(selected);
  }
  if (!pack?.features?.length) return classified ? original : null;
  if (external && !hasGlobalCoverage(pack.features)) return classified ? original : { features: pack.features, layer: "custom" };
  return { features: pack.features, layer: classified ? "detail-pack" : "fallback" };
}

async function scenarioHydrology(state) {
  if (!hasAtlantropaLayers(state) || !state.atlantropaLayers.hydrology) return [];
  try {
    const data = getAtlantropaGeography(state) || await loadAtlantropaGeography();
    return data.features.filter(f => f.properties?.layer === "hydrology");
  } catch (error) {
    console.warn("[globe] Optional Atlantropa hydrology unavailable.", error);
    return [];
  }
}

function scenarioProfile(kind) {
  const canal = kind === "canal";
  return {
    classKind: canal ? "canal" : "river", scalerank: kind === "river" ? 4 : 7,
    widthFactor: kind === "river" ? 1.3 : 1.066, opacityFactor: 1, outlineFactor: 1, firstBucket: "low",
  };
}

function uniqueLineIndex() {
  const endpoints = new Map();
  return coordinates => {
    if (coordinates.length < 2) return false;
    const first = coordinates[0], last = coordinates.at(-1);
    const key = [first.join(","), last.join(",")].sort().join("/") + "/" + coordinates.length;
    const bucket = endpoints.get(key) || [];
    for (const other of bucket) {
      const forward = first[0] === other[0][0] && first[1] === other[0][1];
      if (coordinates.every(([x, y], i) => {
        const p = other[forward ? i : other.length - 1 - i];
        return x === p[0] && y === p[1];
      })) return false;
    }
    bucket.push(coordinates);
    endpoints.set(key, bucket);
    return true;
  };
}

export async function collectGlobeRivers(state, { signal, getDashPattern } = {}) {
  signal?.throwIfAborted();
  const config = state.styleConfig?.rivers || {};
  const style = readStroke(config, "#3b82f6", .88, .5);
  if (!style.width || !style.alpha) return null;
  const outline = readStroke({ color: config.outlineColor, width: config.outlineWidth }, "#e2efff", 1, .25);
  style.width = Math.min(4, style.width);
  style.outlineWidth = Math.min(3, outline.width);
  style.outlineColor = outline.color;
  style.dash = getDashPattern?.(config.dashStyle, style.width) || [];
  const [data, scenario] = await Promise.all([riverSource(state, signal), scenarioHydrology(state)]);
  signal?.throwIfAborted();
  if (!data && !scenario.length) return null;
  const region = getScenarioRegion(state.activeScenarioManifest);
  const clip = region && regionalClip(state, region);
  if (region && !clip) return null;
  const lines = [], lakes = [];
  const unique = uniqueLineIndex();
  let deadline = performance.now() + 6;
  let filtered = 0;
  for (const features of [data?.features || [], scenario]) {
    const designed = features === scenario;
    for (const feature of features) {
      if (performance.now() > deadline) {
        await yieldToBackground();
        signal?.throwIfAborted();
        deadline = performance.now() + 6;
      }
      const { properties: props = {}, geometry } = feature;
      if (designed && props.kind === "lake") {
        lakes.push(feature);
        continue;
      }
      const profile = designed ? scenarioProfile(props.kind) : getRiverVisibilityProfile(feature);
      const paths = geometry?.type === "LineString" ? [geometry.coordinates]
        : geometry?.type === "MultiLineString" ? geometry.coordinates : null;
      if (!profile.firstBucket || !paths?.length) {
        filtered++;
        continue;
      }
      const start = lines.length;
      for (const path of paths) {
        if (!path?.length) continue;
        for (const coordinates of clip ? clip(path) : [path]) {
          if (!unique(coordinates)) continue;
          lines.push({
            ...profile, minZoom: RIVER_MIN_ZOOM[profile.firstBucket], coordinates,
            id: String(props.id ?? feature.id ?? ""), name: props.name?.en ?? props.name ?? "",
            name_en: props.name_en ?? props.name?.en ?? "", source: designed ? "atlantropa" : data.layer,
          });
        }
      }
      if (start === lines.length) filtered++;
    }
  }
  if (!lines.length && !lakes.length) return null;
  const source = region ? "regional" : !data ? "atlantropa" : data.layer === "custom" ? "custom" : "global";
  const rivers = { source, layer: data?.layer, filtered, lines, lakes, style };
  return source === "global" ? appendEstuaries(rivers) : rivers;
}

// Resolve width and contrast at the active zoom, including main stems that
// first appeared several buckets ago. Keep the entire halo below all cores.
export function riverStrokes(rivers, zoom = 1) {
  if (!rivers?.lines?.length) return [];
  const { style } = rivers;
  const factors = getRiverZoomStyleFactors(zoom);
  const groups = new Map();
  for (const line of rivers.lines) {
    if (line.cartographic === false || line.minZoom > Math.max(1, zoom)) continue;
    const key = [line.minZoom, line.widthFactor, line.opacityFactor, line.outlineFactor].join("/");
    if (!groups.has(key)) groups.set(key, { line, coordinates: [] });
    groups.get(key).coordinates.push(line.coordinates);
  }
  const outlines = [], cores = [];
  for (const { line, coordinates } of groups.values()) {
    const stroke = {
      geometry: { type: "MultiLineString", coordinates },
      ...(line.minZoom > 1 ? { minZoom: line.minZoom } : {}),
      ...(style.dash.length ? { dash: style.dash } : {}),
    };
    const width = style.width * line.widthFactor * factors.coreWidthFactor;
    const alpha = style.alpha * line.opacityFactor;
    const outline = style.outlineWidth * line.outlineFactor * factors.outlineWidthFactor;
    if (outline > 0) outlines.push({
      ...stroke, color: style.outlineColor, width: width + 2 * outline, alpha: alpha * factors.outlineAlphaFactor,
    });
    cores.push({ ...stroke, color: style.color, width, alpha: alpha * factors.coreAlphaFactor });
  }
  return [...outlines, ...cores];
}
