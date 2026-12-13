import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createElevationPatch } from "../js/core/globe/globe_elevation_patch.js";

function setup(t, limit = 4096, compact = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = {
    active: 3, requests: [], uploads: [], closed: [], removed: [], changes: 0, error: 0,
  };
  const gl = {
    MAX_TEXTURE_SIZE: "max", ACTIVE_TEXTURE: "active", TEXTURE0: 0,
    R8: "r8", RED: "red", NO_ERROR: 0, isContextLost: () => false,
    getParameter: key => key === "max" ? limit : seen.active,
    createTexture: () => ({}), deleteTexture: texture => seen.removed.push(texture),
    activeTexture(unit) { seen.active = unit; },
    bindTexture(_, texture) { seen.bound = texture; },
    texParameteri() {},
    texStorage2D(_, levels, format, width, height) {
      seen.storage = [seen.active, levels, format, width, height];
    },
    texSubImage2D(_, level, x, y, format, type, bitmap) { seen.uploads.push([x, y, format, bitmap.id]); },
    generateMipmap() { seen.mipmaps = seen.bound; },
    getError: () => seen.error,
  };
  t.mock.method(globalThis, "fetch", async (url, { signal }) => {
    const id = url.pathname.split("/").at(-1);
    seen.requests.push({ id, signal, url });
    return { ok: id !== seen.missing, blob: async () => id };
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  globalThis.createImageBitmap = async (id, options) => {
    if (seen.delay) await seen.delay;
    return { width: options.resizeWidth ?? 1200, height: options.resizeHeight ?? 1200, id, close: () => seen.closed.push(id) };
  };
  const patch = createElevationPatch(gl, () => { seen.changes++; }, compact);
  t.after(() => {
    patch.dispose();
    if (original) Object.defineProperty(globalThis, "createImageBitmap", original);
    else delete globalThis.createImageBitmap;
  });
  async function move(lon, lat, zoom = 12) {
    patch.update(lon, lat, zoom);
    t.mock.timers.tick(140);
    await setImmediate();
  }
  return { patch, seen, move };
}

test("nearby terrain waits for the requested window then joins the date-line tiles in map order", async t => {
  const { patch, seen, move } = setup(t);
  await move(15, 25, 7.99);
  patch.update(15, 25, 8);
  t.mock.timers.tick(139);
  patch.update(179, 31, 8);
  t.mock.timers.tick(139);
  assert.equal(patch.rect, null);
  assert.equal(seen.requests.length, 0);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(patch.rect, [17 / 18, 2 / 9, 2 / 18, 2 / 9]);
  assert.deepEqual(seen.storage, [16, 12, "r8", 2400, 2400]);
  assert.equal(seen.requests[0].url.href, new URL("../vendor/textures/globe/detail/2-17.webp", import.meta.url).href);
  assert.deepEqual(seen.uploads, [
    [0, 0, "red", "2-17.webp"], [1200, 0, "red", "2-0.webp"],
    [0, 1200, "red", "3-17.webp"], [1200, 1200, "red", "3-0.webp"],
  ]);
  assert.equal(seen.bound, seen.mipmaps);
  assert.equal(seen.active, 3);
  assert.equal(seen.closed.length, 4);
  assert.equal(patch.bytes, 7_680_000);
  await move(-179, 30);
  await move(-169, 30);
  assert.equal(seen.requests.length, 4);
  await move(-167, 30);
  assert.equal(seen.requests.length, 6);
  assert.equal(seen.changes, 2);
  assert.equal(seen.removed.length, 1);
  await move(180, 30);
  assert.equal(seen.requests.length, 6);
  await move(180, 30, 1);
  assert.equal(patch.bytes, 0);
  assert.equal(patch.rect, null);
  assert.equal(seen.removed.length, 3);
});

test("polar rows clamp and old source blobs are evicted on a long flight", async t => {
  const { patch, seen, move } = setup(t);
  await move(0, 90);
  assert.equal(patch.rect[1], 0);
  await move(0, -90);
  assert.equal(patch.rect[1], 7 / 9);
  await move(0, 10);
  await move(0, 90);
  assert.equal(seen.requests.length, 16);
  assert.ok(seen.requests.every(({ id }) => /^[0-8]-[89]\.webp$/.test(id)));
});

test("failed windows keep the last usable GPU binding without retrying on every frame", async t => {
  const { patch, seen, move } = setup(t);
  await move(0, 10);
  const previous = patch.rect, texture = seen.bound;
  seen.missing = "3-11.webp";
  await move(60, 10);
  await move(61, 10);
  assert.equal(seen.requests.length, 8);
  assert.equal(seen.closed.length, 7);
  assert.equal(seen.uploads.length, 4);
  seen.error = 1;
  await move(120, 10);
  assert.equal(seen.removed.length, 1);
  assert.equal(seen.bound, texture);
  assert.equal(seen.active, 3);
  assert.deepEqual(patch.rect, previous);
  assert.equal(seen.changes, 1);
  patch.dispose();
  patch.dispose();
  assert.equal(seen.removed.length, 2);
  assert.equal(patch.bytes, 0);
});

test("superseded decodes and late responses after disposal cannot replace terrain", async t => {
  const { patch, seen, move } = setup(t);
  let resume;
  seen.delay = new Promise(resolve => { resume = resolve; });
  await move(0, 10);
  await move(85, 30);
  assert.ok(seen.requests.slice(0, 4).every(({ signal }) => signal.aborted));
  patch.dispose();
  resume();
  await setImmediate();
  assert.ok(seen.requests.every(({ signal }) => signal.aborted));
  assert.equal(seen.closed.length, 8);
  assert.deepEqual(seen.uploads, []);
  assert.equal(seen.changes, 0);
  assert.equal(patch.rect, null);
});

test("compact terrain only loads a half-size window when close to the ground", async t => {
  const { patch, seen, move } = setup(t, 2048, true);
  await move(86, 28, 12);
  assert.equal(seen.requests.length, 0);
  await move(86, 28, 24);
  assert.deepEqual(seen.storage, [16, 11, "r8", 1200, 1200]);
  assert.equal(patch.bytes, 1_920_000);
  await move(86, 28, 8);
  assert.equal(patch.bytes, 0);
  assert.equal(seen.removed.length, 1);
});

test("a device that cannot fit a full window stays on the global elevation map", async t => {
  const { patch, seen, move } = setup(t, 2048);
  await move(86, 28, 24);
  assert.equal(seen.requests.length, 0);
  assert.equal(patch.rect, null);
  assert.equal(patch.bytes, 0);
});
