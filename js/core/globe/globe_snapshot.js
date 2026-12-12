import { yieldToBackground } from "../background_yield.js";
import { getMapDataBoundary } from "../map_data_boundary.js";
import { BLANK_OWNERLESS_FEATURE_FILL_COLOR } from "../renderer/color_resolution_strategy.js";
import { PHYSICAL_ATLAS_DETAIL_LAYER } from "../renderer/physical_atlas_lod_policy.js";
import { getScenarioRegion } from "../scenario/scenario_region.js";
import { collectGlobeBorders } from "./globe_borders.js";
import { createGlobePhysicalLayer } from "./globe_physical.js";
import { collectGlobeCountryLabels } from "./globe_country_labels.js";
import { collectGlobeCities } from "./globe_cities.js";
import { collectGlobeTransport, ensureGlobeTransport } from "./globe_transport.js";

function layerFeatures(payloads) {
  return payloads?.length ? payloads.flatMap((payload) => payload.features) : undefined;
}

function captureAnnotations(state, helpers, countries, cities, points) {
  const language = state.currentLanguage || "en";
  const mapLabels = state.annotationView?.showMapLabels === false ? [] : (state.mapLabels || []);
  const colors = new Map();
  const manual = mapLabels.map(label => {
    if (!label.countryCode) return { ...label };
    colors.set(label.countryCode, helpers.getCountryLabelColors?.(label.countryCode));
    const fallbackName = helpers.getCountryName?.(label.countryCode, label.fallbackName) || label.fallbackName;
    return { ...label, fallbackName };
  });
  const titles = [...manual.map(item => item.text || item.fallbackName || ""), ...countries.map(item => item.label)];
  if (titles.length) helpers.labelsRuntime?.requestChineseTextGlyphs?.(titles.filter(text => /\p{Script=Han}/u.test(text)));
  return {
    countries, cities, points, colors, mapLabels: manual, currentLanguage: language,
    showCityPoints: !!state.showCityPoints,
    styleConfig: {
      cityPoints: { ...state.styleConfig?.cityPoints },
      countryLabels: { ...state.styleConfig?.countryLabels },
    },
  };
}

async function loadVisibleLayers(state) {
  if (!state.ensureContextLayerDataFn) return;
  const layers = [];
  if (state.showRivers && !state.riversData?.features && !getScenarioRegion(state.activeScenarioManifest)) {
    layers.push("rivers");
  }
  const physical = state.styleConfig?.physical;
  if (state.showPhysical && physical?.mode !== "contours_only" && physical?.opacity > 0) {
    if (physical.atlasOpacity > 0) layers.push(PHYSICAL_ATLAS_DETAIL_LAYER);
    if (physical.hillshadeOpacity > 0) layers.push("physical_hillshade");
  }
  const missing = layers.filter(key => !state.contextLayerExternalDataByName?.[key]?.features);
  if (missing.length) await state.ensureContextLayerDataFn(missing, { reason: "globe-preview", renderNow: false });
}

// Chunk promotion can leave the editor holding only a viewport. Read the
// navigation bases without promoting them or replacing the editor's selection.
async function loadSources(state, helpers) {
  const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
  if (!state.activeScenarioManifest?.detail_chunk_manifest_url && !bundle?.chunkRegistry?.byLayer?.political?.length) {
    return { land: (state.landDataFull || state.landData)?.features };
  }
  const layers = ["political", "water", "scenario_atlantropa"];
  const sources = await helpers.ensureNavigationSources(layers);
  return {
    land: layerFeatures(sources?.political),
    water: layerFeatures(sources?.water),
    atlantropa: layerFeatures(sources?.scenario_atlantropa),
  };
}

function waterEntry(feature, helpers) {
  const { opacity } = helpers.getWaterRegionDefaultStyle(feature);
  if (!(opacity > 0)) return null;
  const geometries = helpers.collectSafeWaterRegionGeometryParts(feature)
    .map((part) => part.type === "Feature" ? part.geometry : part);
  if (!geometries.length) return null;
  const id = helpers.getFeatureId(feature);
  return {
    feature: { type: "Feature", geometry: { type: "GeometryCollection", geometries } },
    fillColor: helpers.getWaterRegionColor(id, feature),
    oceanSurface: helpers.useGlobeOceanSurface?.(feature, id),
    alpha: opacity,
  };
}

export async function collectGlobeSnapshot(state, helpers, { signal } = {}) {
  const { activeScenarioId, sceneGeneration } = state;
  function checkScene() {
    signal?.throwIfAborted();
    if (state.bootBlocking || state.startupReadonly || state.scenarioApplyInFlight || state.activeScenarioId !== activeScenarioId
      || state.sceneGeneration !== sceneGeneration) throw new Error("Globe scene is unavailable or changed.");
  }
  checkScene();
  const center = helpers.captureProjectView()?.center;
  const oceanColor = helpers.getOceanBaseFillColor();
  const [sources, bathymetry] = await Promise.all([
    loadSources(state, helpers),
    helpers.getGlobeBathymetry?.(oceanColor),
    loadVisibleLayers(state),
    ensureGlobeTransport(state, { signal }),
  ]);
  checkScene();
  if (!sources.land?.length) throw new Error("Missing complete globe source.");
  const atlantropa = helpers.getEffectiveAtlantropaFeatures(sources.atlantropa);
  const land = [];
  let sliceStart = performance.now();
  async function pause() {
    await yieldToBackground();
    checkScene();
    sliceStart = performance.now();
  }
  const drawn = new Set();
  const blank = state.mapSemanticMode === "blank";
  const reference = getMapDataBoundary(state).reference;
  let neutralizedShell = false;
  const additional = [...atlantropa.land, ...atlantropa.shoal, ...atlantropa.relief];
  for (const feature of sources.land.concat(additional)) {
    if (performance.now() - sliceStart >= 6) await pause();
    const id = helpers.getFeatureId(feature);
    if (!feature?.geometry || (id && drawn.has(id))) continue;
    // A hidden territorial claim still has a physical Antarctic land surface.
    const neutralIce = !blank && helpers.isAntarcticSectorFeature(feature, id);
    if (!neutralIce && helpers.shouldExcludePoliticalVisualFeature(feature, id)) continue;
    // Auto-assigned gap fillers can inherit neighboring national colors even
    // on an empty map. Only explicit paint or scenario assignments belong here.
    const shell = helpers.isScenarioShellFeature(feature, id);
    const neutralShell = blank && shell
      && !state.visualOverrides?.[id] && !reference.getScenarioGroupCode(id);
    neutralizedShell ||= neutralShell;
    drawn.add(id);
    const selectable = !neutralIce && !shell && helpers.isSelectable?.(feature, id) !== false;
    land.push({
      id, feature, stroke: true,
      borders: !neutralIce && !shell,
      selectable,
      paintGroupCode: selectable ? helpers.getDisplayOwnerCode?.(feature, id) : undefined,
      landFallback: helpers.landFill,
      fillColor: neutralShell ? BLANK_OWNERLESS_FEATURE_FILL_COLOR
        : neutralIce ? helpers.landFill : helpers.getResolvedFeatureColor(feature, id) || helpers.landFill,
      borderKey: neutralIce || blank ? "" : helpers.resolveBorderIdentity(id, feature),
    });
  }
  if (!land.length) throw new Error("Empty globe scene.");
  const entries = helpers.orderPoliticalShellUnderlayFirst(land);
  const landCount = entries.length;
  await pause();
  const { classification, coastMesh } = helpers.getReadyContours();
  const [borders, countries, cities, transport] = await Promise.all([
    collectGlobeBorders(state, entries, {
      signal, coastMesh, classification: neutralizedShell ? null : classification,
      resolveClassifiedBorderFeature: helpers.resolveClassifiedBorderFeature,
      getInternalBorderStrokeColor: helpers.getInternalBorderStrokeColor,
      getDashPattern: helpers.getDashPattern,
    }),
    helpers.getGlobeCountrySource ? collectGlobeCountryLabels(state, helpers, entries, { signal }) : [],
    collectGlobeCities(state, helpers, { signal }),
    collectGlobeTransport(state, helpers, { signal }),
  ]);
  checkScene();
  const annotations = captureAnnotations(state, helpers, countries, cities, transport.points);

  const lakeIds = new Set((state.contextLayerExternalDataByName?.lakes?.features || []).map(helpers.getFeatureId));
  for (const feature of helpers.getEffectiveWaterRegionFeatures(atlantropa, sources.water)) {
    if (performance.now() - sliceStart >= 6) await pause();
    if ((!state.showWaterRegions && !lakeIds.has(helpers.getFeatureId(feature))) || !helpers.isWaterRegionRenderable(feature)) continue;
    const entry = waterEntry(feature, helpers);
    if (entry) entries.push(entry);
  }
  checkScene();
  return {
    oceanColor, entries, borders, center, bathymetry, landCount, annotations, transport: transport.strokes,
    drawPhysical: createGlobePhysicalLayer(state, helpers),
    regional: !!getScenarioRegion(state.activeScenarioManifest),
    scenarioName: state.activeScenarioManifest?.display_name || activeScenarioId,
  };
}
