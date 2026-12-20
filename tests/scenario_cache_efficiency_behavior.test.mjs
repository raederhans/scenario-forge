import assert from "node:assert/strict";
import test from "node:test";
import { state as appState } from "../js/core/state.js";
import { captureScenarioApplyRollbackSnapshot, restoreScenarioApplyRollbackSnapshot } from "../js/core/scenario/scenario_rollback.js";
import { createSerializableStartupScenarioBootstrapCorePayload } from "../js/core/startup_cache.js";
import { createScenarioBundleRuntimeController } from "../js/core/scenario/bundle_runtime.js";

test("texture pressure trims the oldest inactive bundle only after the switch, then allows normal capacity", () => {
  const cache = { first: {}, recent: {}, current: {} };
  const state = { activeScenarioId: "current", scenarioBundleCacheById: cache, scenarioApplyInFlight: true };
  let pressure = true;
  const controller = createScenarioBundleRuntimeController({
    state, normalizeScenarioId: id => id, underMemoryPressure: () => pressure, constrainedDevice: () => false,
  });
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["first", "recent", "current"]);
  pressure = false;
  state.scenarioApplyInFlight = false;
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["recent", "current"]);
  cache.next = {};
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["recent", "current", "next"]);
  pressure = true;
  cache.recent.chunkPayloadPromisesById = { p: Promise.resolve() };
  cache.next.optionalLayerPromises = { cities: Promise.resolve() };
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["recent", "current", "next"]);
  delete cache.recent.chunkPayloadPromisesById;
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["current", "next"]);
});

test("low-memory devices release idle scenes after commit while protecting rollback and pending work", () => {
  const live = { runtimeTopologyPayload: { arcs: [[1, 2]] } };
  const cache = {
    old: live, current: {}, loading: { chunkPayloadPromisesById: { a: Promise.resolve() } },
  };
  const state = { activeScenarioId: "current", scenarioBundleCacheById: cache, scenarioApplyInFlight: true };
  const runtime = createScenarioBundleRuntimeController({
    state, normalizeScenarioId: id => id, underMemoryPressure: () => false, constrainedDevice: () => true,
  });
  runtime.trimScenarioBundleCaches();
  assert.equal(cache.old, live);
  state.scenarioApplyInFlight = false;
  runtime.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["current", "loading"]);
  delete cache.loading.chunkPayloadPromisesById.a;
  runtime.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["current"]);
});

test("actual rollback capture isolates topology coordinates from active state", () => {
  const topology = { arcs: [[1, 2]] };

  const fixture = {
    scenarioRuntimeTopologyData: topology, runtimePoliticalTopology: topology,
    defaultRuntimePoliticalTopology: topology,
    activeScenarioChunks: { payloadByChunkId: { a: { payload: topology } } },
    styleConfig: { ...appState.styleConfig, ocean: { color: "blue" } },
  };
  const savedState = Object.getOwnPropertyDescriptors(appState);
  try {
    Object.assign(appState, fixture);
    const first = captureScenarioApplyRollbackSnapshot();

    first.runtimePoliticalTopology.arcs[0][0] = 99;
    const next = captureScenarioApplyRollbackSnapshot();

    assert.deepEqual(next.runtimePoliticalTopology.arcs, [[1, 2]]);
    assert.notEqual(first.styleConfigOcean, appState.styleConfig.ocean);
  } finally {
    for (const key of Object.keys(appState)) {
      if (!Object.hasOwn(savedState, key)) delete appState[key];
    }
    Object.defineProperties(appState, savedState);
  }
});

test("switch rollback borrows only published coordinates and isolates editable data on both sides", t => {
  const previous = captureScenarioApplyRollbackSnapshot();
  t.after(() => restoreScenarioApplyRollbackSnapshot(previous));
  const arcs = [[[1, 2], [3, 4]]];
  const topology = { type: "Topology", arcs, objects: { land: { type: "Polygon", arcs: [[0]] } } };
  const geometry = { type: "Polygon", coordinates: [[[1, 2], [3, 4], [5, 6], [1, 2]]] };
  const properties = { name: "A", marker: { type: "Point", coordinates: [3, 5] } };
  const collection = { type: "FeatureCollection", features: [{ type: "Feature", geometry, properties }] };
  const mesh = { type: "MultiLineString", coordinates: [[[5, 6], [7, 8]]] };
  const chunks = {
    ...appState.activeScenarioChunks, scenarioId: "before", loadedChunkIds: ["land"],
    payloadByChunkId: { land: { layerKey: "political", payload: collection } },
    mergedLayerPayloads: { political: collection },
  };
  Object.assign(appState, {
    activeScenarioId: "before", runtimePoliticalTopology: topology, scenarioRuntimeTopologyData: topology,
    scenarioPoliticalChunkData: collection, activeScenarioChunks: chunks,
    activeScenarioMeshPack: { meshes: { opening_owner_borders: mesh } },
    operationGraphics: [{ id: "edit", geometry: { type: "LineString", coordinates: [[7, 8], [9, 10]] } }],
  });

  const options = { shareMapCoordinates: true };
  const saved = captureScenarioApplyRollbackSnapshot(options);
  const detached = captureScenarioApplyRollbackSnapshot();
  assert.notEqual(detached.runtimePoliticalTopology.arcs, arcs);
  assert.notEqual(detached.scenarioPoliticalChunkData.features[0].geometry.coordinates, geometry.coordinates);
  assert.notEqual(detached.activeScenarioMeshPack.meshes.opening_owner_borders.coordinates, mesh.coordinates);
  assert.equal(saved.runtimePoliticalTopology.arcs, arcs);
  assert.equal(saved.activeScenarioMeshPack.meshes.opening_owner_borders.coordinates, mesh.coordinates);
  assert.notEqual(saved.scenarioPoliticalChunkData.features[0].geometry, geometry);
  assert.equal(saved.scenarioPoliticalChunkData.features[0].geometry.coordinates, geometry.coordinates);

  topology.objects.land.arcs[0][0] = 9;
  properties.marker.coordinates[0] = 99;
  chunks.loadedChunkIds.length = 0;
  delete chunks.payloadByChunkId.land;
  appState.operationGraphics[0].geometry.coordinates[0][0] = 88;
  appState.activeScenarioId = "after";
  appState.runtimePoliticalTopology = null;
  appState.scenarioPoliticalChunkData = null;
  assert.ok(restoreScenarioApplyRollbackSnapshot(saved, options));
  assert.equal(appState.activeScenarioId, "before");
  assert.equal(appState.runtimePoliticalTopology.arcs, arcs);
  assert.equal(appState.runtimePoliticalTopology.objects.land.arcs[0][0], 0);
  assert.deepEqual(appState.activeScenarioChunks.loadedChunkIds, ["land"]);
  assert.equal(appState.activeScenarioChunks.payloadByChunkId.land.payload, appState.scenarioPoliticalChunkData);
  assert.equal(appState.activeScenarioChunks.mergedLayerPayloads.political, appState.scenarioPoliticalChunkData);
  const restored = appState.scenarioPoliticalChunkData.features[0];
  assert.equal(restored.geometry.coordinates, geometry.coordinates);
  assert.deepEqual(restored.properties.marker.coordinates, [3, 5]);
  assert.equal(appState.operationGraphics[0].geometry.coordinates[0][0], 7);
  restored.properties.name = "B";
  assert.equal(saved.scenarioPoliticalChunkData.features[0].properties.name, "A");
});

test("startup cache borrows published arcs until IndexedDB clones them and snapshots editable metadata immediately", () => {
  const arcs = [[[1, 2], [3, 4]]];
  const topology = { type: "Topology", arcs, objects: { political: {
    type: "LineString", arcs: [0], properties: { name: "original" },
  } } };
  const snapshot = createSerializableStartupScenarioBootstrapCorePayload({
    runtimeTopologyPayload: topology, manifest: { scenario_id: "a" },
  }).runtimeTopologyPayload;
  assert.equal(snapshot.arcs, arcs);
  topology.objects.political.properties.name = "changed";
  topology.objects.political.arcs.push(1);
  assert.equal(snapshot.objects.political.properties.name, "original");
  assert.deepEqual(snapshot.objects.political.arcs, [0]);
  const stored = structuredClone(snapshot);
  assert.notEqual(stored.arcs, arcs);
  assert.deepEqual(stored.arcs, arcs);
  const metadataOnly = { arcs: [[1, 2]] };
  const copy = createSerializableStartupScenarioBootstrapCorePayload({ runtimeTopologyPayload: metadataOnly });
  assert.notEqual(copy.runtimeTopologyPayload.arcs, metadataOnly.arcs);
});

test("persistent bootstrap hits also trim inactive bundles under memory pressure", async () => {
  const cache = { first: {}, recent: {}, current: {} };
  const state = { activeScenarioId: "current", scenarioBundleCacheById: cache, startupBootCacheState: {} };
  const bundle = { bundleLevel: "bootstrap" };
  const controller = createScenarioBundleRuntimeController({
    state, underMemoryPressure: () => true, normalizeScenarioId: id => id,
    normalizeScenarioBundleLevel: level => level, normalizeScenarioLanguage: () => "en",
    loadScenarioRegistry: async () => {}, getScenarioMetaById: () => ({ manifest_url: "manifest" }),
    loadScenarioJsonResourceWithTimeout: async () => ({ payload: { runtime_bootstrap_topology_url: "topology" } }),
    getScenarioGeoLocalePatchDescriptor: () => ({}), normalizeScenarioRuntimeShell: () => ({}),
    isStartupCacheEnabled: () => true, createStartupScenarioBootstrapCoreCacheKey: () => "key",
    readStartupCacheEntry: async () => ({ payload: { countriesPayload: {}, ownersPayload: {}, coresPayload: {} } }),
    hasScenarioRuntimeShellContract: () => true, createScenarioBootstrapBundleFromCache: () => bundle,
    recordScenarioPerfMetric() {},
  });
  const loaded = await controller.loadScenarioBundle("next", { bundleLevel: "bootstrap", d3Client: { json() {} } });
  assert.equal(loaded, bundle);
  assert.deepEqual(Object.keys(cache), ["current", "next"]);
  assert.equal(cache.next, bundle);
});

test("startup cache trims on write, protects the newest tied key and isolates kinds", async t => {
  // This test owns its connection. Other tests should not reuse the adapter.
  const { STARTUP_CACHE_KINDS, writeStartupCacheEntry, garbageCollectStartupCache } =
    await import("../js/core/startup_cache.js?retention-test");
  const { indexedDB, IDBKeyRange } = globalThis;
  t.after(() => {
    if (indexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = indexedDB;
    if (IDBKeyRange === undefined) delete globalThis.IDBKeyRange;
    else globalThis.IDBKeyRange = IDBKeyRange;
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1, 1) });
  const records = new Map();
  let transactions = 0;
  const store = {
    put: record => records.set(record.cacheKey, record),
    delete: key => records.delete(key),
    index: () => ({
      getAllKeys: kind => {
        const request = {};
        queueMicrotask(() => {
          request.result = [...records.values()].filter(row => row.kind === kind)
            .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.cacheKey.localeCompare(b.cacheKey))
            .map(row => row.cacheKey);
          request.onsuccess();
        });
        return request;
      },
    }),
  };
  globalThis.IDBKeyRange = { bound: ([kind]) => kind };
  globalThis.indexedDB = { open() {
    const request = { result: { transaction() {
      transactions++;
      const tx = { objectStore: () => store };
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete()));
      return tx;
    } } };
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
  const kind = STARTUP_CACHE_KINDS.SCENARIO_BOOTSTRAP_CORE;
  const put = (cacheKey, k = kind) => writeStartupCacheEntry({
    kind: k, cacheKey, payload: {}, maxEntriesPerKind: 2, search: "",
  });
  await put("locale", STARTUP_CACHE_KINDS.LOCALIZATION);
  await put("z");
  await put("y");
  await put("a");
  assert.equal(transactions, 4);
  assert.deepEqual([...records.keys()], ["locale", "z", "a"]);
  const result = await garbageCollectStartupCache({ keepKinds: [kind], maxEntriesPerKind: 0, search: "" });
  assert.deepEqual(result.deletedKeys, ["a", "z"]);
  assert.deepEqual([...records.keys()], ["locale"]);
});
