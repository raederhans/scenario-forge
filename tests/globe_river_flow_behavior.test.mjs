import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appendEstuaries } from "../js/core/globe/globe_estuaries.js";
import { riverFlowDirections } from "../js/core/globe/globe_river_flow.js";
import { getRiverVisibilityProfile } from "../js/core/renderer/river_layer_render_owner.js";

const world = JSON.parse(readFileSync(new URL("../data/global_rivers.geojson", import.meta.url), "utf8"));
function globeRivers() {
  const lines = world.features.flatMap(feature => {
    const { properties, geometry } = feature;
    if (getRiverVisibilityProfile(feature).classKind !== "river") return [];
    const paths = geometry.type === "MultiLineString" ? geometry.coordinates : [geometry.coordinates];
    return paths.map(coordinates => ({ ...properties, coordinates, classKind: "river" }));
  });
  return appendEstuaries({ source: "global", lines });
}

test("known river tips orient their connected inland and seaward courses in the source data", () => {
  const rivers = globeRivers();
  const flow = riverFlowDirections(rivers);
  const endingAt = (name, lon) => rivers.lines.find(l => l.name_en === name && l.coordinates.at(-1)[0] === lon);
  const startingAt = (name, lon) => rivers.lines.find(l => l.name_en === name && l.coordinates[0][0] === lon);
  assert.equal(flow.get(endingAt("Yangtze", 119.6063)), 1);
  assert.equal(flow.get(endingAt("Yangtze", 112.7818)), -1);
  assert.equal(flow.get(endingAt("Amazon", -52.7118)), 1);
  assert.equal(flow.get(endingAt("Rosetta Branch", 30.3985)), 1);
  assert.equal(flow.get(startingAt("Damietta Branch", 31.8447)), -1);
  assert.equal(flow.get(endingAt("Nile", 31.0906)), 1);
  assert.equal(flow.get(endingAt("Yangtze", 116.1975)), undefined);
  assert.equal(flow.get(rivers.lines.find(l => l.name_en === "Danube")), undefined);
});

test("the port-linked estuary branches advance downstream, with contradictory tidal routes left undirected", () => {
  const rivers = globeRivers();
  const flow = riverFlowDirections(rivers);
  const estuary = (name, i) => rivers.lines.find(l => l.name_en === name && l.id.endsWith(":mouth:" + i));
  for (let i = 0; i < 9; i++) assert.equal(flow.get(estuary("Yangtze", i)), 1);
  for (const i of [0, 5, 8, 13, 14, 17, 18]) assert.equal(flow.get(estuary("Amazon", i)), 1);
  assert.equal(flow.get(estuary("Amazon", 16)), -1);
  assert.equal(flow.get(estuary("Amazon", 11)), undefined);
  assert.equal(flow.get(estuary("Amazon", 15)), undefined);
});

test("custom river names never inherit directions from the global topology", () => {
  const rivers = globeRivers();
  assert.equal(riverFlowDirections({ ...rivers, source: "custom" }), null);
  assert.equal(riverFlowDirections({ ...rivers, source: "regional" }), null);
});
