import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createGlobeWeather } from "../js/core/globe/globe_weather.js";

function setup(t, { limit = 4096, failed = [], compact = false } = {}) {
  const state = { active: 4, program: "prior", requests: [], closed: [], deleted: [], uploads: [], changes: 0 };
  const gl = {
    MAX_TEXTURE_SIZE: "limit", ACTIVE_TEXTURE: "active", CURRENT_PROGRAM: "program", TEXTURE0: 0,
    RG8: "RG8", R8: "R8", NO_ERROR: 0, isContextLost: () => false,
    getParameter: key => key === "limit" ? limit : state[key],
    createTexture: () => ({}), deleteTexture: texture => state.deleted.push(texture),
    activeTexture: unit => { state.active = unit; }, useProgram: program => { state.program = program; },
    bindTexture() {}, texParameteri() {}, generateMipmap() {},
    texImage2D(...args) { state.uploads.push([state.active, args[2], args.at(-1).width]); },
    getError: () => failed.includes(state.uploads.at(-1)[2]) ? 1 : 0,
    getUniformLocation: (_, name) => name, uniform1i(name, value) { state[name] = value; },
  };
  const globals = {
    fetch: async (url, { signal }) => {
      state.requests.push({ url, signal });
      const width = url.pathname.endsWith("vortex.webp") ? 384 : Number(url.pathname.slice(-9, -5));
      return { ok: true, blob: async () => width };
    },
    createImageBitmap: async width => ({
      width, height: width === 384 ? width : width / 2, close: () => state.closed.push(width),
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
  const create = () => createGlobeWeather(gl, "globe", () => { state.changes++; }, compact);
  return { state, layer: create(), create };
}

test("clouds and vortices publish independently, restore GL state and release both on toggle", async t => {
  const { state, layer, create } = setup(t);
  assert.equal(layer.ready, false);
  await setImmediate();
  assert.equal(layer.ready, true);
  assert.deepEqual(state.uploads, [[12, "RG8", 2048], [13, "R8", 384]]);
  assert.deepEqual(state.closed, [2048, 384]);
  assert.equal(state.changes, 2);
  assert.equal(layer.bytes, Math.ceil((2048 * 1024 * 2 + 384 * 384) * 4 / 3));
  assert.equal(state.cloudBands, 12);
  assert.equal(state.cloudVortex, 13);
  assert.equal(state.active, 4);
  assert.equal(state.program, "prior");
  layer.dispose();
  layer.dispose();
  assert.equal(state.deleted.length, 2);
  assert.equal(state.cloudBandsReady, 0);
  assert.equal(state.cloudVortexReady, 0);
  assert.equal(state.program, "prior");
  assert.equal(layer.bytes, 0);
  const next = create();
  await setImmediate();
  assert.equal(next.ready, true);
  assert.equal(state.cloudVortexReady, 1);
  next.dispose();
});

test("a failed full-size upload falls back and storm failure leaves the compact bands usable", async t => {
  const { state, layer } = setup(t, { failed: [2048, 384] });
  await setImmediate();
  assert.deepEqual(state.closed, [2048, 1024, 384]);
  assert.equal(state.deleted.length, 2);
  assert.equal(state.compactClouds, 1);
  assert.equal(state.changes, 1);
  assert.equal(layer.ready, true);
  assert.equal(layer.bytes, Math.ceil(1024 * 512 * 2 * 4 / 3));
  layer.dispose();
});

test("failed compact clouds skip the dependent storm and leave no allocation", async t => {
  const { state, layer } = setup(t, { compact: true, failed: [1024] });
  await setImmediate();
  assert.deepEqual(state.closed, [1024]);
  assert.equal(state.deleted.length, 1);
  assert.equal(state.changes, 0);
  assert.equal(layer.ready, false);
  assert.equal(layer.bytes, 0);
});

test("closing while decoding cancels uploads and callbacks", async t => {
  const { state, layer } = setup(t, { limit: 1024 });
  layer.dispose();
  await setImmediate();
  assert.ok(state.requests[0].signal.aborted);
  assert.deepEqual(state.closed, [1024]);
  assert.deepEqual(state.uploads, []);
  assert.equal(state.changes, 0);
});
