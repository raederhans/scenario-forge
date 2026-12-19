import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { drawAtlantropaGeography } from "../js/core/renderer/atlantropa_geography.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const data = JSON.parse(readFileSync(new URL(
  "../data/scenarios/tno_1962/atlantropa_geography.geojson", import.meta.url,
), "utf8"));
const all = { oldCoast: true, hydrology: true, landUse: true, settlements: true, engineering: true };

function draw(layers, k = 35, language = "zh", inset) {
  const texts = [];
  const strokes = [];
  const fills = [];
  const dots = [];
  let depth = 0;
  const context = {
    save() { depth++; }, restore() { depth--; },
    moveTo() {}, lineTo() {}, closePath() {}, beginPath() {}, scale() {}, setLineDash() {},
    stroke() { strokes.push(this.strokeStyle); }, fill() { fills.push(this.fillStyle); },
    arc() { dots.push("circle"); }, rect() { dots.push("square"); },
    measureText(t) { return { width: t.length * 8 }; }, strokeText() {},
    fillText(t, x, y) { texts.push({ t, x, y }); },
  };
  const projection = d3.geoEqualEarth().scale(255).center([12.64, 44.94]);
  const pathCanvas = d3.geoPath(projection, context);
  drawAtlantropaGeography({
    context, projection, pathCanvas, k, data, layers, language, riverStyle: { color: "#105ab9" }, inset,
  });
  assert.equal(depth, 0);
  return { texts, strokes, fills, dots };
}

test("Atlas layers independently control comparison, river, urban, land-use and engineering marks", () => {
  assert.deepEqual(draw({}), { texts: [], strokes: [], fills: [], dots: [] });
  const coast = draw({ oldCoast: true });
  assert.ok(coast.strokes.length > 0);
  assert.equal(coast.texts.length + coast.dots.length + coast.fills.length, 0);
  const water = draw({ hydrology: true });
  assert.ok(water.strokes.includes("#105ab9"));
  assert.ok(water.texts.some(({ t }) => t === "拉文纳潟湖"));
  assert.equal(water.dots.length, 0);
  assert.deepEqual(draw({ settlements: true }).dots, Array(5).fill("circle"));
  assert.deepEqual(draw({ engineering: true }).dots, ["square", "square"]);
  assert.equal(new Set(draw({ landUse: true }).fills).size, 5);
});

test("Tour references distinguish the old city and the two rivers without changing ordinary map labels", () => {
  const inset = { pins: ["new_venice", "po_port", "lagoon_gate"], venice: [12.3326, 45.4371] };
  const names = layers => draw(layers, 60, "zh", inset).texts.map(item => item.t);
  assert.ok(names({ settlements: true }).includes("威尼斯"));
  assert.ok(!names({ hydrology: true }).includes("威尼斯"));
  assert.ok(names(all).includes("波河"));
  assert.ok(names(all).includes("阿迪杰河"));
  assert.ok(!draw(all, 60).texts.some(item => item.t === "威尼斯"));
});

test("Detail labels localize, avoid overlapping other geography labels and hide at world scale", () => {
  assert.equal(draw(all, 1).texts.length, 0);
  for (const [language, expected] of [["zh", "新威尼斯"], ["en", "Nuova Venezia"]]) {
    const { texts } = draw(all, 35, language);
    assert.ok(texts.some(({ t }) => t === expected));
    for (const [i, a] of texts.entries()) {
      for (const b of texts.slice(i + 1)) {
        assert.ok(Math.abs(a.y - b.y) >= 16 || Math.abs(a.x - b.x) >= (a.t.length + b.t.length) * 4,
          `${a.t} overlaps ${b.t}`);
      }
    }
  }
});
