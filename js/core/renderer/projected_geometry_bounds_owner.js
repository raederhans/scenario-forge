import {
  buildProjectedBounds,
  computeProjectedCoordinateBounds as computeCoordinateBounds,
  isCompactLonLatGeometry,
} from "./projected_coordinate_bounds.js";
import { getProjectionGeometryGeneration } from "./projection_geometry_identity.js";
import { createProjectedShapeCache } from "./projected_shape_identity.js";
import { yieldToBackground } from "../background_yield.js";
import {
  buildWaterRegionFeatureFromParts,
  collectPolygonalGeometryParts,
  createWaterSanitizationSnapshotCache,
  rebindSanitizedWaterRegionFeature,
} from "./water_sanitization_snapshot_cache.js";
import { ensureProjectedBoundsCacheState } from "../state/renderer_runtime_state.js";
import {
  clearProjectedBoundsCacheEntriesState,
  setProjectedBoundsCacheEntryState,
  syncProjectedBoundsCacheEntryState,
} from "../state/actions/renderer_cache_actions.js";

const DEFAULT_SPHERICAL_GEOMETRY_MAX_AREA = Math.PI * 2;

function defaultWarn(...args) {
  console.warn(...args);
}

function isWorldBounds(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 2) return false;
  const [[minLon, minLat], [maxLon, maxLat]] = bounds;
  return minLon <= -180 && maxLon >= 180 && minLat <= -90 && maxLat >= 90;
}

export function createProjectedGeometryBoundsOwner({
  state = {},
  constants = {},
  getters = {},
  helpers = {},
} = {}) {
  const {
    sphericalGeometryMaxArea = DEFAULT_SPHERICAL_GEOMETRY_MAX_AREA,
  } = constants;
  const {
    getProjection = () => null,
    getPathCanvas = () => null,
    getPathSvg = () => null,
    getBoundsPath = () => getPathCanvas() || getPathSvg(),
    getLandFeatures = () => [],
    getRiverFeatures = () => [],
    getActiveScenarioId = () => "",
    getContextLayerRevision = () => 0,
    getD3 = () => null,
  } = getters;
  const {
    getFeatureId = () => "",
    recordRenderPerfMetric = () => {},
    updateProjectedBoundsDiagnostics = null,
    recordProjectedBoundsDiagnosticsState = updateProjectedBoundsDiagnostics || (() => {}),
    resetHostWaterPathCaches = () => {},
    warn = defaultWarn,
  } = helpers;

  // Spherical diagnostics and water part splits depend only on coordinates.
  // Decoded geometry is never edited in place (every reload or chunk swap
  // creates new objects), so these caches stay valid across context-layer
  // revisions; clearing them re-ran geoArea/geoBounds on every chunk promotion.
  const sphericalGeometryDiagnosticsByGeometry = new WeakMap();
  const safeWaterRegionGeometryPartsByGeometry = new WeakMap();
  const sanitizedWaterRegionFeatureByGeometry = new WeakMap();
  // Snapshots hold whole water collections strongly, so they still end with the
  // context revision; evicted chunks must not stay alive until a scenario switch.
  const waterSnapshots = createWaterSanitizationSnapshotCache();
  let waterSnapshotRevision = Number(getContextLayerRevision() || 0);
  const waterSphericalSanitizationWarnings = new Set();
  let projectedBoundsByGeometry = createProjectedShapeCache();
  let projectedPartBounds = new WeakMap();
  const polygonPartsByGeometry = new WeakMap();
  let boundsProjectionGeneration = -1;
  let boundsScenarioId = "";
  let preparationId = 0;
  let adoptedBounds = null;

  function ensureGeometryBoundsIdentity() {
    const generation = getProjectionGeometryGeneration(getProjection());
    const scenarioId = String(getActiveScenarioId() || "");
    if (adoptedBounds || generation !== boundsProjectionGeneration || scenarioId !== boundsScenarioId) {
      const candidate = adoptedBounds;
      adoptedBounds = null;
      const reuse = candidate && candidate.generation === generation && candidate.scenarioId === scenarioId
        && candidate.pathRef === getBoundsPath();
      projectedBoundsByGeometry = reuse ? candidate.shapes : createProjectedShapeCache();
      projectedPartBounds = reuse ? candidate.parts : new WeakMap();
      if (candidate || boundsProjectionGeneration !== -1) {
        ensureCache();
        clearProjectedBoundsCacheEntriesState(state);
        resetHostWaterPathCaches();
      }
      boundsProjectionGeneration = generation;
      boundsScenarioId = scenarioId;
    }
  }

  function ensureCache() {
    // Runtime resets may replace the public ID map; never retain its holder.
    // Geometry identity remains private, while ID publication uses state actions.
    if (!(state.projectedBoundsById instanceof Map)) ensureProjectedBoundsCacheState(state);
  }

  function computeProjectedCoordinateBounds(geoObject) {
    return computeCoordinateBounds(getProjection(), geoObject);
  }

  function computeProjectedGeoBounds(geoObject, { allowCoordinateFallback = true, measureBounds = null } = {}) {
    const pathRef = getBoundsPath();
    if (!pathRef || !geoObject) return null;
    ensureGeometryBoundsIdentity();
    return measureGeoBounds(geoObject, pathRef, projectedPartBounds, allowCoordinateFallback, measureBounds);
  }

  function measureGeoBounds(geoObject, pathRef, parts, allowCoordinateFallback, measureBounds) {
    const geometry = geoObject.type === "Feature" ? geoObject.geometry : geoObject;
    const cached = geometry && parts.get(geometry);
    if (cached?.pathRef === pathRef) return cached.bounds;
    let bounds = null;
    try {
      // A cold renderer can collect the same unrounded extrema while tracing
      // its path. Keep cache identity and coordinate fallback in this owner.
      bounds = measureBounds?.(pathRef) ?? pathRef.bounds(geoObject);
    } catch (_error) {
      return allowCoordinateFallback ? computeProjectedCoordinateBounds(geoObject) : null;
    }
    if (!bounds || bounds.length !== 2) return allowCoordinateFallback ? computeProjectedCoordinateBounds(geoObject) : null;
    const projectedBounds = buildProjectedBounds(bounds[0]?.[0], bounds[0]?.[1], bounds[1]?.[0], bounds[1]?.[1]);
    if (projectedBounds && geometry && typeof geometry === "object") parts.set(geometry, { pathRef, bounds: projectedBounds });
    return projectedBounds || (allowCoordinateFallback ? computeProjectedCoordinateBounds(geoObject) : null);
  }

  // Build in isolation while the previous scene is still interactive. The
  // regular identity transition publishes the new caches only after commit.
  async function prepareProjectedFeatureBoundsChunked({
    features, scenarioId, isCurrent = () => true,
    yieldControl = yieldToBackground, nowMs = () => performance.now(),
  } = {}) {
    const id = ++preparationId;
    const generation = getProjectionGeometryGeneration(getProjection());
    const pathRef = getBoundsPath();
    const target = String(scenarioId || "");
    const stats = { computedBounds: 0, yieldCount: 0, maxSliceMs: 0 };
    if (!target || !generation || !pathRef || !Array.isArray(features) || !features.length) {
      return { status: "skipped", ...stats };
    }
    const valid = () => id === preparationId && isCurrent()
      && generation === getProjectionGeometryGeneration(getProjection()) && pathRef === getBoundsPath();
    const shapes = createProjectedShapeCache();
    const parts = new WeakMap();
    let index = 0;
    while (index < features.length) {
      if (!valid()) return { status: "cancelled", ...stats };
      await yieldControl();
      stats.yieldCount++;
      if (!valid()) return { status: "cancelled", ...stats };
      const start = nowMs();
      const end = Math.min(index + 400, features.length);
      do {
        const feature = features[index++];
        const geometry = feature?.geometry;
        if (geometry && typeof geometry === "object" && shapes.get(geometry) === undefined) {
          shapes.set(geometry, measureGeoBounds(feature, pathRef, parts, true));
          stats.computedBounds++;
        }
      } while (index < end && nowMs() - start < 6);
      stats.maxSliceMs = Math.max(stats.maxSliceMs, nowMs() - start);
    }
    if (!valid()) return { status: "cancelled", ...stats };
    let consumed = false;
    function adopt() {
      if (consumed) return false;
      consumed = true;
      if (!valid() || String(getActiveScenarioId() || "") !== target) return false;
      adoptedBounds = { generation, scenarioId: target, pathRef, shapes, parts };
      return true;
    }
    return { status: "prepared", ...stats, adopt };
  }

  function computeProjectedFeatureBounds(feature) {
    ensureGeometryBoundsIdentity();
    const geometry = feature?.geometry;
    if (!geometry || typeof geometry !== "object") return computeProjectedGeoBounds(feature);
    const cached = projectedBoundsByGeometry.get(geometry);
    if (cached !== undefined) return cached;
    const bounds = computeProjectedGeoBounds(feature);
    projectedBoundsByGeometry.set(geometry, bounds);
    return bounds;
  }

  function getProjectedFeatureBounds(feature, { featureId = null, allowCompute = true } = {}) {
    ensureGeometryBoundsIdentity();
    const resolvedFeatureId = featureId || getFeatureId(feature);
    const geometry = feature?.geometry;
    const cached = projectedBoundsByGeometry.get(geometry);
    // The public ID map can be populated by spatial-index builders. Only the
    // geometry cache proves which shape those bounds describe after a LOD swap.
    if (cached === undefined && !allowCompute) return null;
    const bounds = cached === undefined ? computeProjectedFeatureBounds(feature) : cached;
    if (resolvedFeatureId) {
      ensureCache();
      syncProjectedBoundsCacheEntryState(state, resolvedFeatureId, bounds);
    }
    return bounds;
  }

  function rebuildProjectedBoundsCache() {
    clearProjectedBoundsCache();
    ensureCache();
    for (const feature of [...(getLandFeatures() || []), ...(getRiverFeatures() || [])]) {
      const featureId = getFeatureId(feature);
      if (!featureId) continue;
      const bounds = computeProjectedFeatureBounds(feature);
      if (bounds) setProjectedBoundsCacheEntryState(state, featureId, bounds);
    }
  }

  function clearProjectedBoundsCache() {
    adoptedBounds = null;
    projectedBoundsByGeometry = createProjectedShapeCache();
    projectedPartBounds = new WeakMap();
    ensureCache();
    clearProjectedBoundsCacheEntriesState(state);
    resetHostWaterPathCaches();
  }

  // Narrow operation: reset only the published ID map while retaining the
  // private geometry WeakMap when projection and scenario identity are stable.
  // Call this when the runtime primary index is rebuilt and IDs need to be
  // re-published, but geometry bounds are still valid for the same projection.
  // Water paths survive unchanged identity; a scene/projection change still resets them.
  function resetPublishedBoundsCache() {
    ensureGeometryBoundsIdentity();
    ensureCache();
    clearProjectedBoundsCacheEntriesState(state);
  }

  function recordProjectedBoundsDiagnostic(feature, reason = "unknown") {
    return recordProjectedBoundsDiagnosticsState(feature, reason);
  }

  function mergeProjectedBounds(boundsList = []) {
    if (!Array.isArray(boundsList)) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const entry of boundsList) {
      if (!entry) continue;
      minX = Math.min(minX, Number(entry.minX));
      minY = Math.min(minY, Number(entry.minY));
      maxX = Math.max(maxX, Number(entry.maxX));
      maxY = Math.max(maxY, Number(entry.maxY));
    }
    return buildProjectedBounds(minX, minY, maxX, maxY);
  }

  function normalizeGeoObjectForSphericalDiagnostics(geoObject) {
    if (!geoObject || typeof geoObject !== "object") return null;
    const objectType = String(geoObject.type || "").trim();
    if (objectType === "Feature" || objectType === "FeatureCollection" || objectType === "Sphere") {
      return geoObject;
    }
    if (objectType) {
      return { type: "Feature", properties: {}, geometry: geoObject };
    }
    return null;
  }

  function buildSphericalGeometryDiagnostics(normalizedGeoObject, area, d3) {
    const hasExcessiveSphereArea = Number.isFinite(area) && area > sphericalGeometryMaxArea;
    // Bounds only label rejected geometry; skip them when they cannot matter.
    const bounds = hasExcessiveSphereArea || !isCompactLonLatGeometry(normalizedGeoObject, sphericalGeometryMaxArea)
      ? d3.geoBounds(normalizedGeoObject) : null;
    const diagnostics = {
      area,
      bounds,
      isWorldBounds: isWorldBounds(bounds),
      hasExcessiveSphereArea,
    };
    diagnostics.invalid = diagnostics.isWorldBounds || diagnostics.hasExcessiveSphereArea;
    return diagnostics;
  }

  function sumFeatureCollectionArea(geoObject) {
    if (geoObject?.type !== "FeatureCollection" || !Array.isArray(geoObject.features)) return null;
    let total = 0;
    for (const feature of geoObject.features) {
      const diagnostics = getSphericalGeometryDiagnostics(feature);
      if (!diagnostics || !Number.isFinite(diagnostics.area)) return null;
      total += diagnostics.area;
    }
    return total;
  }

  function seedSphericalGeometryArea(geoObject, area) {
    if (!Number.isFinite(area)) return;
    const normalizedGeoObject = normalizeGeoObjectForSphericalDiagnostics(geoObject);
    const d3 = getD3();
    if (!normalizedGeoObject || !d3?.geoArea || !d3?.geoBounds) return;
    const geometry = geoObject.type === "Feature" && geoObject.geometry
      ? geoObject.geometry : geoObject;
    if (sphericalGeometryDiagnosticsByGeometry.has(geometry)) return;
    sphericalGeometryDiagnosticsByGeometry.set(geometry, buildSphericalGeometryDiagnostics(normalizedGeoObject, area, d3));
  }

  function getSphericalGeometryDiagnostics(geoObject) {
    const normalizedGeoObject = normalizeGeoObjectForSphericalDiagnostics(geoObject);
    const d3 = getD3();
    if (!normalizedGeoObject || !d3?.geoArea || !d3?.geoBounds) return null;
    const geometry = geoObject.type === "Feature" && geoObject.geometry
      ? geoObject.geometry : geoObject;
    // Feature properties do not affect D3's spherical calculations. Geometry
    // identity survives wrapper replacement and context revisions.
    const cached = sphericalGeometryDiagnosticsByGeometry.get(geometry);
    if (cached) return cached;
    try {
      // d3.geoArea adds polygon areas, so a collection's area is the sum of its
      // features' cached areas: a mask rebuilt from already-seen features (or
      // normalized features that recorded their area) needs no second walk.
      const area = geoObject.type === "Feature" && Number.isFinite(geoObject.sphericalArea)
        ? geoObject.sphericalArea
        : Number(sumFeatureCollectionArea(normalizedGeoObject) ?? d3.geoArea(normalizedGeoObject));
      const diagnostics = buildSphericalGeometryDiagnostics(normalizedGeoObject, area, d3);
      sphericalGeometryDiagnosticsByGeometry.set(geometry, diagnostics);
      return diagnostics;
    } catch (_error) {
      return null;
    }
  }

  function isSphericalGeometryUnsafe(geoObject) {
    return !!getSphericalGeometryDiagnostics(geoObject)?.invalid;
  }

  function collectFeatureHitGeometries(feature) {
    const geometry = feature?.geometry;
    if (!geometry || typeof geometry !== "object") return [];
    if (polygonPartsByGeometry.has(geometry)) return polygonPartsByGeometry.get(geometry);
    const polygonParts = collectPolygonalGeometryParts(geometry);
    const parts = polygonParts.length ? polygonParts : [geometry];
    polygonPartsByGeometry.set(geometry, parts);
    return parts;
  }

  function collectSafeWaterRegionGeometryPartsInfo(feature) {
    if (!feature || typeof feature !== "object") return { parts: [], rawCount: 0, removedCount: 0 };
    const geometry = feature.geometry;
    if (!geometry || typeof geometry !== "object") return { parts: [], rawCount: 0, removedCount: 0 };
    const cached = safeWaterRegionGeometryPartsByGeometry.get(geometry);
    if (cached) return cached;
    const rawParts = collectFeatureHitGeometries(feature);
    const safeParts = [];
    let removedCount = 0;
    rawParts.forEach((part) => {
      if (isSphericalGeometryUnsafe(part)) {
        removedCount += 1;
        return;
      }
      safeParts.push(part);
    });
    const info = { parts: safeParts, rawCount: rawParts.length, removedCount };
    safeWaterRegionGeometryPartsByGeometry.set(geometry, info);
    return info;
  }

  function collectSafeWaterRegionGeometryParts(feature) {
    return collectSafeWaterRegionGeometryPartsInfo(feature).parts;
  }

  function shouldExcludeWaterHitGeometry(hitGeometry, _feature = null) {
    return isSphericalGeometryUnsafe(hitGeometry);
  }

  function sanitizeWaterRegionFeature(feature) {
    if (!feature || typeof feature !== "object") return null;
    const geometry = feature.geometry;
    const cached = geometry && sanitizedWaterRegionFeatureByGeometry.get(geometry);
    if (cached) {
      if (cached.unchanged) return feature;
      cached.sanitized = rebindSanitizedWaterRegionFeature(feature, cached.sanitized);
      return cached.sanitized;
    }
    const partInfo = collectSafeWaterRegionGeometryPartsInfo(feature);
    const sanitized = partInfo.removedCount > 0
      ? buildWaterRegionFeatureFromParts(feature, partInfo.parts)
      : feature;
    if (geometry && typeof geometry === "object") {
      sanitizedWaterRegionFeatureByGeometry.set(geometry, { sanitized, unchanged: sanitized === feature });
    }
    return sanitized;
  }

  function sanitizeWaterRegionFeatures(features = []) {
    const contextRevision = Number(getContextLayerRevision() || 0);
    if (contextRevision !== waterSnapshotRevision) {
      waterSnapshotRevision = contextRevision;
      waterSnapshots.reset();
    }
    const source = Array.isArray(features) ? features : [];
    const scenarioId = String(getActiveScenarioId() || "");
    const reused = waterSnapshots.reuseSequence(source, scenarioId);
    if (reused) return reused;
    const sanitizedFeatures = [];
    const changedFeatureIds = [];
    const snapshotEntries = new Map();
    const snapshotBindings = [];
    let removedPartCount = 0;
    source.forEach((feature) => {
      const featureId = getFeatureId(feature);
      const candidate = waterSnapshots.findDecodedFeature(featureId, feature);
      if (candidate) {
        const priorInfo = safeWaterRegionGeometryPartsByGeometry.get(candidate.geometry);
        if (priorInfo) {
          safeWaterRegionGeometryPartsByGeometry.set(feature.geometry, priorInfo);
          const rebound = candidate.sanitizedGeometry
            ? { ...feature, geometry: candidate.sanitizedGeometry }
            : null;
          sanitizedWaterRegionFeatureByGeometry.set(feature.geometry, { sanitized: rebound });
        }
      }
      const sanitized = sanitizeWaterRegionFeature(feature);
      const partInfo = collectSafeWaterRegionGeometryPartsInfo(feature);
      snapshotBindings.push({ feature, sanitized });
      if (featureId) snapshotEntries.set(featureId, { feature, geometry: feature?.geometry, sanitizedGeometry: sanitized?.geometry });
      if (partInfo.removedCount > 0) {
        if (featureId) changedFeatureIds.push(featureId);
        removedPartCount += partInfo.removedCount;
      }
      if (sanitized) sanitizedFeatures.push(sanitized);
    });
    if (removedPartCount > 0) {
      const uniqueIds = Array.from(new Set(changedFeatureIds)).sort();
      recordRenderPerfMetric("waterSphericalSanitization", 0, {
        removedPartCount,
        featureIds: uniqueIds,
      });
      const warningKey = `${getActiveScenarioId() || ""}:${uniqueIds.join(",")}:${removedPartCount}`;
      if (!waterSphericalSanitizationWarnings.has(warningKey)) {
        waterSphericalSanitizationWarnings.add(warningKey);
        warn(`[map_renderer] Removed ${removedPartCount} D3-unsafe water geometry part(s): ${uniqueIds.join(", ")}`);
      }
    }
    waterSnapshots.remember(source, scenarioId, snapshotBindings, snapshotEntries);
    return sanitizedFeatures;
  }

  return Object.freeze({
    computeProjectedCoordinateBounds,
    computeProjectedGeoBounds,
    prepareProjectedFeatureBoundsChunked,
    computeProjectedFeatureBounds,
    getProjectedFeatureBounds,
    rebuildProjectedBoundsCache,
    clearProjectedBoundsCache,
    resetPublishedBoundsCache,
    recordProjectedBoundsDiagnostic,
    mergeProjectedBounds,
    normalizeGeoObjectForSphericalDiagnostics,
    seedSphericalGeometryArea,
    getSphericalGeometryDiagnostics,
    isSphericalGeometryUnsafe,
    collectPolygonalGeometryParts,
    collectFeatureHitGeometries,
    buildWaterRegionFeatureFromParts,
    collectSafeWaterRegionGeometryPartsInfo,
    collectSafeWaterRegionGeometryParts,
    shouldExcludeWaterHitGeometry,
    sanitizeWaterRegionFeature,
    sanitizeWaterRegionFeatures,
  });
}
