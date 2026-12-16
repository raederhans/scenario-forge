import { yieldToBackground } from "../background_yield.js";
import { getPoliticalAggregateIds } from "../renderer/political_aggregate_tiers.js";
import { getMapDataBoundary } from "../map_data_boundary.js";
import { BLANK_OWNERLESS_FEATURE_FILL_COLOR } from "../renderer/color_resolution_strategy.js";
import { PHYSICAL_ATLAS_DETAIL_LAYER } from "../renderer/physical_atlas_lod_policy.js";
import { getScenarioRegion } from "../scenario/scenario_region.js";
import { getScenarioWaterYear, isLakeRegion, isLakeVisibleInScenarioYear } from "../renderer/effective_water_regions.js";
import { collectGlobeBorders } from "./globe_borders.js";
import { collectGlobeRivers } from "./globe_rivers.js";
import { associateGlobeLagoons, lakeViewId, lakeViewIds, loadGlobeLagoons } from "./globe_lakes.js";
import { connectRiverOutlets } from "./globe_river_outlets.js";
import { createGlobePhysicalLayer } from "./globe_physical.js";
import { collectGlobeCountryLabels } from "./globe_country_labels.js";
import { collectGlobeCities } from "./globe_cities.js";
import { globeMonuments, loadGlobeSettlements } from "./globe_settlements.js";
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

async function loadVisibleLayers(state, signal, lightweight) {
  if (!state.ensureContextLayerDataFn) return;
  const layers = ["lakes"];
  if (state.showRivers && !state.riversData?.features) {
    layers.push("rivers");
  }
  const physical = state.styleConfig?.physical;
  if (!lightweight && state.showPhysical && physical?.mode !== "contours_only" && physical?.opacity > 0) {
    if (physical.atlasOpacity > 0) layers.push(PHYSICAL_ATLAS_DETAIL_LAYER);
    if (physical.hillshadeOpacity > 0) layers.push("physical_hillshade");
  }
  const missing = layers.filter(key => !state.contextLayerExternalDataByName?.[key]?.features);
  if (missing.length) await state.ensureContextLayerDataFn(missing, { reason: "globe-preview", renderNow: false, signal });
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

function waterGeometry(feature, helpers) {
  const geometries = helpers.collectSafeWaterRegionGeometryParts(feature)
    .map((part) => part.type === "Feature" ? part.geometry : part);
  if (!geometries.length) return null;
  return { type: "Feature", geometry: { type: "GeometryCollection", geometries } };
}

function waterEntry(feature, geometry, id, inlandWater, helpers) {
  const { opacity } = helpers.getWaterRegionDefaultStyle(feature);
  if (!(opacity > 0)) return null;
  return {
    id,
    feature: geometry,
    fillColor: helpers.getWaterRegionColor(id, feature),
    oceanSurface: inlandWater ? false : helpers.useGlobeOceanSurface?.(feature, id),
    ...(inlandWater ? { inlandWater } : {}),
    alpha: opacity,
  };
}

export async function collectGlobeSnapshot(state, helpers, { signal, lightweight = false } = {}) {
  const { activeScenarioId, sceneGeneration } = state;
  function checkScene() {
    signal?.throwIfAborted();
    if (state.bootBlocking || state.startupReadonly || state.scenarioApplyInFlight || state.activeScenarioId !== activeScenarioId
      || state.sceneGeneration !== sceneGeneration) throw new Error("Globe scene is unavailable or changed.");
  }
  checkScene();
  const center = helpers.captureProjectView()?.center;
  const oceanColor = helpers.getOceanBaseFillColor();
  const [sources, bathymetry, lagoons] = await Promise.all([
    loadSources(state, helpers),
    lightweight ? null : helpers.getGlobeBathymetry?.(oceanColor),
    loadGlobeLagoons(state, signal),
    loadVisibleLayers(state, signal, lightweight),
    lightweight ? null : ensureGlobeTransport(state, { signal }),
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
  const aggregateIds = getPoliticalAggregateIds(sources.land);
  const support = [];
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
    const aggregate = aggregateIds.has(id);
    const selectable = !aggregate && !neutralIce && !shell && helpers.isSelectable?.(feature, id) !== false;
    (aggregate ? support : land).push({
      id, feature, stroke: true,
      borders: !aggregate && !neutralIce && !shell,
      selectable,
      paintGroupCode: selectable ? helpers.getDisplayOwnerCode?.(feature, id) : undefined,
      landFallback: helpers.landFill,
      fillColor: neutralShell ? BLANK_OWNERLESS_FEATURE_FILL_COLOR
        : neutralIce ? helpers.landFill : helpers.getResolvedFeatureColor(feature, id) || helpers.landFill,
      borderKey: neutralIce || blank ? "" : helpers.resolveBorderIdentity(id, feature),
    });
  }
  if (!land.length) throw new Error("Empty globe scene.");
  // Keep unmatched coastline coverage underneath the actual editing units.
  // An old project can have painted the support feature independently.
  const entries = helpers.orderPoliticalShellUnderlayFirst(land);
  if (support.length) entries.unshift(...support);
  const landCount = entries.length;
  await pause();
  const { classification, coastMesh } = helpers.getReadyContours();
  const [borders, countries, cities, transport, rivers] = await Promise.all([
    collectGlobeBorders(state, entries, {
      signal, coastMesh, classification: neutralizedShell ? null : classification,
      resolveClassifiedBorderFeature: helpers.resolveClassifiedBorderFeature,
      getInternalBorderStrokeColor: helpers.getInternalBorderStrokeColor,
    }),
    helpers.getGlobeCountrySource ? collectGlobeCountryLabels(state, helpers, entries, { signal }) : [],
    collectGlobeCities(state, helpers, { signal }),
    lightweight ? { points: [], strokes: [] } : collectGlobeTransport(state, helpers, { signal }),
    collectGlobeRivers(state, { signal, getDashPattern: helpers.getDashPattern }),
  ]);
  checkScene();
  const annotations = captureAnnotations(state, helpers, countries, cities, transport.points);

  const hiddenSurfaceWater = [];
  const inlandWaterEntries = [];
  const scenarioYear = getScenarioWaterYear(state);
  const lakeIds = new Set((state.contextLayerExternalDataByName?.lakes?.features || []).map(helpers.getFeatureId));
  const water = helpers.getEffectiveWaterRegionFeatures(atlantropa, sources.water);
  const bankColor = entries.find(entry => entry.id === "ATLPRV_18238")?.fillColor || helpers.landFill;
  for (const [feature, lagoon] of associateGlobeLagoons(water, lagoons, helpers.getFeatureId)) {
    if (performance.now() - sliceStart >= 6) await pause();
    const inlandWater = !!lagoon || isLakeRegion(feature);
    if (inlandWater && !isLakeVisibleInScenarioYear(feature, scenarioYear)) continue;
    const geometry = waterGeometry(feature, helpers);
    if (!geometry) continue;
    const id = helpers.getFeatureId(feature);
    const baseLake = inlandWater && (lagoon || lakeIds.has(id) || feature.properties?.render_as_base_geography === true);
    const visible = (state.showWaterRegions || baseLake) && helpers.isWaterRegionRenderable(feature);
    // The source polygon supplies geometry and the original id carries
    // saved paint. Apply the lagoon's lake style to its default color.
    const styleFeature = lagoon || feature;
    const entry = visible && waterEntry(styleFeature, geometry, id, inlandWater, helpers);
    if (entry && inlandWater) {
      entry.lakeView = lakeViewId(lagoon ? helpers.getFeatureId(lagoon) : id);
      if (entry.lakeView === "ravenna") {
        entry.bankSupport = { widthKm: 5, color: bankColor };
        entry.shoreAnchor = lagoon?.properties.shoreAnchor;
      }
      if (entry.lakeView === "congo") entry.bankSupport = { widthKm: 6, color: helpers.landFill };
      inlandWaterEntries.push(entry);
    } else if (entry) entries.push(entry);
    else hiddenSurfaceWater.push(geometry);
  }
  // Inland basin geometry can overlap the edge of a broad marine overlay.
  for (const entry of inlandWaterEntries) entries.push(entry);
  checkScene();
  let settlements;
  return {
    oceanColor, entries, borders, rivers: connectRiverOutlets(rivers, borders),
    center, bathymetry, landCount, annotations, transport: transport.strokes,
    hiddenSurfaceWater, scenarioId: activeScenarioId,
    hasInlandWater: inlandWaterEntries.length > 0,
    waterViews: lakeViewIds(inlandWaterEntries),
    monuments: lightweight ? [] : globeMonuments(state),
    loadSettlements: async ({ signal: viewSignal } = {}) => {
      viewSignal?.throwIfAborted();
      checkScene();
      // The annotations and terrain bake share one city index. A camera
      // change can abandon its own result without resetting the source.
      settlements ??= loadGlobeSettlements(state, helpers, { signal }).catch(error => {
        settlements = null;
        throw error;
      });
      const result = await settlements;
      viewSignal?.throwIfAborted();
      checkScene();
      return result;
    },
    bookmarkDate: state.activeScenarioManifest?.bookmark_date,
    dayNight: { ...state.styleConfig?.dayNight },
    drawPhysical: lightweight ? undefined : createGlobePhysicalLayer(state, helpers),
    regional: !!getScenarioRegion(state.activeScenarioManifest),
    scenarioName: state.activeScenarioManifest?.display_name || activeScenarioId,
  };
}
