import { completeMapPointPick, isMapPointPickActive } from "../map_point_picker.js";
import { setClickSelectedColorState } from "../state/actions/renderer_interaction_actions.js";

export function createPickedColorHandler(state, { selectTool, notifyPicked }) {
  return (color) => {
    setClickSelectedColorState(state, color);
    state.updateSwatchUIFn?.();
    if (state.currentTool === "eyedropper") {
      selectTool(state.eyedropperPreviousTool || "fill");
      notifyPicked();
    }
  };
}

export function isCityInspectionEnabled(state, territory, event) {
  return state.currentTool === "select" && !state.startupReadonly
    && !state.specialZoneEditor?.active && !state.operationalLineEditor?.active
    && !state.operationGraphicsEditor?.active && !state.mapLabelEditor?.active
    && !state.unitCounterEditor?.active && !state.divisionEditor?.active
    && !isMapPointPickActive(state)
    && !(event?.detail >= 2 || event?.ctrlKey || event?.metaKey || event?.shiftKey || event?.altKey)
    && (!territory || (territory.mode === "inspect" && !territory.busy && !territory.sampling));
}

const RESOLVED_HIT_KEYS = [
  "targetType",
  "id",
  "countryCode",
  "runtimeCountryCode",
];

const READONLY_MODIFIER_KEYS = [
  "ctrlKey",
  "metaKey",
  "shiftKey",
  "altKey",
];

const TARGET_KINDS = new Set(["land", "water", "special"]);

function requireExactDataRecord(value, expectedKeys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object with exact scalar keys.`);
  }
  const ownKeys = Reflect.ownKeys(value);
  if (
    ownKeys.length !== expectedKeys.length
    || !expectedKeys.every((key) => ownKeys.includes(key))
  ) {
    throw new TypeError(`${label} must contain exactly: ${expectedKeys.join(", ")}.`);
  }
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new TypeError(`${label}.${key} must be an enumerable data value.`);
    }
  }
}

function requireNullableString(value, label) {
  if (value !== null && typeof value !== "string") {
    throw new TypeError(`${label} must be a string or null.`);
  }
}

function normalizeIdentity(value) {
  return value === null || value.trim().length === 0 ? null : value;
}

export function resolveClickSelectionDecision(resolvedHit, readonlyModifiers, currentTool = "select") {
  requireExactDataRecord(resolvedHit, RESOLVED_HIT_KEYS, "resolvedHit");
  requireExactDataRecord(readonlyModifiers, READONLY_MODIFIER_KEYS, "readonlyModifiers");

  requireNullableString(resolvedHit.targetType, "resolvedHit.targetType");
  if (resolvedHit.targetType !== null && !TARGET_KINDS.has(resolvedHit.targetType)) {
    throw new TypeError("resolvedHit.targetType must be land, water, special, or null.");
  }
  for (const key of ["id", "countryCode", "runtimeCountryCode"]) {
    requireNullableString(resolvedHit[key], `resolvedHit.${key}`);
  }
  for (const key of READONLY_MODIFIER_KEYS) {
    if (typeof readonlyModifiers[key] !== "boolean") {
      throw new TypeError(`readonlyModifiers.${key} must be a boolean.`);
    }
  }

  const target = resolvedHit.targetType === null
    ? { kind: "empty" }
    : {
        kind: resolvedHit.targetType,
        id: normalizeIdentity(resolvedHit.id),
        countryCode: normalizeIdentity(resolvedHit.countryCode),
        runtimeCountryCode: normalizeIdentity(resolvedHit.runtimeCountryCode),
      };
  const decision = {
    devSelectionRequested: currentTool === "select" && target.kind === "land"
      && (readonlyModifiers.ctrlKey || readonlyModifiers.metaKey || readonlyModifiers.shiftKey),
  };
  return { decision, target };
}

function requireFunction(candidate, label) {
  if (typeof candidate !== "function") throw new TypeError(`${label} must be a function.`);
  return candidate;
}

function requirePorts(group, names, label) {
  return Object.freeze(Object.fromEntries(names.map((name) => [name, requireFunction(group[name], `${label}.${name}`)])));
}

const CLICK_SELECTION_SERVICE_NAMES = Object.freeze([
  "appendOperationalLineVertexFromEvent",
  "appendOperationGraphicVertexFromEvent",
  "appendSpecialZoneVertexFromEvent",
  "applyFacilityInfoCardState",
  "commitVisualFeaturePaint",
  "applyVisualSubdivisionFill",
  "applyWaterRegionFill",
  "blockStartupReadonlyInteraction",
  "captureHistoryState",
  "commitHistoryEntry",
  "dismissOnboardingHint",
  "ensureLeafDetailReady",
  "getFeatureCountryCodeNormalized",
  "getFeaturePaintColor",
  "getHitFromEvent",
  "getHoveredFacilityEntryFromEvent",
  "getIntensityFieldTool",
  "getSafeCanvasColor",
  "getSpecialRegionColor",
  "getWaterRegionColor",
  "handleSpecialZoneMembershipClick",
  "isDoubleClickBatchEligible",
  "isFacilityDetailsSurfaceActive",
  "isMacroOceanWaterRegion",
  "isOpenOceanPaintEnabled",
  "markDirty",
  "noteRenderAction",
  "nowMs",
  "placeMapLabelFromEvent",
  "placeUnitCounterFromEvent",
  "queueTooltipUpdate",
  "refreshSidebarAfterPaint",
  "refreshSpecialRegionSidebarRowsNow",
  "refreshWaterRegionSidebarRowsNow",
  "renderHoverOverlayIfNeeded",
  "requestInteractionRender",
  "resolveInteractionTargetIds",
  "shouldBlockUnderlyingSelectionForFacility",
  "shouldRequireLeafDetail",
  "clearInspectorLandSelection",
  "syncInspectorCountryToLandSelection",
  "toggleFeatureInDevSelection",
  "updateDevSelectedHit",
  "warnIncompletePaintTargets",
]);
const CLICK_SELECTION_ACTION_NAMES = Object.freeze([
  "clearClickHoverIds",
  "consumeSuppressedBrushClick",
  "removeClickCountryColors",
  "removeClickWaterRegionOverride",
  "setClickActiveSovereignCode",
  "setClickCountryColors",
  "setClickHoverOverlayDirty",
  "setClickSelectedColor",
  "setClickSelectedSpecialRegionId",
  "setClickSelectedWaterRegionId",
  "setFacilityInfoCardExpanded",
  "setHoveredFacilityEntry",
  "setSelectedFacilityEntry",
]);

export function createClickSelectionTransactionOwner({ constants = {}, getters = {}, effects = {}, services = {} } = {}) {
  const { clickSnapRadiusPx, landFillColor } = constants;
  if (!Number.isFinite(clickSnapRadiusPx) || clickSnapRadiusPx < 0) {
    throw new TypeError("constants.clickSnapRadiusPx must be a non-negative finite number.");
  }
  const getClickState = requireFunction(getters.getClickState, "getters.getClickState");
  const getSelectedFacilityEntry = requireFunction(getters.getSelectedFacilityEntry, "getters.getSelectedFacilityEntry");
  const { clearClickHoverIds, consumeSuppressedBrushClick, removeClickCountryColors, removeClickWaterRegionOverride, setClickActiveSovereignCode, setClickCountryColors, setClickHoverOverlayDirty, setClickSelectedColor, setClickSelectedSpecialRegionId, setClickSelectedWaterRegionId, setFacilityInfoCardExpanded, setHoveredFacilityEntry, setSelectedFacilityEntry } = requirePorts(effects, CLICK_SELECTION_ACTION_NAMES, "effects");
  const { appendOperationalLineVertexFromEvent, appendOperationGraphicVertexFromEvent, appendSpecialZoneVertexFromEvent, applyFacilityInfoCardState, commitVisualFeaturePaint, applyVisualSubdivisionFill, applyWaterRegionFill, blockStartupReadonlyInteraction, captureHistoryState, clearInspectorLandSelection, commitHistoryEntry, dismissOnboardingHint, ensureLeafDetailReady, getFeatureCountryCodeNormalized, getFeaturePaintColor, getHitFromEvent, getHoveredFacilityEntryFromEvent, getIntensityFieldTool, getSafeCanvasColor, getSpecialRegionColor, getWaterRegionColor, handleSpecialZoneMembershipClick, isDoubleClickBatchEligible, isFacilityDetailsSurfaceActive, isMacroOceanWaterRegion, isOpenOceanPaintEnabled, markDirty, noteRenderAction, nowMs, placeUnitCounterFromEvent, queueTooltipUpdate, refreshSidebarAfterPaint, refreshSpecialRegionSidebarRowsNow, refreshWaterRegionSidebarRowsNow, renderHoverOverlayIfNeeded, requestInteractionRender, resolveInteractionTargetIds, shouldBlockUnderlyingSelectionForFacility, shouldRequireLeafDetail, syncInspectorCountryToLandSelection, toggleFeatureInDevSelection, updateDevSelectedHit, warnIncompletePaintTargets } = requirePorts(services, CLICK_SELECTION_SERVICE_NAMES, "services");

  let pickingGesture = false;

  function isColorPick(tool, event) {
    return tool === "eyedropper" || (!!event?.altKey && (tool === "fill" || tool === "eraser"));
  }

  function tryCityInspection(event, state, territory) {
    if (!isCityInspectionEnabled(state, territory, event)) return false;
    if (!services.tryOpenCityDossier?.(event)) return false;
    territory?.cancelPendingDossier?.();
    queueTooltipUpdate({ visible: false });
    return true;
  }

  async function handleClick(event, _interactionContext = null) {
    let state = getClickState();
    if (event?.detail >= 2 && pickingGesture) return;
    pickingGesture = false;
    if (state.startupReadonly && (state.currentTool !== "select"
      || state.specialZoneEditor?.active || state.operationalLineEditor?.active
      || state.operationGraphicsEditor?.active || state.unitCounterEditor?.active || state.mapLabelEditor?.active || isMapPointPickActive(state))) {
      if (event?.preventDefault) event.preventDefault();
      blockStartupReadonlyInteraction();
      return;
    }
    const actionStart = nowMs();
    const pointPickActive = isMapPointPickActive(state);
    if (!pointPickActive && !state.landData && !state.waterRegionsData && !state.scenarioSpecialRegionsData) return;
    if (consumeSuppressedBrushClick()) return;
    if (pointPickActive) {
      pickingGesture = true;
      const point = services.getMapLonLatFromEvent(event);
      if (point) {
        const hit = getHitFromEvent(event, { enableSnap: false, snapPx: 0, eventType: "click" });
        completeMapPointPick({ lon: point[0], lat: point[1], hostFeatureId: hit?.targetType === "land" ? hit.id || "" : "" });
      }
      return;
    }
    dismissOnboardingHint();
    if (getIntensityFieldTool().active) {
      return;
    }
    if (state.specialZoneEditor?.active) {
      appendSpecialZoneVertexFromEvent(event);
      return;
    }
    if (state.operationalLineEditor?.active) {
      appendOperationalLineVertexFromEvent(event);
      return;
    }
    if (state.operationGraphicsEditor?.active) {
      appendOperationGraphicVertexFromEvent(event);
      return;
    }
    if (state.mapLabelEditor?.active) {
      services.placeMapLabelFromEvent(event);
      return;
    }
    if (state.unitCounterEditor?.active) {
      placeUnitCounterFromEvent(event);
      return;
    }

    const territory = state.currentTool === "select" && services.getTerritoryInteraction?.();
    if (territory) {
      event?.preventDefault?.();
      if (event?.detail >= 2) return;
      if (tryCityInspection(event, state, territory)) return;
      const hit = getHitFromEvent(event, { enableSnap: false, snapPx: 0, eventType: "click" });
      const feature = hit?.targetType === "land" && state.landIndex.get(hit.id);
      queueTooltipUpdate({ visible: false });
      territory.pick(feature ? { id: hit.id, feature, coordinates: services.getMapLonLatFromEvent(event) } : null, event);
      return;
    }
    const facilityHit = getHoveredFacilityEntryFromEvent(event);
    const clickedFacilityEntry = facilityHit?.familyId === "project" && state.currentTool !== "select"
      ? null : facilityHit;
    if (clickedFacilityEntry && isFacilityDetailsSurfaceActive(clickedFacilityEntry.familyId)) {
      setHoveredFacilityEntry(clickedFacilityEntry);
      setSelectedFacilityEntry(clickedFacilityEntry);
      setFacilityInfoCardExpanded(false);
      queueTooltipUpdate({ visible: false });
      applyFacilityInfoCardState(clickedFacilityEntry, {
        x: event?.clientX,
        y: event?.clientY,
      });
      setClickHoverOverlayDirty(true);
      renderHoverOverlayIfNeeded({ eventType: "facility-card-open" });
      noteRenderAction("click-facility-info", actionStart);
      return;
    }
    if (clickedFacilityEntry && shouldBlockUnderlyingSelectionForFacility(clickedFacilityEntry)) {
      setHoveredFacilityEntry(clickedFacilityEntry);
      if (getSelectedFacilityEntry()) {
        setSelectedFacilityEntry(null);
        applyFacilityInfoCardState(null);
      }
      queueTooltipUpdate({ visible: false });
      setClickHoverOverlayDirty(true);
      renderHoverOverlayIfNeeded({ eventType: "facility-click-block-underlying" });
      noteRenderAction("click-facility-block-underlying", actionStart);
      return;
    }
    if (getSelectedFacilityEntry()) {
      setSelectedFacilityEntry(null);
      applyFacilityInfoCardState(null);
      setClickHoverOverlayDirty(true);
      renderHoverOverlayIfNeeded({ eventType: "facility-card-clear" });
    }

    if (tryCityInspection(event, state)) return;

    const hit = getHitFromEvent(event, {
      enableSnap: true,
      snapPx: clickSnapRadiusPx,
      eventType: "click",
    });
    const resolvedHit = {
      targetType: hit.targetType ?? null,
      id: hit.id ?? null,
      countryCode: hit.countryCode ?? null,
      runtimeCountryCode: hit.runtimeCountryCode ?? null,
    };
    const readonlyModifiers = Object.freeze({
      ctrlKey: !!event?.ctrlKey,
      metaKey: !!event?.metaKey,
      shiftKey: !!event?.shiftKey,
      altKey: !!event?.altKey,
    });
    const { decision, target } = resolveClickSelectionDecision(resolvedHit, readonlyModifiers, state.currentTool);
    // Paint and modifier-assisted selection stay bound to the canonical
    // land/water/special hit pipeline.
    const id = target.id;
    if (target.kind === "empty" || !id) {
      if (state.selectedWaterRegionId) {
        const previousWaterRegionId = String(state.selectedWaterRegionId || "").trim();
        setClickSelectedWaterRegionId("");
        refreshWaterRegionSidebarRowsNow([previousWaterRegionId]);
        requestInteractionRender("clear-water-selection-empty-click");
      }
      if (state.selectedSpecialRegionId) {
        const previousSpecialRegionId = String(state.selectedSpecialRegionId || "").trim();
        setClickSelectedSpecialRegionId("");
        refreshSpecialRegionSidebarRowsNow([previousSpecialRegionId]);
        requestInteractionRender("clear-special-selection-empty-click");
      }
      clearInspectorLandSelection();
      return;
    }
    updateDevSelectedHit(hit);
    if (!state.startupReadonly && handleSpecialZoneMembershipClick(hit, event)) return;
    pickingGesture = isColorPick(state.currentTool, event);

    if (target.kind === "special") {
      const specialFeature = state.specialRegionsById.get(id);
      if (!specialFeature) return;
      const previousWaterRegionId = String(state.selectedWaterRegionId || "").trim();
      const previousSpecialRegionId = String(state.selectedSpecialRegionId || "").trim();
      setClickSelectedWaterRegionId("");
      setClickSelectedSpecialRegionId(id);
      if (previousWaterRegionId) refreshWaterRegionSidebarRowsNow([previousWaterRegionId]);
      refreshSpecialRegionSidebarRowsNow([previousSpecialRegionId, id]);
      requestInteractionRender("select-special-region");
      if (state.currentTool === "select") {
        noteRenderAction("select-special", actionStart);
        return;
      }
      if (pickingGesture) {
        const picked = getSpecialRegionColor(id, specialFeature);
        if (picked) setClickSelectedColor(picked, { updateSwatch: true });
        noteRenderAction("eyedropper-special", actionStart);
        return;
      }
      noteRenderAction("select-special-region", actionStart);
      return;
    }
    if (target.kind === "water") {
      const waterFeature = state.waterRegionsById.get(id);
      if (!waterFeature) return;
      const previousSpecialRegionId = String(state.selectedSpecialRegionId || "").trim();
      const previousWaterRegionId = String(state.selectedWaterRegionId || "").trim();
      const isSelectionToggle = state.currentTool === "select" && (readonlyModifiers.ctrlKey || readonlyModifiers.metaKey);
      if (isSelectionToggle && event?.preventDefault) event.preventDefault();
      setClickSelectedSpecialRegionId("");
      if (isSelectionToggle && previousWaterRegionId === id) {
        setClickSelectedWaterRegionId("");
        if (previousSpecialRegionId) refreshSpecialRegionSidebarRowsNow([previousSpecialRegionId]);
        refreshWaterRegionSidebarRowsNow([previousWaterRegionId]);
        requestInteractionRender("water-selection-toggle-off");
        noteRenderAction("water-selection-toggle-off", actionStart);
        return;
      }
      setClickSelectedWaterRegionId(id);
      if (previousSpecialRegionId) refreshSpecialRegionSidebarRowsNow([previousSpecialRegionId]);
      refreshWaterRegionSidebarRowsNow([previousWaterRegionId, id]);
      if (isSelectionToggle) {
        requestInteractionRender("water-selection-toggle-on");
        noteRenderAction("water-selection-toggle-on", actionStart);
        return;
      }
      if (state.currentTool === "select") clearInspectorLandSelection();
      const macroOceanSelectionOnly =
        isMacroOceanWaterRegion(waterFeature) && !isOpenOceanPaintEnabled();
      if (macroOceanSelectionOnly) {
        requestInteractionRender("click-select-open-ocean");
        noteRenderAction("click-select-open-ocean", actionStart);
        return;
      }
      if (pickingGesture) {
        const picked = getWaterRegionColor(id);
        if (picked) setClickSelectedColor(picked, { updateSwatch: true });
        requestInteractionRender("eyedropper-water");
        noteRenderAction("eyedropper-water", actionStart);
        return;
      }
      if (state.currentTool === "select") {
        requestInteractionRender("select-water");
        noteRenderAction("select-water", actionStart);
        return;
      }
      if (state.currentTool === "eraser") {
        const historyBefore = captureHistoryState({ waterRegionIds: [id] });
        removeClickWaterRegionOverride(id);
        markDirty("erase-water-region-color");
        commitHistoryEntry({
          kind: "erase-water-region-color",
          before: historyBefore,
          after: captureHistoryState({ waterRegionIds: [id] }),
        });
        requestInteractionRender("click-erase-water");
        refreshSidebarAfterPaint({ waterRegionIds: [id] });
        noteRenderAction("click-erase-water", actionStart);
        return;
      }
      applyWaterRegionFill(id, state.selectedColor, {
        kind: "fill-water-region-color",
        dirtyReason: "fill-water-region-color",
      });
      return;
    }
    if (target.kind !== "land") return;
    if (state.selectedWaterRegionId) {
      const previousWaterRegionId = String(state.selectedWaterRegionId || "").trim();
      setClickSelectedWaterRegionId("");
      refreshWaterRegionSidebarRowsNow([previousWaterRegionId]);
      requestInteractionRender("clear-water-selection-land-click");
    }
    if (state.selectedSpecialRegionId) {
      const previousSpecialRegionId = String(state.selectedSpecialRegionId || "").trim();
      setClickSelectedSpecialRegionId("");
      refreshSpecialRegionSidebarRowsNow([previousSpecialRegionId]);
      requestInteractionRender("clear-special-selection-land-click");
    }
    let landHit = hit;
    let landId = id;
    let feature = state.landIndex.get(landId);
    if (!feature) return;
    if (decision.devSelectionRequested) {
      if (event?.preventDefault) event.preventDefault();
      const changedSelection = toggleFeatureInDevSelection(landId);
      syncInspectorCountryToLandSelection(feature, landId, landHit);
      noteRenderAction(changedSelection ? "dev-selection-toggle" : "dev-selection-sync", actionStart);
      return;
    }
    if (state.currentTool === "select") {
      syncInspectorCountryToLandSelection(feature, landId, landHit, event);
      requestInteractionRender("select-land");
      noteRenderAction("select-land", actionStart);
      return;
    }
    let countryCode = landHit.countryCode || getFeatureCountryCodeNormalized(feature);
    if (!(await ensureLeafDetailReady(countryCode, { announce: true }))) {
      return;
    }
    state = getClickState();
    if (shouldRequireLeafDetail(countryCode)) {
      const refreshedHit = getHitFromEvent(event, {
        enableSnap: true,
        snapPx: clickSnapRadiusPx,
        eventType: "click",
      });
      const refreshedId = refreshedHit.id;
      const refreshedFeature = refreshedId ? state.landIndex.get(refreshedId) : null;
      if (refreshedHit.targetType === "land" && refreshedId && refreshedFeature) {
        landHit = refreshedHit;
        landId = refreshedId;
        feature = refreshedFeature;
        countryCode = landHit.countryCode || getFeatureCountryCodeNormalized(feature);
        updateDevSelectedHit(landHit);
      }
    }
    // The user may switch to the select tool while leaf detail loads; that click
    // must only inspect, never fall through to a paint.
    if (state.currentTool === "select") {
      syncInspectorCountryToLandSelection(feature, landId, landHit, event);
      requestInteractionRender("select-land");
      noteRenderAction("select-land", actionStart);
      return;
    }
    const pickColor = isColorPick(state.currentTool, event);
    if (pickColor) {
      // Sample persistent paint, never a heatmap/highlight rendered into colors.
      const picked = getSafeCanvasColor(getFeaturePaintColor(landId), null);
      if (picked) setClickSelectedColor(picked, { updateSwatch: true });
      noteRenderAction("eyedropper", actionStart);
      return;
    }

    const targetIds = resolveInteractionTargetIds(feature, landId);
    if (!targetIds.length) {
      // Country and parent scopes must not silently edit only loaded geometry.
      warnIncompletePaintTargets();
      return;
    }
    const countryScope = state.interactionGranularity === "country";
    if (state.currentTool === "eraser") {
      const kind = countryScope ? "erase-country-color" : "erase-feature-color";
      commitVisualFeaturePaint(targetIds, null, {
        kind,
        inputStartedAt: actionStart,
      });
      requestInteractionRender("click-erase");
      refreshSidebarAfterPaint({ featureIds: targetIds });
      noteRenderAction("click-erase", actionStart);
      return;
    }

    const selectedColor = getSafeCanvasColor(state.selectedColor, landFillColor);
    const clickCount = Math.max(1, Number(event?.detail || 1));
    if (!countryScope && clickCount >= 2 && isDoubleClickBatchEligible(landHit, feature, event)) {
      return;
    }
    setClickSelectedColor(selectedColor);
    const kind = countryScope ? "fill-country-color" : "fill-feature-color";
    applyVisualSubdivisionFill(targetIds, selectedColor, {
      kind,
      dirtyReason: kind,
      ...(!countryScope ? {
        gesture: { type: "leaf-click", featureId: landId, timeStamp: Number(event?.timeStamp) },
      } : {}),
    });

  }

  function handleDoubleClickFill(event) {
    if (pickingGesture || isColorPick(getClickState().currentTool, event)) {
      event?.preventDefault?.();
      return;
    }
    return services.fillFromDoubleClick(event);
  }

  return Object.freeze({ handleClick, handleDoubleClickFill });
}
