import assert from "node:assert/strict";
import test from "node:test";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { terrainProjection } from "../js/core/globe/globe_terrain.js";
import { visibleMonument } from "../js/core/globe/globe_terrain_sites.js";
import { layoutTerrainLabels } from "../js/core/globe/globe_terrain_labels.js";

const tower = { name: "东方明珠", kind: "monument", coordinates: [121.4952, 31.2419], heightMeters: 468, minZoom: 32 };
function frameAt(zoom, cssHeight = 590) {
  const matrix = createGlobeCamera(tower.coordinates).writeMatrix(new Float32Array(9));
  const projection = terrainProjection(matrix, zoom, 68, 27, 6);
  const sy = 1 / (.95 * zoom);
  return { ...projection, zoom, cssWidth: 1280, cssHeight, sx: 1280 / cssHeight * sy, sy };
}

test("landmarks require both a close view and a readable projected footprint", () => {
  assert.equal(visibleMonument(tower, frameAt(24, 2160)), false);
  assert.equal(visibleMonument(tower, frameAt(32, 240)), false);
  assert.equal(visibleMonument(tower, frameAt(60)), true);
  assert.equal(visibleMonument(tower, frameAt(300, 240)), true);
  assert.equal(visibleMonument({ ...tower, minZoom: 80 }, frameAt(60)), false);
  assert.equal(visibleMonument({ ...tower, coordinates: [-58.5, -31.24] }, frameAt(300)), false);
});

test("labels reserve space above tall models and suppress overlapping and distant anchors", () => {
  const city = { name: "上海", rank: "metropolis", coordinates: [121.45, 31.22] };
  const items = [tower, { ...tower, name: "邻近地标" }, city, { ...city, coordinates: [0, 0] }];
  const close = layoutTerrainLabels(frameAt(300), items);
  assert.deepEqual(close.map(p => p.item.name), ["东方明珠", "上海"]);
  assert.ok(close[1].cy - close[0].cy >= 35);
  assert.equal(layoutTerrainLabels(frameAt(300), [tower, { ...city, coordinates: tower.coordinates }]).length, 1);
  assert.deepEqual(layoutTerrainLabels(frameAt(20), items).map(p => p.item.name), ["上海"]);
});
