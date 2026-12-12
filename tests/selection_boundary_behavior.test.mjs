import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPaintContourGraph, createPaintContourGraphBuilder } from '../js/core/renderer/paint_contour_graph.js';
import { packContourWaterMask } from '../js/core/renderer/paint_contour_water_mask.js';
import { createSelectionBoundaryIndex } from '../js/core/renderer/selection_boundary.js';

const ring = (x, y, size = 1) => [[x,y],[x+size,y],[x+size,y+size],[x,y+size],[x,y]];
const polygon = (id, ...coordinates) => ({ id, geometry: { type: 'Polygon', coordinates } });
function segments(geometry) {
  return new Set((geometry?.coordinates || []).flatMap(line => line.slice(1).map((point, i) =>
    [JSON.stringify(line[i]), JSON.stringify(point)].sort().join('|'))));
}
const edge = (a, b) => [JSON.stringify(a), JSON.stringify(b)].sort().join('|');
const features = [polygon('a', ring(0,0)), polygon('b', ring(1,0)), polygon('island', ring(5,0))];
const mainland = polygon('land', ring(-3, -3, 10)).geometry;
const country = { countryOutline: true };

test('a coastal pond loses only its country highlight, while islands, enclaves and larger lakes remain', () => {
  const outer = ring(0, 0, 2), pond = ring(.001, .5, .009), island = ring(-.1, .4, .009);
  const lake = ring(.01, .8, .4), enclave = ring(.002, 1.4, .009);
  const waterMask = packContourWaterMask({ land: polygon('land', outer).geometry });
  for (const reverse of [false, true]) {
    const orient = r => reverse ? r.slice().reverse() : r;
    const graph = buildPaintContourGraph([
      polygon('a', orient(outer), orient(pond), orient(lake), orient(enclave)),
      polygon('island', orient(island)), polygon('b', orient(enclave)),
    ], { waterMask });
    const index = createSelectionBoundaryIndex(graph), members = new Set(['a', 'island']);
    const visible = [outer, island, lake, enclave];
    assert.deepEqual(segments(index.getBoundaryLines(members, country)), segments({ coordinates: visible }));
    assert.deepEqual(segments(index.getBoundaryLines(members)), segments({ coordinates: [...visible, pond] }));
  }
});

test('blank country selection removes long dry seams only when every opposite parcel is selected', () => {
  const a = polygon('a', ring(0, 0, 2));
  const b = polygon('b', ring(2.005, 0)), c = polygon('c', ring(2.005, 1));
  const graph = buildPaintContourGraph([a, b, c], { waterMask: packContourWaterMask({ land: mainland }) });
  const index = createSelectionBoundaryIndex(graph);
  const all = new Set(['a', 'b', 'c']);
  const west = edge([2, 0], [2, 2]);
  const outline = segments(index.getBoundaryLines(all, country));
  assert.equal(outline.has(west), false);
  assert.equal(outline.has(edge([2.005, 0], [2.005, 1])), false);
  assert.equal(outline.has(edge([2.005, 1], [2.005, 2])), false);
  assert.equal(outline.size, 7, 'no chord across a removed part of the chain');
  assert.ok(segments(index.getBoundaryLines(all)).has(west), 'explicit regions still use exact geometry');
  assert.ok(segments(index.getBoundaryLines(new Set(['a', 'b']), country)).has(west));
  assert.deepEqual(segments(index.getBoundaryLines(all, country)), outline);
});

test('country outline skips its own narrow inland holes but retains an enclave and a large lake', () => {
  const small = ring(1, 1, 0.01), enclave = ring(2, 2, 0.01), lake = ring(3, 3, 1);
  const a = polygon('a', ring(0, 0, 5), small, enclave, lake);
  const b = polygon('b', enclave);
  const graph = buildPaintContourGraph([a, b], {
    waterMask: packContourWaterMask({ land: mainland }), nearSeamTolerance: 0.05,
  });
  const index = createSelectionBoundaryIndex(graph);
  assert.deepEqual(segments(index.getBoundaryLines(new Set(['a']), country)),
    segments({ coordinates: [ring(0, 0, 5), enclave, lake] }));
});

test('a short cap at the junction of three parcels needs both flanks inside the country', () => {
  const cap = polygon('east', [[1,0],[2,0],[2,2],[1,2],[1,1.002],[1,1],[1,0]]);
  const top = polygon('north', ring(0, 1.002)), bottom = polygon('south', ring(0, 0, .99));
  const index = createSelectionBoundaryIndex(buildPaintContourGraph([cap, top, bottom], {
    waterMask: packContourWaterMask({ land: mainland }),
  }));
  const capVisible = ids => segments(index.getBoundaryLines(new Set(ids), country)).has(edge([1,1],[1,1.002]));
  assert.equal(capVisible(['east', 'north']), true);
  assert.equal(capVisible(['east', 'south']), true);
  assert.equal(capVisible(['east', 'north', 'south']), false);
});

test('a thin lake between selected parcels affects only the country highlight, never a strait or the coast mesh', () => {
  const a = polygon('a', ring(0, 0)), b = polygon('b', ring(1.005, 0));
  const shore = edge([1, 0], [1, 1]), ids = new Set(['a', 'b']);
  const water = type => ({ type: 'Feature', properties: { water_type: type },
    geometry: polygon('water', [[1,0],[1.005,0],[1.005,1],[1,1],[1,0]]).geometry });
  for (const [mask, visible] of [
    [null, true],
    [packContourWaterMask({ land: [a.geometry, b.geometry] }), true],
    [packContourWaterMask({ land: mainland, water: [water('lake'), water('strait')] }), true],
    [packContourWaterMask({ land: mainland, water: water('lake') }), false],
  ]) {
    const graph = buildPaintContourGraph([a,b], { waterMask: mask, nearSeamTolerance: mask ? 0.05 : 0 });
    const index = createSelectionBoundaryIndex(graph);
    assert.equal(segments(index.getBoundaryLines(ids, country)).has(shore), visible);
    assert.ok(segments(index.getBoundaryLines(ids)).has(shore));
    assert.ok(segments(index.getBoundaryLines(new Set(['a']), country)).has(shore));
    assert.equal(graph.owners.length, 0);
  }
});

test('moving the parcel across a gap invalidates the cached opposite shore on the blank map', () => {
  const a = polygon('a', ring(0, 0)), b = polygon('b', ring(1.03, 0));
  const builder = createPaintContourGraphBuilder({ waterMask: packContourWaterMask({ land: mainland }) });
  builder.patch([a, b, ...Array.from({ length: 10 }, (_, i) => polygon('f'+i, ring(i+10, 20)))]);
  const westVisible = () => segments(createSelectionBoundaryIndex(builder.finish())
    .getBoundaryLines(new Set(['a', 'b']), country)).has(edge([1, 0], [1, 1]));
  assert.equal(westVisible(), false);
  builder.patch([polygon('b', ring(1.1, 0))]);
  assert.equal(westVisible(), true);
  builder.patch([b]);
  assert.equal(westVisible(), false);
});

test('overlapping unselected parcels do not remove the selected parcel perimeter', () => {
  const a = polygon('a', ring(0, 0, 2));
  const b = polygon('b', [[1,-1],[3,-1],[3,3],[1,3],[1,-1]]);
  const index = createSelectionBoundaryIndex(buildPaintContourGraph([a, b]));
  for (const feature of [a, b]) {
    assert.deepEqual(segments(index.getBoundaryLines(new Set([feature.id]))),
      segments({ coordinates: feature.geometry.coordinates }));
  }
  const both = segments(index.getBoundaryLines(new Set(['a', 'b'])));
  assert.equal(both.has(edge([2,0], [2,2])), false);
  assert.equal(both.has(edge([1,-1], [1,3])), false);
  assert.equal(both.has(edge([0,0], [0,2])), true);
  assert.equal(both.has(edge([3,-1], [3,3])), true);
});

test('selection retains outer and island coasts and removes shared interior arcs', () => {
  const graph = buildPaintContourGraph(features);
  const index = createSelectionBoundaryIndex(graph);
  const both = index.getBoundaryLines(new Set(['a', 'b', 'island']));
  const lines = segments(both);
  assert.equal(both.type, 'MultiLineString');
  assert.equal(lines.size, 10);
  assert.equal(lines.has(edge([1,0],[1,1])), false);
  assert.equal(lines.has(edge([0,0],[1,0])), true);
  assert.equal(lines.has(edge([5,0],[6,0])), true);
  assert.equal(segments(index.getBoundaryLines(new Set(['a']))).has(edge([1,0],[1,1])), true);
  assert.equal(index.getBoundaryLines(new Set()), null);
});
