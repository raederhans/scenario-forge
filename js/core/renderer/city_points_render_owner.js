import { getMapLabelHierarchy } from "./map_label_hierarchy.js";
import { doScreenLabelBoxesOverlap } from "./screen_label_placement.js";
import { getProjectionGeometryGeneration } from "./projection_geometry_identity.js";

const DEFAULT_ZOOM_IDENTITY = Object.freeze({ x: 0, y: 0, k: 1 });
const CITY_MARKER_SPRITE_CACHE_LIMIT = 256;
export function resolveSettlementRank(entry) {
  const rawRank = String(entry?.settlementRank || "").trim().toLowerCase();
  if (rawRank === "metropolis" || rawRank === "large" || rawRank === "medium" || rawRank === "small" || rawRank === "town") {
    return rawRank;
  }
  if (rawRank === "major") return "large";
  if (rawRank === "regional") return "medium";
  if (rawRank === "minor") return "small";

  const rawTier = String(entry?.cityTier || "").trim().toLowerCase();
  if (rawTier === "metropolis" || rawTier === "large" || rawTier === "medium" || rawTier === "small" || rawTier === "town") {
    return rawTier;
  }
  if (rawTier === "major") return "large";
  if (rawTier === "regional") return "medium";
  if (rawTier === "minor") return "small";

  return "small";
}

export function createCityPointsRenderOwner({
  state = {},
  constants = {},
  getters = {},
  helpers = {},
} = {}) {
  const runtimeState = state;
  const {
    cityMarkerSizeLimitsPx = {},
    cityMarkerThemeGraphite = "classic_graphite",
    cityRevealProfileHybrid = "hybrid_country_budget",
  } = constants;
  const {
    buildCityRevealPlan = () => ({ markerEntries: [], labelEntries: [] }),
    prepareCityRevealPlan = null,
    isPrivatePreparationEnabled = () => false,
    clamp = (value, min, max) => Math.min(max, Math.max(min, value)),
    collectContextMetric = () => {},
    drawCityLabelsFromEntries = () => 0,
    getCityMarkerRenderStyle = () => ({}),
    getCityMarkerSizePx = () => 0,
    getCityPaintOverscanPx = () => 48,
    getCityTooltipText = () => "",
    getCityVisualCapitalState = (entry) => !!entry?.isCapital,
    getEffectiveCityCollection = () => null,
    getEffectiveCityCollectionSource = () => null,
    isEffectiveCityCollectionSourceCurrent = () => false,
    getCachedEffectiveCityCollection = () => null,
    prepareEffectiveCityCollection = null,
    installEffectiveCityCollection = () => false,
    getHoverEntryHitPriority = () => 0,
    getPointer = () => null,
    getZoomIdentity = () => DEFAULT_ZOOM_IDENTITY,
    getFeatureCollectionFeatureCount = (collection) => (
      Array.isArray(collection?.features) ? collection.features.length : 0
    ),
    isCityEntryEligibleForLandHit = () => false,
    normalizeCityLayerStyleConfig = (config) => config || {},
    nowMs = () => Date.now(),
    recordInteractionDurationMetric = () => {},
    recordRenderPerfMetric = () => {},
  } = helpers;
  const {
    getContext = () => null,
    getMapSvg = () => null,
    getProjection = () => null,
  } = getters;

  const cityMarkerSpriteCache = new Map();
  let lastRevealPlan = null;
  let preparedRevealPlan = null;
  let privatePreparation = null;
  let visibleCityHoverEntries = [];
  let visibleCityView = null;
  // City names placed by the last full labels pass: [{ id, screenPoint }].
  let lastDrawnCityLabels = [];
  let context = null;
  let projection = null;
  let mapSvg = null;

  function syncRenderTargets() {
    context = getContext();
    projection = getProjection();
    mapSvg = getMapSvg();
  }

  function createCityMarkerSpriteCanvas(width, height) {
    if (typeof OffscreenCanvas === "function") {
      return new OffscreenCanvas(width, height);
    }
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas;
    }
    return null;
  }

  function getCityMarkerVisualSpec(entry, config = {}) {
    const sizePx = Math.max(3, Number(entry?.markerSizePx || getCityMarkerSizePx(entry, config) || 3));
    const settlementRank = resolveSettlementRank(entry);
    const isCapital = Boolean(getCityVisualCapitalState(entry, config));

    // Policy provides actual diameter 10/8/6/4.5/3 for metropolis/large/medium/small/town.
    // Use rankRadius = sizePx / 2 with safe minimum >= 1.5, avoiding arbitrary larger minima.
    const rankRadius = Math.max(1.5, sizePx / 2);
    const isBullseye = settlementRank === "metropolis";
    // medium is filled; small and town are hollow to match the approved legend
    const isHollow = settlementRank === "small" || settlementRank === "town";
    const innerRadius = isBullseye ? Math.max(1.0, rankRadius * 0.44) : 0;

    // Eliminate wide halo; keep symbols compact on world overview with 1px anti-aliasing margin
    const halfDim = Math.ceil(rankRadius + 1);
    const widthPx = Math.max(4, halfDim * 2);
    const heightPx = widthPx;

    return {
      sizePx,
      settlementRank,
      cityTier: String(entry?.cityTier || "minor").trim().toLowerCase(),
      rankRadius,
      discRadius: rankRadius,
      discHeight: rankRadius,
      isHollow,
      isBullseye,
      innerRadius,
      isCapital,
      starOuter: rankRadius,
      starInner: Math.max(0.7, rankRadius * 0.48),
      widthPx,
      heightPx,
      capitalTopExtra: 0,
    };
  }

  function drawCirclePath(ctx, cx, cy, radius) {
    ctx.beginPath();
    if (typeof ctx.arc === "function") {
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    } else if (typeof ctx.ellipse === "function") {
      ctx.ellipse(cx, cy, radius, radius, 0, 0, Math.PI * 2);
    }
  }

  function drawStarPath(ctx, cx, cy, outerR, innerR) {
    ctx.beginPath();
    const starPoints = 5;
    for (let i = 0; i < starPoints * 2; i++) {
      const angle = -Math.PI / 2 + (i * Math.PI / starPoints);
      const r = (i % 2 === 0) ? outerR : innerR;
      const px = cx + Math.cos(angle) * r;
      const py = cy + Math.sin(angle) * r;
      if (i === 0) {
        ctx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
      }
    }
    if (typeof ctx.closePath === "function") {
      ctx.closePath();
    }
  }

  function renderCityMarkerSprite(spriteContext, spec, tokens, entry) {
    const {
      rankRadius,
      isHollow,
      isBullseye,
      innerRadius,
      isCapital,
      starOuter,
      starInner,
      widthPx,
      heightPx,
    } = spec;

    const cx = widthPx / 2;
    const cy = heightPx / 2;

    const fillMid = tokens?.fillMid || tokens?.fill || tokens?.fillTop || "#303844";
    const strokeColor = tokens?.stroke || "rgba(245, 188, 86, 0.72)";
    const capitalAccent = tokens?.capitalAccent || "rgba(240, 184, 79, 0.98)";
    const rimDark = tokens?.rimDark || "rgba(5, 9, 15, 0.58)";

    spriteContext.save();
    spriteContext.lineJoin = "round";
    spriteContext.lineCap = "round";

    // 1. Capital Identity: single restrained star identity matching capital size without extra expansion
    if (isCapital) {
      drawStarPath(spriteContext, cx, cy, starOuter, starInner);
      if (isHollow) {
        spriteContext.strokeStyle = capitalAccent;
        spriteContext.lineWidth = 1;
        spriteContext.stroke();
      } else {
        spriteContext.fillStyle = capitalAccent;
        spriteContext.fill();
        spriteContext.strokeStyle = rimDark;
        spriteContext.lineWidth = 1;
        spriteContext.stroke();
      }
      if (isBullseye) {
        drawCirclePath(spriteContext, cx, cy, innerRadius);
        spriteContext.fillStyle = fillMid;
        spriteContext.fill();
      }
    } else if (isBullseye) {
      // Metropolis: outer circle + inner solid dot (bullseye)
      drawCirclePath(spriteContext, cx, cy, rankRadius);
      spriteContext.strokeStyle = strokeColor;
      spriteContext.lineWidth = 1;
      spriteContext.stroke();

      drawCirclePath(spriteContext, cx, cy, innerRadius);
      spriteContext.fillStyle = fillMid;
      spriteContext.fill();
    } else if (isHollow) {
      // Small / Town: flat hollow circle
      drawCirclePath(spriteContext, cx, cy, rankRadius);
      spriteContext.strokeStyle = strokeColor;
      spriteContext.lineWidth = 1;
      spriteContext.stroke();
    } else {
      // Large / Medium: flat solid filled circle
      drawCirclePath(spriteContext, cx, cy, rankRadius);
      spriteContext.fillStyle = fillMid;
      spriteContext.fill();
      spriteContext.strokeStyle = strokeColor;
      spriteContext.lineWidth = 1;
      spriteContext.stroke();
    }

    spriteContext.restore();
    return {
      anchorX: cx,
      anchorY: cy,
    };
  }

  function getCityMarkerSprite(entry, config = {}, pixelDensity = 1) {
    const spec = getCityMarkerVisualSpec(entry, config);
    const sizePx = spec.sizePx;
    const themeKey = String(config.theme || cityMarkerThemeGraphite).trim().toLowerCase();
    const baseColorKey = String(config.color || "");
    const capitalColorKey = String(config.capitalColor || "");
    const markerStyle = getCityMarkerRenderStyle(entry, config) || {};
    const backgroundKey = markerStyle.backgroundColor || "none";
    const tokens = markerStyle.tokens;
    // Match the actual sprite inputs, so unrelated map color edits can reuse it.
    const spriteKey = JSON.stringify([
      themeKey,
      spec.settlementRank,
      String(entry?.cityTier || "minor"),
      spec.isCapital ? "capital" : "regular",
      sizePx,
      pixelDensity,
      baseColorKey,
      capitalColorKey,
      backgroundKey,
      Number(cityMarkerSizeLimitsPx.capital || 24),
      tokens?.fillTop,
      tokens?.fillMid || tokens?.fillTop,
      tokens?.fillBottom,
      tokens?.baseShadow,
      tokens?.stroke,
      tokens?.rimDark || tokens?.fillBottom,
      tokens?.highlight,
      tokens?.specular || tokens?.highlight,
      tokens?.capitalAccent,
      tokens?.capitalHighlight,
    ]);
    if (cityMarkerSpriteCache.has(spriteKey)) {
      const cached = cityMarkerSpriteCache.get(spriteKey);
      cityMarkerSpriteCache.delete(spriteKey);
      cityMarkerSpriteCache.set(spriteKey, cached);
      return cached;
    }

    const canvas = createCityMarkerSpriteCanvas(
      Math.ceil(spec.widthPx * pixelDensity),
      Math.ceil(spec.heightPx * pixelDensity),
    );
    const sprite = {
      canvas,
      width: spec.widthPx,
      height: spec.heightPx,
      anchorX: spec.widthPx / 2,
      anchorY: spec.heightPx / 2,
    };
    if (!canvas) {
      cacheCityMarkerSprite(spriteKey, sprite);
      return sprite;
    }

    const spriteContext = canvas.getContext("2d");
    if (!spriteContext) {
      cacheCityMarkerSprite(spriteKey, sprite);
      return sprite;
    }

    // Keep sprite geometry and anchors in logical pixels, including fractional
    // densities whose bitmap dimensions must round up to whole pixels.
    spriteContext.scale(canvas.width / sprite.width, canvas.height / sprite.height);
    const anchor = renderCityMarkerSprite(spriteContext, spec, tokens, entry);
    sprite.anchorX = anchor.anchorX;
    sprite.anchorY = anchor.anchorY;
    cacheCityMarkerSprite(spriteKey, sprite);
    return sprite;
  }

  function cacheCityMarkerSprite(key, sprite) {
    cityMarkerSpriteCache.set(key, sprite);
    if (cityMarkerSpriteCache.size > CITY_MARKER_SPRITE_CACHE_LIMIT) {
      cityMarkerSpriteCache.delete(cityMarkerSpriteCache.keys().next().value);
    }
  }

  function getCityHoverRadiusPx(entry) {
    return Math.max(7, Number(entry?.markerSizePx || 0) * 0.92 + (entry?.isCapital ? 2.4 : 1.4));
  }

  function cacheVisibleCityHoverEntries(entries = [], config = getCityRevealConfig()) {
    visibleCityHoverEntries = Array.isArray(entries)
      ? entries
        .filter((entry) => Array.isArray(entry?.screenPoint) && entry.screenPoint.length >= 2)
        .map((entry) => ({
          ...entry,
          hoverRadiusPx: getCityHoverRadiusPx(entry),
          clickRadiusPx: Math.max(4, Number(entry.markerSizePx || getCityMarkerSizePx(entry, config) || 3) / 2 + 2),
          tooltipText: getCityTooltipText(entry),
        }))
      : [];
    visibleCityView = visibleCityHoverEntries.length && (config.opacity ?? 1) > 0 ? {
      key: getCityInteractionViewKey(),
      style: Object.entries(runtimeState.styleConfig?.cityPoints || {}),
    } : null;
  }

  function getCitySceneViewKey(cityCollection, transform, currentProjection = getProjection()) {
    return [
      cityCollection, cityCollection?.features, cityCollection?.features?.length, runtimeState.cityLayerRevision,
      runtimeState.cityNameOverrides,
      runtimeState.showCityPoints, runtimeState.worldCitiesData, runtimeState.scenarioCityOverridesData,
      !!runtimeState.showModernPlaceNames, runtimeState.currentLanguage,
      runtimeState.activeScenarioId, runtimeState.sceneGeneration, runtimeState.scenarioDataGeneration,
      runtimeState.scenarioStrategicValuesData, runtimeState.scenarioStrategicValuesRevision, runtimeState.sovereigntyRevision,
      runtimeState.sovereigntyByFeatureId,
      runtimeState.scenarioCountriesByTag, runtimeState.activeScenarioManifest,
      runtimeState.urbanData, currentProjection, getProjectionGeometryGeneration(currentProjection),
      transform?.x, transform?.y, transform?.k,
      runtimeState.width, runtimeState.height, getCityPaintOverscanPx(),
    ];
  }

  function getCityRevealViewKey(cityCollection, scale, transform, config, currentProjection = getProjection()) {
    return [
      ...getCitySceneViewKey(cityCollection, transform, currentProjection),
      scale,
      // Normalization returns fresh objects. Compare their values, including
      // future normalized fields, rather than their allocation identity.
      JSON.stringify(Object.keys(config).sort().map((name) => [name, config[name]])),
    ];
  }

  const sameViewKey = (left, right) => !!left && !!right && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]));

  function getCityInteractionViewKey() {
    return [
      ...getCitySceneViewKey(getCachedEffectiveCityCollection(), runtimeState.zoomTransform || getZoomIdentity()),
      runtimeState.colorRevision, runtimeState.visualOverrides, runtimeState.capitalOverrides,
      runtimeState.projectCities, runtimeState.deferContextBasePass, runtimeState.topologyRevision,
    ];
  }

  function hasCurrentVisibleCityView() {
    if (!visibleCityView || !runtimeState.showCityPoints || runtimeState.deferContextBasePass
      || !sameViewKey(visibleCityView.key, getCityInteractionViewKey())) return false;
    // Check raw style values, including in-place edits, without normalizing or
    // serializing style on each pointer move.
    const currentStyle = runtimeState.styleConfig?.cityPoints || {};
    return Object.keys(currentStyle).length === visibleCityView.style.length
      && visibleCityView.style.every(([key, value]) => Object.is(currentStyle[key], value));
  }

  function getCityRevealConfig() {
    const config = normalizeCityLayerStyleConfig(runtimeState.styleConfig?.cityPoints || {});
    return config.revealProfile === cityRevealProfileHybrid ? config : { ...config, revealProfile: cityRevealProfileHybrid };
  }

  function cancelPreparation() {
    privatePreparation = null;
  }

  function prepareCurrentView(k, options = {}) {
    if (!isPrivatePreparationEnabled() || typeof prepareCityRevealPlan !== "function"
      || typeof prepareEffectiveCityCollection !== "function") {
      cancelPreparation();
      return null;
    }
    const source = getEffectiveCityCollectionSource();
    const currentProjection = getProjection();
    if (!runtimeState.showCityPoints || !currentProjection) {
      cancelPreparation();
      return null;
    }
    const rawTransform = runtimeState.zoomTransform || getZoomIdentity();
    const transform = { x: rawTransform?.x, y: rawTransform?.y, k: rawTransform?.k };
    const scale = Math.max(0.0001, Number(transform.k || k || 1));
    const config = getCityRevealConfig();
    const key = getCityRevealViewKey(null, scale, transform, config, currentProjection);
    if (isEffectiveCityCollectionSourceCurrent(preparedRevealPlan?.source)
      && sameViewKey(preparedRevealPlan?.viewKey, key)
      && sameViewKey(preparedRevealPlan.key,
        getCityRevealViewKey(getCachedEffectiveCityCollection(), scale, transform, config, currentProjection))) return null;
    if (isEffectiveCityCollectionSourceCurrent(privatePreparation?.source)
      && sameViewKey(privatePreparation?.key, key)) return privatePreparation.promise;
    const job = { key, source, promise: null };
    privatePreparation = job;
    const current = () => {
      if (privatePreparation !== job || options.signal?.aborted || options.isCurrent?.() === false
        || !isPrivatePreparationEnabled() || getProjection() !== currentProjection
        || !isEffectiveCityCollectionSourceCurrent(source)) return false;
      const liveTransform = runtimeState.zoomTransform || getZoomIdentity();
      const liveScale = Math.max(0.0001, Number(liveTransform?.k || k || 1));
      return sameViewKey(key, getCityRevealViewKey(null, liveScale, liveTransform, getCityRevealConfig()));
    };
    // The policy's first step yields before entering any collection/projection
    // helper. No context, hover list or label reservation is touched here.
    job.promise = (async () => {
      const prepared = await prepareEffectiveCityCollection(source, { ...options, isCurrent: current });
      if (!prepared || !current()) return false;
      const cityCollection = prepared.collection;
      const plan = cityCollection?.features?.length
        ? await prepareCityRevealPlan(cityCollection, scale, transform, config, { ...options, isCurrent: current, projection: currentProjection })
        : { markerEntries: [], labelEntries: [] };
      if (!plan || !current()) return false;
      // Source and plan become visible together, after both private stages.
      const readyKey = getCityRevealViewKey(cityCollection, scale, transform, config, currentProjection);
      if (!installEffectiveCityCollection(prepared)) return false;
      preparedRevealPlan = { key: readyKey, viewKey: key, source, plan };
      return true;
    })().finally(() => {
      if (privatePreparation === job) privatePreparation = null;
    });
    return job.promise;
  }

  function getReusableCityRevealPlan(cityCollection, scale, transform, config) {
    const baseKey = getCityRevealViewKey(cityCollection, scale, transform, config, projection);
    const usePrepared = isPrivatePreparationEnabled() && typeof prepareCityRevealPlan === "function";
    const key = [...baseKey, !!runtimeState.deferExactAfterSettle];
    if (usePrepared && !sameViewKey(preparedRevealPlan?.key, baseKey)) return null;
    if (!usePrepared && !sameViewKey(lastRevealPlan?.key, key)) {
      lastRevealPlan = { key, plan: buildCityRevealPlan(cityCollection, scale, transform, config, { projection }) };
    }
    const template = usePrepared ? preparedRevealPlan.plan : lastRevealPlan.plan;
    // Label placement writes fields onto entries. Copy only the selected
    // entries, preserving aliases between markers and labels within this call.
    const selected = new Map();
    const cloneEntry = (entry) => {
      if (!selected.has(entry)) selected.set(entry, { ...entry });
      return selected.get(entry);
    };
    return {
      markerEntries: Array.isArray(template?.markerEntries) ? template.markerEntries.map(cloneEntry) : [],
      labelEntries: !runtimeState.deferExactAfterSettle && Array.isArray(template?.labelEntries) ? template.labelEntries.map(cloneEntry) : [],
      labelBudget: template?.labelBudget,
    };
  }

  function getCityLayerRenderState(k, { interactive = false, cacheHoverEntries = false } = {}) {
    syncRenderTargets();
    const privateMode = isPrivatePreparationEnabled();
    const cityCollection = privateMode ? getCachedEffectiveCityCollection() : getEffectiveCityCollection();
    const featureCount = getFeatureCollectionFeatureCount(cityCollection);
    if (!runtimeState.showCityPoints || !cityCollection?.features?.length || !projection) {
      if (cacheHoverEntries) {
        cacheVisibleCityHoverEntries([]);
      }
      return {
        featureCount,
        markerEntries: [],
        labelEntries: [],
        skipped: true,
        reason: !runtimeState.showCityPoints ? "hidden" : !projection ? "no-projection"
          : privateMode && !isEffectiveCityCollectionSourceCurrent(preparedRevealPlan?.source) ? "preparing" : "no-data",
      };
    }

    const config = normalizeCityLayerStyleConfig(runtimeState.styleConfig?.cityPoints || {});
    const transform = runtimeState.zoomTransform || getZoomIdentity();
    const scale = Math.max(0.0001, Number(transform?.k || k || 1));
    const opacity = config.opacity;
    const plan = getReusableCityRevealPlan(cityCollection, scale, transform,
      config.revealProfile === cityRevealProfileHybrid ? config : { ...config, revealProfile: cityRevealProfileHybrid });
    const markerEntries = Array.isArray(plan?.markerEntries) ? plan.markerEntries : [];

    if (!markerEntries.length) {
      if (cacheHoverEntries) {
        cacheVisibleCityHoverEntries([]);
      }
      return {
        featureCount,
        skipped: true,
        reason: plan ? "culled" : "preparing",
        markerEntries,
        labelEntries: [],
        config,
        scale,
        opacity,
      };
    }
    if (cacheHoverEntries) {
      cacheVisibleCityHoverEntries(markerEntries, config);
    }
    return {
      featureCount,
      markerEntries,
      labelEntries: !interactive && config.showLabels ? plan.labelEntries || [] : [],
      labelBudget: plan.labelBudget,
      skipped: false,
      reason: "",
      config,
      scale,
      opacity,
    };
  }

  function drawCityMarkersFromEntries(markerEntries, { config, scale, opacity, interactive = false, occupiedBoxes, layoutOnly = false, avoidCollisions = false } = {}) {
    syncRenderTargets();
    if (!context || !Array.isArray(markerEntries) || !markerEntries.length) return [];
    const drawnEntries = [];
    const transform = context.getTransform?.();
    const targetDensity = transform
      ? Math.max(Math.hypot(transform.a, transform.b), Math.hypot(transform.c, transform.d)) / scale
      : 1;
    const pixelDensity = Number.isFinite(targetDensity) && targetDensity > 0 ? targetDensity : 1;
    if (!layoutOnly) {
      context.save();
      context.globalCompositeOperation = "source-over";
      context.lineJoin = "round";
      context.lineCap = "round";
      context.globalAlpha = interactive ? Math.min(opacity, 0.8) : opacity;
    }

    markerEntries.forEach((entry) => {
      const spriteEntry = getCityVisualCapitalState(entry, config)
        ? entry
        : {
          ...entry,
          isCapital: false,
          markerSizePx: null,
        };
      const sprite = getCityMarkerSprite(spriteEntry, config, pixelDensity);
      if (!sprite?.canvas) return;
      const markerBox = entry.screenPoint ? {
        x: entry.screenPoint[0] - sprite.anchorX, y: entry.screenPoint[1] - sprite.anchorY,
        w: sprite.width, h: sprite.height,
      } : null;
      if (avoidCollisions && markerBox && occupiedBoxes?.some((box) => doScreenLabelBoxesOverlap(markerBox, box))) return;
      const drawWidth = sprite.width / scale;
      const drawHeight = sprite.height / scale;
      const drawX = entry.anchor[0] - (sprite.anchorX / scale);
      const drawY = entry.anchor[1] - (sprite.anchorY / scale);
      if (!layoutOnly) context.drawImage(sprite.canvas, drawX, drawY, drawWidth, drawHeight);
      drawnEntries.push(entry);
      if (occupiedBoxes && opacity > 0 && entry.screenPoint) {
        occupiedBoxes.push({
          x: entry.screenPoint[0] - sprite.anchorX,
          y: entry.screenPoint[1] - sprite.anchorY,
          w: sprite.width,
          h: sprite.height,
        });
      }
    });
    if (!layoutOnly) context.restore();
    return drawnEntries;
  }

  function drawCityPointsLayer(k, { interactive = false } = {}) {
    const startedAt = nowMs();
    const renderState = getCityLayerRenderState(k, {
      interactive,
      cacheHoverEntries: true,
    });
    if (renderState.skipped) {
      collectContextMetric("drawCityPointsLayer", nowMs() - startedAt, {
        featureCount: renderState.featureCount,
        visibleFeatureCount: 0,
        labelCount: 0,
        interactive: !!interactive,
        skipped: true,
        reason: renderState.reason,
      });
      return;
    }
    // Marker set depends strictly on policy (same across interactive and settled passes)
    const drawnEntries = drawCityMarkersFromEntries(renderState.markerEntries, {
      config: renderState.config,
      scale: renderState.scale,
      opacity: renderState.opacity,
      interactive,
    });
    cacheVisibleCityHoverEntries(drawnEntries, renderState.config);
    collectContextMetric("drawCityPointsLayer", nowMs() - startedAt, {
      featureCount: renderState.featureCount,
      visibleFeatureCount: drawnEntries.length,
      labelCount: 0,
      interactive: !!interactive,
      skipped: false,
    });
  }

  function reserveCityMarkerBoxes(k, occupiedBoxes) {
    if (runtimeState.deferContextBasePass) return;
    const renderState = getCityLayerRenderState(k);
    if (renderState.skipped) return;
    drawCityMarkersFromEntries(renderState.markerEntries, {
      config: renderState.config,
      scale: renderState.scale,
      opacity: renderState.opacity,
      occupiedBoxes,
      layoutOnly: true,
    });
  }

  function reserveOverviewLabelBoxes(k, occupiedBoxes) {
    if (runtimeState.deferContextBasePass) return null;
    const renderState = getCityLayerRenderState(k);
    if (renderState.skipped) return null;
    const capitalMarkers = renderState.markerEntries.filter((entry) => getCityVisualCapitalState(entry, renderState.config));
    drawCityMarkersFromEntries(capitalMarkers, {
      config: renderState.config, scale: renderState.scale, opacity: renderState.opacity,
      occupiedBoxes, layoutOnly: true,
    });
    const capitalEntries = renderState.labelEntries.filter((entry) => getCityVisualCapitalState(entry, renderState.config));
    const start = occupiedBoxes.length;
    const hierarchy = getMapLabelHierarchy(renderState.scale, runtimeState);
    drawCityLabelsFromEntries(capitalEntries, {
      config: renderState.config, scale: renderState.scale, occupiedBoxes,
      labelBudget: renderState.labelBudget, layoutOnly: true,
      labelOpacity: hierarchy.cityOpacity, capitalLabelOpacity: hierarchy.capitalOpacity,
    });
    return { renderState, capitalMarkers, capitalEntries, capitalBoxes: occupiedBoxes.slice(start) };
  }

  function drawLabelsPass(k, { interactive = false, occupiedBoxes = [], markersReserved = false, overviewLayout = null } = {}) {
    const startedAt = nowMs();
    if (interactive) {
      recordRenderPerfMetric("drawLabelsPass", nowMs() - startedAt, {
        interactive: true,
        skipped: true,
        reason: "interactive",
        labelCount: 0,
      });
      return;
    }
    if (runtimeState.deferContextBasePass) {
      lastDrawnCityLabels = [];
      recordRenderPerfMetric("drawLabelsPass", nowMs() - startedAt, {
        interactive: false,
        skipped: true,
        reason: "staged-apply",
        labelCount: 0,
      });
      return;
    }
    const renderState = overviewLayout?.renderState || getCityLayerRenderState(k, {
      interactive: false,
      cacheHoverEntries: true,
    });
    if (renderState.skipped || !renderState.markerEntries.length) {
      lastDrawnCityLabels = [];
      recordRenderPerfMetric("drawLabelsPass", nowMs() - startedAt, {
        interactive: false,
        skipped: true,
        reason: renderState.reason || "markers-hidden",
        featureCount: renderState.featureCount,
        visibleFeatureCount: renderState.markerEntries.length,
        labelCount: 0,
      });
      return;
    }
    // Overview passes reserve capitals before country names. Draw those
    // symbols here without claiming their bounds twice.
    const markerOptions = {
      config: renderState.config,
      scale: renderState.scale,
      opacity: renderState.opacity,
      interactive: false,
    };
    // At overview scale, ordinary city symbols yield to country titles. The
    // capital symbols and names were reserved first and always keep their slot.
    const drawnEntries = overviewLayout ? [
      ...drawCityMarkersFromEntries(overviewLayout.capitalMarkers, markerOptions),
      ...drawCityMarkersFromEntries(renderState.markerEntries.filter((entry) => !getCityVisualCapitalState(entry, renderState.config)),
        { ...markerOptions, occupiedBoxes, avoidCollisions: true }),
    ] : drawCityMarkersFromEntries(renderState.markerEntries, { ...markerOptions, occupiedBoxes: markersReserved ? undefined : occupiedBoxes });
    cacheVisibleCityHoverEntries(drawnEntries, renderState.config);
    const hierarchy = getMapLabelHierarchy(renderState.scale, runtimeState);
    const labelOptions = {
      config: renderState.config,
      scale: renderState.scale,
      occupiedBoxes,
      labelBudget: renderState.labelBudget,
      labelOpacity: hierarchy.cityOpacity,
      capitalLabelOpacity: hierarchy.capitalOpacity,
    };
    let labelCount = 0;
    if (overviewLayout) {
      // Country placements have already respected these reserved names. Release
      // their boxes so the capitals can reclaim the same near-marker positions.
      const reserved = new Set(overviewLayout.capitalBoxes);
      for (let index = occupiedBoxes.length - 1; index >= 0; index -= 1) {
        if (reserved.has(occupiedBoxes[index])) occupiedBoxes.splice(index, 1);
      }
      labelCount = drawCityLabelsFromEntries(overviewLayout.capitalEntries, { ...labelOptions, reusePlacement: true });
      const drawnIds = new Set(drawnEntries.map((entry) => entry.id));
      const ordinaryEntries = renderState.labelEntries.filter((entry) => !getCityVisualCapitalState(entry, renderState.config) && drawnIds.has(entry.id));
      labelCount += drawCityLabelsFromEntries(ordinaryEntries, { ...labelOptions,
        labelBudget: Number.isFinite(renderState.labelBudget) ? Math.max(0, renderState.labelBudget - labelCount) : undefined });
    } else {
      labelCount = drawCityLabelsFromEntries(renderState.labelEntries, labelOptions);
    }
    lastDrawnCityLabels = [...new Set([...(overviewLayout?.capitalEntries || []), ...renderState.labelEntries])]
      .filter((entry) => entry.acceptedLabelPlacement)
      .map((entry) => ({ id: entry.cityId ?? entry.id, screenPoint: entry.screenPoint ? [...entry.screenPoint] : null }));
    recordRenderPerfMetric("drawLabelsPass", nowMs() - startedAt, {
      interactive: false,
      skipped: false,
      featureCount: renderState.featureCount,
      visibleFeatureCount: drawnEntries.length,
      labelCount,
      hierarchy,
    });
  }

  function probeCityEntries(event, { hover = false, click = false } = {}) {
    syncRenderTargets();
    const startedAt = nowMs();
    const eventType = String(event?.type || "hover").toLowerCase() === "mousemove" ? "hover" : String(event?.type || "unknown").toLowerCase();
    const report = (hit, skipped = false) => {
      if (!hover) return;
      recordInteractionDurationMetric("interactionHoverCityProbeDuration", nowMs() - startedAt, {
        eventType,
        entryCount: visibleCityHoverEntries.length,
        hit,
        ...(skipped ? { skipped: true } : {}),
      });
    };
    if (!visibleCityHoverEntries.length || !mapSvg || !hasCurrentVisibleCityView()) {
      report(false, true);
      return { hovered: null, clicked: null };
    }
    const pointer = getPointer(event, mapSvg);
    const [sx, sy] = Array.isArray(pointer) ? pointer : [];
    if (![sx, sy].every(Number.isFinite)) {
      report(false, true);
      return { hovered: null, clicked: null };
    }
    let hovered = null;
    let hoverDistance = Infinity;
    let hoverPriority = -1;
    let clicked = null;
    let clickDistance = Infinity;
    for (const entry of visibleCityHoverEntries) {
      const [entryX, entryY] = entry.screenPoint || [];
      if (!Number.isFinite(entryX) || !Number.isFinite(entryY)) continue;
      const distance = Math.hypot(sx - entryX, sy - entryY);
      if (hover && distance <= Math.max(6, Number(entry.hoverRadiusPx || 0))) {
        const priority = getHoverEntryHitPriority(entry);
        if (priority > hoverPriority || (priority === hoverPriority && distance < hoverDistance)) {
          hoverDistance = distance;
          hoverPriority = priority;
          hovered = entry;
        }
      }
      if (click && entry.feature && !entry.feature.properties?.__city_hidden
        && distance <= entry.clickRadiusPx && distance < clickDistance) {
        clickDistance = distance;
        clicked = entry;
      }
    }
    report(!!(hovered || clicked));
    return { hovered, clicked };
  }

  function getHoveredCityEntryFromEvent(event) {
    return probeCityEntries(event, { hover: true }).hovered;
  }

  function getHoveredCityTooltipEntry(event, hit, canInspectCity) {
    const supportsInspection = typeof canInspectCity === "function";
    const { hovered, clicked } = probeCityEntries(event, { hover: true, click: supportsInspection });
    // Match the click target before advertising an action. A broader hover
    // hit can favour a different city or fall outside its actual marker.
    if (clicked && supportsInspection && canInspectCity(event)) {
      return { ...clicked, opensDossier: true };
    }
    return isCityEntryEligibleForLandHit(hovered, hit) ? hovered : null;
  }

  // The marker itself is a city inspection target, even on a small coastal
  // parcel or before the underlying leaf topology has finished loading.
  function getClickedCityEntryFromEvent(event) {
    return probeCityEntries(event, { click: true }).clicked;
  }

  return {
    prepareCurrentView,
    cancelPreparation,
    getLastDrawnCityLabels: () => lastDrawnCityLabels.map((label) => ({ ...label })),
    cacheVisibleCityHoverEntries,
    drawCityMarkersFromEntries,
    drawCityPointsLayer,
    drawLabelsPass,
    reserveCityMarkerBoxes,
    reserveOverviewLabelBoxes,
    getCityLayerRenderState,
    getCityMarkerSprite,
    getCityMarkerVisualSpec,
    getHoveredCityEntryFromEvent,
    getHoveredCityTooltipEntry,
    getClickedCityEntryFromEvent,
    resolveSettlementRank,
  };
}
