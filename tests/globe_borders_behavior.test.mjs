import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { collectGlobeBorders } from "../js/core/globe/globe_borders.js";
import { collectGlobeRivers, riverStrokes } from "../js/core/globe/globe_rivers.js";
import { createPackedLineMesh } from "../js/core/renderer/packed_line_mesh.js";
import { pageResourceBudget } from "../js/core/runtime_resource_budget.js";

const require = createRequire(import.meta.url);
globalThis.d3 = require("../vendor/d3.v7.min.js");
globalThis.topojson = require("../vendor/topojson-client.min.js");

function rectangle(id, west, east, south = -1, north = 1) {
  return {
    type: "Feature",
    properties: { id },
    geometry: { type: "Polygon", coordinates: [[[west, south], [west, north], [east, north], [east, south], [west, south]]] },
  };
}

const entry = (feature, borderKey, fillColor, options) => ({ feature, borderKey, fillColor, stroke: true, ...options });
const multiLine = coordinates => ({ type: "MultiLineString", coordinates });
const coordinateList = strokes => strokes.map(stroke => stroke.geometry.coordinates);

test("fallback derives borders from opposing land sides and follows current paint identity", async () => {
  const left = rectangle("west", -3, 0);
  const right = rectangle("east", 0, 7);
  const isolated = rectangle("island", 20, 25);
  const state = Object.freeze({
    activeScenarioId: "world",
    styleConfig: { empireBorders: { color: "#987654", width: 2, opacity: 0.5 } },
  });
  const leftEntry = entry(left, "WEST", "#008888");
  const islandEntry = entry(isolated, "ISLAND", "#008888");
  const equal = await collectGlobeBorders(state, [leftEntry, entry(right, "WEST", "#008888"), islandEntry]);
  assert.deepEqual(equal, []);

  const changed = await collectGlobeBorders(state, [leftEntry, entry(right, "EAST", "#008888"), islandEntry]);
  assert.deepEqual(changed, [{
    geometry: multiLine([[[0, -1], [0, 1]]]), color: "#987654", width: 1.2, alpha: 0.34,
  }]);
  const paintOnly = await collectGlobeBorders(state, [leftEntry, entry(right, "WEST", "#ffffff"), islandEntry]);
  assert.deepEqual(paintOnly, [{
    geometry: multiLine([[[0, -1], [0, 1]]]), color: "#987654", width: 1.3, alpha: 0.25,
  }]);
});

test("country visibility is independent of same-country paint contours", async () => {
  const entries = [
    entry(rectangle("a", -5, -2), "WEST", "#101010"),
    entry(rectangle("b", -2, 0), "WEST", "#b2b2b2"),
    entry(rectangle("c", 0, 2), "EAST", "#a3a3a3"),
  ];
  const state = { activeScenarioId: "world", styleConfig: { empireBorders: { political: "off" } } };
  assert.deepEqual(coordinateList(await collectGlobeBorders(state, entries)), [[ [[-2, -1], [-2, 1]] ]]);
  // Empty keys remain paintable in a blank canvas, with no national overlay.
  const blank = await collectGlobeBorders(
    { activeScenarioId: "blank_base", mapSemanticMode: "blank" },
    entries.slice(0, 2).map(item => ({ ...item, borderKey: "" })),
  );
  assert.deepEqual(coordinateList(blank), [[ [[-2, -1], [-2, 1]] ]]);
});

test("reuses whole-world classification and rejects the old viewport-only classification", async () => {
  const cachedCountryMesh = createPackedLineMesh({
    coordinates: Float64Array.from([24, 22, 25, 23]),
    offsets: Uint32Array.from([0, 2]),
    arcs: Uint32Array.from([0]),
  });
  const cachedPaintMesh = multiLine([[[34, -4], [25, -8]]]);
  const cachedCoastMesh = multiLine([[[34, 0], [25, 1]]]);
  const classification = { country: [cachedCountryMesh], paint: [cachedPaintMesh] };
  const state = {
    activeScenarioId: "world",
    activeScenarioManifest: { detail_chunk_manifest_url: "manifest.json" },
  };
  const entries = [
    entry(rectangle("a", -5, -2), "WEST", "#101010"),
    entry(rectangle("b", -2, 2), "EAST", "#b2b2b2"),
  ];
  assert.deepEqual(
    coordinateList(await collectGlobeBorders(state, entries, { classification, coastMesh: cachedCoastMesh })),
    [[ [[-2, -1], [-2, 1]] ]],
  );
  const wholeWorld = { ...state, scenarioPoliticalChunkData: { globalCoverage: true } };
  assert.deepEqual(
    coordinateList(await collectGlobeBorders(wholeWorld, entries, { classification, coastMesh: cachedCoastMesh })),
    [cachedPaintMesh.coordinates, [[[24, 22], [25, 23]]], cachedCoastMesh.coordinates],
  );
});

test("preserves true shores and crossings while suppressing dateline and polar closures", async () => {
  const trueCrossing = [[179, 42], [-178, 42]];
  const coastalMesh = multiLine([
    [[175, 65], [180, 66], [180, 67], [-175, 68]],
    trueCrossing,
    [[28, -78], [29, -89.9825], [30, -89.9825], [35, -80]],
  ]);
  const state = {
    cachedCoastlinesMid: [coastalMesh],
    styleConfig: { coastlines: { color: "#113355", width: 2, opacity: 0.4 } },
  };
  assert.deepEqual(await collectGlobeBorders(state, []), [{
    geometry: multiLine([
      [[175, 65], [180, 66]], [[180, 67], [-175, 68]],
      trueCrossing,
      [[28, -78], [29, -89.9825]], [[30, -89.9825], [35, -80]],
    ]),
    coastline: true, color: "#113355", width: 1.6, alpha: 0.4 * 0.875,
  }]);
  assert.deepEqual(await collectGlobeBorders({ ...state, styleConfig: { coastlines: { opacity: 0 } } }, []), []);
});

test("a physical land mask supplies fallback coastlines without polygon parcel boundaries", async () => {
  const land = rectangle("land-mask", -12, 12);
  const entries = [entry(rectangle("only parcel", -2, 3), "WEST", "#123456")];
  const state = {
    landBgData: { type: "FeatureCollection", features: [land] },
    styleConfig: { empireBorders: { opacity: 0 } },
  };
  assert.deepEqual(coordinateList(await collectGlobeBorders(state, entries)), [land.geometry.coordinates]);
});

test("cancelled preparation releases the temporary edge table", async () => {
  const controller = new AbortController();
  const budgetBefore = pageResourceBudget.snapshot();
  let accounted = false;
  const unsubscribe = pageResourceBudget.subscribe(() => {
    if (pageResourceBudget.snapshot().ownerCount <= budgetBefore.ownerCount) return;
    accounted = true;
    controller.abort();
  });
  try {
    const entries = [entry(rectangle("a", -5, -2), "WEST", "#101010"), entry(rectangle("b", -2, 2), "EAST", "#b2b2b2")];
    await assert.rejects(collectGlobeBorders({ activeScenarioId: "world" }, entries, { signal: controller.signal }), { name: "AbortError" });
    assert.ok(accounted, "the shared budget accounted for the active edge table");
    assert.equal(pageResourceBudget.snapshot().estimatedBytes, budgetBefore.estimatedBytes);
  } finally {
    unsubscribe();
  }
});

test("world meshes respect per-country parent visibility, internal styling and detail zoom", async () => {
  const parent = [[[9, 2], [9, 4]]];
  const province = [[[4, 1], [5, 7]]];
  const local = [[[5, 7], [6, 8]]];
  const classification = {
    parent: new Map([["A", multiLine(parent)], ["B", multiLine([[[22, 19], [23, 21]]])]]),
    province: new Map([["A", multiLine(province)]]),
    local: new Map([["A", multiLine(local)]]),
  };
  const state = {
    activeScenarioId: "world", parentBordersVisible: true, parentBorderEnabledByCountry: { A: true, B: false },
    styleConfig: {
      internalBorders: { width: 0.6, opacity: 0.7 },
      parentBorders: { color: "#227744", width: 2, opacity: 0.4 },
      empireBorders: { opacity: 0 },
    },
  };
  const draw = () => collectGlobeBorders(state, [], {
    classification, getInternalBorderStrokeColor: code => code === "A" ? "#334455" : "#556677",
  });
  const layers = await draw();
  assert.deepEqual(coordinateList(layers), [parent, province, local]);
  assert.deepEqual(layers.map(line => line.color), ["#227744", "#334455", "#334455"]);
  assert.equal(layers[2].minZoom, 2);
  assert.ok(layers[2].alpha < layers[1].alpha && layers[1].alpha < 0.7);
  assert.ok(layers[2].width < layers[1].width && layers[1].width < layers[0].width);
  state.styleConfig.internalBorders.opacity = 0;
  assert.deepEqual(coordinateList(await draw()), [parent]);
  state.parentBordersVisible = false;
  assert.deepEqual(await draw(), []);
});

test("uncached world edges apply the same administrative grouping without reintroducing disabled lines", async () => {
  const state = {
    activeScenarioId: "world", activeScenarioManifest: { detail_chunk_manifest_url: "world.json" },
    parentBorderEnabledByCountry: { A: true }, styleConfig: { empireBorders: { width: 0 } },
  };
  const entries = [0, 1, 2, 3].map(i => entry(rectangle(String(i), i, i + 1), "A", "#88aabb"));
  const resolveClassifiedBorderFeature = (_, id) => ({
    borderKey: "A", parentKey: id === "0" ? "west" : "east", provinceKey: Number(id) < 2 ? "1" : "2",
  });
  const layers = await collectGlobeBorders(state, entries, {
    resolveClassifiedBorderFeature, classification: { parent: new Map([["A", multiLine([[[8, 0], [9, 0]]])]]) },
  });
  assert.deepEqual(coordinateList(layers), [
    [[[1, -1], [1, 1]]], [[[2, -1], [2, 1]]], [[[3, -1], [3, 1]]],
  ]);
  state.styleConfig.parentBorders = { opacity: 0 };
  state.styleConfig.internalBorders = { width: 0 };
  assert.deepEqual(await collectGlobeBorders(state, entries, { resolveClassifiedBorderFeature }), []);
});

test("shared borders preserve contiguous lines and skip hidden shells even at close zoom", async () => {
  const a = rectangle("a", -2, 0);
  const b = rectangle("b", 0, 2);
  a.geometry.coordinates[0].splice(3, 0, [0, 0]);
  b.geometry.coordinates[0].splice(1, 0, [0, 0]);
  const entries = [
    entry(a, "WEST", "#998877"), entry(b, "EAST", "#bbccdd"),
    entry(rectangle("hidden", 2, 4), "SHELL", "#ff0000", { borders: false }),
  ];
  const before = structuredClone(entries);
  const layers = await collectGlobeBorders({ activeScenarioId: "world" }, entries);
  assert.deepEqual(coordinateList(layers), [[[[0, -1], [0, 0], [0, 1]]]]);
  assert.deepEqual(entries, before);
});

test("globe rivers share flat-map river tiers, outlines, dash style and lake centerline exclusion", async () => {
  const river = (featurecla, scalerank, x) => ({
    properties: { featurecla, scalerank }, geometry: { type: "LineString", coordinates: [[x, 0], [x, 1]] },
  });
  const features = [
    river("River", 3, 1), river("River", 6, 2), river("River (Intermittent)", 6, 3),
    river("Canal", 3, 4), river("Lake Centerline", 3, 5), river("Unknown", 4, 6),
  ];
  const state = {
    showRivers: true, riversData: { features },
    styleConfig: { rivers: { color: "#337799", opacity: 0.7, width: 1, outlineColor: "#e1ffff", dashStyle: "dashed" } },
  };
  const draw = async (zoom = 5) => riverStrokes(await collectGlobeRivers(state, {
    getDashPattern: style => style === "dashed" ? [4, 2] : [],
  }), zoom);
  assert.deepEqual(await collectGlobeBorders(state, []), []);
  const layers = await draw();
  const cores = layers.filter(line => line.color === "#337799");
  assert.deepEqual(cores.map(line => line.minZoom), [undefined, 1.4, 2.5, 5]);
  assert.deepEqual(coordinateList(cores), features.slice(0, 4).map(f => [f.geometry.coordinates]));
  assert.ok(cores[0].width > cores[1].width && cores[0].alpha <= 0.7);
  assert.ok(layers[0].color === "#e1ffff" && layers[0].width > cores[0].width);
  assert.ok(layers.every(line => line.dash.join() === "4,2"));
  const low = await draw(1);
  assert.equal(low.length, 2);
  assert.ok(low[1].width < cores[0].width && low[1].alpha < cores[0].alpha);
  assert.equal((await draw(1.4)).length, 4);
  assert.equal((await draw(2.5)).length, 6);
  state.styleConfig.rivers.outlineWidth = 0;
  assert.deepEqual(await draw(), cores);
  state.showRivers = false;
  assert.deepEqual(await draw(), []);
  state.showRivers = true;
  state.styleConfig.rivers.opacity = 0;
  assert.deepEqual(await draw(), []);
});
