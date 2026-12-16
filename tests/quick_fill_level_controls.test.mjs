import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { getQuickFillLevelModel } from "../js/ui/toolbar/quick_fill_level_controls.js";

import { setBatchFillScopeState } from "../js/core/state/actions/scenario_presentation_actions.js";

function state() {
  return { selectedInspectorCountryCode: "FR", hierarchyData: { groups: { FR_region: ["a"] }, quick_fill: { countries: {
    FR: { levels: { department: { label: "Department", groups: {} }, region: { label: "Region", alias: "parent" } } },
  } } }, batchFillScope: "parent" };
}

test("scenario owner tags do not get mistaken for geographic country codes", () => {
  const s = state(); s.activeScenarioId = "hoi4_1936"; s.selectedInspectorCountryCode = "FRA";
  s.devSelectedHit = { id: "a", targetType: "land" };
  s.landIndex = new Map([["a", { properties: { id: "a", cntr_code: "FR" } }]]);
  assert.ok(setBatchFillScopeState(s, "level:department"));
  assert.equal(getQuickFillLevelModel(s).selected, "level:department");
  const model = getQuickFillLevelModel(s);
  assert.equal(model.countryCode, "FR");
});

test("only split parcels offer their original footprint, alongside geographic levels on a blank map", () => {
  const s = state();
  Object.assign(s, {
    activeScenarioId: "blank_base", mapSemanticMode: "blank",
    activeScenarioManifest: { hierarchy_overrides: { feature_splits: { origin: ["a", "b"] } } },
    devSelectedHit: { id: "a", targetType: "land" },
    landIndex: new Map([["a", { properties: { id: "a" } }]]),
  });
  const model = getQuickFillLevelModel(s);
  assert.equal(model.countryCode, "FR");
  assert.equal(model.options.find(option => option.value === "country").label, "Country");
  assert.ok(model.options.some(option => option.value === "level:original"));
  s.devSelectedHit = { id: "no_split", targetType: "land" };
  assert.ok(!getQuickFillLevelModel(s).options.some(option => option.value === "level:original"));
});

test("the geographic level presents its vintage and scope in both languages", () => {
  const s = state();
  s.hierarchyData = JSON.parse(readFileSync(new URL("../data/hierarchy.json", import.meta.url), "utf8"));
  s.selectedInspectorCountryCode = "VN";
  const label = () => getQuickFillLevelModel(s).options.find(o => o.value === "level:regional_series").label;
  assert.equal(label(), "2023 socioeconomic planning region");
  s.currentLanguage = "zh";
  assert.equal(label(), "2023 年经济社会规划区");
});
