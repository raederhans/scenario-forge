import assert from 'node:assert/strict';
import test from 'node:test';
import { createContourPolygonQuery, packContourPolygons } from '../js/core/renderer/paint_contour_water_mask.js';

const square = (x, y, size) => [[x,y], [x+size,y], [x+size,y+size], [x,y+size], [x,y]];
const shore = {
  type: 'Polygon',
  coordinates: [[[179, -1], [-179, -1], [-179, 1], [179, 1], [179, -1]], square(179.5, -.5, 1)],
};
const lake = { type: 'Feature', properties: { water_type: 'lake' },
  geometry: { type: 'Polygon', coordinates: [square(-1.05, 4.1, 1)] } };

function query(large, cached = true) {
  const features = [shore, lake];
  if (large) {
    const islands = Array.from({ length: 4000 }, (_, i) =>
      [square(20 + i % 100, 10 + Math.floor(i / 100), .4)]);
    features.push({ type: 'MultiPolygon', coordinates: islands });
  }
  return createContourPolygonQuery(packContourPolygons(features), cached);
}

for (const large of [false, true]) {
  test(`water query preserves coast, holes, wraparound and lake semantics (${large ? 'world' : 'local'})`, () => {
    const contains = query(large);
    assert.equal(contains(179.3, .2), true);
    assert.equal(contains(-180.7, .2), true);
    assert.equal(contains(-179.8, .2), false);
    assert.equal(contains(180.2, .2), false);
    assert.equal(contains(-.75, 4.5), true);
    assert.equal(contains.exceptLakes(-.75, 4.5), false);
    assert.equal(contains.exceptLakes(-179.25, .25), true);
    // Both points are in a cell crossed by a horizontal edge.
    assert.equal(contains(-.7, 4.15), true);
    assert.equal(contains.interior(-.7, 4.15), false);
    assert.equal(contains(-.7, 4.05), false);
    assert.equal(contains.interior(-.7, 4.5), true);
    assert.equal(contains(10, 90), false);
    assert.equal(contains(10.25, -90), false);
  });
}

test('repeated world queries agree with exact intersections across many tiny islands', () => {
  const cached = query(true);
  const exact = query(true, false);
  for (let i = 0; i < 4000; i += 1) {
    const x = 20 + i % 100, y = 10 + Math.floor(i / 100);
    for (const delta of [.33, .45, .7, .09]) {
      const expected = delta < .4;
      assert.equal(exact(x + delta, y + .2), expected);
      assert.equal(cached(x + delta, y + .2), expected);
      assert.equal(cached(x + delta - 360, y + .2), expected);
    }
  }
});
