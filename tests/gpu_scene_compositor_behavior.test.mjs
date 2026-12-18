import test from "node:test";
import assert from "node:assert/strict";
import { createGpuSceneCompositor } from "../js/core/renderer/gpu_scene_compositor.js";
import { createPoliticalIdRasterGpu } from "../js/core/renderer/political_id_raster_gpu.js";

function harness() {
  const uploads = [];
  const canvas = { width: 20, height: 10, addEventListener() {}, removeEventListener() {} };
  const gl = new Proxy({ canvas,
    texImage2D: (...args) => uploads.push(args.at(-1)),
    getParameter: () => 4096,
    getProgramParameter: () => true,
    isContextLost: () => false,
    getUniformLocation: (_program, name) => name,
    getAttribLocation: () => 0,
  }, { get(target, key) {
    if (key in target) return target[key];
    if (key === key.toUpperCase()) return key;
    return () => key.startsWith("create") ? {} : undefined;
  } });
  canvas.getContext = () => gl;
  return { canvas, gl, uploads };
}
const tile = (originX, code = 1) => ({ width: 1, height: 1, originX, originY: -2,
  codes: Uint32Array.of(code), edgeIds: new Uint32Array(), edgeWeights: new Float32Array() });
const palette = Uint8Array.of(0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 128);

test("scene memory checks wait for idle GPU work, coalesce and report a silent allocation failure", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness(), calls = [];
  let ready = false;
  Object.assign(h.gl, {
    fenceSync() { calls.push("fence"); return {}; },
    flush() {},
    clientWaitSync(sync, flags, delay) {
      assert.equal(delay, 0);
      return ready ? h.gl.CONDITION_SATISFIED : h.gl.TIMEOUT_EXPIRED;
    },
    deleteSync() { calls.push("delete"); },
    getError() { calls.push("check"); return h.gl.OUT_OF_MEMORY; },
    getExtension: () => null,
  });
  const scene = createGpuSceneCompositor({ canvas: h.canvas, onAllocationFailure: () => calls.push("recover") });
  const render = () => scene.render({ width: 20, height: 10, layers: [
    { name: "background", revision: 1, canvas: { width: 20, height: 10 } },
  ] });
  render();
  scene.scheduleMemoryCheck();
  scene.scheduleMemoryCheck();
  assert.deepEqual(calls, []);
  t.mock.timers.tick(250);
  t.mock.timers.tick(32);
  assert.deepEqual(calls, ["fence"]);
  ready = true;
  t.mock.timers.tick(50);
  assert.deepEqual(calls, ["fence", "delete", "check", "recover"]);
  scene.scheduleMemoryCheck();
  t.mock.timers.tick(250);
  render();
  t.mock.timers.tick(200);
  assert.deepEqual(calls.slice(4), ["fence", "delete"]);
  t.mock.timers.tick(250);
  t.mock.timers.tick(32);
  assert.deepEqual(calls.slice(6), ["fence", "delete", "check", "recover"]);
  scene.scheduleMemoryCheck();
  scene.dispose();
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 10);
});

test("only sustained slow navigation reduces the output buffer, not the source textures or coordinates", t => {
  const h = harness(), callbacks = new Set();
  let now = 0;
  h.canvas.ownerDocument = { defaultView: {
    requestAnimationFrame(fn) { callbacks.add(fn); return fn; },
    cancelAnimationFrame(fn) { callbacks.delete(fn); },
  } };
  const next = delay => {
    now += delay;
    const scheduled = [...callbacks];
    callbacks.clear();
    scheduled.forEach(fn => fn(now));
  };
  const scene = createGpuSceneCompositor({ canvas: h.canvas, nowMs: () => now });
  const gpu = createPoliticalIdRasterGpu({ gl: h.gl });
  t.after(() => { gpu.dispose(); scene.dispose(); });
  gpu.setPalette(palette, 1);
  gpu.setTiles([tile(0)]);
  const viewports = [], clips = [], sizes = [];
  h.gl.viewport = (...args) => viewports.push(args);
  h.gl.scissor = (...args) => clips.push(args);
  h.gl.uniform2f = (name, ...args) => { if (name === "viewportSize") sizes.push(args); };
  const clip = { x: 2, y: 1, width: 8, height: 3 };
  const bg = { width: 20, height: 10 };
  const render = motionDpr => scene.render({ width: 20, height: 10, motionDpr, layers: [
    { name: "base", revision: 1, canvas: bg, clip },
    { name: "political", draw: output => gpu.drawLayer({ ...output, clips: [clip] }) },
  ] });
  render(1.25); next(65);
  render(1.25); next(16);
  now += 2000; // A user pause after a timely frame is not renderer delay.
  render(1.25); next(70);
  render(1.25); next(55);
  assert.equal(h.canvas.width, 20);
  assert.equal(scene.getStats().scaledNavigationFrames, 0);
  render(1.25);
  assert.equal(h.canvas.width, 16);
  assert.equal(h.canvas.height, 8);
  assert.deepEqual(viewports.slice(-2), [[0, 0, 16, 8], [0, 0, 16, 8]]);
  assert.deepEqual(clips.slice(-2), [[1, 4, 7, 4], [1, 4, 7, 4]]);
  assert.deepEqual(sizes.slice(-2), [[20, 10], [20, 10]]);
  assert.equal(scene.getStats().outputSurfaceBytesEstimate, 16 * 8 * 4);
  render();
  assert.deepEqual([h.canvas.width, h.canvas.height], [20, 10]);
  assert.deepEqual(clips.slice(-2), [[2, 6, 8, 3], [2, 6, 8, 3]]);
  assert.equal(scene.getStats().navigationDownscaled, false);
  assert.equal(scene.getStats().scaledNavigationFrames, 1);
  assert.equal(scene.getStats().textureUploads, 1);
  assert.deepEqual(bg, { width: 20, height: 10 });
});

test("hidden, expired and cancelled motion samples do not reduce a new view", () => {
  const h = harness(), callbacks = new Set();
  let now = 0;
  h.canvas.ownerDocument = { defaultView: {
    requestAnimationFrame(fn) { callbacks.add(fn); return fn; },
    cancelAnimationFrame(fn) { callbacks.delete(fn); },
  } };
  const scene = createGpuSceneCompositor({ canvas: h.canvas, nowMs: () => now });
  const render = (dpr = 2) => scene.render({ width: 20, height: 12, motionDpr: dpr });
  const next = delay => {
    now += delay;
    const [fn] = callbacks;
    callbacks.delete(fn);
    fn(now);
  };
  render(); next(90);
  h.canvas.ownerDocument.hidden = true;
  render(); next(110);
  h.canvas.ownerDocument.hidden = false;
  render(); next(1000);
  render(); next(60);
  render();
  const [stale] = callbacks;
  render(1);
  assert.equal(callbacks.size, 0);
  now += 100;
  stale(now);
  render(); next(60);
  render(); next(60);
  assert.equal(h.canvas.width, 20);
  render();
  assert.deepEqual([h.canvas.width, h.canvas.height], [15, 9]);
  render(1);
  render();
  assert.equal(callbacks.size, 1);
  scene.dispose();
  assert.equal(callbacks.size, 0);
});

test("a rejected texture handle cannot become a displayed layer", () => {
  const h = harness();
  h.gl.createTexture = () => null;
  const scene = createGpuSceneCompositor({ canvas: h.canvas });
  assert.throws(() => scene.render({ width: 20, height: 10, layers: [
    { name: "water", revision: 1, canvas: { width: 20, height: 10 } },
  ] }), /texture allocation failed/);
  assert.equal(scene.getStats().frames, 0);
  assert.equal(scene.getStats().residentLayers, 0);
  scene.dispose();
});

test("upload gutters encode adjacent tile pixels and weights", () => {
  const h = harness(), gpu = createPoliticalIdRasterGpu({ gl: h.gl });
  const left = tile(-1), right = { ...tile(0, 0x80000000), edgeIds: Uint32Array.of(1, 2), edgeWeights: Float32Array.of(0, 0.25) };
  gpu.setPalette(palette, 1);
  h.uploads.length = 0;
  gpu.setTiles([left, right]);
  const uploads = h.uploads;
  const leftCodes = uploads[0], leftEdges = uploads[1], leftWeights = uploads[2];
  assert.deepEqual([...leftCodes], [0, 0, 0, 0, 1, 0x80000000, 0, 0, 0]);
  assert.deepEqual([...leftEdges], [1, 2]);
  assert.deepEqual([...leftWeights], [0, 0.25]);
  assert.deepEqual([...uploads[3]], [0, 0, 0, 1, 0x80000000, 0, 0, 0, 0]);
});

test("gutter corners carry diagonal pixels", () => {
  const h = harness(), scene = createGpuSceneCompositor({ canvas: h.canvas });
  const gpu = createPoliticalIdRasterGpu({ gl: scene.gl });
  const tiles = [tile(0, 1), tile(1, 2), { ...tile(0, 3), originY: -1 }, { ...tile(1, 4), originY: -1 }];
  gpu.setPalette(new Uint8Array(20).fill(255), 1);
  h.uploads.length = 0;
  gpu.setTiles(tiles);
  const uploads = h.uploads;
  assert.deepEqual([...uploads[0]], [0, 0, 0, 0, 1, 2, 0, 3, 4]);
  assert.deepEqual([...uploads[9]], [1, 2, 0, 3, 4, 0, 0, 0, 0]);
});

test("an unchanged viewport updates resident storage once and can skip private duplicates under pressure", async () => {
  const h = harness(), updates = [];
  h.gl.texSubImage2D = (...args) => updates.push(args.at(-1));
  const scene = createGpuSceneCompositor({ canvas: h.canvas });
  const paint = { width: 20, height: 10 };
  const layers = [{ name: "borders", revision: 1, canvas: paint }];
  const render = () => scene.render({ width: 20, height: 10, layers });
  render();
  render();
  layers[0].revision++;
  const checked = [];
  await scene.prepareLayers({ layers, canStageReplacement(bytes) { checked.push(bytes); return false; } });
  assert.deepEqual(checked, [800]);
  assert.equal(scene.getStats().privateTextureBytes, 0);
  assert.equal(updates.length, 0, "private preparation never touches the displayed texture");
  render();
  assert.equal(h.uploads.length, 1);
  assert.deepEqual(updates, [paint]);
  paint.width++;
  render();
  assert.equal(h.uploads.length, 2, "new dimensions require new storage");
  assert.equal(scene.getStats().gpuTextureBytes, 840);
  scene.dispose();
});

test("an obsolete upload cannot displace a complete small-viewport frame", async () => {
  const h = harness();
  const scene = createGpuSceneCompositor({ canvas: h.canvas, maxTextureBytes: 1800 });
  const layer = { name: "labels", revision: 1, canvas: { width: 20, height: 10 } };
  const render = reservedTextureBytes => scene.render({ width: 20, height: 10, layers: [layer], reservedTextureBytes });
  render(0);
  await scene.prepareLayers({ layers: [{ ...layer, revision: 2 }], yieldControl: () => {} });
  assert.equal(scene.getStats().gpuTextureBytes, 1600);
  assert.equal(render(900), true);
  assert.equal(scene.getStats().privateTextureBytes, 0);
  assert.equal(scene.getStats().gpuTextureBytes, 800);
  assert.throws(() => render(1001), /budget/);
  assert.equal(scene.getStats().frames, 2);
  scene.dispose();
});

test("overview replacement requires room for old and new pixels and releases temporary canvas backings", () => {
  const h = harness();
  const scratch = [];
  h.canvas.ownerDocument = { createElement() {
    const canvas = { getContext: () => ({ drawImage() {} }) };
    scratch.push(canvas);
    return canvas;
  } };
  const scene = createGpuSceneCompositor({ canvas: h.canvas, maxTextureBytes: 1500 });
  const source = { width: 20, height: 10 };
  const capture = revision => scene.captureRetainedLayers([{ name: "labels", revision, canvas: source }]);
  assert.equal(capture(1).length, 1);
  assert.equal(capture(2), null);
  assert.equal(source.width, 20);
  assert.equal(scratch[0].width, 0);
  assert.equal(scene.render({ width: 20, height: 10,
    layers: [{ name: "overview:labels", retained: true, revision: 1 }] }), true);
  scene.dispose();
});
