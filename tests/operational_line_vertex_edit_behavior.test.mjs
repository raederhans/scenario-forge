import test from "node:test";
import assert from "node:assert/strict";
import { state } from "../js/core/state.js";
import { captureHistoryState, pushHistoryEntry, undoHistory, redoHistory } from "../js/core/history_manager.js";
import { createStrategicOverlayRuntimeOwner } from "../js/core/renderer/strategic_overlay_runtime_owner.js";
import { getLineMidpointFromCoordinates } from "../js/core/renderer/operation_graphic_geometry.js";
import { createUnitCounterDisplayModel } from "../js/core/renderer/unit_counter_display_model.js";

test("operational line vertex edits preserve attachments and commit one undoable change each", t => {
  const previousDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });

  const original = [[0, 0], [4, 0]];
  state.operationalLines = [{ id: "defense", kind: "defensive_line", points: original, attachedCounterIds: ["unit"] }];
  state.unitCounters = [{ id: "unit", attachment: { kind: "operational-line", lineId: "defense" } }];
  state.operationGraphics = [{ id: "opg_1", points: [[1, 2], [2, 3]] }];
  const getOperationalLineById = id => state.operationalLines.find(line => line.id === id);
  const owner = createStrategicOverlayRuntimeOwner({ state, helpers: {
    captureHistoryState, commitHistoryEntry: pushHistoryEntry, getOperationalLineById,
    getOperationGraphicById: id => state.operationGraphics.find(graphic => graphic.id === id),
  } });
  const counters = createUnitCounterDisplayModel(state, { getOperationalLineById, getLineMidpointFromCoordinates });
  const points = () => getOperationalLineById("defense").points;
  owner.selectOperationGraphicById("opg_1");
  owner.selectOperationalLineById("defense");
  assert.equal(state.operationGraphicsEditor.selectedId, null);

  owner.beginOperationGraphicVertexDrag(1, "operationalLines");
  owner.moveOperationGraphicVertexDrag(1, [6, 0], "operationalLines");
  owner.moveOperationGraphicVertexDrag(1, [8, 0], "operationalLines");
  assert.deepEqual(counters.getUnitCounterRenderEntries()[0].anchor.coord, [4, 0]);
  assert.equal(state.historyPast.length, 0);
  owner.finishOperationGraphicVertexDrag(1, "operationalLines");
  assert.equal(state.historyPast.length, 1);
  const moved = [[0, 0], [8, 0]];
  assert.deepEqual(points(), moved);
  assert.deepEqual(Object.keys(state.historyPast[0].before), ["operationalLines"]);

  const inserted = [[0, 0], [4, 0], [8, 0]];
  owner.insertOperationGraphicVertex(1, [4, 0], "operationalLines");
  assert.deepEqual(points(), inserted);
  assert.equal(state.historyPast.length, 2);
  assert.equal(state.operationalLineEditor.selectedVertexIndex, 1);
  assert.equal(owner.deleteSelectedOperationGraphicVertex(), true);
  assert.deepEqual(points(), moved);
  assert.equal(owner.deleteSelectedOperationGraphicVertex(), false);
  assert.equal(state.historyPast.length, 3);

  for (const expected of [inserted, moved, original]) {
    assert.equal(undoHistory(), true);
    assert.deepEqual(points(), expected);
  }
  assert.deepEqual(counters.getUnitCounterRenderEntries()[0].anchor.coord, [2, 0]);
  for (const expected of [moved, inserted, moved]) {
    assert.equal(redoHistory(), true);
    assert.deepEqual(points(), expected);
  }
  assert.deepEqual(state.operationalLines[0].attachedCounterIds, ["unit"]);
  owner.selectOperationGraphicById("opg_1");
  assert.equal(state.operationalLineEditor.selectedId, null);
});
