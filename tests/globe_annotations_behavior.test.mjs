import test from "node:test";
import assert from "node:assert/strict";
import { createGlobeAnnotations } from "../js/core/globe/globe_annotations.js";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";

function country(label, lon, lat, area = .08) {
  return { label, coordinates: [lon, lat], area, minZoom: 1, sizeScale: 1, opacity: 1 };
}

function harness(data, center = [0, 0]) {
  const text = [], rotations = [], squares = [], stars = [], scales = [];
  const ctx = {
    setTransform() {}, save() {}, restore() {}, translate() {}, clip() {},
    scale(x) { scales.push(x); },
    clearRect() { text.length = rotations.length = squares.length = stars.length = scales.length = 0; },
    closePath() { stars.push(true); }, beginPath() {}, fill() {}, stroke() {}, arc() {}, moveTo() {}, lineTo() {},
    rect(...args) { squares.push(args); },
    rotate(angle) { rotations.push(angle); },
    measureText(label) { return { width: Array.from(label).length * 11 }; },
    strokeText() {},
    fillText(label, x, y) { text.push({ label, x, y }); },
  };
  const canvas = { getContext() { return ctx; } };
  const renderer = createGlobeAnnotations(canvas, {
    countries: [], cities: [], points: [], mapLabels: [], colors: new Map(), showCityPoints: true,
    currentLanguage: "zh", styleConfig: { cityPoints: {}, countryLabels: {} }, ...data,
  });
  const camera = createGlobeCamera(center);
  function draw(zoom = 1, flags) {
    const matrix = camera.writeMatrix(new Float32Array(9));
    renderer.draw(matrix, 800, 600, 280 * zoom, zoom, 1600, 1200, flags);
    return text.map(t => t.label);
  }
  return { draw, text, camera, rotations, squares, stars, scales, canvas, renderer };
}

test("text follows a dateline crossing and a transit over the pole without flipping or showing the back", () => {
  const h = harness({ countries: [
    country("正面", 179, 0), country("背面", -1, 0), country("极地", -1, 80), country("边缘", 91, 0),
  ] }, [179, 0]);
  assert.deepEqual(h.draw(), ["正面"]);
  assert.equal(h.text[0].y, 300);
  assert.ok(Math.abs(h.text[0].x - 400) < .001);
  h.camera.nudge(2, 0);
  h.draw();
  assert.ok(h.text[0].x < 400);
  h.camera.nudge(-2, 100);
  assert.deepEqual(h.draw(), ["极地"]);
  assert.ok(Math.abs(h.text[0].y - 300) < .001);
  assert.deepEqual(h.rotations, []);
  h.camera.nudge(0, 80);
  assert.deepEqual(h.draw(), ["背面"]);
  h.renderer.dispose();
  assert.equal(h.canvas.width * h.canvas.height, 0);
});

test("a hand-positioned caption keeps its rotation and takes precedence over automatic titles and nearby points", () => {
  const h = harness({
    mapLabels: [{ id: "custom", text: "手动注记", size: 16, lon: 0, lat: 0, rotation: 30 }],
    countries: [country("自动", 0, 0), country("另一处", 35, 0)],
    points: [{ coordinates: [0, 0], kind: "rail", radius: 2, minZoom: 1 }],
  });
  assert.deepEqual(h.draw(), ["手动注记", "另一处"]);
  assert.ok(Math.abs(h.rotations[0] - Math.PI / 6) < 1e-6);
  assert.equal(h.squares.length, 0);
  h.camera.nudge(180, 0);
  assert.deepEqual(h.draw(), []);
});

test("short place names remain whole and longer Chinese titles can break at the administrative suffix", () => {
  const h = harness({ countries: [country("几内亚", 0, 0, .010), country("土耳其共和国", 30, 0, .022)] });
  assert.deepEqual(h.draw(), ["几内亚", "土耳其", "共和国"]);
  assert.deepEqual(h.draw(1.7), ["几内亚", "土耳其共和国"]);
});

test("transport and labels can be toggled independently with the same geographic snapshot", () => {
  const h = harness({
    cities: [{ coordinates: [-6, 0], minZoom: 1, labelMinZoom: 2, label: "首都", countryKey: "AA",
      capital: true, radius: 4, countryTier: "A" }],
    points: [{ coordinates: [6, 0], minZoom: 1.65, kind: "rail", radius: 2 }],
  });
  h.draw();
  assert.equal(h.squares.length, 0);
  assert.deepEqual(h.draw(3), ["首都"]);
  assert.equal(h.stars.length, 1);
  assert.equal(h.squares.length, 1);
  assert.deepEqual(h.draw(3, { labels: false }), []);
  assert.equal(h.stars.length, 0);
  assert.equal(h.squares.length, 1);
  assert.deepEqual(h.draw(3, { transport: false }), ["首都"]);
  assert.equal(h.squares.length, 0);
  assert.deepEqual(h.draw(3, { labels: false, transport: false }), []);
  assert.equal(h.squares.length + h.stars.length, 0);
});

test("parcel-level zoom keeps manual captions legible and bounds transport marker density", () => {
  const zoom = 24;
  const radius = 280 * zoom;
  const points = [];
  for (let y = -220; y <= 220; y += 22) {
    for (let x = -330; x <= 330; x += 22) {
      const lat = Math.asin(y / radius);
      const lon = Math.asin(x / (radius * Math.cos(lat)));
      points.push({ coordinates: [lon * 180 / Math.PI, lat * 180 / Math.PI], minZoom: 1, kind: "rail", radius: 2 });
    }
  }
  const h = harness({
    mapLabels: [{ id: "caption", text: "近景", size: 16, lon: 0, lat: 0, rotation: 0 }],
    points,
  });
  assert.deepEqual(h.draw(5), ["近景"]);
  const scaleAtFive = h.scales[0];
  assert.deepEqual(h.draw(zoom), ["近景"]);
  assert.equal(h.scales[0], scaleAtFive);
  assert.ok(h.squares.length > 100);
  assert.ok(h.squares.length <= 160);
});

test("only visible city markers and successfully placed captions are pickable at CSS pixel positions", () => {
  const city = { coordinates: [0, 0], label: "首都", minZoom: 1, labelMinZoom: 2, countryKey: "XY",
    capital: true, radius: 4, countryTier: "A" };
  const h = harness({ cities: [city, { ...city, label: "遮挡" }] });
  h.draw();
  assert.equal(h.renderer.cityAt(400, 300), city);
  assert.equal(h.renderer.cityAt(420, 300), null);
  h.draw(3);
  assert.equal(h.renderer.cityAt(h.text[0].x, h.text[0].y), city);
  h.draw(3, { labels: false });
  assert.equal(h.renderer.cityAt(400, 300), null);
  h.camera.nudge(180, 0);
  h.draw();
  assert.equal(h.renderer.cityAt(400, 300), null);
});
