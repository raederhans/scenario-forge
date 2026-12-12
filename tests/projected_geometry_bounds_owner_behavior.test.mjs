import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";

import { createProjectedGeometryBoundsOwner } from "../js/core/renderer/projected_geometry_bounds_owner.js";
import { markProjectionGeometryChanged } from "../js/core/renderer/projection_geometry_identity.js";
import { isPoliticalFeaturePathEntryCurrent } from "../js/core/renderer/political_path_cache_owner.js";

const sandbox = {};
vm.runInNewContext(fs.readFileSync(new URL("../vendor/d3.v7.min.js", import.meta.url), "utf8"), sandbox);
const { d3 } = sandbox;

test("polygon coordinate references reuse paths and bounds only within the same projection and shape", () => {
  let calls = 0, scenario = "a";
  const projection = p => p;
  const path = { bounds() { calls++; return [[1, 2], [3, 4]]; } };
  const owner = createProjectedGeometryBoundsOwner({ getters: {
    getActiveScenarioId: () => scenario, getProjection: () => projection, getBoundsPath: () => path,
  } });
  const geometry = { type: "Polygon", coordinates: [[[1, 2], [1, 4], [3, 4], [1, 2]]] };
  const entry = { path: {}, geometryRef: geometry };
  const first = owner.computeProjectedFeatureBounds(createFeature("a", geometry));
  const detail = createFeature("a", { ...geometry });
  assert.equal(isPoliticalFeaturePathEntryCurrent(entry, detail), true);
  assert.equal(owner.getProjectedFeatureBounds(detail, { allowCompute: false }), first);
  assert.equal(owner.computeProjectedFeatureBounds(detail), first);
  assert.equal(calls, 1);
  for (const changed of [{ ...geometry, type: "MultiPolygon" }, structuredClone(geometry)]) {
    const next = createFeature("a", changed);
    assert.equal(isPoliticalFeaturePathEntryCurrent(entry, next), false);
    assert.equal(owner.getProjectedFeatureBounds(next, { allowCompute: false }), null);
  }
  scenario = "b";
  assert.equal(owner.getProjectedFeatureBounds(detail, { allowCompute: false }), null);
  owner.computeProjectedFeatureBounds(detail);
  assert.equal(calls, 2);
});

test("multipart islands keep their components until geometry changes", () => {
  const projection = (p) => p;
  const owner = createProjectedGeometryBoundsOwner({ getters: { getProjection: () => projection } });
  const feature = { type: "Feature", id: "islands", geometry: { type: "MultiPolygon", coordinates: [
    [[[1, 2], [2, 3], [3, 2], [1, 2]]], [[[10, 20], [20, 30], [30, 20], [10, 20]]],
  ] } };
  const first = owner.collectFeatureHitGeometries(feature);
  assert.equal(owner.collectFeatureHitGeometries({ ...feature }), first);
  const replacement = owner.collectFeatureHitGeometries({ ...feature, geometry: structuredClone(feature.geometry) });
  assert.notEqual(replacement[0], first[0]);
});

function createFeature(id, geometry) {
  return {
    type: "Feature",
    id,
    properties: { id },
    geometry,
  };
}

test("sliced bounds stay private until commit and replace the old scene without publishing stale IDs", async () => {
  const state = { projectedBoundsById: new Map() };
  let scenario = "old", calls = 0, waterResets = 0, ticks = 0;
  const projection = p => p;
  const path = { bounds(feature) {
    calls++;
    const [x, y] = feature.geometry.coordinates[0][0];
    return [[x, y], [x + 1, y + 1]];
  } };
  const owner = createProjectedGeometryBoundsOwner({
    state,
    getters: { getActiveScenarioId: () => scenario, getProjection: () => projection, getBoundsPath: () => path },
    helpers: { getFeatureId: f => f.id, resetHostWaterPathCaches: () => waterResets++ },
  });
  const polygon = x => createFeature("shared", { type: "Polygon", coordinates: [[[x, 0], [x, 1], [x + 1, 1], [x, 0]]] });
  const old = polygon(0), next = polygon(10), other = polygon(20);
  const detail = createFeature("detail", { ...next.geometry });
  const previous = owner.getProjectedFeatureBounds(old);
  const candidate = await owner.prepareProjectedFeatureBoundsChunked({
    features: [next, null, detail, other], scenarioId: "new",
    nowMs: () => ticks += 3,
    yieldControl: async () => {
      assert.equal(owner.getProjectedFeatureBounds(old, { allowCompute: false }), previous);
      assert.equal(owner.getProjectedFeatureBounds(next, { allowCompute: false }), null);
      assert.equal(state.projectedBoundsById.get("shared"), previous);
      assert.equal(waterResets, 0);
    },
  });
  assert.equal(candidate.status, "prepared");
  assert.equal(candidate.yieldCount, 2);
  assert.equal(candidate.computedBounds, 2);
  scenario = "new";
  assert.equal(candidate.adopt(), true);
  assert.equal(candidate.adopt(), false);
  assert.equal(state.projectedBoundsById.get("shared"), previous);
  assert.equal(waterResets, 0);
  owner.resetPublishedBoundsCache();
  assert.equal(state.projectedBoundsById.size, 0);
  assert.equal(owner.getProjectedFeatureBounds(old, { allowCompute: false }), null);
  const firstHit = owner.getProjectedFeatureBounds(detail, { allowCompute: false });
  assert.equal(firstHit.minX, 10);
  assert.equal(owner.computeProjectedGeoBounds(next), firstHit);
  assert.equal(state.projectedBoundsById.get("detail"), firstHit);
  assert.equal(calls, 3);
  owner.resetPublishedBoundsCache();
  assert.equal(waterResets, 1);
});

test("cancelled or outdated bounds cannot be activated after a scenario or projection change", async () => {
  const projection = p => p;
  let path = { bounds: () => [[1, 1], [2, 2]] }, scenario = "old", current = true;
  const owner = createProjectedGeometryBoundsOwner({ getters: {
    getActiveScenarioId: () => scenario, getProjection: () => projection, getBoundsPath: () => path,
  } });
  const feature = createFeature("p", { type: "Point", coordinates: [0, 0] });
  const prepare = (yieldControl = async () => {}) => owner.prepareProjectedFeatureBoundsChunked({
    features: [feature], scenarioId: "new", isCurrent: () => current, yieldControl,
  });
  const cancelled = await prepare(async () => { current = false; });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.computedBounds, 0);
  current = true;
  assert.equal((await prepare()).adopt(), false);
  const superseded = await prepare();
  const changedProjection = await prepare();
  scenario = "new";
  assert.equal(superseded.adopt(), false);
  markProjectionGeometryChanged(projection);
  assert.equal(changedProjection.adopt(), false);
  const changedPath = await prepare();
  path = { bounds: () => [[5, 5], [6, 6]] };
  assert.equal(changedPath.adopt(), false);
  const abandoned = await prepare();
  current = false;
  assert.equal(abandoned.adopt(), false);
  owner.resetPublishedBoundsCache();
  assert.equal(owner.getProjectedFeatureBounds(feature, { allowCompute: false }), null);
  assert.equal(owner.getProjectedFeatureBounds(feature).minX, 5);
});

test("water sanitation preserves lake holes", () => {
  const owner = createProjectedGeometryBoundsOwner({ getters: { getD3: () => d3 } });
  const holed = { type: "Polygon", coordinates: [
    [[-10, -10], [-10, 10], [10, 10], [10, -10], [-10, -10]],
    [[-2, -2], [2, -2], [2, 2], [-2, 2], [-2, -2]],
  ] };
  const antimeridian = { type: "Polygon", coordinates: [
    [[170, -10], [170, 10], [-170, 10], [-170, -10], [170, -10]],
  ] };
  const reversed = { type: "Polygon", coordinates: [holed.coordinates[0].slice().reverse()] };
  const original = createFeature("WATER", { type: "GeometryCollection", geometries: [holed, antimeridian, reversed] });
  const [first] = owner.sanitizeWaterRegionFeatures([original]);
  assert.equal(first.geometry.type, "MultiPolygon");
  assert.deepEqual(first.geometry.coordinates, [holed.coordinates, antimeridian.coordinates]);
  assert.equal(d3.geoContains(first, [0, 0]), false, "the lake hole must remain empty");
  assert.equal(d3.geoContains(first, [5, 0]), true);
  assert.equal(d3.geoContains(first, [179, 0]), true);
});

test("projected dateline bounds match the native geographic path", () => {
  const projection = d3.geoEqualEarth().precision(0.1).scale(128).translate([380, 250]);
  const path = d3.geoPath(projection).pointRadius(2);
  const owner = createProjectedGeometryBoundsOwner({ getters: {
    getProjection: () => projection, getPathCanvas: () => path, getBoundsPath: () => path,
  } });
  const shape = { type: "LineString", coordinates: [[-179, 40], [179, 42]] };
  const expected = path.bounds(shape);
  const first = owner.computeProjectedGeoBounds(shape, { allowCoordinateFallback: false });
  assert.deepEqual([first.minX, first.minY, first.maxX, first.maxY],
    [expected[0][0], expected[0][1], expected[1][0], expected[1][1]]);
});

test("real D3 keeps the world-bounds check for edges that round onto a pole", () => {
  const owner = createProjectedGeometryBoundsOwner({ getters: { getD3: () => d3 } });
  const equator = [[-180, 0], [-90, 0], [0, 0], [90, 0], [180, 0]];
  // Neither arc reaches a pole, but D3 rounds each one's extreme onto it.
  const nearAntipodal = owner.getSphericalGeometryDiagnostics({ type: "MultiLineString", coordinates: [
    [[0, 89], [179.99999, 89]], [[0, -89], [179.99999, -89]], equator,
  ] });
  assert.equal(nearAntipodal.isWorldBounds, true);
  assert.equal(nearAntipodal.invalid, true);
});
