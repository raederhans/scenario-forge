import assert from "node:assert/strict";
import test from "node:test";
import { closestBorderNeighbor, traceBorder } from "../js/core/divisions/borders.js";
import { closestPointOnBorder, closestPointOnBorderPath, sliceBorderPath } from "../js/core/divisions/front_border_geometry.js";

test("picking two projected endpoints keeps the intervening vertices and their direction", () => {
  const path = [[0, 0], [0, 2], [2, 2], [2, 5]];
  const start = closestPointOnBorderPath(path, [0.01, 1], 5);
  const end = closestPointOnBorderPath(path, [1.99, 4], 5);
  const expected = [[0, 1], [0, 2], [2, 2], [2, 4]];
  const sliced = sliceBorderPath(path, start, end);
  assert.deepEqual(sliced, expected);
  sliced[1][0] = 99;
  assert.deepEqual(path[1], [0, 2]);
  assert.deepEqual(sliceBorderPath(path, end, start), expected.reverse());
  assert.deepEqual(sliceBorderPath(path, start, start), []);
  assert.equal(closestPointOnBorderPath(path, [1, 4], 5), null);
});

test("border hit testing distinguishes disconnected pieces and handles the date line locally", () => {
  const paths = [[[10, 0], [12, 0]], [[179, 0], [-179, 0]]];
  assert.equal(closestPointOnBorder(paths, [10.5, 0.05], 10).pathIndex, 0);
  const dateLine = closestPointOnBorder(paths, [-179.5, 0.02], 10);
  assert.equal(dateLine.pathIndex, 1);
  assert.deepEqual(dateLine.point, [-179.5, 0]);
  assert.equal(closestPointOnBorder(paths, [0, 0], 100), null);
});

test("automatic nearest neighbor uses the shared land line close to the pointer and never a nearby coastline", () => {
  const box = (id, x0, x1, y0, y1, properties = {}) => ({
    type: "Feature", properties: { id, ...properties },
    geometry: { type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] },
  });
  const state = {
    activeScenarioId: "test", mapSemanticMode: "political",
    landData: { type: "FeatureCollection", features: [
      box("center", 0, 1, 0, 4), box("south", -1, 0, 0, 2), box("north", -1, 0, 2, 4),
      box("sea", 1, 1.05, 0, 4, { geometry_role: "strait" }), box("island", 1.05, 2, 0, 4),
    ] },
    scenarioBaselineOwnersByFeatureId: { center: "AAA", south: "BBB", north: "CCC", sea: "DDD", island: "EEE" },
  };
  const hit = closestBorderNeighbor(state, "AAA", [0.02, 3], 6);
  assert.equal(hit.neighborTag, "CCC");
  assert.equal(closestBorderNeighbor(state, "AAA", [0.02, 1], 6).neighborTag, "BBB");
  assert.equal(closestBorderNeighbor(state, "AAA", [1.03, 2], 6), null);
  const [path] = traceBorder(state, "AAA", hit.neighborTag);
  const start = closestPointOnBorderPath(path, [0.02, 2.5], 6);
  const end = closestPointOnBorderPath(path, [0.03, 3.8], 6);
  assert.deepEqual(sliceBorderPath(path, start, end), [[0, 2.5], [0, 3.8]]);
});
