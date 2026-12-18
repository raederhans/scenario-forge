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
