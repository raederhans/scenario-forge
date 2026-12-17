import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { createGlobeDetail, detailView } from "../js/core/globe/globe_detail.js";
import { createGlobePolygonPath } from "../js/core/globe/globe_culling.js";
import { depthPalette, depthWindow } from "../js/core/globe/globe_ocean.js";
import { decodeBathymetryDepth } from "../js/core/renderer/bathymetry_texture_math.js";
import { depthToToneIndex } from "../js/core/renderer/bathymetry_texture_palette.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");

test("detail culling keeps holes in the window, rejecting offscreen islands and the far hemisphere", () => {
  const matrix = createGlobeCamera([0, 0]).writeMatrix(new Float32Array(9));
  const view = detailView(matrix, 800, 600, 1500, 5, 4096, false);
  const shapes = [];
  const draw = createGlobePolygonPath(geometry => shapes.push(geometry.coordinates), view, view.width);
  const box = (x, d) => [[x-d, -d], [x-d, d], [x+d, d], [x+d, -d], [x-d, -d]];
  const outside = box(32, 1), visible = box(1, .25).reverse(), exterior = box(0, 40);
  draw({ type: "MultiPolygon", coordinates: [
    [exterior, visible, box(29, .25).reverse()], [outside], [box(177, 1)],
  ] });
  assert.deepEqual(shapes, [[exterior, visible]]);
});

test("refined geometry coincides with the sphere across the dateline and beyond either pole", () => {
  for (const [lon, tilt] of [[19, 41], [178, 43], [-161, -45], [24, 118], [22, -122]]) {
    const camera = createGlobeCamera([lon, 0]);
    camera.nudge(0, tilt);
    const matrix = camera.writeMatrix(new Float32Array(9));
    const view = detailView(matrix, 1440, 771, 1200, 3.27, 4096, false);
    const projection = d3.geoOrthographic().rotate(view.rotation).scale(view.radius)
      .translate([view.width / 2, view.height / 2]);
    for (const screen of [[0, 0], [.25, -.15], [-.11, .29]]) {
      const [x, y] = screen;
      const z = Math.sqrt(1 - x * x - y * y);
      const [a, b, c] = [0, 1, 2].map(i => x * matrix[i] + y * matrix[i + 3] + z * matrix[i + 6]);
      const p = projection([Math.atan2(a, c) * 180 / Math.PI, Math.asin(b) * 180 / Math.PI]);
      assert.ok(Math.abs(p[0] - (view.width / 2 + x * view.radius)) < .01);
      assert.ok(Math.abs(p[1] - (view.height / 2 - y * view.radius)) < .01);
    }
  }
});

test("detail render target respects texture and pixel limits on high DPI displays", () => {
  const matrix = createGlobeCamera().writeMatrix(new Float32Array(9));
  const view = detailView(matrix, 7680, 4320, 10240, 5, 2048, true);
  assert.ok(view.width * view.height <= 2 * 1024 * 1024);
  assert.ok(view.width <= 2048 && view.height <= 2048);
  assert.equal(view.width % 2, 0);
});

test("24x viewport stays inside the sharp patch through both poles and the dateline", () => {
  for (const [lon, tilt] of [[179.99, 10], [-179.99, -10], [30, 89.999], [-25, -90.001]]) {
    const camera = createGlobeCamera([lon, 0]);
    camera.nudge(0, tilt);
    const matrix = camera.writeMatrix(new Float32Array(9));
    for (const [width, height, lowMemory] of [[1440, 770, false], [2160, 3840, true]]) {
      const radius = Math.min(width, height) * .475 * 24;
      const view = detailView(matrix, width, height, radius, 24, 4096, lowMemory);
      assert.ok(view.width * view.height <= (lowMemory ? 2 : 4) * 1024 * 1024);
      assert.ok(Math.abs(view.center[1] - Math.sign(tilt) * Math.min(Math.abs(tilt), 180 - Math.abs(tilt))) < .00001);
      const local = d3.geoOrthographic().rotate(view.rotation).scale(view.radius)
        .translate([view.width / 2, view.height / 2]);
      for (const x of [-width / 2, width / 2]) for (const y of [-height / 2, height / 2]) {
        const z = Math.sqrt(radius * radius - x * x - y * y);
        const [a, b, c] = [0, 1, 2].map(i => x * matrix[i] + y * matrix[i + 3] + z * matrix[i + 6]);
        const [u, v] = local([Math.atan2(a, c) * 180 / Math.PI, Math.atan2(b, Math.hypot(a, c)) * 180 / Math.PI]);
        assert.ok(Math.abs(u / view.width - .5) < .465 && Math.abs(v / view.height - .5) < .465);
        assert.ok(Math.abs((u - view.width / 2) * radius / view.radius - x) < .01);
        assert.ok(Math.abs((v - view.height / 2) * radius / view.radius + y) < .01);
      }
    }
  }
});

function detailHarness(t, rivers, { postTask = async fn => fn() } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  class Surface {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() {
      return { canvas: this, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {}, drawImage() {} };
    }
  }
  for (const [key, value] of Object.entries({ d3, OffscreenCanvas: Surface, scheduler: { postTask } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const noop = () => {};
  const strengths = {}, refinements = [];
  let uploads = 0, deleted = 0, changes = 0, depthReleases = 0;
  const gl = new Proxy({
    NO_ERROR: 0, getError: () => 0, isContextLost: () => false,
    createTexture: () => ({}), getUniformLocation: (_, name) => name,
    deleteTexture() { deleted++; },
    uniform1f(name, strength) { strengths[name] = strength; },
    uniform1i(name, value) { strengths[name] = value; },
    texImage2D() { uploads++; },
  }, { get: (obj, key) => obj[key] ?? noop });
  const detail = createGlobeDetail(gl, {}, {
    snapshot: { entries: [], landCount: 0, transport: [
      { geometry: { type: "LineString", coordinates: [[-1, 0], [1, 0]] }, color: "#fff", width: 1, minZoom: 1 },
    ], rivers },
    maxSize: 4096,
    onChange() { changes++; },
    ocean: {
      async refine(_, zoom) { refinements.push(zoom); },
      releaseCloseUp() { depthReleases++; },
    },
  });
  t.after(() => detail.dispose());
  async function advance(ms) {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  }
  return { detail, strengths, refinements, advance, countUploads: () => uploads,
    countDeleted: () => deleted, countChanges: () => changes, countDepthReleases: () => depthReleases };
}

test("zoom bursts refine only the settled view and reuse the sharper ground until it arrives", async t => {
  const { detail, strengths, refinements, advance, countUploads } = detailHarness(t);
  const matrix = createGlobeCamera().writeMatrix(new Float32Array(9));
  const schedule = zoom => detail.schedule(matrix, 1440, 770, 365 * zoom, zoom);
  schedule(5);
  await advance(160);
  assert.equal(countUploads(), 2);
  for (const zoom of [6, 8, 12, 18, 24]) {
    schedule(zoom);
    await advance(80);
  }
  detail.bind(24);
  assert.equal(strengths.fineStrength, 1);
  assert.equal(strengths.routeStrength, 0);
  assert.equal(countUploads(), 2);
  schedule(24);
  await advance(80);
  assert.equal(countUploads(), 4);
  detail.bind(24);
  assert.equal(strengths.routeStrength, 1);
  schedule(24);
  await advance(160);
  assert.equal(countUploads(), 4);
  assert.deepEqual(refinements, [5, 24]);
  detail.bind(5);
  assert.equal(strengths.fineStrength, 0);
  schedule(4);
  detail.dispose();
  await advance(160);
  assert.equal(countUploads(), 4);
});

test("river fields replace transport only in close terrain and release both water textures on exit", async t => {
  const { detail, strengths, advance } = detailHarness(t, {
    style: { color: "#3366ff", width: .5, alpha: .9, outlineWidth: 0, dash: [] },
    lines: [{ coordinates: [[-1, 0], [1, 0]], minZoom: 1, classKind: "river", scalerank: 1,
      widthFactor: 1, opacityFactor: 1, outlineFactor: 1 }],
  });
  const matrix = createGlobeCamera([0, 0]).writeMatrix(new Float32Array(9));
  const schedule = (zoom, terrain) => detail.schedule(matrix, 128, 80, 150 * zoom, zoom, terrain, false, terrain);
  schedule(5, false);
  await advance(160);
  const layerBytes = detail.bytes / 2;
  assert.ok(layerBytes > 0);
  detail.setTransportVisible(false);
  schedule(13, true);
  await advance(160);
  detail.bind(13, true);
  assert.equal(strengths.riverPatch, false);
  assert.equal(detail.bytes, 2 * layerBytes);
  schedule(14, true);
  await advance(160);
  detail.bind(14, true);
  assert.equal(strengths.riverPatch, true);
  assert.equal(strengths.localShore, !(globalThis.navigator?.deviceMemory <= 4));
  assert.ok(detail.bytes > 2 * layerBytes);
  const riverBytes = detail.bytes;
  await advance(1500);
  assert.equal(detail.bytes, riverBytes);
  detail.setTransportVisible(true);
  schedule(14, false);
  detail.bind(14, false);
  assert.equal(strengths.riverPatch, false);
  assert.equal(strengths.routeStrength, 0);
  await advance(160);
  detail.bind(14, false);
  assert.equal(strengths.routeStrength, 1);
  assert.equal(strengths.fineStrength, 1);
  assert.equal(detail.bytes, 2 * layerBytes);
  detail.setTransportVisible(false);
  schedule(14, true);
  await advance(160);
  schedule(15, true);
  detail.releaseCloseUp();
  await advance(160);
  detail.bind(1, false);
  assert.equal(detail.bytes, 0);
  assert.equal(strengths.localShore, false);
  assert.equal(strengths.routeStrength, 0);
});

test("world zoom and hidden transport release their large textures after a short grace", async t => {
  const { detail, strengths, advance, countUploads, countDeleted, countChanges, countDepthReleases } = detailHarness(t);
  const matrix = createGlobeCamera().writeMatrix(new Float32Array(9));
  const schedule = zoom => detail.schedule(matrix, 1920, 1080, 500 * zoom, zoom);
  const patch = detailView(matrix, 1920, 1080, 2500, 5, 4096, globalThis.navigator?.deviceMemory <= 4);
  const layerBytes = patch.width * patch.height * 4;
  schedule(5);
  await advance(160);
  assert.equal(detail.bytes, 2 * layerBytes);

  schedule(1);
  await advance(160);
  detail.bind(1);
  assert.equal(strengths.fineStrength, 0);
  assert.equal(strengths.routeStrength, 1);
  detail.setTransportVisible(false);
  detail.bind(1);
  assert.equal(strengths.routeStrength, 0);
  assert.equal(detail.bytes, 2 * layerBytes);
  const changes = countChanges();
  await advance(1500);
  assert.equal(detail.bytes, 0);
  assert.equal(countDeleted(), 2);
  assert.equal(countChanges(), changes + 2);
  assert.equal(countDepthReleases(), 0);

  const uploads = countUploads();
  detail.setTransportVisible(true);
  schedule(.6);
  await advance(160);
  detail.bind(.6);
  assert.equal(strengths.routeStrength, 0);
  assert.equal(countUploads(), uploads);
  assert.equal(detail.bytes, 0);
});

test("transport outside its zoom range fades out without an empty upload and reuses a retained patch", async t => {
  const { detail, strengths, advance, countUploads } = detailHarness(t);
  const matrix = createGlobeCamera().writeMatrix(new Float32Array(9));
  const schedule = zoom => detail.schedule(matrix, 640, 480, 230 * zoom, zoom);
  schedule(1);
  await advance(160);
  const bytes = detail.bytes;
  assert.ok(bytes > 0);
  schedule(.9);
  detail.bind(.9);
  assert.equal(strengths.routeStrength, 1);
  await advance(160);
  detail.bind(.9);
  assert.equal(strengths.routeStrength, 0);
  assert.equal(countUploads(), 1);
  assert.equal(detail.bytes, bytes);
  await advance(800);
  schedule(1);
  await advance(160);
  await advance(1000);
  detail.bind(1);
  assert.equal(strengths.routeStrength, 1);
  assert.equal(countUploads(), 1);
  assert.equal(detail.bytes, bytes);

  detail.setTransportVisible(false);
  await advance(800);
  detail.setTransportVisible(true);
  await advance(1000);
  detail.bind(1);
  assert.equal(strengths.routeStrength, 1);
  assert.equal(countUploads(), 1);
});

test("short excursions to world zoom reuse the fine patch on the way back", async t => {
  const { detail, strengths, advance, countUploads, countDeleted } = detailHarness(t);
  const matrix = createGlobeCamera().writeMatrix(new Float32Array(9));
  const schedule = zoom => detail.schedule(matrix, 640, 480, 230 * zoom, zoom);
  detail.setTransportVisible(false);
  schedule(5);
  await advance(160);
  const bytes = detail.bytes;
  assert.ok(bytes > 0);

  schedule(1);
  await advance(900);
  detail.bind(1);
  assert.equal(strengths.fineStrength, 0);
  schedule(5);
  await advance(1700);
  detail.bind(5);
  assert.equal(strengths.fineStrength, 1);
  assert.equal(countUploads(), 1);
  assert.equal(countDeleted(), 0);
  assert.equal(detail.bytes, bytes);
});

test("hiding transport cancels its pending bake without interrupting the fine map", async t => {
  const queued = [];
  const { detail, strengths, advance, countUploads } = detailHarness(t, undefined, {
    postTask: fn => new Promise(resolve => queued.push(() => resolve(fn()))),
  });
  const matrix = createGlobeCamera().writeMatrix(new Float32Array(9));
  detail.schedule(matrix, 640, 480, 1600, 5);
  await advance(160);
  assert.equal(queued.length, 2);
  detail.setTransportVisible(false);
  queued.splice(0).forEach(run => run());
  await advance(0);
  detail.bind(5);
  assert.equal(countUploads(), 1);
  assert.equal(strengths.fineStrength, 1);
  assert.equal(strengths.routeStrength, 0);

  detail.setTransportVisible(true);
  assert.equal(queued.length, 1);
  queued.shift()();
  await advance(0);
  detail.bind(5);
  assert.equal(countUploads(), 2);
  assert.equal(strengths.routeStrength, 1);
});

test("local soundings wrap at longitude 180 and never request tiles beyond the poles or cache capacity", () => {
  const present = Array.from({ length: 162 }, (_, i) => (i % 18) + "_" + Math.floor(i / 18));
  const manifest = { tiles: { cols: 18, rows: 9, tile_pixels: 600, present } };
  for (const [lon, lat, row] of [[179, 89, 0], [-179, -89, 8]]) {
    const patch = depthWindow(manifest, [lon, lat], 2048, 10);
    assert.ok(patch.width <= 2048 && patch.height <= 2048);
    const keys = new Set(patch.tiles.map(t => t.key));
    assert.equal(keys.size, 9);
    assert.ok(keys.has("17_" + row) && keys.has("0_" + row));
    assert.ok(patch.tiles.every(t => t.x >= 0 && t.x < patch.width && t.y >= 0 && t.y < patch.height));
  }
});

test("globe uses the editor's encoded depth, user scale and blended sea colors", () => {
  const encoding = { max_depth_m: 11000 };
  const colors = Uint8Array.from({ length: 1024 }, (_, i) => (i >> 2) ^ (i % 4));
  const palette = depthPalette({ colors, source: { getManifest: () => ({ encoding }) } }, 1.25);
  for (const value of [0, 1, 30, 160, 255]) {
    const i = depthToToneIndex(decodeBathymetryDepth(value, encoding), 1.25);
    assert.deepEqual(palette.subarray(4 * value, 4 * value + 4), colors.subarray(4 * i, 4 * i + 4));
  }
});
