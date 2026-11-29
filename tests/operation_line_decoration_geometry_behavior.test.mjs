import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createOperationLineGeometry, getOperationGraphicPreset, getOperationalLinePreset } from "../js/core/renderer/operation_graphic_geometry.js";

const sandbox = {};
vm.runInNewContext(readFileSync(new URL("../vendor/d3.v7.min.js", import.meta.url), "utf8"), sandbox);
const d3 = sandbox.d3;
const straight = length => [[0, 0], [length, 0]];

function polygons(kind, segments, options = {}) {
  const { decoration } = createOperationLineGeometry(segments, d3, { kind, width: 2, ...options });
  return decoration.split("M").slice(1).map(path => {
    assert.ok(path.endsWith("Z"));
    const points = path.slice(0, -1).split("L").map(pair => pair.split(",").map(Number));
    assert.ok(points.every(point => point.length === 2 && point.every(Number.isFinite)));
    return points;
  });
}

test("ribbons widen along their shafts, then flare into a single terminal point", () => {
  const widths = [];
  for (const kind of ["attack", "offensive_line", "spearhead_line"]) {
    const [polygon] = polygons(kind, [[[0, 0], [25, 0], [50, 0], [100, 0]]]);
    const tip = polygon.findIndex(([x, y]) => x === 100 && y === 0);
    const side = polygon.slice(0, tip);
    assert.ok(side.length >= 4);
    assert.deepEqual(polygon.slice(tip + 1), side.toReversed().map(([x, y]) => [x, -y]));
    assert.ok(side.every(([, y], i) => i === 0 || y >= side[i - 1][1]));
    assert.ok(side.at(-1)[1] > side.at(-2)[1]);
    widths.push(side.at(-1)[1]);
  }
  assert.ok(widths[0] > widths[1] && widths[1] > widths[2]);
});

test("short arrows have distinct shoulders behind the tip and a bounded width", () => {
  const [polygon] = polygons("attack", [straight(0.1)]);
  assert.ok(polygon.every(([x, y]) => x >= 0 && x <= 0.1 && Math.abs(y) < 0.05));
  assert.equal(polygon.filter(([x]) => x === 0.1).length, 1);
  assert.ok(Math.abs(d3.polygonArea(polygon)) > 0);
  const [turn] = polygons("attack", [[[0, 0], [0.2, 0.2], [0.1, 0]]]);
  assert.deepEqual(turn, polygon);
});

test("only the terminal projected fragment has an arrowhead", () => {
  const [shaft, arrow] = polygons("attack", [straight(40), [[100, 0], [160, 0]]]);
  assert.deepEqual(shaft.filter(([x]) => x === 40).map(p => Math.sign(p[1])), [1, -1]);
  assert.deepEqual(arrow.filter(([x]) => x === 160), [[160, 0]]);
  assert.ok(arrow.every(([x]) => x >= 100));
  assert.equal(shaft[1][1], arrow[0][1]);
});

test("longer lines carry more teeth, and flipping reflects each tooth about the centerline", () => {
  for (const kind of ["frontline", "defensive_line"]) {
    const small = polygons(kind, [straight(50)]);
    const long = polygons(kind, [straight(160)]);
    assert.ok(small.length > 0 && long.length > small.length);
    assert.ok(long.every(tooth => tooth.length === (kind === "frontline" ? 3 : 4) && tooth[1][1] > 0));
    const flipped = polygons(kind, [straight(160)], { flipped: true });
    assert.deepEqual(flipped, long.map(tooth => tooth.map(([x, y]) => [x, y ? -y : 0])));
  }
});

test("encirclement teeth face into the ring for either winding", () => {
  const ring = [[0, 0], [80, 0], [80, 80], [0, 80]];
  for (const segment of [ring, ring.toReversed()]) {
    const teeth = polygons("encirclement", [segment], { closed: true, curved: false });
    assert.ok(teeth.length >= 4);
    assert.ok(teeth.every(([, tip]) => d3.polygonContains(ring, tip)));
  }
});

test("zoom preserves screen-space tooth spacing and size", () => {
  const normal = polygons("frontline", [straight(160)]);
  const zoomed = polygons("frontline", [straight(80)], { zoom: 2 });
  assert.deepEqual(zoomed.map(tooth => tooth.map(([x, y]) => [2 * x, 2 * y])), normal);
});

test("preset dimensions scale with the width control and remain constant on screen", () => {
  for (const zoom of [1, 4]) {
    for (const factor of [1, 2]) {
      const screen = value => value * zoom / factor;
      for (const [kind, depth, pitch] of [["frontline", 7.5, 16.8], ["defensive_line", 5.5, 14]]) {
        const width = getOperationalLinePreset(kind).width * factor;
        const [first, second] = polygons(kind, [straight(500)], { width, zoom });
        assert.ok(Math.abs(screen(second[1][0] - first[1][0]) - pitch) < 1e-8);
        assert.equal(screen(first[1][1]), depth);
        if (kind === "defensive_line") assert.ok(Math.abs(screen(first[2][0] - first[1][0]) - depth) < 1e-8);
      }
      for (const [kind, neck] of [["attack", 16.8], ["offensive_line", 12], ["spearhead_line", 8]]) {
        const preset = kind === "attack" ? getOperationGraphicPreset(kind) : getOperationalLinePreset(kind);
        const [arrow] = polygons(kind, [straight(500)], { width: preset.width * factor, zoom });
        assert.ok(Math.abs(screen(2 * arrow[1][1]) - neck) < 1e-8);
        if (kind === "attack") {
          assert.ok(Math.abs(screen(2 * arrow[0][1]) - 4) < 0.1);
          assert.ok(Math.abs(screen(2 * arrow[2][1]) - 27) < 0.2);
        }
      }
    }
  }
});
