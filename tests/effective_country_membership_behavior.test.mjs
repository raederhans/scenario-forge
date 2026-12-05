import assert from "node:assert/strict";
import test from "node:test";
import { getCountryLocateIds } from "../js/core/country_override_reset_command.js";
import { getEffectiveCountryMembership } from "../js/core/effective_country_membership.js";
import { getMapDataBoundary } from "../js/core/map_data_boundary.js";
import { createPaletteLibraryOperation } from "../js/core/palette_library_operation.js";
import { createPaletteLibraryStateAccess } from "../js/core/palette_library_state_access.js";
import { registerColorAsProjectCountry } from "../js/core/project_country_commands.js";
import { createBorderIdentityResolver } from "../js/core/renderer/border_identity.js";
import { state as appState } from "../js/core/state.js";
import { createCountryInspectorController } from "../js/ui/sidebar/country_inspector_controller.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

const feature = (id, properties = {}) => ({
  type: "Feature", id, properties, geometry: { type: "Polygon", coordinates: [] },
});
function scenario() {
  const state = {
    activeScenarioId: "scenario",
    scenarioBaselineOwnersByFeatureId: Object.freeze({ coast: "AAA", island: "AAA", inland: "BBB" }),
    scenarioCountriesByTag: { AAA: {}, BBB: {} },
    sovereignBaseColors: { AAA: "#aa0000", BBB: "#0000bb", BB: "#0000bb" },
    visualOverrides: {},
    landIndex: new Map(["coast", "island", "inland"].map(id => [id, feature(id)])),
  };
  const { reference } = getMapDataBoundary(state);
  const tags = new Set(["AAA", "BBB"]);
  state.resolveBorderIdentityFn = createBorderIdentityResolver({
    sovereignBaseColors: () => state.sovereignBaseColors, getCountryTags: () => tags,
    getReferenceOwner: (id, item) => reference.getBaseGroupCode(item || id),
    getOverrideColor: id => state.visualOverrides[id],
  });
  return state;
}

test("paint transfers territory, including a distant island after the receiving country loses its mainland", () => {
  const state = scenario();
  state.visualOverrides = { island: "#0000bb", orphan: "#0000bb" };
  assert.deepEqual(getEffectiveCountryMembership(state, "AAA").outlineIds, ["coast"]);
  assert.deepEqual(getEffectiveCountryMembership(state, "BBB").outlineIds, ["inland", "island"]);
  assert.deepEqual(getCountryLocateIds(state, "AAA"), ["coast"]);
  assert.deepEqual(getCountryLocateIds(state, "BBB"), ["inland", "island"]);

  state.visualOverrides.coast = "#123456";
  state.visualOverrides.inland = "#123456";
  assert.deepEqual(getEffectiveCountryMembership(state, "AAA"), { memberIds: [], outlineIds: [] });
  assert.deepEqual(getCountryLocateIds(state, "BBB"), ["island"]);
  assert.deepEqual(getEffectiveCountryMembership(state, "color:#123456").memberIds.sort(), ["coast", "inland"]);
  state.landIndex.delete("island");
  assert.deepEqual(getEffectiveCountryMembership(state, "BBB").memberIds, ["island"]);
  assert.deepEqual(getCountryLocateIds(state, "BBB"), []);
  delete state.visualOverrides.island;
  assert.deepEqual(getEffectiveCountryMembership(state, "AAA").memberIds, ["island"]);
});

for (const activeScenarioId of ["blank_base", ""]) {
  test(`geographic selection follows paint in ${activeScenarioId || "no scenario"}`, () => {
    const state = scenario();
    Object.assign(state, {
      activeScenarioId, mapSemanticMode: activeScenarioId ? "blank" : "political",
      scenarioBaselineOwnersByFeatureId: {}, countryToFeatureIds: new Map([["GB", ["coast", "island"]]]),
      landIndex: new Map(["coast", "island"].map(id => [id, feature(id, { country_code: "UK" })])),
    });
    assert.deepEqual(getEffectiveCountryMembership(state, "GB"), {
      memberIds: ["coast", "island"], outlineIds: ["coast", "island"],
    });
    state.visualOverrides.island = "#0000bb";
    assert.deepEqual(getEffectiveCountryMembership(state, "GB"), { memberIds: ["coast"], outlineIds: ["coast"] });
    state.visualOverrides.coast = "#123456";
    assert.deepEqual(getEffectiveCountryMembership(state, "GB"), { memberIds: [], outlineIds: [] });
    assert.deepEqual(getEffectiveCountryMembership(state, "color:#123456").memberIds, ["coast"]);
  });
}

test("outlines include reference and geometry-only shells and exclude Antarctic sectors", () => {
  const state = scenario();
  const baseline = "AAA_FB_001", hinted = "shell", automatic = "AAA_FB_003";
  state.scenarioBaselineOwnersByFeatureId = { [baseline]: "AAA", island: "AAA", AQ_1: "AAA" };
  state.visualOverrides.AQ_1 = "#aa0000";
  state.scenarioAutoShellOwnerByFeatureId = { [automatic]: "AAA" };
  state.landDataFull = { features: [
    feature(hinted, { name: "Shell fallback", scenario_shell_owner_hint: "AAA" }),
    feature(automatic), feature("AQ_1", { detail_tier: "antarctic_sector" }),
  ] };
  const { memberIds, outlineIds } = getEffectiveCountryMembership(state, "AAA");
  assert.deepEqual(memberIds, ["island"]);
  assert.deepEqual(new Set(outlineIds), new Set(["island", baseline, hinted, automatic]));
});

test("shared colors prefer the reference country and exclude ISO aliases from the candidates", () => {
  const state = scenario();
  state.sovereignBaseColors = { ...state.sovereignBaseColors, AAA: "#0000bb" };
  state.visualOverrides = { inland: "#0000bb", island: "#0000bb" };
  assert.deepEqual(getEffectiveCountryMembership(state, "BBB").memberIds, ["inland"]);
  assert.deepEqual(getEffectiveCountryMembership(state, "AAA").memberIds, ["coast", "island"]);
  state.sovereignBaseColors = { ...state.sovereignBaseColors, AAA: "#aa0000" };
  assert.deepEqual(getEffectiveCountryMembership(state, "BBB").memberIds, ["inland", "island"]);
  assert.deepEqual(getEffectiveCountryMembership(state, "BB").memberIds, []);
});

test("registration selects the project's painted territory before its first render and records one edit", () => {
  Object.assign(appState, {
    activeScenarioId: "scenario", scenarioCountriesByTag: { AAA: {} }, sovereignBaseColors: { AAA: "#aa0000" },
    scenarioBaselineOwnersByFeatureId: { island: "AAA" }, visualOverrides: { island: "#123456" },
    landIndex: new Map([["island", feature("island")]]),
    inspectorHighlightFeatureIds: ["old-selection"], historyPast: [], historyFuture: [],
  });
  let highlight;
  appState.refreshColorStateFn = () => {
    highlight = getEffectiveCountryMembership(appState, appState.inspectorHighlightCountryCode);
  };
  assert.equal(registerColorAsProjectCountry("#123456", { name: "Island" }), "P01");
  assert.equal(appState.selectedInspectorCountryCode, "P01");
  assert.deepEqual(appState.inspectorHighlightFeatureIds, []);
  assert.deepEqual(highlight, { memberIds: ["island"], outlineIds: ["island"] });
  assert.deepEqual(getCountryLocateIds(appState, "P01"), ["island"]);
  assert.deepEqual(appState.historyPast.map(entry => entry.kind), ["register-project-country"]);
});

test("project recoloring counts unloaded painted parcels while locate only includes loaded geometry", () => {
  Object.assign(appState, {
    activeScenarioId: "scenario", scenarioCountriesByTag: { P01: { project_country: true, display_name: "Islands" } },
    sovereignBaseColors: { P01: "#123456" }, visualOverrides: { coast: "#123456", island: "#123456" },
    scenarioBaselineOwnersByFeatureId: { coast: "AAA", island: "AAA" },
    landIndex: new Map([["coast", feature("coast")]]), refreshColorStateFn() {},
  });
  const operation = createPaletteLibraryOperation({
    state: appState, ...createPaletteLibraryStateAccess(appState), captureHistoryState() {}, pushHistoryEntry() {},
    refreshResolvedColorsForFeatures() {}, refreshColorState() {}, markDirty() {}, selectPaintColor() {},
  });
  const result = operation.applyColor("#654321", { countryCode: "P01" });
  assert.equal(result.status, "applied");
  assert.equal(result.featureCount, 2);
  assert.deepEqual(appState.visualOverrides, { coast: "#654321", island: "#654321" });
  assert.deepEqual(getCountryLocateIds(appState, "P01"), ["coast"]);
});

test("the inspector keeps an empty country selected and distinguishes unloaded territory", ctx => {
  const { add } = harness(ctx);
  const state = scenario();
  state.selectedInspectorCountryCode = "AAA";
  state.visualOverrides = { island: "#0000bb", coast: "#0000bb" };
  const card = add();
  card.insertBefore = node => card.prepend(node);
  const controller = createCountryInspectorController({
    runtimeState: state, countryInspectorSelected: card,
    getLatestCountryStatesByCode: () => new Map([["AAA", { code: "AAA" }]]),
    normalizeCountryCode: code => code, t: key => key,
    updateScenarioInspectorLayout() {}, scheduleAdaptiveInspectorHeights() {}, setCountryInspectorColorPickerOpen() {},
  });
  controller.renderCountryInspectorDetail();
  const button = card.querySelector("button"), hint = card.querySelector(".inspector-form-hint");
  assert.equal(state.selectedInspectorCountryCode, "AAA");
  assert.equal(hint.textContent, "No current territory");
  assert.equal(button.disabled, true);
  delete state.visualOverrides.island;
  state.landIndex.delete("island");
  controller.renderCountryInspectorDetail();
  assert.equal(hint.textContent, "Region is not loaded yet.");
  assert.equal(button.disabled, true);
  state.landIndex.set("island", feature("island"));
  controller.renderCountryInspectorDetail();
  assert.equal(hint.hidden, true);
  assert.equal(button.disabled, false);
});
