import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultDevState, resetDevTransientImportState } from "../js/core/state/dev_state.js";
import { changeDevSelection, readDevSelectionIds } from "../js/core/state/actions/dev_selection_actions.js";
import { captureProjectImportState, applyProjectImportPatch } from "../js/core/state/actions/project_import_actions.js";
import { createSpatialIndexRuntimeOwner } from "../js/core/renderer/spatial_index_runtime_owner.js";

const editable = feature => !feature.excluded && !feature.sea;
function fixture() {
  const features = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "x", excluded: true }, { id: "sea", sea: true }];
  return { ...createDefaultDevState(), landData: { features }, landIndex: new Map(features.map(f => [f.id, f])),
    devClipboardFallbackText: "saved", devSelectionOverlayDirty: false, isDirty: false, historyPast: [] };
}

test("display and editable snapshots are distinct, ordered and read-only", () => {
  const state = fixture();
  const raw = state.devSelectionOrder = Object.freeze([" b ", "x", "sea", "a", "", "b", "gone"]);
  Object.freeze(state);
  assert.deepEqual(readDevSelectionIds(state), ["b", "x", "sea", "a"]);
  assert.deepEqual(readDevSelectionIds(state, editable), ["b", "a"]);
  assert.equal(state.devSelectionOrder, raw);
  assert.equal(state.devSelectionFeatureIds.size, 0);
  assert.equal(state.devClipboardFallbackText, "saved");
  assert.equal(state.devSelectionOverlayDirty, false);
});

test("batch, limit, stale lookup, toggle, removal and clear have a single ordered source", () => {
  const state = fixture();
  state.devSelectionLimit = 2;
  const edit = (action, ids) => changeDevSelection(state, action, ids, editable);
  assert.deepEqual(edit("add", ["a", "a", "x", "sea", " b ", "c"]), { added: 2, changed: true, limitReached: 2 });
  assert.deepEqual(state.devSelectionOrder, ["a", "b"]);
  assert.equal(state.devClipboardFallbackText, "");
  assert.equal(state.devSelectionOverlayDirty, true);
  const order = state.devSelectionOrder;
  state.devSelectionFeatureIds = new Set(["c", "b"]);
  state.devSelectionOverlayDirty = false;
  assert.equal(edit("add", ["b"]).changed, false);
  assert.deepEqual([...state.devSelectionFeatureIds], order);
  assert.equal(state.devSelectionOrder, order);
  assert.equal(state.devSelectionOverlayDirty, false);
  edit("toggle", ["a"]);
  edit("toggle", ["c"]);
  assert.deepEqual(state.devSelectionOrder, ["b", "c"]);
  edit("remove-last");
  assert.deepEqual([...state.devSelectionFeatureIds], ["b"]);
  assert.equal(edit("clear").changed, true);
  assert.equal(edit("clear").changed, false);
  assert.deepEqual(state.devSelectionOrder, []);
  assert.equal(state.devSelectionFeatureIds.size, 0);
  assert.equal(state.isDirty, false);
  assert.deepEqual(state.historyPast, []);
});

test("reset and import rollback preserve the original selection objects", () => {
  const state = fixture();
  changeDevSelection(state, "add", ["b", "a"]);
  const snapshot = captureProjectImportState(state);
  resetDevTransientImportState(state);
  assert.deepEqual(state.devSelectionOrder, []);
  applyProjectImportPatch(state, snapshot);
  assert.equal(state.devSelectionOrder, snapshot.devSelectionOrder);
  assert.equal(state.devSelectionFeatureIds, snapshot.devSelectionFeatureIds);
  assert.deepEqual(readDevSelectionIds(state), ["b", "a"]);
});

test("only completed index updates prune missing IDs, without changing document history", async () => {
  const state = fixture();
  changeDevSelection(state, "add", ["a", "b", "c"]);
  let updates = 0;
  const owner = createSpatialIndexRuntimeOwner({ state, constants: { chunkedIndexBuildSliceSize: 1 },
    helpers: { getFeatureId: f => f.id, revalidateSelection: () => {
      if (changeDevSelection(state, "revalidate").changed) updates++;
    } } });
  state.landData = { features: [{ id: "c" }, { id: "a" }] };
  let yields = 0;
  await owner.buildIndexChunked({ yieldControl: async () => {
    if (++yields === 2) assert.deepEqual(state.devSelectionOrder, ["a", "b", "c"]);
  } });
  assert.equal(updates, 1);
  assert.deepEqual(state.devSelectionOrder, ["a", "c"]);
  state.landData = { features: [{ id: "other" }] };
  owner.reconcileRuntimePrimaryIndex();
  assert.equal(updates, 2);
  assert.deepEqual([...state.devSelectionFeatureIds], []);
  assert.deepEqual(state.historyPast, []);
  assert.equal(state.isDirty, false);
});
