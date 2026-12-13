import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createGlobeElevation } from "../js/core/globe/globe_elevation.js";

function setup(t, { maxSize = 4096, uploadError, forceCompact = false, holdDecode = false } = {}) {
  const seen = {
    active: 3, program: "original", removed: [], closed: [], uploaded: [], changes: [],
    requested: [], parameters: {},
  };
  let resumeDecode;
  const decodeGate = new Promise(resolve => { resumeDecode = resolve; });
  const gl = {
    MAX_TEXTURE_SIZE: "limit", ACTIVE_TEXTURE: "active", CURRENT_PROGRAM: "program", TEXTURE0: 0,
    TEXTURE_WRAP_S: "wrapS", TEXTURE_WRAP_T: "wrapT", REPEAT: "repeat", CLAMP_TO_EDGE: "clamp",
    R8: "r8", RED: "red", NO_ERROR: 0,
    getParameter: key => key === "limit" ? maxSize : seen[key],
    createTexture: () => ({}), deleteTexture: texture => seen.removed.push(texture),
    isContextLost: () => false, getError: () => Number(uploadError?.(seen.uploaded.at(-1).width) || 0),
    bindTexture() {}, generateMipmap() {},
    activeTexture: unit => { seen.active = unit; }, useProgram: value => { seen.program = value; },
    texParameteri(_target, parameter, value) { seen.parameters[parameter] = value; },
    texImage2D(_target, _level, storage, format, _type, { width }) {
      seen.uploaded.push({ width, unit: seen.active, storage, format });
    },
    getUniformLocation: (_, name) => name,
    uniform1i(name, value) { seen[name] = value; },
  };
  const globals = {
    navigator: { deviceMemory: 8 },
    fetch: async (url, { signal }) => {
      const width = url.pathname.endsWith("4096.webp") ? 4096 : 2048;
      seen.requested.push({ width, signal });
      return { ok: true, blob: async () => width };
    },
    createImageBitmap: async width => {
      if (holdDecode) await decodeGate;
      return { width, height: width / 2, close() { seen.closed.push(width); } };
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const elevation = createGlobeElevation(gl, "globe", () => {
    seen.changes.push(elevation.ready ? "ready" : "failed");
  }, forceCompact);
  t.after(() => elevation.dispose());
  return { seen, elevation, resumeDecode };
}

test("the on-demand compact height map uses one repeating channel and releases its allocation", async t => {
  const { seen, elevation } = setup(t, { forceCompact: true });
  assert.equal(elevation.ready, false);
  await setImmediate();
  assert.equal(elevation.ready, true);
  assert.equal(elevation.failed, false);
  assert.equal(elevation.bytes, Math.ceil(2048 * 1024 * 4 / 3));
  assert.deepEqual(seen.uploaded, [{ width: 2048, unit: 14, storage: "r8", format: "red" }]);
  assert.equal(seen.parameters.wrapS, "repeat");
  assert.equal(seen.parameters.wrapT, "clamp");
  assert.equal(seen.elevationMap, 14);
  assert.equal(seen.active, 3);
  assert.equal(seen.program, "original");
  assert.deepEqual(seen.changes, ["ready"]);
  assert.deepEqual(seen.closed, [2048]);
  elevation.dispose();
  elevation.dispose();
  assert.equal(seen.removed.length, 1);
  assert.equal(elevation.ready, false);
  assert.equal(elevation.bytes, 0);
});

test("a failed standard upload falls back to a compact map", async t => {
  const { seen, elevation } = setup(t, { uploadError: width => width === 4096 });
  await setImmediate();
  assert.deepEqual(seen.uploaded.map(upload => upload.width), [4096, 2048]);
  assert.deepEqual(seen.closed, [4096, 2048]);
  assert.equal(seen.removed.length, 1);
  assert.deepEqual(seen.changes, ["ready"]);
  assert.equal(elevation.ready, true);
});

test("failed uploads in both tiers release their allocations and report unavailable terrain", async t => {
  const { seen, elevation } = setup(t, { uploadError: () => true });
  await setImmediate();
  assert.deepEqual(seen.uploaded.map(upload => upload.width), [4096, 2048]);
  assert.equal(seen.removed.length, 2);
  assert.equal(seen.program, "original");
  assert.equal(elevation.ready, false);
  assert.equal(elevation.bytes, 0);
  assert.equal(elevation.failed, true);
  assert.deepEqual(seen.changes, ["failed"]);
});

test("an unsupported texture size reports failure asynchronously without fetching", async t => {
  const { seen, elevation } = setup(t, { maxSize: 1024 });
  assert.equal(elevation.failed, false);
  await setImmediate();
  assert.equal(elevation.failed, true);
  assert.equal(elevation.ready, false);
  assert.equal(elevation.bytes, 0);
  assert.deepEqual(seen.changes, ["failed"]);
  assert.equal(seen.requested.length, 0);
});

test("closing before bitmap decode aborts the request and recycles the late bitmap", async t => {
  const { seen, elevation, resumeDecode } = setup(t, { holdDecode: true });
  await setImmediate();
  elevation.dispose();
  resumeDecode();
  await setImmediate();
  assert.equal(seen.requested[0].signal.aborted, true);
  assert.deepEqual(seen.closed, [4096]);
  assert.equal(seen.uploaded.length, 0);
  assert.equal(seen.changes.length, 0);
});
