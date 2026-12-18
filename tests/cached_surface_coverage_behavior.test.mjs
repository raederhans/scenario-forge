import assert from "node:assert/strict";
import test from "node:test";
import { coversViewport, getSurfaceCoverage, intersectCoverage, transformCoverage } from "../js/core/renderer/cached_surface_coverage.js";
import { createInteractionBorderSnapshotOwner } from "../js/core/renderer/interaction_border_snapshot_owner.js";
import { calculateRenderPassSurfaceLayout } from "../js/core/renderer/render_cache_surface_resources.js";
import { RENDER_PASS_OVERSCAN_RATIO_PER_SIDE } from "../js/core/map_renderer/render_pass_catalog.js";

const origin = { x: 0, y: 0, k: 1 };

test("painted margins support short/reverse pans but reject exposed edges and zoom-out", () => {
  const coverage = getSurfaceCoverage({ width: 1500, height: 1050 }, { offsetX: 100, offsetY: 50, dpr: 1.5 });
  assert.deepEqual(coverage, { minX: -100, minY: -50, maxX: 900, maxY: 650 });
  for (const x of [-100, 0, 100]) assert.equal(coversViewport(transformCoverage(coverage, origin, { ...origin, x }), 800, 600), true);
  for (const x of [-101, 101, 300]) assert.equal(coversViewport(transformCoverage(coverage, origin, { ...origin, x }), 800, 600), false);
  assert.equal(coversViewport(transformCoverage(coverage, origin, { x: 200, y: 150, k: 0.5 }), 800, 600), false);
  assert.equal(coversViewport(transformCoverage(coverage, origin, { x: -400, y: -300, k: 2 }), 800, 600), true);
  assert.equal(coversViewport(null, 800, 600), false);
  assert.equal(coversViewport({ ...coverage, maxX: NaN }, 800, 600), false);
});

test("compositing into a larger canvas cannot manufacture painted coverage", () => {
  const padded = { minX: -100, minY: -50, maxX: 900, maxY: 650 };
  const viewportOnly = { minX: 0, minY: 0, maxX: 800, maxY: 600 };
  const actual = intersectCoverage(padded, viewportOnly);
  assert.deepEqual(actual, viewportOnly);
  assert.equal(coversViewport(transformCoverage(actual, origin, { ...origin, x: 1 }), 800, 600), false);
});

test("capped pass backings preserve the full usable margin on all four edges at fractional DPR", () => {
  for (const dpr of [1, 1.25, 1.5, 1.75, 2]) {
    const args = { width: 1921, height: 1081, dpr, overscanRatio: RENDER_PASS_OVERSCAN_RATIO_PER_SIDE };
    const full = calculateRenderPassSurfaceLayout(args);
    const layout = calculateRenderPassSurfaceLayout({ ...args, overscanLimitPx: 96 });
    assert.ok(layout.pixelWidth * layout.pixelHeight < full.pixelWidth * full.pixelHeight * 0.8);
    const coverage = getSurfaceCoverage({ width: layout.pixelWidth, height: layout.pixelHeight }, layout);
    for (const x of [-96, 96]) for (const y of [-96, 96]) {
      assert.ok(coversViewport(transformCoverage(coverage, origin, { x, y, k: 1 }), args.width, args.height));
    }
    assert.equal(coversViewport(transformCoverage(coverage, origin, { x: 97, y: 0, k: 1 }), args.width, args.height), false);
    const producer = calculateRenderPassSurfaceLayout({ ...args, overscanLimitPx: 96, paintOverscanPx: 120 });
    assert.equal(producer.offsetX, 120);
    const small = { ...args, width: 400, height: 240 };
    assert.deepEqual(calculateRenderPassSurfaceLayout({ ...small, overscanLimitPx: 96 }), calculateRenderPassSurfaceLayout(small));
  }
});

test("border snapshots are built only when a fallback consumes that cache's latest gesture", () => {
  let draws = 0;
  const captures = [];
  const context = {
    save() {}, restore() {}, setTransform() {}, translate() {}, scale() {}, drawImage() { draws++; },
  };
  const cache = { borderSnapshot: { canvas: { getContext: () => context } } };
  let current = cache;
  const owner = createInteractionBorderSnapshotOwner({
    state: { width: 800, height: 600, dpr: 1.25, landData: { features: [{}] } },
    getters: { getContext: () => context, getRenderPassCacheState: () => current },
    helpers: {
      cloneZoomTransform: transform => ({ ...transform }),
      drawBordersPass: k => captures.push(k),
    },
  });

  const start = { ...origin, k: 2 };
  owner.requestInteractionBorderSnapshot(origin);
  owner.requestInteractionBorderSnapshot(start);
  start.k = 3;
  assert.deepEqual(captures, []);
  current = { borderSnapshot: {} };
  assert.equal(owner.drawInteractionBorderSnapshot(start), false);
  current = cache;
  assert.equal(owner.drawInteractionBorderSnapshot(start), true);
  assert.equal(cache.borderSnapshot.referenceTransform.k, 2);
  assert.equal(owner.drawInteractionBorderSnapshot(start), true);
  assert.deepEqual(captures, [2]);
  assert.equal(draws, 2);

  owner.requestInteractionBorderSnapshot(origin);
  owner.invalidateInteractionBorderSnapshot("scene-change");
  assert.equal(owner.drawInteractionBorderSnapshot(origin), false);
  assert.deepEqual(captures, [2]);
});
