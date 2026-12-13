import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  normalizeForces, createDivision, changeDivisions, editHeadquarters, disbandHeadquarters,
  indexForces, mergeRoster, HQ_LEVELS, BASE_ROSTER, EXPANDED_ROSTER, importedRosterProfile,
  applyStationChanges, openingPositionChanges,
} from "../js/core/divisions/model.js";
import { loadOpeningRoster } from "../js/core/divisions/roster.js";
import { organizeUnassigned, stationKey, snapStation, frontSlots, deployFront } from "../js/core/divisions/orders.js";
import { layoutDivisionMarkers, divisionLabelObstacles, frontLabelOffset } from "../js/core/divisions/markers.js";
import { boundaryIncludes } from "../js/core/divisions/borders.js";
import { createStrategicOverlayRuntimeOwner } from "../js/core/renderer/strategic_overlay_runtime_owner.js";
import { createDefaultStrategicOverlayState } from "../js/core/state/strategic_overlay_state.js";
import { FileManager } from "../js/core/file_manager.js";
import { commandPath, filteredUnits, sourceRegionLabel } from "../js/ui/sidebar/division_roster.js";

const pos = (lon, lat = 20, featureId = "land") => ({ lon, lat, featureId });
const unit = (id, anchor = pos(28), props = {}) => ({
  id, anchor, label: id, nationTag: "AA", hqId: "", frontId: "", presetId: "inf", ...props,
});
const hq = (level, parentId = "", props = {}) => ({
  level, parentId, id: level, label: level, commander: "", nationTag: "AA", generated: false, ...props,
});
const front = { id: "line", kind: "frontline", points: [[0, 0], [0, 10]] };

test("validated forces prevent cycles, duplicate identities and cross-nation reporting", () => {
  const input = {
    headquarters: [hq("army", "corps"), hq("corps", "army"), hq("theater", "theater"),
      hq("army_group", "theater", { nationTag: "BB" }), hq("corps"), hq("wrong")],
    divisions: [unit("a", pos(2), { hqId: "corps", frontId: "line" }), unit("a"), unit("b", pos(325), {
      nationTag: "BB", hqId: "army", frontId: "advance", presetId: "missing",
    })],
    operationalLines: [front, { ...front, id: "advance", kind: "offensive_line" }],
  };
  const result = normalizeForces(input);
  assert.deepEqual(result.headquarters.map(row => row.parentId), ["", "army", "", ""]);
  assert.equal(result.divisions.length, 2);
  assert.equal(result.divisions[0].frontId, "line");
  assert.deepEqual(result.divisions[1], unit("b", null, { nationTag: "BB" }));
  const index = indexForces(result);
  assert.deepEqual(index.members.get("army").map(row => row.id), ["a"]);
  assert.deepEqual(commandPath(result.divisions[0], index).map(row => row.level), ["army", "corps"]);
  assert.deepEqual(changeDivisions(input, ["a", "b"], { hqId: "corps" }), {});
  assert.deepEqual(createDivision(input, unit("bad", pos(-222))), {});
  assert.deepEqual(editHeadquarters(result, hq("army", "corps"), "army"), {});
});

test("reorganization retains provenance, promotes direct subordinates and never moves divisions", () => {
  let state = {
    headquarters: [hq("theater"), hq("army", "theater", { source: "roster" }), hq("corps", "army", { generated: true })],
    divisions: [unit("a", pos(2), { hqId: "army", frontId: "line" }), unit("b", pos(4), { hqId: "corps" })],
    operationalLines: [front],
  };
  state = { ...state, ...editHeadquarters(state, { commander: "Tester" }, "army") };
  state = { ...state, ...editHeadquarters(state, { label: "Renamed" }, "corps") };
  const roundTrip = FileManager.normalizeImportedProjectData(FileManager.buildProjectPayload(state));
  assert.equal(roundTrip.headquarters[1].source, "roster");
  assert.equal(roundTrip.headquarters[1].commander, "Tester");
  assert.equal(roundTrip.headquarters[2].generated, true);
  assert.equal(roundTrip.headquarters[2].label, "Renamed");
  const ungrouped = disbandHeadquarters(roundTrip, "army");
  assert.equal(ungrouped.headquarters[1].parentId, "theater");
  assert.equal(ungrouped.divisions[0].hqId, "theater");
  assert.equal(ungrouped.divisions[0].frontId, "line");
  assert.deepEqual(ungrouped.divisions.map(row => row.anchor), [pos(2), pos(4)]);
  assert.equal(indexForces(ungrouped).members.get("theater").length, 2);
});

test("auto grouping is deterministic, five-wide below theater and leaves recorded commands untouched", () => {
  const loose = Array.from({ length: 657 }, (_, i) => unit("u" + i, i < 650 ? pos((i % 250) - 125, i % 85) : null));
  const state = { headquarters: [hq("corps", "", { source: "roster" })],
    divisions: [unit("original", pos(34), { hqId: "corps" }), ...loose, unit("foreign", pos(14), { nationTag: "BB" })] };
  const label = (level, n) => level + "-" + n;
  const result = organizeUnassigned(state, "AA", label);
  assert.deepEqual(organizeUnassigned(state, "AA", label), result);
  assert.equal(result.headquarters[0], state.headquarters[0]);
  assert.equal(result.divisions[0], state.divisions[0]);
  assert.equal(result.divisions.at(-1), state.divisions.at(-1));
  const index = indexForces(result);
  const theater = result.headquarters.find(row => row.level === "theater");
  assert.equal(index.members.get(theater.id).length, loose.length);
  for (const command of result.headquarters.slice(1)) {
    assert.equal(command.generated, true);
    if (command.level !== "theater") {
      assert.ok((index.children.get(command.id)?.length || 0) + (index.direct.get(command.id)?.length || 0) <= 5);
    }
  }
  for (const row of result.divisions.slice(1, -1)) {
    assert.deepEqual(commandPath(row, index).map(cmd => cmd.level), HQ_LEVELS);
  }
  assert.deepEqual(organizeUnassigned(result, "AA", label), {});
});

test("operational assignment, movement and deployment are independent; commands keep their order", () => {
  const state = {
    divisions: [unit("a", pos(9), { hqId: "corps" }), unit("b", null, { hqId: "army" }),
      unit("foreign", pos(17), { frontId: "line", nationTag: "BB" }), unit("idle", pos(12))],
    headquarters: [hq("army"), hq("corps", "army")], operationalLines: [front],
  };
  const assigned = { ...state, ...changeDivisions(state, ["a", "b"], { frontId: "line" }) };
  assert.deepEqual(assigned.divisions.map(u => u.anchor), state.divisions.map(u => u.anchor));
  assert.deepEqual(deployFront(assigned, "line", "AA", () => ""), {});
  const { divisions } = deployFront(assigned, "line", "AA", ([, y]) => y < 2 || y > 8 ? "dry" : "");
  assert.ok(divisions[0].anchor.lat > 8 && divisions[1].anchor.lat < 2);
  assert.equal(divisions[2], state.divisions[2]);
  assert.equal(divisions[3], state.divisions[3]);
  const moved = changeDivisions({ ...assigned, divisions }, ["a"], { anchor: pos(8) });
  assert.equal(moved.divisions[0].frontId, "line");
  assert.equal(moved.divisions[0].hqId, "corps");
  assert.deepEqual(moved.divisions[0].anchor, pos(8));
});

test("disconnected sectors deploy by length without sampling or bridging the gap", () => {
  const state = {
    operationalLines: [{ ...front, points: [[0, 0], [0, 2]], additionalPaths: [[[10, 0], [10, 6]]] }],
    headquarters: [],
    divisions: Array.from({ length: 8 }, (_, i) => unit("u" + i, null, { frontId: "line" })),
  };
  const result = deployFront(state, "line", "AA", ([x]) => {
    assert.ok(x === 0 || x === 10);
    return x === 0 ? "west" : "east";
  });
  assert.deepEqual(result.divisions.map(unit => unit.anchor.featureId), ["west", "west", ...Array(6).fill("east")]);
});

test("vertices on a secondary section are edited without disturbing the main line", () => {
  const state = { ...createDefaultStrategicOverlayState(), unitCounters: [],
    operationalLines: [{ ...structuredClone(front), additionalPaths: [[[10, 0], [10, 6]], [[20, 1], [20, 3]]] }] };
  Object.assign(state.divisionEditor, { active: true, editingFront: true, frontId: front.id, frontSection: 1 });
  const entries = [];
  const runtime = createStrategicOverlayRuntimeOwner({ state, helpers: {
    getOperationalLineById: id => state.operationalLines.find(line => line.id === id),
    captureHistoryState: () => ({ operationalLines: structuredClone(state.operationalLines) }),
    commitHistoryEntry: entry => entries.push(entry),
  } });
  runtime.selectOperationalLineById(front.id);
  assert.ok(runtime.insertOperationGraphicVertex(1, [11, 2], "operationalLines"));
  assert.ok(runtime.beginOperationGraphicVertexDrag(1, "operationalLines"));
  assert.ok(runtime.moveOperationGraphicVertexDrag(1, [12, 3], "operationalLines"));
  state.divisionEditor.frontSection = 2;
  assert.equal(runtime.moveOperationGraphicVertexDrag(1, [17, 12], "operationalLines"), false);
  assert.ok(runtime.finishOperationGraphicVertexDrag(1, "operationalLines"));
  assert.equal(entries.length, 2);
  state.divisionEditor.frontSection = 1;
  assert.deepEqual(state.operationalLines[0].additionalPaths[0], [[10, 0], [12, 3], [10, 6]]);
  assert.ok(runtime.deleteSelectedOperationGraphicVertex("operationalLines"));
  assert.deepEqual(state.operationalLines[0].additionalPaths, [[[10, 0], [10, 6]], [[20, 1], [20, 3]]]);
  assert.deepEqual(state.operationalLines[0].points, front.points);
  assert.equal(entries.length, 3);
  assert.ok(runtime.beginOperationGraphicVertexDrag(0, "operationalLines"));
  assert.ok(runtime.moveOperationGraphicVertexDrag(0, [11, 1], "operationalLines"));
  state.operationalLines = [structuredClone(front)];
  assert.equal(runtime.finishOperationGraphicVertexDrag(0, "operationalLines"), false);
  assert.equal(entries.length, 3);
});

test("reassigned corps occupy adjacent positions with their new army", () => {
  const state = {
    operationalLines: [front],
    headquarters: [hq("army", "", { id: "a" }), hq("army", "", { id: "b" }),
      hq("corps", "a", { id: "a1" }), hq("corps", "b", { id: "b1" }), hq("corps", "b", { id: "b2" })],
    divisions: ["a1", "b1", "b2"].map(id => unit(id, null, { hqId: id, frontId: "line" })),
  };
  Object.assign(state, editHeadquarters(state, { parentId: "a" }, "b2"));
  const { divisions } = deployFront(state, "line", "AA", () => "land");
  assert.deepEqual(divisions.sort((a, b) => a.anchor.lat - b.anchor.lat).map(row => row.id), ["a1", "b2", "b1"]);
});

test("returning to opening stations preserves user edits, foreign rosters and new divisions", () => {
  const source = { scenarioId: "test", provinceId: 2, sourceFile: "A" };
  const opening = unit("a", pos(21), { origin: source });
  const manual = unit("b");
  const stale = unit("c", pos(22), { origin: { ...source, provinceId: 3 } });
  const unresolved = unit("d", pos(23), { origin: source });
  const roster = new Map([["a", opening], ["c", { ...opening, id: "c" }], ["d", { ...unresolved, anchor: null }]]);
  const edited = { ...opening, label: "New", anchor: pos(30), hqId: "army", frontId: "line" };
  const units = [edited, manual, stale, unresolved];
  const moves = openingPositionChanges(units, roster, "test", BASE_ROSTER);
  assert.equal(moves.size, 1);
  assert.equal(openingPositionChanges(units, roster, "test", EXPANDED_ROSTER).size, 0);
  assert.equal(openingPositionChanges(units, roster, "other", BASE_ROSTER).size, 0);
  const result = applyStationChanges(units, moves);
  assert.deepEqual(result.divisions, [{ ...edited, anchor: opening.anchor }, manual, stale, unresolved]);
  assert.equal(openingPositionChanges(result.divisions, roster, "test", BASE_ROSTER).size, 0);
  assert.deepEqual(applyStationChanges(result.divisions, moves), {});
  assert.deepEqual(changeDivisions(result, ["a"], { anchor: { ...opening.anchor } }), {});
});

test("border deployment stays on a country's side, including constituent republics, for either line direction", () => {
  const state = {
    activeScenarioId: "federal", headquarters: [],
    scenarioCountriesByTag: { CC: { parent_owner_tag: "AA", subject_kind: "union_republic" } },
    scenarioBaselineOwnersByFeatureId: { left: "CC", right: "BB" },
    divisions: [unit("a", null, { frontId: "line" }), unit("b", null, { nationTag: "BB", frontId: "line" })],
  };
  for (const points of [front.points, [...front.points].reverse()]) {
    state.operationalLines = [{ ...front, points, borderTags: ["AA", "BB"] }];
    const landAt = ([x]) => x < 0 ? "left" : "right";
    assert.ok(deployFront(state, "line", "AA", landAt, boundaryIncludes).divisions[0].anchor.lon < 0);
    assert.ok(deployFront(state, "line", "BB", landAt, boundaryIncludes).divisions[1].anchor.lon > 0);
    assert.deepEqual(deployFront(state, "line", "AA", () => "right", boundaryIncludes), {});
  }
});

test("line spacing uses geographic distance, skips duplicate vertices and crosses the date line on its short arc", () => {
  const slots = frontSlots([[178, 20], [178, 20], [178.02, 20], [-178, 20]], 4, () => "land");
  assert.ok(slots.every(point => Math.abs(point.lon) > 178));
  assert.ok(slots[0].lon > 178.4 && slots[0].lon < 178.6);
  assert.ok(slots[3].lon < -178.4 && slots[3].lon > -178.6);
  assert.deepEqual(frontSlots([[0, 0], [0, 0]], 1, () => "land"), []);
});

test("a physical stack is independent of viewport clusters, only snaps to the nearest compatible station", () => {
  const rows = [unit("a", pos(10)), unit("b", pos(10)), unit("c", pos(18)), unit("d", pos(22), { nationTag: "BB" }),
    unit("reserve", null), unit("outside", pos(150))];
  const all = layoutDivisionMarkers(rows, p => p, { width: 100, height: 100, selectedIds: ["b"] });
  assert.equal(all.length, 1);
  assert.equal(all[0].stationCount, 3);
  assert.equal(all[0].units.length, 4);
  assert.equal(all[0].unit.id, "b");
  assert.equal(all[0].mixed, true);
  const zoomed = layoutDivisionMarkers(rows, p => p, {
    width: 300, height: 300, zoom: { k: 10, x: 0, y: 0 }, nationTag: "AA",
  });
  assert.deepEqual(zoomed.map(marker => marker.units.length).sort(), [1, 2]);
  assert.equal(stationKey(rows[0]), stationKey(rows[1]));
  assert.notEqual(stationKey(rows[1]), stationKey(rows[2]));
  assert.deepEqual(snapStation(rows, "AA", pos(12)), pos(10));
  assert.deepEqual(snapStation(rows, "AA", pos(18), ["c"]), pos(10));
  assert.deepEqual(snapStation(rows, "BB", pos(10)), pos(22));
  assert.deepEqual(snapStation(rows, "BB", pos(10, 20, "other")), pos(10, 20, "other"));
  assert.equal(snapStation(rows, "AA", pos(10, 20, "")), null);
});

test("close zoom labels isolated divisions without overlapping another marker or misnaming a stack", () => {
  const rows = [
    unit("a", pos(10, 10), { label: "25. Infanterie-Division" }),
    unit("b", pos(14, 10), { label: "12. Infanterie-Division" }),
    unit("c", pos(28, 10), { label: "测试师" }),
    unit("d", pos(35, 10)), unit("e", pos(35, 10)),
    unit("f", pos(46, 10)), unit("g", pos(46, 13)),
  ];
  const labels = (k, showLabels = true) => layoutDivisionMarkers(rows, p => p, {
    width: 800, height: 500, zoom: { k }, showLabels,
  }).filter(d => d.label).map(d => d.label).sort();
  assert.deepEqual(labels(14), ["25. Infanterie-Division", "g", "测试师"].sort());
  assert.deepEqual(labels(14, false), []);
  assert.deepEqual(labels(6), []);
});

test("front titles avoid both a division and its name, and return to the original anchor when clear", () => {
  const viewport = { width: 600, height: 400 };
  const markers = layoutDivisionMarkers([unit("a", pos(15, 12), { label: "25. Infanterie-Division" })],
    point => point, { ...viewport, zoom: { k: 14 } });
  const obstacles = divisionLabelObstacles(markers);
  const plate = { x: 210, y: 189, width: 90, height: 18 };
  const [dx, dy] = frontLabelOffset(plate, obstacles, viewport);
  assert.ok(Math.abs(dx) + Math.abs(dy) > 0);
  assert.ok(obstacles.every(box => Math.abs(plate.x + dx - box.x) >= 45 + box.w
    || Math.abs(plate.y + dy - box.y) >= 9 + box.h));
  assert.deepEqual(frontLabelOffset(plate, [], viewport), [0, 0]);
  assert.deepEqual(frontLabelOffset({ ...plate, x: 420 }, obstacles, viewport), [0, 0]);
  assert.equal(frontLabelOffset(plate, [{ x: 210, y: 190, w: 100, h: 100 }], viewport), null);
});

test("deleting or converting a front detaches its divisions in the same history transaction", () => {
  for (const method of ["deleteSelectedOperationalLine", "updateSelectedOperationalLine"]) {
    const state = { ...createDefaultStrategicOverlayState(), unitCounters: [], operationalLines: [structuredClone(front)],
      divisions: [unit("a", pos(3), { frontId: front.id })] };
    state.divisionEditor.active = true;
    const history = [];
    const owner = createStrategicOverlayRuntimeOwner({ state, helpers: {
      getOperationalLineById: id => state.operationalLines.find(line => line.id === id),
      captureHistoryState: ({ strategicOverlay }) => Object.fromEntries(strategicOverlay.map(key => [key, structuredClone(state[key])])),
      commitHistoryEntry: entry => history.push(entry),
    } });
    owner.selectOperationalLineById(front.id);
    owner[method]({ kind: "offensive_line" });
    assert.equal(history.length, 1);
    assert.equal(history[0].before.divisions[0].frontId, "line");
    assert.equal(history[0].after.divisions[0].frontId, "");
    assert.deepEqual(state.divisions[0].anchor, pos(3));
    assert.equal(history[0].before.operationalLines[0].kind, "frontline");
  }
});

test("opening roster loader rejects the wrong bookmark, retries failures and never overwrites user edits", async () => {
  assert.equal(await loadOpeningRoster("modern_world", BASE_ROSTER, () => { throw new Error("unexpected request"); }), null);
  const scenarioId = "hoi4_1936";
  const data = JSON.parse(await readFile(new URL("../data/operational_presets/divisions/hoi4_1936.json", import.meta.url), "utf8"));
  const reply = raw => async () => ({ ok: true, json: async () => raw });
  await assert.rejects(loadOpeningRoster(scenarioId, BASE_ROSTER, reply({ ...data, scenarioId: "tno_1962" })), /Invalid/);
  const pack = await loadOpeningRoster(scenarioId, BASE_ROSTER, reply(data));
  const state = { activeScenarioId: scenarioId, headquarters: [], divisions: [], operationalLines: [] };
  assert.deepEqual(mergeRoster({ ...state, activeScenarioId: "hoi4_1939" }, pack), {});
  const germany = { ...state, ...mergeRoster(state, pack, "GER") };
  assert.equal(germany.divisions.length, 30);
  const other = { ...pack, dlcProfile: EXPANDED_ROSTER };
  assert.deepEqual(mergeRoster(germany, other, "FRA"), {});
  const expanded = { ...state, ...mergeRoster(state, other, "FRA") };
  const restored = FileManager.normalizeImportedProjectData(FileManager.buildProjectPayload(expanded));
  assert.equal(importedRosterProfile({ ...state, ...restored, activeScenarioId: scenarioId }), EXPANDED_ROSTER);
  assert.deepEqual(mergeRoster(expanded, pack), {});
  const selected = germany.divisions[0];
  const edited = { ...germany, ...changeDivisions(germany, [selected.id], { label: "Custom name", anchor: pos(-1) }) };
  const all = { ...edited, ...mergeRoster(edited, pack) };
  assert.equal(all.divisions.length, data.divisions.length);
  assert.deepEqual(all.divisions[0], edited.divisions[0]);
  assert.equal(all.headquarters.length, data.headquarters.length);
  assert.deepEqual(mergeRoster(all, pack), {});
  assert.deepEqual(mergeRoster(all, pack, "GER"), {});
  const search = (q, kind) => filteredUnits(all.divisions, indexForces(all), q, kind, "", row => row.id === selected.id ? "Location" : "");
  assert.equal(search("location", "all")[0].id, selected.id);
  const midway = search("中途岛", "reserve");
  assert.ok(midway.length);
  assert.deepEqual(search("Midway Island", "reserve"), midway);
  assert.equal(sourceRegionLabel(midway[0].origin, "zh"), "中途岛");
  assert.equal(sourceRegionLabel(midway[0].origin, "en"), "Midway Island");
  assert.equal(sourceRegionLabel({ region: { en: "Madeira" } }, "zh"), "Madeira");
  assert.ok(search("", "reserve").every(row => !row.anchor));
});
