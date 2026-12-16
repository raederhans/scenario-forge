import assert from "node:assert/strict";
import test from "node:test";
import { createScenarioChunkPayloadLoader } from "../js/core/scenario/chunk_payload_loader.js";
import { resetScenarioChunkRuntimeState } from "../js/core/state/actions/scenario_chunk_runtime_actions.js";

function fixture() {
  const state = { activeScenarioId: "a" };
  resetScenarioChunkRuntimeState(state, { scenarioId: "a" });
  let reject, markStarted;
  const started = new Promise((yes) => { markStarted = yes; });
  let loadCount = 0;
  const pending = new Promise((_, no) => { reject = no; });
  const loader = createScenarioChunkPayloadLoader({
    runtimeState: state,
    normalizeScenarioId: (id) => String(id || "").trim(),
    getScenarioBundleId: (bundle) => bundle.id,
    loadScenarioChunkFile: () => { loadCount += 1; markStarted(); return pending; },
  });
  const bundle = { id: "a" };
  const meta = { id: "political.detail.a", layer: "political", url: "a.json" };
  return { state, loader, bundle, meta, reject, started, loadCount: () => loadCount };
}

test("reused request settles the current generation after the original failure continuation", async () => {
  const f = fixture();
  const original = f.loader.loadScenarioChunkPayload(f.bundle, f.meta);
  const originalResult = assert.rejects(original, /network/);
  // Admission is queued; the generation contract starts once fetch runs.
  await f.started;
  const cached = f.bundle.chunkPayloadPromisesById[f.meta.id];
  f.loader.resetScenarioChunkRequests("a");
  resetScenarioChunkRuntimeState(f.state, { scenarioId: "a" });
  const reused = f.loader.loadScenarioChunkPayload(f.bundle, f.meta);
  const reusedResult = assert.rejects(reused, /network/);
  assert.equal(f.loadCount(), 1);
  assert.equal(f.bundle.chunkPayloadPromisesById[f.meta.id], cached);
  f.reject(new Error("network"));

  await Promise.resolve();
  // The original generation must not complete/fail/finish the new observer.
  assert.equal(f.state.runtimeChunkLoadState.inFlightByChunkId[f.meta.id], true);
  assert.equal(f.state.runtimeChunkLoadState.errorByChunkId[f.meta.id], undefined);
  await Promise.all([originalResult, reusedResult]);
  assert.equal(f.state.runtimeChunkLoadState.inFlightByChunkId[f.meta.id], undefined);
  assert.equal(f.state.runtimeChunkLoadState.errorByChunkId[f.meta.id], "network");
  assert.equal(f.bundle.chunkPayloadPromisesById[f.meta.id], undefined);
});

test("political delivery retries only the compatible base and invalidates a reused chunk id on digest change", async () => {
  const runtimeState = { activeScenarioId: "a" };
  resetScenarioChunkRuntimeState(runtimeState, { scenarioId: "a" });
  const calls = [];
  const bundle = { id: "a" };
  const loader = createScenarioChunkPayloadLoader({
    runtimeState,
    normalizeScenarioId: String,
    getScenarioBundleId: value => value.id,
    loadScenarioChunkFile: async url => {
      calls.push(url);
      if (url === "abort") throw new DOMException("cancelled", "AbortError");
      if (url === "missing") throw new Error("404");
      return { payload: { type: "FeatureCollection", features: [], geometry_set_id: "v", source: url } };
    },
  });
  const meta = { id: "base", layer: "political", dataFormat: "political-topology-v2", geometrySetId: "v",
    url: "missing", fallbackUrl: "legacy", baseSha256: "A" };
  const first = await loader.loadScenarioChunkPayload(bundle, meta);
  assert.equal(first.payload.source, "legacy");
  const legacy = { id: meta.id, layer: meta.layer, geometrySetId: "v",
    dataFormat: "political-topology-v1", url: "legacy", sha256: "A" };
  assert.equal(await loader.loadScenarioChunkPayload(bundle, legacy), first);
  assert.deepEqual(calls, ["missing", "legacy"]);
  const next = await loader.loadScenarioChunkPayload(bundle, { ...meta, baseSha256: "B", url: "fresh" });
  assert.equal(next.payload.source, "fresh");
  await assert.rejects(loader.loadScenarioChunkPayload(bundle, { ...meta, baseSha256: "C", url: "abort" }),
    { name: "AbortError" });
  assert.deepEqual(calls, ["missing", "legacy", "fresh", "abort"]);
  assert.equal(bundle.chunkPayloadCacheById.base, undefined);
});
