import assert from "node:assert/strict";
import test from "node:test";
import { normalizeScenarioChunkManifest } from "../js/core/scenario_chunk_manager.js";
import { createChunkLoadScheduler } from "../js/core/scenario/chunk_load_scheduler.js";
import { createScenarioChunkPayloadLoader } from "../js/core/scenario/chunk_payload_loader.js";
import { resetScenarioChunkRuntimeState } from "../js/core/state/actions/scenario_chunk_runtime_actions.js";

function fixture() {
  const runtimeState = { activeScenarioId: "tno" };
  resetScenarioChunkRuntimeState(runtimeState, { scenarioId: "tno" });
  const chunkRegistry = normalizeScenarioChunkManifest({ chunks: [
    { id: "world", url: "world", layer: "political", lod: "coarse", global_coverage: true,
      geometry_set_id: "set1", cache_byte_size: 100 },
    { id: "part", url: "part", layer: "political", lod: "detail", feature_count: 2,
      data_format: "political-detail-delta-v1", geometry_set_id: "set1", delta_base_id: "world" },
  ] });
  const bundle = { id: "tno", chunkRegistry };
  const [world, part] = chunkRegistry.chunks;
  const geometry = { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] };
  const base = { type: "FeatureCollection", geometry_set_id: "set1", features: [
    { type: "Feature", id: 0, properties: { id: "X", name: "base" }, geometry, sphericalArea: 0.125 },
  ] };
  const delta = { type: "PoliticalDetailDelta", version: 1, base_id: "world",
    geometry_set_id: "set1", chunk_id: "part", collection: { type: "FeatureCollection", features: [
      { type: "Feature", id: 1, properties: { id: "Y" }, geometry: { type: "MultiPolygon", coordinates: [geometry.coordinates] } },
      { type: "Feature", id: 38, properties: { id: "X", name: "detail" }, geometry: 0 },
    ] } };
  const payloads = { world: base, part: delta };
  const requests = [];
  const loader = createScenarioChunkPayloadLoader({
    runtimeState, normalizeScenarioId: String, getScenarioBundleId: b => b.id,
    loadScheduler: createChunkLoadScheduler({ maxConcurrent: 1, maxInFlightBytes: 1 }),
    loadScenarioChunkFile: async url => {
      requests.push(url);
      return { payload: await payloads[url] };
    },
  });
  return { loader, runtimeState, bundle, world, part, delta, base, requests, payloads };
}

test("delta-first loading shares the global base even under single-slot admission", async () => {
  const { loader, bundle, part, world, base, delta, requests } = fixture();
  const [entries, joined] = await Promise.all([
    loader.loadScenarioChunkPayloadEntries(bundle, [part, world]),
    loader.loadScenarioChunkPayload(bundle, part),
  ]);
  assert.deepEqual(requests, ["world", "part"]);
  assert.equal(entries[0].payload, joined);
  const [own, reused] = joined.payload.features;
  assert.deepEqual(own, delta.collection.features[0]);
  assert.deepEqual(reused, { type: "Feature", id: 38, properties: { id: "X", name: "detail" },
    geometry: base.features[0].geometry });
  assert.notEqual(reused.geometry, base.features[0].geometry);
  assert.equal(reused.geometry.coordinates, base.features[0].geometry.coordinates);
  assert.equal(reused.sphericalArea, 0.125);
  assert.equal(delta.collection.features[1].geometry, 0);
  assert.equal(await loader.loadScenarioChunkPayload(bundle, part), joined);
  assert.equal(loader.getLoadSchedulerStats().peakActive, 1);
});

test("a stale or corrupt detail never enters the cache and can be retried", async () => {
  const { loader, bundle, part, delta, requests, payloads, runtimeState } = fixture();
  for (const bad of [{ ...delta, version: 2 }, { ...delta, chunk_id: "other" },
    { ...delta, geometry_set_id: "old" }, { ...delta, base_id: "other" }, delta.collection]) {
    payloads.part = bad;
    await assert.rejects(loader.loadScenarioChunkPayload(bundle, part), /mismatch/);
    assert.equal(bundle.chunkPayloadCacheById.part, undefined);
  }
  payloads.part = structuredClone(delta);
  payloads.part.collection.features[1].properties.id = "wrong-id";
  await assert.rejects(loader.loadScenarioChunkPayload(bundle, part), /reference/);
  assert.equal(runtimeState.runtimeChunkLoadState.inFlightByChunkId.part, undefined);
  payloads.part = delta;
  const loaded = await loader.loadScenarioChunkPayload(bundle, part);
  assert.equal(loaded.payload.features.length, 2);
  assert.equal(requests.filter(url => url === "world").length, 1);
});

test("invalid dependencies and stale bases fail before detail admission", async () => {
  const { loader, bundle, part, world, requests, payloads, base } = fixture();
  world.deltaBaseId = "part";
  await assert.rejects(loader.loadScenarioChunkPayload(bundle, part), /dependency/);
  assert.deepEqual(requests, []);
  world.deltaBaseId = "";
  payloads.world = { ...base, geometry_set_id: "stale" };
  await assert.rejects(loader.loadScenarioChunkPayload(bundle, part), /mismatch/);
  assert.equal(bundle.chunkPayloadCacheById.world, undefined);
  payloads.world = base;
  await loader.loadScenarioChunkPayload(bundle, part);
  assert.deepEqual(requests, ["world", "world", "part"]);
});

test("switching scenarios while awaiting a base cancels the dependent detail", async () => {
  const { loader, bundle, part, payloads, base, requests } = fixture();
  let resolve;
  payloads.world = new Promise(done => { resolve = done; });
  const pending = loader.loadScenarioChunkPayload(bundle, part);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ["world"]);
  loader.resetScenarioChunkRequests("elsewhere");
  resolve(base);
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(requests, ["world"]);
  assert.deepEqual(bundle.chunkPayloadPromisesById, {});
  assert.deepEqual(bundle.chunkPayloadCacheById, {});
});

test("a newer geometry set cannot reuse a cached or in-flight detail under the same ID", async () => {
  const { loader, bundle, part, world, payloads, base, delta, requests } = fixture();
  let resolve;
  payloads.part = new Promise(done => { resolve = done; });
  const first = loader.loadScenarioChunkPayload(bundle, part);
  await new Promise(done => setImmediate(done));
  const updated = { ...part, geometrySetId: "set2" };
  world.geometrySetId = updated.geometrySetId;
  const joined = loader.loadScenarioChunkPayload(bundle, updated);
  resolve(delta);
  await first;
  await assert.rejects(joined, /version changed/);
  payloads.world = { ...base, geometry_set_id: "set2" };
  payloads.part = { ...delta, geometry_set_id: "set2" };
  await loader.loadScenarioChunkPayload(bundle, updated);
  assert.deepEqual(requests, ["world", "part", "world", "part"]);
});
