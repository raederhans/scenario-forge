import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { after } from "node:test";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { buildRiverPatch } from "../js/core/globe/globe_river_patch.js";

const previous = Object.getOwnPropertyDescriptor(globalThis, "d3");
globalThis.d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
after(() => {
  if (previous) Object.defineProperty(globalThis, "d3", previous);
  else delete globalThis.d3;
});

function view(lon = 0, lat = 0) {
  const matrix = createGlobeCamera([lon, lat]).writeMatrix(new Float32Array(9));
  return { width: 241, height: 141, radius: 12742, zoom: 54, rotation: [-lon, -lat, 0], matrix };
}

const reach = (coordinates, more) => ({
  coordinates, classKind: "river", widthFactor: 1.15, minZoom: 1, scalerank: 1, ...more,
});
const eastWest = reach([[-.46, 0], [.46, 0]]);
const northSouth = reach([[0, -.26], [0, .26]]);

function pixel(patch, east = 0, north = 0) {
  const x = Math.floor(patch.width / 2) + east;
  const y = Math.floor(patch.height / 2) - north;
  const offset = (y * patch.width + x) * 4;
  return Array.from(patch.data.subarray(offset, offset + 4));
}

test("orthographic river patch encodes subpixel banks, undirected tangents and connected junctions", async () => {
  const main = await buildRiverPatch({ lines: [eastWest] }, view());
  const reverse = await buildRiverPatch({ lines: [reach([...eastWest.coordinates].reverse())] }, view());
  assert.deepEqual(main.data, reverse.data);
  const [depth, width, axisX, axisY] = pixel(main);
  assert.ok(Math.abs((depth - 128) / 32 - width / 16) <= 1 / 16);
  assert.equal(axisX, 179);
  assert.ok(Math.abs(axisY - 127.5) <= .5);
  assert.ok(pixel(main, 0, 1)[0] > 128);
  assert.ok(pixel(main, 0, 2)[0] < 128);
  assert.equal(pixel(main, 0, 9)[0], 0);
  const joined = await buildRiverPatch({ lines: [eastWest, northSouth] }, view());
  assert.equal(pixel(joined, 0, 9)[2], 77);
  assert.equal(pixel(joined)[0], depth);
  for (let i = -40; i < 40; i++) {
    assert.ok(pixel(joined, i, 0)[0] > 128 && pixel(joined, 0, i)[0] > 128);
  }
});

test("estuary widens continuously beyond the stored width hint and never pinches below the river", async () => {
  const mouth = reach([[-.45, 0], [0, 0], [.45, 0]], { halfWidthsKm: [0, 5, 12] });
  const patch = await buildRiverPatch({ lines: [mouth] }, view());
  assert.ok(pixel(patch, -100, 1)[0] > 128);
  assert.ok(pixel(patch, -50, 7)[0] < 128);
  assert.ok(pixel(patch, 0, 7)[0] > 128);
  assert.ok(pixel(patch, 50, 14)[0] > 128);
  assert.equal(pixel(patch, 99)[1], 255);
  assert.ok(pixel(patch, 99, 22)[0] > 128);
  assert.ok(pixel(patch, 99, 26)[0] < 128);
  const reversed = await buildRiverPatch({ lines: [reach([...mouth.coordinates].reverse(),
    { halfWidthsKm: [...mouth.halfWidthsKm].reverse() })] }, view());
  assert.deepEqual(patch.data, reversed.data);
});

test("rivers meet at the date line, retain north-up placement and cannot bleed through the back hemisphere", async () => {
  const lines = [reach([[179.8, .1], [-179.8, .1]])];
  assert.equal(await buildRiverPatch({ lines }, view(0)), null);
  const dateline = await buildRiverPatch({ lines }, view(180));
  assert.ok(pixel(dateline, 0, 22)[0] > 128);
  assert.equal(pixel(dateline, 0, -22)[0], 0);
  const diagonal = await buildRiverPatch({ lines: [reach([[-.2, -.2], [.2, .2]])] }, view());
  assert.ok(Math.abs(pixel(diagonal)[3] - 178.5) <= .5);
  assert.ok(pixel(diagonal, 30, 30)[0] > 128);
  assert.equal(pixel(diagonal, 30, -30)[0], 0);
});

test("dry breaks survive intermediate points, zoom filtering and styling apply before allocation", async () => {
  const line = reach([[-.4, 0], [-.2, 0], [0, 0], [.4, 0]],
    { classKind: "intermittent", minZoom: 5, widthFactor: .8 });
  const rivers = { lines: [line] };
  const patch = await buildRiverPatch(rivers, view());
  const samples = Array.from({ length: 160 }, (_, x) => pixel(patch, x - 80)[0] >= 128);
  assert.ok(samples.some(Boolean) && samples.some(wet => !wet));
  assert.equal(await buildRiverPatch(rivers, { ...view(), zoom: 4 }), null);
  assert.equal(await buildRiverPatch({ ...rivers, style: { alpha: 0 } }, view()), null);
  assert.equal(await buildRiverPatch({ ...rivers, style: { width: 0 } }, view()), null);
  assert.equal(await buildRiverPatch({ lines: [eastWest] }, view(60)), null);
  const wide = await buildRiverPatch({ lines: [eastWest], style: { width: 2 } }, view());
  assert.ok(pixel(wide, 0, 3)[0] > 128);
});

test("subpixel canals lying between rows retain coverage without connecting separate reaches", async () => {
  const style = { classKind: "canal", widthFactor: .54 };
  const lines = [reach([[-.45, 0], [-.1, 0]], style), reach([[.1, 0], [.45, 0]], style)];
  const patch = await buildRiverPatch({ lines }, { ...view(), height: 140 });
  for (const x of [-60, 60]) {
    const a = pixel(patch, x, 0), b = pixel(patch, x, 1);
    assert.deepEqual(a, b);
    assert.ok(a[0] > 112 && a[0] < 128 && a[1] > 0);
  }
  assert.equal(pixel(patch)[0], 0);
});

test("an obsolete river patch rejects cancellation without returning a partial buffer", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(buildRiverPatch({ lines: [eastWest] }, view(), controller.signal), { name: "AbortError" });
});

test("the flow texture encodes the same eastward downstream vector through a reversed Yangtze reach", async () => {
  const end = [119.6063, 32.1969];
  const coordinates = [[119.21, end[1]], end];
  const source = direction => ({ source: "global",
    lines: [reach(direction, { name: "Yangtze" })] });
  const camera = view(119.41, 32.1969);
  const forward = await buildRiverPatch(source(coordinates), camera);
  const reverse = await buildRiverPatch(source([...coordinates].reverse()), camera);
  assert.deepEqual(forward.data, reverse.data);
  const [depth, , x, y] = pixel(forward);
  assert.ok(depth >= 128 && x > 252 && Math.abs(y - 127.5) <= 1);
  const custom = await buildRiverPatch({ ...source(coordinates), source: "custom" }, camera);
  assert.ok(pixel(custom)[2] < 190);
});
