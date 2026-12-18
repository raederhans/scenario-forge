import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createPoliticalPathCacheOwner } from "../js/core/renderer/political_path_cache_owner.js";
import { createRuntimeResourceBudget } from "../js/core/runtime_resource_budget.js";

test("surface admission follows changed reports, releases and failed updates without drifting", () => {
  const budget = createRuntimeResourceBudget({ softLimitBytes: 100 });
  const active = Symbol(), candidate = Symbol();
  const totals = [];
  budget.subscribe(() => totals.push(budget.snapshot().estimatedBytes));
  budget.update(active, { bitmaps: 45, gpuTextures: 15, workerGeometry: null });
  assert.equal(budget.admitSpeculative(40).admitted, true);
  assert.equal(budget.admitSpeculative(41).admitted, false);
  budget.update(candidate, { gpuTextures: 55 });
  budget.update(candidate, { gpuTextures: 55 });
  assert.equal(budget.snapshot().pressure, true);
  assert.throws(() => budget.update(active, { bitmaps: 2, gpuTextures: -1 }), TypeError);
  assert.equal(budget.snapshot().estimatedBytes, 115);
  budget.update(active, { bitmaps: 10 });
  assert.equal(budget.admitSpeculative(35).admitted, true);
  budget.release(candidate);
  budget.release(candidate);
  budget.update(active, {});
  assert.deepEqual(totals, [60, 115, 65, 10, 0]);
  assert.equal(budget.snapshot().peakEstimatedBytes, 115);
  assert.equal(budget.snapshot().ownerCount, 0);
});

test("navigation pressure checks observe the same boundary as the diagnostic report", () => {
  const budget = createRuntimeResourceBudget({ softLimitBytes: 100 });
  const owner = Symbol();
  const observations = [];
  budget.subscribe(() => observations.push([budget.isUnderPressure(), budget.snapshot().pressure]));
  for (const bytes of [99, 100, 101, 60]) budget.update(owner, { projectedPaths: bytes });
  budget.release(owner);
  assert.deepEqual(observations, [[false, false], [true, true], [true, true], [false, false], [false, false]]);
});

test("political path warmup defers the spatial scan and respects page pressure between slices", t => {
  const oldD3 = globalThis.d3;
  globalThis.d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
  t.after(() => { if (oldD3) globalThis.d3 = oldD3; else delete globalThis.d3; });
  const budget = createRuntimeResourceBudget({ softLimitBytes: 1024 });
  const active = Symbol(), cache = {}, jobs = new Set(), built = [];
  const state = { renderPhase: "idle", zoomTransform: { k: 1, x: 0, y: 0 }, width: 100, height: 100 };
  const items = Array.from({ length: 800 }, (_, i) => {
    const id = String(800 - i), x = 50 + Number(id);
    return { id, minX: x, maxX: x, minY: 50, maxY: 50, drawOrder: i,
      feature: { id, geometry: { type: "Point", coordinates: [0, 0] } } };
  });
  let scans = 0;
  const next = () => {
    const [job] = jobs;
    jobs.delete(job);
    job();
  };
  const owner = createPoliticalPathCacheOwner(state, {
    resourceBudget: budget, RENDER_PHASE_IDLE: "idle", rendererSurfaceHost: {
      getPathCanvas() { built.push("path"); return null; },
    },
    getRenderPassCacheState: () => cache, getViewportRenderSignature: () => "view",
    cloneZoomTransform: x => ({ ...x }), areZoomTransformsEquivalent: (a, b) => a.k === b.k,
    scheduleDeferredWork(job) { jobs.add(job); return job; }, cancelDeferredWork: job => jobs.delete(job),
    incrementPerfCounter() {}, recordRenderPerfMetric() {}, nowMs: () => 0,
    screenRectToProjectedRect: rect => rect,
    collectLandSpatialItemsForProjectedRects() { scans++; return { items }; },
  });
  owner.schedulePoliticalPathWarmup();
  assert.equal(scans, 0);
  owner.cancelPoliticalPathWarmup("gesture");
  assert.equal(jobs.size, 0);
  owner.schedulePoliticalPathWarmup();
  state.zoomTransform.k = 2;
  next();
  assert.equal(scans, 0);
  owner.schedulePoliticalPathWarmup();
  next();
  assert.equal(scans, 1);
  assert.deepEqual(cache.politicalPathWarmupQueue.map(item => item.id),
    Array.from({ length: 512 }, (_, i) => String(i + 1)));
  assert.equal(items[0].id, "800");
  budget.update(active, { bitmaps: 1024 });
  next();
  assert.equal(jobs.size, 0);
  assert.equal(cache.politicalPathWarmupQueue.length, 0);
  assert.equal(owner.schedulePoliticalPathWarmup(), false);
  assert.equal(scans, 1);
  budget.update(active, { bitmaps: 1000 });
  owner.schedulePoliticalPathWarmup();
  next();
  next();
  assert.equal(built.length, 0, "a new path would exceed the remaining 24 bytes");
  budget.release(active);
  next();
  assert.ok(built.length > 0);
  owner.cancelPoliticalPathWarmup();
  assert.equal(jobs.size, 0);
});
