import { startEditorTiming } from "../perf/editor_feedback.js";
import { isMapPointPickActive } from "../map_point_picker.js";
import { applyFeaturePaintBatchesState, applyFeaturePaintState } from "../state/color_state.js";

export function isBrushPanGesture(state, event) {
  return !!(state.brushModeEnabled && (state.divisionEditor?.active || isMapPointPickActive(state) || event?.shiftKey || state.brushPanModifierActive));
}

// The existing transparent interaction canvas can carry opaque water fills
// between samples. Only borrow already-projected paths, never build a second
// water layer or retain geometry here. A miss uses the ordinary scene draw.
export function createBrushWaterPreview({ getContext, getFrameKey, getFill, applyTransform }) {
  let visible = null;
  function clear() {
    if (!visible) return;
    const { context } = visible;
    visible = null;
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    } finally {
      context.restore();
    }
  }
  function clearIfStale() {
    if (visible && (visible.context !== getContext() || visible.key !== getFrameKey())) clear();
  }
  function paint(ids) {
    const context = getContext();
    const key = context && getFrameKey();
    if (!key || !context.canvas?.width || !context.canvas.height) {
      clear();
      return false;
    }
    if (visible && (visible.context !== context || visible.key !== key)) clear();
    const fills = [];
    for (const id of ids) {
      const fill = getFill(id);
      if (!fill?.path || !fill.color) {
        clear();
        return false;
      }
      fills.push(fill);
    }
    if (!fills.length) return false;
    visible = { context, key };
    context.save();
    try {
      applyTransform(context);
      context.globalAlpha = 1;
      context.globalCompositeOperation = "source-over";
      for (const { path, color } of fills) {
        context.fillStyle = color;
        context.fill(path);
      }
    } finally {
      context.restore();
    }
    return true;
  }
  return { paint, clearIfStale, clear };
}

export function createBrushInteractionSessionOwner(runtimeState, {
  getBrushSession,
  setBrushSession,
  suppressNextClick,
  getContext,
  nowMs,
  captureHistoryState,
  pushHistoryEntry,
  addRecentColor,
  markDirty,
  refreshSidebarAfterPaint,
  requestRendererRender,
  flushBrushPatchPreview,
  canQueueBrushCommit,
  cancelBrushPatchPreview,
  refreshColorState,
  noteRenderAction,
  getHitFromEvent,
  getStrategicOverlayRuntimeOwner,
  getSpecialZoneMembershipTool,
  getSpecialZoneMembershipBrushMode,
  blockStartupReadonlyInteraction,
  handlePhysicalIntensityPointerDown,
  handlePhysicalIntensityPointerMove,
  isBrushNavigationModifier,
  resolveBrushLandIds,
  getBrushLandColor,
  getBrushWaterColor,
  refreshResolvedColorsForFeatures,
  hasLandPreview = () => false,
  previewWater = () => false,
  requestInteractionRender,
}) {
  function ensureBrushSession(event) {
    let brushSession = getBrushSession();
    if (brushSession) return brushSession;
    brushSession = {
      active: true,
      pointerId: event.pointerId,
      inputStartedAt: nowMs(),
      dragging: false,
      startX: Number(event?.clientX || 0),
      startY: Number(event?.clientY || 0),
      lastX: Number(event.clientX || 0),
      lastY: Number(event.clientY || 0),
      affectedFeatureIds: new Set(),
      affectedWaterRegionIds: new Set(),
      affectedSpecialRegionIds: new Set(),
      before: {},
      changed: false,
    };
    setBrushSession(brushSession);
    return brushSession;
  }

  function cancelBrushSession() {
    const current = getBrushSession();
    if (!current) return;
    cancelBrushPatchPreview();
    setBrushSession(null);
    suppressNextClick();
    if (!current.changed) return;
    for (const [id, color] of Object.entries(current.before.visualOverrides || {})) {
      applyFeaturePaintState(runtimeState, [id], color, { remove: color === null });
    }
    for (const [id, color] of Object.entries(current.before.waterRegionOverrides || {})) {
      if (color === null) delete runtimeState.waterRegionOverrides[id];
      else runtimeState.waterRegionOverrides[id] = color;
    }
    refreshColorState({ renderNow: false });
    requestRendererRender("brush-cancel", { flush: true });
  }

  function handleBrushPointerEnd(event) {
    const current = getBrushSession();
    if (!current || current.pointerId !== event.pointerId) return;
    if (event.type === "pointercancel" || event.type === "lostpointercapture") cancelBrushSession();
    else flushBrushSession();
  }

  function flushBrushSession() {
    const actionStart = nowMs();
    const current = getBrushSession();
    if (!current) return;
    const finish = current.dragging && current.changed
      ? startEditorTiming("brush-release", { scenarioId: runtimeState.activeScenarioId }) : null;
    flushBrushPatchPreview?.(current);
    setBrushSession(null);
    if (current.dragging) {
      suppressNextClick();
    }
    if (!current.dragging || !current.changed) return;
    const featureIds = Array.from(current.affectedFeatureIds);
    const waterRegionIds = Array.from(current.affectedWaterRegionIds);
    const specialRegionIds = Array.from(current.affectedSpecialRegionIds);
    const after = captureHistoryState({ featureIds, waterRegionIds, specialRegionIds });
    pushHistoryEntry({
      kind: runtimeState.currentTool === "eraser" ? "brush-erase" : "brush-fill",
      before: current.before,
      after,
      meta: {
        affectsSovereignty: false,
      },
    });
    if (runtimeState.currentTool !== "eyedropper") {
      addRecentColor(runtimeState.selectedColor);
    }
    markDirty("brush-stroke");
    refreshSidebarAfterPaint({
      featureIds,
      waterRegionIds,
      specialRegionIds,
    });
    // Commit history synchronously. Only a fully previewed land stroke
    // may share the pending renderer frame with another edit.
    const queued = !!(featureIds.length && !waterRegionIds.length && !specialRegionIds.length
      && canQueueBrushCommit?.(current) && requestRendererRender("brush-stroke", { flush: false }));
    if (!queued) requestRendererRender("brush-stroke", { flush: true });
    finish?.({ count: featureIds.length + waterRegionIds.length + specialRegionIds.length, queued }, true);
    noteRenderAction("brush-stroke", actionStart);
  }

  function applySpecialZoneMembershipDragHit(event) {
    const hit = getHitFromEvent(event, {
      enableSnap: false,
      snapPx: 0,
      eventType: "special-zone-membership-drag",
    });
    const featureId = hit?.targetType === "land" ? String(hit.id || "").trim() : "";
    if (!featureId || !runtimeState.landIndex?.has(featureId)) return false;
    return getStrategicOverlayRuntimeOwner().applySpecialZoneMembershipDragFeature(featureId);
  }

  function flushSpecialZoneMembershipDragSession() {
    const result = getStrategicOverlayRuntimeOwner().finishSpecialZoneMembershipDrag();
    if (result?.active) suppressNextClick();
  }

  function handleSpecialZoneMembershipPointerDown(event) {
    if (runtimeState.currentTool !== "special-zone-membership") return false;
    const membershipTool = getSpecialZoneMembershipTool();
    if (membershipTool !== "brush" && !event?.shiftKey && !event?.altKey) return false;
    if ((event.buttons & 1) !== 1) return true;
    const started = getStrategicOverlayRuntimeOwner().beginSpecialZoneMembershipDrag({
      membershipTool,
      brushMode: getSpecialZoneMembershipBrushMode(),
      altKey: !!event?.altKey,
    });
    if (!started) return true;
    if (event?.preventDefault) event.preventDefault();
    applySpecialZoneMembershipDragHit(event);
    return true;
  }

  function handleBrushPointerDown(event) {
    if (runtimeState.divisionEditor?.active || isMapPointPickActive(runtimeState)) return;
    if (runtimeState.startupReadonly) {
      if (event?.preventDefault) event.preventDefault();
      blockStartupReadonlyInteraction();
      return;
    }
    if (handlePhysicalIntensityPointerDown(event)) return;
    if (handleSpecialZoneMembershipPointerDown(event)) return;
    if (event.altKey && (runtimeState.currentTool === "fill" || runtimeState.currentTool === "eraser")) return;
    if (runtimeState.mapLabelEditor?.active || !runtimeState.brushModeEnabled || runtimeState.currentTool === "eyedropper" || runtimeState.currentTool === "select" || runtimeState.specialZoneEditor?.active) return;
    if (isBrushNavigationModifier(event)) return;
    if ((event.buttons & 1) !== 1) return;
    if (event?.preventDefault) event.preventDefault();
    const current = ensureBrushSession(event);
    if (event.pointerType === "touch" || event.pointerType === "pen") {
      current.dragging = true;
      handleBrushPointerMove(event);
    }
  }

  // All samples in one pointer event share the same tool and paint policy.
  // Keep every geographic hit, then publish the new colors once, synchronously.
  function applyBrushSamples(session, land, water) {
    const remove = runtimeState.currentTool === "eraser";
    const featureIds = [];
    if (land.size) {
      const paint = applyFeaturePaintBatchesState(runtimeState, [
        { ids: land, color: remove ? null : getBrushLandColor() },
      ]);
      for (const id of paint.featureIds) {
        // Visit a matching parcel only once, but keep it out of refresh,
        // cancellation and undo. A stroke may cross thousands of these.
        if (!Object.hasOwn(paint.before, id)) {
          (session.unchangedFeatureIds ||= new Set()).add(id);
          continue;
        }
        featureIds.push(id);
        session.affectedFeatureIds.add(id);
        (session.before.visualOverrides ||= {})[id] = paint.before[id];
      }
    }
    if (!featureIds.length && !water.size) return false;
    if (water.size) {
      const waterRegionIds = [...water];
      const before = captureHistoryState({ featureIds: [], waterRegionIds });
      Object.assign(session.before.waterRegionOverrides ||= {}, before.waterRegionOverrides);
      for (const id of waterRegionIds) {
        if (remove) delete runtimeState.waterRegionOverrides[id];
        else runtimeState.waterRegionOverrides[id] = getBrushWaterColor(id);
        runtimeState.selectedWaterRegionId = id;
        session.affectedWaterRegionIds.add(id);
      }
    }
    session.changed = true;
    if (featureIds.length) {
      refreshResolvedColorsForFeatures(featureIds, {
        inputStartedAt: session.patchPreviewStarted ? 0 : session.inputStartedAt,
        inputLabel: remove ? "brush-erase-feature-color" : "brush-fill-feature-color",
        coalescePatchPreview: session.patchPreviewStarted === true,
      });
      session.patchPreviewStarted = true;
    }
    return true;
  }

  function handleBrushPointerMove(event) {
    if (runtimeState.divisionEditor?.active || isMapPointPickActive(runtimeState) || runtimeState.startupReadonly) {
      return;
    }
    const current = getBrushSession();
    if (current && current.pointerId !== event.pointerId && !(current.pointerId == null && event.pointerType === "mouse")) return;
    if (handlePhysicalIntensityPointerMove(event)) return;
    if (getStrategicOverlayRuntimeOwner().hasSpecialZoneMembershipDragSession()) {
      if ((event.buttons & 1) !== 1) {
        flushSpecialZoneMembershipDragSession();
        return;
      }
      if (applySpecialZoneMembershipDragHit(event)) {
        requestInteractionRender("special-zone-membership-drag");
      }
      return;
    }
    const brushSession = getBrushSession();
    if (!brushSession || runtimeState.mapLabelEditor?.active || !runtimeState.brushModeEnabled || runtimeState.currentTool === "eyedropper" || runtimeState.currentTool === "select" || runtimeState.specialZoneEditor?.active) {
      return;
    }
    if ((event.buttons & 1) !== 1) {
      flushBrushSession();
      return;
    }
    if (isBrushNavigationModifier(event)) {
      brushSession.lastX = event.clientX;
      brushSession.lastY = event.clientY;
      return;
    }
    const samples = event.getCoalescedEvents?.() || [];
    if (!brushSession.dragging) {
      const beyondThreshold = point => Math.hypot(point.clientX - brushSession.startX, point.clientY - brushSession.startY) > 3;
      if (!beyondThreshold(event) && !samples.some(beyondThreshold)) return;
    }
    const land = new Set(), water = new Set();
    const visited = id => brushSession.affectedFeatureIds.has(id) || brushSession.unchangedFeatureIds?.has(id);
    let remaining = 64;
    function paint(point) {
      remaining--;
      const hit = getHitFromEvent(point, { enableSnap: false, snapPx: 0, eventType: "brush" });
      if (!hit?.id || hit.targetType === "special") return;
      if (hit.targetType === "water") {
        const id = String(hit.id).trim();
        if (id && !brushSession.affectedWaterRegionIds.has(id)) water.add(id);
        return;
      }
      if (land.has(hit.id) || (runtimeState.interactionGranularity !== "country"
        && visited(hit.id))) return;
      for (const id of resolveBrushLandIds(hit)) {
        if (!visited(id)) land.add(id);
      }
    }
    if (!brushSession.dragging) paint({ clientX: brushSession.lastX, clientY: brushSession.lastY });
    brushSession.dragging = true;
    const count = Math.min(samples.length + 1, remaining);
    for (let i = 1; i <= count; i++) {
      const point = i === count ? event : samples[Math.floor((i - 1) * samples.length / (count - 1))];
      const x = point.clientX - brushSession.lastX;
      const y = point.clientY - brushSession.lastY;
      const steps = Math.min(remaining - (count - i), Math.max(1, Math.ceil(Math.hypot(x, y) / 4)));
      for (let step = 1; step < steps; step++) {
        paint({ clientX: brushSession.lastX + x * step / steps, clientY: brushSession.lastY + y * step / steps });
      }
      paint(point);
      brushSession.lastX = point.clientX;
      brushSession.lastY = point.clientY;
    }
    if (!land.size && !water.size) return;
    if (!applyBrushSamples(brushSession, land, water)) return;
    if (!getContext()) return;
    // Mixed events need coverage for both kinds of hit. The release still
    // commits all changes together and draws the exact scene.
    const waterCovered = !water.size || previewWater(water);
    if (!waterCovered || (land.size && !hasLandPreview(brushSession))) {
      requestInteractionRender("brush-preview");
    }
  }

  return Object.freeze({
    cancelBrushSession,
    handleBrushPointerEnd,
    flushBrushSession,
    flushSpecialZoneMembershipDragSession,
    handleBrushPointerDown,
    handleBrushPointerMove,
  });
}
