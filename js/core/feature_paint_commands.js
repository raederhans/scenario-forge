import { state } from "./state.js";
import { applyFeaturePaintBatchesState } from "./state/color_state.js";
import { captureHistoryState, pushHistoryEntry } from "./history_manager.js";
import { markDirty } from "./dirty_state.js";

// One completed feature edit. Brush strokes keep their existing deferred commit.
// Callers select targets and supply their existing color refresh/render effect.
export function commitFeaturePaint(batches, {
  kind,
  dirtyReason = kind,
  gesture = null,
  refresh,
  recordUnchanged = false,
}) {
  const doubleClick = gesture?.type === "double-click";
  const { featureIds, changed, before, after } = applyFeaturePaintBatchesState(state, batches, {
    // Only the leading parcel must survive a no-op for double-click undo.
    includeUnchangedId: doubleClick && gesture.leadingClickTimeStamp ? gesture.featureId : null,
  });
  if (!featureIds.length) return { featureIds, changed };
  if (changed && doubleClick && gesture.leadingClickTimeStamp && state.onlyUnpainted && !Object.hasOwn(before, gesture.featureId)) {
    const leading = captureHistoryState({ featureIds: [gesture.featureId] }).visualOverrides;
    Object.assign(before, leading);
    Object.assign(after, leading);
  }
  // Map/inspector clicks retain their existing feedback for unchanged edits;
  // bulk sidebar edits skip it, and neither path creates empty history entries.
  if (!recordUnchanged && !changed) return { featureIds, changed };

  // Keep the complete selection in the result, but avoid resolving colors,
  // labels and paths again for every already-matching parcel in a mixed fill.
  const refreshIds = changed > 0 && changed < featureIds.length
    ? featureIds.filter(id => before[id] !== after[id]) : featureIds;
  refresh(refreshIds);
  markDirty(dirtyReason);
  if (changed) pushHistoryEntry({
    kind,
    before: { visualOverrides: before },
    after: { visualOverrides: after },
    meta: { affectsSovereignty: false, ...(gesture ? { quickFillGesture: gesture } : {}) },
  });
  return { featureIds, changed };
}
