import { createRequire } from "node:module";
import { pageResourceBudget } from "../js/core/runtime_resource_budget.js";
import test from "node:test";
import assert from "node:assert/strict";
import { acquireGlobeContext } from "../js/core/globe/globe_view.js";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { globeCoordinates } from "../js/core/globe/globe_picking.js";
import { createCanvasGlobeView, projectCanvasGlobe } from "../js/core/globe/globe_canvas_view.js";

test("the actual display canvas handles disabled, denied and lost contexts without a second probe", () => {
  const gl = { isContextLost: () => false };
  for (const value of [gl, null, { isContextLost: () => true }, new Error("blocked")]) {
    let count = 0;
    const actual = acquireGlobeContext({ getContext(type) {
      assert.equal(type, "webgl2");
      count++;
      if (value instanceof Error) throw value;
      return value;
    } });
    assert.equal(actual, value === gl ? gl : null);
    assert.equal(count, 1);
  }
});

test("canvas pixels and the existing geographic picker agree across the date line and poles", () => {
  const texture = { width: 180, height: 90, data: new Uint8ClampedArray(180 * 90 * 4) };
  for (let i = 0; i < 180 * 90; i++) texture.data.set([i % 180, Math.floor(i / 180), 255, 255], i * 4);
  const image = { width: 81, height: 55, data: new Uint8ClampedArray(81 * 55 * 4) };
  const camera = createGlobeCamera();
  for (const [longitude, tilt] of [[179.9, 16.3], [-179.9, -31.1], [88.1, 94.1], [-66.5, -91.2]]) {
    camera.setPose({ longitude, tilt, zoom: 1 });
    const matrix = camera.writeMatrix(new Float64Array(9));
    const scene = { matrix, width: 810, height: 550, radius: 243 };
    projectCanvasGlobe(texture, image, matrix, scene.radius, scene.width, scene.height);
    for (let y = 0; y < image.height; y += 3) for (let x = 0; x < image.width; x += 4) {
      const i = (y * image.width + x) * 4;
      const coord = globeCoordinates(10 * x + 5, 10 * y + 5, scene);
      if (!coord) { assert.equal(image.data[i + 3], 0); continue; }
      const shade = image.data[i + 2] / 255;
      assert.equal(image.data[i + 3], 255);
      assert.ok(Math.abs(image.data[i] / shade - Math.floor((coord[0] + 180) / 2)) <= 1);
      assert.ok(Math.abs(image.data[i + 1] / shade - Math.floor((90 - coord[1]) / 2)) <= 1);
    }
  }
});

test("a Canvas view coalesces rotation, picks painted land and releases outstanding frames and buffers", t => {
  const original = globalThis.d3;
  globalThis.d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
  t.after(() => { globalThis.d3 = original; });
  const frames = new Map(), timers = new Map(), zooms = [], hits = [], draws = [];
  let id = 0;
  const win = Object.assign(new EventTarget(), {
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(handle) { frames.delete(handle); },
    setTimeout(fn) { timers.set(++id, fn); return id; },
    clearTimeout(handle) { timers.delete(handle); },
  });
  const tick = queue => {
    assert.equal(queue.size, 1);
    const [[handle, fn]] = queue;
    queue.delete(handle);
    fn();
  };
  const ctx = {
    createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: image => draws.push(image.width * image.height),
    getImageData: () => ({ width: 4, height: 2, data: new Uint8ClampedArray(32).fill(180) }),
  };
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: win }, clientWidth: 1280, clientHeight: 620,
    getContext: () => ctx, getBoundingClientRect: () => ({ left: 0, top: 0 }),
    focus() {}, setPointerCapture() {},
  });
  const fire = (type, x) => canvas.dispatchEvent(Object.assign(new Event(type), {
    clientX: x, clientY: 310, pointerId: 1, button: 0,
  }));
  const before = pageResourceBudget.snapshot().estimatedBytes;
  const view = createCanvasGlobeView(canvas, {
    surface: canvas, overlay: { getContext: () => ctx, width: 0, height: 0, hidden: true },
    snapshot: {
      center: [0, 0], annotations: { countries: [], cities: [], points: [], currentLanguage: "en", styleConfig: {} },
      entries: [{ id: "selected", feature: { geometry: { type: "Polygon",
        coordinates: [[[-5, -5], [-5, 5], [5, 5], [5, -5], [-5, -5]]] } } }],
    },
    onZoom: value => zooms.push(value), onPick: hit => hits.push(hit?.id), onHover() {},
    onError: error => { throw error; },
  });
  tick(frames);
  assert.ok(pageResourceBudget.snapshot().estimatedBytes > before);
  fire("pointerdown", 640); fire("pointerup", 640);
  fire("pointerdown", 640); fire("pointermove", 670); fire("pointermove", 690); fire("pointerup", 690);
  assert.deepEqual(hits, ["selected"]);
  tick(frames);
  tick(timers);
  tick(frames);
  assert.ok(draws[0] > draws[1] && draws[1] <= 120000 && draws[0] === draws[2]);
  view.zoomBy(1.25);
  assert.deepEqual(zooms, [1, 1.25]);
  view.dispose();
  win.dispatchEvent(new Event("resize"));
  assert.equal(frames.size + timers.size, 0);
  assert.equal(pageResourceBudget.snapshot().estimatedBytes, before);
});
