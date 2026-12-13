import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import topojson from "../vendor/topojson-client.min.js";
import { boundaryIncludes, lineLength, listBorderNeighbors, traceBorder } from "../js/core/divisions/borders.js";
import { deployFront } from "../js/core/divisions/orders.js";
import "../js/core/scenario_chunk_format_shared.js";

const geo = (id, ring, properties = {}) => ({
  type: "Feature",
  properties: { id, cntr_code: "XY", ...properties },
  geometry: { type: "Polygon", coordinates: [ring] },
});
const box = (id, x0, y0, x1, y1, properties) => geo(
  id, [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], properties,
);
const stateFor = (features, assignments) => ({
  activeScenarioId: "test",
  mapSemanticMode: "political",
  landData: { type: "FeatureCollection", features },
  scenarioBaselineOwnersByFeatureId: Object.freeze(assignments),
});

test("trace uses political groups, excludes water and same-side overlaps, and leaves separate spans apart", () => {
  const state = stateFor([
    box("target", 0, 0, 1, 3),
    box("north", 1, 2, 2, 3),
    box("south", 1, 0, 2, 0.5),
    box("sea", 1, 0.5, 2, 2, { geometry_role: "strait" }),
    box("pointOnly", 1, 3, 2, 4),
    box("coincident", 0, 0, 1, 3),
    box("shell_FB_01", -1, 0, 0, 3, { interactive: false }),
  ], {
    target: "AAA", north: "BBB", south: "BBB", sea: "CCC",
    pointOnly: "DDD", coincident: "EEE", shell_FB_01: "FFF",
  });
  assert.deepEqual(listBorderNeighbors(state, "AAA"), ["BBB"]);
  const lines = traceBorder(state, "AAA", "BBB");
  assert.deepEqual(lines.map(line => line.map(point => point[1]).sort((a, b) => a - b)), [[2, 3], [0, 0.5]]);
  assert.ok(lines.flat().every(([x]) => x === 1));
  assert.deepEqual(traceBorder(state, "AAA", "CCC"), []);
});

test("territory edits move new border traces and deployment checks to the same effective country", () => {
  const state = stateFor([box("a", 0, 0, 1, 2), box("b", 1, 0, 2, 2), box("c", 2, 0, 3, 2)],
    { a: "AAA", b: "BBB", c: "CCC" });
  state.sovereignBaseColors = { AAA: "#aabbcc", BBB: "#223344", CCC: "#774422" };
  state.visualOverrides = {};
  state.colorRevision = 0;
  const original = traceBorder(state, "AAA", "BBB")[0];
  assert.ok(original.every(([x]) => x === 1));
  state.visualOverrides.b = "#AABBCC";
  state.colorRevision++;
  assert.deepEqual(listBorderNeighbors(state, "AAA"), ["CCC"]);
  const edited = traceBorder(state, "AAA", "CCC")[0];
  assert.ok(edited.every(([x]) => x === 2));
  assert.ok(original.every(([x]) => x === 1));
  state.operationalLines = [{ id: "f", kind: "frontline", borderTags: ["AAA", "CCC"], points: edited }];
  state.divisions = [{ id: "division", nationTag: "AAA", frontId: "f", anchor: null }];
  state.headquarters = [];
  const plan = () => deployFront(state, "f", "AAA", ([x]) => x < 2 ? "b" : "c");
  assert.equal(plan().divisions[0].anchor.featureId, "b");
  state.visualOverrides = { b: "#ff0099" };
  assert.deepEqual(listBorderNeighbors(state, "AAA"), []);
  assert.deepEqual(plan(), {});
  state.visualOverrides = {};
  assert.deepEqual(listBorderNeighbors(state, "AAA"), ["BBB"]);
  assert.deepEqual(traceBorder(state, "AAA", "BBB")[0], original);
});

test("close but unconnected coasts are not a land border, even in the same spatial cell", () => {
  const state = stateFor([
    box("one", 0, 0, 1, 2), box("other", 1.000001, 0, 2, 2),
  ], { one: "AAA", other: "BBB" });
  assert.deepEqual(listBorderNeighbors(state, "AAA"), []);
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), []);
});

test("federal boundaries include constituent republics without including colonies", () => {
  const state = stateFor([
    box("union", 0, 0, 1, 1),
    box("republic", 0, 1, 1, 2),
    box("autonomous", 0, 2, 1, 3),
    box("colony", 0, 3, 1, 4),
    box("other", 1, 0, 2, 4),
  ], { union: "AAA", republic: "BBB", autonomous: "CCC", colony: "DDD", other: "EEE" });
  state.scenarioCountriesByTag = {
    AAA: {},
    BBB: { parent_owner_tag: "AAA", subject_kind: "union_republic" },
    CCC: { parent_owner_tag: "BBB", subject_kind: "autonomous_republic" },
    DDD: { parent_owner_tag: "AAA", subject_kind: "colony" },
  };
  assert.ok(boundaryIncludes(state, "AAA", "AAA"));
  assert.ok(boundaryIncludes(state, "aaa", "bbb"));
  assert.ok(boundaryIncludes(state, "AAA", "CCC"));
  assert.ok(!boundaryIncludes(state, "BBB", "AAA"));
  assert.ok(!boundaryIncludes(state, "AAA", "DDD"));
  assert.deepEqual(listBorderNeighbors(state, "EEE"), ["AAA", "DDD"]);
  assert.deepEqual(traceBorder(state, "AAA", "EEE"), [[[1, 0], [1, 3]]]);
  assert.deepEqual(traceBorder(state, "EEE", "AAA"), [[[1, 0], [1, 3]]]);
  assert.deepEqual(traceBorder(state, "BBB", "EEE"), [[[1, 1], [1, 3]]]);
  assert.deepEqual(traceBorder(state, "EEE", "CCC"), [[[1, 2], [1, 3]]]);
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), []);
});

function stateWithSeam() {
  const state = stateFor([
    box("a", 0, 0, 1, 3),
    geo("b", [[1, 0], [2, 0], [2, 3], [1.01, 3], [1.01, 0.75], [1, 0.75], [1, 0]]),
  ], { a: "AAA", b: "BBB" });
  state.landBgData = { type: "FeatureCollection", features: [box("land", -1, -1, 3, 4)] };
  return state;
}

test("traces opposing inland parcel edges along the source curve instead of bridging endpoints", () => {
  const state = stateWithSeam();
  const line = traceBorder(state, "AAA", "BBB")[0];
  assert.ok(lineLength(line) > 300);
  assert.ok(line.every(([x]) => Math.abs(x - 1) <= 0.011));
  assert.ok(line.some(([, y]) => y > 2.95));
  assert.deepEqual(traceBorder(state, "BBB", "AAA")[0], line);
});

test("nearby land edges do not extend an existing border through water or a third country", () => {
  const state = stateWithSeam();
  const obstruction = box("obstruction", 1, 0.75, 1.01, 3);
  const untouched = [[[1, 0], [1, 0.75]]];
  state.waterRegionsData = { type: "FeatureCollection", features: [obstruction] };
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), untouched);
  state.waterRegionsData = null;
  state.landData = { type: "FeatureCollection", features: [...state.landData.features, obstruction] };
  state.scenarioBaselineOwnersByFeatureId = Object.freeze({ a: "AAA", b: "BBB", obstruction: "CCC" });
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), untouched);
});

test("known mainland contact does not generate a new border between separate near-coastal islands", () => {
  const state = stateFor([
    box("a", 0, 0, 1, 3), box("b", 1, 0, 2, 3),
    box("a-island", 10, 0, 11, 3), box("b-island", 11.01, 0, 12, 3),
  ], { a: "AAA", b: "BBB", "a-island": "AAA", "b-island": "BBB" });
  state.landBgData = { type: "FeatureCollection", features: [
    box("land1", -1, -1, 3, 4), box("land2", 9, -1, 13, 4),
  ] };
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), [[[1, 0], [1, 3]]]);
});

test("ownership replacement invalidates the index and traced coordinates are detached from map geometry", () => {
  const state = stateFor([
    box("origin", 0, 0, 1, 1), box("adjacent", 1, 0, 2, 1),
  ], { origin: "AAA", adjacent: "BBB" });
  const previous = traceBorder(state, "AAA", "BBB");
  assert.equal(previous.length, 1);
  previous[0][0][0] = -999;
  assert.ok(traceBorder(state, "AAA", "BBB")[0].every(([x]) => x === 1));
  state.scenarioBaselineOwnersByFeatureId = Object.freeze({ origin: "AAA", adjacent: "CCC" });
  assert.deepEqual(listBorderNeighbors(state, "AAA"), ["CCC"]);
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), []);
});

test("unpromoted or outgoing scene geometry cannot seed a new scenario index", () => {
  const state = stateFor([
    box("left", 0, 0, 1, 1), box("right", 1, 0, 2, 1),
  ], { left: "AAA", right: "BBB" });
  state.scenarioPoliticalChunkData = { ...state.landData, globalCoverage: true };
  state.sceneSnapshot = { sceneScenarioId: "outgoing" };
  assert.deepEqual(listBorderNeighbors(state, "AAA"), []);
  state.sceneSnapshot.sceneScenarioId = state.activeScenarioId;
  assert.deepEqual(listBorderNeighbors(state, "AAA"), ["BBB"]);
});

test("a shared geographic edge across the antimeridian never becomes a whole-world line", () => {
  const left = geo("left", [[179, -1], [-179, -1], [-179, 0], [179, 0], [179, -1]]);
  const right = geo("right", [[179, 0], [-179, 0], [-179, 1], [179, 1], [179, 0]]);
  const state = stateFor([left, right], { left: "AAA", right: "BBB" });
  assert.deepEqual(traceBorder(state, "AAA", "BBB"), []);
});

test("Topological fallback works when no feature collection has been promoted", t => {
  const previous = globalThis.topojson;
  t.after(() => {
    if (previous === undefined) delete globalThis.topojson;
    else globalThis.topojson = previous;
  });
  globalThis.topojson = topojson;
  const topology = {
    type: "Topology",
    arcs: [
      [[0, 0], [1, 0]], [[1, 0], [1, 1]], [[1, 1], [0, 1], [0, 0]],
      [[1, 0], [2, 0], [2, 1], [1, 1]],
    ],
    objects: { political: { type: "GeometryCollection", geometries: [
      { id: "left", type: "Polygon", arcs: [[0, 1, 2]] },
      { id: "right", type: "Polygon", arcs: [[3, ~1]] },
    ] } },
  };
  const state = { ...stateFor([], { left: "AAA", right: "BBB" }), runtimePoliticalTopology: topology };
  const [line] = traceBorder(state, "AAA", "BBB");
  assert.deepEqual(line, [[1, 0], [1, 1]]);
});

test("published HOI4 1936 traces the western and East Prussian borders separately, finds Soviet republic contacts and leaves the Channel open", async () => {
  const base = new URL("../data/scenarios/hoi4_1936/", import.meta.url);
  const id = "hoi4_1936";
  const chunkId = "political.coarse.r0c0";
  const [raw, assignments, countries, masks] = await Promise.all([
    readFile(new URL(`chunks/${chunkId}.json`, base), "utf8").then(JSON.parse),
    readFile(new URL("owners.by_feature.json", base), "utf8").then(text => JSON.parse(text).owners),
    readFile(new URL("countries.json", base), "utf8").then(text => JSON.parse(text).countries),
    readFile(new URL("../../europe_topology.json", base), "utf8").then(JSON.parse),
  ]);
  const payload = globalThis.__scenarioForgeScenarioChunkFormatShared.decodeScenarioChunkPayload(raw, topojson);
  const state = {
    // A temporarily inconsistent viewport should not replace the complete
    // coarse base for this query.
    ...stateFor([box("unused", 150, 70, 151, 71)], assignments),
    activeScenarioId: id,
    scenarioCountriesByTag: countries,
    landBgData: topojson.feature(masks, masks.objects.land),
    waterRegionsData: topojson.feature(masks, masks.objects.water_regions),
    activeScenarioChunks: { scenarioId: id, payloadByChunkId: { [chunkId]: { payload } } },
    scenarioBundleCacheById: { [id]: { chunkRegistry: { byLayer: { political: [
      { id: chunkId, globalCoverage: true, lod: "coarse" },
    ] } } } },
  };
  const neighbors = listBorderNeighbors(state, "GER");
  assert.ok(neighbors.includes("POL") && neighbors.includes("FRA"));
  assert.ok(!neighbors.includes("ENG"));
  const east = traceBorder(state, "GER", "POL");
  const west = traceBorder(state, "GER", "FRA");
  const easternPoland = traceBorder(state, "SOV", "POL");
  assert.ok(lineLength(east[0]) > 750);
  assert.ok(east.some(line => lineLength(line) > 450 && line.every(([lon, lat]) => lon > 18 && lat > 53)));
  assert.ok(lineLength(west[0]) > 25);
  assert.ok(lineLength(easternPoland[0]) > 125);
  assert.ok([...east, ...west, ...easternPoland].every(line => line.length <= 128));
  assert.ok(east[0].every(([lon, lat]) => lon > 12 && lon < 25 && lat > 47 && lat < 56));
  assert.ok(west[0].every(([lon, lat]) => lon > 5 && lon < 9 && lat > 47 && lat < 51));
  assert.ok(listBorderNeighbors(state, "POL").includes("SOV"));
  assert.ok(easternPoland.every(line => line.every(([lon, lat]) => lon > 23 && lon < 31 && lat > 47 && lat < 57)));
  assert.deepEqual(traceBorder(state, "FRA", "ENG"), []);
});
