import { sharesProjectedShape } from "./projected_shape_identity.js";
import {
  appendLandIndexEntriesRange,
  appendLandSpatialItemsRange,
  buildSpecialSpatialItems,
  buildWaterSpatialItems,
  captureSpatialGridBuild,
  reconcileSpatialGridSnapshot,
} from "./spatial_index_runtime_builders.js";
import {
  applyPrimarySpatialSnapshot,
  applyPrimarySpatialCandidate,
  applySecondarySpatialSnapshot,
  clearPrimaryIndexMaps,
  markSecondarySpatialBuildPending,
  resetPrimarySpatialState,
} from "./spatial_index_runtime_state_ops.js";
import {
  createSpatialIndexPerfPayload,
} from "./spatial_index_runtime_derivation.js";
import { prepareSecondarySpatialSnapshotChunked } from "./secondary_spatial_chunked_builder.js";
import { createPrimarySpatialCandidateBuilder } from "./primary_spatial_candidate_builder.js";

export function createSpatialIndexRuntimeOwner({
  state,
  constants = {},
  getters = {},
  helpers = {},
} = {}) {
  const {
    chunkedIndexBuildSliceSize = 1000,
    chunkedSpatialBuildSliceSize = 400,
    hitGridTargetCols,
    hitGridMinCellPx,
    hitGridMaxCellPx,
    hitMaxCellsPerItem,
  } = constants;

  const {
    getPathSvg = () => null,
  } = getters;

  const {
    rebuildAuxiliaryRegionIndexes = () => {},
    getLogicalCanvasDimensions = () => [1, 1],
    computeProjectedFeatureBounds = () => null,
    shouldSkipFeature = () => false,
    queueIndexUiRefresh = () => {},
    finalizeIndexBuildEffects = () => {},
    revalidateSelection = () => {},
    getFeatureId = () => "",
    getFeatureCountryCodeNormalized = () => "",
    getFeatureBorderMeshCountryCodeNormalized = () => "",
    getProjectedFeatureBounds = () => null,
    shouldExcludePoliticalInteractionFeature = () => false,
    shouldExcludePoliticalVisualFeature = shouldExcludePoliticalInteractionFeature,
    nowMs = () => 0,
    recordRenderPerfMetric = () => {},
    setInteractionInfrastructureState = () => {},
    yieldToMain = async () => {},
    getEffectiveWaterRegionFeatures = () => [],
    getEffectiveSpecialRegionFeatures = () => [],
    collectFeatureHitGeometries = () => [],
    computeProjectedGeoBounds = () => null,
    shouldExcludeWaterHitGeometry = () => false,
    getSecondarySpatialCacheIdentity = () => null,
    getSecondarySpatialSourceIdentity,
  } = helpers;

  // Retain the latest and largest accepted water sets. A zoom can visit more
  // than one detail subset before returning to the larger overview set.
  let waterSnapshots = [];
  let secondaryBuildGeneration = 0;

  function rememberWaterSnapshot(snapshot, exactSnapshot) {
    if (snapshot.identity == null) {
      waterSnapshots = [];
      return;
    }
    // Never pin a prior scene's large ocean or lake collection just because
    // the new scene has fewer parts. Only shared geometry survives the swap.
    const { activeScenarioId, sceneGeneration, contextLayerRevision } = state;
    const priorLargest = waterSnapshots
      .filter((entry) => entry !== exactSnapshot && entry.identity === snapshot.identity
        && entry.activeScenarioId === activeScenarioId && entry.sceneGeneration === sceneGeneration
        && entry.contextLayerRevision === contextLayerRevision)
      .sort((a, b) => b.items.length - a.items.length)[0];
    waterSnapshots = [{ ...snapshot, activeScenarioId, sceneGeneration, contextLayerRevision }];
    if (priorLargest) waterSnapshots.push(priorLargest);
  }

  const primaryCandidateBuilder = createPrimarySpatialCandidateBuilder({ state, getPathSvg,
    gridConstants: { hitGridTargetCols, hitGridMinCellPx, hitGridMaxCellPx, hitMaxCellsPerItem },
    helpers: { getLogicalCanvasDimensions, getFeatureId, computeProjectedFeatureBounds,
      shouldExcludePoliticalInteractionFeature, shouldExcludePoliticalVisualFeature, shouldSkipFeature,
      getFeatureCountryCodeNormalized, getFeatureBorderMeshCountryCodeNormalized, nowMs, yieldToMain },
    publish: (candidate) => {
      applyPrimarySpatialCandidate(state, candidate);
      revalidateSelection();
    },
  });

  // buildIndex 负责主索引映射层（landIndex/countryToFeatureIds/idToKey/keyToId），
  // 为渲染与交互提供 feature-id 级别的稳定检索键；空间网格由 buildSpatialIndex 系列负责。
  function buildIndex({ scheduleUiMode = "immediate" } = {}) {
    primaryCandidateBuilder.invalidate();
    clearPrimaryIndexMaps(state);
    rebuildAuxiliaryRegionIndexes();

    if (!state.landData || !state.landData.features) {
      revalidateSelection();
      queueIndexUiRefresh({
        renderWaterRegionList: true,
        renderSpecialRegionList: true,
      }, scheduleUiMode);
      return;
    }
    appendLandIndexEntriesRange({
      state,
      features: state.landData.features,
      getFeatureId,
      shouldExcludePoliticalInteractionFeature,
      getFeatureCountryCodeNormalized,
    });

    revalidateSelection({ refreshQueued: true });
    queueIndexUiRefresh({
      renderCountryList: true,
      renderWaterRegionList: true,
      renderSpecialRegionList: true,
    }, scheduleUiMode);
    finalizeIndexBuildEffects();
  }

  function resetSecondarySpatialIndexState({
    preserveCurrent = false,
    reason = "secondary-spatial-reset",
  } = {}) {
    primaryCandidateBuilder.invalidate();
    secondaryBuildGeneration += 1;
    if (!preserveCurrent) {
      waterSnapshots = [];
    }
    markSecondarySpatialBuildPending(state, {
      reason,
      preserveCurrent,
    });
  }

  function rebuildRuntimePrimaryIndex({
    projectedBoundsCache = null,
  } = {}) {
    primaryCandidateBuilder.invalidate();
    clearPrimaryIndexMaps(state);
    rebuildAuxiliaryRegionIndexes();

    // This phase prepares IDs and bounds. Culling belongs to spatial item creation,
    // where its result is consumed, rather than this unconditional index rebuild.
    const cacheFeatureBounds = (feature, id) => {
      if (!id || !projectedBoundsCache?.set) return;
      const bounds = computeProjectedFeatureBounds(feature);
      if (bounds) projectedBoundsCache.set(id, bounds);
    };
    appendLandIndexEntriesRange({
      state,
      features: Array.isArray(state.landData?.features) ? state.landData.features : [],
      getFeatureId,
      shouldExcludePoliticalInteractionFeature,
      getFeatureCountryCodeNormalized,
      onLandFeatureIndexed: ({ feature, id }) => {
        cacheFeatureBounds(feature, id);
      },
    });

    if (state.riversData?.features?.length && projectedBoundsCache?.set) {
      state.riversData.features.forEach((feature) => {
        const featureId = getFeatureId(feature);
        if (!featureId) return;
        const bounds = computeProjectedFeatureBounds(feature);
        if (!bounds) return;
        projectedBoundsCache.set(featureId, bounds);
      });
    }
    revalidateSelection();
  }

  function reconcileRuntimePrimaryIndex({ projectedBoundsCache = null, incrementalDelta = null } = {}) {
    primaryCandidateBuilder.invalidate();
    if (![state.landIndex, state.countryToFeatureIds, state.idToKey, state.keyToId].every((map) => map instanceof Map)) {
      rebuildRuntimePrimaryIndex({ projectedBoundsCache });
      return;
    }
    const features = Array.isArray(state.landData?.features) ? state.landData.features : [];
    const nextIds = new Set();
    const nextKeys = new Map();
    const countries = new Map();
    const changedIds = incrementalDelta ? new Set(incrementalDelta.changedIds) : null;
    let nextPickingKey = 1;
    if (incrementalDelta) {
      for (const key of state.keyToId.keys()) nextPickingKey = Math.max(nextPickingKey, key + 1);
      // RGB picking has a finite key space. A full rebuild safely compacts it;
      // the caller invalidates the hit surface before any next interaction.
      const addedCount = features.reduce((count, feature) => count + Number(!state.idToKey.has(getFeatureId(feature))), 0);
      if (nextPickingKey + addedCount > 0x1000000) {
        rebuildRuntimePrimaryIndex({ projectedBoundsCache });
        return;
      }
    }
    for (let index = 0; index < features.length; index += 1) {
      const feature = features[index];
      const id = getFeatureId(feature) || `feature-${index}`;
      nextIds.add(id);
      const previous = state.landIndex.get(id);
      const featureChanged = previous !== feature;
      if (featureChanged) state.landIndex.set(id, feature);
      const reuseBounds = incrementalDelta?.sharedShapeIds?.has(id) && projectedBoundsCache?.has(id)
        && sharesProjectedShape(previous?.geometry, feature.geometry);
      if (!reuseBounds && (!changedIds || changedIds.has(id) || featureChanged)) {
        projectedBoundsCache?.delete(id);
        const bounds = getProjectedFeatureBounds(feature, { featureId: id, allowCompute: true });
        if (bounds) projectedBoundsCache?.set(id, bounds);
      }
      if (shouldExcludePoliticalInteractionFeature(feature, id)) continue;
      const country = getFeatureCountryCodeNormalized(feature);
      if (country) {
        if (!countries.has(country)) countries.set(country, []);
        countries.get(country).push(id);
      }
      nextKeys.set(id, incrementalDelta ? (state.idToKey.get(id) || nextPickingKey++) : index + 1);
    }
    for (const id of state.landIndex.keys()) if (!nextIds.has(id)) {
      state.landIndex.delete(id);
      projectedBoundsCache?.delete(id);
    }
    for (const id of state.idToKey.keys()) if (!nextKeys.has(id)) state.idToKey.delete(id);
    const keyIds = new Map();
    for (const [id, key] of nextKeys) {
      if (state.idToKey.get(id) !== key) state.idToKey.set(id, key);
      keyIds.set(key, id);
      if (state.keyToId.get(key) !== id) state.keyToId.set(key, id);
    }
    for (const key of state.keyToId.keys()) if (!keyIds.has(key)) state.keyToId.delete(key);
    for (const country of state.countryToFeatureIds.keys()) if (!countries.has(country)) state.countryToFeatureIds.delete(country);
    for (const [country, ids] of countries) {
      const previous = state.countryToFeatureIds.get(country);
      if (!previous || previous.length !== ids.length || previous.some((id, index) => id !== ids[index])) {
        state.countryToFeatureIds.set(country, ids);
      }
    }
    for (const feature of state.riversData?.features || []) {
      const id = getFeatureId(feature);
      if (!id) continue;
      const bounds = getProjectedFeatureBounds(feature, { featureId: id, allowCompute: true });
      if (bounds) projectedBoundsCache?.set(id, bounds);
    }
    revalidateSelection();
  }

  function buildSecondarySpatialIndexes({
    allowComputeMissingBounds = true,
  } = {}) {
    secondaryBuildGeneration += 1;
    const [canvasWidth, canvasHeight] = getLogicalCanvasDimensions();
    // The identity covers projection and sanitization. Each reused entry also
    // requires the same geometry reference, feature ID and source.
    const cacheIdentity = getSecondarySpatialCacheIdentity();
    const reusableSnapshots = cacheIdentity == null ? []
      : waterSnapshots.filter((snapshot) => snapshot.identity === cacheIdentity);
    const nextWaterEntries = cacheIdentity == null ? null : new Map();
    const waterItems = buildWaterSpatialItems({
      features: getEffectiveWaterRegionFeatures(),
      getFeatureId,
      collectFeatureHitGeometries,
      computeProjectedGeoBounds,
      shouldExcludeWaterHitGeometry,
      previousEntries: reusableSnapshots.map((snapshot) => snapshot.entries),
      nextEntries: nextWaterEntries,
    });
    const waterGridOptions = {
      items: waterItems,
      canvasWidth,
      canvasHeight,
      hitGridTargetCols,
      hitGridMinCellPx,
      hitGridMaxCellPx,
      hitMaxCellsPerItem,
    };
    const exactSnapshot = reusableSnapshots.find((snapshot) =>
      snapshot.canvasWidth === canvasWidth && snapshot.canvasHeight === canvasHeight
      && snapshot.items.length === waterItems.length
      && snapshot.items.every((item, index) => item === waterItems[index]));
    const waterGridSnapshot = exactSnapshot?.gridSnapshot
      || (reusableSnapshots.length
        ? reconcileSpatialGridSnapshot({
          grid: state.waterSpatialGrid,
          gridMeta: state.waterSpatialGridMeta,
          itemsById: state.waterSpatialItemsById,
        }, waterGridOptions)
        : captureSpatialGridBuild(waterGridOptions));

    const specialItems = buildSpecialSpatialItems({
      features: getEffectiveSpecialRegionFeatures(),
      allowComputeMissingBounds,
      getFeatureId,
      getProjectedFeatureBounds,
    });
    const specialGridSnapshot = captureSpatialGridBuild({
      items: specialItems,
      canvasWidth,
      canvasHeight,
      hitGridTargetCols,
      hitGridMinCellPx,
      hitGridMaxCellPx,
      hitMaxCellsPerItem,
    });
    applySecondarySpatialSnapshot(state, {
      water: {
        items: waterItems,
        grid: waterGridSnapshot.grid,
        gridMeta: waterGridSnapshot.gridMeta,
        itemsById: waterGridSnapshot.itemsById,
      },
      special: {
        items: specialItems,
        grid: specialGridSnapshot.grid,
        gridMeta: specialGridSnapshot.gridMeta,
        itemsById: specialGridSnapshot.itemsById,
      },
      reason: "secondary-spatial-build",
    });
    const nextWaterSnapshot = {
      identity: cacheIdentity,
      entries: nextWaterEntries,
      items: waterItems,
      gridSnapshot: waterGridSnapshot,
      canvasWidth,
      canvasHeight,
    };
    rememberWaterSnapshot(nextWaterSnapshot, exactSnapshot);
  }

  async function buildSecondarySpatialIndexesChunked({
    allowComputeMissingBounds = true,
    isCurrent = () => true,
    yieldControl = yieldToMain,
  } = {}) {
    const generation = ++secondaryBuildGeneration;
    const stateGeneration = state.secondarySpatialGeneration;
    const cacheIdentity = getSecondarySpatialCacheIdentity();
    const [canvasWidth, canvasHeight] = getLogicalCanvasDimensions();
    const current = () => generation === secondaryBuildGeneration
      && state.secondarySpatialGeneration === stateGeneration && isCurrent();
    const prepared = await prepareSecondarySpatialSnapshotChunked({
      waterFeatures: [...getEffectiveWaterRegionFeatures()],
      specialFeatures: [...getEffectiveSpecialRegionFeatures()],
      reusableSnapshots: cacheIdentity == null ? []
        : waterSnapshots.filter((snapshot) => snapshot.identity === cacheIdentity),
      cacheIdentity, allowComputeMissingBounds, isCurrent: current, yieldControl,
      gridOptions: { canvasWidth, canvasHeight, hitGridTargetCols,
        hitGridMinCellPx, hitGridMaxCellPx, hitMaxCellsPerItem },
      helpers: { getFeatureId, getSecondarySpatialCacheIdentity, getLogicalCanvasDimensions,
        getEffectiveWaterRegionFeatures, getEffectiveSpecialRegionFeatures, getSecondarySpatialSourceIdentity, nowMs,
        collectFeatureHitGeometries, computeProjectedGeoBounds,
        shouldExcludeWaterHitGeometry, getProjectedFeatureBounds },
    });
    const { snapshot, validate, ...metrics } = prepared;
    if (!snapshot || !validate()) return { ...metrics, status: "cancelled" };
    applySecondarySpatialSnapshot(state, { ...snapshot, reason: "secondary-spatial-chunked-build" });
    rememberWaterSnapshot(snapshot.waterSnapshot, snapshot.exactSnapshot);
    return { ...metrics, status: "published",
      waterItems: snapshot.water.items.length, specialItems: snapshot.special.items.length };
  }

  // buildSpatialIndex 负责主空间索引（state.spatialItems + state.spatialGrid + spatialGridMeta），
  // 并在 includeSecondary=true 时追加 water/special 次级索引，确保命中测试共享统一网格语义。
  function buildSpatialIndex({
    includeSecondary = true,
    allowComputeMissingBounds = true,
    reuseExisting = false,
  } = {}) {
    primaryCandidateBuilder.invalidate();
    secondaryBuildGeneration += 1;
    const startedAt = nowMs();
    const previous = reuseExisting ? { grid: state.spatialGrid, gridMeta: state.spatialGridMeta, itemsById: state.spatialItemsById } : null;
    if (!reuseExisting) resetPrimarySpatialState(state);
    markSecondarySpatialBuildPending(state, {
      reason: "primary-spatial-rebuild",
      preserveCurrent: true,
    });
    if (!state.landData || !state.landData.features || !getPathSvg()) {
      if (reuseExisting) resetPrimarySpatialState(state);
      recordRenderPerfMetric(
        "buildSpatialIndex",
        nowMs() - startedAt,
        createSpatialIndexPerfPayload({
          landCount: Array.isArray(state.landData?.features) ? state.landData.features.length : 0,
          skipped: true,
        }),
      );
      return;
    }
    const [canvasWidth, canvasHeight] = getLogicalCanvasDimensions();

    const nextSpatialItems = [];
    const appendOptions = {
      targetItems: nextSpatialItems,
      features: state.landData.features,
      canvasWidth,
      canvasHeight,
      allowComputeMissingBounds,
      getFeatureId,
      shouldExcludePoliticalInteractionFeature,
      shouldExcludePoliticalVisualFeature,
      shouldSkipFeature,
      getProjectedFeatureBounds,
      getFeatureCountryCodeNormalized,
      getFeatureBorderMeshCountryCodeNormalized,
    };
    const sameLayout = previous?.gridMeta?.width === Math.max(1, canvasWidth || 1)
      && previous?.gridMeta?.height === Math.max(1, canvasHeight || 1);
    let reusedItems = 0;
    if (!sameLayout) appendLandSpatialItemsRange(appendOptions);
    for (let index = 0; sameLayout && index < state.landData.features.length; index += 1) {
      const feature = state.landData.features[index];
      const item = sameLayout ? previous?.itemsById?.get(getFeatureId(feature)) : null;
      if (item && item.feature === feature) {
        // Inserting an earlier chunk shifts draw order without changing bounds.
        nextSpatialItems.push(item.drawOrder === index ? item : { ...item, drawOrder: index });
        reusedItems += 1;
      } else {
        appendLandSpatialItemsRange({ ...appendOptions, start: index, end: index + 1 });
      }
    }
    const gridOptions = {
      items: nextSpatialItems,
      canvasWidth,
      canvasHeight,
      hitGridTargetCols,
      hitGridMinCellPx,
      hitGridMaxCellPx,
      hitMaxCellsPerItem,
    };
    const nextGridSnapshot = reuseExisting
      ? reconcileSpatialGridSnapshot(previous, gridOptions)
      : captureSpatialGridBuild(gridOptions);
    applyPrimarySpatialSnapshot(state, {
      items: nextSpatialItems,
      grid: nextGridSnapshot.grid,
      gridMeta: nextGridSnapshot.gridMeta,
      itemsById: nextGridSnapshot.itemsById,
    });
    if (includeSecondary) {
      buildSecondarySpatialIndexes({
        allowComputeMissingBounds,
      });
    }
    state.hitCanvasDirty = true;
    if (reuseExisting) recordRenderPerfMetric("reconcileSpatialIndex", nowMs() - startedAt, {
      reusedItems, rebuiltItems: nextSpatialItems.length - reusedItems,
    });
    recordRenderPerfMetric(
      "buildSpatialIndex",
      nowMs() - startedAt,
      createSpatialIndexPerfPayload({
        landCount: Array.isArray(state.landData?.features) ? state.landData.features.length : 0,
        spatialItems: state.spatialItems.length,
        waterItems: state.waterSpatialItems.length,
        specialItems: state.specialSpatialItems.length,
        spatialGridCells: state.spatialGrid?.size || 0,
        spatialGridGlobals: state.spatialGridMeta?.globals?.length || 0,
        waterGridCells: state.waterSpatialGrid?.size || 0,
        waterGridGlobals: state.waterSpatialGridMeta?.globals?.length || 0,
        specialGridCells: state.specialSpatialGrid?.size || 0,
        specialGridGlobals: state.specialSpatialGridMeta?.globals?.length || 0,
      }),
    );
  }

  async function buildIndexChunked({
    scheduleUiMode = "immediate",
    keepReady = false,
    isCurrent = () => true,
    yieldControl = yieldToMain,
  } = {}) {
    primaryCandidateBuilder.invalidate();
    if (!isCurrent()) return false;
    setInteractionInfrastructureState("building-index", {
      ready: keepReady ? true : false,
      inFlight: true,
    });
    await yieldControl();
    if (!isCurrent()) return false;
    clearPrimaryIndexMaps(state);
    rebuildAuxiliaryRegionIndexes();

    const features = Array.isArray(state.landData?.features) ? state.landData.features : [];
    if (!features.length) {
      revalidateSelection({ refreshQueued: true });
      queueIndexUiRefresh({
        renderCountryList: true,
        renderWaterRegionList: true,
        renderSpecialRegionList: true,
      }, scheduleUiMode);
      finalizeIndexBuildEffects();
      await yieldControl();
      return;
    }

    for (let start = 0; start < features.length; start += chunkedIndexBuildSliceSize) {
      const end = Math.min(features.length, start + chunkedIndexBuildSliceSize);
      appendLandIndexEntriesRange({
        state,
        features,
        start,
        end,
        getFeatureId,
        shouldExcludePoliticalInteractionFeature,
        getFeatureCountryCodeNormalized,
      });
      if (end < features.length) {
        await yieldControl();
        if (!isCurrent()) return false;
      }
    }

    revalidateSelection({ refreshQueued: true });
    queueIndexUiRefresh({
      renderCountryList: true,
      renderWaterRegionList: true,
      renderSpecialRegionList: true,
    }, scheduleUiMode);
    finalizeIndexBuildEffects();
    await yieldControl();
  }

  // buildSpatialIndexChunked 与 buildSpatialIndex 产物一致，差异在于分片构建与让出主线程；
  // 它先在临时容器生成 nextSpatialItems/nextGrid/spatialGridMeta，再原子替换到 state，
  // 这样 UI 在大数据量下保持响应，同时延续主索引与次级索引的同一失效策略。
  async function buildSpatialIndexChunked({
    includeSecondary = true,
    allowComputeMissingBounds = true,
    keepReady = false,
    isCurrent = () => true,
    yieldControl = yieldToMain,
  } = {}) {
    primaryCandidateBuilder.invalidate();
    secondaryBuildGeneration += 1;
    if (!isCurrent()) return false;
    setInteractionInfrastructureState("building-spatial", {
      ready: keepReady ? true : false,
      inFlight: true,
    });
    await yieldControl();
    if (!isCurrent()) return false;
    const startedAt = nowMs();
    const features = Array.isArray(state.landData?.features) ? state.landData.features : [];
    if (!features.length || !getPathSvg()) {
      recordRenderPerfMetric(
        "buildSpatialIndex",
        nowMs() - startedAt,
        createSpatialIndexPerfPayload({
          landCount: features.length,
          skipped: true,
          chunked: true,
        }),
      );
      await yieldControl();
      return;
    }

    const [canvasWidth, canvasHeight] = getLogicalCanvasDimensions();
    const nextSpatialItems = [];
    for (let start = 0; start < features.length; start += chunkedSpatialBuildSliceSize) {
      const end = Math.min(features.length, start + chunkedSpatialBuildSliceSize);
      appendLandSpatialItemsRange({
        targetItems: nextSpatialItems,
        features,
        start,
        end,
        canvasWidth,
        canvasHeight,
        allowComputeMissingBounds,
        getFeatureId,
        shouldExcludePoliticalInteractionFeature,
        shouldExcludePoliticalVisualFeature,
        shouldSkipFeature,
        getProjectedFeatureBounds,
        getFeatureCountryCodeNormalized,
        getFeatureBorderMeshCountryCodeNormalized,
      });
      if (end < features.length) {
        await yieldControl();
        if (!isCurrent()) return false;
      }
    }
    const nextGridSnapshot = captureSpatialGridBuild({
      items: nextSpatialItems,
      canvasWidth,
      canvasHeight,
      hitGridTargetCols,
      hitGridMinCellPx,
      hitGridMaxCellPx,
      hitMaxCellsPerItem,
    });
    applyPrimarySpatialSnapshot(state, {
      items: nextSpatialItems,
      grid: nextGridSnapshot.grid,
      gridMeta: nextGridSnapshot.gridMeta,
      itemsById: nextGridSnapshot.itemsById,
    });
    markSecondarySpatialBuildPending(state, {
      reason: "primary-spatial-chunked-rebuild",
      preserveCurrent: true,
    });
    if (includeSecondary) {
      buildSecondarySpatialIndexes({
        allowComputeMissingBounds,
      });
    }
    state.hitCanvasDirty = true;
    recordRenderPerfMetric(
      "buildSpatialIndex",
      nowMs() - startedAt,
      createSpatialIndexPerfPayload({
        landCount: features.length,
        spatialItems: state.spatialItems.length,
        waterItems: state.waterSpatialItems.length,
        specialItems: state.specialSpatialItems.length,
        spatialGridCells: state.spatialGrid?.size || 0,
        spatialGridGlobals: state.spatialGridMeta?.globals?.length || 0,
        waterGridCells: state.waterSpatialGrid?.size || 0,
        waterGridGlobals: state.waterSpatialGridMeta?.globals?.length || 0,
        specialGridCells: state.specialSpatialGrid?.size || 0,
        specialGridGlobals: state.specialSpatialGridMeta?.globals?.length || 0,
        chunked: true,
      }),
    );
    await yieldControl();
  }

  return {
    preparePrimarySpatialCandidateChunked: primaryCandidateBuilder.preparePrimarySpatialCandidateChunked,
    isPrimarySpatialCandidateCurrent: primaryCandidateBuilder.isPrimarySpatialCandidateCurrent,
    adoptPrimarySpatialCandidate: primaryCandidateBuilder.adoptPrimarySpatialCandidate,
    buildIndex,
    rebuildRuntimePrimaryIndex,
    reconcileRuntimePrimaryIndex,
    resetSecondarySpatialIndexState,
    buildSecondarySpatialIndexes,
    buildSecondarySpatialIndexesChunked,
    buildSpatialIndex,
    buildIndexChunked,
    buildSpatialIndexChunked,
  };
}
