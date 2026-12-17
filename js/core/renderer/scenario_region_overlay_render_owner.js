// Scenario water, special-region and Atlantropa overlays share one pass and cache lifecycle.
import { getSafeCanvasColor } from "./canvas_color_helpers.js";
import { isLakeRegion } from "./effective_water_regions.js";
import { clipRegionalLakeOutline, usesRegionalMarineMask } from "./regional_backdrop.js";
import { shouldDrawLakeOutline } from "./lake_outline_style.js";
import { normalizeLakeStyleConfig } from "../state_defaults.js";
import { createWaterHighlightDisplay } from "./water_highlight_display.js";
import { GeometryBudgetMap, getGeometryRetentionWeights, PROJECTED_PATH_CACHE_BUDGET } from "./geometry_cache_budget.js";
import { getFeatureId as getSharedFeatureId } from "../feature_identity.js";
import { getProjectionGeometryGeneration } from "./projection_geometry_identity.js";
import { createWaterRasterWorkerClient } from "../water_raster_worker_client.js";

// A single water feature may contain thousands of tiny islands. Only borrow
// native paths across the bounds pass for substantial rings, and only until
// that feature is painted. This targets the vertex-heavy coastlines without
// retaining thousands of tiny component paths alongside their combined path.
const WATER_TRACE_MIN_RING_POINTS = 32;

function traceWaterBounds(part, pathSvg, inScreen, paths) {
  const projection = pathSvg.projection?.();
  const digits = pathSvg.digits?.();
  if (!projection?.stream || !globalThis.d3?.geoPath || !Number.isInteger(digits) || digits < 0 || digits > 15) return null;
  const scale = 10 ** digits;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let first = true;
  const extend = (x, y) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  // Use the same clipped, resampled D3 stream as pathSvg.bounds(). Keep
  // unrounded bounds for culling, but match SVG precision on the native path.
  const sink = {
    path: null,
    moveTo(x, y) {
      extend(x, y);
      if (first) {
        first = false;
        // One visible point proves intersection. Otherwise measure only,
        // leaving polygons that cross into view to the ordinary draw path.
        if (inScreen({ minX, minY, maxX, maxY })) this.path = new globalThis.Path2D();
      }
      this.path?.moveTo(Math.round(x * scale) / scale, Math.round(y * scale) / scale);
    },
    lineTo(x, y) {
      extend(x, y);
      this.path?.lineTo(Math.round(x * scale) / scale, Math.round(y * scale) / scale);
    },
    closePath() { this.path?.closePath(); },
  };
  try {
    globalThis.d3.geoPath(projection, sink)(part);
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
    if (sink.path) paths.set(part, sink.path);
    return [[minX, minY], [maxX, maxY]];
  } catch {
    return null;
  } finally {
    // D3 retains its most recent projection stream.
    sink.path = null;
  }
}

export function createScenarioRegionOverlayRenderOwner(runtimeState, {
  rendererSurfaceHost,
  scenarioLayerCache,
  cloneZoomTransform,
  nowMs,
  collectContextMetric,
  isWaterRegionRenderable,
  getWaterRegionDefaultStyle,
  collectSafeWaterRegionGeometryParts,
  projectedGeoBoundsInScreen,
  computeProjectedGeoBounds,
  getWaterRegionColor,
  getOceanSurfacePattern = () => null,
  applyOceanClipMask,
  applyPhysicalLandClipMask,
  getEffectiveAtlantropaFeatures,
  getLogicalCanvasDimensions,
  shouldExcludePoliticalVisualFeature,
  shouldSkipFeature,
  pathBoundsInScreen,
  getResolvedFeatureColor,
  getPopulationUnestimatedOverlayColor = () => null,
  LAND_FILL_COLOR,
  getPoliticalFeaturePathEntry,
  getScenarioWaterVisualRevisionToken,
  isWaterRegionEnabled,
  isMacroOceanWaterRegion,
  isBaseGeographyScenarioFeature,
  isSpecialRegionEnabled,
  getSpecialRegionOpacity,
  getSpecialRegionColor,
  getSpecialRegionStrokeColor,
  getScenarioSpecialVisualRevisionToken,
  isScenarioAtlantropaVisible,
  getEffectiveWaterRegionFeatures,
  getEffectiveSpecialRegionFeatures,
  getForcedScenarioWaterCacheMode,
  getScenarioWaterCacheComplexitySignals,
  shouldEnableContextScenarioTransformReuse,
  shouldUseDirectScenarioWaterDraw,
  waterPathCacheBudget = PROJECTED_PATH_CACHE_BUDGET,
  scheduleWaterWork = (callback) => globalThis.setTimeout(callback, 0),
  cancelWaterWork = (handle) => globalThis.clearTimeout(handle),
  requestRender = () => {},
  onWaterPreparationUnavailable = () => {},
  getScenarioWaterRasterLayout = null,
  withRenderTarget = null,
  prepareTargetContext = null,
  resourceBudget = null,
  getWaterPreparationRevision = null,
  getWaterWorkerProjectionOptions = null,
  getWaterPatternSource = () => null,
  createWaterWorkerClient = createWaterRasterWorkerClient,
}) {
  const scenarioWaterPathCache = new GeometryBudgetMap({ budget: waterPathCacheBudget, weigh: (entry) => entry.estimatedBytes });
  // Weak geometry aliases let fresh feature wrappers reuse a bounded feature
  // path when sanitization rebinds the exact same safe part objects. Alias
  // values are opaque cache keys (never features or geometry), so the weak
  // index cannot retain payloads outside GeometryBudgetMap's byte budget.
  const scenarioWaterFeaturePathKeyByPart = new WeakMap();
  let scenarioWaterPartBoundsCache = new WeakMap();
  let lastScenarioWaterRenderedCount = 0;
  let waterPathBuildCount = 0;
  let waterPathBuildMs = 0;
  let waterPathBuildDepth = 0;
  let visibleWaterWarmup = null;
  let skippedWaterWarmupIdentity = "";
  let waterPathCacheEpoch = 0;
  const waterHighlightDisplay = createWaterHighlightDisplay();
  let waterHighlightGeometryCache = new WeakMap();
  let waterRasterPreparation = null;
  // Destructible resources never share the record that borrows scene selections.
  let waterRasterResources = null;
  let releaseWaterRasterResources = null;
  let publishedWaterRasterIdentity = "";
  let unavailableWaterRaster = null;
  const waterRasterResourceOwner = Symbol("scenario-water-raster-preparation");
  const waterRasterGeometryIdentities = new WeakMap();
  let nextWaterRasterGeometryIdentity = 0;
  let waterWorkerClient = null;
  let waterWorkerSceneKey = null;
  let publishedWaterWorkerRevision;
  let failedWorkerRevision;
  const waterWorkerResourceOwner = Symbol("scenario-water-resident-worker");
  const waterWorkerFeatureVersions = new WeakMap();

  function waterGeometryVersion(parts) {
    const cached = waterWorkerFeatureVersions.get(parts[0]);
    if (cached && sameWaterPathParts(cached.parts, parts)) return cached.version;
    const version = ++nextWaterRasterGeometryIdentity;
    waterWorkerFeatureVersions.set(parts[0], { parts: [...parts], version });
    return version;
  }

  function getWaterRasterIdentity(selection, layout) {
    const geometries = selection.waterFeatures.map(feature => {
      const geometry = feature.geometry || feature.parts || feature;
      if (!waterRasterGeometryIdentities.has(geometry)) waterRasterGeometryIdentities.set(geometry, ++nextWaterRasterGeometryIdentity);
      return [getSharedFeatureId(feature), waterRasterGeometryIdentities.get(geometry)];
    });
    return JSON.stringify([getVisibleWaterWarmupIdentity(selection), getWaterPreparationRevision?.(), geometries,
      layout.pixelWidth, layout.pixelHeight, layout.offsetX, layout.offsetY]);
  }

  function cancelWaterRasterPreparation() {
    releaseWaterRasterResources?.();
    releaseWaterRasterResources = null;
    resourceBudget?.release(waterRasterResourceOwner);
    if (waterRasterPreparation?.handle != null) cancelWaterWork(waterRasterPreparation.handle);
    waterRasterPreparation = null;
    waterRasterResources = null;
  }

  // The outer scene keeps its published pixels until this complete candidate is
  // ready. Never expose an incrementally painted layer as valid scene coverage.
  function prepareScenarioWaterLayer() {
    const workerLayout = getScenarioWaterRasterLayout?.();
    if (workerLayout && getWaterPreparationRevision && getWaterWorkerProjectionOptions) {
      waterWorkerClient ||= createWaterWorkerClient();
      if (waterWorkerClient.available() && failedWorkerRevision !== getWaterPreparationRevision()) {
        return prepareWorkerWaterLayer(workerLayout);
      }
    }
    return prepareCanvasWaterLayer();
  }

  function prepareWorkerWaterLayer(layout) {
    if (!canPrepareVisibleWaterPaths()) {
      cancelWaterRasterPreparation();
      // Match the canvas/path producer: startup and interaction use the
      // ordinary draw path until background preparation becomes applicable.
      return true;
    }
    const revision = getWaterPreparationRevision();
    if (waterRasterPreparation?.worker && waterRasterPreparation.revision === revision) return waterRasterPreparation.ready;
    const snapshot = scenarioLayerCache.getSnapshot("water");
    if (publishedWaterWorkerRevision === revision && snapshot.hasCanvas && snapshot.hasReferenceTransform) return true;
    cancelWaterRasterPreparation();
    cancelVisibleWaterWarmup();
    const selection = getScenarioWaterSelection();
    if (!selection.waterFeatures.length) return true;
    const controller = new AbortController();
    const resources = { controller, bitmap: null };
    releaseWaterRasterResources = () => {
      controller.abort();
      resources.bitmap?.close();
    };
    waterRasterResources = resources;
    const task = { worker: true, revision, identity: `water-worker:${++nextWaterRasterGeometryIdentity}`,
      ready: false, startedAt: nowMs(), renderedCount: 0 };
    waterRasterPreparation = task;
    try {
      const patternSource = getWaterPatternSource();
      const lakeStyle = normalizeLakeStyleConfig(runtimeState.styleConfig?.lakes);
      const features = [];
      for (const [index, feature] of selection.waterFeatures.entries()) {
        if (!isWaterRegionRenderable(feature)) continue;
        const opacity = getWaterRegionDefaultStyle(feature).opacity;
        if (!(opacity > 0)) continue;
        const parts = collectSafeWaterRegionGeometryParts(feature);
        if (!parts.length) continue;
        const id = getSharedFeatureId(feature) || `water-${index}`;
        const hasColorOverride = (!isMacroOceanWaterRegion(feature) || runtimeState.allowOpenOceanPaint)
          && !!getSafeCanvasColor(runtimeState.waterRegionOverrides?.[id], null);
        features.push({ id, geometryVersion: waterGeometryVersion(parts), parts,
          opacity, fillColor: getWaterRegionColor(id, feature),
          useOceanPattern: !!patternSource && !isLakeRegion(feature) && !hasColorOverride,
          lake: isLakeRegion(feature) ? { ...lakeStyle, featureIdentity: { id: feature.id, properties: {
            id: feature.properties?.id, water_type: feature.properties?.water_type,
          } }, outlineColor: getSafeCanvasColor(lakeStyle.outlineColor, "#54738f") } : null });
      }
      const bitmapBytes = layout.pixelWidth * layout.pixelHeight * 4;
      resourceBudget?.update(waterRasterResourceOwner, { workerSurfaces: Math.min(32 * 1024 * 1024, bitmapBytes * 2) });
      waterWorkerSceneKey = `${runtimeState.activeScenarioId}:${runtimeState.sceneGeneration}`;
      task.promise = waterWorkerClient.request({ identity: task.identity, revision,
        sceneKey: waterWorkerSceneKey,
        projectionOptions: getWaterWorkerProjectionOptions(), layout,
        transform: cloneZoomTransform(runtimeState.zoomTransform), features, patternSource,
      }, { signal: controller.signal }).then(result => {
        if (waterRasterPreparation !== task || controller.signal.aborted) {
          result.bitmap.close();
          return;
        }
        if (getWaterPreparationRevision() !== revision) {
          result.bitmap.close();
          cancelWaterRasterPreparation();
          requestRender("scenario-water-raster-stale");
          return;
        }
        resources.bitmap = result.bitmap; task.ready = true; task.renderedCount = result.renderedCount;
        resourceBudget?.update(waterRasterResourceOwner, { bitmaps: bitmapBytes });
        resourceBudget?.update(waterWorkerResourceOwner, { workerGeometry: result.stats.geometryBytes,
          projectedPaths: result.stats.pathBytes, bitmaps: result.stats.patternBytes });
        collectContextMetric("scenarioWaterRasterPreparation", nowMs() - task.startedAt, {
          ...result.stats, featureCount: features.length, renderedCount: result.renderedCount, worker: true,
        });
        requestRender("scenario-water-raster-ready");
      }).catch(error => failWorkerWaterTask(task, error));
    } catch (error) { failWorkerWaterTask(task, error); }
    return false;
  }

  function failWorkerWaterTask(task, error) {
    if (waterRasterPreparation !== task || waterRasterResources?.controller.signal.aborted) return;
    // A failed candidate is never ready: the caller must keep the complete old scene.
    task.error = error;
    failedWorkerRevision = task.revision;
    resourceBudget?.release(waterRasterResourceOwner);
    collectContextMetric("scenarioWaterRasterPreparation", nowMs() - task.startedAt, {
      worker: true, failed: true, reason: error.name, message: error.message,
    });
    requestRender("scenario-water-raster-failed");
  }

  function markWaterPreparationUnavailable(identity, reason) {
    if (unavailableWaterRaster?.identity === identity) return false;
    cancelWaterRasterPreparation();
    unavailableWaterRaster = { identity, reason };
    // A skipped candidate has no complete pixels. The scene owner must switch
    // to its complete native path; it must never publish this as ready.
    onWaterPreparationUnavailable(reason);
    requestRender("scenario-water-raster-unavailable");
    return false;
  }

  function prepareCanvasWaterLayer() {
    if (!getScenarioWaterRasterLayout || !withRenderTarget || !prepareTargetContext) {
      if (failedWorkerRevision !== undefined && failedWorkerRevision === getWaterPreparationRevision?.()) {
        return markWaterPreparationUnavailable(`revision:${failedWorkerRevision}`, "canvas-preparation-unavailable");
      }
      return prepareVisibleWaterPaths();
    }
    const layout = getScenarioWaterRasterLayout();
    if (!layout) {
      cancelWaterRasterPreparation();
      return prepareVisibleWaterPaths();
    }
    if (!canPrepareVisibleWaterPaths()) {
      cancelWaterRasterPreparation();
      return true;
    }
    const selection = getScenarioWaterSelection();
    const identity = getWaterRasterIdentity(selection, layout);
    if (waterRasterPreparation?.identity === identity) return waterRasterPreparation.ready;
    cancelWaterRasterPreparation();
    const snapshot = scenarioLayerCache.getSnapshot("water");
    if (unavailableWaterRaster?.identity === identity) return false;
    unavailableWaterRaster = null;
    if ((publishedWaterRasterIdentity === identity && snapshot.hasCanvas && snapshot.hasReferenceTransform)
      || !selection.waterFeatures.length) return true;
    cancelVisibleWaterWarmup();
    const canvas = globalThis.document?.createElement("canvas");
    if (!canvas) return markWaterPreparationUnavailable(identity, "canvas-unavailable");
    const bitmapBytes = layout.pixelWidth * layout.pixelHeight * 4;
    const scratchWidth = Math.min(layout.pixelWidth,
      Math.floor((32 * 1024 * 1024 - bitmapBytes) / (layout.pixelHeight * 4)));
    if (!Number.isFinite(bitmapBytes) || scratchWidth < 1) {
      collectContextMetric("scenarioWaterRasterPreparation", 0, {
        skipped: true, reason: "surface-budget", bitmapBytes, budgetBytes: 32 * 1024 * 1024,
      });
      return markWaterPreparationUnavailable(identity, "surface-budget");
    }
    resourceBudget?.update(waterRasterResourceOwner, { bitmaps: bitmapBytes });
    canvas.width = layout.pixelWidth;
    canvas.height = layout.pixelHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      resourceBudget?.release(waterRasterResourceOwner);
      canvas.width = canvas.height = 1;
      return markWaterPreparationUnavailable(identity, "context-unavailable");
    }
    const transform = cloneZoomTransform(runtimeState.zoomTransform);
    const k = prepareTargetContext(context, transform, layout);
    const resources = { canvas, scratch: null };
    releaseWaterRasterResources = () => {
      canvas.width = canvas.height = 1;
      if (resources.scratch) resources.scratch.width = resources.scratch.height = 1;
    };
    waterRasterResources = resources;
    const task = { identity, selection, context, k, index: 0, partIndex: 0, parts: null, tileX: 0, renderedCount: 0,
      handle: null, ready: false, startedAt: nowMs(), maxSliceMs: 0, maxWorkMs: 0, slowestFeatureId: "", slowestPartIndex: 0 };
    waterRasterPreparation = task;
    const run = () => {
      task.handle = null;
      if (waterRasterPreparation !== task) return;
      if (!canPrepareVisibleWaterPaths() || getWaterRasterIdentity(getScenarioWaterSelection(), getScenarioWaterRasterLayout() || {}) !== identity) {
        cancelWaterRasterPreparation();
        return;
      }
      const startedAt = nowMs();
      try {
      withRenderTarget(context, () => {
      do {
        const feature = selection.waterFeatures[task.index];
        const workStartedAt = nowMs();
        const partIndex = task.partIndex;
        if (!task.parts) {
          task.parts = isWaterRegionRenderable(feature)
            ? collectSafeWaterRegionGeometryParts(feature) : [];
          task.didDraw = false;
        }
        if (task.parts.length && getWaterRegionDefaultStyle(feature).opacity > 0) {
          // Lake outlines retain their original fill/stroke alpha ordering.
          // Marine polygon parts retain their holes; paint an opaque union and
          // apply feature opacity once so overlapping parts do not darken.
          if (isLakeRegion(feature)) {
            task.renderedCount += drawScenarioWaterFillLayer(k, { waterFeatures: [feature], collectMetrics: false });
            task.partIndex = task.parts.length;
          } else {
            if (!resources.scratch) {
              resources.scratch = globalThis.document.createElement("canvas");
              resources.scratch.width = scratchWidth;
              resources.scratch.height = layout.pixelHeight;
              resourceBudget?.update(waterRasterResourceOwner, { bitmaps: bitmapBytes + scratchWidth * layout.pixelHeight * 4 });
            }
            const scratch = resources.scratch;
            const scratchContext = scratch.getContext("2d");
            if (!scratchContext) throw new Error("water scratch context unavailable");
            if (!task.partIndex) prepareTargetContext(scratchContext, transform, {
              ...layout, offsetX: layout.offsetX - task.tileX / layout.dpr,
            });
            withRenderTarget(scratchContext, () => {
              task.didDraw = !!drawScenarioWaterFillLayer(k, {
                waterFeatures: [feature], partsOverride: [task.parts[task.partIndex]], opaque: true, collectMetrics: false,
              }) || task.didDraw;
            });
            task.partIndex += 1;
            if (task.partIndex === task.parts.length) {
              context.save();
              context.setTransform(1, 0, 0, 1, 0, 0);
              context.globalAlpha = getWaterRegionDefaultStyle(feature).opacity;
              context.drawImage(scratch, task.tileX, 0);
              context.restore();
              task.tileX += scratchWidth;
              if (task.tileX < layout.pixelWidth) task.partIndex = 0;
              else if (task.didDraw) task.renderedCount += 1;
            }
          }
        } else task.partIndex = task.parts.length;
        if (task.partIndex === task.parts.length) {
          task.parts = null;
          task.partIndex = 0;
          task.tileX = 0;
          task.index += 1;
        }
        const workMs = nowMs() - workStartedAt;
        if (workMs > task.maxWorkMs) {
          task.maxWorkMs = workMs;
          task.slowestFeatureId = getSharedFeatureId(feature);
          task.slowestPartIndex = partIndex;
        }
      } while (task.index < selection.waterFeatures.length && nowMs() - startedAt < 6);
      });
      } catch (_error) {
        cancelWaterRasterPreparation();
        collectContextMetric("scenarioWaterRasterPreparation", nowMs() - startedAt, { skipped: true, reason: "prepare-failed" });
        markWaterPreparationUnavailable(identity, "prepare-failed");
        return;
      }
      task.maxSliceMs = Math.max(task.maxSliceMs, nowMs() - startedAt);
      if (task.index < selection.waterFeatures.length) task.handle = scheduleWaterWork(run);
      else {
        task.ready = true;
        collectContextMetric("scenarioWaterRasterPreparation", nowMs() - task.startedAt, {
          featureCount: selection.waterFeatures.length, renderedCount: task.renderedCount,
          maxSliceMs: task.maxSliceMs, maxWorkMs: task.maxWorkMs,
          slowestFeatureId: task.slowestFeatureId, slowestPartIndex: task.slowestPartIndex,
        });
        requestRender("scenario-water-raster-ready");
      }
    };
    task.handle = scheduleWaterWork(run);
    return false;
  }

  function getScenarioWaterPartBounds(part, tracedPaths = null) {
    const cached = scenarioWaterPartBoundsCache.get(part);
    if (cached) return cached;
    const canTrace = tracedPaths && part?.type === "Polygon" && part.coordinates?.[0]?.length >= WATER_TRACE_MIN_RING_POINTS;
    const bounds = computeProjectedGeoBounds(part, canTrace ? {
      measureBounds(pathSvg) {
        const startedAt = nowMs();
        const result = traceWaterBounds(part, pathSvg, projectedGeoBoundsInScreen, tracedPaths);
        if (tracedPaths.has(part)) waterPathBuildMs += Math.max(0, nowMs() - startedAt);
        return result;
      },
    } : undefined);
    // Bounds live in projection coordinates, as do the cached paths. Screen
    // culling still uses the current zoom on every draw. Retry failed bounds.
    if (bounds) scenarioWaterPartBoundsCache.set(part, bounds);
    return bounds;
  }

  function getScenarioWaterSelection() {
    const showWater = !!runtimeState.showWaterRegions;
    const sharedLakes = showWater ? [] : (runtimeState.contextLayerExternalDataByName?.lakes?.features || []);
    const atlantropaFeatures = showWater || sharedLakes.length ? getEffectiveAtlantropaFeatures() : null;
    const effectiveWaterFeatures = atlantropaFeatures ? getEffectiveWaterRegionFeatures(atlantropaFeatures) : [];
    const sharedLakeIds = sharedLakes.length
      ? new Set(sharedLakes.map((feature) => getSharedFeatureId(feature) || null)) : null;
    const waterFeatures = showWater
      ? effectiveWaterFeatures
      : sharedLakeIds ? effectiveWaterFeatures.filter((feature) => sharedLakeIds.has(getSharedFeatureId(feature) || null)) : [];
    return { showWater, atlantropaFeatures, effectiveWaterFeatures, waterFeatures };
  }

  function drawScenarioWaterFillLayer(k, { waterFeatures = [], maskOnly = false, partsOverride = null, opaque = false, collectMetrics = true } = {}) {
    const startedAt = nowMs();
    const buildCountBefore = waterPathBuildCount;
    const buildMsBefore = waterPathBuildMs;
    let renderedWaterCount = 0;
    if (!waterFeatures.length) {
      if (!maskOnly && collectMetrics) collectContextMetric("drawScenarioWaterFillLayer", nowMs() - startedAt, {
        featureCount: 0,
        renderedCount: 0,
        buildCount: 0,
        pathBuildMs: 0,
        skipped: true,
        reason: "no-features",
      });
      return 0;
    }
    // Reserve resident visible paths first. When the working set is larger
    // than the cache, draw excess paths without admitting them. A scan must
    // not evict the next draw or retain transient parts of a combined path.
    let available = Infinity;
    if (!maskOnly && !partsOverride && scenarioWaterPathCache.size && scenarioWaterPathCache.evictions) {
      available = waterPathCacheBudget;
      for (const feature of waterFeatures) {
        if (!isWaterRegionRenderable(feature)) continue;
        const parts = collectSafeWaterRegionGeometryParts(feature);
        const visible = parts.filter(part => projectedGeoBoundsInScreen(getScenarioWaterPartBounds(part)));
        if (!visible.length) continue;
        const cached = findCachedWaterFeatureEntry(parts);
        if (cached) available -= cached.estimatedBytes;
        else if (visible.length < parts.length) {
          for (const part of visible) available -= scenarioWaterPathCache.get(part)?.estimatedBytes || 0;
        }
      }
    }
    const oceanSurfacePattern = maskOnly ? null : getOceanSurfacePattern();
    const tracedPaths = globalThis.Path2D && !maskOnly && !partsOverride ? new Map() : null;
    waterFeatures.forEach((feature, index) => {
      if (!isWaterRegionRenderable(feature)) return;
      const parts = partsOverride || collectSafeWaterRegionGeometryParts(feature);
      if (!parts.length) return;
      const visibleParts = [];
      parts.forEach((part) => {
        if (!projectedGeoBoundsInScreen(getScenarioWaterPartBounds(part, tracedPaths))) return;
        visibleParts.push(part);
      });
      if (!visibleParts.length) return;
      const fillOpacity = maskOnly || opaque ? 1 : getWaterRegionDefaultStyle(feature).opacity;
      if (!(fillOpacity > 0)) {
        tracedPaths?.clear();
        return;
      }
      const id = getSharedFeatureId(feature) || `water-${index}`;
      rendererSurfaceHost.getContext().save();
      if (usesRegionalMarineMask(runtimeState, feature)) applyOceanClipMask();
      rendererSurfaceHost.getContext().globalAlpha = fillOpacity;
      const hasColorOverride = (!isMacroOceanWaterRegion(feature) || runtimeState.allowOpenOceanPaint)
        && !!getSafeCanvasColor(runtimeState.waterRegionOverrides?.[id], null);
      rendererSurfaceHost.getContext().fillStyle = oceanSurfacePattern && !isLakeRegion(feature) && !hasColorOverride
        ? oceanSurfacePattern
        : getWaterRegionColor(id, feature);
      const context = rendererSurfaceHost.getContext();
      const lakeStyle = !maskOnly && isLakeRegion(feature)
        ? normalizeLakeStyleConfig(runtimeState.styleConfig?.lakes) : null;
      const outlineLake = lakeStyle && visibleParts.some((part) =>
        shouldDrawLakeOutline(feature, getScenarioWaterPartBounds(part), k, lakeStyle));
      const fillWaterPath = (path = null, parts = visibleParts) => {
        if (path) context.fill(path); else context.fill();
        // Shore styling affects presentation only; the original path still fills the lake.
        if (outlineLake) {
          context.save();
          clipRegionalLakeOutline(runtimeState, rendererSurfaceHost, applyPhysicalLandClipMask, path, parts);
          context.globalAlpha = fillOpacity * lakeStyle.outlineOpacity;
          context.strokeStyle = getSafeCanvasColor(lakeStyle.outlineColor, "#54738f");
          context.lineWidth = lakeStyle.outlineWidth / Math.max(0.0001, k);
          context.lineJoin = "round";
          context.setLineDash([]);
          if (path) context.stroke(path); else context.stroke();
          context.restore();
        }
      };
      // A retained whole-feature path is already projected. Offscreen parts
      // are clipped by the canvas, so a subset view can reuse that exact path.
      let waterPath = partsOverride ? null : getCachedWaterFeaturePath(feature, parts);
      if (!waterPath && !partsOverride && visibleParts.length === parts.length) {
        const bytes = wholePathBytes(parts);
        waterPath = getScenarioWaterFeaturePath(feature, parts, bytes, available, tracedPaths);
        if (waterPath && bytes <= available) available -= bytes;
      }
      let didFill = false;
      if (waterPath) {
        fillWaterPath(waterPath);
        didFill = true;
      } else if (globalThis.Path2D) {
        visibleParts.forEach((part) => {
          const cached = scenarioWaterPathCache.has(part);
          const partPath = getScenarioWaterPartPath(part, available, tracedPaths);
          if (partPath) {
            if (!cached) available -= scenarioWaterPathCache.get(part)?.estimatedBytes || 0;
            fillWaterPath(partPath);
            didFill = true;
          } else if (rendererSurfaceHost.getPathCanvas()) {
            rendererSurfaceHost.getContext().beginPath();
            rendererSurfaceHost.getPathCanvas()(part);
            fillWaterPath(null, [part]);
            didFill = true;
          }
        });
      } else if (rendererSurfaceHost.getPathCanvas()) {
        rendererSurfaceHost.getContext().beginPath();
        visibleParts.forEach((part) => {
          if (rendererSurfaceHost.getPathCanvas()) rendererSurfaceHost.getPathCanvas()(part);
        });
        fillWaterPath();
        didFill = true;
      }
      rendererSurfaceHost.getContext().restore();
      if (tracedPaths?.size) tracedPaths.clear();
      if (didFill) renderedWaterCount += 1;
    });
    if (!maskOnly && collectMetrics) collectContextMetric("drawScenarioWaterFillLayer", nowMs() - startedAt, {
      featureCount: waterFeatures.length,
      renderedCount: renderedWaterCount,
      buildCount: waterPathBuildCount - buildCountBefore,
      pathBuildMs: waterPathBuildMs - buildMsBefore,
      skipped: renderedWaterCount === 0,
      reason: renderedWaterCount === 0 ? "culled" : "",
      pathCacheBudget: scenarioWaterPathCache.getStats(),
    });
    return renderedWaterCount;
  }

  function drawScenarioAtlantropaLandLikeOverlayLayer(k, buckets = getEffectiveAtlantropaFeatures()) {
    const startedAt = nowMs();
    const overlayFeatures = [
      ...buckets.land,
      ...buckets.shoal,
      ...buckets.relief,
    ];
    let renderedCount = 0;
    if (!overlayFeatures.length) {
      collectContextMetric("drawScenarioAtlantropaLandLikeOverlayLayer", nowMs() - startedAt, {
        featureCount: 0,
        renderedCount: 0,
        skipped: true,
        reason: "no-features",
      });
      return 0;
    }
    const transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity;
    const [canvasWidth, canvasHeight] = getLogicalCanvasDimensions();
    const populationColor = getSafeCanvasColor(getPopulationUnestimatedOverlayColor(), null);
    const unestimatedFeatures = populationColor ? new Set([...buckets.land, ...buckets.shoal]) : null;
    overlayFeatures.forEach((feature, index) => {
      const id = getSharedFeatureId(feature) || `atlantropa-overlay-${index}`;
      if (!id) return;
      if (shouldExcludePoliticalVisualFeature(feature, id)) return;
      if (shouldSkipFeature(feature, canvasWidth, canvasHeight)) return;
      if (!pathBoundsInScreen(feature)) return;
      const fillColor =
        (unestimatedFeatures?.has(feature) ? populationColor : null)
        || getSafeCanvasColor(runtimeState.colors?.[id], null)
        || getSafeCanvasColor(getResolvedFeatureColor(feature, id), null)
        || LAND_FILL_COLOR;
      const cachedPath = getPoliticalFeaturePathEntry(feature, {
        featureId: id,
        transform,
        allowBuild: true,
        countBuild: false,
      })?.path || null;
      rendererSurfaceHost.getContext().save();
      rendererSurfaceHost.getContext().globalAlpha = 1;
      rendererSurfaceHost.getContext().fillStyle = fillColor;
      if (cachedPath) {
        rendererSurfaceHost.getContext().fill(cachedPath);
      } else {
        rendererSurfaceHost.getContext().beginPath();
        rendererSurfaceHost.getPathCanvas()(feature);
        rendererSurfaceHost.getContext().fill();
      }
      rendererSurfaceHost.getContext().restore();
      renderedCount += 1;
    });
    collectContextMetric("drawScenarioAtlantropaLandLikeOverlayLayer", nowMs() - startedAt, {
      featureCount: overlayFeatures.length,
      renderedCount,
      skipped: renderedCount === 0,
      reason: renderedCount === 0 ? "culled" : "",
    });
    return renderedCount;
  }

  function renderScenarioWaterFillLayerToCache(currentTransform, waterFeatures, waterVisualRevision) {
    return scenarioLayerCache.render("water", currentTransform, {
      draw: (layerK) => drawScenarioWaterFillLayer(layerK, { waterFeatures }),
      getSignature: () => waterVisualRevision,
    });
  }

  function getScenarioWaterPartPath(part, available = Infinity, tracedPaths = null) {
    if (!part || typeof part !== "object" || !globalThis.Path2D || typeof rendererSurfaceHost.getPathSvg !== "function") {
      return null;
    }
    if (scenarioWaterPathCache.has(part)) {
      return scenarioWaterPathCache.get(part).path || null;
    }
    const trackBuild = waterPathBuildDepth === 0;
    const buildStartedAt = trackBuild ? nowMs() : 0;
    let path = tracedPaths?.get(part);
    if (!path) {
      try {
        const pathString = rendererSurfaceHost.getPathSvg()(part);
        path = pathString ? new globalThis.Path2D(pathString) : null;
      } catch (_error) {
        path = null;
      }
    }
    if (path && trackBuild) {
      const estimatedBytes = getGeometryRetentionWeights(part).path;
      if (estimatedBytes <= available) scenarioWaterPathCache.set(part, { path, estimatedBytes });
    }
    if (trackBuild) {
      waterPathBuildCount += 1;
      waterPathBuildMs += Math.max(0, nowMs() - buildStartedAt);
    }
    return path;
  }

  function sameWaterPathParts(left, right) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((part, index) => part === right[index]);
  }

  function findCachedWaterFeatureEntry(parts) {
    if (!Array.isArray(parts) || !parts.length) return null;
    const cacheKey = scenarioWaterFeaturePathKeyByPart.get(parts[0]);
    if (!cacheKey) return null;
    const cached = scenarioWaterPathCache.get(cacheKey);
    return cached?.path && sameWaterPathParts(cached.parts, parts)
      && cached.projectionGeneration === getProjectionGeometryGeneration(rendererSurfaceHost.getProjection())
      ? cached : null;
  }

  function getCachedWaterFeaturePath(feature, parts) {
    if (!feature || !Array.isArray(parts)) return null;
    return findCachedWaterFeatureEntry(parts)?.path || null;
  }

  function wholePathBytes(parts) {
    return 256 + parts.reduce((sum, part) => sum + getGeometryRetentionWeights(part).path - 256 + 8, 0);
  }

  function getScenarioWaterFeaturePath(feature, parts, estimatedBytes = wholePathBytes(parts), available = Infinity, tracedPaths = null) {
    if (!feature || typeof feature !== "object" || !globalThis.Path2D) {
      return null;
    }
    const borrowed = getCachedWaterFeaturePath(feature, parts);
    if (borrowed) return borrowed;
    const buildStartedAt = nowMs();
    waterPathBuildDepth += 1;
    try {
      const combinedPath = parts.length > 1 ? new globalThis.Path2D() : null;
      let singlePath = null;
      let added = false;
      (Array.isArray(parts) ? parts : []).forEach((part) => {
        const partPath = getScenarioWaterPartPath(part, Infinity, tracedPaths);
        if (!partPath) return;
        if (combinedPath) {
          if (typeof combinedPath.addPath !== "function") return;
          combinedPath.addPath(partPath);
        } else {
          singlePath = partPath;
        }
        added = true;
      });
      const path = added ? (combinedPath || singlePath) : null;
      // A whole-feature path contains the same commands as its component paths.
      // When retaining the combined path, release those duplicate native paths
      // before admission so they cannot evict unrelated visible-water entries.
      if (path && estimatedBytes <= available) {
        if (estimatedBytes <= waterPathCacheBudget) for (const part of parts) scenarioWaterPathCache.delete(part);
        const cacheKey = Symbol("scenario-water-path");
        scenarioWaterPathCache.set(cacheKey, { path, parts: [...parts], estimatedBytes });
        const retained = scenarioWaterPathCache.get(cacheKey);
        if (retained?.path === path) {
          retained.projectionGeneration = getProjectionGeometryGeneration(rendererSurfaceHost.getProjection());
          for (const part of parts) scenarioWaterFeaturePathKeyByPart.set(part, cacheKey);
        }
      }
      return path;
    } finally {
      waterPathBuildDepth -= 1;
      waterPathBuildCount += 1;
      waterPathBuildMs += Math.max(0, nowMs() - buildStartedAt);
    }
  }

  function canPrepareVisibleWaterPaths() {
    return runtimeState.firstVisibleFramePainted && runtimeState.renderPhase === "idle"
      && !runtimeState.bootBlocking && !runtimeState.scenarioApplyInFlight
      && !runtimeState.startupReadonly && !runtimeState.startupReadonlyUnlockInFlight;
  }

  function getVisibleWaterWarmupIdentity(selection) {
    const transform = runtimeState.zoomTransform || {};
    return JSON.stringify([
      runtimeState.activeScenarioId, runtimeState.sceneGeneration, runtimeState.scenarioDataGeneration,
      runtimeState.contextLayerRevision, waterPathCacheEpoch,
      getProjectionGeometryGeneration(rendererSurfaceHost.getProjection()),
      transform.x, transform.y, transform.k, runtimeState.width, runtimeState.height, runtimeState.dpr,
      getScenarioWaterVisualRevisionToken({
        effectiveWaterFeatureCount: selection.effectiveWaterFeatures.length,
        atlantropaFeatures: selection.atlantropaFeatures,
      }),
    ]);
  }

  function cancelVisibleWaterWarmup() {
    if (visibleWaterWarmup?.handle != null) cancelWaterWork(visibleWaterWarmup.handle);
    visibleWaterWarmup = null;
  }

  function scheduleVisibleWaterWarmup(task) {
    task.handle = scheduleWaterWork(() => {
      task.handle = null;
      if (visibleWaterWarmup !== task) return;
      if (!canPrepareVisibleWaterPaths() || getVisibleWaterWarmupIdentity(task.selection) !== task.identity) {
        visibleWaterWarmup = null;
        return;
      }
      const sliceStartedAt = nowMs();
      try {
        while (task.index < task.plans.length) {
          const plan = task.plans[task.index];
          const part = plan.visibleParts[task.partIndex];
          if (!getScenarioWaterPartPath(part)) {
            skippedWaterWarmupIdentity = task.identity;
            collectContextMetric("visibleWaterPathWarmup", 0, { skipped: true, reason: "path-unavailable" });
            visibleWaterWarmup = null;
            requestRender("visible-water-paths-unavailable");
            return;
          }
          task.partIndex += 1;
          if (task.partIndex === plan.visibleParts.length) {
            if (plan.allPartsVisible && !getScenarioWaterFeaturePath(plan.feature, plan.parts)) {
              skippedWaterWarmupIdentity = task.identity;
              collectContextMetric("visibleWaterPathWarmup", 0, { skipped: true, reason: "feature-path-unavailable" });
              visibleWaterWarmup = null;
              requestRender("visible-water-paths-unavailable");
              return;
            }
            task.index += 1;
            task.partIndex = 0;
          }
          if (nowMs() - sliceStartedAt >= 6) break;
        }
      } catch (_error) {
        skippedWaterWarmupIdentity = task.identity;
        visibleWaterWarmup = null;
        requestRender("visible-water-paths-unavailable");
        return;
      }
      task.maxSliceMs = Math.max(task.maxSliceMs, nowMs() - sliceStartedAt);
      if (!canPrepareVisibleWaterPaths() || getVisibleWaterWarmupIdentity(task.selection) !== task.identity) {
        visibleWaterWarmup = null;
        return;
      }
      if (task.index < task.plans.length) {
        scheduleVisibleWaterWarmup(task);
      } else {
        visibleWaterWarmup = null;
        collectContextMetric("visibleWaterPathWarmup", nowMs() - task.startedAt, {
          featureCount: task.plans.length, maxSliceMs: task.maxSliceMs, skipped: false,
        });
        requestRender("visible-water-paths-ready");
      }
    });
  }

  function prepareVisibleWaterPaths() {
    if (!canPrepareVisibleWaterPaths()) {
      cancelVisibleWaterWarmup();
      return true;
    }
    if (visibleWaterWarmup) {
      if (getVisibleWaterWarmupIdentity(visibleWaterWarmup.selection) === visibleWaterWarmup.identity) return false;
      cancelVisibleWaterWarmup();
    }
    const selection = getScenarioWaterSelection();
    const plans = [];
    let visiblePathBytes = 0;
    for (const feature of selection.waterFeatures) {
      if (!isWaterRegionRenderable(feature)) continue;
      const parts = collectSafeWaterRegionGeometryParts(feature);
      const visibleParts = parts.filter((part) => projectedGeoBoundsInScreen(getScenarioWaterPartBounds(part)));
      if (!visibleParts.length || !(getWaterRegionDefaultStyle(feature).opacity > 0)) continue;
      const allPartsVisible = visibleParts.length === parts.length;
      visiblePathBytes += allPartsVisible
        ? wholePathBytes(parts)
        : visibleParts.reduce((sum, part) => sum + getGeometryRetentionWeights(part).path, 0);
      if (getCachedWaterFeaturePath(feature, parts)
        || (!allPartsVisible && visibleParts.every((part) => scenarioWaterPathCache.has(part)))) continue;
      plans.push({ feature, parts, visibleParts, allPartsVisible });
    }
    const identity = getVisibleWaterWarmupIdentity(selection);
    if (!plans.length || skippedWaterWarmupIdentity === identity) return true;
    if (visiblePathBytes > waterPathCacheBudget) {
      skippedWaterWarmupIdentity = identity;
      collectContextMetric("visibleWaterPathWarmup", 0, {
        skipped: true, reason: "over-budget", visiblePathBytes, budgetBytes: waterPathCacheBudget,
      });
      return true;
    }
    const task = { identity, selection, plans, index: 0, partIndex: 0, handle: null, startedAt: nowMs(), maxSliceMs: 0 };
    visibleWaterWarmup = task;
    scheduleVisibleWaterWarmup(task);
    return false;
  }

  function drawScenarioWaterHighlightLayer(k) {
    const highlightIds = new Set([
      String(runtimeState.selectedWaterRegionId || "").trim(),
    ].filter(Boolean));
    let highlightedCount = 0;
    highlightIds.forEach((id) => {
      const feature = runtimeState.waterRegionsById?.get(id);
      if (!feature) return;
      if (!isWaterRegionEnabled(feature)) return;
      const parts = collectSafeWaterRegionGeometryParts(feature);
      if (!parts.length) return;
      const isMacroOcean = isMacroOceanWaterRegion(feature);
      const visibleParts = parts.filter((part) =>
        projectedGeoBoundsInScreen(getScenarioWaterPartBounds(part)));
      if (!visibleParts.length) return;

      const context = rendererSurfaceHost.getContext();
      const projection = rendererSurfaceHost.getProjection?.();
      if (!isLakeRegion(feature) && projection?.stream && globalThis.d3?.geoStream) {
        const cacheKey = visibleParts[0];
        let safeGeometry = waterHighlightGeometryCache.get(cacheKey);
        if (!safeGeometry || !sameWaterPathParts(safeGeometry.parts, visibleParts)) {
          safeGeometry = {
            parts: [...visibleParts],
            geometry: {
              type: "GeometryCollection",
              geometries: visibleParts.map((part) => part.geometry || part),
            },
          };
          waterHighlightGeometryCache.set(cacheKey, safeGeometry);
        }

        const display = waterHighlightDisplay.get(safeGeometry.geometry, projection, k);
        if (display) {
          context.save();
          if (usesRegionalMarineMask(runtimeState, feature)) applyOceanClipMask();
          context.globalAlpha = isMacroOcean ? 0.92 : 1;
          context.strokeStyle = "#f1c40f";
          context.lineWidth = (isMacroOcean ? 1.05 : 0.9) / Math.max(0.0001, k);
          context.lineJoin = "round";
          context.lineCap = "round";
          const drawn = display.trace(context);
          if (drawn) context.stroke();
          context.restore();
          if (drawn) highlightedCount += 1;
          return;
        }
      }

      context.save();
      if (usesRegionalMarineMask(runtimeState, feature)) applyOceanClipMask();
      context.beginPath();
      let visiblePartCount = 0;
      visibleParts.forEach((part) => {
        if (!rendererSurfaceHost.getPathCanvas()) return;
        rendererSurfaceHost.getPathCanvas()(part);
        visiblePartCount += 1;
      });
      if (!visiblePartCount) {
        context.restore();
        return;
      }
      context.globalAlpha = isMacroOcean ? 0.92 : 1;
      context.strokeStyle = "#f1c40f";
      context.lineWidth = (isMacroOcean ? 1.15 : 0.9) / Math.max(0.0001, k);
      context.lineJoin = "round";
      context.stroke();
      context.restore();
      highlightedCount += 1;
    });
    return highlightedCount;
  }

  function drawScenarioSpecialRegionOverlaysLayer(k, { specialFeatures = [] } = {}) {
    const startedAt = nowMs();
    let renderedSpecialCount = 0;
    if (!specialFeatures.length) {
      collectContextMetric("drawScenarioSpecialRegionOverlaysLayer", nowMs() - startedAt, {
        featureCount: 0,
        renderedCount: 0,
        skipped: true,
        reason: "no-features",
      });
      return 0;
    }
    specialFeatures.forEach((feature, index) => {
      const id = getSharedFeatureId(feature) || `special-${index}`;
      const renderAsBase = isBaseGeographyScenarioFeature(feature);
      if (!isSpecialRegionEnabled(feature)) return;
      if (!pathBoundsInScreen(feature)) return;
      rendererSurfaceHost.getContext().beginPath();
      rendererSurfaceHost.getPathCanvas()(feature);
      rendererSurfaceHost.getContext().save();
      rendererSurfaceHost.getContext().globalAlpha = renderAsBase
        ? Math.max(getSpecialRegionOpacity(feature, id), 0.94)
        : getSpecialRegionOpacity(feature, id);
      rendererSurfaceHost.getContext().fillStyle = getSpecialRegionColor(id, feature);
      rendererSurfaceHost.getContext().fill();
      rendererSurfaceHost.getContext().restore();
      rendererSurfaceHost.getContext().strokeStyle = getSpecialRegionStrokeColor(feature);
      rendererSurfaceHost.getContext().lineWidth = 1 / Math.max(0.0001, k);
      rendererSurfaceHost.getContext().lineJoin = "round";
      rendererSurfaceHost.getContext().stroke();
      renderedSpecialCount += 1;
    });
    collectContextMetric("drawScenarioSpecialRegionOverlaysLayer", nowMs() - startedAt, {
      featureCount: specialFeatures.length,
      renderedCount: renderedSpecialCount,
      skipped: renderedSpecialCount === 0,
      reason: renderedSpecialCount === 0 ? "culled" : "",
    });
    return renderedSpecialCount;
  }

  function renderScenarioSpecialRegionOverlaysLayerToCache(currentTransform, specialFeatures) {
    return scenarioLayerCache.render("special", currentTransform, {
      draw: (layerK) => drawScenarioSpecialRegionOverlaysLayer(layerK, { specialFeatures }),
      getSignature: getScenarioSpecialVisualRevisionToken,
    });
  }

  function drawScenarioRegionOverlaysPass(k) {
    const startedAt = nowMs();
    const { showWater, atlantropaFeatures, effectiveWaterFeatures, waterFeatures } = getScenarioWaterSelection();
    const showSpecial = !!runtimeState.showScenarioSpecialRegions;
    const showAtlantropaLandLikeOverlay = showWater && isScenarioAtlantropaVisible();
    // Common lakes are base geography, including in scenes such as HGO that
    // disable the editable water-region overlay by default.
    const paintWater = showWater || waterFeatures.length > 0;
    if (!waterFeatures.length && waterRasterPreparation) cancelWaterRasterPreparation();
    const specialFeatures = showSpecial ? getEffectiveSpecialRegionFeatures() : [];
    let renderedWaterCount = 0;
    let renderedAtlantropaLandLikeCount = 0;
    let renderedSpecialCount = 0;
    let highlightedWaterCount = 0;
    let waterCacheMode = "disabled";
    let waterCacheStrategyMode = "disabled";
    let waterCacheStrategySource = "disabled";
    let waterCoverageAlgo = "disabled";
    let waterVisibleCoverageRatio = null;
    let waterPrevRenderedCount = Math.max(0, Number(lastScenarioWaterRenderedCount || 0));
    let specialCacheMode = "disabled";
    // water/special overlay 这里走的是显式策略选择，不是错误恢复链：
    // adaptive 会按覆盖率和复杂度在 reuse/redraw/direct 间切换；
    // direct 表示“直接画到当前 pass，不维护复用缓存”，不要把它当失败兜底继续叠 fallback。
    if (!paintWater && !showSpecial && !showAtlantropaLandLikeOverlay) {
      collectContextMetric("contextScenarioLayerWater", 0, {
        featureCount: 0,
        renderedCount: 0,
        skipped: true,
        reason: "disabled",
        cacheMode: "disabled",
        signature: getScenarioWaterVisualRevisionToken(),
      });
      collectContextMetric("contextScenarioLayerSpecial", 0, {
        featureCount: 0,
        renderedCount: 0,
        skipped: true,
        reason: "disabled",
        cacheMode: "disabled",
        signature: getScenarioSpecialVisualRevisionToken(),
      });
      collectContextMetric("drawScenarioRegionOverlaysPass", nowMs() - startedAt, {
        featureCount: 0,
        waterFeatureCount: 0,
        specialFeatureCount: 0,
        renderedWaterCount: 0,
        renderedSpecialCount: 0,
        highlightedWaterCount: 0,
        waterVisibleCoverageRatio,
        waterPrevRenderedCount,
        waterCoverageAlgo,
        waterCacheMode,
        waterCacheStrategyMode,
        waterCacheStrategySource,
        skipped: true,
        reason: "disabled",
      });
      return;
    }

    // Empty collections need no viewport-sized backing surface. Highlights
    // and Atlantropa land have their own data and are still drawn below.
    const waterVisualRevision = paintWater ? getScenarioWaterVisualRevisionToken({
      effectiveWaterFeatureCount: effectiveWaterFeatures.length,
      atlantropaFeatures,
    }) : getScenarioWaterVisualRevisionToken();
    if (waterFeatures.length) {
      const forcedWaterCache = getForcedScenarioWaterCacheMode();
      waterCacheStrategyMode = forcedWaterCache.mode;
      waterCacheStrategySource = forcedWaterCache.source;
      waterCoverageAlgo = "not-evaluated";

      const currentTransform = cloneZoomTransform(runtimeState.zoomTransform || globalThis.d3?.zoomIdentity);
      const waterLayerEntry = scenarioLayerCache.getSnapshot("water");
      const canReuseWaterLayer = (
        shouldEnableContextScenarioTransformReuse()
        && waterLayerEntry.signature === waterVisualRevision
        && waterLayerEntry.hasCanvas
        && waterLayerEntry.hasReferenceTransform
      );

      let evaluatedSignals = null;
      // The policy reads coverage only after feature and prior-render thresholds pass.
      const useAdaptiveDirect = forcedWaterCache.mode === "adaptive" && shouldUseDirectScenarioWaterDraw({
        featureCount: waterFeatures.length,
        previousRenderedCount: waterPrevRenderedCount,
        get visibleCoverageRatio() {
          evaluatedSignals ??= getScenarioWaterCacheComplexitySignals(waterFeatures);
          return evaluatedSignals.visibleCoverageRatio;
        },
        get partCount() {
          evaluatedSignals ??= getScenarioWaterCacheComplexitySignals(waterFeatures);
          return evaluatedSignals.partCount;
        },
        get vertexCount() {
          evaluatedSignals ??= getScenarioWaterCacheComplexitySignals(waterFeatures);
          return evaluatedSignals.vertexCount;
        },
      });
      if (evaluatedSignals) {
        waterVisibleCoverageRatio = evaluatedSignals.visibleCoverageRatio;
        waterPrevRenderedCount = evaluatedSignals.previousRenderedCount;
        waterCoverageAlgo = evaluatedSignals.waterCoverageAlgo || "grid";
      }
      const strategy = useAdaptiveDirect ? "adaptive-direct" : forcedWaterCache.mode;
      const rasterLayout = getScenarioWaterRasterLayout?.();
      const workerRevision = getWaterPreparationRevision?.();
      const rasterIdentity = rasterLayout && waterRasterPreparation?.worker
        ? (waterRasterPreparation.revision === workerRevision ? waterRasterPreparation.identity : "")
        : rasterLayout && !waterRasterPreparation && publishedWaterWorkerRevision !== undefined
          ? (publishedWaterWorkerRevision === workerRevision ? publishedWaterRasterIdentity : "")
          : rasterLayout && (waterRasterPreparation?.ready || publishedWaterRasterIdentity)
            ? getWaterRasterIdentity({ effectiveWaterFeatures, atlantropaFeatures, waterFeatures }, rasterLayout) : "";

      if (waterRasterPreparation?.ready && waterRasterPreparation.identity === rasterIdentity) {
        const prepared = waterRasterPreparation;
        const preparedResources = waterRasterResources;
        renderedWaterCount = scenarioLayerCache.render("water", currentTransform, {
          draw: () => {
            const context = rendererSurfaceHost.getContext();
            context.save();
            context.setTransform(1, 0, 0, 1, 0, 0);
            context.drawImage(preparedResources.bitmap || preparedResources.canvas, 0, 0);
            context.restore();
            return prepared.renderedCount;
          },
          getSignature: () => waterVisualRevision,
        });
        if (scenarioLayerCache.draw("water", currentTransform, { allowTransform: false })) {
          publishedWaterRasterIdentity = rasterIdentity;
          publishedWaterWorkerRevision = prepared.worker ? prepared.revision : undefined;
          waterCacheMode = "prepared";
          cancelWaterRasterPreparation();
        } else {
          // A missing cache context must not turn a complete candidate into a
          // blank pass. The candidate has exactly the target layout/transform.
          const context = rendererSurfaceHost.getContext();
          context.save();
          context.setTransform(1, 0, 0, 1, 0, 0);
          context.drawImage(preparedResources.bitmap || preparedResources.canvas, 0, 0);
          context.restore();
          renderedWaterCount = prepared.renderedCount;
          waterCacheMode = "prepared-direct";
        }
      } else if (publishedWaterRasterIdentity === rasterIdentity && rasterIdentity && canReuseWaterLayer
        && scenarioLayerCache.draw("water", currentTransform, { allowTransform: false })) {
        renderedWaterCount = Number(waterLayerEntry.renderedCount || 0);
        waterCacheMode = "reuse";
      } else if (rasterLayout && (waterRasterPreparation || unavailableWaterRaster)) {
        // Only complete candidates can enter this pass. Preparation failure is
        // handed to the scene owner rather than drawing partial/synchronous water.
        waterCacheMode = unavailableWaterRaster ? "unavailable"
          : waterRasterPreparation.worker ? (waterRasterPreparation.error ? "worker-failed" : "worker-pending") : "canvas-pending";
      } else if (strategy === "direct" || strategy === "adaptive-direct") {
        waterCacheMode = strategy;
        collectContextMetric("contextScenarioLayerCacheMiss", 0, {
          layer: "water",
          reason: strategy,
          signatureChanged: waterLayerEntry.signature !== waterVisualRevision,
        });
        renderedWaterCount = drawScenarioWaterFillLayer(k, { waterFeatures });
      } else if (strategy !== "redraw" && canReuseWaterLayer && scenarioLayerCache.draw("water", currentTransform, { allowTransform: false })) {
        waterCacheMode = "reuse";
        collectContextMetric("contextScenarioLayerCacheHit", 0, {
          layer: "water",
          renderedCount: Number(waterLayerEntry.renderedCount || 0),
        });
        renderedWaterCount = Number(waterLayerEntry.renderedCount || 0);
      } else {
        // Reuse and adaptive share the same cache lifecycle; forced redraw only skips the hit.
        waterCacheMode = "redraw";
        collectContextMetric("contextScenarioLayerCacheMiss", 0, {
          layer: "water",
          reason: strategy === "redraw"
            ? "forced-redraw"
            : waterLayerEntry.signature === waterVisualRevision ? "transform" : "signature",
          signatureChanged: waterLayerEntry.signature !== waterVisualRevision,
        });
        renderedWaterCount = renderScenarioWaterFillLayerToCache(currentTransform, waterFeatures, waterVisualRevision);
        if (!scenarioLayerCache.draw("water", currentTransform)) {
          waterCacheMode = "direct";
          renderedWaterCount = drawScenarioWaterFillLayer(k, { waterFeatures });
        }
      }
    }
    if (showWater) highlightedWaterCount = drawScenarioWaterHighlightLayer(k);
    if (showAtlantropaLandLikeOverlay) {
      renderedAtlantropaLandLikeCount = drawScenarioAtlantropaLandLikeOverlayLayer(k, atlantropaFeatures);
    }
    if (paintWater) lastScenarioWaterRenderedCount = Math.max(0, Number(renderedWaterCount || 0));
    if (waterFeatures.length) {
      collectContextMetric("contextScenarioLayerWater", 0, {
        featureCount: waterFeatures.length,
        renderedCount: renderedWaterCount,
        highlightedCount: highlightedWaterCount,
        cacheMode: waterCacheMode,
        signature: waterVisualRevision,
      });
    } else {
      collectContextMetric("contextScenarioLayerWater", 0, {
        featureCount: 0,
        renderedCount: 0,
        skipped: true,
        reason: showWater ? "no-features" : "disabled",
        cacheMode: "disabled",
        signature: waterVisualRevision,
      });
    }

    if (showSpecial && specialFeatures.length) {
      const currentTransform = cloneZoomTransform(runtimeState.zoomTransform || globalThis.d3?.zoomIdentity);
      const specialLayerEntry = scenarioLayerCache.getSnapshot("special");
      const specialVisualRevision = getScenarioSpecialVisualRevisionToken();
      const canReuseSpecialLayer = (
        shouldEnableContextScenarioTransformReuse()
        && specialLayerEntry.signature === specialVisualRevision
        && specialLayerEntry.hasCanvas
        && specialLayerEntry.hasReferenceTransform
      );
      if (canReuseSpecialLayer && scenarioLayerCache.draw("special", currentTransform)) {
        specialCacheMode = "reuse";
        renderedSpecialCount = Number(specialLayerEntry.renderedCount || 0);
        collectContextMetric("contextScenarioLayerCacheHit", 0, {
          layer: "special",
          renderedCount: renderedSpecialCount,
        });
      } else {
        specialCacheMode = "redraw";
        collectContextMetric("contextScenarioLayerCacheMiss", 0, {
          layer: "special",
          reason: specialLayerEntry.signature === specialVisualRevision ? "transform" : "signature",
          signatureChanged: specialLayerEntry.signature !== specialVisualRevision,
        });
        renderedSpecialCount = renderScenarioSpecialRegionOverlaysLayerToCache(currentTransform, specialFeatures);
        if (!scenarioLayerCache.draw("special", currentTransform)) {
          specialCacheMode = "direct";
          renderedSpecialCount = drawScenarioSpecialRegionOverlaysLayer(k, { specialFeatures });
        }
      }
      collectContextMetric("contextScenarioLayerSpecial", 0, {
        featureCount: specialFeatures.length,
        renderedCount: renderedSpecialCount,
        cacheMode: specialCacheMode,
        signature: getScenarioSpecialVisualRevisionToken(),
      });
    } else {
      collectContextMetric("contextScenarioLayerSpecial", 0, {
        featureCount: 0,
        renderedCount: 0,
        skipped: true,
        reason: showSpecial ? "no-features" : "disabled",
        cacheMode: "disabled",
        signature: getScenarioSpecialVisualRevisionToken(),
      });
    }
    collectContextMetric("drawScenarioRegionOverlaysPass", nowMs() - startedAt, {
      featureCount: waterFeatures.length + specialFeatures.length,
      waterFeatureCount: waterFeatures.length,
      atlantropaLandLikeRenderedCount: renderedAtlantropaLandLikeCount,
      specialFeatureCount: specialFeatures.length,
      renderedWaterCount,
      renderedSpecialCount,
      highlightedWaterCount,
      waterVisibleCoverageRatio,
      waterPrevRenderedCount,
      waterCoverageAlgo,
      waterCacheMode,
      waterCacheStrategyMode,
      waterCacheStrategySource,
      specialCacheMode,
      skipped: false,
    });
  }

  function resetWaterPathCaches({ preserveResidentWorker = false } = {}) {
    cancelVisibleWaterWarmup();
    cancelWaterRasterPreparation();
    if (!preserveResidentWorker || waterWorkerSceneKey !== `${runtimeState.activeScenarioId}:${runtimeState.sceneGeneration}`) {
      waterWorkerClient?.dispose();
      waterWorkerClient = null;
      waterWorkerSceneKey = null;
      resourceBudget?.release(waterWorkerResourceOwner);
    }
    publishedWaterRasterIdentity = "";
    publishedWaterWorkerRevision = undefined;
    failedWorkerRevision = undefined;
    unavailableWaterRaster = null;
    scenarioWaterPathCache.clear();
    scenarioWaterPartBoundsCache = new WeakMap();
    waterHighlightDisplay.clear();
    waterHighlightGeometryCache = new WeakMap();
    waterPathCacheEpoch += 1;
    skippedWaterWarmupIdentity = "";
  }

  function maskLakesFromPoliticalPatch(k) {
    const sharedLakeIds = new Set(
      (runtimeState.contextLayerExternalDataByName?.lakes?.features || [])
        .map((feature) => getSharedFeatureId(feature) || null),
    );
    const waterFeatures = getEffectiveWaterRegionFeatures().filter((feature) =>
      isLakeRegion(feature) && (runtimeState.showWaterRegions || sharedLakeIds.has(getSharedFeatureId(feature) || null)));
    const context = rendererSurfaceHost.getContext();
    context.save();
    try {
      context.globalCompositeOperation = "destination-out";
      drawScenarioWaterFillLayer(k, { waterFeatures, maskOnly: true });
    } finally {
      context.restore();
    }
  }

  function getPreviousWaterRenderedCount() {
    return lastScenarioWaterRenderedCount;
  }

  function resetPreviousWaterRenderedCount() {
    lastScenarioWaterRenderedCount = 0;
  }

  return Object.freeze({
    maskLakesFromPoliticalPatch,
    getScenarioWaterPartBounds,
    getCachedWaterFeaturePath,
    prepareVisibleWaterPaths,
    prepareScenarioWaterLayer,
    getPreparationDiagnostics: () => ({
      pending: !!waterRasterPreparation && !waterRasterPreparation.ready,
      ready: !!waterRasterPreparation?.ready,
      worker: !!waterRasterPreparation?.worker,
      currentRevision: getWaterPreparationRevision?.(), revision: waterRasterPreparation?.revision,
      client: waterWorkerClient?.getDiagnostics?.(),
    }),
    drawScenarioRegionOverlaysPass,
    resetWaterPathCaches,
    getPreviousWaterRenderedCount,
    resetPreviousWaterRenderedCount,
  });
}
