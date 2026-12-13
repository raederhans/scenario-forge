import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { collectGlobeRivers, riverStrokes } from "../js/core/globe/globe_rivers.js";

const collection = (...features) => ({ type: "FeatureCollection", features });
const river = (id, coordinates, properties = {}) => ({
  type: "Feature", id, properties: { featurecla: "River", scalerank: 1, ...properties },
  geometry: { type: "LineString", coordinates },
});
const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));

function topologyState(...features) {
  return {
    showRivers: true, riversData: collection(...features),
    topologyPrimary: { objects: { rivers: { geometries: features.map(f => ({ properties: f.properties, id: f.id })) } } },
    contextLayerSourceByName: { rivers: "primary" },
  };
}

test("coarse global and unclassified built-in layers reuse classified rivers without mutating project data", async t => {
  const detail = read("data/global_rivers.geojson");
  let loads = 0;
  const previous = globalThis.d3;
  t.after(() => { globalThis.d3 = previous; });
  globalThis.d3 = { json: async () => { loads++; return detail; } };
  const coarse = ["Amazon", "Nile", "Yangtze"].map((name_en, id) => river(id, [[0, 1], [0, 2]], { name_en }));
  const original = topologyState(...coarse);
  const bare = topologyState(river(0, [[1, 2], [3, 4]], { featurecla: undefined, name: "Nile" }));
  for (const state of [original, bare]) {
    const before = structuredClone(state);
    const [first, second] = await Promise.all([collectGlobeRivers(state), collectGlobeRivers(state)]);
    assert.equal(first.source, "global");
    assert.ok(first.lines.some(line => line.name_en === "Rosetta Branch" && line.coordinates.length > 2));
    assert.ok(first.lines.some(line => line.estuary && !line.cartographic));
    const chart = new Set(riverStrokes(first, 5).flatMap(stroke => stroke.geometry.coordinates));
    for (const line of first.lines) assert.equal(chart.has(line.coordinates), line.cartographic !== false);
    assert.equal(second.lines.length, first.lines.length);
    assert.deepEqual(state, before);
  }
  assert.equal(loads, 2);
});

test("explicit empty and custom sources never gain unwanted global linework", async () => {
  const point = [119.6063, 32.1969];
  const line = river(1146, [[119.5, 32.2], point], { name_en: "Yangtze" });
  const state = {
    showRivers: true, riversData: collection(),
    contextLayerExternalDataByName: { rivers: collection(line) },
  };
  assert.equal(await collectGlobeRivers(state), null);
  state.riversData = collection(line, river(2, [point, [119.5, 32.2]]), river(3, [point, [119.6, 32.1]]));
  const rivers = await collectGlobeRivers(state);
  assert.equal(rivers.source, "custom");
  assert.deepEqual(rivers.lines.map(x => x.id), ["1146", "3"]);
  assert.deepEqual(rivers.lines[0].coordinates, line.geometry.coordinates);
  state.riversData = collection(river(0, [[1, 1], [2, 2]], { featurecla: undefined }));
  assert.equal(await collectGlobeRivers(state), null);
  await assert.rejects(collectGlobeRivers(state, { signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("regional rivers cross a member and its hole at the same points in the map and terrain views", async () => {
  for (const shift of [0, 175]) {
    const at = x => (x + shift + 180) % 360 - 180;
    const ring = (x, y, size) => [[x, y], [x, y + size], [x + size, y + size], [x + size, y], [x, y]]
      .map(([lon, lat]) => [at(lon), lat]);
    const parcel = { type: "Feature", geometry: { type: "Polygon", coordinates: [ring(0, 0, 10), ring(3, 3, 4).reverse()] } };
    const state = {
      showRivers: true, activeScenarioManifest: { region: { bounds: [at(0), 0, at(10), 10] } },
      landData: collection(parcel), riversData: collection(river(1, [[at(-2), 5], [at(12), 5]])),
    };
    const result = await collectGlobeRivers(state);
    const expected = [[[at(0), 5], [at(3), 5]], [[at(7), 5], [at(10), 5]]];
    assert.equal(result.source, "regional");
    assert.deepEqual(result.lines.map(line => line.coordinates), expected);
    assert.deepEqual(riverStrokes(result, 1).at(-1).geometry.coordinates, expected);
    state.landData.features[0].geometry.coordinates.pop();
    state.contextLayerRevision = 1;
    const filled = await collectGlobeRivers(state);
    assert.deepEqual(filled.lines.map(line => line.coordinates), [[[at(0), 5], [at(10), 5]]]);
    state.landData = collection();
    assert.equal(await collectGlobeRivers(state), null);
  }
});

test("Atlantropa hydrology follows its own switch and continues the Po to a separate lagoon", async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async () => ({ ok: true, json: async () => read("data/scenarios/tno_1962/atlantropa_geography.geojson") });
  const state = {
    showRivers: true, activeScenarioId: "tno_1962", atlantropaLayers: { hydrology: true },
    riversData: collection(river("main", [[12.5338, 44.97], [11, 45]])),
  };
  const result = await collectGlobeRivers(state);
  assert.deepEqual(result.lines.find(line => line.id === "po").coordinates[0], result.lines[0].coordinates[0]);
  const outlet = result.lines.find(line => line.id === "lagoon_outlet");
  assert.equal(outlet.classKind, "canal");
  assert.ok(result.lakes[0].geometry.coordinates[0].some(p => p.join() === outlet.coordinates.at(-1).join()));
  state.showScenarioAtlantropa = false;
  assert.deepEqual((await collectGlobeRivers(state)).lines.map(line => line.id), ["main"]);
  state.showScenarioAtlantropa = true;
  state.atlantropaLayers.hydrology = false;
  assert.deepEqual((await collectGlobeRivers(state)).lakes, []);
});
