import assert from "node:assert/strict";
import test from "node:test";
import { connectRiverOutlets } from "../js/core/globe/globe_river_outlets.js";

const rosetta = {
  id: "river_1127", name_en: "Rosetta Branch", classKind: "river",
  coordinates: [[30.4259, 31.3847], [30.4265, 31.4095], [30.4246, 31.429], [30.415, 31.4409], [30.3985, 31.4434]],
};
const damietta = {
  id: "river_1128", name_en: "Damietta Branch", classKind: "river",
  coordinates: [[31.8447, 31.5253], [31.8307, 31.4989], [31.8248, 31.4841]],
};
const rivers = { source: "global", lines: [rosetta, damietta] };
const coast = (...coordinates) => [{ coastline: true, geometry: { type: "MultiLineString", coordinates } }];
// Short excerpts of the TNO delta. The western outlet ends inland. The
// eastern branch already meets the shore within its channel width.
const delta = coast(
  [[30.33589, 31.49442], [30.3681, 31.47527], [30.3681, 31.51403], [30.36966, 31.51333], [30.52607, 31.46911]],
  [[31.7008, 31.4836], [31.8801, 31.5383]],
);

test("delta extension crosses the active sea edge once, widens offshore and keeps both original reaches", () => {
  const result = connectRiverOutlets(rivers, delta);
  assert.equal(rivers.lines.length, 2);
  assert.equal(result.lines.length, 3);
  assert.equal(result.lines[0], rosetta);
  assert.equal(result.lines[1], damietta);
  const outlet = result.lines[2];
  const [tip, bank, sea] = outlet.coordinates;
  assert.deepEqual(tip, rosetta.coordinates.at(-1));
  assert.ok(Math.abs(bank[0] - 30.3681) < .00001 && bank[1] > 31.47527 && bank[1] < 31.51403);
  assert.ok(sea[0] < bank[0] && sea[1] > bank[1]);
  const overlap = Math.hypot(94.8 * (bank[0] - sea[0]), 111.2 * (bank[1] - sea[1]));
  assert.ok(overlap > 1 && overlap < 2);
  assert.ok(outlet.halfWidthsKm[0] < outlet.halfWidthsKm[1] && outlet.halfWidthsKm[1] < outlet.halfWidthsKm[2]);
  assert.equal(connectRiverOutlets(result, delta), result);
});

test("the simplified TNO globe coast connects Rosetta along its terminal bearing", () => {
  const overview = coast([[30.29703, 31.35829], [30.33303, 31.49718], [30.36904, 31.51454], [30.52607, 31.46911]]);
  const { lines } = connectRiverOutlets(rivers, overview);
  assert.equal(lines.length, 3);
  const [, [lon, lat]] = lines[2].coordinates;
  assert.ok(lon > 30.333 && lon < 30.37 && lat > 31.497 && lat < 31.515);
});

test("reversing the source and coast does not change which end reaches the water", () => {
  const reverse = { ...rosetta, coordinates: [...rosetta.coordinates].reverse() };
  const edges = delta[0].geometry.coordinates.map(path => [...path].reverse());
  const result = connectRiverOutlets({ source: "global", lines: [reverse] }, coast(...edges));
  assert.equal(result.lines.length, 2);
  assert.deepEqual(result.lines[1].coordinates, connectRiverOutlets(rivers, delta).lines[2].coordinates);
});

test("known outlets never bridge arbitrary, already crossed, distant or obstructed shores", () => {
  const latitude = y => [[30.2, y], [30.55, y]];
  for (const borders of [
    [], [{ ...delta[0], coastline: false }],
    coast(latitude(31.445)), coast(latitude(31.58)), coast(latitude(31.40)),
    coast(latitude(31.43), latitude(31.48)), coast(latitude(31.48), latitude(31.485)),
    coast([[30.43, 31.40], [30.43, 31.55]]),
  ]) assert.equal(connectRiverOutlets(rivers, borders), rivers);
});

test("regional, edited, unnamed, preconnected and existing estuary reaches keep their own geometry", () => {
  const branch = { ...rosetta, id: "other", name_en: "Other", coordinates: [rosetta.coordinates.at(-1), [30.39, 31.46]] };
  for (const snapshot of [
    { ...rivers, source: "custom" }, { ...rivers, source: "regional" },
    { ...rivers, lines: [{ ...rosetta, name_en: "", id: "elsewhere" }] },
    { ...rivers, lines: [{ ...rosetta, estuary: true }] },
    { ...rivers, lines: [rosetta, branch] },
  ]) assert.equal(connectRiverOutlets(snapshot, delta), snapshot);
});
