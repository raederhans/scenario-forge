const DEFAULT_MIN_ZOOM_SCALE = 0.35;
const DEFAULT_MAX_ZOOM_SCALE = 50;
const DEFAULT_RENDER_PHASE_INTERACTING = "interacting";
const DEFAULT_RENDER_PHASE_SETTLING = "settling";

function requireFunction(owner, name, ownerName) {
  const value = owner?.[name];
  if (typeof value !== "function") {
    throw new TypeError(`Zoom interaction lifecycle owner requires ${ownerName}.${name}.`);
  }
  return value;
}

export function createZoomInteractionLifecycleOwner({
  state = {},
  constants = {},
  getters = {},
  helpers = {},
  effects = {},
} = {}) {
  void state;
  const {
    minZoomScale = DEFAULT_MIN_ZOOM_SCALE,
    maxZoomScale = DEFAULT_MAX_ZOOM_SCALE,
    renderPhaseInteracting = DEFAULT_RENDER_PHASE_INTERACTING,
    renderPhaseSettling = DEFAULT_RENDER_PHASE_SETTLING,
  } = constants;

  let currentZoomBehavior = null;
  let gestureStartTransform = null;
  let gestureActive = false;
  let frameGeneration = 0;
  let disposed = false;
  let mousePointer = null;
  let zoomTarget = null;
  let overlayRoot = null;
  const updateMap = requireFunction(effects, "updateMap", "effects");

  // Interactive symbols sit above (and are siblings of) the map's zoom rect.
  // Reuse that rect's D3 wheel gesture so the mouse anchor, zoom bounds and
  // gesture state remain continuous when the pointer crosses a symbol.
  function handleOverlayWheel(event) {
    if (disposed || event.defaultPrevented || !event.target?.closest?.(
      ".division-layer, .unit-counters-layer, .operational-lines-layer, .operation-graphics-layer, .operation-graphics-editor-layer",
    )) return;
    const node = zoomTarget.node();
    zoomTarget.on("wheel.zoom")?.call(node, event, node.__data__);
  }

  function detachOverlayWheel() {
    overlayRoot?.removeEventListener("wheel", handleOverlayWheel);
    overlayRoot = null;
  }

  function rememberMousePointer(event) {
    mousePointer = event.pointerType === "mouse" && event.button === 0
      ? { node: event.currentTarget, id: event.pointerId }
      : null;
  }

  function releaseMousePointer() {
    const pointer = mousePointer;
    mousePointer = null;
    if (pointer?.node.hasPointerCapture?.(pointer.id)) {
      pointer.node.releasePointerCapture(pointer.id);
    }
  }

  function getD3() {
    return typeof getters.getD3 === "function" ? getters.getD3() : null;
  }

  function getInteractionRect() {
    return typeof getters.getInteractionRect === "function" ? getters.getInteractionRect() : null;
  }

  function getZoomBehavior() {
    return typeof getters.getZoomBehavior === "function" ? getters.getZoomBehavior() : currentZoomBehavior;
  }

  function getZoomIdentity() {
    if (typeof getters.getZoomIdentity === "function") {
      return getters.getZoomIdentity();
    }
    return getD3()?.zoomIdentity;
  }

  function getViewportSize() {
    return {
      width: Number(getters.getWidth?.() || 0),
      height: Number(getters.getHeight?.() || 0),
    };
  }

  function cloneTransform(transform) {
    if (typeof helpers.cloneZoomTransform === "function") {
      return helpers.cloneZoomTransform(transform);
    }
    return transform;
  }

  function shouldAllowZoomEvent(event) {
    return typeof helpers.shouldAllowZoomEvent === "function"
      ? helpers.shouldAllowZoomEvent(event)
      : true;
  }

  function getNowMs() {
    return typeof helpers.nowMs === "function" ? helpers.nowMs() : Date.now();
  }

  function requestFrame(callback) {
    if (typeof helpers.requestAnimationFrame === "function") {
      return helpers.requestAnimationFrame(callback);
    }
    if (typeof globalThis.requestAnimationFrame === "function") {
      return globalThis.requestAnimationFrame(callback);
    }
    throw new Error("Zoom interaction lifecycle owner requires requestAnimationFrame.");
  }

  function getCurrentTransform() {
    return getters.getZoomTransform?.() || getZoomIdentity();
  }

  function getPendingZoomTransform() {
    return getters.getPendingZoomTransform?.() || null;
  }

  function getZoomGestureStartTransform() {
    return getters.getZoomGestureStartTransform?.() || null;
  }

  function isZoomRenderScheduled() {
    return !!getters.isZoomRenderScheduled?.();
  }

  function scheduleLatestZoomTransformFlush() {
    const generation = frameGeneration;
    requestFrame(() => {
      if (disposed || generation !== frameGeneration) return;
      flushLatestZoomTransform();
    });
  }

  function transformsEqual(left, right) {
    return !!left && !!right
      && Number(left.x) === Number(right.x)
      && Number(left.y) === Number(right.y)
      && Number(left.k) === Number(right.k);
  }

  function handleZoomStart(event = {}) {
    if (disposed) return;
    // Chromium can suppress mouseup over a disabled HTML control, even for
    // D3's window capture listener. Retarget an accepted mouse pan to its map
    // surface so D3 receives the native mouseup and finishes its own gesture.
    // Capture only after D3 accepts mousedown; brush, touch and wheel keep their
    // existing routing. pointerdown supplies the ID that MouseEvent lacks.
    if (event.sourceEvent?.type === "mousedown") {
      mousePointer?.node.setPointerCapture?.(mousePointer.id);
    }
    frameGeneration += 1;
    gestureStartTransform = cloneTransform(getCurrentTransform());
    gestureActive = false;
    effects.setPendingZoomTransform?.(null);
    effects.setZoomRenderScheduled?.(false);
  }

  function activateGesture() {
    if (gestureActive) return;
    gestureActive = true;
    gestureStartTransform ||= cloneTransform(getCurrentTransform());
    effects.clearRenderPhaseTimer?.();
    effects.cancelExactAfterSettleRefresh?.();
    effects.setZoomGestureStartTransform?.(gestureStartTransform);
    effects.setZoomGestureScaleDelta?.(0);
    effects.setPendingExactPoliticalFastFrame?.(false);
    effects.notifyGestureStarted?.();
    effects.setRenderPhase?.(renderPhaseInteracting);
    effects.requestInteractionBorderSnapshot?.(gestureStartTransform);
    effects.renderHoverOverlayIfNeeded?.({ force: true, eventType: "zoom-start" });
    effects.dismissOnboardingHint?.();
  }

  function constrainedEventTransform(transform) {
    const constrained = helpers.constrainCamera?.(transform) || transform;
    // zoom.transform and transition interpolation bypass D3's constrain callback.
    if (constrained !== transform) getInteractionRect().node().__zoom = constrained;
    return constrained;
  }

  function handleZoom(event = {}) {
    if (disposed || !event.transform) return;
    const transform = constrainedEventTransform(event.transform);
    if (!gestureActive && transformsEqual(transform, getCurrentTransform())) return;
    activateGesture();
    effects.setPendingZoomTransform?.(transform);
    if (isZoomRenderScheduled()) return;
    effects.setZoomRenderScheduled?.(true);
    scheduleLatestZoomTransformFlush();
  }

  function flushLatestZoomTransform() {
    if (disposed) return;
    const generation = frameGeneration;
    const nextTransform = getPendingZoomTransform();
    effects.setPendingZoomTransform?.(null);
    if (nextTransform && !transformsEqual(nextTransform, getCurrentTransform())) {
      updateMap(nextTransform);
    }
    if (disposed || generation !== frameGeneration) return;
    if (getPendingZoomTransform()) {
      scheduleLatestZoomTransformFlush();
      return;
    }
    effects.setZoomRenderScheduled?.(false);
  }

  function handleZoomEnd(event = {}) {
    if (disposed) return;
    releaseMousePointer();
    const endTransform = constrainedEventTransform(event.transform || getPendingZoomTransform() || getCurrentTransform());
    if (!gestureActive && !transformsEqual(endTransform, getCurrentTransform())) activateGesture();
    frameGeneration += 1;
    effects.setPendingZoomTransform?.(null);
    effects.setZoomRenderScheduled?.(false);
    if (!gestureActive) {
      gestureStartTransform = null;
      return;
    }
    effects.setRenderPhase?.(renderPhaseSettling);
    if (!transformsEqual(endTransform, getCurrentTransform())) updateMap(endTransform);
    const startK = Math.max(0.0001, Number(getZoomGestureStartTransform()?.k || endTransform?.k || 1));
    const endK = Math.max(0.0001, Number(endTransform?.k || startK));
    effects.setZoomGestureScaleDelta?.(Math.abs(Math.log2(endK / startK)));
    effects.setZoomGestureEndedAt?.(getNowMs());
    effects.setPendingExactPoliticalFastFrame?.(true);
    effects.scheduleScenarioChunkRefresh?.({
      reason: "zoom-end",
      delayMs: 0,
    });
    effects.scheduleRenderPhaseIdle?.();
    gestureActive = false;
    gestureStartTransform = null;
  }

  function initZoom() {
    releaseMousePointer();
    detachOverlayWheel();
    zoomTarget?.on("pointerdown.zoomCapture", null);
    disposed = false;
    const d3 = getD3();
    const rect = getInteractionRect();
    const node = typeof rect?.node === "function" ? rect.node() : null;
    if (!d3) throw new Error("Zoom interaction lifecycle owner requires d3.");
    if (!rect || !node) throw new Error("Zoom interaction lifecycle owner requires an interaction rect node.");
    if (typeof d3.zoom !== "function") throw new Error("Zoom interaction lifecycle owner requires d3.zoom.");
    if (typeof d3.select !== "function") throw new Error("Zoom interaction lifecycle owner requires d3.select.");

    const { width, height } = getViewportSize();
    const zoomBehavior = d3.zoom()
      .scaleExtent([minZoomScale, maxZoomScale])
      .extent([[0, 0], [width, height]])
      .filter((event) => shouldAllowZoomEvent(event))
      .on("start", handleZoomStart)
      .on("zoom", handleZoom)
      .on("end", handleZoomEnd);

    currentZoomBehavior = zoomBehavior;
    effects.setZoomBehavior?.(zoomBehavior);
    effects.updateZoomTranslateExtent?.();
    zoomTarget = d3.select(node);
    zoomTarget.call(zoomBehavior);
    overlayRoot = node.ownerSVGElement;
    overlayRoot?.addEventListener("wheel", handleOverlayWheel, { passive: false });
    zoomTarget.on("dblclick.zoom", null);
    zoomTarget.on("pointerdown.zoomCapture", rememberMousePointer);
    effects.resetZoomToFit?.();
    // Align D3 with the fitted transform without emitting a zoom gesture: the
    // first frame has not been painted yet, so a gesture here would only run a
    // full interaction render (and border snapshot capture) nobody can see.
    effects.enforceZoomConstraints?.({ suppressRender: true });
    return getZoomBehavior();
  }

  function dispose() {
    releaseMousePointer();
    detachOverlayWheel();
    zoomTarget?.on("pointerdown.zoomCapture", null);
    zoomTarget = null;
    disposed = true;
    frameGeneration += 1;
    gestureActive = false;
    gestureStartTransform = null;
    effects.setPendingZoomTransform?.(null);
    effects.setZoomRenderScheduled?.(false);
    currentZoomBehavior = null;
    effects.setZoomBehavior?.(null);
  }

  return Object.freeze({
    initZoom,
    flushLatestZoomTransform,
    getZoomBehavior,
    dispose,
  });
}
