import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createHabitat } from "../js/core/globe/globe_habitat.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const geo = (id, anchor, area) => ({
  type: "Feature",
  geometry: d3.geoCircle().center(anchor).radius(.06)(),
  properties: { id, anchor, area_sqkm: area },
});

function setup(t) {
  const initial = Object.getOwnPropertyDescriptor(globalThis, "d3");
  Object.defineProperty(globalThis, "d3", { configurable: true, value: d3 });
  t.after(() => {
    if (initial) Object.defineProperty(globalThis, "d3", initial);
    else delete globalThis.d3;
  });
}

function record(draw, view) {
  const projection = d3.geoOrthographic().rotate(view.center.map(value => -value))
    .scale(view.radius).translate([view.width / 2, view.height / 2]);
  const fills = [];
  const context = {
    beginPath() { this.lines = []; },
    moveTo(...point) { this.lines.push([point]); },
    lineTo(...point) { this.lines.at(-1).push(point); },
    closePath() {}, clip() {}, save() {}, restore() {},
    fill() { fills.push({ rings: this.lines, color: this.fillStyle }); },
  };
  draw(context, projection, view);
  return fills;
}

const viewAt = center => ({ width: 800, height: 600, radius: 12000, zoom: 30, center });

test("modern habitat lazily indexes actual footprints across the date line and omits distant shapes", async t => {
  setup(t);
  let loads = 0;
  const assets = {
    async ensureUrbanShapeAssets() {
      loads++;
      return { features: [
        geo("west", [179.86, -17.68], 70),
        geo("east", [-179.92, -17.70], 50),
        geo("elsewhere", [0, 55], 210),
        geo("tiny", [-179.9, -17.76], 1),
      ] };
    },
  };
  const habitat = createHabitat({ scenarioId: "modern_world", bookmarkDate: "2026.1.1" }, { assets });
  const view = viewAt([179.95, -17.67]);
  assert.equal(await habitat.prepare({ ...view, zoom: 7 }), null);
  assert.equal(loads, 0);
  const draw = await habitat.prepare(view);
  assert.equal(record(draw, view)[0].rings.length, 2);
  assert.equal(await habitat.prepare(viewAt([130, 20])), null);
  assert.equal(loads, 1);
});

test("historical habitat uses the scenario rank and stable city coordinates instead of modern outlines", async t => {
  setup(t);
  const habitat = createHabitat({
    scenarioId: "tno_1962", bookmarkDate: "1962.1.1",
    loadSettlements: async () => ({
      query({ center, landmarkLimit }) {
        assert.deepEqual(center, [12.57, 44.28]);
        assert.equal(landmarkLimit, 0);
        return { cities: [{ id: "ravenna", rank: "small", coordinates: center }] };
      },
    }),
  }, {
    assets: { ensureUrbanShapeAssets: () => assert.fail("historic city shows a modern footprint") },
  });
  const view = viewAt([12.57, 44.28]);
  const one = record(await habitat.prepare(view), view);
  const two = record(await habitat.prepare(view), view);
  assert.deepEqual(one, two);
  assert.equal(one[0].rings.length, 1);
  assert.ok(one[1].rings.length > 0);
  assert.ok(one[0].rings[0].every(([x, y]) => Math.hypot(x - 400, y - 300) < 3));
  await assert.rejects(habitat.prepare(view, AbortSignal.abort()), { name: "AbortError" });
});
