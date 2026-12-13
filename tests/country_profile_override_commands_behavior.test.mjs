import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { state } from "../js/core/state.js";
import { subscribeChanges } from "../js/core/state/changes.js";
import { captureHistoryState, pushHistoryEntry, redoHistory, undoHistory } from "../js/core/history_manager.js";
import {
  getCountryPolicyOverride, getEffectivePolicies, getEffectiveLeader, getEffectiveSpiritIds,
  loadCountryLibrary, loadCountryProfiles,
} from "../js/core/country_profiles.js";
import {
  canRedoCountryProfileChange, canUndoCountryProfileChange, redoCountryPolicyChange, resetCountryPolicyLevel,
  resetCountryPolicyLevels, setCountryLeader, setCountryPolicyLevel, setCountrySpirits, undoCountryPolicyChange,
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

test("领导人和国家精神覆盖校验、互斥并可撤销重做", async (t) => {
  state.activeScenarioId = "tno_1962";
  state.historyPast = [];
  state.historyFuture = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("tno_1962.leaders.json")) return { ok: true, json: async () => ({ countries: {
      AA: [{ id: "leader_2", name: { en: "Second" } }],
    } }) };
    if (url.includes("tno_1962.spirits.json")) return { ok: true, json: async () => ({ spirits: {
      spirit_a: { group: "choice" }, spirit_b: { group: "choice" }, spirit_c: { group: "other" },
    } }) };
    return { ok: true, json: async () => ({ countries: {
      AA: { leader: { id: "leader_1", name: { en: "First" } }, spirits: ["spirit_a"], policies: {} },
    } }) };
  });
  await loadCountryProfiles(state.activeScenarioId);
  await loadCountryLibrary(state.activeScenarioId);
  state.countryProfileOverrides = {};
  assert.equal(setCountryLeader("AA", "missing"), false);
  assert.equal(setCountrySpirits("AA", ["spirit_a", "spirit_b"]), false);
  assert.deepEqual(state.countryProfileOverrides, {});
  assert.equal(setCountryLeader("AA", "leader_2"), true);
  assert.equal(canUndoCountryProfileChange(), true);
  assert.equal(getEffectiveLeader({ leader: { id: "leader_1" } }, state.countryProfileOverrides, "AA",
    { countries: { AA: [{ id: "leader_2" }] } }).id, "leader_2");
  assert.equal(setCountrySpirits("AA", ["spirit_c"]), true);
  assert.deepEqual(getEffectiveSpiritIds({ spirits: ["spirit_a"] }, state.countryProfileOverrides, "AA",
    { spirits: { spirit_a: {}, spirit_c: {} } }), ["spirit_c"]);
  assert.equal(undoCountryPolicyChange(), true);
  assert.deepEqual(state.countryProfileOverrides.AA.spirits, undefined);
  assert.equal(undoCountryPolicyChange(), true);
  assert.deepEqual(state.countryProfileOverrides, {});
  assert.equal(canUndoCountryProfileChange(), false);
  assert.equal(canRedoCountryProfileChange(), true);
  assert.equal(redoCountryPolicyChange(), true);
  assert.equal(state.countryProfileOverrides.AA.leaderId, "leader_2");
  assert.equal(setCountrySpirits("AA", ["spirit_c"]), true);
  assert.equal(setCountryLeader("AA", ""), true);
  assert.equal(setCountrySpirits("AA", null), true);
  assert.deepEqual(state.countryProfileOverrides, {});
});

test("旧项目保留已改归属的人物，还原后仅可在新归属地任命", async (t) => {
  state.activeScenarioId = "modern_world";
  state.historyPast = [];
  state.historyFuture = [];
  const id = "fla_ron_desantis_char";
  state.countryProfileOverrides = { FLA: { leaderId: id } };
  t.mock.method(globalThis, "fetch", async url => ({
    ok: true, json: async () => JSON.parse(readFileSync(new URL("../data/country_profiles/v1/" +
      url.split("/").at(-1), import.meta.url), "utf8")),
  }));
  const doc = await loadCountryProfiles(state.activeScenarioId);
  const library = await loadCountryLibrary(state.activeScenarioId);
  const leader = tag => getEffectiveLeader(doc.countries[tag], state.countryProfileOverrides, tag, library);
  assert.equal(leader("FLA").id, id);
  assert.equal(setCountryLeader("FLA", ""), true);
  assert.equal(leader("FLA").name.en, doc.countries.FLA.leader.name.en);
  assert.equal(setCountryLeader("FLA", id), false);
  assert.equal(undoCountryPolicyChange(), true);
  assert.equal(leader("FLA").id, id);
  assert.equal(redoCountryPolicyChange(), true);
  assert.equal(setCountryLeader("US", id), true);
  assert.equal(leader("US").id, id);
  assert.equal(leader("US").bio.zh.includes("佛罗里达"), true);
});
