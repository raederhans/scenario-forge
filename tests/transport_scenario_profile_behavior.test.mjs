import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveTransportScenarioProfile } from "../js/core/transport_scenario_profile.js";
import { resolveTransportOverviewLineStrategy, resolveTransportOverviewPointStrategy } from "../js/core/transport_capability_registry.js";
import { getIncludedTransportOverviewLineClass, shouldIncludeTransportOverviewPointFeature } from "../js/core/transport_overview_visibility_policy.js";
import { createTransportOverviewRenderOwner } from "../js/core/renderer/transport_overview_render_owner.js";
import { buildTransportFamilySummaryText, getTransportFamilyFilteredCount } from "../js/ui/toolbar/appearance_transport_summary.js";

async function readLayer(path) {
  return JSON.parse(await readFile(new URL(`../data/transport_layers/${path}`, import.meta.url), "utf8"));
}

test("only the four historical scenarios select the historical profile", () => {
  for (const id of ["hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919"]) {
    assert.equal(resolveTransportScenarioProfile(id), "historical");
  }
  for (const id of [undefined, null, "", "blank_base", "modern_world", "other"]) {
    assert.equal(resolveTransportScenarioProfile(id), "modern");
  }
});

for (const [familyId, path, modernCount, reducedCount] of [
  ["rail", "global_rail/regions/europe/shards/eu_e010_e025/railways.preview.topo.json", 1484, 33],
  ["road", "global_road/shards/e010_e012/roads.preview.topo.json", 968, 0],
]) {
  test(`${familyId} preview counts follow the scenario and scale`, async () => {
    const topology = await readLayer(path);
    const features = Object.values(topology.objects).flatMap(object => object.geometries);
    const collections = { [familyId]: { features } };
    const familyConfig = { importanceThreshold: "secondary", scope: familyId === "rail" ? "mainline_plus_regional" : "motorway_trunk" };
    for (const zoomScale of [1, 2, 5]) {
      const count = profile => getTransportFamilyFilteredCount({ familyId, familyConfig, collections, zoomScale, profile });
      assert.equal(count("modern"), modernCount);
      assert.equal(count("historical"), zoomScale === 5 ? modernCount : reducedCount);
    }
  });
}

test("historical rail and road classes, opacity and road labels follow the scale tier", () => {
  for (const scale of [1, 2, 5]) {
    for (const [family, classes, opacity] of [
      ["rail", ["mainline", "regional", "secondary"], 0.75],
      ["road", ["motorway", "trunk", "primary", "secondary"], 0.4],
    ]) {
      const config = { labelsEnabled: true };
      const modern = resolveTransportOverviewLineStrategy(family, config, { scale });
      const historical = resolveTransportOverviewLineStrategy(family, config, { scale, profile: "historical" });
      const included = classes.filter(lineClass => getIncludedTransportOverviewLineClass(family, { properties: { class: lineClass } }, historical));
      assert.deepEqual(included, scale === 5 ? classes.slice(0, 2) : (family === "rail" ? ["mainline"] : []));
      assert.equal(historical.opacityMultiplier, modern.opacityMultiplier * opacity);
      if (family === "road") {
        assert.equal(historical.labelsEnabled, false);
        assert.equal(historical.profileWidthMultiplier, 0.75);
      }
    }
  }
});

for (const [familyId, expected] of [["airport", 387], ["port", 143]]) {
  test(`historical ${familyId} keeps exactly rank 3`, async () => {
    const collection = await readLayer(`global_${familyId}/${familyId}s.geojson`);
    for (const scale of [1, 2, 5]) {
      const strategy = resolveTransportOverviewPointStrategy(familyId, {}, { scale, profile: "historical" });
      const included = feature => shouldIncludeTransportOverviewPointFeature(feature, strategy);
      assert.deepEqual(collection.features.filter(included), collection.features.filter(f => f.properties.importance_rank === 3));
      assert.equal(collection.features.filter(included).length, expected);
      assert.equal(included({ properties: { importance_rank: 4 } }), false);
    }
  });
}

test("era rail replaces modern rail and stations only once its data has arrived", () => {
  const line = properties => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } });
  const railways = { features: [line({ class: "mainline" }), line({ class: "regional" })] };
  const stations = { features: [{ properties: {}, geometry: { type: "Point", coordinates: [0, 0] } }] };
  const state = {
    activeScenarioId: "hoi4_1936", showTransport: true, showRail: true, showEraRailways: true,
    scenarioBundleCacheById: { hoi4_1936: { manifest: { era_railways_url: "era.geojson" } } },
    railwaysData: railways, railStationsMajorData: stations,
    transportCountryOverlayState: { family: "rail", status: "ready", collectionsByLayer: { railways, rail_stations_major: stations } },
  };
  const drawn = [];
  const metrics = {};
  // 画布方法一律空操作，只关心交给 pathCanvas 的要素。
  const context = new Proxy({}, { get: (target, key) => (key in target ? target[key] : () => ({ width: 0 })) });
  const owner = createTransportOverviewRenderOwner({ state, helpers: {
    getContext: () => context, getPathCanvas: () => feature => drawn.push(feature),
    getProjection: () => coordinates => coordinates,
    getFeatureCollectionFeatureCount: data => data?.features?.length || 0,
    collectContextMetric: (name, ms, metric) => { metrics[name] = metric; },
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)), nowMs: () => 0,
    mixCanvasColors: () => "#ffffff", buildFacilityEntryKey: () => "", buildFacilityTooltipText: () => "",
    clearFacilityHoverEntries: () => {}, getActiveFacilityHighlightEntry: () => null, getFacilityHoverRadiusPx: () => 4,
    getLineMidpointFromCoordinates: () => null, getMultiLineLabelAnchor: () => null, setVisibleFacilityHoverEntries: () => {},
  } });
  owner.drawRailwaysLayer(1);
  assert.ok(drawn.length > 0, "era data missing: modern rail must stay on the map");
  assert.ok(metrics.drawRailwaysLayer.visibleFeatureCount > 0);
  drawn.length = 0;
  const eraLine = line({ kind: "railway" });
  state.scenarioEraRailwaysData = { features: [eraLine] };
  owner.drawRailwaysLayer(1);
  assert.deepEqual(drawn, [eraLine]);
  assert.equal(metrics.drawRailwaysLayer.visibleFeatureCount, 0);
  assert.equal(buildTransportFamilySummaryText({ familyId: "rail", masterEnabled: true, familyEnabled: true, state, metrics }), "Replaced by era railways");
});

test("historical summary counts global and applied country features in the rendered view", () => {
  const state = { activeScenarioId: "hoi4_1939", transportCountryOverlayState: { overlaysByFamily: { port: { status: "ready" } } } };
  const metrics = { contextBreakdown: { drawPortsLayer: { visibleFeatureCount: 2 }, drawCountryPortsLayer: { visibleFeatureCount: 3 } } };
  const summary = () => buildTransportFamilySummaryText({ familyId: "port", state, masterEnabled: true, familyEnabled: true, metrics });
  assert.equal(summary(), "5 ports");
  state.transportCountryOverlayState = {};
  assert.equal(summary(), "2 ports");
});
