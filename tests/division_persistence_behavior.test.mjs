import assert from "node:assert/strict";
import test from "node:test";
import { FileManager } from "../js/core/file_manager.js";
import { buildProjectPackagePayload, prepareProjectImportFile } from "../js/core/project_package_io.js";
import { state } from "../js/core/state.js";
import { stageImportedProjectPatch } from "../js/core/interaction_funnel.js";
import {
  captureImportedProjectPatch,
  commitImportedProjectPatch,
} from "../js/core/interaction_funnel/import_apply_orchestration.js";
import {
  captureHistoryState,
  clearHistory,
  pushHistoryEntry,
  undoHistory,
  redoHistory,
} from "../js/core/history_manager.js";
import {
  commitStrategicOverlayCollectionsState,
  patchStrategicOverlayEditorState,
} from "../js/core/state/actions/strategic_overlay_actions.js";
import { createDefaultDivisionEditorState } from "../js/core/state/strategic_overlay_state.js";
import { planSelection } from "../js/core/divisions/plans.js";
import { createScenarioLifecycleRuntime } from "../js/core/scenario/lifecycle_runtime.js";
import {
  captureScenarioApplyRollbackSnapshot,
  restoreScenarioApplyRollbackSnapshot,
} from "../js/core/scenario/scenario_rollback.js";
import {
  collectProjectFeatureIds,
  migrateMergedFeatureProjectData,
  resolveFeatureMergeLineage,
} from "../js/core/feature_merge_migration.js";
import { planProjectFeatureMigration } from "../js/core/project_feature_migration.js";

const front = { id: "front", kind: "frontline", borderTags: ["GER", "FRA"], points: [[12, 48], [13, 49]],
  additionalPaths: [[[14, 50], [15, 51]], [[20, 58], [22, 60]]] };
const headquarters = [
  { id: "theater", nationTag: "GER", label: "Theater", level: "theater", parentId: "", commander: "", generated: true },
  { id: "command", nationTag: "GER", label: "Army", level: "army", parentId: "theater", commander: "Commander", generated: false },
];
const divisions = [
  { id: "div1", nationTag: "GER", label: "First Division", presetId: "inf", hqId: "command", frontId: "front",
    anchor: { lon: 12.25, lat: 48.5, featureId: "PROV_original" },
    origin: { scenarioId: "hoi4_1936", provinceId: 351, nameSource: "explicit", locationSource: "projected", sourceFile: "GER_1936.txt",
      region: { id: 65, en: "Saxony", zh: "萨克森" } } },
  { id: "div2", nationTag: "GER", label: "Second Division", presetId: "inf", hqId: "command", frontId: "", anchor: null },
];

function loadProject(target, raw) {
  const data = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(raw)));
  const { patch } = stageImportedProjectPatch(data, {
    scenarioState: { activeScenarioId: target.activeScenarioId },
    importedOwnershipState: { sovereigntyByFeatureId: {} },
  });
  commitImportedProjectPatch(target, patch);
}

test("project reload restores detached divisions and command links and clears transient editor state", async () => {
  const target = {
    activeScenarioId: "hoi4_1936",
    divisionEditor: { active: true, selectedIds: ["outgoing"] },
    divisions: [{ id: "outgoing" }],
    headquarters: [],
  };
  const previous = captureImportedProjectPatch(target);
  const payload = FileManager.buildProjectPayload({
    activeScenarioId: target.activeScenarioId,
    operationalLines: [front],
    divisions,
    headquarters,
    divisionEditor: { active: true },
    annotationView: { showDivisions: false },
  });
  assert.equal(Object.hasOwn(payload, "divisionEditor"), false);
  assert.notEqual(payload.divisions[0], divisions[0]);
  const expectedEditor = createDefaultDivisionEditorState();
  loadProject(target, { ...payload, divisionEditor: { active: true } });
  assert.deepEqual(target.divisions, divisions);
  assert.deepEqual(target.headquarters, headquarters);
  assert.equal(target.annotationView.showDivisions, false);
  assert.deepEqual(target.divisionEditor, expectedEditor);
  assert.equal(target.unitCountersDirty, true);
  assert.notEqual(target.divisions[0].anchor, payload.divisions[0].anchor);

  const { blob } = await buildProjectPackagePayload(payload);
  const { projectPayload } = await prepareProjectImportFile(blob, { materializeFile: false });
  loadProject(target, projectPayload);
  assert.deepEqual(target.divisions, divisions);
  assert.deepEqual(target.headquarters, headquarters);
  assert.deepEqual(target.operationalLines[0].borderTags, ["GER", "FRA"]);
  assert.deepEqual(target.operationalLines[0].additionalPaths, front.additionalPaths);

  commitImportedProjectPatch(target, previous);
  assert.equal(target.divisionEditor, previous.divisionEditor);
  assert.equal(target.divisions, previous.divisions);
});

test("legacy project load drops the outgoing force roster and keeps legacy counters", () => {
  const target = { activeScenarioId: "hoi4_1936", divisions, headquarters };
  loadProject(target, {
    unitCounters: [{ id: "legacy-counter", label: "Reference", anchor: { lon: 12, lat: 48 } }],
  });
  assert.deepEqual(target.divisions, []);
  assert.deepEqual(target.headquarters, []);
  assert.equal(target.annotationView.showDivisions, true);
  assert.equal(target.unitCounters[0].id, "legacy-counter");
});

test("invalid headquarters and front references clear at the project-file boundary", () => {
  const payload = FileManager.normalizeImportedProjectData({
    operationalLines: [front, { id: "advance", kind: "offensive_line", points: front.points }],
    headquarters,
    divisions: [
      { ...divisions[0], hqId: "absent", frontId: "advance" },
      { ...divisions[1], nationTag: "FRA", frontId: "absent" },
    ],
  });
  assert.deepEqual(payload.divisions.map(({ hqId, frontId }) => [hqId, frontId]), [["", ""], ["", ""]]);
  assert.deepEqual(payload.headquarters, headquarters);
});

test("scoped undo and redo restore attachments and coordinates and cannot bring divisions into another scenario", t => {
  const documentBefore = globalThis.document;
  globalThis.document = { getElementById: () => null };
  const previous = captureImportedProjectPatch(state);
  const scenarioBefore = state.activeScenarioId;
  const previousHistory = [state.historyPast, state.historyFuture];
  t.after(() => {
    commitImportedProjectPatch(state, previous);
    state.activeScenarioId = scenarioBefore;
    [state.historyPast, state.historyFuture] = previousHistory;
    if (documentBefore === undefined) delete globalThis.document;
    else globalThis.document = documentBefore;
  });
  state.activeScenarioId = "hoi4_1936";
  clearHistory();
  const input = structuredClone({ divisions, headquarters });
  commitStrategicOverlayCollectionsState(state, input);
  const counters = state.unitCounters;
  assert.equal(Object.hasOwn(captureHistoryState({ strategicOverlay: true }), "divisions"), false);

  const scope = { strategicOverlay: ["divisions", "headquarters"] };
  const before = captureHistoryState(scope);
  assert.equal(before.divisions, state.divisions);
  assert.equal(before.headquarters, state.headquarters);
  input.divisions[0].anchor.lon = -3;
  input.headquarters[0].label = "External edit";
  assert.deepEqual(before.divisions, divisions);
  assert.deepEqual(before.headquarters, headquarters);
  const relocated = { ...divisions[0], hqId: "", frontId: "", anchor: { lon: 14, lat: 50, featureId: "PROV_next" } };
  commitStrategicOverlayCollectionsState(state, { divisions: [relocated, state.divisions[1]], headquarters: [] });
  const after = captureHistoryState(scope);
  assert.equal(before.divisions[1], after.divisions[1]);
  assert.notEqual(before.divisions[0], after.divisions[0]);
  assert.ok(pushHistoryEntry({ kind: "change-deployment", before, after }));
  assert.equal(state.historyPast[0].before.divisions, before.divisions);
  assert.equal(state.historyPast[0].after.divisions, after.divisions);
  assert.equal(pushHistoryEntry({ kind: "no-change", before: after, after: structuredClone(after) }), false);
  state.unitCountersDirty = false;
  assert.ok(undoHistory());
  assert.equal(state.divisions, before.divisions);
  assert.deepEqual(state.divisions, divisions);
  assert.deepEqual(state.headquarters, headquarters);
  assert.equal(state.unitCountersDirty, true);
  assert.ok(redoHistory());
  assert.equal(state.divisions, after.divisions);
  assert.deepEqual(state.divisions[0], relocated);
  assert.deepEqual(state.headquarters, []);
  assert.equal(state.unitCounters, counters);
  state.activeScenarioId = "hoi4_1939";
  commitStrategicOverlayCollectionsState(state, { divisions: [], headquarters: [] });
  undoHistory();
  assert.deepEqual(state.divisions, []);
  assert.deepEqual(state.headquarters, []);
});

test("reset and exit clear deployment state, and rollback restores the pre-reset document", () => {
  const previous = captureScenarioApplyRollbackSnapshot();
  const counters = state.unitCounters;
  try {
    state.activeScenarioId = "hoi4_1936";
    state.scenarioBaselineOwnersByFeatureId = {};
    const graphic = { id: "plan", kind: "rally", points: [[12, 49]], label: "Assembly",
      forcePlan: { nationTag: "GER", unitIds: ["div1"], hqId: "command", frontId: "front", frontSectionId: "north", note: "Keep" } };
    commitStrategicOverlayCollectionsState(state, { divisions, headquarters, operationGraphics: [graphic] });
    patchStrategicOverlayEditorState(state, "divisionEditor", { active: true, selectedIds: ["div1"] });
    const snapshot = captureScenarioApplyRollbackSnapshot();
    const noop = () => {};
    const lifecycle = createScenarioLifecycleRuntime({
      state, getScenarioMapSemanticMode: () => "political", getScenarioDefaultCountryCode: () => "GER",
      ensureSovereigntyState: noop, setScenarioAuditUiState: noop, markDirty: noop,
      runPostScenarioResetEffects: noop, normalizeScenarioId: String, releaseScenarioAuditPayload: noop,
      resetScenarioChunkRuntimeState: noop, applyBlankScenarioPresentationDefaults: noop,
      createDefaultScenarioReleasableIndex: () => ({}), syncResolvedDefaultCountryPalette: () => ({}),
      restoreScenarioOceanFillAfterExit: noop, restoreScenarioDisplaySettingsAfterExit: noop, runPostScenarioClearEffects: noop,
    });

    assert.ok(lifecycle.resetToScenarioBaseline());
    assert.deepEqual(state.divisions, []);
    assert.deepEqual(state.headquarters, []);
    assert.deepEqual(state.divisionEditor, createDefaultDivisionEditorState());
    assert.deepEqual(state.operationGraphics, [{ ...graphic,
      forcePlan: { nationTag: "GER", unitIds: [], hqId: "", frontId: "", note: "Keep" } }]);
    const reusedIds = { divisions: [{ ...divisions[0], label: "A new division" }], headquarters };
    assert.deepEqual(planSelection(reusedIds, state.operationGraphics[0]).selectedIds, []);
    assert.ok(restoreScenarioApplyRollbackSnapshot(snapshot));
    assert.deepEqual(state.operationGraphics, [graphic]);
    assert.deepEqual(state.divisions, divisions);
    assert.deepEqual(state.headquarters, headquarters);
    assert.deepEqual(state.divisionEditor.selectedIds, ["div1"]);
    assert.equal(state.divisionEditor.active, true);
    lifecycle.clearActiveScenario();
    assert.deepEqual(state.operationGraphics[0].forcePlan.unitIds, []);
    assert.deepEqual(state.divisions, []);
    assert.deepEqual(state.headquarters, []);
    assert.deepEqual(state.divisionEditor, createDefaultDivisionEditorState());
    assert.equal(state.unitCounters, counters);
  } finally {
    restoreScenarioApplyRollbackSnapshot(previous);
  }
});

test("undoing a plan relink restores the highlighted members without overwriting a manual selection", () => {
  const previous = captureScenarioApplyRollbackSnapshot();
  try {
    clearHistory();
    const graphic = id => ({ id: "note", forcePlan: { nationTag: "GER", unitIds: [id] } });
    const scope = { strategicOverlay: ["operationGraphics"] };
    commitStrategicOverlayCollectionsState(state, { operationGraphics: [graphic("div1")] });
    const before = captureHistoryState(scope);
    commitStrategicOverlayCollectionsState(state, { operationGraphics: [graphic("div2")] });
    patchStrategicOverlayEditorState(state, "divisionEditor", { active: true, planId: "note", planHighlightIds: ["div2"], selectedIds: ["div2"] });
    assert.ok(pushHistoryEntry({ kind: "relink-plan", before, after: captureHistoryState(scope) }));
    assert.ok(undoHistory());
    assert.deepEqual(state.divisionEditor.planHighlightIds, ["div1"]);
    assert.deepEqual(state.divisionEditor.selectedIds, ["div2"]);
    assert.ok(redoHistory());
    assert.deepEqual(state.divisionEditor.planHighlightIds, ["div2"]);
  } finally {
    clearHistory();
    restoreScenarioApplyRollbackSnapshot(previous);
  }
});

test("feature migrations remap division anchors while keeping precise coordinates and origins", () => {
  const validFeatureIds = new Set(["PROV_merged"]);
  const data = { scenario: { id: "hoi4_1936", baselineHash: "old" }, divisions, headquarters };
  assert.deepEqual(collectProjectFeatureIds(data), ["PROV_original"]);
  const lineage = resolveFeatureMergeLineage({ plans: [{ groups: { PROV_merged: ["PROV_original"] } }] }, data.scenario.id);
  const general = migrateMergedFeatureProjectData(data, lineage, validFeatureIds).data;
  const contract = planProjectFeatureMigration(data, {
    validFeatureIds,
    manifest: {
      scenario_id: "hoi4_1936",
      baseline_hash: "new",
      project_feature_migration: {
        version: 1, scenario_id: "hoi4_1936", source_baseline_hash: "old", target_baseline_hash: "new",
        feature_id_prefixes: ["PROV_"], crosswalk: { PROV_original: ["PROV_merged"] }, unresolved_ids: [],
      },
    },
  }).data;
  for (const migrated of [general, contract]) {
    assert.deepEqual(migrated.divisions, [
      { ...divisions[0], anchor: { ...divisions[0].anchor, featureId: "PROV_merged" } },
      divisions[1],
    ]);
    assert.equal(migrated.headquarters, headquarters);
  }
});
