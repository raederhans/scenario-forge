import test from "node:test";
import assert from "node:assert/strict";
import { createLabelsRuntime } from "../js/core/map_renderer/labels_runtime.js";
import { normalizeCityFeature } from "../js/core/data_loader/city_normalization.js";
import { GLOBE_MAX_ZOOM } from "../js/core/globe/globe_camera.js";
import { collectGlobeCities, getGlobeCityBudgets, getGlobeCityQuota } from "../js/core/globe/globe_cities.js";

function city(id, host = "one", properties = {}) {
  return normalizeCityFeature({
    type: "Feature", id, geometry: { type: "Point", coordinates: [23, 39] },
    properties: { name_en: id, name_zh: "城" + id, host_feature_id: host, base_tier: "major", ...properties },
  }, 0);
}

function fixture(features) {
  const state = {
    worldCitiesData: { type: "FeatureCollection", features },
    showCityPoints: true, styleConfig: { cityPoints: {} },
    currentLanguage: "zh", baseCityLocalizationReady: true,
    activeScenarioId: "trial", activeScenarioManifest: { default_country: "ONE" },
    scenarioCityOverridesData: { capitals_by_tag: { ONE: "beta" } },
    scenarioCountriesByTag: {
      ONE: { feature_count: 155, controller_feature_count: 155 },
      TWO: { hide_city_points: true },
    },
    sovereigntyByFeatureId: { one: "ONE", two: "TWO", excluded: "AFA" },
    landIndex: new Map([["one", {}]]),
  };
  const labelsRuntime = createLabelsRuntime({
    runtimeState: state,
    rendererSurfaceHost: { getProjection() { assert.fail("no planar viewport lookup"); } },
    normalizeLongitude: n => n, clamp: (n, a, b) => Math.max(a, Math.min(n, b)),
    resolveBorderIdentity: id => state.sovereigntyByFeatureId[id],
    getResolvedFeatureColor: () => "#ddedff",
  });
  return { state, labelsRuntime, collect: options => collectGlobeCities(state, { labelsRuntime }, options) };
}

test("globe merges city locations, project names, capital choices and scenario exclusions before projection", async () => {
  const { state, collect } = fixture([
    city("alpha"), city("beta"), city("hidden"), city("blocked", "two"), city("excluded", "excluded"),
  ]);
  state.scenarioCityOverridesData.cities = {
    alpha: { city_id: "alpha", display_name: { zh: "新城", en: "New Town" }, lon: 40, lat: 60 },
  };
  state.cityNameOverrides = { hidden: { hidden: true }, beta: { zh: "旧都" } };
  state.projectCities = [{
    id: "manual", name: { zh: "新都", en: "New Capital" }, hostFeatureId: "one", lon: 30, lat: 20, tier: "regional",
  }];
  state.capitalOverrides = { ONE: { cityId: "manual" } };
  const before = structuredClone(state);
  const points = await collect();
  assert.deepEqual(points.map(p => [p.id, p.label, p.coordinates, p.capital]), [
    ["manual", "新都", [30, 20], true],
    ["alpha", "新城", [40, 60], false],
    ["beta", "旧都", [23, 39], false],
  ]);
  assert.ok(points[0].priority > points[1].priority);
  assert.deepEqual(state, before);
  state.currentLanguage = "en";
  assert.deepEqual((await collect()).map(p => p.label), ["New Capital", "New Town", "beta"]);
  assert.equal(points[0].label, "新都");
});

test("globe keeps settlement rank, style, capital overlay and label visibility independent", async () => {
  const { state, collect, labelsRuntime } = fixture([
    city("alpha"), city("beta", "one", { settlement_rank: "town" }),
    city("minor", "one", { settlement_rank: "small" }), city("late", "one", { min_zoom: GLOBE_MAX_ZOOM + 1 }),
  ]);
  const style = state.styleConfig.cityPoints = {
    minSettlementRank: "large", markerScale: 1.5, opacity: .67, labelMinZoom: 2.5,
    color: "#008080", capitalColor: "#cd4411", labelSize: 14,
  };
  const points = await collect();
  assert.deepEqual(points.map(p => p.id), ["beta", "alpha"]);
  const [capital, marker] = points;
  assert.equal(capital.capital, true);
  assert.equal(capital.minZoom, 1);
  assert.equal(capital.labelMinZoom, 2.5);
  assert.equal(capital.radius, 6);
  assert.equal(capital.labelSize, 15);
  assert.equal(marker.rank, "large");
  assert.equal(marker.radius, 5);
  assert.equal(marker.opacity, .67);
  assert.equal(marker.color, labelsRuntime.getCityMarkerRenderStyle({ feature: city("alpha") }, style).tokens.fillMid);
  assert.notEqual(capital.color, marker.color);
  style.showCapitalOverlay = false;
  style.showLabels = false;
  const plain = await collect();
  assert.ok(plain.every(p => !p.capital && !p.label && p.labelMinZoom === Infinity));
  assert.equal(plain[0].radius, 2.25);
});

test("globe includes cities whose configured reveal threshold is within its zoom range", async () => {
  const closeZoom = GLOBE_MAX_ZOOM - 1;
  const { collect } = fixture([
    city("beta"),
    city("close", "one", { min_zoom: closeZoom }),
    city("beyond", "one", { min_zoom: GLOBE_MAX_ZOOM + 1 }),
  ]);
  const points = await collect();
  assert.deepEqual(points.map(({ id, minZoom }) => [id, minZoom]), [["beta", 1], ["close", closeZoom]]);
});

test("globe uses the editor's zoom-dependent quotas and density", () => {
  const sparse = { labelDensity: "sparse", markerDensity: .5 };
  const dense = { labelDensity: "dense", markerDensity: 2 };
  assert.equal(getGlobeCityBudgets(1, dense).labels, 0);
  assert.ok(getGlobeCityBudgets(4, dense).labels > getGlobeCityBudgets(4, sparse).labels);
  assert.ok(getGlobeCityBudgets(4, dense).markers > getGlobeCityBudgets(4, sparse).markers);
  assert.ok(getGlobeCityQuota({ countryTier: "A" }, 2.5, dense) > getGlobeCityQuota({ countryTier: "E" }, 2.5, dense));
  assert.equal(getGlobeCityBudgets(5, { showLabels: false }).labels, 0);
});

test("hidden and zero opacity cities skip loads, a cancelled base load never publishes markers", async () => {
  const { state, collect } = fixture([]);
  state.worldCitiesData = null;
  const loads = [];
  const controller = new AbortController();
  state.ensureBaseCityDataFn = async options => { loads.push(options); controller.abort(); };
  state.showCityPoints = false;
  assert.deepEqual(await collect(), []);
  state.showCityPoints = true;
  state.styleConfig.cityPoints.opacity = 0;
  assert.deepEqual(await collect(), []);
  assert.equal(loads.length, 0);
  state.styleConfig.cityPoints.opacity = 1;
  await assert.rejects(collect({ signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(loads, [{ reason: "globe-preview", renderNow: false, includeLocalization: true }]);
});
