import { state } from "../state.js";
import { normalizeHexColor } from "../color_hex_utils.js";
import { getLatestHistoryEntry, undoHistory, redoHistory } from "../history_manager.js";
import { applyTerritoryEdit, canEditTerritory } from "../territory_edit.js";
import { getGlobeParcelColor } from "./globe_brush_colors.js";
import { callRuntimeHook } from "../state/index.js";
import { setSelectedColorState } from "../state/actions/appearance_selection_actions.js";
import { pushRecentColorState } from "../state/actions/editor_input_actions.js";

// Pending colors are committed project edits awaiting a new world texture.
// Draft colors belong to a single pointer gesture and never enter history.
export function createGlobeBrush({ getSnapshot, ownEdits, onColors, onChange, onState }) {
  let tool = "", stroke, indexed, entries;
  const pending = new Map();
  const { activeScenarioId, sceneGeneration } = state;
  const current = () => activeScenarioId === state.activeScenarioId && sceneGeneration === state.sceneGeneration;
  const color = () => normalizeHexColor(state.selectedColor) || "#6684a0";
  function parcel(id) {
    const snapshot = getSnapshot();
    if (indexed !== snapshot.entries) {
      indexed = snapshot.entries;
      entries = new Map();
      for (let i = 0; i < snapshot.landCount; i++) {
        const entry = indexed[i];
        if (entry.selectable !== false) entries.set(entry.id, entry);
      }
    }
    return entries.get(id);
  }

  function choose(value) {
    const next = normalizeHexColor(value);
    if (!next) return;
    setSelectedColorState(state, next);
    callRuntimeHook(state, "updateSwatchUIFn");
    tool = "paint";
    onState();
  }

  function start(hit, { altKey } = {}) {
    if (!tool || !current() || state.bootBlocking || state.startupReadonly || state.scenarioApplyInFlight) return false;
    stroke = {
      mode: altKey ? "sample" : tool, color: color(), ids: new Set(), draft: new Map(pending),
    };
    move(hit);
    return true;
  }

  function move(hit) {
    if (!stroke) return;
    const id = hit?.id;
    if (stroke.mode === "sample") {
      stroke.sample = id ? getGlobeParcelColor(parcel(id)) : null;
      return;
    }
    if (!id || stroke.ids.has(id)) return;
    const entry = parcel(id);
    if (!entry || !canEditTerritory(id, entry.feature)) return;
    const reset = stroke.mode === "erase";
    const edited = Object.hasOwn(state.visualOverrides || {}, id);
    if (reset ? !edited : edited && state.onlyUnpainted) return;
    const value = reset ? getGlobeParcelColor(entry, { reset: true }) : stroke.color;
    if (!value || (edited && !reset && normalizeHexColor(state.visualOverrides[id]) === value)) return;
    stroke.ids.add(id);
    stroke.draft.set(id, value);
    onColors(stroke.draft);
  }

  function cancel() {
    if (!stroke) return;
    stroke = null;
    onColors(pending);
  }

  function committed(ids) {
    for (const id of ids) {
      const value = getGlobeParcelColor(parcel(id));
      if (value) pending.set(id, value);
    }
    onColors(pending);
    onChange();
    onState();
  }

  function end() {
    if (!stroke || !current()) return cancel();
    const done = stroke;
    stroke = null;
    if (done.mode === "sample") {
      if (done.sample) {
        const previous = tool;
        choose(done.sample);
        if (previous === "erase") useTool(previous);
      }
      return;
    }
    if (!done.ids.size) return;
    const result = applyTerritoryEdit(done.ids, {
      action: done.mode === "erase" ? "reset" : "paint", color: done.color, entries: getSnapshot().entries,
    });
    if (!result.changed) return onColors(pending);
    const entry = getLatestHistoryEntry();
    if (entry) ownEdits.add(entry);
    if (done.mode === "paint" && pushRecentColorState(state, done.color)) callRuntimeHook(state, "updateRecentUI");
    committed(result.featureIds);
  }

  function nextEntry(redo) {
    const entry = redo ? state.historyFuture?.at(-1) : getLatestHistoryEntry();
    return ownEdits.has(entry) ? entry : null;
  }

  function history(redo) {
    const entry = nextEntry(redo);
    if (!entry || stroke || !current()) return;
    if (redo ? redoHistory() : undoHistory()) committed(Object.keys(entry.before.visualOverrides));
  }

  function useTool(next) {
    cancel();
    tool = next;
    onState();
  }

  function baked() {
    pending.clear();
    indexed = entries = null;
    // A previous bake can finish during a new drag. Keep that gesture visible.
    if (stroke) {
      for (const id of stroke.draft.keys()) if (!stroke.ids.has(id)) stroke.draft.delete(id);
    }
    onColors(stroke?.draft || pending);
  }

  return {
    get tool() { return tool; }, get color() { return color(); },
    get canUndo() { return !!nextEntry(false); }, get canRedo() { return !!nextEntry(true); },
    useTool, choose, history, start, move, end, cancel, baked,
  };
}
