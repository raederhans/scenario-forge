import { getProjectionGeometryGeneration } from "./projection_geometry_identity.js";
import { sharesProjectedShape } from "./projected_shape_identity.js";
import { GeometryBudgetMap, getGeometryRetentionWeights, PROJECTED_PATH_CACHE_BUDGET } from "./geometry_cache_budget.js";
import { pageResourceBudget } from "../runtime_resource_budget.js";
import { getProjectedPathResourceAccounting } from "./projected_path_resource_accounting.js";

// Owns projected political paths and cancellable idle warmup; cache state remains shared.
const POLITICAL_PATH_WARMUP_OVERSCAN_PX = 96;
const POLITICAL_PATH_WARMUP_QUEUE_MAX = 512;
const POLITICAL_PATH_WARMUP_MAX_FEATURES_PER_SLICE = 24;
const POLITICAL_PATH_WARMUP_CPU_BUDGET_MS = 4;
const POLITICAL_PATH_WARMUP_TIMEOUT_MS = 24;

export function isPoliticalFeaturePathEntryCurrent(entry, feature) {
  return !!entry?.path && sharesProjectedShape(entry.geometryRef, feature?.geometry);
}

export function createPoliticalPathCacheOwner(runtimeState, {
  rendererSurfaceHost,
  getViewportRenderSignature,
  getRenderPassCacheState,
  cancelDeferredWork,
  scheduleDeferredWork,
  incrementPerfCounter,
  recordRenderPerfMetric,
  areZoomTransformsEquivalent,
  cloneZoomTransform,
  getFeatureId,
  screenRectToProjectedRect,
  collectLandSpatialItemsForProjectedRects,
  nowMs,
  RENDER_PHASE_IDLE,
  pathCacheBudget = PROJECTED_PATH_CACHE_BUDGET,
  resourceBudget = pageResourceBudget,
}) {
  const pathResourceAccounting = getProjectedPathResourceAccounting(resourceBudget);
  const pathCacheResourceOwner = Symbol("political-path-cache");

  class AccountedPoliticalPathMap extends GeometryBudgetMap {
    constructor() {
      super({ budget: pathCacheBudget, weigh: (entry) => entry?.estimatedBytes || 256 });
    }

    set(key, value) {
      pathResourceAccounting.batch(() => {
        super.set(key, value);
        if (super.has(key)) {
          pathResourceAccounting.retain(pathCacheResourceOwner, value?.path, value?.estimatedBytes || 256);
        }
      });
      return this;
    }

    delete(key) {
      const value = Map.prototype.get.call(this, key);
      const deleted = super.delete(key);
      if (deleted) pathResourceAccounting.release(pathCacheResourceOwner, value?.path);
      return deleted;
    }

    clear() {
      pathResourceAccounting.batch(() => {
        for (const value of this.values()) {
          pathResourceAccounting.release(pathCacheResourceOwner, value?.path);
        }
        super.clear();
      });
    }
  }

  let warmupTransform = null;
  let warmupViewportSignature = "";
  let signatureInputs = null;
  let lastSignature = "";
  let lastHandle = null;
  let lastHandleInputs = null;
  let lastBudgetStats = null;
  let pendingBuilds = 0;
  let buildFlushTimer = null;

  function flushBuilds() {
    if (buildFlushTimer !== null) clearTimeout(buildFlushTimer);
    buildFlushTimer = null;
    if (!pendingBuilds) return;
    const count = pendingBuilds;
    pendingBuilds = 0;
    incrementPerfCounter("politicalPathCacheBuild", count);
  }

  function getPoliticalPathCacheSignature() {
    const inputs = [
      getProjectionGeometryGeneration(rendererSurfaceHost.getProjection?.()),
      String(runtimeState.activeScenarioId || ""),
      Number(runtimeState.sceneGeneration || 0),
      getProjectionGeometryGeneration(runtimeState.topologyPrimary || runtimeState.topology),
      getProjectionGeometryGeneration(runtimeState.topologyDetail),
      getProjectionGeometryGeneration(runtimeState.scenarioRuntimeTopologyData || runtimeState.runtimePoliticalTopology),
    ];
    if (!signatureInputs || inputs.some((value, index) => value !== signatureInputs[index])) {
      signatureInputs = inputs;
      lastSignature = inputs.join("::");
    }
    return lastSignature;
  }

  function cancelPoliticalPathWarmup(reason = "unspecified") {
    const cache = getRenderPassCacheState();
    const hadWork =
      !!cache.politicalPathWarmupHandle
      || (Array.isArray(cache.politicalPathWarmupQueue) && cache.politicalPathWarmupQueue.length > 0)
      || !!cache.politicalPathWarmupSignature;
    if (cache.politicalPathWarmupHandle) {
      cancelDeferredWork(cache.politicalPathWarmupHandle);
    }
    cache.politicalPathWarmupHandle = null;
    cache.politicalPathWarmupQueue = [];
    cache.politicalPathWarmupSignature = "";
    warmupTransform = null;
    warmupViewportSignature = "";
    cache.politicalPathWarmupReason = String(reason || "unspecified");
    if (hadWork) {
      incrementPerfCounter("politicalPathWarmupCancels");
    }
  }

  function invalidatePoliticalPathCache(reason = "unspecified") {
    const cache = getRenderPassCacheState();
    cancelPoliticalPathWarmup(reason);
    const previousSize = cache.politicalPathCache instanceof Map
      ? cache.politicalPathCache.size
      : 0;
    const previousSignature = String(cache.politicalPathCacheSignature || "");
    const previousReason = String(cache.politicalPathCacheReason || "");
    if (cache.politicalPathCache instanceof Map) {
      cache.politicalPathCache.clear();
    } else {
      cache.politicalPathCache = new Map();
    }
    cache.politicalPathCacheSignature = "";
    cache.politicalPathCacheTransform = null;
    cache.politicalPathCacheReason = String(reason || "unspecified");
    recordRenderPerfMetric("politicalPathCacheReset", 0, {
      reason: String(reason || "unspecified"),
      previousSize,
      previousSignature,
      previousReason,
    });
  }

  function getPoliticalPathCacheHandle(
    transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity,
    { resetIfMismatch = false } = {},
  ) {
    const cache = getRenderPassCacheState();
    const signature = getPoliticalPathCacheSignature(transform);
    if (lastHandleInputs
      && lastHandleInputs.k === transform?.k
      && lastHandleInputs.x === transform?.x
      && lastHandleInputs.y === transform?.y
      && lastHandle.cache === cache
      && lastHandleInputs.map === cache.politicalPathCache
      && lastHandleInputs.signature === cache.politicalPathCacheSignature
      && lastHandle.signature === signature
      && (lastHandle.valid || !resetIfMismatch)) {
      return lastHandle;
    }
    function rememberHandle(handle) {
      lastHandleInputs = {
        k: transform?.k, x: transform?.x, y: transform?.y,
        map: cache.politicalPathCache,
        signature: cache.politicalPathCacheSignature,
      };
      lastHandle = handle;
      return handle;
    }
    const valid =
      cache.politicalPathCache instanceof AccountedPoliticalPathMap
      && cache.politicalPathCacheSignature === signature;
    if (valid) {
      return rememberHandle({
        cache,
        signature,
        valid: true,
        map: cache.politicalPathCache,
        resetSummary: null,
      });
    }
    let resetSummary = null;
    if (resetIfMismatch) {
      const previousSize = cache.politicalPathCache instanceof Map
        ? cache.politicalPathCache.size
        : 0;
      const previousSignature = String(cache.politicalPathCacheSignature || "");
      const previousReason = String(cache.politicalPathCacheReason || "");
      const previousTransform = cache.politicalPathCacheTransform
        ? cloneZoomTransform(cache.politicalPathCacheTransform)
        : null;
      if (!(cache.politicalPathCache instanceof AccountedPoliticalPathMap)) {
        if (cache.politicalPathCache instanceof Map) cache.politicalPathCache.clear();
        cache.politicalPathCache = new AccountedPoliticalPathMap();
      } else {
        cache.politicalPathCache.clear();
      }
      cache.politicalPathCacheSignature = signature;
      cache.politicalPathCacheTransform = cloneZoomTransform(transform);
      cache.politicalPathCacheReason = "prepared";
      resetSummary = {
        reason: "prepare-mismatch",
        previousSize,
        previousSignature,
        previousReason,
        nextSignature: signature,
        previousTransformK: Number(previousTransform?.k || 0),
        nextTransformK: Number(transform?.k || 1),
      };
      recordRenderPerfMetric("politicalPathCacheReset", 0, {
        ...resetSummary,
      });
    }
    return rememberHandle({
      cache,
      signature,
      valid: resetIfMismatch,
      map: cache.politicalPathCache instanceof Map ? cache.politicalPathCache : new Map(),
      resetSummary,
    });
  }

  function buildPoliticalFeaturePathEntry(feature) {
    const pathCanvas = rendererSurfaceHost.getPathCanvas();
    if (!feature?.geometry || !globalThis.Path2D || typeof pathCanvas?.context !== "function") {
      return null;
    }
    const previousContext = pathCanvas.context();
    try {
      // Feed the same numeric geoPath stream as an uncached canvas draw. SVG
      // serialization rounds coordinates, making warmup change visible pixels.
      const path = new globalThis.Path2D();
      pathCanvas.context(path);
      pathCanvas(feature);
      return { path, geometryRef: feature.geometry, estimatedBytes: getGeometryRetentionWeights(feature).path };
    } catch (_error) {
      return null;
    } finally {
      // geoPath streaming is synchronous; never leave the shared draw target
      // bound to the cached path, including when malformed geometry throws.
      pathCanvas.context(previousContext);
    }
  }

  function getPoliticalFeaturePathEntry(
    feature,
    {
      featureId = null,
      transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity,
      allowBuild = false,
      countMiss = false,
      countBuild = false,
      validatedHandle = null,
    } = {},
  ) {
    const resolvedId = featureId || getFeatureId(feature);
    if (!resolvedId) return null;
    // A caller may reuse a handle only within one synchronous slice. Each new
    // slice must validate the shared cache again before handing it back here.
    const handle = validatedHandle || getPoliticalPathCacheHandle(transform, { resetIfMismatch: allowBuild });
    if (!handle.valid || !(handle.map instanceof Map)) {
      if (countMiss) incrementPerfCounter("politicalPartialPathCacheMisses");
      return null;
    }
    const cachedEntry = handle.map.get(resolvedId);
    if (isPoliticalFeaturePathEntryCurrent(cachedEntry, feature)) {
      return cachedEntry;
    }
    if (countMiss) incrementPerfCounter("politicalPartialPathCacheMisses");
    if (!allowBuild) {
      return null;
    }
    const builtEntry = buildPoliticalFeaturePathEntry(feature);
    if (!builtEntry?.path) {
      return null;
    }
    handle.map.set(resolvedId, builtEntry);
    if (handle.map instanceof GeometryBudgetMap) {
      const stats = handle.map.getStats();
      // entries/estimatedBytes move on every build; only budget pressure
      // (evictions, overflow, oversized skips) is worth a metric commit.
      if (!lastBudgetStats
        || stats.budgetBytes !== lastBudgetStats.budgetBytes
        || stats.overBudgetBytes !== lastBudgetStats.overBudgetBytes
        || stats.evictions !== lastBudgetStats.evictions
        || stats.oversizedSkips !== lastBudgetStats.oversizedSkips) {
        lastBudgetStats = stats;
        recordRenderPerfMetric("politicalPathCacheBudget", 0, stats);
      }
    }
    if (countBuild) {
      pendingBuilds += 1;
      if (pendingBuilds === 256) flushBuilds();
      else if (buildFlushTimer === null) buildFlushTimer = setTimeout(flushBuilds, 0);
    }
    return builtEntry;
  }

  function collectWarmupCandidateItems(transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity) {
    const viewportWidth = Math.max(1, Number(runtimeState.width || 1));
    const viewportHeight = Math.max(1, Number(runtimeState.height || 1));
    const overscan = Math.max(0, Number(POLITICAL_PATH_WARMUP_OVERSCAN_PX || 0));
    const viewportRect = {
      minX: -overscan,
      minY: -overscan,
      maxX: viewportWidth + overscan,
      maxY: viewportHeight + overscan,
    };
    const projectedViewportRect = screenRectToProjectedRect(viewportRect, transform);
    if (!projectedViewportRect) return null;
    const candidateResult = collectLandSpatialItemsForProjectedRects([projectedViewportRect]);
    if (!candidateResult || candidateResult.overflow) {
      return null;
    }
    const normalizedTransform = cloneZoomTransform(transform);
    const centerX = ((viewportWidth / 2) - normalizedTransform.x) / normalizedTransform.k;
    const centerY = ((viewportHeight / 2) - normalizedTransform.y) / normalizedTransform.k;
    // Only the nearest entries can be warmed. Avoid cloning every spatial
    // item (including its geometry references) or sorting the whole world.
    const ranked = candidateResult.items.map((item, index) => ({
      item, index,
      distance: Math.round(1000 * Math.hypot(
        (Number(item?.minX || 0) + Number(item?.maxX || 0)) / 2 - centerX,
        (Number(item?.minY || 0) + Number(item?.maxY || 0)) / 2 - centerY,
      )),
    }));
    const compare = (a, b) => a.distance - b.distance
      || (a.item?.drawOrder ?? 0) - (b.item?.drawOrder ?? 0) || a.index - b.index;
    if (ranked.length > POLITICAL_PATH_WARMUP_QUEUE_MAX && typeof globalThis.d3?.quickselect === "function") {
      globalThis.d3.quickselect(ranked, POLITICAL_PATH_WARMUP_QUEUE_MAX - 1, 0, ranked.length - 1, compare);
      ranked.length = POLITICAL_PATH_WARMUP_QUEUE_MAX;
    }
    return ranked.sort(compare).slice(0, POLITICAL_PATH_WARMUP_QUEUE_MAX).map(({ item }) => item);
  }

  function runPoliticalPathWarmupSlice(deadline = null, gather = false) {
    const cache = getRenderPassCacheState();
    cache.politicalPathWarmupHandle = null;
    if (
      runtimeState.renderPhase !== RENDER_PHASE_IDLE
      || runtimeState.deferExactAfterSettle
      || cache.dirty?.political
    ) {
      cancelPoliticalPathWarmup("warmup-non-idle");
      return false;
    }
    // Never start speculative geometry or scan the spatial index while the
    // shared page budget is full. Explicit paint and hit testing still build
    // their own paths on demand.
    if (resourceBudget.isUnderPressure?.()) {
      cancelPoliticalPathWarmup("warmup-resource-pressure");
      return false;
    }
    const transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity;
    if (!areZoomTransformsEquivalent(warmupTransform, transform)
      || warmupViewportSignature !== getViewportRenderSignature()) {
      cancelPoliticalPathWarmup("warmup-viewport-changed");
      return false;
    }
    const expectedSignature = getPoliticalPathCacheSignature(transform);
    if (
      cache.politicalPathWarmupSignature !== expectedSignature
      || (
        cache.politicalPathCacheSignature
        && cache.politicalPathCacheSignature !== expectedSignature
      )
    ) {
      invalidatePoliticalPathCache("warmup-signature-mismatch");
      return false;
    }
    if (gather) {
      const candidateItems = collectWarmupCandidateItems(transform);
      if (!Array.isArray(candidateItems)) {
        cancelPoliticalPathWarmup("warmup-spatial-unavailable");
        return false;
      }
      const handle = getPoliticalPathCacheHandle(transform, { resetIfMismatch: false });
      const cacheMap = handle.valid && handle.map instanceof Map ? handle.map : null;
      const queue = candidateItems.filter((item) => item?.id && item?.feature
        && !isPoliticalFeaturePathEntryCurrent(cacheMap?.get(item.id), item.feature));
      if (!queue.length) {
        cancelPoliticalPathWarmup("warmup-complete");
        return false;
      }
      cache.politicalPathWarmupQueue = queue;
      cache.politicalPathWarmupHandle = scheduleDeferredWork(runPoliticalPathWarmupSlice, {
        timeout: POLITICAL_PATH_WARMUP_TIMEOUT_MS,
      });
      return true;
    }
    if (!Array.isArray(cache.politicalPathWarmupQueue) || !cache.politicalPathWarmupQueue.length) {
      cache.politicalPathWarmupQueue = [];
      cache.politicalPathWarmupSignature = "";
      return false;
    }
    const handle = getPoliticalPathCacheHandle(transform, { resetIfMismatch: true });
    if (!handle.valid || !(handle.map instanceof Map)) {
      invalidatePoliticalPathCache("warmup-handle-invalid");
      return false;
    }
    const startedAt = nowMs();
    let processedCount = 0;
    let builtCount = 0;
    while (cache.politicalPathWarmupQueue.length > 0) {
      if (processedCount >= POLITICAL_PATH_WARMUP_MAX_FEATURES_PER_SLICE) break;
      if (processedCount > 0 && (nowMs() - startedAt) >= POLITICAL_PATH_WARMUP_CPU_BUDGET_MS) break;
      if (
        processedCount > 0
        && deadline
        && typeof deadline.timeRemaining === "function"
        && deadline.timeRemaining() <= 0
      ) {
        break;
      }
      const nextItem = cache.politicalPathWarmupQueue.shift();
      if (!nextItem?.id || !nextItem?.feature) continue;
      processedCount += 1;
      if (isPoliticalFeaturePathEntryCurrent(handle.map.get(nextItem.id), nextItem.feature)) continue;
      const bytes = getGeometryRetentionWeights(nextItem.feature).path;
      if (bytes > pathCacheBudget || resourceBudget.admitSpeculative?.(bytes).admitted === false) continue;
      const pathEntry = getPoliticalFeaturePathEntry(nextItem.feature, {
        featureId: nextItem.id,
        transform,
        allowBuild: true,
        countBuild: true,
      });
      if (pathEntry?.path) {
        builtCount += 1;
        incrementPerfCounter("politicalPathWarmupBuild");
      }
    }
    incrementPerfCounter("politicalPathWarmupSlices");
    const durationMs = nowMs() - startedAt;
    recordRenderPerfMetric("politicalPathWarmupSlice", durationMs, {
      builtCount,
      processedCount,
      remainingCount: cache.politicalPathWarmupQueue.length,
      activeScenarioId: String(runtimeState.activeScenarioId || ""),
      transformK: Number(transform?.k || 1),
    });
    recordRenderPerfMetric("politicalPathWarmup", durationMs, {
      builtCount,
      processedCount,
      remainingCount: cache.politicalPathWarmupQueue.length,
      activeScenarioId: String(runtimeState.activeScenarioId || ""),
      transformK: Number(transform?.k || 1),
    });
    if (cache.politicalPathWarmupQueue.length > 0) {
      cache.politicalPathWarmupHandle = scheduleDeferredWork(runPoliticalPathWarmupSlice, {
        timeout: POLITICAL_PATH_WARMUP_TIMEOUT_MS,
      });
    } else {
      cache.politicalPathWarmupSignature = "";
    }
    return builtCount > 0;
  }

  function schedulePoliticalPathWarmup(transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity) {
    const cache = getRenderPassCacheState();
    if (
      runtimeState.renderPhase !== RENDER_PHASE_IDLE
      || runtimeState.deferExactAfterSettle
      || cache.dirty?.political
    ) {
      return false;
    }
    if (resourceBudget.isUnderPressure?.()) {
      cancelPoliticalPathWarmup("warmup-resource-pressure");
      return false;
    }
    const signature = getPoliticalPathCacheSignature(transform);
    if (cache.politicalPathWarmupHandle) {
      cancelDeferredWork(cache.politicalPathWarmupHandle);
    }
    cache.politicalPathWarmupHandle = null;
    cache.politicalPathWarmupQueue = [];
    cache.politicalPathWarmupSignature = signature;
    warmupTransform = cloneZoomTransform(transform);
    warmupViewportSignature = getViewportRenderSignature();
    cache.politicalPathWarmupReason = "scheduled";
    // Candidate selection is optional too. A superseding gesture can cancel
    // it before the first scan instead of blocking the pass that just committed.
    cache.politicalPathWarmupHandle = scheduleDeferredWork(deadline => runPoliticalPathWarmupSlice(deadline, true), {
      timeout: POLITICAL_PATH_WARMUP_TIMEOUT_MS,
    });
    return true;
  }

  return Object.freeze({
    getPoliticalPathCacheSignature,
    cancelPoliticalPathWarmup,
    invalidatePoliticalPathCache,
    getPoliticalPathCacheHandle,
    isPoliticalFeaturePathEntryCurrent,
    getPoliticalFeaturePathEntry,
    schedulePoliticalPathWarmup,
  });
}
