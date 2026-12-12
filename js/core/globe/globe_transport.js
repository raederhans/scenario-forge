import { yieldToBackground } from "../background_yield.js";
import { hidesRegionalBackdrop } from "../scenario/scenario_region.js";
import { normalizeTransportOverviewStyleConfig } from "../state_defaults.js";
import { getEraRailNetwork } from "../transport_corridors.js";
import {
  getCompleteCoverageIsoSetForFamily, isGlobalLineFeatureCoveredByCompletePack,
} from "../transport_country_coverage.js";
import {
  getTransportCapabilityDefaultOverviewConfig, resolveTransportOverviewLineStrategy,
  resolveTransportOverviewPointStrategy,
} from "../transport_capability_registry.js";
import {
  getDrawnTransportPacks, getIncludedTransportOverviewLineClass, getTransportOverviewPointImportanceRank,
  getTransportPointMatchKeys, shouldIncludeTransportOverviewPointFeature,
} from "../transport_overview_visibility_policy.js";
import {
  activeScenarioHasEraRailways, eraRailwaysReplaceModernRail, resolveTransportScenarioProfile, TRANSPORT_DISPLAY,
} from "../transport_scenario_profile.js";
import {
  getTransportFacilityEntryStableSortKey, getTransportOverviewAirportLabelText, getTransportOverviewPortLabelText,
} from "../renderer/transport_facility_display_policy.js";
import { buildTransportFacilityVisualStyle } from "../renderer/transport_overview_style_policy.js";
import { buildTransportOverviewLineStrokeSpecs } from "../renderer/transport_line_label_policy.js";

// Each bake draws just one tier. The middle of a tier sets the length filter
// and stroke weight, independent of the flat editor's last camera position.
const TIERS = [
  { minZoom: 1, maxZoom: 1.65, scale: 1 },
  { minZoom: 1.65, maxZoom: 4.1, scale: 2.5 },
  { minZoom: 4.1, maxZoom: Infinity, scale: 4.6 },
];
const REFERENCE_RADIUS = 400;

function visible(state) {
  return state.showTransport && !hidesRegionalBackdrop(state.activeScenarioManifest);
}

function globalLayer(state, key) {
  return state[key + "Data"] ?? state.contextLayerExternalDataByName?.[key];
}

export async function ensureGlobeTransport(state, { signal } = {}) {
  signal?.throwIfAborted();
  if (!visible(state)) return;
  const { activeScenarioId, sceneGeneration } = state;
  const pending = [];
  const missing = [];
  const load = (keys) => state.ensureContextLayerDataFn?.(keys, { reason: "globe-preview", renderNow: false });
  if (state.showAirports && !globalLayer(state, "airports")?.features) missing.push("airports");
  if (state.showPorts && !globalLayer(state, "ports")?.features) missing.push("ports");
  if (state.showRoad && !globalLayer(state, "roads")?.features) missing.push("roads");
  if (missing.length) pending.push(Promise.resolve().then(() => load(missing)));

  // Let the existing loaders join in-flight requests. Never fetch full country
  // packs or modern station catalogs for a world preview.
  async function rail() {
    if (state.showEraRailways && !state.scenarioEraRailwaysData && activeScenarioHasEraRailways(state)) {
      const { ensureActiveScenarioOptionalLayerLoaded } = await import("../scenario/scenario_resources.js");
      if (signal?.aborted || activeScenarioId !== state.activeScenarioId || sceneGeneration !== state.sceneGeneration) return;
      await ensureActiveScenarioOptionalLayerLoaded("erarailways", { renderNow: false });
    }
    if (signal?.aborted || activeScenarioId !== state.activeScenarioId || sceneGeneration !== state.sceneGeneration) return;
    if (state.showRail && !eraRailwaysReplaceModernRail(state) && !globalLayer(state, "railways")?.features) {
      await load(["railways"]);
    }
  }
  pending.push(rail());
  const results = await Promise.allSettled(pending);
  signal?.throwIfAborted();
  for (const result of results) {
    if (result.status === "rejected") console.warn("[globe] Optional transport data unavailable.", result.reason);
  }
}

function sourcesFor(state, family, key, era) {
  if (era) return [{ data: era.lines }];
  const packs = getDrawnTransportPacks(state, family).filter(pack => pack.collectionsByLayer?.[key]?.features?.length);
  return [
    ...packs.map(pack => ({ data: pack.collectionsByLayer[key], local: true })),
    { data: globalLayer(state, key), covered: getCompleteCoverageIsoSetForFamily(packs, family) },
  ];
}

function lengthRadians(lines) {
  let length = 0;
  const rad = Math.PI / 180;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i], [u, v] = line[i - 1];
      const dx = ((x - u + 540) % 360 - 180) * Math.cos((y + v) * rad / 2);
      length += Math.hypot(dx, y - v) * rad;
    }
  }
  return length;
}

async function collectLines(state, family, config, era, profile, signal) {
  if (!(config.opacity > 0)) return [];
  const defaults = getTransportCapabilityDefaultOverviewConfig(family);
  const widthFactor = 1 + (config.visualStrength - defaults.visualStrength) * .6;
  const tiers = TIERS.map(tier => ({
    ...tier, groups: new Map(), strategy: resolveTransportOverviewLineStrategy(family, config, { scale: tier.scale, profile }),
  }));
  const sources = sourcesFor(state, family, family === "rail" ? "railways" : "roads", era);
  let deadline = performance.now() + 6;
  for (const { data, covered, local } of sources) {
    for (const feature of data?.features || []) {
      if (performance.now() > deadline) {
        await yieldToBackground();
        signal?.throwIfAborted();
        deadline = performance.now() + 6;
      }
      const geometry = feature.geometry;
      const lines = geometry?.type === "LineString" ? [geometry.coordinates]
        : geometry?.type === "MultiLineString" ? geometry.coordinates : null;
      if (!lines?.length) continue;
      let length = feature.corridor?.radians;
      const props = feature.properties || {};
      for (const { scale, strategy, groups } of tiers) {
        const inDetail = strategy.scaleTier === "local";
        if (local && !inDetail) continue;
        const lineClass = era ? props.class : getIncludedTransportOverviewLineClass(family, feature, strategy);
        if (!lineClass) continue;
        const connector = era && props.hubConnector;
        if (era && !connector && props.level < strategy.display.eraLevel) continue;
        if (inDetail && covered?.size && lineClass !== "mainline" && isGlobalLineFeatureCoveredByCompletePack(feature, covered)) continue;
        const style = strategy.styles[lineClass] || (era && strategy.styles.mainline);
        if (!style) continue;
        if (!era) {
          length ??= lengthRadians(lines);
          if (length * REFERENCE_RADIUS * scale < style.length) continue;
        }
        const key = lineClass + (connector ? "-connector" : "");
        if (!groups.has(key)) groups.set(key, { lineClass, connector, style, coordinates: [] });
        const target = groups.get(key).coordinates;
        for (const line of lines) if (line?.length >= 2) target.push(line);
      }
    }
  }
  const strokes = [];
  for (const { strategy, scale, minZoom, maxZoom, groups } of tiers) {
    // Invert the baker's screen-space scale so dashes and casings retain the
    // same visual hierarchy as the editor when a finer tier replaces a line.
    const unit = 4096 / (2 * Math.PI * REFERENCE_RADIUS * Math.pow(scale, .45));
    const casing = [], core = [];
    for (const { lineClass, connector, style, coordinates } of groups.values()) {
      if (!coordinates.length) continue;
      const geometry = { type: "MultiLineString", coordinates };
      const specs = buildTransportOverviewLineStrokeSpecs({
        family, lineClass, hubConnector: connector, color: config.primaryColor,
        width: style.width * widthFactor, opacity: Math.min(1, style.opacity * config.opacity / defaults.opacity),
      }, { strategy, k: 1 });
      specs.forEach((spec, index) => {
        const group = index === specs.length - 1 ? core : casing;
        // A bright casing can overwhelm borders and text on dense rail networks.
        group.push({ geometry, minZoom, maxZoom, color: spec.strokeStyle, alpha: spec.opacity * (group === casing ? .55 : .86),
          width: spec.lineWidth * unit, dash: spec.dash.map(value => value * unit) });
      });
    }
    strokes.push(...casing, ...core);
  }
  return strokes;
}

function collectFacilities(state, family, config, profile, points) {
  if (!(config.opacity > 0)) return;
  const defaults = getTransportCapabilityDefaultOverviewConfig(family);
  const visual = buildTransportFacilityVisualStyle(config.primaryColor, config.visualStrength);
  const airport = family === "airport";
  const getLabel = airport ? getTransportOverviewAirportLabelText : getTransportOverviewPortLabelText;
  const tiers = TIERS.map(({ minZoom, scale }) => ({
    minZoom, strategy: resolveTransportOverviewPointStrategy(family, config, { scale, profile }),
  }));
  const seen = new Set();
  for (const { data } of sourcesFor(state, family, airport ? "airports" : "ports")) {
    for (const feature of data?.features || []) {
      if (feature.geometry?.type !== "Point") continue;
      const coordinates = feature.geometry.coordinates;
      if (!Number.isFinite(coordinates?.[0]) || !Number.isFinite(coordinates[1])) continue;
      const tier = tiers.find(t => shouldIncludeTransportOverviewPointFeature(feature, t.strategy));
      if (!tier) continue;
      const props = feature.properties || {};
      const keys = getTransportPointMatchKeys(family, props, coordinates);
      const id = family + ":" + getTransportFacilityEntryStableSortKey(feature, props, coordinates);
      if (seen.has(id) || keys.some(key => seen.has(key))) continue;
      seen.add(id);
      for (const key of keys) seen.add(key);
      const priority = getTransportOverviewPointImportanceRank(feature);
      const labelMinZoom = Math.max(1.65, tier.minZoom);
      const label = tiers.at(-1).strategy.labelsEnabled
        ? getLabel(props, config.labelMode, { profile, importanceRank: priority, labelSize: config.labelSize, scale: labelMinZoom }) : "";
      points.push({ id, kind: family, coordinates, priority, minZoom: tier.minZoom,
        radius: tier.strategy.radius * (1 + .5 * (config.visualStrength - defaults.visualStrength)),
        alpha: Math.min(1, tier.strategy.opacity * config.opacity / defaults.opacity),
        color: visual.fillStyle, strokeColor: visual.strokeStyle, labelColor: visual.labelColor,
        label, labelMinZoom, labelSize: config.labelSize });
    }
  }
}

export async function collectGlobeTransport(state, helpers, { signal } = {}) {
  signal?.throwIfAborted();
  const strokes = [], points = [];
  if (!visible(state)) return { strokes, points };
  const config = normalizeTransportOverviewStyleConfig(state.styleConfig?.transportOverview);
  const profile = resolveTransportScenarioProfile(state.activeScenarioId);
  const era = eraRailwaysReplaceModernRail(state) && config.rail.opacity > 0
    ? getEraRailNetwork(state.scenarioEraRailwaysData) : null;
  if (state.showRoad) strokes.push(...await collectLines(state, "road", config.road, null, profile, signal));
  if (era || state.showRail) strokes.push(...await collectLines(state, "rail", config.rail, era, era ? "historical" : profile, signal));
  signal?.throwIfAborted();
  if (state.showAirports) collectFacilities(state, "airport", config.airport, profile, points);
  if (state.showPorts) collectFacilities(state, "port", config.port, profile, points);
  if (era) {
    const { radius, opacity } = TRANSPORT_DISPLAY.historical.regional.port;
    for (const station of era.stations.features) {
      const { coordinates } = station.geometry;
      const { importance_rank, hubDegree } = station.properties;
      points.push({ id: "rail:" + coordinates.join(","), coordinates, kind: "rail", label: "",
        minZoom: 1.65, priority: importance_rank + Math.min(hubDegree, 9) / 10,
        color: config.rail.primaryColor, radius: radius * .75, alpha: opacity });
    }
  }
  points.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return { strokes, points };
}
