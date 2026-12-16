import assert from "node:assert/strict";
import test from "node:test";
import { createStartupDataPipelineOwner } from "../js/bootstrap/startup_data_pipeline.js";
import { loadScenarioBundle } from "../js/core/scenario/scenario_resources.js";
import { state } from "../js/core/state.js";
import { hydrateStartupBaseContentState } from "../js/core/state/content_state.js";

function setup(t, id, overrides = {}, failFirstTopology = false) {
  const registry = { default_scenario_id: id, scenarios: [{ scenario_id: id, manifest_url: "manifest.json" }] };
  const manifest = {
    scenario_id: id, version: 2, source: { runtime_topology_sha256: "a".repeat(64) },
    runtime_topology_url: "topology.json", summary: { feature_count: 1 },
    countries_url: "countries.json", owners_url: "owners.json", cores_url: "cores.json", ...overrides,
  };
  const topology = {
    type: "Topology", arcs: [[[0, 0], [0, 1], [1, 1], [0, 0]]],
    objects: { political: { type: "GeometryCollection", geometries: [
      { type: "Polygon", id: "AA-1", arcs: [[0]] },
    ] } },
  };
  const resources = {
    "manifest.json": manifest, "topology.json": topology, "bootstrap.json": topology,
    "countries.json": { countries: { AA: {} } }, "owners.json": { owners: { "AA-1": "AA" } },
    "cores.json": { cores: { "AA-1": ["AA"] } },
  };
  const requests = [];
  const oldLocation = globalThis.location;
  const oldRegistry = state.scenarioRegistry;
  const oldCache = state.scenarioBundleCacheById;
  globalThis.location = new URL("http://localhost/app/?startup_cache=0&default_scenario=" + id);
  state.scenarioRegistry = registry;
  state.scenarioBundleCacheById = {};
  t.after(() => {
    if (oldLocation) globalThis.location = oldLocation;
    else delete globalThis.location;
    state.scenarioRegistry = oldRegistry;
    state.scenarioBundleCacheById = oldCache;
  });
  const read = url => {
    const name = new URL(url, globalThis.location).pathname.split("/").pop();
    requests.push(name);
    if (name === "topology.json" && failFirstTopology) {
      failFirstTopology = false;
      throw new Error("interrupted topology download");
    }
    assert.ok(Object.hasOwn(resources, name), "unexpected request " + name);
    return structuredClone(resources[name]);
  };
  t.mock.method(globalThis, "fetch", async url => Response.json(read(url)));
  const d3Client = { json: async url => read(url) };
  const owner = createStartupDataPipelineOwner({ state });
  return { requests, d3Client, startup: owner.resolveStartupScenarioBootstrap({ d3Client }).scenarioBundlePromise };
}

test("a failed standalone topology download can be retried without forcing a reload", async t => {
  const { startup, requests, d3Client } = setup(t, "standalone_retry", {}, true);
  const initial = await startup;
  assert.equal(initial.bundle?.runtimeTopologyPayload?.objects?.political, undefined);
  const recovered = await loadScenarioBundle("standalone_retry", { d3Client, bundleLevel: "full" });
  assert.equal(requests.filter(name => name === "topology.json").length, 2);
  assert.equal(recovered.runtimeTopologyPayload.objects.political.geometries[0].id, "AA-1");
  assert.equal(await loadScenarioBundle("standalone_retry", { d3Client }), recovered);
  await Promise.all([initial.bundle?.deferredMetadataPromise, recovered.deferredMetadataPromise]);
});

test("a standalone startup and the post-ready full request share one topology until force reload", async t => {
  const { startup, requests, d3Client } = setup(t, "standalone");
  const initial = await startup;
  if (!initial.ok) throw initial.error;
  const full = await loadScenarioBundle("standalone", { d3Client, bundleLevel: "full" });
  assert.equal(requests.filter(name => name === "topology.json").length, 1);
  assert.equal(full, initial.bundle);
  assert.equal(full.runtimeTopologyPayload.objects.political.geometries.length, 1);
  assert.equal(full.runtimeDecodedCollections, null);
  const refreshed = await loadScenarioBundle("standalone", { d3Client, forceReload: true, bundleLevel: "full" });
  assert.notEqual(refreshed.runtimeTopologyPayload, full.runtimeTopologyPayload);
  assert.equal(requests.filter(name => name === "topology.json").length, 2);
  await Promise.all([full.deferredMetadataLoadPromise, refreshed.deferredMetadataLoadPromise]);
});

test("an explicit startup topology still hydrates from its separate full URL", async t => {
  const { startup, requests, d3Client } = setup(t, "partial", { startup_topology_url: "bootstrap.json" });
  const initial = await startup;
  if (!initial.ok) throw initial.error;
  assert.equal(initial.bundle.bundleLevel, "bootstrap");
  const full = await loadScenarioBundle("partial", { d3Client, bundleLevel: "full" });
  assert.notEqual(full.runtimeTopologyPayload, initial.bundle.runtimeTopologyPayload);
  assert.deepEqual(requests.filter(name => ["bootstrap.json", "topology.json"].includes(name)), [
    "bootstrap.json", "topology.json",
  ]);
  await full.deferredMetadataLoadPromise;
});

async function loadBase(t, manifest, failure = "") {
  const requests = [];
  const previous = globalThis.location;
  globalThis.location = new URL("http://localhost/app/?render_profile=full&startup_worker=0");
  t.after(() => { if (previous) globalThis.location = previous; else delete globalThis.location; });
  const read = url => {
    const path = new URL(url, globalThis.location).pathname.replace(/^\/app\//, "");
    requests.push(path);
    const failed = typeof failure === "function" ? failure() : failure;
    if (failed === path) throw new Error("Unavailable dictionary");
    if (failed?.path === path) return failed.payload;
    if (path === "data/locales.json") return { ui: { Clear: { zh: "清空" } }, geo: { a: { en: "Name" } } };
    if (path === "data/geo_aliases.json") return { alias_to_stable_key: { A: "a" } };
    if (path.endsWith("europe_topology.json")) {
      return { type: "Topology", objects: { political: { type: "GeometryCollection", geometries: [{}] } }, arcs: [] };
    }
    if (path.endsWith("palette_registry.json")) return { palettes: [] };
    return { type: "FeatureCollection", features: [] };
  };
  t.mock.method(globalThis, "fetch", async url => Response.json(read(url)));
  const owner = createStartupDataPipelineOwner({ state });
  const result = await owner.loadStartupBaseData({
    d3Client: { json: async url => read(url) }, startupFallbackScenarioId: manifest.scenario_id,
    startupBundleResultPromise: Promise.resolve({ ok: false, skipped: true, manifest }),
  });
  return { result, requests };
}

test("standalone full-profile startup uses published dictionaries and defers global political geometry", async t => {
  const { result, requests } = await loadBase(t, { scenario_id: "blank_base", runtime_topology_url: "blank.topo.json" });
  assert.deepEqual(requests.filter(path => path.includes("europe_topology")), ["data/europe_topology.json"]);
  assert.deepEqual(requests.filter(path => /(?:geo_aliases|locales)/.test(path)).sort(), [
    "data/geo_aliases.json", "data/locales.json",
  ]);
  assert.equal(result.locales.ui.Clear.zh, "清空");
  assert.equal(result.geoAliases.alias_to_stable_key.A, "a");
  assert.equal(result.localeLevel, "full");
  assert.equal(result.detailDeferred, true);
  assert.equal(result.topologyDetail, null);
  assert.equal(result.runtimePoliticalTopology, null);
});

test("an incomplete global dictionary stays eligible for the post-ready retry", async t => {
  const { result } = await loadBase(t, { scenario_id: "modern_world", runtime_topology_url: "modern.topo.json" },
    "data/geo_aliases.json");
  assert.equal(result.localeLevel, "startup");
  assert.equal(result.resourceMetrics.geoAliases.failed, true);
  assert.equal(result.locales.geo.a.en, "Name");
});

test("a regional startup does not reload successful global dictionaries as a partial translation", async t => {
  const { result } = await loadBase(t, { scenario_id: "region", region: { bounds: [-20, 5, 80, 65] } });
  assert.equal(result.localeLevel, "full");
  assert.equal(result.locales.geo.a.en, "Name");
});

for (const [path, key, payload] of [
  ["data/locales.json", "locales", null],
  ["data/geo_aliases.json", "geoAliases", null],
  ["data/locales.json", "locales", { ui: {}, geo: [] }],
  ["data/geo_aliases.json", "geoAliases", { alias_to_stable_key: "invalid" }],
]) {
  test(`standalone startup rejects ${payload ? "malformed" : "null"} ${key} without losing the other dictionary`, async t => {
    const { result } = await loadBase(t, {
      scenario_id: "modern_world", runtime_topology_url: "modern.topo.json",
    }, { path, payload });
    assert.equal(result.localeLevel, "startup");
    assert.equal(result.resourceMetrics[key].failed, true);
    if (key === "locales") {
      assert.deepEqual(result.locales, { ui: {}, geo: {} });
      assert.equal(result.geoAliases.alias_to_stable_key.A, "a");
    } else {
      assert.deepEqual(result.geoAliases, { alias_to_stable_key: {} });
      assert.equal(result.locales.geo.a.en, "Name");
    }
  });
}

for (const firstFailure of ["data/geo_aliases.json", "data/locales.json"]) {
  test("standalone localization survives alternating failures, first missing " + firstFailure, async t => {
    let failure = firstFailure;
    const oldClient = globalThis.d3;
    globalThis.d3 = { json: async () => assert.fail("expected a measured fetch") };
    t.after(() => { if (oldClient) globalThis.d3 = oldClient; else delete globalThis.d3; });
    const { result, requests } = await loadBase(t, {
      scenario_id: "modern_world", runtime_topology_url: "modern.topo.json",
    }, () => failure);
    const target = {};
    hydrateStartupBaseContentState(target, result);
    const metrics = [];
    const owner = createStartupDataPipelineOwner({
      state: target, helpers: { yieldToMain: async () => {}, finishBootMetric: (_, info) => metrics.push(info) },
    });
    const retry = () => owner.ensureFullLocalizationDataReady({ renderNow: false });
    assert.equal(target.baseLocalizationDataState, "partial");
    const priorLocales = target.locales;
    const priorAliases = target.geoAliasToStableKey;
    const priorBase = target.baseGeoLocales;
    const priorBaseAliases = target.baseGeoAliasToStableKey;
    if (firstFailure === "data/geo_aliases.json") {
      assert.equal(priorLocales.geo.a.en, "Name");
      assert.equal(priorLocales.ui.Clear.zh, "清空");
      failure = "data/locales.json";
    } else {
      assert.equal(priorAliases.A, "a");
      failure = "data/geo_aliases.json";
    }
    await Promise.all([retry(), retry()]);
    assert.equal(target.baseLocalizationLevel, "startup");
    assert.equal(target.baseLocalizationDataState, "error");
    assert.equal(target.baseLocalizationDataPromise, null);
    assert.equal(target.locales, priorLocales);
    assert.equal(target.geoAliasToStableKey, priorAliases);
    assert.equal(target.baseGeoLocales, priorBase);
    assert.equal(target.baseGeoAliasToStableKey, priorBaseAliases);
    assert.equal(metrics.length, 1);
    assert.equal(metrics[0].failed, true);
    failure = "";
    await retry();
    assert.equal(target.baseLocalizationLevel, "full");
    assert.equal(target.baseLocalizationDataState, "loaded");
    assert.equal(target.baseLocalizationDataError, "");
    assert.equal(target.locales.ui.Clear.zh, "清空");
    assert.equal(target.locales.geo.a.en, "Name");
    assert.equal(target.geoAliasToStableKey.A, "a");
    await retry();
    for (const path of ["data/locales.json", "data/geo_aliases.json"]) {
      assert.equal(requests.filter(item => item === path).length, 3);
    }
  });
}
