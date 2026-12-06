import assert from "node:assert/strict";
import test from "node:test";
import { state } from "../js/core/state.js";
import { subscribeChanges } from "../js/core/state/changes.js";
import { captureHistoryState, pushHistoryEntry, redoHistory, undoHistory } from "../js/core/history_manager.js";
import { getCountryPolicyOverride, getEffectivePolicies, loadCountryProfiles } from "../js/core/country_profiles.js";
import {
  redoCountryPolicyChange, resetCountryPolicyLevel, resetCountryPolicyLevels, setCountryPolicyLevel, undoCountryPolicyChange,
} from "../js/core/country_profile_override_commands.js";

test("档位编辑可撤销重做，单项与整国还原仅影响指定范围", async (t) => {
  const doc = {
    countries: { AA: { policies: { industry: [1, 0.6], tax: [0] } }, BB: { policies: { tax: [1] } } },
    policies: { industry: { options: ["low", "mid", "high"] }, tax: { options: ["low", "high"] } },
  };
  const original = structuredClone(doc);
  state.activeScenarioId = "tno_1962";
  assert.equal(setCountryPolicyLevel("AA", "industry", 0), false);
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => doc }));
  await loadCountryProfiles(state.activeScenarioId);
  const reasons = [];
  t.after(subscribeChanges(({ domains, reason }) => {
    if (domains.includes("inspector")) reasons.push(reason);
  }));
  const level = () => getCountryPolicyOverride(state, "AA", "industry");
  assert.ok(setCountryPolicyLevel("AA", "industry", 0));
  assert.equal(state.isDirty, true);
  const first = state.countryProfileOverrides;
  assert.ok(setCountryPolicyLevel("AA", "industry", 2));
  assert.equal(first.AA.policies.industry, 0);
  assert.ok(undoHistory());
  assert.equal(level(), 0);
  assert.ok(undoHistory());
  assert.deepEqual(state.countryProfileOverrides, {});
  assert.ok(redoHistory(2));
  assert.equal(level(), 2);
  assert.deepEqual(reasons, ["set-country-policy-level", "set-country-policy-level", "history-undo", "history-undo", "history-redo"]);

  state.isDirty = false;
  const before = state.countryProfileOverrides;
  for (const args of [["AA", "industry", 2], ["AA", "missing", 0], ["XX", "tax", 1],
    ["AA", "industry", 3], ["AA", "industry", -1], ["AA", "industry", 0.5]]) {
    assert.equal(setCountryPolicyLevel(...args), false);
  }
  assert.equal(state.historyPast.length, 2);
  assert.equal(state.isDirty, false);
  assert.equal(state.countryProfileOverrides, before);

  assert.ok(setCountryPolicyLevel("AA", "tax", 1));
  assert.ok(setCountryPolicyLevel("BB", "tax", 0));
  assert.deepEqual(getEffectivePolicies(doc.countries.AA, state.countryProfileOverrides, "AA", doc),
    { industry: [2, 0.6], tax: [1] });
  assert.ok(resetCountryPolicyLevel("AA", "tax"));
  assert.equal(resetCountryPolicyLevel("AA", "tax"), false);
  assert.deepEqual(state.countryProfileOverrides.AA, { policies: { industry: 2 } });
  assert.ok(setCountryPolicyLevel("AA", "industry", 1));
  assert.equal(setCountryPolicyLevel("AA", "industry", 1), false);
  assert.deepEqual(state.countryProfileOverrides, { BB: { policies: { tax: 0 } } });
  assert.ok(setCountryPolicyLevel("AA", "industry", 2));
  assert.ok(setCountryPolicyLevel("AA", "tax", 1));
  assert.ok(resetCountryPolicyLevels("AA"));
  assert.deepEqual(state.countryProfileOverrides, { BB: { policies: { tax: 0 } } });
  assert.ok(resetCountryPolicyLevels("BB"));
  assert.equal(resetCountryPolicyLevels("BB"), false);
  assert.deepEqual(state.countryProfileOverrides, {});
  assert.deepEqual(getEffectivePolicies(doc.countries.AA, { AA: { policies: { industry: 3, unknown: 0 } } }, "AA", doc),
    original.countries.AA.policies);
  assert.deepEqual(doc, original);

  // 档案弹层里的撤销只处理档位条目，栈顶是别的编辑时保持不动。
  assert.ok(setCountryPolicyLevel("AA", "tax", 1));
  const colorScope = { featureIds: ["x1"] };
  const before2 = captureHistoryState(colorScope);
  state.visualOverrides = { x1: "#123456" };
  pushHistoryEntry({ kind: "paint", before: before2, after: captureHistoryState(colorScope) });
  assert.equal(undoCountryPolicyChange(), false);
  assert.deepEqual(state.visualOverrides, { x1: "#123456" });
  assert.ok(undoHistory());
  assert.ok(undoCountryPolicyChange());
  assert.deepEqual(state.countryProfileOverrides, {});
  assert.equal(redoCountryPolicyChange(), true);
  assert.equal(getCountryPolicyOverride(state, "AA", "tax"), 1);
  assert.equal(redoCountryPolicyChange(), false);
});
