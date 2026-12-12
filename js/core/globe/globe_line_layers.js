import { isRegionalScenario } from "../scenario/scenario_region.js";
import {
  getRiverVisibilityProfile, getRiverZoomStyleFactors, RIVER_MIN_ZOOM,
} from "../renderer/river_layer_render_owner.js";

function finiteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safeColor(value, fallback) {
  return globalThis.d3?.color?.(value) ? value : fallback;
}

export function readStroke(style, color, alpha, width = 1.2) {
  return {
    color: safeColor(style?.color, color),
    width: Math.max(0, finiteNumber(style?.width, width)),
    alpha: Math.max(0, Math.min(1, finiteNumber(style?.opacity, alpha))),
  };
}

// Meshes from the editor and boundaries found from geographic rings use the
// same buckets. Combine countries with the same stroke into one canvas path.
export function createGlobeSubdivisions(state, getInternalBorderStrokeColor) {
  const parent = readStroke(state.styleConfig?.parentBorders, "#4b5563", 0.85, 1.1);
  const internal = readStroke(state.styleConfig?.internalBorders, "#cccccc", 1, 0.5);
  const parentCountries = state.parentBorderEnabledByCountry || {};
  const parents = state.parentBordersVisible !== false && parent.alpha > 0 && parent.width > 0
    && Object.values(parentCountries).some(Boolean);
  const internals = internal.alpha > 0 && internal.width > 0;
  const enabled = (parents || internals) && state.mapSemanticMode !== "blank"
    && !!state.activeScenarioId && state.activeScenarioId !== "blank_base";
  const countries = new Map();
  const layers = { parent: new Map(), province: new Map(), local: new Map() };

  function bucket(kind, color, width, alpha, minZoom) {
    if (!layers[kind].has(color)) {
      layers[kind].set(color, {
        geometry: { type: "MultiLineString", coordinates: [] },
        color, width, alpha, ...(minZoom ? { minZoom } : {}),
      });
    }
    return layers[kind].get(color).geometry.coordinates;
  }

  function forCountry(code) {
    if (!enabled || !code) return null;
    if (!countries.has(code)) {
      const targets = {};
      if (parents && parentCountries[code]) {
        targets.parent = bucket("parent", parent.color, parent.width * 0.95, parent.alpha * 0.6);
      }
      if (internals) {
        const color = getInternalBorderStrokeColor?.(code, internal.color) || internal.color;
        // A province can be seen on the overview. Reserve the denser local
        // mesh for the detail texture, as in the editor's close zoom pass.
        targets.province = bucket("province", color, internal.width * 1.1, internal.alpha * 0.34);
        targets.local = bucket("local", color, internal.width * 0.75, internal.alpha * 0.2, 2);
      }
      countries.set(code, targets);
    }
    return countries.get(code);
  }

  async function addClassified(classification, collect) {
    for (const kind of Object.keys(layers)) {
      for (const [code, mesh] of classification[kind] || []) {
        const target = forCountry(code)?.[kind];
        if (!target) continue;
        const lines = await collect([mesh]);
        for (const line of lines) target.push(line);
      }
    }
  }

  function strokes() {
    return Object.values(layers).flatMap(layer => [...layer.values()])
      .filter(stroke => stroke.geometry.coordinates.length);
  }
  return { enabled, forCountry, addClassified, strokes };
}

export async function collectGlobeRivers(state, { getDashPattern, collect, checkSlice }) {
  // Regional maps require a member polygon clip; the global river collection
  // alone would draw across their ocean-only backdrop.
  if (!state.showRivers || isRegionalScenario(state.activeScenarioManifest)) return [];
  const features = state.riversData?.features || state.contextLayerExternalDataByName?.rivers?.features;
  if (!features?.length) return [];
  const style = state.styleConfig?.rivers || {};
  const core = readStroke(style, "#3b82f6", 0.88, 0.5);
  if (!core.width || !core.alpha) return [];
  const halo = safeColor(style.outlineColor, "#e2efff");
  const haloWidth = Math.min(3, Math.max(0, finiteNumber(style.outlineWidth, 0.25)));
  const dash = getDashPattern?.(style.dashStyle, core.width);
  const groups = new Map();
  for (let i = 0; i < features.length; i++) {
    if ((i & 255) === 0) await checkSlice();
    const feature = features[i];
    const profile = getRiverVisibilityProfile(feature);
    if (!profile.firstBucket || !feature.geometry) continue;
    const key = [profile.firstBucket, profile.classKind, profile.widthFactor].join("/");
    if (!groups.has(key)) groups.set(key, { profile, meshes: [] });
    groups.get(key).meshes.push(feature.geometry);
  }
  const outlines = [], cores = [];
  for (const { profile, meshes } of groups.values()) {
    const coordinates = await collect(meshes);
    if (!coordinates.length) continue;
    const minZoom = RIVER_MIN_ZOOM[profile.firstBucket];
    const zoom = getRiverZoomStyleFactors(minZoom);
    const line = {
      geometry: { type: "MultiLineString", coordinates },
      ...(minZoom > 1 ? { minZoom } : {}),
      ...(dash?.length ? { dash } : {}),
    };
    const width = Math.min(core.width, 4) * profile.widthFactor * zoom.coreWidthFactor;
    const alpha = core.alpha * profile.opacityFactor;
    const outline = haloWidth * profile.outlineFactor * zoom.outlineWidthFactor;
    if (outline > 0) outlines.push({
      ...line, color: halo, width: width + 2 * outline, alpha: alpha * zoom.outlineAlphaFactor,
    });
    cores.push({ ...line, color: core.color, width, alpha: alpha * zoom.coreAlphaFactor });
  }
  return [...outlines, ...cores];
}
