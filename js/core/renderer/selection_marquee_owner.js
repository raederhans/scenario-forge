function spacedLassoPoints(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) >= 3;
}

export function createSelectionMarqueeOwner({
  state, surfaceHost, getScreenPoint, isPointPickActive, getTerritoryInteraction = () => null,
  query, add, warnIndexUnavailable, suppressNextClick,
}) {
  let session = null;
  let frame = null;
  let preview = null;
  let spaceHeld = false;

  function isAvailable(territory) {
    return state.currentTool === "select" && !isPointPickActive(state) && !state.intensityFieldTool?.active
      && !state.specialZoneEditor?.active && !state.operationalLineEditor?.active && !state.operationGraphicsEditor?.active
      && !state.unitCounterEditor?.active && !state.mapLabelEditor?.active
      && !(territory && (territory.busy || territory.sampling || state.startupReadonly
        || state.bootBlocking || state.scenarioApplyInFlight));
  }

  function isSessionCurrent() {
    const territory = getTerritoryInteraction();
    const { x, y, k } = state.zoomTransform;
    const transform = session.transform;
    return isAvailable(territory) && territory === session.territory
      && territory?.selectionShape === session.selectionShape && state.sceneGeneration === session.sceneGeneration
      && x === transform.x && y === transform.y && k === transform.k;
  }

  function down(event) {
    if (session || spaceHeld || event.defaultPrevented || event.button !== 0) return false;
    const territory = getTerritoryInteraction();
    if (!isAvailable(territory)) return false;
    const selectionShape = territory?.selectionShape;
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
      id: event.pointerId, node, type, points: [start], dragging: false, territory, selectionShape,
      sceneGeneration: state.sceneGeneration, transform: { ...state.zoomTransform },
      subtract: !!territory && !!event.altKey,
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
    const { points, type, subtract, territory } = session;
    const color = subtract ? "#ef4444" : "#2563eb";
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
    update(event);
    const { points, type, dragging, territory, subtract, transform } = session;
    release();
    if (dragging) {
      suppressNextClick();
      const { x, y, k } = transform;
      const ids = query({ type, points: points.map(([sx, sy]) => [(sx - x) / k, (sy - y) / k]) }, { territory });
      if (ids === null) warnIndexUnavailable();
      else add(ids, { subtract });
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
    const territory = getTerritoryInteraction();
    if (!territory?.selectionShape || !isAvailable(territory) || event.target !== surfaceHost.getMapContainer()) return;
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
    const territory = getTerritoryInteraction();
    return !spaceHeld && !!territory?.selectionShape && isAvailable(territory);
  }

  return { down, move, end, cancel, reset, blocksZoom, handleKeyDown, handleKeyUp, wantsTouch,
    get active() { return !!session; },
  };
}
