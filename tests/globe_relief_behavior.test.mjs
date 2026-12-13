import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createGlobeRelief } from "../js/core/globe/globe_relief.js";

function setup(t, maxSize) {
  const seen = { active: 3, program: "initial", closed: [], deleted: [], changes: 0, requests: [] };
  const gl = {
    MAX_TEXTURE_SIZE: "limit", ACTIVE_TEXTURE: "active", CURRENT_PROGRAM: "program", TEXTURE0: 0,
    NO_ERROR: 0, getError: () => seen.error || 0, isContextLost: () => false,
    getParameter: key => key === "limit" ? maxSize : seen[key],
    createTexture: () => ({}), deleteTexture: item => seen.deleted.push(item),
    activeTexture: unit => { seen.active = unit; }, useProgram: value => { seen.program = value; },
    bindTexture(_, texture) { seen.bound = texture; }, texParameteri() {}, generateMipmap() {},
    texImage2D(...args) { seen.upload = [seen.active, args.at(-1).width]; },
    getUniformLocation: (_, name) => name, uniform1i(name, value) { seen[name] = value; },
  };
  const globals = {
    fetch: async (url, { signal }) => {
      seen.requests.push({ url, signal });
      return { ok: true, blob: async () => url.pathname.endsWith("4096.webp") ? 4096 : 2048 };
    },
    createImageBitmap: async width => ({
      width, height: width / 2, close: () => seen.closed.push(width),
    }),
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  return { seen, layer: createGlobeRelief(gl, "globe", () => { seen.changes++; }) };
}

test("compact relief publishes one texture, restores the active GL state and releases its bytes", async t => {
  const { seen, layer } = setup(t, 2048);
  assert.equal(layer.ready, false);
  await setImmediate();
  assert.equal(layer.ready, true);
  assert.equal(layer.bytes, Math.ceil(2048 * 1024 * 2 * 4 / 3));
  assert.equal(seen.requests.length, 1);
  assert.deepEqual(seen.closed, [2048]);
  assert.deepEqual(seen.upload, [8, 2048]);
  assert.equal(seen.terrainNormals, 8);
  assert.equal(seen.terrainReady, 1);
  assert.equal(seen.active, 3);
  assert.equal(seen.program, "initial");
  assert.equal(seen.changes, 1);
  layer.dispose();
  layer.dispose();
  assert.equal(seen.deleted.length, 1);
  assert.equal(layer.bytes, 0);
});

test("closing during an outstanding request does not upload a late result", async t => {
  const { seen, layer } = setup(t, 4096);
  layer.dispose();
  await setImmediate();
  assert.ok(seen.requests[0].signal.aborted);
  assert.equal(seen.upload, undefined);
  assert.equal(seen.changes, 0);
  assert.equal(layer.ready, false);
});

test("upload errors leave a usable smooth globe without a leaked resource", async t => {
  const { seen, layer } = setup(t, 4096);
  seen.error = 1;
  await setImmediate();
  assert.deepEqual(seen.closed, [4096, 2048]);
  assert.equal(seen.deleted.length, 2);
  assert.equal(seen.changes, 0);
  assert.equal(layer.ready, false);
  assert.equal(layer.bytes, 0);
  layer.dispose();
});

test("land cover shares the normals sampler and releases extra storage after leaving the view", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { seen, layer } = setup(t, 2048);
  layer.setLandEnabled(true);
  await setImmediate();
  assert.deepEqual(seen.requests.map(({ url }) => url.pathname.split("/").pop()),
    ["relief-2048.webp", "land-2048.webp"]);
  assert.equal(seen.terrainNormals, 8);
  assert.equal(seen.landMaterialReady, 1);
  assert.equal(layer.bytes, Math.ceil(2048 * 1024 * 4 * 4 / 3));
  assert.equal(seen.deleted.length, 1);
  layer.setLandEnabled(false);
  t.mock.timers.tick(250);
  layer.setLandEnabled(true);
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.equal(seen.requests.length, 2);
  layer.setLandEnabled(false);
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.equal(seen.landMaterialReady, 0);
  assert.equal(layer.bytes, Math.ceil(2048 * 1024 * 2 * 4 / 3));
  assert.equal(seen.deleted.length, 2);
  layer.dispose();
  assert.equal(seen.deleted.length, 3);
});

test("a failed land upgrade keeps the last good relief texture bound", async t => {
  const { seen, layer } = setup(t, 4096);
  await setImmediate();
  const old = seen.bound, bytes = layer.bytes;
  seen.error = 1;
  layer.setLandEnabled(true);
  await setImmediate();
  assert.equal(seen.bound, old);
  assert.ok(!seen.deleted.includes(old));
  assert.equal(seen.deleted.length, 2);
  assert.equal(seen.landMaterialReady, 0);
  assert.equal(layer.bytes, bytes);
  assert.equal(seen.changes, 1);
  layer.dispose();
});
