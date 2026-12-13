import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { unitIdsInsideTheater } from "../js/core/divisions/plans.js";
import {
  buildStrategicOperationVisual, getOperationGraphicPreset, getOperationalLinePreset, projectOperationGraphicSegments,
  STRATEGIC_INK, STRATEGIC_PAPER,
} from "../js/core/renderer/operation_graphic_geometry.js";

const sandbox = {};
vm.runInNewContext(readFileSync(new URL("../vendor/d3.v7.min.js", import.meta.url), "utf8"), sandbox);
const { d3 } = sandbox;
const visual = (kind, entity, options = {}) => {
  const preset = (options.line ? getOperationalLinePreset : getOperationGraphicPreset)(kind);
  const projection = options.projection || (point => point);
  return buildStrategicOperationVisual(entity, { kind, zoom: options.zoom || 1, d3,
    geometryPreset: preset, stylePreset: preset,
    projectSegments: (points, props) => projectOperationGraphicSegments(points, projection, d3, props),
    projectPoint: projection, additionalPaths: entity.additionalPaths,
  });
};
const get = (design, key) => design.art.find(part => part.key === key);

test("route types have distinct terminal shapes and weight, and custom ink reaches the terminal", () => {
  const tints = ["#204466", "#4d221a", "#2a594b"];
  const tails = [];
  const dashes = [];
  for (const [i, kind] of ["retreat", "supply", "naval"].entries()) {
    const route = visual(kind, { points: [[0, 0], [30, 0], [60, 0]], stroke: tints[i], width: 5, opacity: 0.65 }, { zoom: 2 });
    const shaft = get(route, "path"), point = get(route, "terminal"), paper = get(route, "terminal-paper");
    assert.equal(shaft.width * 2, 5);
    assert.equal(shaft.stroke, tints[i]);
    assert.equal(point.stroke, shaft.stroke);
    assert.equal(point.fill, kind === "retreat" ? "none" : shaft.stroke);
    assert.equal(route.opacity, 0.65);
    assert.equal(point.opacity, shaft.opacity);
    assert.equal(paper.stroke, STRATEGIC_PAPER);
    assert.ok(point.d.includes("60,0"));
    tails.push(point.d);
    dashes.push(shaft.dash);
  }
  assert.equal(new Set(tails).size, 3);
  assert.equal(new Set(dashes).size, 3);
});

test("front outline leaves separate sections disconnected and follows fixed screen widths and transparency", () => {
  const entity = { points: [[0, 0], [50, 0]], additionalPaths: [[[70, 20], [120, 20]]], stroke: "#104754", width: 4, opacity: 0 };
  for (const zoom of [1, 2.5]) {
    const front = visual("frontline", entity, { line: true, zoom });
    const path = get(front, "path");
    const paper = get(front, "casing");
    assert.equal(path.d.split("M").length, 3);
    assert.equal(path.width * zoom, 4);
    assert.ok(paper.width > path.width);
    assert.equal(get(front, "keyline").stroke, STRATEGIC_INK);
    assert.equal(get(front, "decoration").fill, entity.stroke);
    assert.equal(front.opacity, 0);
  }
});

test("only a spearhead carries two inset chevrons and neither extends past the terminal tip", () => {
  for (const zoom of [1, 4]) {
    const points = [[0, 10], [155 / zoom, 10]];
    const spear = visual("spearhead_line", { points }, { line: true, zoom });
    const detail = get(spear, "spearhead-chevrons");
    assert.equal(detail.stroke, STRATEGIC_PAPER);
    const strokes = detail.d.split("M").filter(Boolean).map(path => path.split("L").map(pair => pair.split(",").map(Number)));
    assert.equal(strokes.length, 2);
    for (const [a, b, c] of strokes) {
      assert.ok(a[0] < b[0] && c[0] < b[0] && b[0] < 155 / zoom);
      assert.ok(a[1] < 10 && c[1] > 10);
    }
    assert.equal(get(visual("offensive_line", { points }, { line: true, zoom }), "spearhead-chevrons"), undefined);
  }
});

test("rally points draw a staff, foot and solid flag from one coordinate across zoom levels", () => {
  for (const zoom of [1, 4]) {
    const mark = visual("rally", { points: [[10, 20]], stroke: "#364d8b" }, { zoom });
    const flag = get(mark, "flag");
    assert.equal(flag.fill, "#364d8b");
    assert.equal(get(mark, "flag-paper").stroke, STRATEGIC_PAPER);
    assert.ok(mark.hit.includes(flag.d));
    assert.deepEqual(mark.labelAnchor.map((v, i) => (v - [10, 20][i]) * zoom), [6, -34]);
    assert.ok(get(mark, "base").d);
  }
});

test("theater wash follows straight membership edges even when the projection bends the drawn outline", () => {
  const projection = d3.geoEqualEarth().scale(400).translate([600, 300]);
  const points = [[0, 10], [20, 10], [20, 40], [0, 40]];
  const plan = { kind: "theater", points };
  const result = visual(plan.kind, plan, { projection });
  const stations = [[10, 9.5], [10, 10.5], [19.5, 25], [20.5, 25]].map(([lon, lat], id) =>
    ({ id, nationTag: "GER", anchor: { lon, lat } }));
  const drawn = stations.filter(({ anchor }) => d3.polygonContains(result.projectedPoints, projection([anchor.lon, anchor.lat]))).map(row => row.id);
  assert.deepEqual(drawn, unitIdsInsideTheater(plan, stations, "GER"));
  assert.deepEqual(drawn, [1, 2]);
  assert.equal(get(result, "zone-wash").d, result.path);
  const seam = visual("theater", { points: [[170, -10], [-170, -10], [-170, 10], [170, 10]] }, { projection });
  assert.equal((get(seam, "zone-wash").d.match(/Z/g) || []).length, 2);
});
