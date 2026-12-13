import assert from "node:assert/strict";
import test from "node:test";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { terrainProjection } from "../js/core/globe/globe_terrain.js";

const dot = (a, b) => a.reduce((acc, value, i) => acc + value * b[i], 0);

test("terrain zoom is isolated and its camera can frame the poles and antimeridian", () => {
  for (const center of [[0, 0], [179.9, -90], [-179.9, 90], [86.9, 27.96]]) {
    const camera = createGlobeCamera(center);
    camera.zoomTo(80);
    assert.equal(camera.zoom, 24);
    camera.setTerrain(true);
    camera.zoomTo(600);
    assert.equal(camera.zoom, 480);
    const matrix = camera.writeMatrix(new Float32Array(9));
    for (const zoom of [.6, 5, 20, 60, 160, 320, 480]) {
      for (const pitch of [0, 65, 82]) {
        for (const bearing of [-180, -90, 0, 20, 180]) {
          for (const heightScale of [1, 6, 24]) {
            const { axes, eye, height, extent, distance } = terrainProjection(matrix, zoom, pitch, bearing, heightScale);
            const right = axes.slice(0, 3), up = axes.slice(3, 6), back = axes.slice(6);
            for (const axis of [right, up, back]) assert.ok(Math.abs(Math.hypot(...axis) - 1) < 1e-6);
            assert.ok(Math.abs(dot(right, up)) + Math.abs(dot(up, back)) + Math.abs(dot(back, right)) < 1e-6);
            const target = eye.map((value, i) => value - distance * back[i]);
            assert.ok(dot(target, matrix.slice(6)) >= 1);
            assert.ok(Math.abs(dot(target, matrix.slice(0, 3))) < 1e-6);
            assert.ok(Math.abs(dot(target, matrix.slice(3, 6))) < 1e-6);
            assert.ok(Math.hypot(...eye) > 1 + height);
            const horizon = Math.acos(1 / Math.hypot(...eye));
            assert.ok(extent > horizon && extent < Math.PI);
          }
        }
      }
    }
    camera.setTerrain(false);
    assert.equal(camera.zoom, 24);
  }
});

test("a clockwise bearing rotates the projected right direction south, independent of pitch", () => {
  const matrix = createGlobeCamera([0, 0]).writeMatrix(new Float32Array(9));
  const { axes, eye } = terrainProjection(matrix, 40, 75, 90, 6);
  assert.ok(axes[1] < -.9999);
  assert.ok(eye[0] < 0);
  assert.ok(axes[5] > .96);
});
