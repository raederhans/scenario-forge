import assert from "node:assert/strict";
import test from "node:test";
import {
  createGlobeCamera, GLOBE_MAX_ZOOM, GLOBE_MIN_ZOOM,
} from "../js/core/globe/globe_camera.js";

const matrixOf = (camera) => camera.writeMatrix(new Float64Array(9));
const frontOf = (camera) => [...matrixOf(camera).slice(6)];
const radians = (degrees) => degrees * Math.PI / 180;
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

function transform(matrix, point) {
  return [0, 1, 2].map((i) => point[0] * matrix[i] + point[1] * matrix[i + 3] + point[2] * matrix[i + 6]);
}

function close(actual, expected, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < tolerance,
    `index ${i}: ${value} should be within ${tolerance} of ${expected[i]}`));
}

test("globe starts at the requested longitude and latitude with north up and east to the right", () => {
  const longitude = radians(37), latitude = radians(48);
  const matrix = matrixOf(createGlobeCamera([37, 48]));
  close(transform(matrix, [0, 0, 1]), [
    Math.sin(longitude) * Math.cos(latitude),
    Math.sin(latitude),
    Math.cos(longitude) * Math.cos(latitude),
  ]);
  close(transform(matrix, [1, 0, 0]), [Math.cos(longitude), 0, -Math.sin(longitude)]);
  assert.ok(transform(matrix, [0, 1, 0])[1] > 0);
  close(frontOf(createGlobeCamera([-180, 20])), frontOf(createGlobeCamera([180, 20])));
});

test("terrain angles preserve the geographic matrix and zoom target and survive mode switches", () => {
  const camera = createGlobeCamera([86, 28]);
  const flat = camera.capturePose();
  assert.deepEqual(flat, { longitude: 86, tilt: 28, zoom: 1 });
  const target = matrixOf(camera);
  assert.equal(camera.terrain, false);
  assert.ok(camera.setTerrain(true));
  assert.equal(camera.setTerrain(true), false);
  close([camera.pitch, camera.bearing], [65, 0]);
  assert.ok(camera.setAngles(90, 535));
  assert.equal(camera.setAngles(82, 175), false);
  close([camera.pitch, camera.bearing], [82, 175]);
  camera.zoomTo(16, [.45, -.27]);
  close(matrixOf(camera), target);
  const saved = camera.capturePose();
  assert.ok(camera.setTerrain(false));
  close([camera.pitch, camera.bearing], [0, 0]);
  camera.reset();
  assert.deepEqual(camera.capturePose(), flat);
  camera.setTerrain(true);
  close([camera.pitch, camera.bearing], [82, 175]);
  camera.nudge(4, 1);
  camera.reset();
  assert.deepEqual(camera.capturePose(), { ...flat, pitch: 0, bearing: 0 });
  assert.ok(camera.setPose(saved));
  assert.deepEqual(camera.capturePose(), saved);
  assert.equal(camera.setPose({ ...saved, longitude: 42, bearing: NaN }), false);
  assert.equal(camera.setAngles(Infinity, 90), false);
  assert.deepEqual(camera.capturePose(), saved);
  assert.ok(camera.setAngles(-15, -547));
  close([camera.pitch, camera.bearing], [0, 173]);
});

test("terrain navigation follows the screen axes through cardinal and oblique bearings", () => {
  const step = .0001;
  for (const bearing of [0, 45, 90, 180, -90, -125]) {
    const camera = createGlobeCamera([179.999, 60]);
    camera.setTerrain(true);
    camera.setAngles(60, bearing);
    const local = matrixOf(camera);
    const sin = Math.sin(radians(bearing)), cos = Math.cos(radians(bearing));
    for (const [right, forward] of [[step, 0], [0, step]]) {
      const origin = camera.capturePose();
      const expected = [right * cos + forward * sin, forward * cos - right * sin];
      for (const move of [
        () => camera.nudge(right / radians(1), forward / radians(1)),
        () => camera.drag([0, 0], [-right, -.5 * forward]),
      ]) {
        assert.ok(move());
        const front = frontOf(camera);
        close([dot(front, local.slice(0, 3)), dot(front, local.slice(3, 6))], expected, 1e-8);
        assert.ok(camera.setPose(origin));
      }
    }
  }
});

test("horizontal and vertical drags move the globe with the pointer and keep the horizon level", () => {
  const camera = createGlobeCamera([23, 39]);
  const start = matrixOf(camera);
  const grabbed = frontOf(camera);
  assert.ok(camera.drag([0.6, 0.4], [0.9, 0.4]));
  let matrix = matrixOf(camera);
  assert.ok(dot(matrix.slice(0, 3), grabbed) > 0);
  close([matrix[7], matrix[1]], [start[7], 0]);
  camera.reset();
  assert.ok(camera.drag([0.6, 0.4], [0.6, 0.8]));
  matrix = matrixOf(camera);
  assert.ok(dot(matrix.slice(3, 6), grabbed) > 0);
  close(matrix.slice(0, 3), start.slice(0, 3));
  assert.ok(matrix[4] > 0);
});

test("equal drags have the same effect from the center and outside the globe", () => {
  const near = createGlobeCamera([30, 20]);
  const far = createGlobeCamera([30, 20]);
  assert.ok(near.drag([0, 0], [0.5, 0.25]));
  assert.ok(far.drag([2, 1.5], [2.5, 1.75]));
  close(matrixOf(near), matrixOf(far));
  assert.ok(near.drag([0.5, 0.25], [0, 0]));
  close(matrixOf(near), matrixOf(createGlobeCamera([30, 20])));
  assert.equal(near.drag([0, 0], [0, 0]), false);
  assert.equal(near.drag([0, 0], [Number.NaN, 0]), false);
});

test("repeated vertical drags pass both poles with continuous track and orientation", () => {
  const camera = createGlobeCamera([0, 32]);
  for (const direction of [-1, 1]) {
    camera.reset();
    const right = matrixOf(camera).slice(0, 3);
    let nearestPole = 0;
    let crossedPole = false;
    for (let i = 0; i < 40; i += 1) {
      const previous = frontOf(camera);
      assert.ok(camera.drag([0, 0], [0, direction * 0.18]));
      const [, north, front] = frontOf(camera);
      assert.ok(dot(previous, frontOf(camera)) > 0.98);
      close(matrixOf(camera).slice(0, 3), right);
      nearestPole = Math.max(nearestPole, -direction * north);
      crossedPole ||= front < -0.2 && -direction * north > 0.75;
    }
    assert.ok(nearestPole > 0.99);
    assert.ok(crossedPole);
  }
});

test("horizontal drag follows the pointer on both sides of each pole and eases at the pole", () => {
  for (const tilt of [-105, -75, 75, 105]) {
    const camera = createGlobeCamera([0, 0]);
    camera.nudge(0, tilt);
    const grabbed = frontOf(camera);
    assert.ok(camera.drag([0, 0], [0.4, 0]));
    assert.ok(dot(matrixOf(camera).slice(0, 3), grabbed) > 0);
    close([frontOf(camera)[1]], [grabbed[1]]);
  }
  for (const pole of [-90, 90]) {
    const camera = createGlobeCamera([14, pole]);
    const before = matrixOf(camera);
    camera.drag([0, 0], [0.4, 0]);
    close(matrixOf(camera), before);
  }
});

test("horizontal drags wrap at the date line with continuous orientation", () => {
  const camera = createGlobeCamera([179, 40]);
  assert.ok(camera.drag([0, 0], [-radians(4), 0]));
  close(matrixOf(camera), matrixOf(createGlobeCamera([-177, 40])));
});

test("rotation remains an orthonormal basis after many small drags", () => {
  const camera = createGlobeCamera();
  for (let i = 0; i < 1000; i += 1) {
    camera.drag([0.2, 0.2], [Math.cos(i) * 0.8, Math.sin(i) * 0.8]);
  }
  const matrix = matrixOf(camera);
  const axes = [0, 3, 6].map((i) => [...matrix.slice(i, i + 3)]);
  for (const [i, a] of axes.entries()) {
    close(axes.map((b) => dot(a, b)), [0, 1, 2].map((j) => Number(i === j)));
  }
});

test("zoom is bounded and reset restores the initial orientation and zoom", () => {
  const camera = createGlobeCamera([21, -37]);
  const initial = matrixOf(camera);
  assert.equal(camera.zoom, 1);
  assert.ok(camera.zoomBy(1.25));
  assert.equal(camera.zoom, 1.25);
  assert.ok(camera.zoomBy(100));
  assert.equal(camera.zoom, GLOBE_MAX_ZOOM);
  assert.equal(camera.zoomBy(100), false);
  assert.equal(camera.zoomBy(NaN), false);
  assert.equal(camera.zoomBy(0), false);
  assert.ok(camera.zoomBy(0.01));
  assert.equal(camera.zoom, GLOBE_MIN_ZOOM);
  assert.equal(camera.zoom, .6);
  assert.ok(camera.nudge(20, -15));
  assert.notDeepEqual(matrixOf(camera), initial);
  assert.ok(camera.zoomBy(2));
  camera.reset();
  close(matrixOf(camera), initial);
  assert.equal(camera.zoom, 1);
});

test("zooming to 24x holds an off-center parcel at the cursor without introducing roll", () => {
  for (const [lon, tilt] of [[179, 28], [-177, -18], [43, 146], [0, -162]]) {
    const camera = createGlobeCamera([lon, 0]);
    camera.nudge(0, tilt);
    const before = matrixOf(camera);
    const x = .41, y = .32;
    const world = transform(before, [x, y, Math.sqrt(1 - x * x - y * y)]);
    for (const factor of [1.1, 2, 8, 24, 17, 6, 1.25, 1]) {
      assert.ok(camera.zoomTo(factor, [x / camera.zoom, y / camera.zoom]));
      assert.equal(camera.zoom, factor);
      const m = matrixOf(camera);
      close([dot(m.slice(0, 3), world) * factor, dot(m.slice(3, 6), world) * factor, m[1]], [x, y, 0]);
    }
    close(matrixOf(camera), before);
  }
});

test("close-up pans compensate for latitude and off-disk zoom does not tilt the globe", () => {
  const camera = createGlobeCamera([47, 60]);
  const initial = matrixOf(camera);
  camera.zoomBy(16, [1.1, .2]);
  close(matrixOf(camera), initial);
  camera.drag([0, 0], [.01, 0]);
  close([dot(matrixOf(camera).slice(0, 3), initial.slice(6))], [.01], .000001);
  for (const tilt of [90, -90, 89.999]) {
    const polar = createGlobeCamera([179, tilt]);
    for (const anchor of [[1, 0], [0, .999999], [.23, -.4], [.00001, .00002]]) {
      const start = frontOf(polar);
      polar.zoomBy(1.05, anchor);
      polar.zoomBy(1 / 1.05, anchor);
      assert.ok(matrixOf(polar).every(Number.isFinite));
      assert.ok(dot(start, frontOf(polar)) > .94);
    }
  }
});
