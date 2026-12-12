import assert from "node:assert/strict";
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
  assert.deepEqual(requests, [[["rivers"], false]]);
  assert.equal(shot.bathymetry, bathymetry);
  assert.deepEqual(shot.entries.slice(shot.landCount).map(w => w.oceanSurface), [false, false, true]);
  state.showRivers = false;
  state.showPhysical = false;
  state.contextLayerExternalDataByName = {};
  await collectGlobeSnapshot(state, helpers);
  assert.equal(requests.length, 1);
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
