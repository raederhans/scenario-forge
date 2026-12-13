import assert from "node:assert/strict";
import test from "node:test";
import { addTreeMeshes, buildCityGreenery, TREE_SHAPES } from "../js/core/globe/globe_city_greenery.js";

function streetAxis(spans) {
  const center = spans.length >> 1;
  let edge = -spans.slice(0, center).reduce((a, b) => a + b, spans[center] / 2);
  return spans.map(span => {
    const midpoint = edge + span / 2;
    edge += span;
    return { midpoint, span };
  });
}

function cityGrid(bearing = 0, columns = streetAxis(Array(7).fill(1.08)), rows = streetAxis(Array(7).fill(.9))) {
  const parts = [];
  for (let row = -3; row <= 3; row++) {
    for (let column = -3; column <= 3; column++) {
      if (Math.hypot(column, row) > 3.5 || (row === 1 && column === 2)) continue;
      const { midpoint: u, span: stepX } = columns[column + 3];
      const { midpoint: v, span: stepY } = rows[row + 3];
      const cellX = u * Math.cos(bearing) - v * Math.sin(bearing);
      const cellY = u * Math.sin(bearing) + v * Math.cos(bearing);
      parts.push({ x: cellX + .016, y: cellY - .018, bearing: bearing + .17,
        width: stepX * .52, length: stepY * .46, cellX, cellY, stepX, stepY, gridBearing: bearing });
    }
  }
  return parts;
}

const paris = { id: "paris", countryCode: "FR", coordinates: [2.34, 48.86], rank: "metropolis" };

test("city greenery has stable placement and a hard instance cap", () => {
  const parts = cityGrid();
  const first = buildCityGreenery(paris, parts, { limit: 17 });
  assert.equal(first.length, 17);
  assert.deepEqual(first, buildCityGreenery(paris, parts, { limit: 17 }));
  assert.deepEqual(first.slice(0, 3), buildCityGreenery(paris, parts, { limit: 3 }));
  assert.deepEqual(buildCityGreenery(paris, parts, { limit: 0 }), []);
  assert.deepEqual(buildCityGreenery(paris, [], { limit: 5 }), []);
  assert.ok(first.every(part => part.kind === 3 && part.windows === 0 && part.height > .08 && part.height < .32));
});

test("canopies fit their rotated city grid without covering roads, eaves, or adjacent trees", () => {
  const bearing = .73, parts = cityGrid(bearing);
  const trees = buildCityGreenery(paris, parts, { limit: 32 });
  assert.ok(trees.length > 15);
  const { stepX, stepY } = parts[0];
  for (const [index, tree] of trees.entries()) {
    const radius = Math.max(tree.width, tree.length) * .5;
    const u = tree.x * Math.cos(bearing) + tree.y * Math.sin(bearing);
    const v = tree.y * Math.cos(bearing) - tree.x * Math.sin(bearing);
    assert.ok(Math.abs(u - Math.round(u / stepX) * stepX) + radius < .44 * stepX);
    assert.ok(Math.abs(v - Math.round(v / stepY) * stepY) + radius < .44 * stepY);
    for (const part of parts) {
      const x = tree.x - part.x, y = tree.y - part.y;
      const along = Math.abs(x * Math.cos(part.bearing) + y * Math.sin(part.bearing));
      const across = Math.abs(y * Math.cos(part.bearing) - x * Math.sin(part.bearing));
      assert.ok(Math.hypot(Math.max(0, along - .58 * part.width), Math.max(0, across - .58 * part.length)) >= radius);
    }
    for (const other of trees.slice(index + 1)) {
      assert.ok(Math.hypot(other.x - tree.x, other.y - tree.y) >= radius + Math.max(other.width, other.length) * .5);
    }
  }
});

test("unequal parcels keep each tree inside its own street boundaries", () => {
  const xSpans = [.69, 1.38, .82, 1.08, .94, 1.32, .72];
  const ySpans = [1.22, .73, 1.08, .90, .83, 1.25, .75];
  const columns = streetAxis(xSpans), rows = streetAxis(ySpans);
  const bearing = .74, parts = cityGrid(bearing, columns, rows);
  const trees = buildCityGreenery(paris, parts);
  assert.ok(trees.length > 10);
  const withOutskirts = axis => {
    const first = axis[0], last = axis.at(-1);
    return [{ ...first, midpoint: first.midpoint - first.span }, ...axis, { ...last, midpoint: last.midpoint + last.span }];
  };
  const xAxis = withOutskirts(columns), yAxis = withOutskirts(rows);
  for (const tree of trees) {
    const radius = Math.max(tree.width, tree.length) / 2;
    const x = tree.x * Math.cos(bearing) + tree.y * Math.sin(bearing);
    const y = tree.y * Math.cos(bearing) - tree.x * Math.sin(bearing);
    assert.ok(xAxis.some(({ midpoint, span }) => Math.abs(x - midpoint) + radius < .44 * span));
    assert.ok(yAxis.some(({ midpoint, span }) => Math.abs(y - midpoint) + radius < .44 * span));
  }
});

test("plant species and planting density respond to geography and scenario year", () => {
  const parts = cityGrid();
  const cairo = { ...paris, id: "cairo", countryCode: "EG", coordinates: [31.24, 30.04] };
  const tokyo = { ...paris, id: "tokyo", countryCode: "JP", coordinates: [139.73, 35.67] };
  const moscow = { ...paris, id: "moscow", countryCode: "RU", coordinates: [37.62, 55.76] };
  const modern = buildCityGreenery(tokyo, parts, { year: 2026 });
  const period = buildCityGreenery(tokyo, parts, { year: 1936, historical: true });
  const dry = buildCityGreenery(cairo, parts, { year: 2026 });
  const northern = buildCityGreenery(moscow, parts, { year: 2026 });
  assert.ok(period.length > 0 && period.length < modern.length);
  assert.ok(dry.length > 0 && dry.length < modern.length);
  assert.ok(dry.some(tree => tree.shape === "treePalm"));
  assert.ok(northern.filter(tree => tree.shape === "treeConifer").length > northern.length * .5);
  assert.ok(modern.every(tree => tree.shape !== "treePalm" && tree.paint !== 3));
});

test("tree meshes use a small geometry budget and supply bark and foliage coordinates", () => {
  const counts = new Map();
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  let mesh;
  function add(shape, draw) {
    mesh = { triangles: 0, bark: 0, leaves: 0 };
    counts.set(shape, mesh);
    draw();
  }
  function face(points, texCoord) {
    const triangles = points.length - 2;
    assert.ok(points.every(point => point.every(Number.isFinite)));
    mesh.triangles += triangles;
    if (texCoord.every(([x]) => x >= 6 && x <= 7)) mesh.bark += triangles;
    else mesh.leaves += triangles;
  }
  function ringPrism(profile, sides) {
    assert.ok(profile.every(([z, r]) => Number.isFinite(z) && r > 0));
    const triangles = (profile.length - 1) * sides * 2 + sides - 2;
    mesh.triangles += triangles;
    mesh.leaves += triangles;
  }
  addTreeMeshes({ add, face, ringPrism, uv });
  assert.deepEqual([...counts.keys()], TREE_SHAPES);
  for (const mesh of counts.values()) {
    assert.ok(mesh.triangles <= 55);
    assert.ok(mesh.bark > 0 && mesh.leaves > mesh.bark);
  }
});
