import { state } from "../state.js";
import { callRuntimeHook } from "../state/index.js";
import {
  commitStrategicOverlayCollectionsState, patchStrategicOverlayEditorState, setStrategicOverlayDirtyState,
} from "../state/actions/strategic_overlay_actions.js";
import { captureHistoryState, pushHistoryEntry } from "../history_manager.js";
import { markDirty } from "../dirty_state.js";
import { requestRender } from "../render_boundary.js";
import { applyStationChanges, editHeadquarters, indexForces } from "./model.js";
import { stationKey } from "./orders.js";
import { planDivisionMove } from "./movement.js";
import { removeDanglingPlanLinks } from "./plans.js";

function refresh() {
  setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
  callRuntimeHook(state, "updateStrategicOverlayUIFn", { scopes: ["divisions"] });
  requestRender("division-editor");
}

export function setDivisionEditor(patch) {
  const switchingFront = Object.hasOwn(patch, "frontId") && state.divisionEditor.frontId !== patch.frontId;
  const switchingNation = Object.hasOwn(patch, "nationTag") && state.divisionEditor.nationTag !== patch.nationTag;
  patchStrategicOverlayEditorState(state, "divisionEditor", {
    preview: null, ...(switchingFront ? { frontSection: 0 } : {}),
    ...(Object.hasOwn(patch, "selectedHqId") ? { inspectingHq: false } : {}),
    ...(switchingNation ? { frontId: "", planId: "", planHighlightIds: [], frontSection: 0, editingFront: false } : {}),
    ...patch,
  });
  refresh();
}

export function commitForces(kind, patch, selection = null) {
  patch = removeDanglingPlanLinks(state, patch);
  const strategicOverlay = Object.keys(patch);
  if (!strategicOverlay.length || state.startupReadonly || state.scenarioApplyInFlight) return false;
  const snapshot = () => captureHistoryState({ strategicOverlay });
  const before = snapshot();
  commitStrategicOverlayCollectionsState(state, patch);
  if (selection || state.divisionEditor.preview) {
    patchStrategicOverlayEditorState(state, "divisionEditor", { ...selection, preview: null });
  }
  pushHistoryEntry({ kind, before, after: snapshot() });
  markDirty(kind);
  refresh();
  return true;
}

export function selectDivision(unit, additive = false, stack = null, showStation = false) {
  const current = state.divisionEditor;
  const sameNation = current.nationTag === unit.nationTag;
  const selected = new Set(sameNation && additive ? current.selectedIds : []);
  if (selected.has(unit.id)) selected.delete(unit.id);
  else selected.add(unit.id);
  const key = stationKey(unit);
  const stackIds = stack || (key ? state.divisions.filter(row => stationKey(row) === key).map(row => row.id) : []);
  setDivisionEditor({
    selectedIds: [...selected], selectedHqId: "", nationTag: unit.nationTag,
    mapFilter: current.mapFilter ? unit.nationTag : "",
    frontId: unit.frontId || (sameNation ? current.frontId : ""),
    stackIds: stackIds.length > 1 ? stackIds : [],
    openStationId: showStation && stackIds.length > 1 ? unit.id : "",
  });
}

export function selectHeadquarters(hqId, includeMembers = false) {
  const index = indexForces(state);
  const hq = index.hqs.get(hqId);
  if (!hq) return;
  const members = index.members.get(hqId) || [];
  const shared = members[0]?.frontId;
  setDivisionEditor({
    nationTag: hq.nationTag, selectedHqId: hqId, inspectingHq: !includeMembers,
    selectedIds: includeMembers ? members.map(unit => unit.id) : [], stackIds: [],
    mapFilter: state.divisionEditor.mapFilter ? hq.nationTag : "",
    ...(shared && members.every(unit => unit.frontId === shared) ? { frontId: shared } : {}),
  });
}

export function moveHeadquarters(hqId, anchor) {
  if (anchor && (!anchor.featureId || !Number.isFinite(anchor.lon) || !Number.isFinite(anchor.lat))) return false;
  return commitForces("move-headquarters", editHeadquarters(state, { anchor }, hqId));
}

export function moveDivisions(ids, nationTag, point, options = {}) {
  const plan = options.plan || planDivisionMove(state, ids, nationTag, point, options);
  if (!plan || plan.invalid || !plan.moves?.size) return false;
  const patch = applyStationChanges(state.divisions, plan.moves);
  const anchor = plan.moves.values().next().value;
  const key = stationKey({ nationTag, anchor });
  const stackIds = (patch.divisions || []).filter(unit => stationKey(unit) === key).map(unit => unit.id);
  const oneSite = ids.every(id => stackIds.includes(id));
  return commitForces("move-divisions", patch, {
    nationTag, selectedIds: ids, selectedHqId: "", stackIds: oneSite && stackIds.length > 1 ? stackIds : [],
  });
}
