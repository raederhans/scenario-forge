import {
  createOperationLineGeometry,
  getOperationalLinePreset,
  normalizeOperationGraphicStylePreset,
  normalizeOperationGraphicStroke,
  normalizeOperationGraphicWidth,
  normalizeOperationGraphicOpacity,
  getOperationGraphicPreset,
  getOperationGraphicEditorMidpoints,
} from "./operation_graphic_geometry.js";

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
    const visibility = isLine ? "showOperationalLines" : "showOperationGraphics";
    if (runtimeState.annotationView?.[visibility] === false) return null;
    const entity = editor.active ? editor : (isLine ? getOperationalLineById : getOperationGraphicById)(editor.selectedId);
    if (!entity) return null;
    const preset = isLine ? getOperationalLinePreset : getOperationGraphicPreset;
    const style = isLine ? entity.stylePreset || entity.kind : normalizeOperationGraphicStylePreset(entity.stylePreset, entity.kind);
    return {
      mode: editor.active ? "draw" : "edit",
      collection: isLine ? "operationalLines" : "operationGraphics",
      points: entity.points,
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
    rendererSurfaceHost.getInteractionRect()?.style("pointer-events", editable ? "none" : "all").lower();
  }

  function renderOperationGraphicsEditorOverlay() {
    if (!rendererSurfaceHost.getOperationGraphicsEditorGroup()) return;
    const editorModel = getOperationGraphicEditorModel();
    const points = Array.isArray(editorModel?.points) ? editorModel.points : [];
    const isDrawing = editorModel?.mode === "draw";
    if (!editorModel || points.length === 0) {
      rendererSurfaceHost.getOperationGraphicsEditorGroup().selectAll("*").remove();
      rendererSurfaceHost.getOperationGraphicsEditorGroup().attr("aria-hidden", "true");
      syncInteractionLayerPointerEvents(false);
      return;
    }
    const { collection, geometryPreset, stylePreset } = editorModel;
    const closed = !!geometryPreset.closed && points.length >= 3;
    const width = editorModel.width || stylePreset.width;
    const zoom = runtimeState.zoomTransform?.k || 1;
    const segments = isDrawing ? projectOperationSegments(points, { closed }) : [];
    const geometry = createOperationLineGeometry(segments, globalThis.d3, {
      kind: editorModel.kind, flipped: editorModel.flipped, width, zoom, closed, curved: stylePreset.curved !== false,
    });
    const previewData = geometry.path ? [{ id: "preview" }] : [];
    rendererSurfaceHost.getOperationGraphicsEditorGroup().selectAll("path.operation-graphics-editor-casing")
      .data(collection === "operationalLines" && !geometry.ribbon ? previewData : [])
      .join("path").lower().attr("class", "operation-graphics-editor-casing")
      .attr("d", geometry.path).attr("fill", "none").attr("stroke", "#f8f4e9")
      .attr("stroke-width", (width + 2) / zoom).attr("stroke-linecap", "round").attr("stroke-linejoin", "round")
      .attr("opacity", editorModel.opacity).attr("pointer-events", "none");
    const pathSelection = rendererSurfaceHost.getOperationGraphicsEditorGroup()
      .selectAll("path.operation-graphics-editor-path")
      .data(previewData, (d) => d.id);

    pathSelection
      .enter()
      .append("path")
      .attr("class", "operation-graphics-editor-path")
      .attr("role", "presentation")
      .attr("aria-hidden", "true")
      .attr("pointer-events", "none")
      .merge(pathSelection)
      .attr("d", geometry.ribbon ? geometry.decoration : geometry.path)
      .attr("fill", geometry.ribbon ? (editorModel.stroke || stylePreset.stroke) : closed ? "rgba(59, 130, 246, 0.08)" : "none")
      .attr("stroke", geometry.ribbon ? "#f8f4e9" : editorModel.stroke || stylePreset.stroke)
      .attr("stroke-width", (geometry.ribbon ? 2 : width) / zoom)
      .attr("paint-order", geometry.ribbon ? "stroke fill" : null)
      .attr("stroke-linecap", "round")
      .attr("stroke-linejoin", "round")
      .attr("stroke-dasharray", stylePreset.dasharray?.split(" ").map(n => n / zoom).join(" ") || null)
      .attr("marker-end", stylePreset.markerEnd)
      .attr("opacity", editorModel.opacity);

    pathSelection.exit().remove();
    rendererSurfaceHost.getOperationGraphicsEditorGroup().selectAll("path.operation-graphics-editor-decoration")
      .data(!geometry.ribbon && geometry.decoration ? [geometry.decoration] : [])
      .join("path").attr("class", "operation-graphics-editor-decoration")
      .attr("d", d => d).attr("fill", editorModel.stroke || stylePreset.stroke)
      .attr("opacity", editorModel.opacity).attr("pointer-events", "none");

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
      .attr("fill", (_d, index) => (index === editorModel.selectedVertexIndex ? "#0f172a" : "#ffffff"))
      .attr("stroke", editorModel.stroke || stylePreset.stroke)
      .attr("stroke-width", (_d, index) => (index === editorModel.selectedVertexIndex ? 2 : 1.3) / zoom)
      .attr("pointer-events", isDrawing ? "none" : "all")
      .style("cursor", isDrawing ? "default" : "grab");

    pointSelection.exit().remove();

    if (!isDrawing && globalThis.d3?.drag) {
      if (!renderOperationGraphicsEditorOverlay.pointDragBehavior) {
        renderOperationGraphicsEditorOverlay.pointDragBehavior = globalThis.d3.drag()
          .on("start", function onStart(event, datum) {
            event?.sourceEvent?.stopPropagation?.();
            getStrategicOverlayRuntimeOwner().beginOperationGraphicVertexDrag(datum.index, datum.collection);
            globalThis.d3.select(this).style("cursor", "grabbing");
          })
          .on("drag", function onDrag(event, datum) {
            const coord = getMapLonLatFromEvent(event?.sourceEvent || event);
            getStrategicOverlayRuntimeOwner().moveOperationGraphicVertexDrag(datum.index, coord, datum.collection);
          })
          .on("end", function onEnd(_event, datum) {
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
      .attr("stroke", "#ffffff")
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
