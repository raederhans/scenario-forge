import { normalizeOperationLabelSize } from "../operation_graphic_geometry.js";
import { editableFrontSection } from "../../divisions/model.js";
import { planSelection } from "../../divisions/plans.js";
// Operation graphic runtime mutations.
import {
  commitStrategicOverlayCollectionsState,
  patchStrategicOverlayEntityState,
  patchStrategicOverlayEditorState,
  setStrategicOverlayDirtyState,
} from "../../state/actions/strategic_overlay_actions.js";

export function createOperationGraphicsRuntimeDomain({
  state,
  defaultOperationGraphicKind,
  captureHistoryState,
  commitHistoryEntry,
  ensureOperationGraphicCounter,
  ensureOperationGraphicsEditorState,
  getMapLonLatFromEvent,
  getOperationGraphicById,
  getOperationGraphicMinPoints,
  getOperationalLineById,
  getOperationalLineMinPoints,
  ensureOperationalLineEditorState,
  renderOperationalLineVertices,
  markDirty,
  normalizeOperationGraphicOpacity,
  normalizeOperationGraphicStroke,
  normalizeOperationGraphicStylePreset,
  normalizeOperationGraphicWidth,
  renderNow,
  renderOperationGraphicsIfNeeded,
  showToast,
  t,
  updateStrategicOverlayUi,
}) {
  const vertexCollections = {
    operationGraphics: {
      editorKey: "operationGraphicsEditor",
      getById: getOperationGraphicById,
      ensureEditor: ensureOperationGraphicsEditorState,
      minPoints: getOperationGraphicMinPoints,
      historyLabel: "operation-graphic",
      render: () => renderOperationGraphicsIfNeeded({ force: true }),
    },
    operationalLines: {
      editorKey: "operationalLineEditor",
      getById: getOperationalLineById,
      ensureEditor: ensureOperationalLineEditorState,
      minPoints: getOperationalLineMinPoints,
      historyLabel: "operational-line",
      render: renderOperationalLineVertices,
    },
  };

  let vertexDragSession = null;

  function getEditableEntity(collection) {
    const tools = vertexCollections[collection];
    tools.ensureEditor();
    const entity = tools.getById(state[tools.editorKey].selectedId);
    const section = collection === "operationalLines" ? editableFrontSection(entity, state.divisionEditor) : 0;
    return section ? { ...entity, points: entity.additionalPaths[section - 1], editingSection: section } : entity;
  }

  function getVertexTarget(collection, vertexIndex) {
    const entity = getEditableEntity(collection);
    return Number.isInteger(vertexIndex) && Array.isArray(entity?.points?.[vertexIndex]) ? entity : null;
  }

  function appendOperationGraphicVertexFromEvent(event) {
    ensureOperationGraphicsEditorState();
    const coord = getMapLonLatFromEvent(event);
    if (!coord) return false;
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", { points: [...state.operationGraphicsEditor.points, coord] });
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    updateStrategicOverlayUi();
    renderOperationGraphicsIfNeeded({ force: true });
    return true;
  }

  function startOperationGraphicDraw({
    kind = defaultOperationGraphicKind,
    label = "",
    labelSize = 9,
    labelOnPath = false,
    opacity = 1,
    stroke = "",
    stylePreset = defaultOperationGraphicKind,
    width = 0,
  } = {}) {
    patchStrategicOverlayEditorState(state, "operationalLineEditor", { active: false, mode: "idle", selectedId: null, selectedVertexIndex: -1, points: [] });
    ensureOperationGraphicsEditorState();
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", {
      active: true,
      mode: "draw",
      points: [],
      kind: String(kind || defaultOperationGraphicKind),
      label: String(label || ""),
      labelSize: normalizeOperationLabelSize(labelSize),
      labelOnPath: labelOnPath === true,
      stylePreset: normalizeOperationGraphicStylePreset(stylePreset, kind),
      stroke: normalizeOperationGraphicStroke(stroke),
      width: normalizeOperationGraphicWidth(width),
      opacity: normalizeOperationGraphicOpacity(opacity),
      selectedId: null,
      selectedVertexIndex: -1,
    });
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    updateStrategicOverlayUi();
    renderNow();
  }

  function undoOperationGraphicVertex() {
    ensureOperationGraphicsEditorState();
    if (!state.operationGraphicsEditor.active || !state.operationGraphicsEditor.points.length) return;
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", { points: Array.from(state.operationGraphicsEditor.points).slice(0, -1) });
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    updateStrategicOverlayUi();
    renderNow();
  }

  function cancelOperationGraphicDraw() {
    ensureOperationGraphicsEditorState();
    if (state.divisionEditor?.planDraft) patchStrategicOverlayEditorState(state, "divisionEditor", { planDraft: null });
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", {
      active: false,
      mode: state.operationGraphicsEditor.selectedId ? "edit" : "idle",
      points: [],
      selectedVertexIndex: -1,
    });
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    updateStrategicOverlayUi();
    renderNow();
  }

  function finishOperationGraphicDraw() {
    ensureOperationGraphicsEditorState();
    const kind = String(state.operationGraphicsEditor.kind || defaultOperationGraphicKind);
    const minPoints = getOperationGraphicMinPoints(kind);
    const points = Array.isArray(state.operationGraphicsEditor.points) ? Array.from(state.operationGraphicsEditor.points) : [];
    if (!state.operationGraphicsEditor.active || points.length < minPoints) {
      cancelOperationGraphicDraw();
      return false;
    }
    ensureOperationGraphicCounter();
    const before = captureCollection("operationGraphics");
    const id = `opg_${state.operationGraphicsEditor.counter}`;
    const forcePlan = state.divisionEditor?.active && state.divisionEditor.planDraft;
    commitStrategicOverlayCollectionsState(state, {
      operationGraphics: [...Array.from(state.operationGraphics), {
        id,
        kind,
        label: String(state.operationGraphicsEditor.label || "").trim(),
        labelSize: normalizeOperationLabelSize(state.operationGraphicsEditor.labelSize),
        labelOnPath: state.operationGraphicsEditor.labelOnPath === true,
        points: [...points],
        ...(forcePlan ? { forcePlan } : {}),
        stylePreset: normalizeOperationGraphicStylePreset(state.operationGraphicsEditor.stylePreset, kind),
        stroke: normalizeOperationGraphicStroke(state.operationGraphicsEditor.stroke) || null,
        width: normalizeOperationGraphicWidth(state.operationGraphicsEditor.width),
        opacity: normalizeOperationGraphicOpacity(state.operationGraphicsEditor.opacity),
      }],
    });
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", {
      counter: state.operationGraphicsEditor.counter + 1,
      selectedId: id,
      active: false,
      mode: "edit",
      points: [...points],
      selectedVertexIndex: -1,
    });
    if (forcePlan) {
      patchStrategicOverlayEditorState(state, "divisionEditor", {
        ...planSelection(state, { id, forcePlan }), planDraft: null, editingPlan: false,
      });
      setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
    }
    commitHistoryEntry({
      kind: "finish-operation-graphic",
      before,
      after: captureCollection("operationGraphics"),
    });
    markDirty("finish-operation-graphic");
    updateStrategicOverlayUi();
    renderNow();
    return true;
  }

  function selectOperationGraphicById(id) {
    patchStrategicOverlayEditorState(state, "operationalLineEditor", { active: false, mode: "idle", selectedId: null, selectedVertexIndex: -1, points: [] });
    ensureOperationGraphicsEditorState();
    const selectedId = String(id || "").trim();
    const graphic = getOperationGraphicById(selectedId);
    const editorPatch = { selectedId: selectedId || null, selectedVertexIndex: -1 };
    if (graphic) {
      Object.assign(editorPatch, {
        kind: String(graphic.kind || defaultOperationGraphicKind),
        label: String(graphic.label || ""),
        labelSize: normalizeOperationLabelSize(graphic.labelSize),
        labelOnPath: graphic.labelOnPath === true,
        stylePreset: normalizeOperationGraphicStylePreset(graphic.stylePreset, graphic.kind),
        stroke: normalizeOperationGraphicStroke(graphic.stroke),
        width: normalizeOperationGraphicWidth(graphic.width),
        opacity: normalizeOperationGraphicOpacity(graphic.opacity),
        points: Array.isArray(graphic.points) ? [...graphic.points] : [],
        mode: "edit",
      });
    } else {
      Object.assign(editorPatch, { points: [], mode: "idle" });
    }
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", editorPatch);
    if (state.divisionEditor?.active) {
      patchStrategicOverlayEditorState(state, "divisionEditor", {
        ...planSelection(state, graphic), editingFront: false, editingPlan: false, planDraft: null,
      });
      setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
    }
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    updateStrategicOverlayUi();
    renderNow();
  }

  function deleteSelectedOperationGraphic() {
    ensureOperationGraphicsEditorState();
    const selectedId = String(state.operationGraphicsEditor.selectedId || "").trim();
    if (!selectedId) return false;
    const before = captureCollection("operationGraphics");
    const nextGraphics = (state.operationGraphics || []).filter((entry) => String(entry?.id || "") !== selectedId);
    if (nextGraphics.length === (state.operationGraphics || []).length) return false;
    commitStrategicOverlayCollectionsState(state, { operationGraphics: nextGraphics });
    if (state.divisionEditor?.planId === selectedId) {
      patchStrategicOverlayEditorState(state, "divisionEditor", { planId: "", editingPlan: false, planHighlightIds: [] });
      setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
    }
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", { selectedId: null, points: [], selectedVertexIndex: -1, mode: "idle" });
    commitHistoryEntry({
      kind: "delete-operation-graphic",
      before,
      after: captureCollection("operationGraphics"),
    });
    markDirty("delete-operation-graphic");
    updateStrategicOverlayUi();
    renderNow();
    return true;
  }

  function updateSelectedOperationGraphic(partial = {}) {
    ensureOperationGraphicsEditorState();
    const selectedId = String(state.operationGraphicsEditor.selectedId || "").trim();
    if (!selectedId) return false;
    const target = (state.operationGraphics || []).find((entry) => String(entry?.id || "") === selectedId);
    if (!target) return false;
    const nextKind = partial.kind ? String(partial.kind || defaultOperationGraphicKind) : String(target.kind || defaultOperationGraphicKind);
    if (partial.kind && Array.isArray(target.points) && target.points.length < getOperationGraphicMinPoints(nextKind)) {
      showToast(t("Add more vertices before switching this graphic to a closed style.", "ui"), {
        title: t("More points required", "ui"),
        tone: "warning",
      });
      return false;
    }
    const before = captureCollection("operationGraphics");
    const entityPatch = {};
    if (partial.kind) entityPatch.kind = nextKind;
    if (partial.label !== undefined) entityPatch.label = String(partial.label || "");
    if (partial.labelSize !== undefined) entityPatch.labelSize = normalizeOperationLabelSize(partial.labelSize);
    if (partial.flipped !== undefined) entityPatch.flipped = partial.flipped === true;
    if (partial.labelOnPath !== undefined) entityPatch.labelOnPath = partial.labelOnPath === true;
    if (partial.stylePreset !== undefined) {
      entityPatch.stylePreset = normalizeOperationGraphicStylePreset(partial.stylePreset, nextKind);
    }
    if (partial.stroke !== undefined) entityPatch.stroke = normalizeOperationGraphicStroke(partial.stroke) || null;
    if (partial.width !== undefined) entityPatch.width = normalizeOperationGraphicWidth(partial.width);
    if (partial.opacity !== undefined) entityPatch.opacity = normalizeOperationGraphicOpacity(partial.opacity);
    patchStrategicOverlayEntityState(state, "operationGraphics", selectedId, entityPatch);
    patchStrategicOverlayEditorState(state, "operationGraphicsEditor", {
      points: Array.isArray(target.points) ? [...target.points] : [],
      labelSize: entityPatch.labelSize ?? normalizeOperationLabelSize(target.labelSize),
      labelOnPath: entityPatch.labelOnPath ?? (target.labelOnPath === true),
    });
    setStrategicOverlayDirtyState(state, "operationGraphicsDirty", true);
    commitHistoryEntry({
      kind: "update-operation-graphic",
      before,
      after: captureCollection("operationGraphics"),
    });
    markDirty("update-operation-graphic");
    updateStrategicOverlayUi();
    renderNow();
    return true;
  }

  function selectVertex(collection, vertexIndex) {
    patchStrategicOverlayEditorState(state, vertexCollections[collection].editorKey, { selectedVertexIndex: vertexIndex });
    updateStrategicOverlayUi();
    vertexCollections[collection].render();
  }

  function setVertexPoints(collection, entity, points, selectedVertexIndex) {
    const section = entity.editingSection;
    const patch = section ? { additionalPaths: entity.additionalPaths.map((path, index) =>
      index === section - 1 ? points : path) } : { points };
    patchStrategicOverlayEntityState(state, collection, entity.id, patch);
    patchStrategicOverlayEditorState(state, vertexCollections[collection].editorKey, {
      ...(!section ? { points } : {}), selectedVertexIndex,
    });
    if (collection === "operationalLines" && entity.attachedCounterIds?.length) {
      setStrategicOverlayDirtyState(state, "unitCountersDirty", true);
    }
  }

  function captureCollection(collection) {
    return captureHistoryState({ strategicOverlay: [collection] });
  }

  function commitVertexChange(collection, action, before) {
    const kind = `${action}-${vertexCollections[collection].historyLabel}-vertex`;
    commitHistoryEntry({ kind, before, after: captureCollection(collection) });
    markDirty(kind);
    updateStrategicOverlayUi();
    vertexCollections[collection].render();
  }

  function deleteSelectedOperationGraphicVertex(collection = state.operationalLineEditor?.selectedId ? "operationalLines" : "operationGraphics") {
    const tools = vertexCollections[collection];
    const index = state[tools.editorKey]?.selectedVertexIndex;
    const entity = getVertexTarget(collection, index);
    if (!entity || entity.points.length <= tools.minPoints(entity.kind)) return false;
    const before = captureCollection(collection);
    const points = entity.points.slice();
    points.splice(index, 1);
    setVertexPoints(collection, entity, points, Math.min(index, points.length - 1));
    commitVertexChange(collection, "delete", before);
    return true;
  }

  function insertOperationGraphicVertex(insertIndex = -1, coord = null, collection = "operationGraphics") {
    const entity = getEditableEntity(collection);
    const index = Number(insertIndex);
    if (!Array.isArray(entity?.points) || !Number.isInteger(index) || index < 0 || index > entity.points.length) return false;
    if (!Array.isArray(coord) || coord.length < 2) return false;
    const point = [Number(coord[0]), Number(coord[1])];
    if (!point.every(Number.isFinite)) return false;
    const before = captureCollection(collection);
    const points = entity.points.slice();
    points.splice(index, 0, point);
    setVertexPoints(collection, entity, points, index);
    commitVertexChange(collection, "insert", before);
    return true;
  }

  function beginOperationGraphicVertexDrag(vertexIndex = -1, collection = "operationGraphics") {
    if (vertexDragSession) finishOperationGraphicVertexDrag(vertexDragSession.index, vertexDragSession.collection);
    const index = Number(vertexIndex);
    const entity = getVertexTarget(collection, index);
    if (!entity) {
      vertexDragSession = null;
      return false;
    }
    vertexDragSession = { collection, id: entity.id, index, section: entity.editingSection, live: state[collection],
      before: captureCollection(collection), moved: false };
    selectVertex(collection, index);
    return true;
  }

  function getDragTarget(collection, index) {
    if (vertexDragSession?.collection !== collection || vertexDragSession.index !== index
      || vertexDragSession.live !== state[collection]) return null;
    const entity = getVertexTarget(collection, index);
    return entity?.id === vertexDragSession.id && entity.editingSection === vertexDragSession.section ? entity : null;
  }

  function moveOperationGraphicVertexDrag(vertexIndex = -1, coord = null, collection = "operationGraphics") {
    const index = Number(vertexIndex);
    const entity = getDragTarget(collection, index);
    if (!entity || !Array.isArray(coord) || coord.length < 2) return false;
    const point = [Number(coord[0]), Number(coord[1])];
    if (!point.every(Number.isFinite)) return false;
    const points = entity.points.slice();
    points[index] = point;
    setVertexPoints(collection, entity, points, index);
    vertexDragSession.moved = true;
    vertexDragSession.live = state[collection];
    vertexCollections[collection].render();
    return true;
  }

  function finishOperationGraphicVertexDrag(vertexIndex = -1, collection = "operationGraphics") {
    const session = vertexDragSession;
    if (!session || session.collection !== collection || session.index !== Number(vertexIndex)) return false;
    vertexDragSession = null;
    // A section or selection change stops further movement but the last point
    // was already drawn into this collection. A replaced project must not inherit it.
    if (!session.moved || session.live !== state[collection]) return false;
    commitVertexChange(collection, "move", session.before);
    return true;
  }

  return {
    finishPendingVertexDrag() {
      if (vertexDragSession) finishOperationGraphicVertexDrag(vertexDragSession.index, vertexDragSession.collection);
    },
    appendOperationGraphicVertexFromEvent,
    beginOperationGraphicVertexDrag,
    cancelOperationGraphicDraw,
    deleteSelectedOperationGraphic,
    deleteSelectedOperationGraphicVertex,
    finishOperationGraphicDraw,
    finishOperationGraphicVertexDrag,
    insertOperationGraphicVertex,
    moveOperationGraphicVertexDrag,
    selectOperationGraphicById,
    selectVertex,
    startOperationGraphicDraw,
    undoOperationGraphicVertex,
    updateSelectedOperationGraphic,
  };
}
