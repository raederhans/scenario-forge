import { getEraRailNetwork } from "../transport_corridors.js";
import { isGlobalLineFeatureCoveredByCompletePack, getCompleteCoverageIsoSetForFamily } from "../transport_country_coverage.js";
import { TRANSPORT_DETAIL, TRANSPORT_DISPLAY, TRANSPORT_STROKES, resolveTransportOverviewScaleTier, transportReveal, eraRailwaysReplaceModernRail, resolveTransportScenarioProfile } from "../transport_scenario_profile.js";
import { getProjectionGeometryGeneration } from "./projection_geometry_identity.js";
import { ensureTransportOverviewStyleConfigState } from "../state/ui_state.js";
import {
  getTransportCapabilityDefaultOverviewConfig,
  normalizeTransportOverviewVisualMode,
  resolveTransportOverviewLineStrategy,
  resolveTransportOverviewPointStrategy,
} from "../transport_capability_registry.js";
import {
  getTransportFacilityIconAtlasImage,
  getTransportFacilityIconAtlasStatus,
  getTransportFacilityIconCell,
  isTransportFacilityIconAtlasReady,
  resolveTransportFacilityIconDrawSizePx,
  resolveTransportFacilityIconKey,
} from "./transport_facility_icons.js";
import {
  findTransportFacilityLabelPlacement,
  getTransportFacilityEntryStableSortKey,
  getTransportFacilityLabelCandidates,
  getTransportFacilityLabelBatchIdentity,
  getTransportOverviewAirportLabelText,
  getTransportOverviewPortLabelText,
} from "./transport_facility_display_policy.js";
import { claimScreenLabelPlacement } from "./screen_label_placement.js";
import {
  getIncludedTransportOverviewLineClass,
  getTransportOverviewLabelZoomConfig,
  getTransportOverviewPointImportanceRank,
  shouldIncludeTransportOverviewPointFeature,
  getDrawnTransportPacks,
  getTransportPointMatchKeys,
  isTransportPackDrawn,
} from "../transport_overview_visibility_policy.js";
import {
  getTransportOverviewAirportVisualStyle,
  getTransportOverviewPortVisualStyle,
} from "./transport_overview_style_policy.js";
import {
  buildTransportOverviewLineStrokeSpecs,
  getTransportLineFeatureLabelAnchor,
  getTransportLineLabelGridSize,
  getTransportOverviewRailLabelText,
  getTransportOverviewRoadLabelText,
  getRoadLabelClassPriority,
  measureProjectedLineSetLength,
  projectTransportLineGeometry,
} from "./transport_line_label_policy.js";

export function createTransportOverviewRenderOwner({
  state = {},
  helpers = {},
} = {}) {
  const runtimeState = state;
  const {
    buildFacilityEntryKey,
    buildFacilityTooltipText,
    clamp,
    clearFacilityHoverEntries,
    collectContextMetric,
    getActiveFacilityHighlightEntry,
    getContext = () => null,
    getFacilityHoverRadiusPx,
    getFeatureCollectionFeatureCount,
    getLineMidpointFromCoordinates,
    getMultiLineLabelAnchor,
    getPathCanvas = () => null,
    getPath2D = () => globalThis.Path2D,
    getProjection = () => null,
    invalidateRenderPasses = null,
    mixCanvasColors,
    nowMs,
    requestRender = null,
    setVisibleFacilityHoverEntries,
  } = helpers;

  let context = null;
  let pathCanvas = null;
  let projection = null;
  let transportFacilityIconAtlasRenderQueued = false;
  let pendingLabelBatches = [];
  const lineIndexes = new WeakMap();

  let facilityPlan = null;
  function resetLabelCandidates() {
    facilityPlan = null;
    pendingLabelBatches = [];
  }

  // Retain world-space candidates while contextMarkers is cached. Each labels
  // draw projects them again and uses only its caller's fresh occupancy array.
  function drawPendingLabels(k, { occupiedBoxes = [] } = {}) {
    syncRenderTargets();
    if (!context || !runtimeState.showTransport) return 0;
    const transform = getCurrentZoomTransform();
    let labelCount = 0;
    const display = currentDisplay(k);
    const remaining = { line: Math.floor(display.lineLabels * viewportMP()), point: Math.floor(display.pointLabels * viewportMP()) };
    for (const batch of pendingLabelBatches) {
      if (batch.scenarioId !== runtimeState.activeScenarioId
        || batch.sceneGeneration !== runtimeState.sceneGeneration
        || batch.scenarioDataGeneration !== runtimeState.scenarioDataGeneration) continue;
      const visibilityField = { airport: "showAirports", port: "showPorts", road: "showRoad", rail: "showRail" }[batch.options.familyId];
      if (!runtimeState[visibilityField]) continue;
      const packId = batch.options.packId;
      if (packId && !isTransportPackDrawn(runtimeState.transportCountryOverlayState?.packsById[packId])) continue;
      const entries = batch.entries.map((entry) => ({
        ...entry,
        screenX: entry.x * transform.k + transform.x,
        screenY: entry.y * transform.k + transform.y,
        screenScale: transform.k,
      }));
      const startedAt = nowMs();
      const kind = batch.kind || "point";
      const limit = remaining[kind];
      if (!limit) continue;
      const count = batch.kind === "line"
        ? drawTransportLineLabels(entries, { ...batch.options, k, occupiedBoxes, limit })
        : drawTransportFacilityLabels(entries, { ...batch.options, k, occupiedBoxes, limit });
      remaining[kind] -= count;
      labelCount += count;
      collectContextMetric(`${batch.metricName}Labels`, nowMs() - startedAt, {
        labelCount: count, candidateCount: entries.length, skipped: false,
      });
    }
    return labelCount;
  }

  function queueTransportLineLabels(metricName, entries, options) {
    if (!entries.length) return;
    pendingLabelBatches.push({
      kind: "line",
      metricName,
      entries,
      ...getTransportFacilityLabelBatchIdentity(runtimeState),
      options,
    });
  }

  function drawTransportLineLabels(entries, { familyId, labelColor, secondaryLabelColor, k, occupiedBoxes, limit }) {
    const config = getTransportOverviewFamilyConfig(familyId);
    const strategy = resolveTransportOverviewLineStrategy(familyId, config, getTransportStrategyOptions(k));
    if (!config.labelsEnabled || !strategy.labelsEnabled) return 0;
    const zoomConfig = getTransportOverviewLabelZoomConfig(familyId, config.labelDensity);
    const isPrimary = (entry) => familyId === "rail" ? entry.lineClass === "mainline" : entry.priority >= 4;
    const candidates = selectTransportOverviewLabelEntries(entries, {
      gridSize: getTransportLineLabelGridSize(config.labelDensity),
      isVisible: (entry) => k >= (isPrimary(entry) ? zoomConfig.nationalLabelScale : zoomConfig.regionalLabelScale)
        && (entry.projectedLength == null || entry.projectedLength * entry.screenScale >= entry.minimumScreenLength),
      compare: (left, right) => (familyId === "rail"
        ? Number(isPrimary(right)) - Number(isPrimary(left))
        : right.priority - left.priority) || (Number(right.projectedLength || 0) - Number(left.projectedLength || 0)),
      getBucketParts: familyId === "rail" ? (entry) => [entry.lineClass] : () => [],
    });
    let labelCount = 0;
    context.save();
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (const entry of candidates) {
      if (labelCount >= limit) break;
      const primary = isPrimary(entry);
      const screenFontSize = primary ? 10.5 : 9.5;
      const zoomScale = entry.screenScale;
      context.font = `${primary ? 600 : 500} ${screenFontSize / zoomScale}px "IBM Plex Sans", "Noto Sans JP", sans-serif`;
      const screenWidth = typeof context.measureText === "function"
        ? Number(context.measureText(entry.label)?.width || 0) * zoomScale
        : entry.label.length * screenFontSize * 0.58;
      // Include the screen-pixel halo in the centered label's shared collision box.
      const placement = claimScreenLabelPlacement([{
        worldX: entry.x,
        worldY: entry.y,
        box: {
          x: entry.screenX - screenWidth / 2 - 1.5,
          y: entry.screenY - screenFontSize / 2 - 1.5,
          w: screenWidth + 3,
          h: screenFontSize + 3,
        },
      }], occupiedBoxes);
      if (!placement) continue;
      context.lineWidth = 3 / zoomScale;
      context.strokeStyle = familyId === "rail" ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.88)";
      context.fillStyle = primary ? labelColor : secondaryLabelColor;
      context.strokeText(entry.label, placement.worldX, placement.worldY);
      context.fillText(entry.label, placement.worldX, placement.worldY);
      labelCount += 1;
    }
    context.restore();
    return labelCount;
  }

  // render owner 不缓存外部 helper 返回值的快照；每次 pass 前同步当前 canvas /
  // projection，保证 zoom resize 与 render-pass reset 后仍然读到最新目标。
  function syncRenderTargets() {
    context = getContext();
    pathCanvas = getPathCanvas();
    projection = getProjection();
  }

function requestTransportFacilityIconAtlasRender() {
  if (transportFacilityIconAtlasRenderQueued) return;
  transportFacilityIconAtlasRenderQueued = true;
  // atlas ready/error 都要主动失效 contextMarkers pass；否则上一帧“还没图标”的
  // 缓存会继续复用，hover/label 已经更新了，图标却还停在旧帧。
  if (typeof invalidateRenderPasses === "function") {
    invalidateRenderPasses("contextMarkers", "transport-facility-icons-ready");
  }
  if (typeof requestRender === "function") requestRender("transport-facility-icons-ready");
}

function getTransportOverviewStyleConfig() {
  return ensureTransportOverviewStyleConfigState(runtimeState);
}

function getTransportOverviewVisualMode() {
  return normalizeTransportOverviewVisualMode(getTransportOverviewStyleConfig().visualMode, "distribution");
}

function getTransportStrategyOptions(scale) {
  return {
    scale,
    visualMode: getTransportOverviewVisualMode(),
    profile: resolveTransportScenarioProfile(runtimeState.activeScenarioId),
  };
}

function getTransportOverviewFamilyConfig(familyId) {
  const config = getTransportOverviewStyleConfig();
  return config?.[familyId] || {};
}

function lineViewport(features, padding) {
  const canvas = context?.canvas;
  const matrix = context?.getTransform?.();
  if (!(canvas?.width > 0 && canvas?.height > 0 && matrix)) return { contains: () => true };
  const inverse = matrix.inverse();
  const corners = [[0, 0], [canvas.width, 0], [0, canvas.height], [canvas.width, canvas.height]]
    .map(([x, y]) => [inverse.a*x + inverse.c*y + inverse.e, inverse.b*x + inverse.d*y + inverse.f]);
  const left = Math.min(...corners.map(p => p[0])) - padding;
  const right = Math.max(...corners.map(p => p[0])) + padding;
  const top = Math.min(...corners.map(p => p[1])) - padding;
  const bottom = Math.max(...corners.map(p => p[1])) + padding;
  const generation = getProjectionGeometryGeneration(projection);
  let cache = lineIndexes.get(features);
  if (!cache || cache.generation !== generation) {
    cache = { generation, bounds: new WeakMap(), paths: new WeakMap() };
    lineIndexes.set(features, cache);
  }
  const boundsOf = (feature) => {
    let bounds = cache.bounds.get(feature);
    if (!bounds) { bounds = pathCanvas.bounds(feature); cache.bounds.set(feature, bounds); }
    return bounds;
  };
  return { paths: cache.paths, contains(feature) {
    const bounds = boundsOf(feature);
    return bounds[0][0] <= right && bounds[1][0] >= left && bounds[0][1] <= bottom && bounds[1][1] >= top;
  }, inside(feature) {
    const bounds = boundsOf(feature);
    return bounds[0][0] >= left && bounds[1][0] <= right && bounds[0][1] >= top && bounds[1][1] <= bottom;
  }};
}

function getTransportLinePath(feature, viewport) {
  if (viewport.paths.has(feature)) return viewport.paths.get(feature);
  const Path = getPath2D();
  const path = new Path();
  const previousContext = pathCanvas.context();
  try {
    pathCanvas.context(path);
    pathCanvas(feature);
  } finally {
    pathCanvas.context(previousContext);
  }
  viewport.paths.set(feature, path);
  return path;
}

function drawTransportOverviewLineStroke(features, { strokeStyle, lineWidth, opacity, dash = [] } = {}, viewport = null) {
  if (!features.length || !(opacity > 0) || !(lineWidth > 0)) return;
  context.save();
  context.globalAlpha = opacity;
  context.strokeStyle = strokeStyle;
  context.lineWidth = lineWidth;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.setLineDash(dash);
  try {
    features.forEach((feature) => {
      context.beginPath();
      if (viewport?.paths) {
        context.stroke(getTransportLinePath(feature, viewport));
      } else {
        pathCanvas(feature);
        context.stroke();
      }
    });
  } finally {
    context.setLineDash([]);
    context.restore();
  }
}

function getCurrentZoomTransform() {
  const transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity || { x: 0, y: 0, k: 1 };
  return {
    x: Number(transform.x || 0),
    y: Number(transform.y || 0),
    k: Math.max(0.0001, Number(transform.k || 1)),
  };
}

function buildContextFacilityEntries(
  collection,
  pointStrategy = {},
  {
    getLabelText = null,
    include = null,
  } = {},
) {
  const featureCount = getFeatureCollectionFeatureCount(collection);
  if (!collection?.features?.length || !projection) {
    return {
      featureCount,
      entries: [],
      skipped: true,
      reason: !projection ? "no-projection" : "no-data",
    };
  }
  const zoomTransform = getCurrentZoomTransform();
  const padding = 36;
  // The target context maps projected coordinates to device pixels, including
  // the device pixel ratio and the pass canvas's overscan offset. Clip against
  // what that canvas actually paints instead of assuming it equals the viewport.
  const targetCanvas = context?.canvas || null;
  const matrix = typeof context?.getTransform === "function" ? context.getTransform() : null;
  const clip = targetCanvas?.width > 0 && targetCanvas?.height > 0
    && matrix && matrix.a > 0 && matrix.d > 0 && !matrix.b && !matrix.c
    ? {
      minX: (-matrix.e) / matrix.a - padding / zoomTransform.k,
      maxX: (targetCanvas.width - matrix.e) / matrix.a + padding / zoomTransform.k,
      minY: (-matrix.f) / matrix.d - padding / zoomTransform.k,
      maxY: (targetCanvas.height - matrix.f) / matrix.d + padding / zoomTransform.k,
    }
    : null;
  const entries = [];
  // 这里先在世界坐标下收集候选，再补齐 screen 坐标与 stableSortKey。
  // 后面的 density、hover、label 都共享这份 entry，避免不同 pass 各自做一套筛选。
  collection.features.forEach((feature) => {
    if (feature?.geometry?.type !== "Point" || (include && !include(feature))) return;
    const coordinates = feature.geometry.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) return;
    const projected = projection([coordinates[0], coordinates[1]]);
    if (!Array.isArray(projected) || !Number.isFinite(projected[0]) || !Number.isFinite(projected[1])) return;
    if (!shouldIncludeTransportOverviewPointFeature(feature, pointStrategy)) return;
    const properties = feature.properties || {};
    const importanceRank = getTransportOverviewPointImportanceRank(feature);
    const x = projected[0];
    const y = projected[1];
    const screenX = (x * zoomTransform.k) + zoomTransform.x;
    const screenY = (y * zoomTransform.k) + zoomTransform.y;
    if (clip && (x < clip.minX || x > clip.maxX || y < clip.minY || y > clip.maxY)) return;
    entries.push({
      x,
      y,
      screenX,
      screenY,
      screenScale: zoomTransform.k,
      stableSortKey: getTransportFacilityEntryStableSortKey(feature, properties, coordinates),
      label: typeof getLabelText === "function"
        ? String(getLabelText(properties, feature, { importanceRank, scale: zoomTransform.k }) || "").trim()
        : String(properties.name || "").trim(),
      importanceRank,
      properties: {
        ...properties,
        __coordinates: [coordinates[0], coordinates[1]],
      },
    });
  });
  return {
    featureCount,
    entries,
    unfilteredVisibleFeatureCount: entries.length,
    skipped: false,
    reason: "",
  };
}

function tintTransportFacilityIcon(context2d, { x, y, size, tintColor, strokeColor, opacity, scale, strokeScale }) {
  context2d.save();
  context2d.globalAlpha = Math.min(0.42, Math.max(0.16, opacity * 0.26));
  context2d.fillStyle = tintColor;
  context2d.beginPath();
  context2d.arc(x + (size / 2), y + (size / 2), Math.max(0, (size / 2) + (1.2 / scale)), 0, Math.PI * 2);
  context2d.fill();
  context2d.globalAlpha = Math.min(0.95, Math.max(0.46, opacity * 0.72));
  context2d.strokeStyle = strokeColor;
  context2d.lineWidth = Math.max(1 / scale, (1.35 * strokeScale) / scale);
  context2d.beginPath();
  context2d.arc(x + (size / 2), y + (size / 2), Math.max(0, (size / 2) + (0.65 / scale)), 0, Math.PI * 2);
  context2d.stroke();
  context2d.restore();
}

function drawTransportFacilityLabels(entries, {
  familyId,
  k,
  labelColor,
  labelSize,
  labelHalo,
  nationalLabelScale,
  regionalLabelScale,
  radiusScale, radiusPx, limit,
  occupiedBoxes,
}) {
  const normalizedFamilyId = String(familyId || "").trim().toLowerCase();
  const configuredLabelSize = clamp(Math.round(Number(labelSize || 9)), 7, 16);
  const configuredLabelHalo = clamp(Number(labelHalo ?? 0.22), 0, 1);
  const candidates = getTransportFacilityLabelCandidates(entries, {
    k,
    configuredLabelSize,
    nationalLabelScale,
    regionalLabelScale,
  });
  let labelCount = 0;
  context.save();
  context.textAlign = "left";
  context.textBaseline = "middle";
  // label 采用“候选 -> placement -> occupiedBoxes”的单通道流程，
  // 这样国家级与地区级标签共用同一套碰撞结果，避免不同 rank 互相覆盖。
  candidates.forEach((entry) => {
    if (labelCount >= limit) return;
    const usesFacilityIcon = normalizedFamilyId === "airport" || normalizedFamilyId === "port";
    const zoomScale = Math.max(0.0001, Number(entry.screenScale || 1));
    const iconSizePx = radiusPx ? radiusPx * 2 : usesFacilityIcon
      ? resolveTransportFacilityIconDrawSizePx(normalizedFamilyId, entry.properties, { visualScale: radiusScale })
      : (entry.importanceRank >= 3 ? 10.4 : 8.6);
    const importanceScale = entry.importanceRank >= 3 ? 1 : 0.92;
    const screenFontSize = Math.max(7, Math.min(16, configuredLabelSize * importanceScale));
    const worldFontSize = usesFacilityIcon ? screenFontSize / zoomScale : screenFontSize;
    context.font = `${entry.importanceRank >= 3 ? 600 : 500} ${worldFontSize}px "IBM Plex Sans", "Noto Sans JP", sans-serif`;
    const measureText = (label) => {
      if (typeof context.measureText === "function") return Number(context.measureText(label)?.width || 0) * zoomScale;
      return String(label || "").length * screenFontSize * 0.58;
    };
    const placements = findTransportFacilityLabelPlacement(entry, {
      fontSizePx: screenFontSize,
      iconSizePx,
      zoomScale,
      measureText,
      zoomTransform: getCurrentZoomTransform(),
    });
    const placement = claimScreenLabelPlacement(placements, occupiedBoxes);
    if (!placement) return;
    context.lineWidth = usesFacilityIcon ? ((0.45 + (configuredLabelHalo * 2.4)) / zoomScale) : 3;
    context.strokeStyle = `rgba(255,255,255,${(0.16 + (configuredLabelHalo * 0.62)).toFixed(3)})`;
    context.fillStyle = labelColor;
    if (configuredLabelHalo > 0.01) context.strokeText(entry.label, placement.worldX, placement.worldY);
    context.fillText(entry.label, placement.worldX, placement.worldY);
    labelCount += 1;
  });
  context.restore();
  return labelCount;
}

function drawContextFacilityPointLayer(
  metricName,
  collection,
  k,
  {
    familyId = "",
    interactive = false,
    visible = true,
    shape = "diamond",
    fillStyle = "#2563eb",
    strokeStyle = "#eff6ff",
    labelColor = "#1e3a8a",
    labelSize = 9,
    labelHalo = 0.22,
    opacity = 0.9,
    labelsEnabled = true,
    nationalLabelScale = 2.2,
    regionalLabelScale = 5.2,
    radiusScale = 1,
    strokeScale = 1,
    hoverScale = 1.18,
    highlightStroke = "#ffffff",
    packId = "global",
    appendHoverEntries = false,
    radiusPx = null,
    preparedEntries = null,
  } = {},
) {
  const startedAt = nowMs();
  const normalizedFamilyId = String(familyId || "").trim().toLowerCase();
  const normalizedPackId = String(packId || "global").trim().toLowerCase() || "global";
  const clearCurrentPackHoverEntries = () => {
    // 国家包 overlay 追加 hover entry 时，只清自己这一个 pack 的条目，
    // 保留 global overview 的基础条目，避免 country overlay 把全局 hover 语义整体抹掉。
    if (appendHoverEntries) {
      setVisibleFacilityHoverEntries(normalizedFamilyId, [], { append: true, packId: normalizedPackId });
      return;
    }
    clearFacilityHoverEntries(normalizedFamilyId);
  };
  if (!visible) {
    clearCurrentPackHoverEntries();
    collectContextMetric(metricName, nowMs() - startedAt, {
      featureCount: getFeatureCollectionFeatureCount(collection),
      visibleFeatureCount: 0,
      labelCount: 0,
      interactive: !!interactive,
      skipped: true,
      reason: "hidden",
    });
    return;
  }
  if (interactive) {
    collectContextMetric(metricName, nowMs() - startedAt, {
      featureCount: getFeatureCollectionFeatureCount(collection),
      visibleFeatureCount: 0,
      labelCount: 0,
      interactive: true,
      skipped: true,
      reason: "interactive-pass",
    });
    return;
  }
  const renderState = preparedEntries;
  if (renderState.skipped) {
    clearCurrentPackHoverEntries();
    collectContextMetric(metricName, nowMs() - startedAt, {
      featureCount: renderState.featureCount,
      visibleFeatureCount: 0,
      labelCount: 0,
      interactive: !!interactive,
      skipped: true,
      reason: renderState.reason,
    });
    return;
  }
  const activeHighlightKey = buildFacilityEntryKey(getActiveFacilityHighlightEntry());
  const hoverEntries = [];
  const usesFacilityIconLayer = normalizedFamilyId === "airport" || normalizedFamilyId === "port";
  // 这一段同时承担三件事：绘制 marker、生成 hover entries、以及 atlas ready 后触发重绘。
  // atlas 未就绪时也要沿用同一批 entry 语义，这样可见 fallback 和交互目标始终一致。
  const iconAtlasImage = usesFacilityIconLayer
    ? getTransportFacilityIconAtlasImage(requestTransportFacilityIconAtlasRender)
    : null;
  const iconAtlasStatus = usesFacilityIconLayer
    ? (getTransportFacilityIconAtlasStatus() || "unavailable")
    : "";
  const canDrawIconAtlas = !!iconAtlasImage && isTransportFacilityIconAtlasReady();
  context.save();
  context.lineJoin = "round";
  context.lineCap = "round";
  context.globalAlpha = opacity;
  renderState.entries.forEach((entry) => {
    const radiusBase = entry.importanceRank >= 3 ? 5.2 : entry.importanceRank === 2 ? 4.3 : 3.5;
    const iconKey = resolveTransportFacilityIconKey(normalizedFamilyId, entry.properties);
    const iconCell = getTransportFacilityIconCell(iconKey);
    const iconSizePx = radiusPx ? radiusPx * 2 : iconCell
      ? resolveTransportFacilityIconDrawSizePx(normalizedFamilyId, entry.properties, { visualScale: radiusScale })
      : radiusBase * radiusScale * 2;
    const zoomScale = Math.max(0.0001, Number(entry.screenScale || 1));
    const drawsAtlasIcon = !!iconCell && canDrawIconAtlas;
    const markerEntry = {
      familyId: normalizedFamilyId,
      packId: normalizedPackId,
      stableId: String(entry.properties?.stable_key || entry.properties?.id || entry.label || `${entry.x}:${entry.y}`).trim(),
      shape: drawsAtlasIcon ? "icon" : shape,
      iconKey,
      markerRadiusPx: radiusPx ?? (iconCell ? Math.max(4.5, iconSizePx * 0.52) : radiusBase * radiusScale),
      hoverScale: Number(hoverScale || 1.18),
      highlightStroke: String(highlightStroke || strokeStyle || "#ffffff"),
      projectedPoint: [entry.x, entry.y],
      screenPoint: [entry.screenX, entry.screenY],
      coordinates: Array.isArray(entry.properties?.__coordinates) ? entry.properties.__coordinates : null,
      properties: entry.properties,
    };
    context.globalAlpha = opacity * (entry.fade ?? 1);
    markerEntry.hoverRadiusPx = getFacilityHoverRadiusPx(markerEntry);
    markerEntry.tooltipText = buildFacilityTooltipText(markerEntry);
    hoverEntries.push(markerEntry);
    const highlightFactor = buildFacilityEntryKey(markerEntry) && buildFacilityEntryKey(markerEntry) === activeHighlightKey ? markerEntry.hoverScale : 1;
    if (drawsAtlasIcon) {
      const iconWorldSize = (iconSizePx * highlightFactor) / zoomScale;
      const iconLeft = entry.x - (iconWorldSize / 2);
      const iconTop = entry.y - (iconWorldSize / 2);
      tintTransportFacilityIcon(context, {
        x: iconLeft,
        y: iconTop,
        size: iconWorldSize,
        tintColor: fillStyle,
        strokeColor: highlightFactor > 1 ? markerEntry.highlightStroke : strokeStyle,
        opacity: context.globalAlpha,
        scale: zoomScale,
        strokeScale,
      });
      context.drawImage(
        iconAtlasImage,
        iconCell.x,
        iconCell.y,
        iconCell.size,
        iconCell.size,
        iconLeft,
        iconTop,
        iconWorldSize,
        iconWorldSize,
      );
      return;
    }
    const radius = (markerEntry.markerRadiusPx * highlightFactor) / zoomScale;
    context.beginPath();
    if (shape === "square") {
      context.rect(entry.x - radius, entry.y - radius, radius * 2, radius * 2);
    } else {
      context.moveTo(entry.x, entry.y - radius);
      context.lineTo(entry.x + radius, entry.y);
      context.lineTo(entry.x, entry.y + radius);
      context.lineTo(entry.x - radius, entry.y);
      context.closePath();
    }
    context.fillStyle = fillStyle;
    context.strokeStyle = strokeStyle;
    context.lineWidth = ((entry.importanceRank >= 3 ? 1.4 : 1.1) * strokeScale) / zoomScale;
    context.fill();
    context.stroke();
  });
  context.restore();
  setVisibleFacilityHoverEntries(normalizedFamilyId, hoverEntries, {
    append: appendHoverEntries,
    packId: normalizedPackId,
  });

  if (!labelsEnabled) {
    collectContextMetric(metricName, nowMs() - startedAt, {
      featureCount: renderState.featureCount,
      visibleFeatureCount: renderState.entries.length,
      labelCount: 0,
      interactive: !!interactive,
      skipped: false,
      unfilteredVisibleFeatureCount: renderState.unfilteredVisibleFeatureCount,
      densityLevel: renderState.densityLevel,
      densityGridSizePx: renderState.densityGridSizePx,
      iconAtlasStatus: iconAtlasStatus || undefined,
    });
    return;
  }

  pendingLabelBatches.push({
    entries: renderState.entries,
    metricName,
    ...getTransportFacilityLabelBatchIdentity(runtimeState),
    options: {
      familyId: normalizedFamilyId,
      packId: appendHoverEntries ? normalizedPackId : null,
      labelColor,
      labelSize,
      labelHalo,
      nationalLabelScale,
      regionalLabelScale,
      radiusScale, radiusPx,
    },
  });

  collectContextMetric(metricName, nowMs() - startedAt, {
    featureCount: renderState.featureCount,
    visibleFeatureCount: renderState.entries.length,
    labelCount: 0,
    labelCandidateCount: renderState.entries.length,
    labelsDeferred: true,
    interactive: !!interactive,
    skipped: false,
    unfilteredVisibleFeatureCount: renderState.unfilteredVisibleFeatureCount,
    densityLevel: renderState.densityLevel,
    densityGridSizePx: renderState.densityGridSizePx,
    iconAtlasStatus: iconAtlasStatus || undefined,
  });
}

function currentDisplay(k) {
  return TRANSPORT_DISPLAY[resolveTransportScenarioProfile(runtimeState.activeScenarioId)][resolveTransportOverviewScaleTier(k)];
}

function getPointOptions(family, k, interactive) {
  const config = getTransportOverviewFamilyConfig(family);
  const profile = resolveTransportScenarioProfile(runtimeState.activeScenarioId);
  const strategy = resolveTransportOverviewPointStrategy(family, config, { scale: k, profile });
  const airport = family === "airport";
  const visual = (airport ? getTransportOverviewAirportVisualStyle : getTransportOverviewPortVisualStyle)(config.primaryColor, config.visualStrength);
  const defaults = getTransportCapabilityDefaultOverviewConfig(family);
  return { ...visual, familyId: family, interactive, visible: !!runtimeState.showTransport && !!runtimeState[airport ? "showAirports" : "showPorts"],
    pointStrategy: strategy, shape: airport ? "diamond" : "square", radiusPx: strategy.radius * (1 + .5 * (config.visualStrength - defaults.visualStrength)),
    opacity: Math.min(1, strategy.opacity * config.opacity / defaults.opacity), labelsEnabled: strategy.labelsEnabled,
    labelSize: config.labelSize, labelHalo: config.labelHalo, nationalLabelScale: 1.65, regionalLabelScale: 4.1,
    getLabelText: (p, f, options) => (airport ? getTransportOverviewAirportLabelText : getTransportOverviewPortLabelText)(
      p, config.labelMode, { ...options, labelSize: config.labelSize, profile }),
  };
}

function prepareFacilityPlan(k, interactive) {
  if (facilityPlan) return facilityPlan;
  const groups = [];
  const candidates = [];
  const display = currentDisplay(k);
  const add = (name, collection, options, pack, include) => {
    const preparedEntries = buildContextFacilityEntries(collection, options.pointStrategy, { getLabelText: options.getLabelText, include });
    const group = { name, collection, options, pack, preparedEntries: { ...preparedEntries, entries: [], densityLevel: resolveTransportOverviewScaleTier(k), densityGridSizePx: display.spacing } };
    groups.push(group);
    for (const entry of preparedEntries.entries) {
      const priority = options.familyId === "rail" && pack ? 3 : entry.importanceRank;
      candidates.push({ entry, group, priority });
    }
  };
  for (const [family, name, layer] of [["airport", "drawAirportsLayer", "airports"], ["port", "drawPortsLayer", "ports"]]) {
    const options = getPointOptions(family, k, interactive);
    const global = runtimeState[layer + "Data"];
    if (!options.visible || interactive) {
      groups.push({ name, collection: global, options });
      continue;
    }
    add(name, global, options);
    for (const pack of getDrawnTransportPacks(runtimeState, family)) {
      add(name + ":" + pack.packId, pack.collectionsByLayer[layer], options, pack);
    }
  }
  const era = eraRailwaysReplaceModernRail(runtimeState);
  if (runtimeState.showTransport && !interactive && ((era && k >= 1.65) || (!era && runtimeState.showRail && k >= TRANSPORT_DETAIL.stationZoom))) {
    const options = { familyId: "rail", visible: true, interactive, shape: "square", labelsEnabled: false,
      radiusPx: display.port.radius * .75, fillStyle: getTransportOverviewFamilyConfig("rail").primaryColor,
      opacity: display.port.opacity, pointStrategy: {}, getLabelText: () => "" };
    if (era) {
      const stations = getEraRailNetwork(runtimeState.scenarioEraRailwaysData).stations;
      if (stations.features.length) add("drawEraSupplyNodes", stations, options);
    } else {
      add("drawRailStationsMajorLayer", runtimeState.railStationsMajorData, options);
      for (const pack of getDrawnTransportPacks(runtimeState, "rail")) {
        add("drawRailStationsMajorLayer:" + pack.packId, pack.collectionsByLayer.rail_stations_major, options, pack,
          f => f.isInterchange || f.properties?.importance_rank >= 3 || f.properties?.importance === "capital_core");
      }
    }
  }
  const keys = candidate => getTransportPointMatchKeys(candidate.group.options.familyId, candidate.entry.properties, candidate.entry.properties.__coordinates);
  const replacements = new Map();
  for (const c of candidates) if (c.group.pack && c.group.options.familyId !== "rail") {
    for (const key of keys(c)) replacements.set(c.group.options.familyId + key, c);
  }
  const ranked = candidates.filter(c => {
    if (c.group.pack || c.group.options.familyId === "rail") return true;
    const replacement = keys(c).map(key => replacements.get(c.group.options.familyId + key)).find(Boolean);
    if (replacement) replacement.priority = Math.max(c.priority, replacement.priority);
    return !replacement;
  });
  ranked.sort((a,b) => b.priority - a.priority
    || (b.entry.properties.hubDegree || 0) - (a.entry.properties.hubDegree || 0)
    || a.entry.stableSortKey.localeCompare(b.entry.stableSortKey));
  const mp = viewportMP(), gap = display.spacing;
  const remaining = { airport: Math.floor(mp * display.airport.limit), port: Math.floor(mp * display.port.limit) };
  let total = remaining.airport + remaining.port;
  const cells = new Map();
  for (const { entry, group } of ranked) {
    const family = group.options.familyId;
    if (!total) break;
    if (remaining[family] === 0) continue;
    const x = Math.floor(entry.screenX / gap), y = Math.floor(entry.screenY / gap);
    let near = false;
    for (let i=x-1; i<=x+1 && !near; i++) for (let j=y-1; j<=y+1 && !near; j++) {
      near = cells.get(i + ":" + j)?.some(p => Math.hypot(p.screenX-entry.screenX, p.screenY-entry.screenY) < gap);
    }
    if (near) continue;
    entry.fade = transportReveal(k, family === "rail" ? (era ? 1.65 : TRANSPORT_DETAIL.stationZoom)
      : entry.importanceRank < 3 ? 4.1 : 0);
    if (!entry.fade) continue;
    const key = x + ":" + y;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(entry);
    group.preparedEntries.entries.push(entry);
    if (family !== "rail") remaining[family]--;
    total--;
  }
  return facilityPlan = groups;
}

function drawFacilityFamily(family, k, interactive) {
  syncRenderTargets();
  const groups = prepareFacilityPlan(k, interactive).filter(group => group.options.familyId === family);
  if (!groups.length) clearFacilityHoverEntries?.(family);
  for (const {name, collection, options, pack, preparedEntries} of groups) {
    drawContextFacilityPointLayer(name, collection, k, { ...options, preparedEntries, packId: pack?.packId, appendHoverEntries: !!pack });
  }
}

function drawStations(k, interactive) {
  const minimum = eraRailwaysReplaceModernRail(runtimeState) ? 1.65 : TRANSPORT_DETAIL.stationZoom;
  if (k >= minimum && (runtimeState.railStationsMajorData || eraRailwaysReplaceModernRail(runtimeState) || getDrawnTransportPacks(runtimeState, "rail").length)) {
    drawFacilityFamily("rail", k, interactive);
  } else clearFacilityHoverEntries?.("rail");
}
function drawAirportsLayer(k, { interactive = false } = {}) { drawFacilityFamily("airport", k, interactive); }
function drawPortsLayer(k, { interactive = false } = {}) { drawFacilityFamily("port", k, interactive); }

function selectTransportOverviewLabelEntries(candidates, {
  gridSize,
  isVisible,
  compare,
  getBucketParts = () => [],
} = {}) {
  const usedBuckets = new Set();
  const visibleLabelEntries = [];
  candidates
    .filter((entry) => typeof isVisible === "function" ? isVisible(entry) : true)
    .sort(compare)
    .forEach((entry) => {
      const bucketKey = [
        Math.round((entry.screenX ?? entry.x) / gridSize),
        Math.round((entry.screenY ?? entry.y) / gridSize),
        ...getBucketParts(entry),
      ].join(":");
      if (usedBuckets.has(bucketKey)) return;
      usedBuckets.add(bucketKey);
      visibleLabelEntries.push(entry);
    });
  return visibleLabelEntries;
}

function viewportMP() {
  const dpr = runtimeState.dpr || 1;
  const width = runtimeState.width || context?.canvas?.width / dpr;
  const height = runtimeState.height || context?.canvas?.height / dpr;
  return width && height ? width * height / 1e6 : 1;
}

const lengths = new WeakMap();
function projectedLength(feature, k) {
  const generation = getProjectionGeometryGeneration(projection);
  let cached = lengths.get(feature);
  if (!cached || cached.generation !== generation) {
    const length = pathCanvas.measure ? pathCanvas.measure(feature)
      : measureProjectedLineSetLength(projectTransportLineGeometry(feature.geometry, projection));
    cached = { generation, length };
    lengths.set(feature, cached);
  }
  return cached.length * k;
}

function viewportLabelMeasure(k) {
  if (!runtimeState.width || !runtimeState.height || !projection?.stream || !globalThis.d3?.geoClipRectangle) return null;
  const { x, y } = getCurrentZoomTransform();
  const clip = globalThis.d3.geoClipRectangle(-x/k, -y/k, (runtimeState.width-x)/k, (runtimeState.height-y)/k);
  const path = globalThis.d3.geoPath({ stream: output => projection.stream(clip(output)) });
  return feature => path.measure(feature) * k;
}

function drawLineFamily(family, k, interactive, era = false) {
  syncRenderTargets();
  const name = era ? "drawEraRailwaysLayer" : family === "rail" ? "drawRailwaysLayer" : "drawRoadsLayer";
  const visible = runtimeState.showTransport && (era ? runtimeState.showEraRailways :
    family === "road" ? runtimeState.showRoad : runtimeState.showRail && !eraRailwaysReplaceModernRail(runtimeState));
  const data = era ? runtimeState.scenarioEraRailwaysData : family === "rail" ? runtimeState.railwaysData : runtimeState.roadsData;
  const packs = era ? [] : getDrawnTransportPacks(runtimeState, family);
  const reason = !visible ? "hidden" : interactive ? "interactive-pass" : !pathCanvas ? "no-path" : "";
  if (reason || (!data && !packs.length)) {
    collectContextMetric(name, 0, { featureCount: getFeatureCollectionFeatureCount(data), visibleFeatureCount: 0,
      skipped: true, interactive, reason: reason || "no-data" });
    return;
  }
  const profile = era ? "historical" : resolveTransportScenarioProfile(runtimeState.activeScenarioId);
  const config = getTransportOverviewFamilyConfig(family);
  const strategy = resolveTransportOverviewLineStrategy(family, config, { scale: k, profile });
  const { display, styles } = strategy;
  const key = family === "rail" ? "railways" : "roads";
  const sources = [{ data: era ? getEraRailNetwork(data).lines : data, name, covered: getCompleteCoverageIsoSetForFamily(packs, family) },
    ...packs.map(pack => ({ data: pack.collectionsByLayer[key], name: name + ":" + pack.packId, packId: pack.packId }))];
  const started = nowMs();
  const candidates = [];
  const pixelsPerRadian = projection?.scale?.() * k;
  const defaults = getTransportCapabilityDefaultOverviewConfig(family);
  const widthFactor = 1 + (config.visualStrength - defaults.visualStrength) * .6;
  const maxWidth = Math.max(0, ...Object.values(styles).map(style => style.width)) * widthFactor;
  const casingWidth = family === "rail" && strategy.scaleTier !== "world" ? TRANSPORT_STROKES.railCasingWidth
    : family === "road" && profile === "modern" && strategy.scaleTier === "local" ? TRANSPORT_STROKES.casingWidth : 0;
  const padding = (maxWidth + casingWidth) / (2*k);
  // 线墨预算只算视口内的长度；完全在视口内的线直接用缓存的投影长度，跨边的线才裁剪测量。
  const measureVisible = viewportLabelMeasure(k);
  const measureLabel = strategy.labelsEnabled ? measureVisible : null;
  const visibleLengthOf = (feature, viewport) => !measureVisible || viewport.inside?.(feature) !== false
    ? projectedLength(feature, k) : measureVisible(feature);
  for (const source of sources) {
    source.count = 0;
    if (!source.data || !maxWidth) continue;
    source.viewport = lineViewport(source.data.features, padding);
    const groups = new Map();
    for (const feature of source.data.features) {
      const props = feature.properties;
      const lineClass = era ? props.class : getIncludedTransportOverviewLineClass(family, feature, strategy);
      if (!lineClass) continue;
      // 国家铁路包没有干线等级，完整包只替换全局线里的次级线，干线骨架仍由全局线画。
      if (source.covered?.size && !(family === "rail" && lineClass === "mainline")
        && isGlobalLineFeatureCoveredByCompletePack(feature, source.covered)) continue;
      let style = styles[lineClass], fade = 1, minimum;
      if (era) {
        if (props.level < display.eraLevel && !props.hubConnector) continue;
        style ||= styles.mainline;
        minimum = 0;
        if (!props.hubConnector) fade = transportReveal(k, props.level === 1 ? 4.1 : props.level === 2 ? 1.65 : 0);
      } else {
        fade = transportReveal(k, style.start);
        // 国家包预览已按连通链长筛过，这里与全局线用同一档位门槛。
        minimum = style.length;
      }
      if (!fade) continue;
      const corridor = feature.corridor;
      const length = corridor && pixelsPerRadian ? corridor.radians * pixelsPerRadian : projectedLength(feature, k);
      if (length < minimum || !source.viewport.contains(feature)) continue;
      const id = corridor || feature;
      let group = groups.get(id);
      if (!group) {
        group = { source, style, length, fade, lineClass, level: era ? props.level : 0,
          hubConnector: era && props.hubConnector, features: [], visibleLength: 0 };
        groups.set(id, group);
        candidates.push(group);
      }
      group.features.push(feature);
      group.visibleLength += visibleLengthOf(feature, source.viewport);
    }
  }
  candidates.sort((a,b) => b.level - a.level || b.style.width - a.style.width || b.length - a.length);
  let budget = viewportMP() * display.density[family];
  const batches = new Map();
  for (const item of candidates) {
    if (item.visibleLength > budget) continue;
    budget -= item.visibleLength;
    const { source, lineClass } = item;
    const batchKey = source.name + ":" + lineClass + ":" + item.fade + ":" + Number(item.hubConnector);
    if (!batches.has(batchKey)) batches.set(batchKey, { ...item, features: [], labels: [] });
    const batch = batches.get(batchKey);
    batch.features.push(...item.features);
    source.count += item.features.length;
    if (!strategy.labelsEnabled || item.visibleLength < TRANSPORT_DETAIL.labelLength) continue;
    const screenLength = measureLabel ? item.features.reduce((sum,f) => sum + measureLabel(f), 0) : item.visibleLength;
    if (screenLength < TRANSPORT_DETAIL.labelLength) continue;
    for (const feature of item.features) {
      const label = family === "road" ? getTransportOverviewRoadLabelText(feature.properties, config.labelMode)
        : getTransportOverviewRailLabelText(feature.properties);
      if (!label) continue;
      const anchor = getTransportLineFeatureLabelAnchor(feature, {getLineMidpointFromCoordinates, getMultiLineLabelAnchor});
      if (!anchor) continue;
      const [x,y] = projection(anchor);
      const view = getCurrentZoomTransform();
      if (runtimeState.width && (x*k+view.x < 0 || x*k+view.x > runtimeState.width)) continue;
      if (runtimeState.height && (y*k+view.y < 0 || y*k+view.y > runtimeState.height)) continue;
      batch.labels.push({ x, y, label, lineClass, priority: getRoadLabelClassPriority(lineClass), projectedLength: screenLength/k,
        minimumScreenLength: TRANSPORT_DETAIL.labelLength });
      break;
    }
  }
  for (const { source, style, fade, lineClass, hubConnector, features, labels } of batches.values()) {
    const opacity = Math.min(1, style.opacity * config.opacity / defaults.opacity) * fade;
    const width = style.width * widthFactor;
    for (const spec of buildTransportOverviewLineStrokeSpecs({ family, lineClass, hubConnector, width, opacity, color: config.primaryColor }, { strategy, k })) {
      drawTransportOverviewLineStroke(features, spec, source.viewport);
    }
    queueTransportLineLabels(source.name, labels, { familyId: family, packId: source.packId,
      labelColor: config.primaryColor, secondaryLabelColor: config.primaryColor });
  }
  for (const source of sources) collectContextMetric(source.name, nowMs() - started, {
    featureCount: getFeatureCollectionFeatureCount(source.data), visibleFeatureCount: source.count, interactive, skipped: false,
  });
}

function drawEraRailwaysLayer(k, { interactive = false } = {}) {
  drawLineFamily("rail", k, interactive, true);
}

function drawRailwaysLayer(k, { interactive = false } = {}) {
  pendingLabelBatches = pendingLabelBatches.filter(b => b.options.familyId !== "rail");
  drawEraRailwaysLayer(k, { interactive });
  drawLineFamily("rail", k, interactive);
  drawStations(k, interactive);
}

function drawRoadsLayer(k, { interactive = false } = {}) {
  pendingLabelBatches = pendingLabelBatches.filter(b => b.options.familyId !== "road");
  drawLineFamily("road", k, interactive);
}

  return {
    resetLabelCandidates,
    drawPendingLabels,
    drawAirportsLayer,
    drawPortsLayer,
    drawEraRailwaysLayer,
    drawRailwaysLayer,
    drawRoadsLayer,
    getTransportOverviewStyleConfig,
  };
}
