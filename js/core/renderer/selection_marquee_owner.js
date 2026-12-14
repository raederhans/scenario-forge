import { startEditorTiming } from "../perf/editor_feedback.js";

function spacedLassoPoints(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) >= 3;
}

export function createSelectionMarqueeOwner({
  state, surfaceHost, getScreenPoint, isPointPickActive, getTerritoryInteraction = () => null,
  getDivisionInteraction = () => null,
  query, add, warnIndexUnavailable, suppressNextClick,
}) {
  let session = null;
  let frame = null;
  let preview = null;
  let spaceHeld = false;

  function interactions() {
    const division = getDivisionInteraction();
    return { division, territory: division ? null : getTerritoryInteraction() };
  }

  function isAvailable({ territory, division }) {
    return state.currentTool === "select" && !isPointPickActive(state) && !state.intensityFieldTool?.active
      && !state.specialZoneEditor?.active && !state.operationalLineEditor?.active && !state.operationGraphicsEditor?.active
      && !state.unitCounterEditor?.active && !state.mapLabelEditor?.active
      && !territory?.busy && !territory?.sampling && !division?.borderPicking
      && !((territory || division) && (state.startupReadonly || state.bootBlocking || state.scenarioApplyInFlight));
  }

  function isSessionCurrent() {
    const scope = interactions();
    const { territory, division } = scope;
    const { x, y, k } = state.zoomTransform;
    const transform = session.transform;
    return isAvailable(scope) && territory === session.territory && division === session.division
      && (division || territory)?.selectionShape === session.selectionShape && state.sceneGeneration === session.sceneGeneration
      && x === transform.x && y === transform.y && k === transform.k;
  }

  function down(event) {
    if (session || spaceHeld || event.defaultPrevented || event.button !== 0) return false;
    const scope = interactions();
    const { territory, division } = scope;
    if (!isAvailable(scope)) return false;
    const selectionShape = (division || territory)?.selectionShape;
    const platform = globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || "";
    const modified = event.pointerType === "mouse" && (event.metaKey || (event.ctrlKey && !/^mac/i.test(platform)));
    const type = modified ? (event.shiftKey ? "lasso" : "rect") : selectionShape;
    if (type !== "rect" && type !== "lasso") return false;
    event.preventDefault();
    const node = surfaceHost.getInteractionRect().node();
    node.setPointerCapture(event.pointerId);
    surfaceHost.getMapContainer().focus({ preventScroll: true });
    const start = getScreenPoint(event);
    session = {
      id: event.pointerId, node, type, points: [start], dragging: false, territory, division, selectionShape,
      sceneGeneration: state.sceneGeneration, transform: { ...state.zoomTransform },
      subtract: !!(territory || division) && !!event.altKey,
    };
    return true;
  }

  function update(event) {
    const point = getScreenPoint(event);
    const { points, type } = session;
    const [x, y] = points[0];
    if (!session.dragging && Math.hypot(point[0] - x, point[1] - y) <= 4) return;
    session.dragging = true;
    if (type === "rect") {
      points[1] = point;
    } else {
      if (points.length === 2000) {
        const reduced = [points[0]];
        for (let i = 2; i < points.length; i += 2) {
          if (spacedLassoPoints(points[i], reduced.at(-1))) reduced.push(points[i]);
        }
        session.points = reduced;
      }
      if (spacedLassoPoints(point, session.points.at(-1))) session.points.push(point);
    }
  }

  function draw() {
    frame = null;
    const { points, type, subtract, territory, division } = session;
    const color = subtract ? "#ef4444" : division ? "#e89e20" : "#2563eb";
    preview ??= surfaceHost.getSelectionMarqueeGroup().append("path")
      .attr("fill", color).attr("fill-opacity", 0.14).attr("fill-rule", "evenodd")
      .attr("stroke", territory ? (subtract ? "#ffd2ac" : "#b9e8ff") : color)
      .attr("stroke-dasharray", "5 3").attr("pointer-events", "none");
    const [a, b] = points;
    preview.attr("d", type === "rect" ? `M${a}H${b[0]}V${b[1]}H${a[0]}Z` : `M${points.join("L")}Z`);
  }

  function move(event) {
    if (!session || session.id !== event.pointerId) return false;
    if (!isSessionCurrent()) return cancel(event);
    update(event);
    if (session.dragging && frame === null) frame = requestAnimationFrame(draw);
    return true;
  }

  function release() {
    const { id, node } = session;
    session = null;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    preview?.remove();
    preview = null;
    if (node.hasPointerCapture(id)) node.releasePointerCapture(id);
  }

  function cancel(event) {
    if (!session || (event?.pointerId != null && event.pointerId !== session.id)) return false;
    release();
    suppressNextClick();
    return true;
  }

  function end(event) {
    if (!session || session.id !== event.pointerId) return false;
    if (event.type !== "pointerup" || !isSessionCurrent()) return cancel(event);
    const finish = startEditorTiming("selection-release", { scenarioId: state.activeScenarioId });
    update(event);
    const { points, type, dragging, territory, division, subtract, transform } = session;
    release();
    if (dragging) {
      suppressNextClick();
      const { x, y, k } = transform;
      const shape = { type, points: points.map(([sx, sy]) => [(sx - x) / k, (sy - y) / k]) };
      const ids = query(shape, division ? { territory: null, division } : { territory });
      if (ids === null) warnIndexUnavailable();
      else add(ids, division ? { subtract, territory: null, division } : { subtract });
      finish({ shape: type, points: points.length, hits: ids?.length ?? null, subtract,
        scope: division ? "division" : territory ? "territory" : "land" }, true);
    }
    return true;
  }

  function blocksZoom(event) {
    if (!session) return false;
    if (event.type === "wheel") event.preventDefault();
    return true;
  }

  function setSpaceHeld(held) {
    if (spaceHeld === held) return;
    spaceHeld = held;
    surfaceHost.getMapContainer()?.classList.toggle("territory-pan", held);
  }

  function handleKeyDown(event) {
    if (event.defaultPrevented || event.key !== " " || event.altKey || event.ctrlKey || event.metaKey) return;
    const scope = interactions();
    if (!(scope.division || scope.territory)?.selectionShape || !isAvailable(scope)
      || event.target !== surfaceHost.getMapContainer()) return;
    event.preventDefault();
    cancel();
    setSpaceHeld(true);
  }

  function handleKeyUp(event) {
    if (event.key === " ") setSpaceHeld(false);
  }

  function reset() {
    cancel();
    setSpaceHeld(false);
  }

  function wantsTouch() {
    const scope = interactions();
    return !spaceHeld && !!(scope.division || scope.territory)?.selectionShape && isAvailable(scope);
  }

  return { down, move, end, cancel, reset, blocksZoom, handleKeyDown, handleKeyUp, wantsTouch,
    get active() { return !!session; },
  };
}
