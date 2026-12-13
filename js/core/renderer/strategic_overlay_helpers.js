import { buildStrategicOperationVisual, STRATEGIC_INK, STRATEGIC_PAPER, STRATEGIC_BRASS } from "./operation_graphic_geometry.js";
import { renderStrategicFigure } from "./operation_graphics_editor_render_owner.js";
import { paintManualCounter } from "./force_symbols.js";
import { unitCounterCaption } from "./unit_counter_display_model.js";

// Strategic overlay leaf draw helpers owner for Wave 3 split.
export function createStrategicOverlayHelpersOwner({
  state,
  constants = {},
  helpers = {},
  groupGetters = {},
} = {}) {
  const {
    defaultUnitCounterBaseFill = "#f4f0e6",
    strategicLineLabelFont = '"Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif',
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

function bindUnitCounterOverlayInteractions() {
  if (!groupGetters.getUnitCountersGroup?.()) return;
  const merged = groupGetters.getUnitCountersGroup?.().selectAll("g.unit-counter");
  const blocked = () => state.divisionEditor?.active || state.mapPointPicker?.active;
  if (globalThis.d3?.drag) {
    if (!bindUnitCounterOverlayInteractions.dragBehavior) {
      bindUnitCounterOverlayInteractions.dragBehavior = globalThis.d3.drag()
        .on("start", function onStart(event, datum) {
          if (blocked()) return;
          getStrategicOverlayRuntimeOwner().beginUnitCounterDrag(datum.counter);
          globalThis.d3.select(this).style("cursor", "grabbing");
        })
        .on("drag", function onDrag(event, datum) {
          if (blocked()) return;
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
          if (blocked()) return;
          globalThis.d3.select(this).style("cursor", "grab");
          const featureId = getLandFeatureIdFromEvent(event?.sourceEvent || event, "unit-counter-drag-end");
          getStrategicOverlayRuntimeOwner().finishUnitCounterDrag(datum.counter, { featureId });
        });
    }
    merged.call(bindUnitCounterOverlayInteractions.dragBehavior);
  }

  merged.on("click", (_event, datum) => {
    if (blocked()) return;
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
  const stationed = new Set();
  if (isLine && !groups.empty() && state.annotationView?.showDivisions !== false) {
    const nation = state.divisionEditor?.active && state.divisionEditor.mapFilter;
    for (const unit of state.divisions || []) {
      if (unit.anchor && unit.frontId && (!nation || unit.nationTag === nation)) stationed.add(unit.frontId);
    }
  }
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
      .attr("fill", STRATEGIC_INK).attr("dy", null).attr("stroke", null).attr("stroke-width", null).attr("paint-order", null)
      .text(entity.label || "");
    const plate = label.select("rect").attr("display", null);
    const d = entity.label && entity.labelOnPath && !datum.geometryPreset?.closed && !stationed.has(entity.id)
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
    if (isLine || plate.datum().graphic?.forcePlan) plate.datum().labelPlate = { width, height };
    plate.attr("x", -width / 2).attr("y", -height / 2).attr("width", width).attr("height", height)
      .attr("rx", 2 / zoom).attr("ry", 2 / zoom).attr("fill", STRATEGIC_PAPER).attr("fill-opacity", 0.96)
      .attr("stroke", STRATEGIC_BRASS).attr("stroke-width", 0.8 / zoom);
  }
  for (const { label, text, plate, id, entity, width } of fits) {
    label.attr("transform", null);
    plate.attr("display", "none");
    text.text("").attr("dy", (width / 2 + 2) / zoom).attr("stroke-width", 1 / zoom).attr("stroke", STRATEGIC_PAPER).attr("paint-order", "stroke")
      .append("textPath").attr("href", `#${id}`).attr("startOffset", "50%").text(entity.label);
  }
}

function getOperationRenderData(entity, kind, geometryPreset, stylePreset, zoom) {
  return buildStrategicOperationVisual(entity, {
    kind, geometryPreset, stylePreset, zoom, d3: globalThis.d3,
    projectSegments: projectOperationSegments, projectPoint: getProjectedPoint,
    additionalPaths: entity.additionalPaths, labelAnchor: getOperationGraphicLabelAnchor,
  });
}

function mountOperationFigure(groups, name) {
  groups.append("path").attr("class", `${name}-selection`).attr("data-strategic-transient", "");
  groups.append("path").attr("class", `${name}-hit`).attr("data-strategic-transient", "");
  groups.append("path").attr("class", "operation-label-guide").attr("fill", "none").attr("pointer-events", "none")
    .attr("stroke", STRATEGIC_PAPER).attr("stroke-width", 1.4).attr("stroke-dasharray", "3 2");
  const label = groups.append("g").attr("class", `${name}-label`);
  label.append("rect");
  label.append("text");
}

function paintOperationFigure(groups, name, zoom, isSelected, canHit, minimumHit) {
  groups.select(`path.${name}-selection`)
    .attr("d", entry => isSelected(entry) ? entry.selection : null)
    .attr("fill", "none").attr("stroke", "#d6ab61")
    .attr("stroke-width", entry => ((entry.ribbon ? 0 : entry.width) + 6.2) / zoom)
    .attr("stroke-linecap", "round").attr("stroke-linejoin", "round")
    .attr("opacity", entry => entry.opacity * 0.85).attr("pointer-events", "none");
  renderStrategicFigure(groups, name, entry => entry);
  groups.select("path.operation-label-guide").attr("d", null).raise();
  groups.select(`path.${name}-hit`).raise()
    .attr("d", entry => entry.hit).attr("fill", "none").attr("stroke", "transparent")
    .attr("stroke-width", entry => Math.max(minimumHit, entry.width + 8) / zoom)
    .attr("pointer-events", entry => canHit(entry) ? "stroke" : "none");
  groups.select(`g.${name}-label`).raise();
}

function pickingOnMap() {
  return state.mapPointPicker?.active || state.operationalLineEditor?.active || state.operationGraphicsEditor?.active
    || (state.divisionEditor?.active && (state.divisionEditor.selectionShape || state.divisionEditor.borderPicking));
}

function renderOperationalLinesOverlay() {
  const operationalLinesGroup = groupGetters.getOperationalLinesGroup?.() || null;
  if (!operationalLinesGroup) return;
  const hidden = state.annotationView?.showOperationalLines === false;
  operationalLinesGroup.attr("display", hidden ? "none" : null);
  renderOperationGraphicsEditorOverlay();
  if (hidden) return;
  ensureOperationalLineEditorState();
  const lines = Array.isArray(state.operationalLines) ? state.operationalLines : [];
  const selectedId = String((state.divisionEditor?.active ? state.divisionEditor.frontId : state.operationalLineEditor?.selectedId) || "");
  const zoom = state.zoomTransform?.k || 1;
  const rendered = lines
    .map((line) => {
      const geometryPreset = getOperationalLinePreset(line.kind);
      const stylePreset = getOperationalLinePreset(line.stylePreset || line.kind);
      const data = getOperationRenderData(line, line.kind || "frontline", geometryPreset, stylePreset, zoom);
      return data && { line, ...data };
    })
    .filter(Boolean);

  const groups = operationalLinesGroup
    .selectAll("g.operational-line")
    .data(rendered, (d) => d.line.id);

  const groupEnter = groups.enter().append("g").attr("class", "operational-line");
  mountOperationFigure(groupEnter, "operational-line");
  const merged = groupEnter.merge(groups);
  paintOperationFigure(merged, "operational-line", zoom, d => d.line.id === selectedId, () => !pickingOnMap(), 14);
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
  const graphics = Array.isArray(state.operationGraphics) ? state.operationGraphics : [];
  const selectedId = String((state.divisionEditor?.active ? state.divisionEditor.planId : state.operationGraphicsEditor?.selectedId) || "");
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
  mountOperationFigure(groupEnter, "operation-graphic");
  const merged = groupEnter.merge(groups);
  paintOperationFigure(merged, "operation-graphic", zoom, d => d.graphic.id === selectedId,
    d => !pickingOnMap() && (!state.divisionEditor?.active || !!d.graphic.forcePlan), 10);
  renderOperationLabels(merged, false, zoom);
  // A later ribbon must not cover the flag or lettering of an earlier rally.
  merged.filter(d => d.graphic.kind === "rally").raise();
  const canPickPlanLabel = d => state.divisionEditor?.active && d.graphic.forcePlan && !pickingOnMap();
  merged.select("g.operation-graphic-label")
    .attr("pointer-events", d => canPickPlanLabel(d) ? "all" : "none")
    .attr("cursor", d => canPickPlanLabel(d) ? "pointer" : null);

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
    .map(({ counter, stackCount, slotIndex, slotMetrics, anchor }) => {
      const projected = getProjectedPoint(anchor?.coord);
      if (!projected) return null;
      const model = getUnitCounterCardModel(counter, { stackCount });
      const scaleModel = getUnitCounterRenderScale(model.metrics, zoomK);
      if (scaleModel.hidden) return null;
      const slotOffset = getUnitCounterSlotOffset(slotIndex, stackCount, slotMetrics || model.metrics);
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
  groupEnter.append("title");
  groupEnter.append("g").attr("class", "unit-counter-art");
  groupEnter.append("rect").attr("class", "unit-counter-selection").attr("data-strategic-transient", "")
    .attr("pointer-events", "none").attr("fill", "none").attr("stroke", "#ffe09b")
    .attr("stroke-width", 2.6).attr("rx", 2);
  for (const token of ["label", "sublabel"]) {
    groupEnter.append("text").attr("class", "unit-counter-" + token).attr("pointer-events", "none")
      .attr("text-anchor", "middle").attr("font-family", strategicLineLabelFont)
      .attr("font-size", token === "label" ? 13 : 11.5).attr("font-weight", token === "label" ? 700 : 600)
      .attr("fill", STRATEGIC_PAPER).attr("stroke", STRATEGIC_INK).attr("stroke-linejoin", "round")
      .attr("stroke-width", 3.4).attr("paint-order", "stroke");
  }

  const merged = groupEnter.merge(groups).order()
    .attr("transform", getUnitCounterNodeTransform)
    .attr("data-counter-id", d => d.counter.id)
    .attr("display", null)
    .attr("opacity", d => d.scaleModel.opacity)
    .attr("pointer-events", state.divisionEditor?.active || state.mapPointPicker?.active ? "none" : "all");
  merged.select("title").text(({ model: m }) => [
    [m.nationName, m.label || m.preset.label, m.echelonLabel].filter(Boolean).join(" · "),
    m.subLabel, m.strengthText, "ORG " + m.organizationPct + "% · EQP " + m.equipmentPct + "%",
  ].filter(Boolean).join("\n"));
  merged.select("g.unit-counter-art").each(function ({ model }) {
    paintManualCounter(this, model, getUnitCounterIconPath(model.iconId), defaultUnitCounterBaseFill);
  });
  merged.select("rect.unit-counter-selection")
    .attr("display", d => d.counter.id === selectedId ? null : "none")
    .attr("x", d => -d.model.metrics.width / 2 - 2)
    .attr("y", d => -d.model.metrics.height / 2 - 2)
    .attr("width", d => d.model.metrics.width + 4)
    .attr("height", d => d.model.metrics.height + 4);

  for (const [key, minZoom] of [["label", 7], ["subLabel", 10]]) {
    const show = d => state.annotationView?.showUnitLabels !== false && d.model[key]
      && (zoomK >= minZoom || (d.stackCount === 1 && d.counter.id === selectedId));
    merged.select("text.unit-counter-" + key.toLowerCase())
      .attr("display", d => show(d) ? null : "none")
      .attr("data-strategic-transient", zoomK < minZoom ? "" : null)
      .attr("y", d => d.model.metrics.height / 2 + (key === "subLabel" && d.model.label ? 29 : 15))
      .text(d => unitCounterCaption(d.model[key], d.stackCount));
  }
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
    bindUnitCounterOverlayInteractions,
    renderOperationalLinesOverlay,
    renderOperationGraphicsOverlay,
    syncUnitCounterScalesDuringZoom,
    renderUnitCountersOverlay,
    renderSpecialZones,
  };
}
