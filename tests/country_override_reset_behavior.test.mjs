import assert from "node:assert/strict";
import test from "node:test";

import { getCountryOverrideIds, resetCountryOverrides } from "../js/core/country_override_reset_command.js";
import { undoHistory } from "../js/core/history_manager.js";
import { state } from "../js/core/state.js";

test("scenario reset clears baseline members and undoes the edit in one step", async (ctx) => {
  const initial = {
    activeScenarioId: "modern_world",
    visualOverrides: { unloaded: "#445566", N: "#778899" },
    scenarioBaselineOwnersByFeatureId: { P: "AA", unloaded: "AA", clean: "AA", N: "BB" },
    countryToFeatureIds: new Map([["AA", ["N"]], ["BB", ["P"]]]),
    historyPast: [], historyFuture: [], currentLanguage: "zh", selectedInspectorCountryCode: "AA",
  };
  const saved = Object.fromEntries(Object.keys(initial).map(key => [key, state[key]]));
  Object.assign(state, initial);
  ctx.after(() => Object.assign(state, saved));

  resetCountryOverrides(getCountryOverrideIds(state, "AA"), "AA");
  assert.deepEqual(state.visualOverrides, { N: "#778899" });
  assert.equal(state.historyPast.length, 1);

  assert.equal(undoHistory(), true);
  assert.deepEqual(state.visualOverrides, { unloaded: "#445566", N: "#778899" });
});

test("without a scenario the geographic index determines which edited parents count", async () => {
  const source = { activeScenarioId: "" };
  source.scenarioBaselineOwnersByFeatureId = { P: "BB", N: "AA" };
  source.countryToFeatureIds = new Map([["AA", ["P"]], ["BB", ["N"]]]);
  source.visualOverrides = { P: "#445566" };
  assert.deepEqual(getCountryOverrideIds(source, "AA"), ["P"]);
  assert.deepEqual(getCountryOverrideIds(source, "BB"), []);
});
