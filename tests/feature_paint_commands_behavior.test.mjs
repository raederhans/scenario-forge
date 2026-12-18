import assert from "node:assert/strict";
import test from "node:test";

import { state } from "../js/core/state.js";
import { commitFeaturePaint } from "../js/core/feature_paint_commands.js";
import { createReadonlyReferenceAssignments } from "../js/core/map_data_boundary.js";
import { subscribeChanges } from "../js/core/state/changes.js";

function prepare(t, visualOverrides = {}) {
  const initial = {
    visualOverrides: { ...visualOverrides },
    historyPast: [], historyFuture: [], historyMax: 80,
    isDirty: false, dirtyRevision: 0, lastDirtyReason: "",
    activeScenarioId: "paint-test", scenarioBaselineHash: "paint-baseline", landIndex: new Map(),
    sovereignBaseColors: { BASE: "#aabbcc" }, countryPalette: { BASE: "#aabbcc" },
    scenarioBaselineOwnersByFeatureId: createReadonlyReferenceAssignments({ a: "BASE", b: "BASE", c: "OTHER", untouched: "OTHER" }),
    sovereigntyByFeatureId: { a: "BASE", b: "BASE", untouched: "OTHER" },
    waterRegionOverrides: {}, specialRegionOverrides: {}, recentColors: ["#fedcba"],
  };
  const saved = Object.fromEntries(Object.keys(initial).map((key) => [key, state[key]]));
  Object.assign(state, initial);
  const effects = [];
  const unsubscribe = subscribeChanges(({ domains }) => effects.push(...domains));
  t.after(() => {
    unsubscribe();
    Object.assign(state, saved);
  });
  const refresh = () => effects.push("refresh");
  return { effects, options: { kind: "feature-paint", refresh } };
}

test("an overwritten invalid color is ignored while an invalid final batch has no effects", (t) => {
  const h = prepare(t, { a: "#112233", untouched: "#778899" });
  const result = commitFeaturePaint([
    { ids: ["a"], color: "invalid" }, { ids: ["b", "a"], color: "#ABC" },
  ], h.options);
  assert.deepEqual(result, { featureIds: ["a", "b"], changed: 2 });
  assert.deepEqual(state.visualOverrides, { a: "#aabbcc", b: "#aabbcc", untouched: "#778899" });
  const beforeInvalid = { ...state.visualOverrides };
  const entry = state.historyPast[0];
  h.effects.length = 0;
  assert.throws(() => commitFeaturePaint([{ ids: ["a", "b"], color: "invalid" }], h.options), TypeError);
  assert.deepEqual(state.visualOverrides, beforeInvalid);
  assert.deepEqual(h.effects, []);
  assert.equal(state.dirtyRevision, 1);
  assert.deepEqual(state.historyPast, [entry]);
});

test("large fills keep one history entry, ignore repeat fills and retain unchanged click feedback", t => {
  const h = prepare(t);
  const ids = Array.from({ length: 10_000 }, (_, i) => `tile-${i}`);
  const edits = [{ ids: [...ids, ids[0]], color: "#abc" }, { ids: [ids.at(-1)], color: "#abcdef" }];
  assert.equal(commitFeaturePaint(edits, h.options).changed, ids.length);
  assert.equal(state.historyPast.length, 1);
  const entry = state.historyPast[0];
  assert.equal(entry.before.visualOverrides[ids.at(-1)], null);
  assert.equal(entry.after.visualOverrides[ids.at(-1)], "#abcdef");
  h.effects.length = 0;
  assert.equal(commitFeaturePaint(edits, h.options).changed, 0);
  assert.deepEqual(h.effects, []);
  assert.equal(commitFeaturePaint(edits, { ...h.options, recordUnchanged: true }).changed, 0);
  assert.deepEqual(h.effects, ["refresh", "dirty"]);
  assert.equal(state.historyPast.length, 1);
  assert.equal(commitFeaturePaint([{ ids: [ids.at(-1)], color: null }], h.options).changed, 1);
  assert.equal(state.historyPast[1].before.visualOverrides[ids.at(-1)], "#abcdef");
  assert.equal(state.historyPast[1].after.visualOverrides[ids.at(-1)], null);
});

test("mixed batches validate all final colors and IDs before the first write", t => {
  const h = prepare(t, { a: "#112233" });
  for (const invalid of [{ ids: ["b"], color: "invalid" }, { ids: ["__proto__"], color: "#fed" }]) {
    assert.throws(() => commitFeaturePaint([{ ids: ["a"], color: null }, invalid], h.options), TypeError);
    assert.deepEqual(state.visualOverrides, { a: "#112233" });
    assert.deepEqual(h.effects, []);
    assert.equal(state.historyPast.length, 0);
    assert.equal(state.dirtyRevision, 0);
  }
});

test("a mostly unchanged fill records just the changed parcels", t => {
  const h = prepare(t, { a: "#aabbcc", c: "#223344" });
  const edits = [{ ids: ["a", "b"], color: "#ABC" }, { ids: ["c", "d"], color: null }];
  let refreshed;
  const result = commitFeaturePaint(edits, { ...h.options, refresh: ids => { refreshed = ids; } });
  assert.deepEqual(result, { featureIds: ["a", "b", "c", "d"], changed: 2 });
  assert.deepEqual(refreshed, ["b", "c"]);
  assert.deepEqual(state.historyPast[0].before.visualOverrides, { b: null, c: "#223344" });
  assert.deepEqual(state.historyPast[0].after.visualOverrides, { b: "#aabbcc", c: null });
});

for (const onlyUnpainted of [false, true]) {
  test(`double-click retains its leading edit in one history entry (onlyUnpainted=${onlyUnpainted})`, t => {
    const h = prepare(t);
    const oldMode = state.onlyUnpainted;
    state.onlyUnpainted = onlyUnpainted;
    t.after(() => { state.onlyUnpainted = oldMode; });
    const gesture = { type: "leaf-click", featureId: "a", timeStamp: 100, color: "#123456", scenarioId: "paint-test" };
    commitFeaturePaint([{ ids: ["a"], color: gesture.color }], { ...h.options, kind: "fill-feature-color", gesture });
    const ids = onlyUnpainted ? ["b"] : ["a", "b"];
    commitFeaturePaint([{ ids, color: gesture.color }], {
      ...h.options, kind: "fill-parent-group",
      gesture: { ...gesture, type: "double-click", timeStamp: 500, leadingClickTimeStamp: 100 },
    });
    assert.equal(state.historyPast.length, 1);
    assert.deepEqual(state.historyPast[0].before.visualOverrides, { a: null, b: null });
    assert.deepEqual(state.historyPast[0].after.visualOverrides, { a: gesture.color, b: gesture.color });
  });
}

test("a matching leading click can still fill its group without re-dirtying matching colors", t => {
  const color = "#aabbcc";
  const h = prepare(t, { a: color, b: color });
  const click = { type: "leaf-click", timeStamp: 100, featureId: "a", color, scenarioId: "paint-test" };
  const paint = (ids, gesture) => commitFeaturePaint([{ ids, color }], {
    ...h.options, kind: gesture.type === "leaf-click" ? "fill-feature-color" : "fill-country-batch", gesture,
  });
  const batch = { ...click, type: "double-click", timeStamp: 200, leadingClickTimeStamp: 100 };
  assert.equal(paint(["a"], click).changed, 0);
  assert.equal(paint(["a", "b"], batch).changed, 0);
  assert.deepEqual(h.effects, []);
  assert.equal(state.dirtyRevision, 0);
  assert.equal(state.isDirty, false);
  assert.equal(state.historyPast.length, 0);
  assert.equal(paint(["a", "b", "c"], batch).changed, 1);
  assert.equal(state.dirtyRevision, 1);
  assert.equal(state.historyPast.length, 1);
  assert.deepEqual(state.visualOverrides, { a: color, b: color, c: color });
});

test("one changed parcel in a large fill only refreshes that parcel", t => {
  const ids = Array.from({ length: 10_000 }, (_, i) => String(i + 1));
  const overrides = Object.fromEntries(ids.map(id => [id, "#aabbcc"]));
  delete overrides["2701"];
  const h = prepare(t, overrides);
  const refreshed = [];
  const result = commitFeaturePaint([{ ids, color: "#abc" }], {
    ...h.options, recordUnchanged: true, refresh: targets => refreshed.push(...targets),
  });
  assert.deepEqual(refreshed, ["2701"]);
  assert.equal(result.featureIds.length, ids.length);
  assert.equal(result.changed, 1);
  assert.deepEqual(state.historyPast[0].before.visualOverrides, { 2701: null });
  assert.deepEqual(state.historyPast[0].after.visualOverrides, { 2701: "#aabbcc" });
});

test("a sparse country double-click keeps the leading parcel and skips all other matching parcels", t => {
  const ids = Array.from({ length: 10_000 }, (_, i) => "p" + i);
  const overrides = Object.fromEntries(ids.map(id => [id, "#aabbcc"]));
  delete overrides.p0;
  delete overrides.p9999;
  const h = prepare(t, overrides);
  const first = { type: "leaf-click", timeStamp: 100, featureId: "p0", color: "#aabbcc", scenarioId: "paint-test" };
  commitFeaturePaint([{ ids: ["p0"], color: first.color }], {
    ...h.options, kind: "fill-feature-color", gesture: first,
  });
  const refreshed = [];
  const result = commitFeaturePaint([{ ids, color: first.color }], {
    ...h.options, kind: "fill-country-batch", refresh: targets => refreshed.push(...targets),
    gesture: { ...first, type: "double-click", timeStamp: 900, leadingClickTimeStamp: 100 },
  });
  assert.equal(result.changed, 1);
  assert.equal(result.featureIds.length, ids.length);
  assert.deepEqual(refreshed, ["p9999"]);
  assert.equal(state.historyPast.length, 1);
  assert.deepEqual(state.historyPast[0].before.visualOverrides, { p0: null, p9999: null });
  assert.deepEqual(state.historyPast[0].after.visualOverrides, { p0: first.color, p9999: first.color });
});
