import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { collectGlobeSnapshot } from "../js/core/globe/globe_snapshot.js";

const feature = (id) => ({
  type: "Feature", properties: { id },
  geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] },
});

function harness() {
  const state = {
    activeScenarioId: "example", sceneGeneration: 4,
    activeScenarioManifest: { detail_chunk_manifest_url: "global.json" },
    mapSemanticMode: "political", showWaterRegions: true,
    landDataFull: { features: [feature("partial")] },
    styleConfig: { coastlines: { width: 0 }, empireBorders: { width: 0 } },
  };
  const colors = { west: "#12ab34", east: "#abcdef", shelf: "#d4bb99" };
  const sources = {
    political: [{ features: [feature("west")] }, { features: [feature("east"), feature("ice")] }],
    water: [{ features: [feature("lake")] }],
    scenario_atlantropa: [{ features: [feature("shelf")] }],
  };
  const helpers = {
    getFeatureId: (f) => f.properties.id,
    captureProjectView: () => ({ center: [146, -25], k: 3 }),
    ensureNavigationSources: async () => sources,
    getEffectiveAtlantropaFeatures: (land = []) => ({ land, relief: [], shoal: [] }),
    getEffectiveWaterRegionFeatures: (_, water = []) => water,
    isAntarcticSectorFeature: (_, id) => id === "ice",
    isScenarioShellFeature: (_, id) => id.startsWith("shell"),
    shouldExcludePoliticalVisualFeature: (_, id) => id === "ice" && state.mapSemanticMode !== "blank",
    getResolvedFeatureColor: (_, id) => colors[id] || "#998877",
    landFill: "#eeeeee", getOceanBaseFillColor: () => "#335566",
    orderPoliticalShellUnderlayFirst: entries => entries,
    resolveBorderIdentity: (_, f) => f.properties.id.toUpperCase(),
    getReadyContours: () => ({}),
    getWaterRegionDefaultStyle: () => ({ opacity: 0.7 }),
    getWaterRegionColor: () => "#3299ee",
    isWaterRegionRenderable: () => true,
    collectSafeWaterRegionGeometryParts: (f) => [f.geometry],
  };
  return { state, colors, helpers, sources };
}

test("globe combines global sources and resolved paints instead of the current viewport", async () => {
  const { state, colors, helpers } = harness();
  const before = structuredClone(state);
  const shot = await collectGlobeSnapshot(state, helpers);
  assert.deepEqual(shot.center, [146, -25]);
  assert.equal(shot.oceanColor, "#335566");
  assert.deepEqual(shot.entries.map(entry => entry.fillColor), ["#12ab34", "#abcdef", "#eeeeee", "#d4bb99", "#3299ee"]);
  assert.equal(shot.entries[2].borderKey, "");
  assert.equal(shot.entries.at(-1).alpha, 0.7);
  assert.deepEqual(state, before);
  colors.west = "#ff00aa";
  assert.equal(shot.entries[0].fillColor, "#12ab34");
  assert.equal((await collectGlobeSnapshot(state, helpers)).entries[0].fillColor, "#ff00aa");
});

test("complete navigation keeps supporting regions beneath their editable leaves and preserves Mount Athos", async () => {
  const { state, helpers, sources } = harness();
  const detail = (id, code, tier = "") => {
    const f = feature(id);
    Object.assign(f.properties, { cntr_code: code, detail_tier: tier, __source: "detail" });
    return f;
  };
  const athos = detail("GR_ADM1_GRC-2992", "GR", "adm1_basic");
  const county = detail("UKD35", "UK");
  const region = detail("GB_NUTS1_UKD", "GB", "nuts1_basic");
  const province = detail("GR_ADM1_GRC-2991", "GR", "adm1_basic");
  const greekLeaf = detail("EL524", "EL");
  sources.political = [{ features: [county, greekLeaf, region, province, athos] }];
  const view = await collectGlobeSnapshot(state, helpers);
  assert.deepEqual(view.entries.slice(0, 2).map(e => e.id), ["GB_NUTS1_UKD", "GR_ADM1_GRC-2991"]);
  assert.ok(view.entries.slice(0, 2).every(entry => !entry.selectable && !entry.borders));
  assert.deepEqual(view.entries.filter(e => e.selectable).map(e => e.id), ["UKD35", "EL524", "GR_ADM1_GRC-2992", "shelf"]);
  sources.political = [{ features: [athos, region, province] }];
  assert.ok((await collectGlobeSnapshot(state, helpers)).entries.slice(0, 3).every(entry => entry.selectable));
});

test("missing, cancelled and stale worlds are never returned as successful bakes", async () => {
  const { state, helpers, sources } = harness();
  const run = signal => collectGlobeSnapshot(state, helpers, { signal });
  await assert.rejects(run(AbortSignal.abort()), { name: "AbortError" });
  state.startupReadonly = true;
  await assert.rejects(run(), /unavailable/);
  state.startupReadonly = false;
  helpers.ensureNavigationSources = async () => ({ political: [] });
  await assert.rejects(run(), /complete globe source/);
  helpers.ensureNavigationSources = async () => {
    state.sceneGeneration++;
    return sources;
  };
  await assert.rejects(run(), /changed/);
});

test("globe freezes manually bound names and keeps transport independent of permanent borders", async () => {
  const { state, helpers } = harness();
  state.currentLanguage = "zh";
  state.mapLabels = [{ id: "tag", countryCode: "ZZ", fallbackName: "旧称", size: 18, lon: 24, lat: 8 }];
  helpers.getCountryName = () => "新称";
  helpers.getCountryLabelColors = () => ({ fill: "#444", stroke: "#fff" });
  state.showTransport = state.showRoad = true;
  state.roadsData = { features: [{ type: "Feature", properties: { class: "motorway" },
    geometry: { type: "LineString", coordinates: [[1, 2], [30, 2]] } }] };
  const shot = await collectGlobeSnapshot(state, helpers);
  assert.ok(shot.transport.length > 0);
  assert.equal(shot.annotations.colors.get("ZZ").fill, "#444");
  assert.equal(state.mapLabels[0].fallbackName, "旧称");
  state.mapLabels[0].lon = 50;
  state.annotationView = { showMapLabels: false };
  state.showTransport = false;
  const plain = await collectGlobeSnapshot(state, helpers);
  assert.equal(shot.annotations.mapLabels[0].fallbackName, "新称");
  assert.equal(shot.annotations.mapLabels[0].lon, 24);
  assert.deepEqual(plain.annotations.mapLabels, []);
  assert.deepEqual(plain.transport, []);
  assert.deepEqual(plain.borders, shot.borders);
});

test("a non-chunked map uses its own features, including painted Antarctic sectors in blank mode", async () => {
  const { state, helpers } = harness();
  state.activeScenarioManifest = {};
  state.mapSemanticMode = "blank";
  state.landDataFull.features = [feature("ice")];
  helpers.ensureNavigationSources = () => assert.fail("unnecessary request");
  const shot = await collectGlobeSnapshot(state, helpers);
  assert.equal(shot.entries.length, 1);
  assert.equal(shot.entries[0].fillColor, "#998877");
});

test("globe preserves water overrides and requests only visible, missing geographic layers", async () => {
  const { state, helpers, sources } = harness();
  state.showRivers = true;
  state.showPhysical = true;
  state.styleConfig.physical = { opacity: .8, atlasOpacity: .5, hillshadeOpacity: 0 };
  state.contextLayerExternalDataByName = { physical_semantics_detail: { features: [] } };
  sources.water[0].features.push(feature("painted"), feature("sea"));
  const requests = [];
  state.ensureContextLayerDataFn = async (names, { renderNow }) => requests.push([names, renderNow]);
  const bathymetry = { oceanStyle: { preset: "bathymetry_soft" } };
  helpers.getGlobeBathymetry = async (color) => color === "#335566" ? bathymetry : null;
  helpers.useGlobeOceanSurface = (_, id) => id === "sea";
  const shot = await collectGlobeSnapshot(state, helpers);
  assert.deepEqual(requests, [[["lakes", "rivers"], false]]);
  assert.equal(shot.bathymetry, bathymetry);
  assert.deepEqual(shot.entries.slice(shot.landCount).map(w => w.oceanSurface), [false, false, true]);
  state.showRivers = false;
  state.showPhysical = false;
  state.contextLayerExternalDataByName = { lakes: { features: [] } };
  await collectGlobeSnapshot(state, helpers);
  assert.equal(requests.length, 1);
});

test("the lakes snapshot respects reservoir dates and keeps the engineering lagoon independent of river ink", async t => {
  const { state, helpers, sources } = harness();
  const geo = JSON.parse(readFileSync(new URL("../data/scenarios/tno_1962/atlantropa_geography.geojson", import.meta.url)));
  const load = t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => geo }));
  state.activeScenarioId = "tno_1962";
  state.activeScenarioManifest.bookmark_date = "1962.1.1";
  state.showWaterRegions = false;
  state.showRivers = false;
  state.atlantropaLayers = { hydrology: false };
  state.styleConfig.rivers = { width: 0 };
  const named = (id, properties) => Object.assign(feature(id), { properties: { id, water_type: "lake", ...properties } });
  const lagoon = geo.features.find(f => f.properties.id === "ravenna");
  sources.water[0].features = [
    named("congo_lake", { render_as_base_geography: true }),
    named("ne_lake_1159125055", { render_as_base_geography: true, water_type: "reservoir", year_built: 1959 }),
    named("ne_lake_1159125095", { render_as_base_geography: true, water_type: "reservoir", year_built: 1970 }),
    { ...lagoon, properties: { id: lagoon.properties.surface_id, water_type: "sea" } },
  ];
  helpers.useGlobeOceanSurface = () => true;
  helpers.getWaterRegionColor = (id) => id === "congo_lake" ? "#aabbcc" : "#3299ee";
  const before = structuredClone(state);
  const snap = await collectGlobeSnapshot(state, helpers);
  assert.deepEqual(state, before);
  assert.ok(snap.hasInlandWater);
  assert.deepEqual(snap.waterViews, ["congo", "kariba", "ravenna"]);
  const waters = snap.entries.slice(snap.landCount);
  assert.equal(waters.length, 3);
  assert.ok(waters.every(entry => entry.inlandWater && !entry.oceanSurface));
  assert.equal(waters[0].fillColor, "#aabbcc");
  assert.equal(waters[2].id, lagoon.properties.surface_id);
  assert.deepEqual(waters[2].feature.geometry.geometries, [lagoon.geometry]);
  assert.ok(waters[2].bankSupport.widthKm > 0);
  assert.equal(snap.rivers, null);
  state.showScenarioAtlantropa = false;
  const withoutEngineering = await collectGlobeSnapshot(state, helpers);
  assert.deepEqual(withoutEngineering.waterViews, ["congo", "kariba"]);
  assert.equal(load.mock.callCount(), 1);
});

test("terrain annotations and historical habitat share one settled city query", async () => {
  const { state, helpers } = harness();
  const snapshot = await collectGlobeSnapshot(state, helpers);
  const [markers, footprints] = await Promise.all([snapshot.loadSettlements(), snapshot.loadSettlements()]);
  assert.equal(markers, footprints);
  assert.deepEqual(markers.query({ zoom: 30, center: [0, 0] }), { cities: [], landmarks: [] });
  await assert.rejects(snapshot.loadSettlements({ signal: AbortSignal.abort() }), { name: "AbortError" });
  state.sceneGeneration++;
  await assert.rejects(snapshot.loadSettlements(), /changed/);
});

test("blank maps ignore inferred shell colors and contours but keep actual paint and assignments", async () => {
  const { state, helpers, colors } = harness();
  state.activeScenarioManifest = {};
  state.mapSemanticMode = "blank";
  state.landDataFull.features = ["shellAuto", "shellManual", "shellAssigned"].map(feature);
  state.scenarioAutoShellOwnerByFeatureId = { shellAuto: "GB" };
  state.visualOverrides = { shellManual: "#123456" };
  state.scenarioBaselineOwnersByFeatureId = { shellAssigned: "RU" };
  Object.assign(colors, { shellAuto: "#aa1122", shellManual: "#123456", shellAssigned: "#224466" });
  state.styleConfig.empireBorders.width = 1;
  helpers.getReadyContours = () => ({
    classification: { paint: [{ type: "LineString", coordinates: [[0, 0], [0, 1]] }] },
  });
  const shot = await collectGlobeSnapshot(state, helpers);
  assert.deepEqual(shot.entries.map(entry => entry.fillColor), ["#d7d3c7", "#123456", "#224466"]);
  assert.deepEqual(shot.borders, []);
});

test("lightweight preview retains project geography and paint without loading GPU-only resources", async () => {
  const { state, helpers } = harness();
  state.showPhysical = true;
  state.styleConfig.physical = { opacity: 1, atlasOpacity: 1, hillshadeOpacity: 1 };
  const requests = [];
  state.ensureContextLayerDataFn = keys => requests.push(...keys);
  helpers.getGlobeBathymetry = () => assert.fail("unexpected bathymetry request");
  const shot = await collectGlobeSnapshot(state, helpers, { lightweight: true });
  assert.deepEqual(requests, ["lakes"]);
  assert.deepEqual(shot.entries.map(entry => entry.fillColor), ["#12ab34", "#abcdef", "#eeeeee", "#d4bb99", "#3299ee"]);
  assert.deepEqual(shot.center, [146, -25]);
  assert.deepEqual(shot.transport, []);
  assert.equal(shot.drawPhysical, undefined);
});
