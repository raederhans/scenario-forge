import assert from "node:assert/strict";
import test from "node:test";
import {
  addStyleMeshes, cityStyle, EXTRA_PAINT, EXTRA_ROOF_PAINT, STYLE_SHAPES, styleBuilding,
} from "../js/core/globe/globe_city_styles.js";

const shanghai = { countryCode: "CN", coordinates: [121.47, 31.23] };
const paris = { countryCode: "FR", coordinates: [2.35, 48.86] };
const moscow = { countryCode: "RU", coordinates: [37.62, 55.75] };
const chicago = { countryCode: "US", coordinates: [-87.63, 41.88] };
const cairo = { countryCode: "EG", coordinates: [31.24, 30.04] };
const nairobi = { countryCode: "KE", coordinates: [36.82, -1.29] };
const part = { shape: "house", x: .8, y: .3, width: .52, length: .61, height: .28,
  bearing: .6, paint: 2, windows: .83, seed: .25, kind: 0 };
const center = { core: .84, random: () => .33, rank: "metropolis" };

test("urban styles inherit culture from the site and use geographic fallback for old city records", () => {
  assert.equal(cityStyle(shanghai, 1936).region, "eastAsia");
  assert.equal(cityStyle({ coordinates: shanghai.coordinates }, 1936).id, cityStyle(shanghai, 1936).id);
  assert.equal(cityStyle({ ...cairo, countryCode: "FR" }, 1936).region, "europe");
  assert.equal(cityStyle(nairobi, 2025).region, "generic");
  assert.equal(cityStyle({ coordinates: [0, 0] }, undefined, true).era, "prewar");
  assert.equal(cityStyle({ coordinates: [0, 0] }).era, "contemporary");
});

test("the era changes silhouettes and walls while preserving street placement and the skyline model", () => {
  const old = styleBuilding(cityStyle(shanghai, 1936, true), part, center);
  const present = styleBuilding(cityStyle(shanghai, 2025), part, center);
  assert.equal(old.shape, "tileHouse");
  assert.equal(present.shape, "slab");
  assert.notEqual(old.paint, present.paint);
  assert.ok(old.height < .34);
  for (const field of ["x", "y", "bearing", "kind", "seed"]) {
    assert.equal(old[field], part[field]);
    assert.equal(present[field], part[field]);
  }
  const tower = styleBuilding(cityStyle(shanghai, 2025),
    { ...part, shape: "tower", height: 1.2 }, center);
  assert.equal(tower.shape, "tower");
  assert.ok(tower.height > 1.2);
  assert.ok(EXTRA_PAINT[tower.paint - 7]);
  assert.ok(EXTRA_ROOF_PAINT[tower.paint - 7]);
});

test("regional styles create distinct footprints for façades, apartment slabs and courtyards", () => {
  const continental = styleBuilding(cityStyle(paris, 1936, true), part, center);
  const midcentury = cityStyle(moscow, 1962, true);
  const slab = styleBuilding(midcentury, part, center);
  const factory = styleBuilding(cityStyle(chicago, 1936, true), part, { ...center, core: .2 });
  const courtyard = styleBuilding(cityStyle(cairo, 1936, true), part, center);
  assert.equal(continental.shape, "streetWall");
  assert.equal(midcentury.roadPattern, "superblock");
  assert.equal(slab.shape, "slab");
  assert.ok(slab.width / slab.length > continental.width / continental.length);
  assert.equal(factory.shape, "shed");
  assert.equal(courtyard.shape, "courtyard");
  assert.ok(courtyard.windows < continental.windows);
});

test("every regional silhouette keeps a small mesh with separate valid roof faces", () => {
  const meshes = new Map();
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  let current;
  function add(name, emit) {
    current = [];
    emit();
    meshes.set(name, current);
  }
  function face(vertices, coords) {
    assert.equal(vertices.length, coords.length);
    current.push({ vertices, coords });
  }
  function box(x0, x1, y0, y1, z0, z1, top = true) {
    const low = [[x0,y0,z0], [x1,y0,z0], [x1,y1,z0], [x0,y1,z0]];
    const high = low.map(([x,y]) => [x,y,z1]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      face([low[i], low[j], high[j], high[i]], uv);
    }
    if (top) face(high, uv);
  }
  addStyleMeshes({ add, box, face, uv });
  assert.deepEqual([...meshes.keys()], STYLE_SHAPES);
  for (const faces of meshes.values()) {
    assert.ok(faces.reduce((n, { vertices }) => n + vertices.length - 2, 0) <= 40);
    const roofs = faces.filter(({ coords }) => coords.every(([u]) => u >= 4 && u <= 5));
    assert.ok(roofs.length > 0 && roofs.length < faces.length);
    for (const { vertices: [p, q, r, ...rest] } of faces) {
      for (const v of [p, q, r, ...rest]) assert.ok(v.every(Number.isFinite));
      const a = q.map((v, i) => v - p[i]), b = r.map((v, i) => v - p[i]);
      assert.ok(Math.hypot(a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]) > 0);
    }
  }
});
