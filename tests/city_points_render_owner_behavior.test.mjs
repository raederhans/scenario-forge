import test from "node:test";
import assert from "node:assert/strict";
import { createCityPointsRenderOwner } from "../js/core/renderer/city_points_render_owner.js";
import { markProjectionGeometryChanged } from "../js/core/renderer/projection_geometry_identity.js";
import { normalizeCityLayerStyleConfig } from "../js/core/state_defaults.js";

function installCanvasFactory(t) {
  class MarkerCanvas {
    getContext() {
      return {
        scale() {}, save() {}, restore() {}, beginPath() {}, closePath() {},
        arc() {}, fill() {}, stroke() {}, lineTo() {}, moveTo() {},
      };
    }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: MarkerCanvas });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "OffscreenCanvas", previous);
    else delete globalThis.OffscreenCanvas;
  });
}

function createCityPointsHarness({ markerEntries, labelEntries, styleConfig = {} }) {
  const calls = [];
  const context = {
    save() {}, restore() {},
    drawImage(...args) { calls.push({ type: "drawImage", args }); },
    set globalAlpha(value) { calls.push({ type: "globalAlpha", value }); },
  };
  let projection = () => [0, 0];
  const state = {
    colorRevision: 1,
    deferContextBasePass: false,
    showCityPoints: true,
    styleConfig: {
      cityPoints: {
        opacity: 0.9,
        showLabels: true,
        ...styleConfig,
      },
    },
    zoomTransform: { x: 0, y: 0, k: 2 },
  };
  const collection = {
    type: "FeatureCollection",
    features: markerEntries.map((entry) => entry.feature || { type: "Feature", properties: {} }),
  };
  const owner = createCityPointsRenderOwner({
    state,
    getters: {
      getContext: () => context,
      getMapSvg: () => ({ nodeName: "svg" }),
      getProjection: () => projection,
    },
    helpers: {
      buildCityRevealPlan: () => ({ markerEntries, labelEntries }),
      clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
      getCityMarkerRenderStyle: () => ({ backgroundColor: "", tokens: {} }),
      getCityMarkerSizePx: (entry) => Number(entry?.markerSizePx || 12),
      getPointer: event => [event.clientX, event.clientY],
      getCityTooltipText: entry => entry.id,
      getHoverEntryHitPriority: entry => entry.isCapital ? 10 : 1,
      isCityEntryEligibleForLandHit: (entry, hit) => entry?.feature?.properties?.__city_host_feature_id === hit?.id,
      getCityVisualCapitalState: (entry, config) => !!entry?.isCapital && config?.showCapitalOverlay !== false,
      getEffectiveCityCollection: () => collection,
      getFeatureCollectionFeatureCount: (candidate) => Array.isArray(candidate?.features) ? candidate.features.length : 0,
      normalizeCityLayerStyleConfig,
    },
  });
  return {
    owner, calls, state,
    getProjection: () => projection,
    replaceProjection: () => { projection = () => [30, 30]; },
  };
}

function createPrivateRevealHarness() {
  const entry = { id: "prepared-city", cityId: "prepared-city", anchor: [1, 2], screenPoint: [3, 4] };
  const h = { collection: { features: [{}] }, projection: () => [0, 0],
    state: { showCityPoints: true, width: 800, height: 500,
      zoomTransform: { x: 0, y: 0, k: 2 }, styleConfig: { cityPoints: { showLabels: true } } } };
  h.owner = createCityPointsRenderOwner({ state: h.state,
    getters: {
      getProjection: () => h.projection,
    },
    helpers: {
      getCachedEffectiveCityCollection: () => h.publishedCollection || h.collection,
      getEffectiveCityCollectionSource: () => ({ collection: h.collection, features: h.collection.features }),
      isEffectiveCityCollectionSourceCurrent: (source) => !!source
        && source.collection === h.collection && source.features === h.collection.features,
      prepareEffectiveCityCollection: async (source) => ({ source, collection: source.collection }),
      installEffectiveCityCollection: ({ collection }) => { h.publishedCollection = collection; return true; },
      normalizeCityLayerStyleConfig,
      isPrivatePreparationEnabled: () => true,
      prepareCityRevealPlan: async (_collection, _scale, _transform, _config, options) => {
        await options.yieldControl?.();
        return options.isCurrent() ? { markerEntries: [entry], labelEntries: [entry], labelBudget: 4 } : null;
      },
    },
  });
  return h;
}

test("late city preparation cannot replace the new scenario view", async () => {
  const h = createPrivateRevealHarness();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const previous = h.owner.prepareCurrentView(2, { yieldControl: () => held });
  h.state.activeScenarioId = "new-scene";
  const current = h.owner.prepareCurrentView(2, { yieldControl: async () => {} });
  assert.equal(await current, true);
  release();
  assert.equal(await previous, false);
  assert.equal(h.owner.getCityLayerRenderState(2).skipped, false);
});

test("overview country titles displace ordinary markers while capitals keep priority", (t) => {
  installCanvasFactory(t);
  const capital = { id: "capital", isCapital: true, markerSizePx: 10, anchor: [40, 50], screenPoint: [80, 100],
    feature: { type: "Feature", properties: { __city_id: "capital" } } };
  const city = { id: "ordinary", anchor: [150, 50], screenPoint: [300, 100],
    feature: { type: "Feature", properties: { __city_host_feature_id: "LAND1" } } };
  const harness = createCityPointsHarness({ markerEntries: [capital, city], labelEntries: [capital, city] });
  const boxes = [];
  const reservation = harness.owner.reserveOverviewLabelBoxes(2, boxes);
  assert.equal(boxes.length, 1, "only the capital marker reserves space ahead of country titles");
  boxes.push({ x: 290, y: 90, w: 40, h: 20 });
  harness.owner.drawLabelsPass(2, { occupiedBoxes: boxes, overviewLayout: reservation });
  assert.equal(harness.calls.filter(call => call.type === "drawImage").length, 1, "the covered ordinary marker is omitted");
  assert.equal(harness.owner.getClickedCityEntryFromEvent({ clientX: 300, clientY: 100 }), null);
  assert.equal(harness.owner.getClickedCityEntryFromEvent({ clientX: 80, clientY: 100 }).id, "capital");
  assert.equal(harness.owner.getClickedCityEntryFromEvent({ clientX: 95, clientY: 100 }), null);
  harness.state.zoomTransform = { x: 10, y: 0, k: 2 };
  assert.equal(harness.owner.getClickedCityEntryFromEvent({ clientX: 80, clientY: 100 }), null, "a stale marker position cannot open a dossier");
});

test("zero opacity reaches the city marker draw", (t) => {
  installCanvasFactory(t);
  const entry = {
    id: "opacity-city",
    anchor: [40, 50],
    screenPoint: [80, 100],
    cityTier: "major",
    markerSizePx: 16,
    feature: { type: "Feature", properties: { __city_id: "opacity-city" } },
  };
  const harness = createCityPointsHarness({ markerEntries: [entry], labelEntries: [entry], styleConfig: { opacity: 0 } });
  harness.owner.drawCityPointsLayer(2);
  const alphaCalls = harness.calls.filter(call => call.type === "globalAlpha");
  assert.deepEqual(alphaCalls.map(call => call.value), [0]);
  assert.equal(harness.calls.filter(call => call.type === "drawImage").length, 1);
  assert.equal(harness.owner.getClickedCityEntryFromEvent({ clientX: 80, clientY: 100 }), null);
});

test("city click and tooltip expire across viewport, projection, data and style changes until repaint", t => {
  installCanvasFactory(t);
  const city = {
    id: "city",
    anchor: [40, 50],
    screenPoint: [80, 100],
    markerSizePx: 10,
    feature: { type: "Feature", properties: { __city_host_feature_id: "LAND1" } },
  };
  const h = createCityPointsHarness({ markerEntries: [city], labelEntries: [city] });
  const event = { clientX: 80, clientY: 100 };
  const hit = { targetType: "land", id: "LAND1" };
  const paint = () => h.owner.drawCityPointsLayer(2);
  const click = () => h.owner.getClickedCityEntryFromEvent(event);
  const tooltip = () => h.owner.getHoveredCityTooltipEntry(event, hit, () => true);
  const mutations = [
    () => { h.state.width = 801; },
    () => { h.state.height = 603; },
    () => markProjectionGeometryChanged(h.getProjection()),
    () => h.replaceProjection(),
    () => { h.state.cityLayerRevision = 2; },
    () => { h.state.scenarioDataGeneration = 3; },
    () => { h.state.scenarioCityOverridesData = {}; },
    () => { h.state.worldCitiesData = {}; },
    () => { h.state.topologyRevision = 3; },
    () => { h.state.capitalOverrides = {}; },
    () => { h.state.colorRevision++; },
    () => { h.state.currentLanguage = "zh"; },
    () => { h.state.styleConfig.cityPoints.markerScale = 2; },
    () => { h.state.styleConfig.cityPoints = { ...h.state.styleConfig.cityPoints, markerDensity: 0.5 }; },
  ];
  for (const mutate of mutations) {
    paint();
    assert.equal(click()?.id, "city");
    assert.equal(tooltip()?.opensDossier, true);
    mutate();
    assert.equal(click(), null, mutate.toString());
    assert.equal(tooltip(), null, mutate.toString());
  }
  paint();
  assert.equal(click()?.id, "city");
  assert.equal(tooltip()?.opensDossier, true);
});

test("the inspection hint names the actual nearest clicked marker and excludes the wider hover ring", t => {
  installCanvasFactory(t);
  const capital = {
    id: "capital", isCapital: true, anchor: [50, 50], screenPoint: [100, 100], markerSizePx: 10,
    feature: { type: "Feature", properties: { __city_host_feature_id: "LAND1" } },
  };
  const city = {
    id: "ordinary", anchor: [55, 50], screenPoint: [110, 100], markerSizePx: 8,
    feature: { type: "Feature", properties: { __city_host_feature_id: "LAND1" } },
  };
  const h = createCityPointsHarness({ markerEntries: [capital, city], labelEntries: [capital, city] });
  h.owner.drawCityPointsLayer(2);
  const hit = { targetType: "land", id: "LAND1" };
  const event = { clientX: 108, clientY: 100 };
  assert.equal(h.owner.getHoveredCityTooltipEntry(event, hit).id, "capital", "ordinary hover still favours the capital");
  assert.equal(h.owner.getClickedCityEntryFromEvent(event).id, "ordinary");
  const inspection = h.owner.getHoveredCityTooltipEntry(event, hit, () => true);
  assert.equal(inspection.id, "ordinary");
  assert.equal(inspection.opensDossier, true);
  const editing = h.owner.getHoveredCityTooltipEntry(event, hit, () => false);
  assert.equal(editing.id, "capital");
  assert.equal(editing.opensDossier, undefined);
  const hoverRing = { clientX: 90, clientY: 100 };
  assert.equal(h.owner.getClickedCityEntryFromEvent(hoverRing), null);
  const preview = h.owner.getHoveredCityTooltipEntry(hoverRing, hit, () => assert.fail("no clickable marker"));
  assert.equal(preview.id, "capital");
  assert.equal(preview.opensDossier, undefined);
});
