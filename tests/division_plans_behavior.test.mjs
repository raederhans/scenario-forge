import test from "node:test";
import assert from "node:assert/strict";
import { FileManager } from "../js/core/file_manager.js";
import { changeDivisions, editHeadquarters, normalizeForces } from "../js/core/divisions/model.js";
import { sourceUnit, restoreIdentity } from "../js/core/divisions/identity.js";
import { divisionDisplayName } from "../js/core/divisions/names.js";
import { layoutCommandMarkers, layoutDivisionMarkers } from "../js/core/divisions/markers.js";
import {
  createRallyPoint, normalizePlanLinks, detachFrontFromPlans, planForSelection, planSelection, removeDanglingPlanLinks, unitIdsInsideTheater,
} from "../js/core/divisions/plans.js";

const station = (lon, lat) => ({ lon, lat, featureId: "land-" + lon });
function demo() {
  const operationalLines = [{ id: "edge", kind: "frontline", label: "Boundary", points: [[10, 20], [20, 21]],
    additionalPaths: [[[10, 30], [15, 31]]], divisionSections: [{ id: "a" }, { id: "b", label: "North" }] }];
  const hq = { id: "army", label: "Superior", labelZh: "上级", nationTag: "AB", level: "army", anchor: station(13, 20), source: "roster" };
  const base = { nationTag: "AB", hqId: hq.id, presetId: "inf", anchor: station(12, 15), frontId: "edge", frontSectionId: "b",
    origin: { provinceId: 2, scenarioId: "hoi4_1936", sourceFile: "opening", locationSource: "host", nameSource: "comment", displayOrdinal: 2, dlcProfile: "expanded" } };
  return {
    ...normalizeForces({ headquarters: [hq], operationalLines, divisions: [
      { ...base, id: "one", label: "First unit", labelZh: "第一师", pinned: true },
      { ...base, id: "two", label: "Second", frontSectionId: "a", anchor: station(11, 23) },
      { ...base, id: "three", label: "Foreign", nationTag: "CD", anchor: station(11, 25) },
    ] }),
    operationalLines,
    divisionEditor: { selectedHqId: hq.id, nationTag: "AB", selectedIds: ["one"], frontId: "edge" },
    annotationView: { showDivisionHQ: false, divisionNames: "dual", divisionMapLevel: "army" },
  };
}

test("a project preserves a rally point, sector, script name and display preferences, including the HQ site", () => {
  const state = demo();
  const forcePlan = planForSelection(state, state.divisionEditor, "  Phase one  ");
  const source = { ...state, ...createRallyPoint(state, { label: "Assembly", anchor: station(10, 20), forcePlan }) };
  const payload = FileManager.buildProjectPayload(source);
  const loaded = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(payload)));
  assert.equal(loaded.operationGraphics[0].kind, "rally");
  assert.deepEqual(loaded.operationGraphics[0].points, [[10,20]]);
  assert.deepEqual(loaded.operationGraphics[0].forcePlan, { nationTag: "AB", hqId: "army", unitIds: ["one"], frontId: "edge",
    frontSectionId: "b", note: "Phase one" });
  assert.equal(loaded.divisions[0].frontSectionId, "b");
  assert.equal(loaded.divisions[0].pinned, true);
  assert.equal(loaded.divisions[0].origin.nameSource, "comment");
  assert.equal(loaded.divisions[0].origin.displayOrdinal, 2);
  assert.deepEqual(loaded.headquarters[0].anchor, station(13,20));
  assert.equal(loaded.headquarters[0].labelZh, "上级");
  assert.equal(loaded.annotationView.divisionNames, "dual");
  assert.equal(loaded.annotationView.divisionMapLevel, "army");
  assert.equal(loaded.annotationView.showDivisionHQ, false);
  assert.equal(loaded.operationalLines[0].divisionSections[1].label, "North");
  assert.equal(planSelection(loaded, loaded.operationGraphics[0]).frontSection, 1);
});

test("linked graphics are snapshots, even after transfers, deletion or malformed cross-country references", () => {
  const state = demo();
  const link = planForSelection(state, state.divisionEditor);
  const graphic = { id: "p", kind: "attack", points: [[10,11],[11,12]], forcePlan: link };
  const moved = { ...state, ...changeDivisions(state, ["one"], { hqId: "" }), operationGraphics: [graphic] };
  assert.deepEqual(planSelection(moved, graphic).selectedIds, ["one"]);
  const patch = removeDanglingPlanLinks(moved, { divisions: moved.divisions.slice(1) });
  assert.deepEqual(patch.operationGraphics[0].forcePlan.unitIds, []);
  assert.equal(patch.operationGraphics[0].forcePlan.hqId, "army");
  const inspected = planSelection(moved, patch.operationGraphics[0]);
  assert.deepEqual(inspected.selectedIds, []);
  assert.equal(inspected.selectedHqId, "army");
  assert.equal(inspected.inspectingHq, true);
  assert.deepEqual(graphic.forcePlan.unitIds, ["one"]);
  const loose = detachFrontFromPlans([graphic], "edge")[0].forcePlan;
  assert.equal(loose.frontId, "");
  assert.equal(loose.frontSectionId, undefined);
  const malformed = { ...link, unitIds: ["one", "one", "three", "bogus"], frontSectionId: "missing", hqId: "bad" };
  const repaired = normalizePlanLinks([{ forcePlan: malformed }], state)[0].forcePlan;
  assert.deepEqual(repaired.unitIds, ["one"]);
  assert.equal(repaired.hqId, "");
  assert.equal(repaired.frontSectionId, undefined);
  assert.equal(planForSelection(state, { ...state.divisionEditor, selectedIds: ["one", "two"] }).frontSectionId, undefined);
});

test("a theater spanning the date line selects only stationed divisions of the chosen country", () => {
  const graphic = { kind: "theater", points: [[175, 25], [-175, 25], [-175, 35], [175, 35]] };
  const units = [179, -179, 0, 178, null].map((lon, i) => ({ id: i, nationTag: i === 3 ? "CD" : "AB",
    anchor: lon === null ? null : station(lon, 30) }));
  assert.deepEqual(unitIdsInsideTheater(graphic, units, "AB"), [0,1]);
});

test("restoring names and command keeps stations, pins, front duties and the imported roster profile", () => {
  const state = demo();
  const source = state.divisions[0];
  const edited = changeDivisions(state, ["one"], { label: "New unit", hqId: "", anchor: station(42,19) }).divisions[0];
  assert.equal(divisionDisplayName(edited, "dual"), "New unit");
  const opening = new Map([[source.id, source]]);
  assert.equal(sourceUnit(edited, opening, "hoi4_1936", "no_optional_dlc"), null);
  assert.equal(sourceUnit(edited, opening, "hoi4_1936", "expanded"), source);
  const changed = { ...state, divisions: [edited] };
  const restored = restoreIdentity(changed, edited, source).divisions[0];
  assert.equal(restored.hqId, "army");
  assert.equal(restored.pinned, true);
  assert.equal(restored.frontSectionId, "b");
  assert.deepEqual(restored.anchor, station(42,19));
  assert.equal(divisionDisplayName(restored, "zh"), "第一师 · #02");
  assert.equal(restored.origin.dlcProfile, "expanded");
  const noParent = restoreIdentity({ ...changed, headquarters: [] }, edited, source);
  assert.equal(noParent.divisions[0].hqId, "");
  assert.deepEqual(editHeadquarters(state, { anchor: null }, "army").headquarters[0].anchor, undefined);
});

test("one command covering disjoint sectors keeps its two summaries separate from its physical station", () => {
  const state = demo();
  const model = layoutCommandMarkers(state, pair => pair, { level: "army", showHQ: true, nationTag: "AB" });
  const groups = model.markers.filter(marker => marker.role === "aggregate");
  assert.deepEqual(groups.map(marker => marker.count), [1,1]);
  assert.equal(new Set(groups.map(marker => marker.key)).size, 2);
  assert.equal(model.markers.find(marker => marker.role === "placed-hq").count, 2);
  const markers = layoutDivisionMarkers([state.divisions[0]], () => [20, 25], {
    width: 900, height: 700, zoom: { k: 14 }, displayName: unit => divisionDisplayName(unit, "zh"),
  });
  assert.equal(markers[0].label, "第一师 · #02");
});
