import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { state } from "../js/core/state.js";
import { getAdjacentTerritoryIds, getContiguousTerritoryIds } from "../js/core/territory_neighbors.js";

const box = (x, y, w = 1, h = 1) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
const parcel = (id, ring, properties = {}) => ({
  type: "Feature", properties: { id, ...properties }, geometry: { type: "Polygon", coordinates: [ring] },
});
const entry = feature => ({ id: feature.properties.id, feature, selectable: true });

function setState(t, fields) {
  const old = Object.fromEntries(Object.keys(fields).map(key => [key, state[key]]));
  Object.assign(state, fields);
  t.after(() => Object.assign(state, old));
}

test("expansion adds one shared-edge ring across countries, ignoring corner contacts and proximity", async t => {
  const features = [
    parcel("a", box(0, 0), { cntr_code: "FR" }), parcel("b", box(1, 0), { cntr_code: "DE" }),
    parcel("corner", box(1, 1)), parcel("c", box(2, 0)), parcel("gap", box(-1.00001, 0)),
  ];
  const entries = features.map(entry);
  setState(t, {
    runtimeFeatureIds: ["a", "b", "corner", "c", "gap"], runtimeNeighborGraph: [[1, 2, 4], [0], [0], [], [0]],
    landIndex: new Map(entries.map(({ id, feature }) => [id, feature])),
    landDataFull: null, landData: null, scenarioBundleCacheById: {},
  });
  for (const options of [{ entries }, {}]) {
    const selected = ["a", "missing", "a"];
    assert.deepEqual(await getAdjacentTerritoryIds(selected, options), ["b"]);
    assert.deepEqual(selected, ["a", "missing", "a"]);
    assert.deepEqual((await getAdjacentTerritoryIds(["a", "b"], options)).sort(), ["c", "corner"]);
    assert.deepEqual(await getAdjacentTerritoryIds(["a", "corner", "c"], options), ["b"]);
  }
});

test("expansion recognizes a split border, a hole, and multipolygon islands on the date line", async () => {
  const feature = parcel("main", box(0, 0, 3, 3));
  feature.geometry = { type: "MultiPolygon", coordinates: [
    [box(0, 0, 3, 3), box(1, 1)], [box(179, 30)],
  ] };
  const entries = [
    feature, parcel("enclave", box(1, 1)), parcel("east", box(-180, 30)),
    parcel("lower", box(3, 0)), parcel("upper", box(3, 1, 1, 2)),
    parcel("overlap", box(.5, 2.5, 1, 1)),
  ].map(entry);
  assert.deepEqual((await getAdjacentTerritoryIds(["main"], { entries })).sort(), ["east", "enclave", "lower", "upper"]);
});

test("a domestic ring checks the owner on each shared edge, including after a transfer", async t => {
  const entries = ["a", "b", "c", "d", "e", "f"].map((id, x) => entry(parcel(id, box(x, 0))));
  const owners = { a: "A", b: "A", c: "B", d: "A", e: "A", f: "B" };
  setState(t, { resolveBorderIdentityFn: id => owners[id] });
  const options = { entries, sameOwner: true };
  const seeds = ["b", "f"];
  const first = await getAdjacentTerritoryIds(seeds, options);
  assert.deepEqual(first, ["a"]);
  first.push("polluted");
  assert.deepEqual((await getAdjacentTerritoryIds(seeds, { entries })).sort(), ["a", "c", "e"]);
  owners.c = "A";
  owners.e = "B";
  assert.deepEqual((await getAdjacentTerritoryIds(seeds, options)).sort(), ["a", "c", "e"]);
  owners.e = owners.f = "color:#abc123";
  assert.deepEqual((await getAdjacentTerritoryIds(seeds, options)).sort(), ["a", "c"]);
});

test("connected selection stays on the seed's current side of a border and never crosses a corner or gap", async t => {
  const entries = [
    parcel("a", box(0, 0)), parcel("b", box(1, 0)), parcel("c", box(2, 0)),
    parcel("border", box(3, 0)), parcel("exclave", box(4, 0)), parcel("corner", box(0, 1.00001)),
    parcel("tip", box(3, -1)), parcel("island", box(-4, 0)),
    parcel("sea", box(-1, 0), { water_type: "lake" }),
  ].map(entry);
  const owners = { border: "B" };
  setState(t, { resolveBorderIdentityFn: id => owners[id] || "A" });
  const select = id => getContiguousTerritoryIds(id, { entries });
  assert.deepEqual(await select("a"), ["a", "b", "c"]);
  assert.deepEqual(await select("b"), ["b", "a", "c"]);
  assert.deepEqual(await select("island"), ["island"]);
  assert.deepEqual(await select("sea"), []);
  assert.deepEqual(await select("unknown"), []);
  owners.border = "A";
  assert.deepEqual((await select("c")).sort(), ["a", "b", "border", "c", "exclave", "tip"]);
  owners.a = "color:#dfe";
  assert.deepEqual(await select("a"), []);
});

test("connected selection keeps foreign edges in the ambiguity check", async t => {
  const entries = [parcel("a", box(0, 0)), parcel("b", box(1, 0)), parcel("overlap", box(1, 0))].map(entry);
  setState(t, { resolveBorderIdentityFn: id => id === "overlap" ? "B" : "A" });
  assert.deepEqual(await getContiguousTerritoryIds("a", { entries }), ["a"]);
});

test("a parcel on both sides of a strait cannot carry a connected selection across the water", async t => {
  const previous = globalThis.d3;
  globalThis.d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
  t.after(() => { globalThis.d3 = previous; });
  setState(t, { resolveBorderIdentityFn: () => "A" });
  const strait = parcel("strait", box(1, 0));
  strait.geometry = { type: "MultiPolygon", coordinates: [
    [box(1, 0).reverse()], [box(5, 0).reverse()], [box(10, 0).reverse()],
  ] };
  const entries = [parcel("west", box(0, 0)), strait, parcel("east", box(6, 0))].map(entry);
  const select = (id, coordinates) => getContiguousTerritoryIds(id, { entries, coordinates });
  assert.deepEqual(await select("west"), ["west", "strait"]);
  assert.deepEqual(await select("strait", [1.5, .5]), ["strait", "west"]);
  assert.deepEqual(await select("strait", [5.5, .5]), ["strait", "east"]);
  assert.deepEqual(await select("strait", [10.5, .5]), ["strait"]);
  assert.deepEqual(await select("east"), ["east", "strait"]);
  // One-ring operations deliberately start from every selected parcel in full.
  assert.deepEqual((await getAdjacentTerritoryIds(["strait"], { entries })).sort(), ["east", "west"]);
});

test("scene source and ownership changes cancel pending selection even on a cached graph", async t => {
  const entries = [entry(parcel("a", box(0, 0))), entry(parcel("b", box(1, 0)))];
  setState(t, {
    colorRevision: 1, resolveBorderIdentityFn: () => "A", landData: null, landDataFull: null,
    scenarioBundleCacheById: {}, landIndex: new Map(entries.map(({ id, feature }) => [id, feature])),
  });
  assert.deepEqual(await getContiguousTerritoryIds("a"), ["a", "b"]);
  const cached = getContiguousTerritoryIds("a");
  state.colorRevision++;
  await assert.rejects(cached, { name: "AbortError" });
  const stale = getAdjacentTerritoryIds(["a"]);
  state.landIndex = new Map([["a", entries[0].feature]]);
  await assert.rejects(stale, { name: "AbortError" });
  assert.deepEqual(await getAdjacentTerritoryIds(["a"]), []);
  state.landIndex.set("b", entries[1].feature);
  assert.deepEqual(await getAdjacentTerritoryIds(["a"]), ["b"]);
});

test("unselectable coverage, water and disabled entries cannot add neighbors or seed an expansion", async () => {
  const entries = [
    entry(parcel("a", box(0, 0, 1, 7))),
    entry(parcel("lake", box(1, 0), { water_type: "lake" })),
    entry(parcel("shell", box(1, 1), { scenario_helper_kind: "shell_fallback" })),
    entry(parcel("locked", box(1, 2), { interactive: false })),
    { ...entry(parcel("hidden", box(1, 3))), selectable: false },
    { ...entry(parcel("ocean", box(1, 4))), oceanSurface: true },
    { ...entry(parcel("transparent", box(1, 5))), alpha: 0 },
    entry(parcel("land", box(1, 6))),
  ];
  assert.deepEqual(await getAdjacentTerritoryIds(["a"], { entries }), ["land"]);
  assert.deepEqual(await getAdjacentTerritoryIds(["locked", "hidden", "lake"], { entries }), []);
  assert.deepEqual(await getAdjacentTerritoryIds(["missing"], { entries }), []);
  assert.deepEqual(await getAdjacentTerritoryIds([], { entries }), []);
});

test("flat expansion uses complete navigation geometry beyond the loaded window and drops stale sources", async t => {
  const first = parcel("a", box(0, 0)), next = parcel("b", box(1, 0));
  const world = { payload: { features: [first, next] } };
  setState(t, {
    activeScenarioId: "hoi4_1936", landIndex: new Map([["a", parcel("a", box(.04, 0))]]),
    landDataFull: null, landData: null,
    scenarioBundleCacheById: { hoi4_1936: {
      chunkRegistry: { byLayer: { political: [{ id: "world", globalCoverage: true, lod: "coarse" }] } },
      chunkPayloadCacheById: { world },
    } },
  });
  assert.deepEqual(await getAdjacentTerritoryIds(["a"]), ["b"]);
  assert.deepEqual(await getAdjacentTerritoryIds(["a"], { entries: [entry(first)] }), []);
  world.payload = { features: [first, parcel("replacement", box(1, 0))] };
  assert.deepEqual(await getAdjacentTerritoryIds(["a"]), ["replacement"]);
});

test("aborting or changing scenes prevents publication of an old expansion", async t => {
  setState(t, { sceneGeneration: 1 });
  const entries = [entry(parcel("a", box(0, 0))), entry(parcel("b", box(1, 0)))];
  const controller = new AbortController();
  const cancelled = getAdjacentTerritoryIds(["a"], { entries, signal: controller.signal });
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  await assert.rejects(getAdjacentTerritoryIds(["a"], { entries, signal: controller.signal }), { name: "AbortError" });
  const stale = getAdjacentTerritoryIds(["a"], { entries });
  state.sceneGeneration++;
  await assert.rejects(stale, { name: "AbortError" });
  assert.deepEqual(await getAdjacentTerritoryIds(["a"], { entries }), ["b"]);
});
