import { attachTransportCorridors } from "../js/core/transport_corridors.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { FileManager } from "../js/core/file_manager.js";
import { importProjectTextThroughFunnel } from "../js/core/interaction_funnel.js";
import { createRenderPassSignaturePolicy } from "../js/core/renderer/render_pass_signature_policy.js";
import { createTransportOverviewRenderOwner } from "../js/core/renderer/transport_overview_render_owner.js";
import { createViewportReadModelOwner } from "../js/core/renderer/viewport_read_model_owner.js";
import { state as runtimeState } from "../js/core/state.js";
import { createTransportCountryAutoLoader } from "../js/core/transport_country_auto_loader.js";
import { selectTransportPacksInViewport } from "../js/core/transport_country_coverage.js";
import { createDefaultTransportCountryOverlayState, loadTransportCountryPack } from "../js/core/transport_country_overlay.js";
import { getDrawnTransportPacks, getTransportOverviewLineFeatureClass } from "../js/core/transport_overview_visibility_policy.js";
import { buildTransportFamilySummaryText } from "../js/ui/toolbar/appearance_transport_summary.js";
import { createDeferredPromise } from "./helpers/deferred_promise.mjs";

const topojson = createRequire(import.meta.url)("../vendor/topojson-client.min.js");
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const layer = path => JSON.parse(read("data/transport_layers/" + path));
const catalog = layer("country_coverage.json");
const tick = () => new Promise(setImmediate);
const border = [5, 47, 10, 51];
const japan = [138, 34, 141, 37];
const readyIds = (state, family) => getDrawnTransportPacks(state, family).map(pack => pack.packId).sort();

function mapState(overrides = {}) {
  return {
    activeScenarioId: "modern_world", renderPhase: "idle", firstVisibleFramePainted: true,
    zoomTransform: { x: 0, y: 0, k: 5 }, showTransport: true, showRail: true, showRoad: true,
    getViewportGeoBoundsFn: () => border, transportCountryOverlayState: createDefaultTransportCountryOverlayState(),
    ...overrides,
  };
}

test("only stable, enabled local families load after the first frame", () => {
  for (const overrides of [
    { zoomTransform: { k: 3 } }, { activeScenarioId: "hoi4_1936" },
    { renderPhase: "settling" }, { firstVisibleFramePainted: false },
    { showTransport: false }, { showRail: false, showRoad: false },
  ]) {
    const state = mapState(overrides);
    const calls = [];
    createTransportCountryAutoLoader(state, { catalog, loadPack: id => { calls.push(id); } }).update();
    assert.deepEqual(calls, []);
    assert.deepEqual(state.transportCountryOverlayState.packsById, {});
  }
  const state = mapState({ showRoad: false, showEraRailways: true, scenarioEraRailwaysData: { features: [{}] } });
  createTransportCountryAutoLoader(state, { catalog }).update();
  assert.deepEqual(state.transportCountryOverlayState.packsById, {});
  assert.deepEqual(selectTransportPacksInViewport(catalog, ["rail", "road", "airport", "port"], japan), ["japan_rail", "japan_road"]);
  assert.deepEqual(selectTransportPacksInViewport(catalog, ["port"], border), ["france_port", "germany_port"]);
});

test("uses the viewport edges, pads 15% and intersects both sides of the dateline", () => {
  const view = createViewportReadModelOwner({
    getters: { getViewportDimensions: () => ({ width: 20, height: 10 }) },
    capabilities: { getZoomTransformSnapshot: () => ({ x: 0, y: 0, k: 1 }),
      invertProjectionPoint: ([x, y]) => [x <= 10 ? x + 170 : x - 190, y + 45] },
  });
  const bounds = view.getViewportGeoBounds({ includeEdges: true });
  assert.deepEqual(bounds, [170, 45, -170, 55]);
  const record = lon => ({ family: "rail", coverage_bboxes: [[lon, 44, lon, 44]] });
  assert.deepEqual(selectTransportPacksInViewport({ east: record(167), west: record(-173), middle: record(5) },
    ["rail"], bounds), ["east", "west"]);
});

test("four border packs share two slots and repeated viewport updates share each request", async () => {
  const state = mapState();
  const calls = [];
  let concurrent = 0, peak = 0;
  const loader = createTransportCountryAutoLoader(state, { catalog, loadPack: async id => {
    const hold = createDeferredPromise();
    calls.push({ id, hold });
    peak = Math.max(peak, ++concurrent);
    await hold.promise;
    concurrent--;
  } });
  loader.update();
  loader.update();
  assert.equal(calls.length, 2);
  calls[0].hold.resolve();
  await tick();
  assert.equal(calls.length, 3);
  loader.update();
  calls[1].hold.resolve();
  await tick();
  for (const { hold } of calls.slice(2)) hold.resolve();
  await tick();
  assert.equal(peak, 2);
  assert.equal(calls.length, 4);
  assert.deepEqual(readyIds(state, "rail"), ["france_rail", "germany_rail"]);
  assert.deepEqual(readyIds(state, "road"), ["france_road", "germany_road"]);
});

test("late viewport and scenario requests cannot publish", async () => {
  const state = mapState({ showRoad: false });
  const old = createDeferredPromise();
  const next = createDeferredPromise();
  const loader = createTransportCountryAutoLoader(state, { catalog,
    loadPack: id => id === "japan_rail" ? next.promise : old.promise });
  loader.update();
  state.getViewportGeoBoundsFn = () => japan;
  loader.update();
  old.resolve();
  await tick();
  assert.deepEqual(Object.keys(state.transportCountryOverlayState.packsById), ["japan_rail"]);
  assert.deepEqual(readyIds(state, "rail"), []);
  state.activeScenarioId = "hoi4_1939";
  next.resolve();
  await tick();
  assert.deepEqual(state.transportCountryOverlayState.packsById, {});
});

test("a pack in the margin is prefetched and only draws while its bounds are on screen", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const margin = [8.25, 48, 9.75, 49];
  const state = mapState({ showRoad: false, getViewportGeoBoundsFn: () => margin });
  const removed = [], loads = [];
  const loader = createTransportCountryAutoLoader(state, { catalog, loadPack: async id => { loads.push(id); },
    onRemove: pack => removed.push(pack.packId) });
  loader.update();
  await tick();
  assert.deepEqual(loads, ["france_rail", "germany_rail"]);
  assert.deepEqual(readyIds(state, "rail"), ["germany_rail"]);
  state.getViewportGeoBoundsFn = () => border;
  loader.update();
  assert.deepEqual(readyIds(state, "rail"), ["france_rail", "germany_rail"]);
  state.getViewportGeoBoundsFn = () => margin;
  state.renderPhase = "interacting";
  loader.update();
  assert.deepEqual(readyIds(state, "rail"), ["germany_rail"]);
  assert.deepEqual(removed, ["france_rail"]);
  assert.equal(loads.length, 2);
});

test("cache reuses ready packs, evicts the least recently used and expires after 30 seconds idle", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let time = 1000;
  const advance = ms => { time += ms; t.mock.timers.tick(ms); };
  const state = mapState({ showRoad: false });
  const calls = [];
  const removed = [];
  const loader = createTransportCountryAutoLoader(state, { catalog, now: () => time, readyLimit: 2,
    onRemove: pack => removed.push(pack.packId), loadPack: async id => { calls.push(id); } });
  loader.update();
  await tick();
  advance(100);
  state.getViewportGeoBoundsFn = () => [11, 48, 12, 49];
  loader.update();
  assert.deepEqual(removed, ["france_rail"]);
  advance(100);
  state.getViewportGeoBoundsFn = () => japan;
  loader.update();
  await tick();
  const packs = state.transportCountryOverlayState.packsById;
  assert.deepEqual(Object.keys(packs).sort(), ["germany_rail", "japan_rail"]);
  state.getViewportGeoBoundsFn = () => [11, 48, 12, 49];
  loader.update();
  assert.deepEqual(readyIds(state, "rail"), ["germany_rail"]);
  assert.equal(calls.filter(id => id === "germany_rail").length, 1);
  state.zoomTransform.k = 3;
  loader.update();
  assert.deepEqual(readyIds(state, "rail"), []);
  advance(29_999);
  assert.equal(Object.keys(packs).length, 2);
  advance(1);
  assert.deepEqual(packs, {});
});

test("catalog and gated preview decode through the production loader", async t => {
  const state = mapState({ firstVisibleFramePainted: false, showRail: false, getViewportGeoBoundsFn: () => japan });
  const calls = [];
  t.mock.method(globalThis, "fetch", async path => {
    calls.push(path);
    return new Response(read(path));
  });
  const ready = createDeferredPromise();
  const loader = createTransportCountryAutoLoader(state, {
    loadPack: id => loadTransportCountryPack(id, { topojsonClient: topojson }), onChange: ready.resolve,
  });
  loader.update();
  assert.deepEqual(calls, []);
  state.firstVisibleFramePainted = true;
  loader.update();
  await ready.promise;
  assert.deepEqual(calls.sort(), ["data/transport_layers/country_coverage.json",
    "data/transport_layers/japan_road/manifest.json", ...Object.values(layer("japan_road/manifest.json").paths.preview)].sort());
  const [pack] = getDrawnTransportPacks(state, "road");
  assert.equal(pack.collectionsByLayer.roads.type, "FeatureCollection");
  assert.ok(pack.collectionsByLayer.roads.features.length);
});

test("a rejected manifest leaves the global layer eligible", async t => {
  const state = mapState({ showRoad: false, getViewportGeoBoundsFn: () => japan });
  const manifest = { ...layer("japan_rail/manifest.json"), mainMapEligible: false };
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(manifest));
  createTransportCountryAutoLoader(state, { catalog }).update();
  await tick();
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(state.transportCountryOverlayState.packsById.japan_rail.status, "failed");
  assert.deepEqual(readyIds(state, "rail"), []);
});

function usePack(state, packId, collectionsByLayer) {
  state.transportCountryOverlayState.packsById[packId] = {
    ...catalog[packId], packId, collectionsByLayer, status: "ready", target: true, inView: true,
  };
}

function renderHarness(state) {
  const paths = new Set(), hover = [], metrics = {}, labels = [];
  const ctx = new Proxy({ fillText: text => labels.push(text), measureText: () => ({ width: 2 }) },
    { get: (target, key) => target[key] ?? (() => {}) });
  const owner = createTransportOverviewRenderOwner({ state, helpers: {
    getContext: () => ctx, getPathCanvas: () => feature => paths.add(feature),
    getProjection: () => Object.assign(([x,y]) => [100*x, 100*y], { scale: () => 100*180/Math.PI }),
    nowMs: () => 0, clamp: (v, min, max) => Math.min(max, Math.max(min, v)),
    mixCanvasColors: () => "#ffffff", getFeatureCollectionFeatureCount: c => c?.features?.length || 0,
    collectContextMetric: (name, ms, metric) => { metrics[name] = metric; },
    getLineMidpointFromCoordinates: () => null, getMultiLineLabelAnchor: () => null,
    buildFacilityEntryKey: () => "", buildFacilityTooltipText: () => "", getFacilityHoverRadiusPx: () => 4,
    getActiveFacilityHighlightEntry: () => null, clearFacilityHoverEntries: () => {},
    setVisibleFacilityHoverEntries: (family, entries) => hover.push(...entries),
  } });
  return { owner, paths, metrics, hover, labels };
}

function railFeatures(path) {
  const topology = layer(path + "/railways.preview.topo.json");
  return attachTransportCorridors(topojson.feature(topology, topology.objects.railways), topology.objects.railways).features;
}

test("drawing replaces only complete-country lines and the summary counts both packs and global lines", () => {
  const european = railFeatures("global_rail/regions/europe/shards/eu_e010_e025");
  const asian = railFeatures("global_rail/regions/east_asia/shards/ea_e095_e115");
  const longEnough = f => f.corridor.radians * (100*180/Math.PI) * 6 >= 60;
  const segment = (features, iso) => features.find(f => f.properties.country_iso === iso && f.properties.class === "regional" && longEnough(f));
  const de = segment(european, "DE"), outside = segment(european, undefined), cn = segment(asian, "CN");
  assert.ok(de && outside && cn);
  const state = mapState({ railwaysData: { features: [de, outside, cn] } });
  const baseline = renderHarness(state);
  baseline.owner.drawRailwaysLayer(6);
  assert.ok(baseline.paths.has(de));
  for (const id of ["germany_rail", "china_rail"]) usePack(state, id, { railways: { features: railFeatures(id).filter(f => longEnough(f) && ["mainline", "regional"].includes(getTransportOverviewLineFeatureClass("rail", f))).slice(0, 2) } });
  const { owner, metrics, paths } = renderHarness(state);
  owner.drawRailwaysLayer(6);
  assert.equal(paths.has(de), false);
  assert.ok(paths.has(cn) && paths.has(outside));
  const count = [...paths].length;
  assert.equal(metrics.drawRailwaysLayer.visibleFeatureCount, 2);
  for (const id of ["germany_rail", "china_rail"]) assert.ok(metrics["drawRailwaysLayer:" + id].visibleFeatureCount > 0);
  assert.equal(buildTransportFamilySummaryText({ state, familyId: "rail", metrics, masterEnabled: true, familyEnabled: true }), count + " railways");
});

test("matched airport yields its marker, label and hover to the country pack", () => {
  const global = layer("global_airport/airports.geojson").features;
  const airports = layer("germany_airport/airports.preview.geojson").features;
  const local = airports.find(f => f.properties.icao === "EDDS");
  const duplicate = global.find(f => f.properties.icao === "EDDS");
  const other = global.find(f => f.properties.iata === "JFK");
  const state = mapState({ showAirports: true, airportsData: { features: [duplicate, other] },
    styleConfig: { transportOverview: { airport: { labelsEnabled: true, labelMode: "name", importanceThreshold: "all", scope: "all_civil" } } } });
  usePack(state, "germany_airport", { airports: { features: [local] } });
  const { owner, metrics, hover, labels } = renderHarness(state);
  owner.drawAirportsLayer(8);
  owner.drawPendingLabels(8);
  assert.deepEqual(hover.map(e => e.properties.id), [other.properties.id, local.properties.id]);
  assert.equal(metrics.drawAirportsLayer.visibleFeatureCount, 1);
  assert.equal(labels.length, 2);
  assert.ok(labels.includes(local.properties.name));
  state.transportCountryOverlayState.packsById.germany_airport.inView = false;
  labels.length = 0;
  owner.drawPendingLabels(8);
  assert.deepEqual(labels, [other.properties.name]);
});

test("same-name ports at different coordinates remain separate without a common code", () => {
  const port = path => layer(path).features.find(f => f.properties.name === "Falkenberg");
  const global = port("global_port/ports.geojson"), local = port("germany_port/ports.preview.geojson");
  // 使用相同的可见等级，单独验证同名异地港口的去重。
  global.properties.importance_rank = local.properties.importance_rank = 2;
  const state = mapState({ showPorts: true, portsData: { features: [global] },
    styleConfig: { transportOverview: { port: { scopeLinkMode: "manual", scope: "expanded", importanceThreshold: "all" } } } });
  usePack(state, "germany_port", { ports: { features: [local] } });
  const { owner, hover } = renderHarness(state);
  owner.drawPortsLayer(5);
  assert.deepEqual(hover.map(entry => entry.properties.id), [global.properties.id, local.properties.id]);
});

test("render signature tracks only the sorted drawn IDs for each family", () => {
  const state = mapState();
  const policy = createRenderPassSignaturePolicy(state, {
    getTransformSignature: () => "view", shouldEnableContextBaseTransformReuse: () => false, stableJson: JSON.stringify,
  });
  const signature = () => policy.getRenderPassSignature("contextMarkers");
  const empty = signature();
  usePack(state, "germany_rail", {});
  const one = signature();
  assert.notEqual(one, empty);
  usePack(state, "france_rail", {});
  const both = signature();
  assert.notEqual(both, one);
  const model = state.transportCountryOverlayState;
  model.packsById = Object.fromEntries(Object.entries(model.packsById).reverse());
  assert.equal(signature(), both);
  model.packsById.france_rail.inView = false;
  assert.equal(signature(), one);
});

test("project round trip discards old applied pack IDs without loading them", async t => {
  const previous = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => { globalThis.document = previous; });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  runtimeState.paletteRegistry = JSON.parse(read("data/palettes/index.json"));
  runtimeState.palettePackCacheById.hoi4_vanilla = JSON.parse(read("data/palettes/hoi4_vanilla.palette.json"));
  runtimeState.paletteMapCacheById.hoi4_vanilla = JSON.parse(read("data/palette-maps/hoi4_vanilla.map.json"));
  const state = mapState({ styleConfig: {}, activeScenarioId: "", showTransport: false });
  usePack(state, "germany_rail", { railways: { features: [] } });
  const saved = FileManager.buildProjectPayload(state);
  assert.equal(Object.hasOwn(saved, "transportCountryOverlayState"), false);
  assert.equal(Object.hasOwn(saved.styleConfig.transportOverview, "activePackIdByFamily"), false);
  for (const legacy of [{ activePackId: "germany_rail", family: "rail" },
    { overlaysByFamily: { rail: { activePackId: "france_rail" } } }]) {
    saved.styleConfig.transportOverview.activePackIdByFamily = { road: "japan_road" };
    saved.transportCountryOverlayState = legacy;
    const result = await importProjectTextThroughFunnel(JSON.stringify(saved));
    assert.equal(result.status, "committed");
    assert.equal((await result.completion).phase, "complete");
    assert.deepEqual(runtimeState.transportCountryOverlayState.packsById, {});
    assert.deepEqual(runtimeState.styleConfig.transportOverview.activePackIdByFamily || {}, {});
  }
  assert.equal(fetch.mock.callCount(), 0);
});
