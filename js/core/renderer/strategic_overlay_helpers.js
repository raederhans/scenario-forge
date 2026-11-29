import { createOperationLineGeometry } from "./operation_graphic_geometry.js";

// Strategic overlay leaf draw helpers owner for Wave 3 split.
export function createStrategicOverlayHelpersOwner({
  state,
  constants = {},
  helpers = {},
  groupGetters = {},
} = {}) {
  const {
    defaultUnitCounterBaseFill = "#f4f0e6",
    strategicLineLabelFont = '"IBM Plex Sans", "Segoe UI", sans-serif',
  } = constants;
  const {
    getStrategicOverlayRuntimeOwner,
    getMapLonLatFromEvent,
    getLandFeatureIdFromEvent,
    ensureOperationalLineEditorState,
    getOperationalLinePreset,
    projectOperationSegments,
    getOperationGraphicLabelAnchor,
    selectOperationalLineById,
    getOperationGraphicPreset,
    selectOperationGraphicById,
    renderOperationGraphicsEditorOverlay = () => {},
    ensureUnitCounterEditorState,
    getProjectedPoint,
    getUnitCounterRenderEntries,
    getUnitCounterCardModel,
    getUnitCounterRenderScale,
    getUnitCounterSlotOffset,
    compareUnitCounterRenderOrder,
    getUnitCounterNodeTransform,
    getUnitCounterIconPath,
    updateSpecialZonesPaths,
    renderSpecialZoneEditorOverlay,
    getEffectiveSpecialZonesFeatureCollection,
  } = helpers;

function renderStrategicDefs() {
  if (!groupGetters.getStrategicDefs?.()) return;
  const defs = [
    {
      id: "strategic-arrow-retreat",
      path: "M 10 5 L 2 2 L 3.4 5 L 2 8 z",
      fill: "#9a3412",
      stroke: "#f3dec6",
      strokeWidth: 0.45,
    },
    {
      id: "strategic-arrow-supply",
      path: "M 10 5 L 4 2.5 L 4 4.2 L 2 4.2 L 2 5.8 L 4 5.8 L 4 7.5 z",
      fill: "#475569",
      stroke: "#dbe2eb",
      strokeWidth: 0.5,
    },
    {
      id: "strategic-arrow-naval",
      path: "M 10 5 L 3 1.6 L 4 5 L 3 8.4 z",
      fill: "#1e3a8a",
      stroke: "#d8e6ff",
      strokeWidth: 0.45,
    },
  ];

  const selection = groupGetters.getStrategicDefs?.().selectAll("marker.strategic-marker").data(defs, (d) => d.id);
  const enter = selection
    .enter()
    .append("marker")
    .attr("class", "strategic-marker")
    .attr("markerUnits", "strokeWidth")
    .attr("orient", "auto")
    .attr("refX", 10)
    .attr("refY", 5)
    .attr("markerWidth", 11)
    .attr("markerHeight", 10)
    .attr("viewBox", "0 0 11 10");

  enter.append("path");
  enter.merge(selection)
    .attr("id", (d) => d.id)
    .select("path")
    .attr("d", (d) => d.path)
    .attr("fill", (d) => d.fill)
    .attr("stroke", (d) => d.stroke)
    .attr("stroke-width", (d) => d.strokeWidth);

  selection.exit().remove();
}

function bindUnitCounterOverlayInteractions() {
  if (!groupGetters.getUnitCountersGroup?.()) return;
  const merged = groupGetters.getUnitCountersGroup?.().selectAll("g.unit-counter");
  if (globalThis.d3?.drag) {
    if (!bindUnitCounterOverlayInteractions.dragBehavior) {
      bindUnitCounterOverlayInteractions.dragBehavior = globalThis.d3.drag()
        .on("start", function onStart(event, datum) {
          getStrategicOverlayRuntimeOwner().beginUnitCounterDrag(datum.counter);
          globalThis.d3.select(this).style("cursor", "grabbing");
        })
        .on("drag", function onDrag(event, datum) {
          const sourceEvent = event?.sourceEvent || event;
          const coord = getMapLonLatFromEvent(sourceEvent);
          if (!coord) return;
          if (!getStrategicOverlayRuntimeOwner().moveUnitCounterDrag(datum.counter, coord)) return;
          const projected = getProjectedPoint(coord);
          if (projected) {
            datum.projected = projected;
            this.setAttribute("transform", getUnitCounterNodeTransform(datum));
          }
        })
        .on("end", function onEnd(event, datum) {
          globalThis.d3.select(this).style("cursor", "grab");
          const featureId = getLandFeatureIdFromEvent(event?.sourceEvent || event, "unit-counter-drag-end");
          getStrategicOverlayRuntimeOwner().finishUnitCounterDrag(datum.counter, { featureId });
        });
    }
    merged.call(bindUnitCounterOverlayInteractions.dragBehavior);
  }

  merged.on("click", (_event, datum) => {
    getStrategicOverlayRuntimeOwner().selectUnitCounterFromRender(datum.counter);
  });
}

const labelFitCache = new WeakMap();

function createReadableLabelPath(points, curved) {
  const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
  let remaining = lengths.reduce((sum, length) => sum + length, 0) / 2;
  if (!remaining) return "";
  for (const [i, length] of lengths.entries()) {
    if (remaining <= length) {
      const dx = points[i + 1][0] - points[i][0];
      const dy = points[i + 1][1] - points[i][1];
      const reverse = Math.abs(dx) < length * 0.001 ? dy > 0 : dx < 0;
      const d3 = globalThis.d3;
      return d3.line().curve(curved ? d3.curveCatmullRom.alpha(0.5) : d3.curveLinear)(reverse ? [...points].reverse() : points);
    }
    remaining -= length;
  }
}

function renderOperationLabels(groups, isLine, zoom) {
  const candidates = [];
  const plates = [];
  groups.each(function (datum, index) {
    const entity = isLine ? datum.line : datum.graphic;
    const group = globalThis.d3.select(this);
    const label = group.select(isLine ? "g.operational-line-label" : "g.operation-graphic-label");
    const anchor = datum.labelAnchor;
    label.attr("display", entity.label && anchor ? null : "none")
      .attr("transform", `translate(${anchor?.[0] ?? -9999},${anchor?.[1] ?? -9999})`);
    const size = (entity.labelSize ?? 9) / zoom;
    const text = label.select("text")
      .attr("text-anchor", "middle").attr("dominant-baseline", "central")
      .attr("font-family", strategicLineLabelFont).attr("font-size", size)
      .attr("font-weight", isLine ? 700 : 600).attr("letter-spacing", isLine ? "0.05em" : "0.04em")
      .attr("fill", "#1f2937").attr("dy", null).attr("stroke", null).attr("stroke-width", null).attr("paint-order", null)
      .text(entity.label || "");
    const plate = label.select("rect").attr("display", null);
    const d = entity.label && entity.labelOnPath && !datum.geometryPreset?.closed
      ? createReadableLabelPath(datum.projectedPoints, (datum.geometryPreset ?? datum.stylePreset).curved !== false)
      : "";
    const paths = group.selectAll("path.operation-label-path").data(d ? [d] : []);
    paths.exit().remove();
    if (d) {
      const id = `${isLine ? "opl" : "opg"}-label-path-${String(entity.id).replace(/[^A-Za-z0-9_-]/g, "_")}-${index}`;
      const path = paths.enter().append("path").attr("class", "operation-label-path").merge(paths)
        .attr("id", id).attr("d", d).attr("fill", "none").attr("stroke", "none");
      candidates.push({ label, text, path, plate, id, entity, size, d, width: entity.width || datum.stylePreset.width });
    } else {
      plates.push({ text, plate });
    }
  });
  const fits = candidates.filter(({ text, path, plate, entity, size, d }) => {
    const node = text.node();
    let cached = labelFitCache.get(node);
    if (!cached || cached.text !== entity.label || cached.size !== size || cached.d !== d) {
      const textLength = node.getComputedTextLength?.();
      const pathLength = path.node().getTotalLength?.();
      const fits = textLength == null || pathLength == null || textLength <= pathLength;
      cached = { text: entity.label, size, d, fits };
      labelFitCache.set(node, cached);
    }
    if (!cached.fits) plates.push({ text, plate });
    return cached.fits;
  });
  for (const { text, plate } of plates) {
    const bbox = text.node().getBBox?.();
    const width = bbox ? bbox.width + (isLine ? 12 : 10) / zoom : (isLine ? 56 : 48) / zoom;
    const height = bbox ? bbox.height + 6 / zoom : 16 / zoom;
    plate.attr("x", -width / 2).attr("y", -height / 2).attr("width", width).attr("height", height)
      .attr("rx", 2 / zoom).attr("ry", 2 / zoom).attr("fill", isLine ? "rgba(248, 244, 233, 0.94)" : "rgba(248, 244, 233, 0.92)")
      .attr("stroke", "rgba(55, 65, 81, 0.55)").attr("stroke-width", 0.8 / zoom);
  }
  for (const { label, text, plate, id, entity, width } of fits) {
    label.attr("transform", null);
    plate.attr("display", "none");
    text.text("").attr("dy", (width / 2 + 2) / zoom).attr("stroke-width", 1 / zoom).attr("stroke", "#f8f4e9").attr("paint-order", "stroke")
      .append("textPath").attr("href", `#${id}`).attr("startOffset", "50%").text(entity.label);
  }
}

function getOperationRenderData(entity, kind, geometryPreset, stylePreset, zoom) {
  const closed = geometryPreset.closed === true;
  const segments = projectOperationSegments(entity.points, { closed });
  const width = entity.width > 0 ? entity.width : stylePreset.width;
  const geometry = createOperationLineGeometry(segments, globalThis.d3, {
    kind, width, zoom, closed, curved: geometryPreset.curved !== false, flipped: entity.flipped === true,
  });
  if (!geometry.path) return null;
  const labelPoints = closed && entity.label
    ? projectOperationSegments(entity.points).reduce((best, segment) => segment.length > best.length ? segment : best, [])
    : geometry.projectedPoints;
  return {
    ...geometry, geometryPreset, stylePreset, width,
    dasharray: stylePreset.dasharray?.split(" ").map(n => n / zoom).join(" "),
    opacity: entity.opacity ?? stylePreset.opacity,
    labelAnchor: getOperationGraphicLabelAnchor(labelPoints, { closed, zoom }),
  };
}

function renderOperationalLinesOverlay() {
  const operationalLinesGroup = groupGetters.getOperationalLinesGroup?.() || null;
  if (!operationalLinesGroup) return;
  const hidden = state.annotationView?.showOperationalLines === false;
  operationalLinesGroup.attr("display", hidden ? "none" : null);
  renderOperationGraphicsEditorOverlay();
  if (hidden) return;
  renderStrategicDefs();
  ensureOperationalLineEditorState();
  const lines = Array.isArray(state.operationalLines) ? state.operationalLines : [];
  const selectedId = String(state.operationalLineEditor?.selectedId || "");
  const zoom = state.zoomTransform?.k || 1;
  const rendered = lines
    .map((line) => {
      const stylePreset = getOperationalLinePreset(line.stylePreset || line.kind);
      const data = getOperationRenderData(line, line.kind || "frontline", stylePreset, stylePreset, zoom);
      return data && { line, ...data };
    })
    .filter(Boolean);

  const groups = operationalLinesGroup
    .selectAll("g.operational-line")
    .data(rendered, (d) => d.line.id);

  const groupEnter = groups.enter().append("g").attr("class", "operational-line");
  groupEnter.append("path").attr("class", "operational-line-casing");
  groupEnter.append("path").attr("class", "operational-line-path");
  groupEnter.append("path").attr("class", "operational-line-decoration").attr("pointer-events", "none");
  groupEnter.append("path").attr("class", "operational-line-hit");
  const labelEnter = groupEnter.append("g").attr("class", "operational-line-label");
  labelEnter.append("rect");
  labelEnter.append("text");

  const merged = groupEnter.merge(groups);
  merged.select("path.operational-line-casing")
    .attr("d", (d) => d.ribbon ? d.decoration : d.path)
    .attr("pointer-events", "none")
    .attr("fill", "none")
    .attr("stroke", (d) => d.line.id === selectedId ? "#ffffff" : "#f8f4e9")
    .attr("stroke-width", (d) => ((d.ribbon ? 0 : d.width) + (d.line.id === selectedId ? 3.6 : 2)) / zoom)
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("stroke-dasharray", (d) => d.dasharray)
    .attr("opacity", (d) => d.opacity);

  merged.select("path.operational-line-path")
    .attr("d", (d) => d.ribbon ? d.decoration : d.path)
    .attr("pointer-events", "none")
    .attr("fill", (d) => d.ribbon ? (d.line.stroke || d.stylePreset.stroke) : "none")
    .attr("stroke", (d) => d.line.stroke || d.stylePreset.stroke)
    .attr("stroke-width", (d) => d.ribbon ? 0 : (d.width + (d.line.id === selectedId ? 0.6 : 0)) / zoom)
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("stroke-dasharray", (d) => d.dasharray)
    .attr("opacity", (d) => d.opacity)
    .attr("marker-end", (d) => d.stylePreset.markerEnd || null);

  merged.select("path.operational-line-decoration")
    .attr("d", (d) => d.ribbon ? null : d.decoration)
    .attr("fill", (d) => d.line.stroke || d.stylePreset.stroke)
    .attr("opacity", (d) => d.opacity);

  merged.select("path.operational-line-hit")
    .attr("d", (d) => d.path)
    .attr("fill", "none")
    .attr("stroke", "transparent")
    .attr("stroke-width", (d) => Math.max(14, d.width + 8) / zoom)
    .attr("pointer-events", "stroke");

  renderOperationLabels(merged, true, zoom);

  merged.on("click", (event, datum) => {
    event.stopPropagation();
    selectOperationalLineById(datum.line.id);
  });

  groups.exit().remove();
  operationalLinesGroup.attr("aria-hidden", rendered.length ? "false" : "true");
}

function renderOperationGraphicsOverlay() {
  const operationGraphicsGroup = groupGetters.getOperationGraphicsGroup?.() || null;
  if (!operationGraphicsGroup) return;
  const hidden = state.annotationView?.showOperationGraphics === false;
  operationGraphicsGroup.attr("display", hidden ? "none" : null);
  if (hidden) {
    renderOperationGraphicsEditorOverlay();
    return;
  }
  renderStrategicDefs();
  const graphics = Array.isArray(state.operationGraphics) ? state.operationGraphics : [];
  const selectedId = String(state.operationGraphicsEditor?.selectedId || "");
  const zoom = state.zoomTransform?.k || 1;
  const rendered = graphics
    .map((graphic) => {
      const geometryPreset = getOperationGraphicPreset(graphic.kind);
      const stylePreset = getOperationGraphicPreset(graphic.stylePreset || graphic.kind);
      const data = getOperationRenderData(graphic, graphic.kind || "attack", geometryPreset, stylePreset, zoom);
      return data && { graphic, ...data };
    })
    .filter(Boolean);

  const groups = operationGraphicsGroup
    .selectAll("g.operation-graphic")
    .data(rendered, (d) => d.graphic.id);

  const groupEnter = groups.enter().append("g").attr("class", "operation-graphic");
  groupEnter.append("path").attr("class", "operation-graphic-casing");
  groupEnter.append("path").attr("class", "operation-graphic-path");
  groupEnter.append("path").attr("class", "operation-graphic-decoration").attr("pointer-events", "none");
  groupEnter.append("path").attr("class", "operation-graphic-hit");
  const labelEnter = groupEnter.append("g").attr("class", "operation-graphic-label");
  labelEnter.append("rect");
  labelEnter.append("text");

  const merged = groupEnter.merge(groups);
  merged.select("path.operation-graphic-casing")
    .attr("d", (d) => d.ribbon ? d.decoration : d.path)
    .attr("pointer-events", "none")
    .attr("fill", "none")
    .attr("stroke", (d) => d.graphic.id === selectedId ? "#ffffff" : d.ribbon ? "#f8f4e9" : "rgba(17, 24, 39, 0.45)")
    .attr("stroke-width", (d) => (d.ribbon ? (d.graphic.id === selectedId ? 3.6 : 2) : d.width + (d.graphic.id === selectedId ? 1.8 : 1.2)) / zoom)
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("stroke-dasharray", (d) => d.dasharray)
    .attr("opacity", (d) => d.ribbon ? d.opacity : d.opacity * (d.graphic.id === selectedId ? 0.95 : 0.68))
    .attr("marker-end", null);

  merged.select("path.operation-graphic-path")
    .attr("d", (d) => d.ribbon ? d.decoration : d.path)
    .attr("pointer-events", "none")
    .attr("fill", (d) => d.ribbon ? (d.graphic.stroke || d.stylePreset.stroke) : (d.geometryPreset.closed ? "rgba(15, 23, 42, 0.04)" : "none"))
    .attr("stroke", (d) => d.graphic.stroke || d.stylePreset.stroke)
    .attr("stroke-width", (d) => d.ribbon ? 0 : (d.width + (d.graphic.id === selectedId ? 0.4 : 0)) / zoom)
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round")
    .attr("stroke-dasharray", (d) => d.dasharray)
    .attr("opacity", (d) => d.opacity)
    .attr("marker-end", (d) => d.stylePreset.markerEnd || null);

  merged.select("path.operation-graphic-decoration")
    .attr("d", (d) => d.ribbon ? null : d.decoration)
    .attr("fill", (d) => d.graphic.stroke || d.stylePreset.stroke)
    .attr("opacity", (d) => d.opacity);

  merged.select("path.operation-graphic-hit")
    .attr("d", (d) => d.path)
    .attr("fill", "none")
    .attr("stroke", "transparent")
    .attr("stroke-width", (d) => Math.max(10, d.width + 7) / zoom)
    .attr("pointer-events", "stroke");

  renderOperationLabels(merged, false, zoom);

  merged.on("click", (event, datum) => {
    event.stopPropagation();
    selectOperationGraphicById(datum.graphic.id);
  });

  groups.exit().remove();
  operationGraphicsGroup.attr("aria-hidden", rendered.length ? "false" : "true");
  renderOperationGraphicsEditorOverlay();
}

function syncUnitCounterScalesDuringZoom() {
  const unitCountersGroup = groupGetters.getUnitCountersGroup?.() || null;
  if (!unitCountersGroup) return false;
  const rootNode = typeof unitCountersGroup.node === "function" ? unitCountersGroup.node() : null;
  if (!rootNode) return false;
  const zoomK = Math.max(0.1, Number(state.zoomTransform?.k || 1));
  if (!rootNode.children.length) {
    // Low zoom deliberately omits counters from the SVG join. Once they become
    // visible, scale syncing alone cannot create the first node.
    if (getUnitCounterRenderScale(null, zoomK).hidden) return false;
    return getUnitCounterRenderEntries().some(({ anchor }) => Boolean(getProjectedPoint(anchor?.coord)));
  }
  unitCountersGroup.selectAll("g.unit-counter").each(function (d) {
    if (!d || !d.model) return;
    const previousScaleModel = d.scaleModel && typeof d.scaleModel === "object" ? d.scaleModel : null;
    const sc = getUnitCounterRenderScale(d.model.metrics, zoomK);
    d.scaleModel = sc;
    const node = this;
    const wasHidden = !!previousScaleModel?.hidden;
    if (sc.hidden) {
      if (!wasHidden || node.getAttribute("display") !== "none") {
        node.setAttribute("display", "none");
      }
      return;
    }
    if (wasHidden || node.getAttribute("display") === "none") {
      node.setAttribute("display", "");
    }
    const localScaleChanged =
      !previousScaleModel
      || Number(previousScaleModel.localScale || 1) !== Number(sc.localScale || 1);
    if (localScaleChanged || wasHidden) {
      node.setAttribute("transform", getUnitCounterNodeTransform(d));
    }
    const nextOpacity = String(sc.opacity);
    if (
      !previousScaleModel
      || wasHidden
      || String(previousScaleModel.opacity) !== nextOpacity
      || node.getAttribute("opacity") !== nextOpacity
    ) {
      node.setAttribute("opacity", nextOpacity);
    }
  });
  return false;
}

function renderUnitCountersOverlay() {
  const unitCountersGroup = groupGetters.getUnitCountersGroup?.() || null;
  if (!unitCountersGroup) return;
  const hidden = state.annotationView?.showUnitCounters === false;
  unitCountersGroup.attr("display", hidden ? "none" : null);
  if (hidden) return;
  ensureUnitCounterEditorState();
  const selectedId = String(state.unitCounterEditor?.selectedId || "");
  const zoomK = Math.max(0.1, Number(state.zoomTransform?.k || 1));
  const entries = getUnitCounterRenderEntries()
    .map(({ counter, stackCount, slotIndex, anchor }) => {
      const projected = getProjectedPoint(anchor?.coord);
      if (!projected) return null;
      const model = getUnitCounterCardModel(counter, { stackCount });
      const scaleModel = getUnitCounterRenderScale(model.metrics, zoomK);
      if (scaleModel.hidden) return null;
      const slotOffset = getUnitCounterSlotOffset(slotIndex, stackCount, model.metrics);
      return {
        counter,
        projected,
        stackCount,
        slotIndex,
        slotOffset,
        model,
        scaleModel,
      };
    })
    .filter(Boolean)
    .sort((a, b) => compareUnitCounterRenderOrder(a.counter, b.counter));

  const groups = unitCountersGroup
    .selectAll("g.unit-counter")
    .data(entries, (d) => d.counter.id);

  const groupEnter = groups.enter().append("g").attr("class", "unit-counter").style("cursor", "grab");
  groupEnter.append("rect").attr("class", "unit-counter-stack-shadow is-back-2");
  groupEnter.append("rect").attr("class", "unit-counter-stack-shell is-back-2");
  groupEnter.append("rect").attr("class", "unit-counter-stack-strip is-back-2");
  groupEnter.append("rect").attr("class", "unit-counter-stack-shadow is-back-1");
  groupEnter.append("rect").attr("class", "unit-counter-stack-shell is-back-1");
  groupEnter.append("rect").attr("class", "unit-counter-stack-strip is-back-1");
  groupEnter.append("rect").attr("class", "unit-counter-shadow");
  groupEnter.append("rect").attr("class", "unit-counter-shell");
  groupEnter.append("rect").attr("class", "unit-counter-strip");
  groupEnter.append("rect").attr("class", "unit-counter-tag-pill");
  groupEnter.append("text").attr("class", "unit-counter-tag-text");
  groupEnter.append("rect").attr("class", "unit-counter-type-chip");
  groupEnter.append("text").attr("class", "unit-counter-type-text");
  groupEnter.append("image").attr("class", "unit-counter-milsymbol");
  groupEnter.append("path").attr("class", "unit-counter-icon");
  groupEnter.append("text").attr("class", "unit-counter-symbol");
  groupEnter.append("rect").attr("class", "unit-counter-org-track");
  groupEnter.append("rect").attr("class", "unit-counter-org-fill");
  groupEnter.append("rect").attr("class", "unit-counter-equip-track");
  groupEnter.append("rect").attr("class", "unit-counter-equip-fill");
  groupEnter.append("text").attr("class", "unit-counter-echelons");
  groupEnter.append("text").attr("class", "unit-counter-label");
  groupEnter.append("text").attr("class", "unit-counter-sublabel");
  groupEnter.append("circle").attr("class", "unit-counter-stack-badge");
  groupEnter.append("text").attr("class", "unit-counter-stack-text");

  const merged = groupEnter.merge(groups)
    .attr("transform", (d) => getUnitCounterNodeTransform(d))
    .attr("data-counter-id", (d) => d.counter.id)
    .attr("display", "")
    .attr("opacity", (d) => d.scaleModel.opacity)
    .attr("pointer-events", "all");

  const applyStackPlate = (selection, {
    plateIndex = 0,
    shadowClass = "rect.unit-counter-stack-shadow",
    shellClass = "rect.unit-counter-stack-shell",
    stripClass = "rect.unit-counter-stack-strip",
  } = {}) => {
    const offsetX = plateIndex === 1 ? -1.8 : -3.4;
    const offsetY = plateIndex === 1 ? -1.6 : -3.1;
    selection.select(shadowClass)
      .attr("display", "none")
      .attr("x", (d) => -d.model.metrics.width / 2 + offsetX)
      .attr("y", (d) => -d.model.metrics.height / 2 + offsetY)
      .attr("width", (d) => d.model.metrics.width)
      .attr("height", (d) => d.model.metrics.height)
      .attr("rx", 2)
      .attr("ry", 2)
      .attr("fill", "rgba(15, 23, 42, 0.18)")
      .attr("opacity", 0.38);

    selection.select(shellClass)
      .attr("display", "none")
      .attr("x", (d) => -d.model.metrics.width / 2 + offsetX)
      .attr("y", (d) => -d.model.metrics.height / 2 + offsetY)
      .attr("width", (d) => d.model.metrics.width)
      .attr("height", (d) => d.model.metrics.height)
      .attr("rx", 2)
      .attr("ry", 2)
      .attr("fill", defaultUnitCounterBaseFill)
      .attr("stroke", "rgba(31, 41, 55, 0.46)")
      .attr("stroke-width", 0.75);

    selection.select(stripClass)
      .attr("display", "none")
      .attr("x", (d) => -d.model.metrics.width / 2 + offsetX)
      .attr("y", (d) => -d.model.metrics.height / 2 + offsetY)
      .attr("width", (d) => Math.max(1.6, d.model.metrics.width * 0.12))
      .attr("height", (d) => d.model.metrics.height)
      .attr("fill", (d) => d.model.nation.color);
  };

  applyStackPlate(merged, {
    plateIndex: 1,
    shadowClass: "rect.unit-counter-stack-shadow.is-back-2",
    shellClass: "rect.unit-counter-stack-shell.is-back-2",
    stripClass: "rect.unit-counter-stack-strip.is-back-2",
  });
  applyStackPlate(merged, {
    plateIndex: 0,
    shadowClass: "rect.unit-counter-stack-shadow.is-back-1",
    shellClass: "rect.unit-counter-stack-shell.is-back-1",
    stripClass: "rect.unit-counter-stack-strip.is-back-1",
  });

  merged.select("rect.unit-counter-shadow")
    .attr("x", (d) => -d.model.metrics.width / 2)
    .attr("y", (d) => -d.model.metrics.height / 2)
    .attr("width", (d) => d.model.metrics.width)
    .attr("height", (d) => d.model.metrics.height)
    .attr("rx", 2)
    .attr("ry", 2)
    .attr("fill", "rgba(15, 23, 42, 0.22)")
    .attr("opacity", 0.44)
    .attr("transform", "translate(0.9, 0.9)");

  merged.select("rect.unit-counter-shell")
    .attr("x", (d) => -d.model.metrics.width / 2)
    .attr("y", (d) => -d.model.metrics.height / 2)
    .attr("width", (d) => d.model.metrics.width)
    .attr("height", (d) => d.model.metrics.height)
    .attr("rx", 2)
    .attr("ry", 2)
    .attr("fill", (d) => d.model.baseFillColor || defaultUnitCounterBaseFill)
    .attr("stroke", (d) => (d.counter.id === selectedId ? "#f5ecd7" : "rgba(31, 41, 55, 0.82)"))
    .attr("stroke-width", (d) => (d.counter.id === selectedId ? 1.3 : 0.9));

  merged.select("rect.unit-counter-strip")
    .attr("x", (d) => -d.model.metrics.width / 2)
    .attr("y", (d) => -d.model.metrics.height / 2)
    .attr("width", (d) => Math.max(1.6, d.model.metrics.width * 0.12))
    .attr("height", (d) => d.model.metrics.height)
    .attr("rx", 0)
    .attr("ry", 0)
    .attr("fill", (d) => d.model.nation.color);

  merged.select("rect.unit-counter-tag-pill")
    .attr("x", (d) => -d.model.metrics.width / 2 + Math.max(2.2, d.model.metrics.width * 0.14))
    .attr("y", (d) => -d.model.metrics.height / 2 + 2)
    .attr("width", (d) => Math.max(9, d.model.metrics.width * 0.32))
    .attr("height", 4.6)
    .attr("rx", 0.8)
    .attr("ry", 0.8)
    .attr("fill", (d) => d.model.nation.color);

  merged.select("text.unit-counter-tag-text")
    .attr("x", (d) => -d.model.metrics.width / 2 + Math.max(2.2, d.model.metrics.width * 0.14) + Math.max(9, d.model.metrics.width * 0.32) / 2)
    .attr("y", (d) => -d.model.metrics.height / 2 + 4.3)
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("font-family", strategicLineLabelFont)
    .attr("font-size", 3.2)
    .attr("font-weight", 700)
    .attr("letter-spacing", "0.03em")
    .attr("fill", "#f8fafc")
    .text((d) => d.model.nation.tag || "AUTO");

  merged.select("rect.unit-counter-type-chip")
    .attr("x", (d) => d.model.metrics.width / 2 - Math.max(10, d.model.metrics.width * 0.36) - 2)
    .attr("y", (d) => -d.model.metrics.height / 2 + 2)
    .attr("width", (d) => Math.max(10, d.model.metrics.width * 0.36))
    .attr("height", 4.6)
    .attr("rx", 0.8)
    .attr("ry", 0.8)
    .attr("fill", "rgba(226, 221, 208, 0.96)");

  merged.select("text.unit-counter-type-text")
    .attr("x", (d) => d.model.metrics.width / 2 - 2 - Math.max(10, d.model.metrics.width * 0.36) / 2)
    .attr("y", (d) => -d.model.metrics.height / 2 + 4.3)
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("font-family", strategicLineLabelFont)
    .attr("font-size", 3.2)
    .attr("font-weight", 700)
    .attr("letter-spacing", "0.03em")
    .attr("fill", "#111827")
    .text((d) => d.model.shortCode.slice(0, 3));

  merged.select("image.unit-counter-milsymbol")
    .attr("display", (d) => (d.model.renderer === "milstd" ? null : "none"))
    .attr("x", (d) => -(d.model.metrics.symbolBox / 2))
    .attr("y", (d) => -d.model.metrics.symbolBox / 2 + 1)
    .attr("width", (d) => d.model.metrics.symbolBox)
    .attr("height", (d) => d.model.metrics.symbolBox)
    .attr("preserveAspectRatio", "xMidYMid meet")
    .attr("href", (d) => d.model.symbolUri);

  merged.select("path.unit-counter-icon")
    .attr("display", (d) => (d.model.renderer === "game" ? null : "none"))
    .attr("d", (d) => getUnitCounterIconPath(d.model.iconId))
    .attr("transform", "translate(0, 1) scale(1)")
    .attr("fill", "none")
    .attr("stroke", "#0f172a")
    .attr("stroke-width", 0.95)
    .attr("stroke-linecap", "round")
    .attr("stroke-linejoin", "round");

  merged.select("text.unit-counter-symbol")
    .attr("display", (d) => {
      if (d.model.renderer === "milstd") {
        return d.model.symbolUri ? "none" : null;
      }
      return "none";
    })
    .attr("x", 0)
    .attr("y", 1)
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("font-family", "\"Roboto Condensed\", \"Segoe UI\", sans-serif")
    .attr("font-size", (d) => (d.model.renderer === "milstd" ? 5.6 : 6.6))
    .attr("font-weight", 700)
    .attr("fill", "#0f172a")
    .text((d) => d.model.shortCode.slice(0, 3));

  merged.select("rect.unit-counter-org-track")
    .attr("x", (d) => -d.model.metrics.width / 2 + Math.max(2.8, d.model.metrics.width * 0.15))
    .attr("y", (d) => d.model.metrics.height / 2 - 7.2)
    .attr("width", (d) => d.model.metrics.width * 0.64)
    .attr("height", 1.5)
    .attr("rx", 0.75)
    .attr("ry", 0.75)
    .attr("fill", "rgba(255, 255, 255, 0.64)")
    .attr("stroke", "rgba(15, 23, 42, 0.08)")
    .attr("stroke-width", 0.22);

  merged.select("rect.unit-counter-org-fill")
    .attr("x", (d) => -d.model.metrics.width / 2 + Math.max(2.8, d.model.metrics.width * 0.15))
    .attr("y", (d) => d.model.metrics.height / 2 - 7.2)
    .attr("width", (d) => (d.model.metrics.width * 0.64) * (d.model.organizationPct / 100))
    .attr("height", 1.5)
    .attr("rx", 0.75)
    .attr("ry", 0.75)
    .attr("fill", "rgba(34, 197, 94, 0.94)");

  merged.select("rect.unit-counter-equip-track")
    .attr("x", (d) => -d.model.metrics.width / 2 + Math.max(2.8, d.model.metrics.width * 0.15))
    .attr("y", (d) => d.model.metrics.height / 2 - 4.8)
    .attr("width", (d) => d.model.metrics.width * 0.64)
    .attr("height", 1.5)
    .attr("rx", 0.75)
    .attr("ry", 0.75)
    .attr("fill", "rgba(255, 255, 255, 0.64)")
    .attr("stroke", "rgba(15, 23, 42, 0.08)")
    .attr("stroke-width", 0.22);

  merged.select("rect.unit-counter-equip-fill")
    .attr("x", (d) => -d.model.metrics.width / 2 + Math.max(2.8, d.model.metrics.width * 0.15))
    .attr("y", (d) => d.model.metrics.height / 2 - 4.8)
    .attr("width", (d) => (d.model.metrics.width * 0.64) * (d.model.equipmentPct / 100))
    .attr("height", 1.5)
    .attr("rx", 0.75)
    .attr("ry", 0.75)
    .attr("fill", "rgba(234, 179, 8, 0.96)");

  merged.select("text.unit-counter-echelons")
    .attr("display", (d) => (d.model.echelonLabel ? null : "none"))
    .attr("x", 0)
    .attr("y", (d) => d.model.metrics.height / 2 - 1.8)
    .attr("text-anchor", "middle")
    .attr("font-family", strategicLineLabelFont)
    .attr("font-size", 3.3)
    .attr("font-weight", 700)
    .attr("letter-spacing", "0.04em")
    .attr("fill", "rgba(17, 24, 39, 0.78)")
    .text((d) => d.model.echelonLabel.slice(0, 3).toUpperCase());

  merged.select("text.unit-counter-label")
    .attr("display", (d) => (
      state.annotationView?.showUnitLabels !== false
      && d.counter.label
      && (d.counter.id === selectedId || zoomK >= 7)
        ? null
        : "none"
    ))
    .attr("x", 0)
    .attr("y", (d) => d.model.metrics.height / 2 + 4.5)
    .attr("text-anchor", "middle")
    .attr("font-family", strategicLineLabelFont)
    .attr("dominant-baseline", "hanging")
    .attr("font-size", 4.2)
    .attr("font-weight", 600)
    .attr("letter-spacing", "0.03em")
    .attr("fill", "#f6f1e6")
    .attr("stroke", "rgba(17, 24, 39, 0.88)")
    .attr("stroke-width", 0.45)
    .attr("paint-order", "stroke")
    .text((d) => d.counter.label || "");

  merged.select("text.unit-counter-sublabel")
    .attr("display", (d) => (
      state.annotationView?.showUnitLabels !== false
      && d.counter.subLabel
      && (d.counter.id === selectedId || zoomK >= 10)
        ? null
        : "none"
    ))
    .attr("x", 0)
    .attr("y", (d) => d.model.metrics.height / 2 + 9.5)
    .attr("text-anchor", "middle")
    .attr("font-family", strategicLineLabelFont)
    .attr("dominant-baseline", "hanging")
    .attr("font-size", 3.5)
    .attr("font-weight", 500)
    .attr("fill", "rgba(243, 239, 231, 0.92)")
    .attr("stroke", "rgba(17, 24, 39, 0.78)")
    .attr("stroke-width", 0.35)
    .attr("paint-order", "stroke")
    .text((d) => d.counter.subLabel || "");

  merged.select("circle.unit-counter-stack-badge")
    .attr("display", "none")
    .attr("cx", (d) => d.model.metrics.width / 2 - 1.5)
    .attr("cy", (d) => -d.model.metrics.height / 2 + 1.5)
    .attr("r", 3.5)
    .attr("fill", "#0f172a")
    .attr("stroke", "#f8fafc")
    .attr("stroke-width", 0.6);

  merged.select("text.unit-counter-stack-text")
    .attr("display", "none")
    .attr("x", (d) => d.model.metrics.width / 2 - 1.5)
    .attr("y", (d) => -d.model.metrics.height / 2 + 1.5)
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("font-family", strategicLineLabelFont)
    .attr("font-size", 3.1)
    .attr("font-weight", 700)
    .attr("fill", "#f8fafc")
    .text("");

  groups.exit().remove();
  unitCountersGroup.attr("aria-hidden", entries.length ? "false" : "true");
}

function renderSpecialZones() {
  const specialZonesGroup = groupGetters.getSpecialZonesGroup?.() || null;
  const specialZoneEditorGroup = groupGetters.getSpecialZoneEditorGroup?.() || null;
  if (!specialZonesGroup || !specialZoneEditorGroup) return;
  const isDrawing = !!state.specialZoneEditor?.active;
  if (!state.showSpecialZones && !isDrawing) {
    specialZonesGroup.attr("display", "none");
    specialZoneEditorGroup.attr("display", "none");
    specialZonesGroup.attr("aria-hidden", "true");
    specialZoneEditorGroup.attr("aria-hidden", "true");
    return;
  }
  updateSpecialZonesPaths();
  renderSpecialZoneEditorOverlay();
  const visibleSpecialZones = state.showSpecialZones && getEffectiveSpecialZonesFeatureCollection().features.length > 0;
  specialZonesGroup
    .attr("display", state.showSpecialZones ? null : "none")
    .attr("aria-hidden", visibleSpecialZones ? "false" : "true");
  specialZoneEditorGroup
    .attr("display", null)
    .attr("aria-hidden", isDrawing ? "false" : "true");
}

  return {
    renderStrategicDefs,
    bindUnitCounterOverlayInteractions,
    renderOperationalLinesOverlay,
    renderOperationGraphicsOverlay,
    syncUnitCounterScalesDuringZoom,
    renderUnitCountersOverlay,
    renderSpecialZones,
  };
}
