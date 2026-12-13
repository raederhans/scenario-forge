import {
  buildStrategicOperationVisual,
  getOperationalLinePreset,
  normalizeOperationGraphicStylePreset,
  normalizeOperationGraphicStroke,
  normalizeOperationGraphicWidth,
  normalizeOperationGraphicOpacity,
  getOperationGraphicPreset,
  getOperationGraphicEditorMidpoints,
  STRATEGIC_INK, STRATEGIC_PAPER, STRATEGIC_BRASS,
} from "./operation_graphic_geometry.js";
import { editableFrontSection } from "../divisions/model.js";

export function renderStrategicFigure(groups, className, getVisual) {
  const figure = groups.selectAll("g.strategic-figure")
    .data(datum => {
      const visual = getVisual(datum);
      return visual ? [visual] : [];
    })
    .join("g")
    .attr("class", "strategic-figure")
    .attr("opacity", visual => visual.opacity)
    .attr("pointer-events", "none");
  figure.selectAll("path.strategic-figure-piece")
    .data(visual => visual.art, entry => entry.key)
    .join("path")
    .attr("class", entry => `strategic-figure-piece ${className}-${entry.key}`)
    .attr("d", entry => entry.d)
    .attr("fill", entry => entry.fill)
    .attr("stroke", entry => entry.stroke)
    .attr("stroke-width", entry => entry.width)
    .attr("stroke-dasharray", entry => entry.dash || null)
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("paint-order", "stroke fill")
    .attr("opacity", entry => entry.opacity)
    .attr("pointer-events", "none");
}

// Owns the operation-graphic editor preview and keyed SVG handles.
// Persistent state changes stay with the host and strategic runtime effects.
export function createOperationGraphicsEditorRenderOwner(runtimeState, {
  rendererSurfaceHost,
  ensureOperationGraphicsEditorState,
  getOperationGraphicById,
  getOperationalLineById,
  projectOperationSegments,
  getProjectedPoint,
  getStrategicOverlayRuntimeOwner,
  getMapLonLatFromEvent,
}) {
  function getOperationGraphicEditorModel() {
    ensureOperationGraphicsEditorState();
    const lineEditor = runtimeState.operationalLineEditor;
    const isLine = lineEditor?.active || (!runtimeState.operationGraphicsEditor.active && !!lineEditor?.selectedId);
    const editor = isLine ? lineEditor : runtimeState.operationGraphicsEditor;
    const forces = runtimeState.divisionEditor;
    if (forces?.active && !editor.active) {
      const editing = isLine ? forces.editingFront && forces.frontId === editor.selectedId
        : forces.editingPlan && forces.planId === editor.selectedId;
      if (!editing || forces.selectionShape || forces.borderPicking || runtimeState.mapPointPicker?.active) return null;
    }
    const visibility = isLine ? "showOperationalLines" : "showOperationGraphics";
    if (runtimeState.annotationView?.[visibility] === false) return null;
    const entity = editor.active ? editor : (isLine ? getOperationalLineById : getOperationGraphicById)(editor.selectedId);
    if (!entity) return null;
    const section = isLine && !editor.active ? editableFrontSection(entity, forces) : 0;
    const preset = isLine ? getOperationalLinePreset : getOperationGraphicPreset;
    const style = isLine ? entity.stylePreset || entity.kind : normalizeOperationGraphicStylePreset(entity.stylePreset, entity.kind);
    return {
      mode: editor.active ? "draw" : "edit",
      collection: isLine ? "operationalLines" : "operationGraphics",
      points: section ? entity.additionalPaths[section - 1] : entity.points,
      kind: entity.kind,
      flipped: entity.flipped,
      geometryPreset: preset(entity.kind),
      stylePreset: preset(style),
      stroke: normalizeOperationGraphicStroke(entity.stroke),
      width: normalizeOperationGraphicWidth(entity.width),
      opacity: normalizeOperationGraphicOpacity(entity.opacity),
      selectedVertexIndex: editor.active ? -1 : editor.selectedVertexIndex,
    };
  }

  function syncInteractionLayerPointerEvents(editable) {
    const blocking = editable && !runtimeState.divisionEditor?.active && !runtimeState.mapPointPicker?.active;
    rendererSurfaceHost.getInteractionRect()?.style("pointer-events", blocking ? "none" : "all").lower();
  }

  function renderOperationGraphicsEditorOverlay() {
    const group = rendererSurfaceHost.getOperationGraphicsEditorGroup();
    if (!group) return;
    group.attr("data-strategic-transient", "");
    const editorModel = getOperationGraphicEditorModel();
    const points = Array.isArray(editorModel?.points) ? editorModel.points : [];
    const isDrawing = editorModel?.mode === "draw";
    if (!editorModel || points.length === 0) {
      group.selectAll("*").remove();
      group.attr("aria-hidden", "true");
      syncInteractionLayerPointerEvents(false);
      return;
    }
    const { collection, geometryPreset, stylePreset } = editorModel;
    const zoom = runtimeState.zoomTransform?.k || 1;
    const preview = isDrawing ? buildStrategicOperationVisual(editorModel, {
      kind: editorModel.kind, geometryPreset, stylePreset, zoom, d3: globalThis.d3,
      projectSegments: projectOperationSegments, projectPoint: getProjectedPoint, draft: true,
    }) : null;
    renderStrategicFigure(group, "operation-graphics-editor", () => preview);

    const pointSelection = rendererSurfaceHost.getOperationGraphicsEditorGroup()
      .selectAll("circle.operation-graphics-editor-point")
      .data(points.map((coord, index) => ({ coord, index, collection, id: `${collection}-${editorModel.mode}-${index}` })), (d) => d.id);

    const pointEnter = pointSelection
      .enter()
      .append("circle")
      .attr("class", "operation-graphics-editor-point")
      .attr("role", "presentation")
      .attr("aria-hidden", "true");

    pointEnter.merge(pointSelection)
      .attr("r", 4.2 / zoom)
      .attr("cx", (d) => getProjectedPoint(d.coord)?.[0] ?? -9999)
      .attr("cy", (d) => getProjectedPoint(d.coord)?.[1] ?? -9999)
      .attr("fill", (_d, index) => index === editorModel.selectedVertexIndex ? STRATEGIC_BRASS : STRATEGIC_PAPER)
      .attr("stroke", STRATEGIC_INK)
      .attr("stroke-width", (_d, index) => (index === editorModel.selectedVertexIndex ? 2 : 1.3) / zoom)
      .attr("pointer-events", isDrawing ? "none" : "all")
      .style("cursor", isDrawing ? "default" : "grab");

    pointSelection.exit().remove();

    if (!isDrawing && globalThis.d3?.drag) {
      if (!renderOperationGraphicsEditorOverlay.pointDragBehavior) {
        let activePointer = null;
        renderOperationGraphicsEditorOverlay.pointDragBehavior = globalThis.d3.drag()
          .on("start", function onStart(event, datum) {
            event?.sourceEvent?.stopPropagation?.();
            if (activePointer !== null || !getStrategicOverlayRuntimeOwner().beginOperationGraphicVertexDrag(datum.index, datum.collection)) return;
            activePointer = event.identifier;
            globalThis.d3.select(this).style("cursor", "grabbing");
          })
          .on("drag", function onDrag(event, datum) {
            if (activePointer !== event.identifier) return;
            const source = event.sourceEvent || event;
            const pointer = source.changedTouches
              ? Array.from(source.changedTouches).find(touch => touch.identifier === event.identifier) : source;
            if (!pointer) return;
            const coord = getMapLonLatFromEvent(pointer);
            getStrategicOverlayRuntimeOwner().moveOperationGraphicVertexDrag(datum.index, coord, datum.collection);
          })
          .on("end", function onEnd(event, datum) {
            if (activePointer !== event.identifier) return;
            activePointer = null;
            globalThis.d3.select(this).style("cursor", "grab");
            getStrategicOverlayRuntimeOwner().finishOperationGraphicVertexDrag(datum.index, datum.collection);
          });
      }
      pointEnter.merge(pointSelection)
        .on("click", (event, datum) => {
          event.stopPropagation();
          getStrategicOverlayRuntimeOwner().selectVertex(collection, datum.index);
        })
        .call(renderOperationGraphicsEditorOverlay.pointDragBehavior);
    }

    const midpointData = !isDrawing
      ? getOperationGraphicEditorMidpoints(points, { closed: !!geometryPreset.closed && points.length >= 3 })
      : [];
    const midpointSelection = rendererSurfaceHost.getOperationGraphicsEditorGroup()
      .selectAll("circle.operation-graphics-editor-midpoint")
      .data(midpointData, (d) => d.id);

    midpointSelection
      .enter()
      .append("circle")
      .attr("class", "operation-graphics-editor-midpoint")
      .attr("role", "presentation")
      .attr("aria-hidden", "true")
      .merge(midpointSelection)
      .attr("r", 10 / zoom)
      .attr("cx", (d) => getProjectedPoint(d.coord)?.[0] ?? -9999)
      .attr("cy", (d) => getProjectedPoint(d.coord)?.[1] ?? -9999)
      .attr("fill", editorModel.stroke || stylePreset.stroke)
      .attr("opacity", 0.001)
      .attr("stroke", "none")
      .attr("stroke-width", 0)
      .attr("pointer-events", "all")
      .style("cursor", "copy")
      .on("pointerdown", function onPointerDown(event, datum) {
        this.dataset.skipMidpointClick = "true";
        event.stopPropagation();
        event.preventDefault?.();
        getStrategicOverlayRuntimeOwner().insertOperationGraphicVertex(datum.insertIndex, datum.coord, collection);
      })
      .on("click", function onClick(event, datum) {
        if (this.dataset.skipMidpointClick === "true") {
          this.dataset.skipMidpointClick = "false";
          return;
        }
        event.stopPropagation();
        getStrategicOverlayRuntimeOwner().insertOperationGraphicVertex(datum.insertIndex, datum.coord, collection);
      });

    const midpointVisualSelection = rendererSurfaceHost.getOperationGraphicsEditorGroup()
      .selectAll("circle.operation-graphics-editor-midpoint-visual")
      .data(midpointData, (d) => d.id);

    midpointVisualSelection
      .enter()
      .append("circle")
      .attr("class", "operation-graphics-editor-midpoint-visual")
      .attr("role", "presentation")
      .attr("aria-hidden", "true")
      .merge(midpointVisualSelection)
      .attr("r", 4.6 / zoom)
      .attr("cx", (d) => getProjectedPoint(d.coord)?.[0] ?? -9999)
      .attr("cy", (d) => getProjectedPoint(d.coord)?.[1] ?? -9999)
      .attr("fill", editorModel.stroke || stylePreset.stroke)
      .attr("opacity", 0.72)
      .attr("stroke", STRATEGIC_PAPER)
      .attr("stroke-width", 1 / zoom)
      .attr("pointer-events", "none");

    rendererSurfaceHost.getOperationGraphicsEditorGroup().selectAll("circle.operation-graphics-editor-point").raise();

    midpointSelection.exit().remove();
    midpointVisualSelection.exit().remove();
    rendererSurfaceHost.getOperationGraphicsEditorGroup().attr("aria-hidden", "false");
    syncInteractionLayerPointerEvents(!isDrawing);
  }

  return Object.freeze({ renderOperationGraphicsEditorOverlay });
}
