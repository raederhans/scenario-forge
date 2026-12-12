import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { bakeGlobe } from "../js/core/globe/globe_baker.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");

function recordCanvas(t) {
  const surfaces = [], draws = [];
  let lines;
  const context = {
    fillRect(...rect) { draws.push({ type: "ocean", color: this.fillStyle, rect }); },
    beginPath() { lines = []; },
    moveTo(x, y) { lines.push([[x, y]]); },
    lineTo(x, y) { lines.at(-1).push([x, y]); },
    closePath() {},
    fill() { draws.push({ type: "fill", color: this.fillStyle, alpha: this.globalAlpha, lines }); },
    stroke() {
      draws.push({ type: "stroke", color: this.strokeStyle, alpha: this.globalAlpha, width: this.lineWidth, lines });
    },
  };
  class Surface {
    constructor(width, height) { this.width = width; this.height = height; surfaces.push(this); }
    getContext(type) { return type === "2d" ? context : null; }
  }
  for (const [key, value] of Object.entries({ d3, OffscreenCanvas: Surface })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  return { surfaces, draws, context };
}

const ice = { type: "Feature", geometry: d3.geoCircle().center([0, -90]).radius(10)() };
const island = { type: "Feature", geometry: {
  type: "Polygon", coordinates: [[[170, -5], [170, 5], [-170, 5], [-170, -5], [170, -5]]],
} };
const snapshot = {
  oceanColor: "#103060",
  entries: [
    { feature: island, fillColor: "#cc4411", stroke: true },
    { feature: ice, fillColor: "#fff", alpha: 0.4 },
  ],
  borders: [
    { geometry: { type: "LineString", coordinates: [[-90, 45], [-90, 0]] }, color: "#223", width: 1.5 },
  ],
};

test("bathymetry shows through marine regions while lakes and painted seas cover it", async (t) => {
  const { context, draws } = recordCanvas(t);
  const modes = [];
  const fill = context.fill.bind(context);
  context.fill = () => { modes.push(context.globalCompositeOperation || "source-over"); fill(); };
  const entries = [false, true, false, false].map((oceanSurface) => ({
    feature: island, fillColor: "#145abe", oceanSurface,
  }));
  const call = { entries, landCount: 1, drawPhysical: () => modes.push("terrain") };
  await bakeGlobe(call, { width: 2048, depth: true });
  assert.deepEqual(modes, ["source-over", "terrain", "destination-out", "source-over", "source-over"]);
  assert.equal(draws.some(draw => draw.type === "ocean"), false);
  modes.length = 0;
  await bakeGlobe({ ...call, oceanColor: "#123456" }, { width: 2048 });
  assert.equal(modes.includes("destination-out"), false);
  assert.equal(draws.some(draw => draw.type === "ocean" && draw.color === "#123456"), true);
});

test("extra line layers appear only at detail scale and leave the following stroke solid", async (t) => {
  const { context, draws } = recordCanvas(t);
  const patterns = [];
  context.setLineDash = values => patterns.push(values);
  const call = { entries: [], borders: [
    { ...snapshot.borders[0], minZoom: 2, dash: [2, 4] }, snapshot.borders[0],
  ] };
  await bakeGlobe(call, { width: 2048 });
  assert.equal(draws.filter(draw => draw.type === "stroke").length, 1);
  assert.deepEqual(patterns, []);
  await bakeGlobe(call, { width: 800, view: { height: 600, rotation: [0, 0, 0], radius: 800, zoom: 3 } });
  assert.equal(draws.filter(draw => draw.type === "stroke").length, 3);
  assert.equal(patterns[0][1], 2 * patterns[0][0]);
  assert.deepEqual(patterns[1], []);
});

test("bakes a single 2:1 surface with ordered fills, optional edge sealing and scaled borders", async (t) => {
  const { draws, surfaces } = recordCanvas(t);
  const progress = [];
  const canvas = await bakeGlobe(snapshot, { width: 2048, onProgress: value => progress.push(value) });
  assert.deepEqual(surfaces, [canvas]);
  assert.deepEqual([canvas.width, canvas.height], [2048, 1024]);
  assert.deepEqual(draws.map(({ lines, ...style }) => style), [
    { type: "ocean", color: "#103060", rect: [0, 0, 2048, 1024] },
    { type: "fill", color: "#cc4411", alpha: 1 },
    { type: "stroke", color: "#cc4411", alpha: 1, width: 0.75 },
    { type: "fill", color: "#fff", alpha: 0.4 },
    { type: "stroke", color: "#223", alpha: 1, width: 0.75 },
  ]);
  assert.deepEqual(draws.at(-1).lines[0][0], [512, 256]);
  assert.deepEqual(draws.at(-1).lines[0].at(-1), [512, 512]);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
});

test("the antimeridian splits an island between both texture edges and the south pole stays at the bottom", async (t) => {
  const { draws } = recordCanvas(t);
  const before = structuredClone(snapshot);
  await bakeGlobe(snapshot, { width: 360 });
  const [land, cap] = draws.filter(draw => draw.type === "fill");
  const contains = (shape, point) => shape.lines.some(ring => d3.polygonContains(ring, point));
  assert.ok(contains(land, [5, 90]));
  assert.ok(contains(land, [355, 90]));
  assert.ok(!contains(land, [180, 90]));
  assert.ok(contains(cap, [90, 175]));
  assert.ok(!contains(cap, [90, 5]));
  assert.deepEqual(snapshot, before);
});

test("a large border mesh preserves all lines in order and ignores hidden layers", async (t) => {
  const { draws } = recordCanvas(t);
  const coordinates = Array.from({ length: 5000 }, (_, i) => [[i / 100, 0], [i / 100, 1]]);
  const geometry = { type: "MultiLineString", coordinates };
  await bakeGlobe({
    oceanColor: "#fff",
    entries: [{ feature: island, fillColor: "#000", alpha: 0 }],
    borders: [
      { geometry, color: "#888", width: 0 },
      { geometry, color: "#333", width: 1.25, alpha: 0.9 },
    ],
  }, { width: 360 });
  const lines = draws.slice(1).flatMap(draw => {
    assert.deepEqual([draw.type, draw.color, draw.alpha], ["stroke", "#333", 0.9]);
    return draw.lines;
  });
  assert.equal(lines.length, coordinates.length);
  assert.ok(lines.every((line, i) => Math.abs(line[0][0] - (180 + i / 100)) < 1e-8));
});

test("preflight rejection avoids allocation and mid-bake cancellation releases the working surface", async (t) => {
  const { surfaces, draws } = recordCanvas(t);
  await assert.rejects(bakeGlobe(snapshot, { width: 255 }), RangeError);
  await assert.rejects(bakeGlobe(snapshot, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(surfaces.length, 0);
  const controller = new AbortController();
  let clock = 0;
  t.mock.method(performance, "now", () => clock += 10);
  await assert.rejects(bakeGlobe(snapshot, {
    signal: controller.signal,
    onProgress(value) { if (value > 0 && value < 1) controller.abort(); },
  }), { name: "AbortError" });
  assert.deepEqual(draws.map(draw => draw.type), ["ocean", "fill", "stroke"]);
  assert.deepEqual([surfaces[0].width, surfaces[0].height], [0, 0]);
});

test("a canvas failure is propagated without retaining the failed texture", async (t) => {
  const { surfaces, context } = recordCanvas(t);
  context.fill = () => { throw new Error("draw failed"); };
  await assert.rejects(bakeGlobe(snapshot), /draw failed/);
  assert.deepEqual([surfaces[0].width, surfaces[0].height], [0, 0]);
});
