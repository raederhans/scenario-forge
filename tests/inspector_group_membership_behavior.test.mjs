import assert from "node:assert/strict";
import test from "node:test";
import { getCountryGroupSystems } from "../js/core/country_group_provider.js";
import { commitFeaturePaint } from "../js/core/feature_paint_commands.js";
import { redoHistory, undoHistory } from "../js/core/history_manager.js";
import { refreshColorState, refreshResolvedColorsForFeatures, syncInspectorCountryToLandSelection } from "../js/core/map_renderer.js";
import { state } from "../js/core/state.js";
import { callRuntimeHook } from "../js/core/state/index.js";
import { selectInspectorCountryState } from "../js/core/state/actions/editor_input_actions.js";
import { applyHierarchyGroupWithMode, registerInspectorGroupResolver } from "../js/ui/sidebar.js";
import { renderCountryGroupButtons } from "../js/ui/sidebar/scenario_inspector_controller.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

const red = "#aa0000", blue = "#0000bb";
const members = ["g1", "g2", "g3"];

function setup(systemId, mapSemanticMode = "political") {
  const owners = { g1: "AA", g2: "AA", g3: "AA", other: "AA", b1: "BB" };
  const features = Object.entries(owners).map(([id, country_code]) => ({
    type: "Feature", id, properties: { id, country_code }, geometry: { type: "Polygon", coordinates: [] },
  }));
  Object.assign(state, {
    activeScenarioId: "district-test", mapSemanticMode,
    scenarioBaselineOwnersByFeatureId: Object.freeze(owners), scenarioCountriesByTag: { AA: {}, BB: {} },
    hierarchyData: { groups: { AA_G: members, BB_H: ["b1", "g2"] } },
    scenarioDistrictGroupsData: { tags: { AA: { districts: { G: { name_en: "G", feature_ids: members } } } } },
    landData: { features }, landIndex: new Map(features.map(f => [f.id, f])),
    sovereignBaseColors: { AA: red, BB: blue }, visualOverrides: {}, historyPast: [], historyFuture: [],
    refreshColorStateFn: refreshColorState,
  });
  selectInspectorCountryState(state, "");
  state.ui.inspectorGroupSystemByCode = { AA: systemId, BB: "geographic" };
  const countries = new Map(["AA", "BB"].map(code => [code, { code, groupSystems: getCountryGroupSystems({
    runtimeState: state, ownerCode: code, groupingCode: code, getOwnerCode: id => owners[id],
  }) }]));
  registerInspectorGroupResolver(code => countries.get(code));
  return countries;
}

function clickLand(id) {
  syncInspectorCountryToLandSelection(state.landIndex.get(id), id, null, { detail: 1 });
}

function findGroup(code, id) {
  return callRuntimeHook(state, "resolveInspectorGroupForFeatureFn", code, id);
}

function paint(ids) {
  commitFeaturePaint([{ ids, color: blue }], { kind: "fill-feature-color", refresh: refreshResolvedColorsForFeatures });
}

function assertSelection(level, code, ids) {
  assert.equal(state.inspectorSelectionLevel, level);
  assert.equal(state.selectedInspectorCountryCode, code);
  assert.deepEqual(state.inspectorHighlightFeatureIds, ids);
  assert.equal(state.inspectorHighlightCountryCode, level === "country" ? code : "");
  assert.equal(state.inspectorHighlightGroupMode, level === "group");
}

for (const systemId of ["scenario_districts", "geographic"]) {
  test(`${systemId} follows paint, undo and redo while a group is selected`, () => {
    setup(systemId);
    paint(["g2"]);
    clickLand("g1");
    clickLand("g1");
    assertSelection("group", "AA", ["g1", "g3"]);
    assert.equal(state.inspectorSelectionGroupId, systemId === "geographic" ? "AA_G" : "district:AA:G");
    assert.equal(findGroup("AA", "g2"), null);

    paint(["g1"]);
    assertSelection("group", "AA", ["g3"]);
    assert.equal(undoHistory(), true);
    assertSelection("group", "AA", ["g1", "g3"]);
    assert.equal(redoHistory(), true);
    assertSelection("group", "AA", ["g3"]);
    paint(["g3"]);
    assertSelection("country", "AA", []);
    assert.equal(findGroup("AA", "g1"), null);
    clickLand("other");
    assertSelection("feature", "AA", ["other"]);
    assert.equal(state.inspectorSelectionGroupId, "");
    assert.equal(undoHistory(2), true);
    clickLand("g1");
    assertSelection("group", "AA", ["g1", "g3"]);
  });
}

test("acquired land stays a single parcel and undoing the transfer returns selection to its country", () => {
  setup("geographic", "blank");
  paint(["g2"]);
  clickLand("g2");
  clickLand("g2");
  assertSelection("feature", "BB", ["g2"]);
  assert.equal(state.inspectorSelectionGroupId, "");
  assert.equal(undoHistory(), true);
  assertSelection("country", "BB", []);
  clickLand("g2");
  clickLand("g2");
  clickLand("g2");
  assertSelection("feature", "AA", ["g2"]);
  assert.equal(redoHistory(), true);
  assertSelection("country", "AA", []);
});

test("blank maps drill through geography and unrelated paint keeps the selected parcel", () => {
  setup("geographic", "blank");
  state.scenarioBaselineOwnersByFeatureId = {};
  clickLand("g1");
  clickLand("g1");
  assertSelection("group", "AA", members);
  clickLand("g1");
  paint(["g2"]);
  assertSelection("feature", "AA", ["g1"]);
  paint(["g1"]);
  assertSelection("country", "AA", []);
});

test("the group fill button paints all reference children after a drill query clips the group", ctx => {
  const { add, doc } = harness(ctx);
  const countries = setup("scenario_districts");
  paint(["g2"]);
  assert.deepEqual(findGroup("AA", "g1").children, ["g1", "g3"]);
  const panel = add();
  renderCountryGroupButtons(panel, countries.get("AA"), {
    selectedSystemId: "scenario_districts", language: "en", t: key => key,
    createInspectorActionButton(label, onClick) {
      const button = doc.createElement("button");
      button.textContent = label;
      button.addEventListener("click", onClick);
      return button;
    },
    // 行内画笔：涂色仍作用于分组的全部参考地块。
    renderGroupRow(group, label) {
      const button = doc.createElement("button");
      button.textContent = label;
      button.addEventListener("click", () => applyHierarchyGroupWithMode(group, { color: red }));
      return button;
    },
  });
  panel.querySelectorAll("button").find(button => button.textContent === "G").click();
  assert.deepEqual(state.visualOverrides, { g1: red, g2: red, g3: red });
});

test("group paint counts only changes and repeating a bulk color does not dirty the project", ctx => {
  harness(ctx);
  setup("scenario_districts");
  paint(["g1", "g2"]);
  const group = { children: [...members, "g2", ""], label: "G" };
  const first = applyHierarchyGroupWithMode(group, { color: blue });
  assert.equal(first.changed, 1);
  assert.equal(first.matchedCount, 3);
  assert.equal(first.requestedCount, 3);
  assert.deepEqual(state.visualOverrides, { g1: blue, g2: blue, g3: blue });
  const { dirtyRevision, colorRevision } = state;
  const repeated = applyHierarchyGroupWithMode(group, { color: blue });
  assert.equal(repeated.changed, 0);
  assert.equal(repeated.matchedCount, 3);
  assert.equal(state.dirtyRevision, dirtyRevision);
  assert.equal(state.colorRevision, colorRevision);
  assert.equal(state.historyPast.length, 2);
  assert.equal(undoHistory(), true);
  assert.deepEqual(state.visualOverrides, { g1: blue, g2: blue });
});
