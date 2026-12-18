import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createPoliticalIdRasterWorkerClient } from "../js/core/political_id_raster_worker_client.js";
import { createPoliticalIdRasterWorkerRuntime } from "../js/workers/political_id_raster.worker.js";
import { isPackedRasterGeometry } from "../js/core/renderer/packed_geometry.js";
const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");

const entry = (id = "a", geometryVersion = 1) => ({ id, geometryVersion, code: 1,
  feature: { type: "LineString", coordinates: [[0, 0], [1, 1]] },
  bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 } });
const packet = (entries = [entry()], geometryNamespace = "scene") => ({ entries, geometryNamespace,
  density: 1, width: 1, height: 1, projectionOptions: { factory: "geoEqualEarth", scale: 1, translate: [0, 0] } });

function harness(options = {}) {
  const inputs = [];
  let activeRuntime;
  const client = createPoliticalIdRasterWorkerClient({ isSupported: () => true,
    isUnderPressure: options.isUnderPressure, workerCount: 1, createWorker: () => {
    const worker = {
      postMessage(message, transfer = []) {
        const data = structuredClone(message, { transfer });
        runtime.handleMessage(data);
      },
      terminate() { runtime.dispose(); },
    };
    const runtime = createPoliticalIdRasterWorkerRuntime({
      projectionApi: d3, geometryCacheMaxBytes: options.geometryCacheMaxBytes,
      postMessage: (data, transfer = []) => {
        const cloned = structuredClone(data, { transfer });
        if (cloned.value) options.onSync?.();
        worker.onmessage?.({ data: cloned });
      },
      buildTile: async input => {
        inputs.push(input);
        for (const item of input.entries) assert.equal(isPackedRasterGeometry(item.feature), true);
        await options.onBuild?.(input);
        return { codes: new Uint32Array([1]), edgeIds: new Uint32Array(), edgeWeights: new Float32Array() };
      },
    });
    activeRuntime = runtime;
    return worker;
  } });
  return { client, inputs, getRuntime: () => activeRuntime };
}

test("a replacement uses the new geometry version", async () => {
  const h = harness();
  try {
    await h.client.request(packet());
    await h.client.request(packet([entry("a", 2)]));
    assert.equal(h.inputs.at(-1).entries[0].geometryVersion, 2);
  } finally { h.client.dispose(); }
});

test("small tile changes reuse the resident index and invalidate only displaced paths", async t => {
  const h = harness({ onBuild: input => {
    for (const item of input.entries) input.getCachedPath(item, () => ({}));
  } });
  t.after(() => h.client.dispose());
  const ids = Array.from({ length: 500 }, (_, i) => "region-" + i);
  await h.client.request(packet(ids.map(id => entry(id))));
  const update = await h.client.request(packet([entry(ids[0], 2), entry(ids[1])]));
  assert.equal(update.stats.pathCacheHits, 1);
  assert.equal(update.stats.pathBuilds, 1);
  assert.equal(update.stats.pathCacheEntries, ids.length);
  assert.equal(h.client.getStats().geometryAckEntries, ids.length);
  await h.client.releaseGeometry([ids[2]]);
  assert.equal(h.client.getStats().geometryAckEntries, ids.length + 1);
  const back = await h.client.request(packet([entry(ids[2]), entry(ids[1])]));
  assert.equal(back.stats.pathCacheHits, 1);
  assert.equal(back.stats.pathBuilds, 1);
  assert.equal(h.client.getStats().geometryUploads, ids.length + 2);
  await h.client.request(packet([entry(ids[2])], "other"));
  assert.equal(h.client.getStats().geometryUploads, ids.length + 3);
  assert.equal(h.getRuntime().getPathCacheStats().pathCacheEntries, 1);
});

test("pressure evicts inactive geometry, keeps the current tile pinned and respects the hard cap", async t => {
  let pressure = false;
  // Four two-point lines fit. Under pressure the inactive working set shrinks.
  const h = harness({ geometryCacheMaxBytes: 1200, isUnderPressure: () => pressure });
  t.after(() => h.client.dispose());
  const load = ids => h.client.request(packet(Array.from(ids, id => entry(id))));
  await load("abcd");
  const before = h.client.getStats().residentGeometryBytes;
  await load("b");
  pressure = true;
  await load("e");
  assert.equal(h.client.getStats().residentGeometryBytes, before / 2);
  await load("be");
  assert.equal(h.client.getStats().geometryUploads, 5);
  await load("abc");
  assert.equal(h.client.getStats().geometryUploads, 7);
  assert.equal(h.client.getStats().residentGeometryBytes, 3 * before / 4);
  await assert.rejects(load("abcde"), /exceeds worker budget/);
  assert.equal(h.getRuntime().getGeometryStats().residentGeometryBytes, 3 * before / 4);
  await load("abc");
  assert.equal(h.client.getStats().residentGeometryBytes, 3 * before / 4);
});

test("losing a committed delta rebuilds residency before the next tile", async t => {
  const cancel = new AbortController();
  let syncs = 0;
  const h = harness({ onSync: () => { if (++syncs === 2) cancel.abort(); } });
  t.after(() => h.client.dispose());
  await h.client.request(packet());
  await assert.rejects(h.client.request(packet([entry("a", 2)]), { signal: cancel.signal }), { name: "AbortError" });
  await h.client.request(packet([entry("a", 1)]));
  assert.equal(h.inputs.at(-1).entries[0].geometryVersion, 1);
  assert.equal(h.client.getStats().geometryUploads, 3);
  assert.equal(h.client.getStats().geometryDeltaSyncs, 0);
  assert.equal(h.client.getStats().geometryAckEntries, 2);
});

test("packed projected path streams equal D3 path commands without nested-array decoding", async () => {
  const oldPath = globalThis.Path2D;
  class Path {
    commands = [];
    moveTo(...args) { this.commands.push(["M", ...args]); }
    lineTo(...args) { this.commands.push(["L", ...args]); }
    closePath() { this.commands.push(["Z"]); }
    arc(...args) { this.commands.push(["A", ...args]); }
  }
  globalThis.Path2D = Path;
  const h = harness({ onBuild: input => {
    const actual = input.createProjectedPath(input.entries[0]);
    const expected = new Path();
    d3.geoPath(input.projection).context(expected)(entry().feature);
    assert.deepEqual(actual.commands, expected.commands);
  } });
  try { await h.client.request(packet()); }
  finally { h.client.dispose(); globalThis.Path2D = oldPath; }
});
