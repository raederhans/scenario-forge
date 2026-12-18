import test from "node:test";
import assert from "node:assert/strict";
import { createPhysicalViewportCacheOwner } from "../js/core/renderer/physical_viewport_cache_owner.js";

test("a source change prevents pending work for the same viewport from publishing", async () => {
  let snapshot = { key: "a", sourceKey: "source", layout: { pixelWidth: 20, pixelHeight: 10 },
    reference: { x: 1, y: 2, k: 2.5 } };
  const cache = { dirty: { physicalBase: true }, canvases: {} };
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const owner = createPhysicalViewportCacheOwner({
    readSnapshot: () => snapshot, readCache: () => cache,
    createCanvas: () => ({ getContext: () => ({}) }),
    yieldControl: () => gate, draw() {},
  });
  const pending = owner.prepare();
  snapshot = { ...snapshot, sourceKey: "new-source" };
  owner.prepare();
  finish();
  await pending;
  assert.equal(owner.takeReady(), null);
  await owner.prepare();
  assert.equal(owner.takeReady().sourceKey, "new-source");
});

test("page pressure releases past viewports without touching a ready candidate or the active surface", async () => {
  let snapshot, capacity = 1600, accounted = 0;
  const cache = { dirty: { physicalBase: false }, canvases: {} };
  const owner = createPhysicalViewportCacheOwner({
    readSnapshot: () => snapshot, readCache: () => cache,
    createCanvas: () => ({ getContext: () => ({}) }), yieldControl() {}, draw() {},
    canRetain: bytes => accounted + bytes <= capacity, onResource: bytes => { accounted = bytes; },
  });
  async function prepare(key) {
    snapshot = { key, sourceKey: "map", layout: { pixelWidth: 20, pixelHeight: 10 } };
    await owner.prepare();
  }
  function commit() {
    const job = owner.takeReady(), previous = cache.canvases.physicalBase;
    cache.canvases.physicalBase = job.canvas;
    return owner.noteCommitted(job, previous);
  }

  await prepare("first");
  commit();
  const first = cache.canvases.physicalBase;
  await prepare("second");
  assert.equal(commit(), true);
  const second = cache.canvases.physicalBase;
  assert.equal(accounted, 800);
  await prepare("third");
  capacity = 0;
  owner.trimInactive();
  assert.equal(first.width, 1);
  assert.equal(second.width, 20);
  assert.equal(accounted, 800);
  assert.equal(commit(), false);
  assert.equal(owner.getCurrentCommittedSnapshot().key, "third");
  assert.equal(accounted, 0);
  capacity = 1600;
  await prepare("fourth");
  assert.equal(commit(), true);
  assert.equal(owner.getStats().inactiveBytes, 800);
});
