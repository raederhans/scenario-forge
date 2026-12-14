import { enterForceSymbols, updateForceSymbols, drawSymbolLeaders, symbolTransform } from "./force_symbols.js";
import { unitCounterFootprint } from "./unit_counter_display_model.js";
import { getLineMidpointFromCoordinates, rallyScale } from "./operation_graphic_geometry.js";
import {
  layoutDivisionMarkers, layoutCommandMarkers, divisionMarkerUnit, divisionDragIds, layoutForceSymbols, frontLabelOffset, labelGuide,
} from "../divisions/markers.js";
import { moveDivisions, moveHeadquarters, selectDivision, selectHeadquarters, setDivisionEditor } from "../divisions/actions.js";
import { planDivisionMove } from "../divisions/movement.js";
import { frontPaths, isFront } from "../divisions/model.js";
import { divisionDisplayName, hqDisplayName } from "../divisions/names.js";

const ink = "#192c2e";
const paper = "#f8efdb";
const transform = (point, k) => `translate(${point[0]},${point[1]}) scale(${1 / k})`;
function mapControlBoxes(layer) {
  const svg = layer?.ownerSVGElement;
  if (!svg) return [];
  const map = svg.getBoundingClientRect();
  const result = [];
  for (const id of ["bottomDock", "scenarioContextBar", "zoomControls"]) {
    const rect = svg.ownerDocument.getElementById(id)?.getBoundingClientRect();
    if (!rect?.width || !rect.height || rect.right <= map.left || rect.left >= map.right
      || rect.bottom <= map.top || rect.top >= map.bottom) continue;
    result.push({ x: rect.left - map.left + rect.width / 2, y: rect.top - map.top + rect.height / 2,
      w: rect.width / 2 + 3, h: rect.height / 2 + 3 });
  }
  return result;
}

function source(event) {
  const input = event.sourceEvent || event;
  if (!input.changedTouches) return input;
  return Array.from(input.changedTouches).find(touch => touch.identifier === event.identifier);
}

export function createDivisionOverlay(state, { getGroup, getFrontGroup, getPlanGroup, getCounterGroup, project, getPoint, getLandId, landAt, focusGeoBounds, revealInspector, showToast, t }) {
  let drag;
  let dragFrame;
  let shownCommand = "";
  let commandTimer;
  let commandLinksActive = false;
  let obstacles = [];
  // D3 returns a fresh selection on each call. Track the actual SVG layer
  // so a replacement surface at the same zoom still gets initialized.
  const appliedScale = new WeakMap();
  const editor = () => state.divisionEditor || {};
  const showDivisions = () => state.annotationView?.showDivisions !== false;
  const editReady = () => editor().active && !editor().borderPicking && !state.mapPointPicker?.active
    && !state.operationalLineEditor?.active && !state.operationGraphicsEditor?.active;
  function displaySettings() {
    const override = editor().active ? editor() : {};
    const annotations = state.annotationView || {};
    return {
      showHQ: override.showHQ ?? annotations.showDivisionHQ !== false,
      mapLevel: override.mapLevel || annotations.divisionMapLevel || "division",
      nameStyle: override.nameStyle || annotations.divisionNames || (state.currentLanguage === "zh" ? "zh" : "original"),
    };
  }
  const format = (key, values) => t(key, "ui").replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match);
  function positionFrontLabels() {
    const { k = 1, x = 0, y = 0 } = state.zoomTransform || {};
    const occupied = [...obstacles];
    function place({ line, graphic, labelAnchor, labelPlate }) {
      if (!labelPlate || !labelAnchor || !(line || graphic)?.label || !(graphic?.forcePlan || isFront(line))) return;
      const guide = this.parentNode.querySelector("path.operation-label-guide");
      guide?.removeAttribute("d");
      const [a, b] = labelAnchor;
      const box = { x: a * k + x, y: b * k + y, width: labelPlate.width * k, height: labelPlate.height * k };
      const offset = frontLabelOffset(box, occupied, state);
      if (!offset) {
        this.setAttribute("display", "none");
        return;
      }
      const [dx, dy] = offset;
      this.removeAttribute("display");
      this.setAttribute("transform", `translate(${a + dx / k},${b + dy / k})`);
      if (guide && (dx || dy)) {
        guide.setAttribute("transform", transform([a + dx / k, b + dy / k], k));
        guide.setAttribute("d", labelGuide(box, dx, dy, occupied));
      }
      occupied.push({ x: box.x + dx, y: box.y + dy, w: box.width / 2, h: box.height / 2 });
    }
    if (state.operationalLines?.length && state.annotationView?.showOperationalLines !== false) {
      getFrontGroup?.()?.selectAll("g.operational-line-label").each(place);
    }
    if (state.operationGraphics?.length && state.annotationView?.showOperationGraphics !== false) {
      getPlanGroup?.()?.selectAll("g.operation-graphic-label").each(place);
    }
    renderSectorLabels(occupied, { x, y, k });
  }

  function renderSectorLabels(occupied, { x, y, k }) {
    const group = getGroup();
    if (!group?.node?.()) return;
    const lines = showDivisions() && state.annotationView?.showOperationalLines !== false
      && state.annotationView?.showUnitLabels !== false && k >= 4
      ? state.operationalLines?.filter(line => isFront(line) && line.divisionSections?.some(section => section.label)) : [];
    const data = [];
    const filter = editor().active && editor().mapFilter;
    const interactive = () => editReady() && !editor().selectionShape && !editor().preview
      && !editor().editingFront && !editor().editingPlan;
    const assignments = new Map();
    if (lines?.length) for (const unit of state.divisions || []) {
      if (!unit.frontId || !unit.frontSectionId || (filter && unit.nationTag !== filter)) continue;
      if (!assignments.has(unit.frontId)) assignments.set(unit.frontId, new Map());
      const sections = assignments.get(unit.frontId);
      if (!sections.has(unit.frontSectionId)) sections.set(unit.frontSectionId, []);
      sections.get(unit.frontSectionId).push(unit);
    }
    for (const line of lines || []) {
      if (line.opacity === 0) continue;
      const paths = frontPaths(line);
      line.divisionSections.forEach((section, i) => {
        if (!section.label || !paths[i]?.length) return;
        const middle = getLineMidpointFromCoordinates(paths[i]);
        const center = middle && project(middle);
        if (!center) return;
        const members = assignments.get(line.id)?.get(section.id) || [];
        const name = Array.from(section.label);
        const label = name.length > 20 ? name.slice(0, 19).join("") + "…" : section.label;
        const compartment = members.length ? Math.max(20, 9 + 7 * String(members.length).length) : 0;
        const width = 15 + compartment + Array.from(label).reduce((sum, char) => sum + (/[^\x00-\xff]/.test(char) ? 11.5 : 6.8), 0);
        const box = { x: center[0] * k + x, y: center[1] * k + y, width, height: 21 };
        if (box.x < 0 || box.x > state.width || box.y < 0 || box.y > state.height) return;
        const offset = frontLabelOffset(box, occupied, state);
        if (!offset) return;
        const [dx, dy] = offset;
        const guide = labelGuide(box, dx, dy, occupied);
        occupied.push({ x: box.x + dx, y: box.y + dy, w: width / 2, h: 11 });
        // A joint sector must not mix different countries in one editable selection.
        const pickable = members.length > 0 && members.every(member => member.nationTag === members[0].nationTag);
        data.push({ id: JSON.stringify([line.id, section.id]), label, center, width, dx, dy, guide, compartment,
          fullName: section.label, frontId: line.id, section: i, members, pickable });
      });
    }
    const labels = group.selectAll("g.division-sector-label").data(data, row => row.id).join(enter => {
      const g = enter.append("g").attr("class", "division-sector-label").attr("pointer-events", "none")
        .attr("font-family", "'Segoe UI', sans-serif").attr("text-anchor", "middle");
      g.append("title");
      g.append("path").attr("stroke", ink).attr("stroke-width", 2.2);
      g.append("path").attr("stroke", "#e1be7b").attr("stroke-width", 1).attr("stroke-dasharray", "3 2");
      g.append("rect").attr("class", "division-sector-face").attr("height", 20).attr("y", -10).attr("rx", 1.5)
        .attr("stroke", "#e3c892").attr("fill", ink);
      g.append("rect").attr("class", "division-sector-inset").attr("height", 16).attr("y", -8).attr("fill", "#e5c386");
      g.append("text").attr("class", "division-sector-name").attr("font-size", 11).attr("font-weight", 600)
        .attr("y", 4).attr("fill", paper);
      g.append("text").attr("class", "division-sector-count").attr("font-size", 12).attr("font-weight", 800)
        .attr("y", 4).attr("fill", ink);
      return g;
    });
    labels.attr("transform", d => transform([d.center[0] + d.dx / k, d.center[1] + d.dy / k], k));
    labels.select("title").text(d => d.fullName + (d.members.length ? " · " + format("{count} divisions", { count: d.members.length }) : ""));
    labels.selectAll("path").data(d => [d, d]).attr("d", d => d.guide || null);
    labels.select(".division-sector-face").attr("width", d => d.width).attr("x", d => -d.width / 2)
      .attr("pointer-events", d => interactive() && d.pickable ? "all" : "none")
      .attr("cursor", d => interactive() && d.pickable ? "pointer" : null)
      .on("click", (event, d) => {
        if (!interactive() || !d.pickable) return;
        event.stopPropagation();
        setDivisionEditor({ selectedIds: d.members.map(unit => unit.id), selectedHqId: "", stackIds: [],
          nationTag: d.members[0].nationTag, frontId: d.frontId, frontSection: d.section,
          editingFront: false, editingPlan: false, planId: "", planHighlightIds: [] });
        revealInspector?.();
      }).on("dblclick", event => event.stopPropagation());
    labels.select(".division-sector-inset").attr("display", d => d.compartment ? null : "none")
      .attr("width", d => Math.max(0, d.compartment - 2)).attr("x", d => d.width / 2 - d.compartment);
    labels.select(".division-sector-name").attr("x", d => -d.compartment / 2).text(d => d.label);
    labels.select(".division-sector-count").attr("x", d => (d.width - d.compartment) / 2 - 1)
      .text(d => d.members.length || "");
  }
  function syncScale() {
    if (!editor().preview && (!showDivisions() || !(state.divisions?.length || displaySettings().showHQ))) return;
    const group = getGroup();
    const layer = group?.node?.();
    const k = state.zoomTransform?.k || 1;
    // Translation belongs to the parent viewport. Layout and drag joins
    // already write the current local transform for every new or moved node.
    if (!layer || appliedScale.get(layer) === k) return;
    group.selectAll("g.division-marker, g.division-hq-marker, g.division-symbol-leader, g.division-move-target")
      .attr("transform", d => symbolTransform(d, k));
    group.selectAll(".division-preview circle").attr("r", 4.5 / k);
    appliedScale.set(layer, k);
  }

  function click(event, d) {
    event.stopPropagation();
    if (!editReady() || editor().selectionShape) return;
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const stackIds = d.units.map(row => row.id);
    if (d.mixed) {
      // The largest country in a geographic cluster isn't a user choice.
      setDivisionEditor({ selectedIds: [], selectedHqId: "", stackIds, openStationId: "" });
    } else {
      const unit = divisionMarkerUnit(d, editor().selectedIds, additive);
      selectDivision(unit, additive, stackIds, !additive && d.stationCount === 1);
    }
    if (!additive || d.mixed) revealInspector?.();
    if (d.stationCount > 1 && !additive) {
      const { lon, lat } = d.unit.anchor;
      focusGeoBounds([lon, lat, lon, lat], {
        geometry: { type: "Point", coordinates: [lon, lat] }, maxScale: Math.max(5, (state.zoomTransform?.k || 1) * 2.2),
      });
    }
  }

  function currentDrag(session) {
    const { x, y, k } = state.zoomTransform || {};
    return editReady() && showDivisions() && editor() === session.editor
      && !state.startupReadonly && !state.bootBlocking && !state.scenarioApplyInFlight
      && state.divisions === session.units && state.headquarters === session.headquarters
      && state.sceneGeneration === session.sceneGeneration
      && x === session.zoom.x && y === session.zoom.y && k === session.zoom.k;
  }

  function cancelDrag() {
    if (!drag) return false;
    drag.node.style.cursor = "grab";
    drag = null;
    if (dragFrame !== undefined) cancelAnimationFrame(dragFrame);
    dragFrame = undefined;
    globalThis.removeEventListener?.("keydown", updateDragPrecision, true);
    globalThis.removeEventListener?.("keyup", updateDragPrecision, true);
    globalThis.removeEventListener?.("blur", cancelDrag);
    getGroup()?.selectAll("g.division-move-preview").remove();
    return true;
  }

  function dragDestination(session, input, modifier = input.altKey) {
    const point = getPoint(input);
    if (!point) return { plan: { invalid: true } };
    const exact = !!modifier || !!session.editor.exactPlacement;
    const featureId = landAt ? landAt(point) : getLandId(input, "division-drop");
    const target = { lon: point[0], lat: point[1], featureId };
    const resolveLand = landAt && (([lon, lat]) => lon === point[0] && lat === point[1] ? featureId : landAt([lon, lat]));
    const options = { exact, mode: session.editor.moveMode, originId: session.unit?.id, landAt: resolveLand };
    const plan = session.hq
      ? { invalid: !featureId }
      : planDivisionMove(state, session.ids, session.unit.nationTag, target, options);
    return { point, target, options, plan };
  }

  function queueDragPreview() {
    if (dragFrame !== undefined) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = undefined;
      if (drag && currentDrag(drag)) renderDrag(drag, dragDestination(drag, drag.input, drag.altKey));
      else cancelDrag();
    });
  }

  function updateDragPrecision(event) {
    if (event.key !== "Alt" || !drag?.moved) return;
    drag.altKey = event.altKey;
    queueDragPreview();
  }

  function renderDrag(session, destination) {
    const group = getGroup();
    if (!group?.node?.()) return;
    const { plan, point, target } = destination;
    const preview = group.selectAll("g.division-move-preview").data([plan]).join("g")
      .attr("class", "division-move-preview").attr("pointer-events", "none").attr("aria-hidden", "true")
      .attr("data-invalid", String(plan.invalid)).attr("data-count", session.hq ? 1 : session.ids.length).raise();
    const anchors = plan.invalid ? [] : session.hq ? [target] : [...plan.moves.values()];
    const unique = new Map(anchors.map(anchor => [`${anchor.lon}/${anchor.lat}`, anchor]));
    const origin = plan.moves?.get(session.unit?.id);
    const labelPoint = origin ? [origin.lon, origin.lat] : point;
    const label = plan.invalid ? t("All units must have a land destination.", "ui") : session.hq
      ? t("Move headquarters", "ui") : format(session.ids.length === 1 ? "Move {count} divisions"
        : session.editor.moveMode === "translate" ? "Translate {count} divisions" : "Gather {count} divisions here", { count: session.ids.length });
    const labelPosition = labelPoint && project(labelPoint);
    const positions = [...unique.values()].map(anchor => project([anchor.lon, anchor.lat])).filter(Boolean)
      .filter(projected => String(projected) !== String(labelPosition));
    const data = positions.map(projected => ({ projected }));
    if (labelPosition) data.push({ projected: labelPosition, label });
    const items = preview.selectAll("g.division-move-target").data(data).join(enter => {
      const target = enter.append("g").attr("class", "division-move-target");
      target.append("circle").attr("fill-opacity", 0.25).attr("stroke-width", 2);
      target.append("text").attr("y", -13).attr("font-size", 11).attr("font-weight", 700).attr("text-anchor", "middle")
        .attr("paint-order", "stroke").attr("stroke", paper).attr("stroke-linejoin", "round").attr("stroke-width", 4);
      target.append("text").attr("class", "division-snap-label").attr("y", 22).attr("font-size", 10).attr("text-anchor", "middle")
        .attr("paint-order", "stroke").attr("stroke", paper).attr("stroke-linejoin", "round").attr("stroke-width", 3);
      return target;
    }).attr("transform", d => transform(d.projected, state.zoomTransform?.k || 1));
    const color = plan.invalid ? "#b72332" : "#036d69";
    items.select("circle").attr("r", d => d.label ? 10 : 5).attr("fill", color).attr("stroke", color)
      .attr("stroke-dasharray", plan.invalid ? "3 2" : null);
    items.select("text").attr("fill", color).text(d => d.label || "");
    items.select(".division-snap-label").attr("fill", color)
      .text(d => d.label && plan.snapped ? t("Snapped to a nearby station", "ui") : "");
  }

  function dragBehavior() {
    return globalThis.d3.drag().clickDistance(4)
      .filter((event, d) => !event.button && !event.ctrlKey && !event.shiftKey && !event.metaKey
        && editReady() && !editor().selectionShape && !state.startupReadonly && !state.bootBlocking && !state.scenarioApplyInFlight
        && (d.stationCount === 1 || d.role === "placed-hq"))
      .on("start", function (event, d) {
        const input = source(event);
        if (drag || !input) return;
        const { clientX, clientY } = input;
        const ids = editor().selectedIds || [];
        drag = { identifier: event.identifier, x: clientX, y: clientY, moved: false, units: state.divisions, editor: editor(),
          headquarters: state.headquarters, sceneGeneration: state.sceneGeneration, zoom: { ...state.zoomTransform },
          node: this, unit: d.unit, hq: d.hq,
          ids: d.unit && divisionDragIds(d, ids) };
        globalThis.addEventListener?.("keydown", updateDragPrecision, true);
        globalThis.addEventListener?.("keyup", updateDragPrecision, true);
        globalThis.addEventListener?.("blur", cancelDrag);
      })
      .on("drag", function (event) {
        const input = source(event);
        if (!input || !drag || event.identifier !== drag.identifier
          || (!drag.moved && Math.hypot(input.clientX - drag.x, input.clientY - drag.y) <= 4)) return;
        if (!currentDrag(drag)) return cancelDrag();
        drag.moved = true;
        drag.input = input;
        drag.altKey = input.altKey;
        this.style.cursor = "grabbing";
        queueDragPreview();
      })
      .on("end", function (event) {
        const session = drag;
        if (!session || event.identifier !== session.identifier) return;
        cancelDrag();
        if (!session.moved) return;
        if (!currentDrag(session) || event.sourceEvent?.type === "touchcancel") return;
        const input = source(event);
        if (!input) return;
        const { target, options, plan } = dragDestination(session, input);
        if (plan.invalid) {
          showToast(t("All units must have a land destination.", "ui"));
          return;
        }
        if (session.hq) moveHeadquarters(session.hq.id, target);
        else moveDivisions(session.ids, session.unit.nationTag, target, { ...options, plan });
      });
  }

  function renderPreview(group, preview) {
    const g = group.selectAll("g.division-preview").data(preview ? [preview] : []).join("g")
      .attr("class", "division-preview").attr("pointer-events", "none").attr("aria-hidden", "true");
    if (!preview) return;
    const border = preview.kind === "border";
    const points = (border ? preview.endpoints || [] : preview.points || []).map(project).filter(Boolean);
    const path = border ? frontPaths(preview).map(section => section.map(project).filter(Boolean))
      .filter(section => section.length > 1).map(section => "M" + section.join("L")).join("") : "";
    const color = "#ffcf62";
    const pending = (preview.hoverPoints || []).map(project).filter(Boolean);
    const strokes = path ? [{ path, color: ink, width: 5 }, { path, color, width: 3 }] : [];
    if (pending.length > 1) strokes.push({ path: "M" + pending.join("L"), color: "#59e0d0", width: 4 });
    g.selectAll("path").data(strokes).join("path")
      .attr("d", d => d.path).attr("vector-effect", "non-scaling-stroke").attr("fill", "none")
      .attr("stroke", d => d.color).attr("stroke-width", d => d.width)
      .attr("stroke-linejoin", "round").attr("stroke-dasharray", "8 3");
    g.selectAll("circle").data(points).join("circle")
      .attr("cx", p => p[0]).attr("cy", p => p[1]).attr("r", 4.5 / (state.zoomTransform?.k || 1))
      .attr("fill", color).attr("stroke", ink).attr("stroke-width", 1.5).attr("vector-effect", "non-scaling-stroke");
    g.raise();
  }

  function updateCommandLinks(group, command, selectedId, zoom) {
    if (shownCommand !== selectedId) {
      clearTimeout(commandTimer);
      shownCommand = selectedId;
      commandLinksActive = !!selectedId;
      if (selectedId) commandTimer = setTimeout(() => {
        commandLinksActive = false;
        getGroup()?.selectAll(".division-command-links").remove();
      }, 4500);
    }
    const k = zoom.k || 1;
    const links = commandLinksActive ? command.links.filter(({ from, to }) =>
      Math.hypot(to[0] - from[0], to[1] - from[1]) * k <= 380).slice(0, 16) : [];
    const layer = group.selectAll("g.division-command-links").data(links.length ? [links] : []).join("g")
      .attr("class", "division-command-links").attr("pointer-events", "none").attr("aria-hidden", "true").lower();
    layer.selectAll("path").data(links).join("path").attr("d", d => "M" + d.from + "L" + d.to)
      .attr("vector-effect", "non-scaling-stroke").attr("fill", "none").attr("stroke", "#08786b")
      .attr("stroke-width", 1.6).attr("stroke-dasharray", "4 3").attr("opacity", 0.72);
  }

  function renderCommand(group, visible, editing, zoom, nameStyle) {
    const drawn = group.selectAll("g.division-hq-marker").data(visible, d => d.key)
      .join(enter => enterForceSymbols(enter, "division-hq-marker"))
      .attr("transform", d => symbolTransform(d, zoom.k || 1)).attr("data-hq-id", d => d.hq.id)
      .attr("data-force-role", d => d.role).attr("data-division-count", d => d.count)
      .attr("data-hq-count", d => 1 + (d.overflow?.length || 0))
      .style("cursor", d => editing ? d.role === "placed-hq" ? "grab" : "pointer" : null)
      .on("click", (event, d) => {
        event.stopPropagation();
        if (!editReady() || editor().selectionShape) return;
        shownCommand = "";
        const choices = [d, ...(d.overflow || [])];
        const current = choices.findIndex(item => item.hq.id === editor().selectedHqId);
        selectHeadquarters(choices[(current + 1) % choices.length].hq.id);
        revealInspector?.();
      }).on("dblclick", event => event.stopPropagation());
    drawn.select("title").text(d => [d, ...(d.overflow || [])].map(marker => {
      const line = marker.frontId && state.operationalLines?.find(row => row.id === marker.frontId);
      return [marker.hq.nationTag, hqDisplayName(marker.hq, nameStyle),
        t(marker.role === "placed-hq" ? "Headquarters site" : "Command summary", "ui"),
        line?.label, line?.divisionSections?.find(row => row.id === marker.frontSectionId)?.label,
        format("{count} divisions", { count: marker.count })].filter(Boolean).join(" · ");
    }).join("\n"));
    updateForceSymbols(drawn, state, editing);
    if (globalThis.d3?.drag) drawn.call(dragBehavior());
    drawn.raise();
  }

  function render() {
    const group = getGroup();
    const layer = group?.node?.();
    if (!layer) return;
    appliedScale.delete(layer);
    group.selectAll("g.division-hover").remove();
    const view = editor();
    const settings = displaySettings();
    const visible = showDivisions() && (!!state.divisions?.length || (settings.showHQ && !!state.headquarters?.length));
    const editing = editReady() && !view.selectionShape;
    const preview = view.active && view.preview;
    if (drag && !currentDrag(drag)) cancelDrag();
    group.attr("display", visible || preview ? null : "none").attr("aria-hidden", String(!visible))
      .style("pointer-events", "none");
    if (!visible) {
      group.selectAll("g.division-marker, g.division-hq-marker, g.division-command-links, g.division-symbol-leader").remove();
      if (obstacles.length) {
        obstacles = [];
        positionFrontLabels();
      }
      renderPreview(group, preview);
      if (preview) appliedScale.set(layer, state.zoomTransform?.k || 1);
      return;
    }
    const zoom = state.zoomTransform || { k: 1 };
    const selectedIds = view.active ? view.selectedIds || [] : [];
    const nationTag = view.active ? view.mapFilter : "";
    const displayName = unit => divisionDisplayName(unit, settings.nameStyle);
    const command = layoutCommandMarkers(state, project, {
      level: settings.mapLevel, showHQ: settings.showHQ, selectedHqId: view.active ? view.selectedHqId : "", selectedIds, nationTag, zoom,
      width: state.width, height: state.height,
    });
    const units = state.divisions || [];
    const stations = layoutDivisionMarkers(command.represented.size ? units.filter(unit => !command.represented.has(unit.id)) : units, project, {
      width: state.width, height: state.height, zoom, selectedIds,
      nationTag, frontId: view.active ? view.frontId : "", highlightIds: view.active ? view.planHighlightIds : undefined,
      displayName, deferLabelLayout: true,
      showLabels: state.annotationView?.showUnitLabels !== false,
    });
    const reserved = view.active ? mapControlBoxes(layer) : [];
    if (state.unitCounters?.length && state.annotationView?.showUnitCounters !== false) {
      getCounterGroup?.()?.selectAll("g.unit-counter").each(({ projected, slotOffset, counter, stackCount, scaleModel }) => {
        if (scaleModel.hidden) return;
        const { width, height, captionHeight } = unitCounterFootprint(counter, stackCount, zoom.k, state.annotationView?.showUnitLabels !== false);
        const scale = scaleModel.desiredScreenScale;
        reserved.push({ x: projected[0] * zoom.k + (zoom.x || 0) + slotOffset[0] * scale,
          y: projected[1] * zoom.k + (zoom.y || 0) + (slotOffset[1] + captionHeight / 2) * scale,
          w: width * scale / 2 + 2, h: height * scale / 2 + 2 });
      });
    }
    if (state.annotationView?.showOperationGraphics !== false) {
      for (const graphic of state.operationGraphics || []) {
        if (graphic.kind !== "rally" || graphic.opacity === 0 || !graphic.points?.length) continue;
        const point = project(graphic.points[0]);
        if (!point) continue;
        const s = rallyScale(graphic.width);
        reserved.push({ x: point[0] * zoom.k + (zoom.x || 0) + 6 * s, y: point[1] * zoom.k + (zoom.y || 0) - 10 * s,
          w: 11 * s, h: 16 * s });
      }
    }
    const layout = layoutForceSymbols(stations, command.markers, { width: state.width, height: state.height, zoom, reserved });
    const data = layout.markers.filter(row => row.visible);
    const commands = layout.commands.filter(row => row.visible);
    const all = group.selectAll("g.division-marker").data(data, d => d.key).join(enter => {
      const marker = enterForceSymbols(enter, "division-marker");
      marker.append("text").attr("class", "division-name").attr("font-size", 10.5).attr("fill", paper)
        .attr("paint-order", "stroke").attr("stroke", ink).attr("stroke-width", 3)
        .attr("stroke-linejoin", "round").attr("pointer-events", "none");
      return marker;
    }).attr("data-division-id", d => d.unit.id)
      .attr("data-division-count", d => d.units.length)
      .attr("data-stations", d => d.stationCount)
      .attr("data-nations", d => d.nationTags.length)
      .attr("data-force-role", d => d.stationCount > 1 ? "cluster" : d.units.length > 1 ? "stack" : "division")
      .attr("transform", d => symbolTransform(d, zoom.k || 1))
      .style("cursor", d => editing ? (d.stationCount > 1 ? "zoom-in" : "grab") : null)
      .on("click", click).on("dblclick", event => event.stopPropagation());
    if (globalThis.d3?.drag) all.call(dragBehavior());
    all.select("title").text(d => [
      ...(d.stationCount > 1 ? [format("{divisions} div · {stations} sites", {
        divisions: d.units.length, stations: d.stationCount,
      })] : []),
      ...(d.mixed ? [d.nationTags.join(" · ")] : []),
      ...d.units.slice(0, 8).map(unit => unit.nationTag + " · " + displayName(unit) + (unit.pinned ? " · " + t("Pinned", "ui") : "")),
      ...(d.units.length > 8 ? ["+" + (d.units.length - 8)] : []),
    ].join("\n"));
    updateForceSymbols(all, state, editing);
    all.select(".division-name").attr("data-division-transient", d => d.caption ? "" : null)
      .attr("display", d => d.label || d.caption ? null : "none")
      .attr("x", d => d.labelOffsetX ?? 0).attr("y", d => d.labelOffsetY ?? 27)
      .text(d => d.label || d.caption || "");
    renderCommand(group, commands, editing, zoom, settings.nameStyle);
    drawSymbolLeaders(group, [...data, ...commands], zoom.k || 1);
    obstacles = layout.labelObstacles;
    updateCommandLinks(group, command, view.active ? view.selectedHqId || "" : "", zoom);
    positionFrontLabels();
    renderPreview(group, preview);
    appliedScale.set(layer, zoom.k || 1);
  }
  function hoverUnit(unit) {
    const group = getGroup();
    if (!group?.node?.()) return;
    group.selectAll("g.division-hover").remove();
    if (!unit?.anchor || !editReady() || !showDivisions()) return;
    const point = project([unit.anchor.lon, unit.anchor.lat]);
    if (!point) return;
    const g = group.append("g").attr("class", "division-hover").attr("data-division-transient", "")
      .attr("pointer-events", "none").attr("aria-hidden", "true").attr("fill", "none");
    let badge;
    group.selectAll("g.division-marker, g.division-hq-marker").each(row => {
      if (row.units?.some(member => member.id === unit.id) || row.memberIds?.includes(unit.id)
        || row.overflow?.some(item => item.memberIds?.includes(unit.id))) badge = row;
    });
    const k = state.zoomTransform?.k || 1;
    if (badge) {
      const outline = g.append("g").attr("transform", symbolTransform(badge, k));
      for (const [color, width] of [[ink, 4.2], ["#8aefdc", 2.2]]) {
        outline.append("rect").attr("x", -badge.markerWidth / 2 - 4).attr("y", -badge.markerHeight / 2 - 4)
          .attr("width", badge.markerWidth + 8).attr("height", badge.markerHeight + 8)
          .attr("rx", 3).attr("stroke", color).attr("stroke-width", width);
      }
    }
    const proposed = editor().preview?.placements?.find(row => row.unitId === unit.id)?.anchor;
    const destination = proposed && project([proposed.lon, proposed.lat]);
    if (badge && !destination) return;
    if (destination) g.append("path").attr("d", "M" + point + "L" + destination)
      .attr("stroke", "#0c5549").attr("stroke-width", 2).attr("stroke-dasharray", "5 3").attr("vector-effect", "non-scaling-stroke").lower();
    const rings = badge ? [destination] : destination ? [point, destination] : [point];
    g.selectAll("circle").data(rings).join("circle").attr("cx", p => p[0]).attr("cy", p => p[1])
      .attr("r", p => (p === destination ? 10 : 18) / k)
      .attr("stroke", "#1cbaa7").attr("stroke-width", 3).attr("vector-effect", "non-scaling-stroke");
  }
  return { render, syncScale, positionFrontLabels, cancelDrag, hoverUnit };
}
