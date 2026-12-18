import { createGeometryRasterWorkerClient } from "../geometry_raster_worker_client.js";
import { getPoliticalDisplayModeSignature } from "../political_display_mode.js";
import { getThematicWgiSignature } from "../thematic/thematic_wgi_view_model.js";
import { packGeometryCooperatively } from "../cooperative_geometry_transport.js";
import { getScenarioRegion, hidesRegionalBackdrop } from "../scenario/scenario_region.js";
import { projectGeoBounds } from "./regional_camera.js";
import { getRegionalBackdrop } from "./regional_backdrop.js";
import { createNavigationFrameOwner } from "./navigation_frame_owner.js";
import { getObjectIdentityToken } from "./object_identity.js";
import { getProjectionGeometryGeneration } from "./projection_geometry_identity.js";
import { isScenarioPoliticalBaseChunk } from "../scenario_chunk_manager.js";
import { pageResourceBudget } from "../runtime_resource_budget.js";
import { yieldToBackground } from "../background_yield.js";

// Navigation owns a small, whole-scene raster. Viewport chunk promotion is not
// a paint edit, and must not discard the only frame that covers a fast pan.
export function createNavigationSceneOwner(state, { surface, helpers: h, createFrameOwner = createNavigationFrameOwner,
  createWorkerClient = createGeometryRasterWorkerClient,
  createCanvas = () => document.createElement("canvas"),
  resourceBudget = pageResourceBudget,
  yieldTask = yieldToBackground,
}) {
  let paintRevision = null;
  let paintSignature = "";
  let paintVersion = 0;
  let disposed = false;
  let workerLease = null;
  let waterRasterFeatures = new WeakMap();
  const sphereFeature = { type: "Feature", geometry: { type: "Sphere" } };
  const workerStoreKey = () => JSON.stringify([state.activeScenarioId, state.sceneGeneration]);

  function releaseWorker(lease = workerLease, reason = "clear") {
    if (!lease || lease.released) return;
    lease.released = true;
    if (workerLease === lease) workerLease = null;
    lease.unsubscribe?.();
    try {
      h.recordMetric("navigationWorkerRelease", 0, {
        reason: lease.releaseReason || reason, retainedBytes: lease.retainedBytes,
        sharedResources: resourceBudget.snapshot(),
      });
    } catch { /* Diagnostics must not prevent releasing retained resources. */ }
    lease.client.dispose();
  }

  const underPressure = () => resourceBudget.isUnderPressure?.() ?? resourceBudget.snapshot().pressure;

  function reconcileWorker() {
    if (workerLease && (workerLease.sceneKey !== workerStoreKey()
      || (!workerLease.busy && underPressure()))) {
      releaseWorker(workerLease, workerLease.sceneKey !== workerStoreKey() ? "scene" : "pressure");
    }
  }

  function acquireWorker() {
    reconcileWorker();
    if (!workerLease) {
      let lease;
      const client = createWorkerClient({ packGeometry: packGeometryCooperatively, resourceBudget,
        onMetric: (name, duration, details) => {
          if (name === "geometryWorkerRoundTrip" && lease) {
            lease.retainedBytes = Number(details.cacheBudget?.geometry?.estimatedBytes || 0)
              + Number(details.cacheBudget?.paths?.estimatedBytes || 0) + lease.surfaceBytes;
          }
          h.recordMetric(`navigation${name[0].toUpperCase()}${name.slice(1)}`, duration, details);
        } });
      lease = { client, sceneKey: workerStoreKey(), busy: false, released: false,
        retainedBytes: 0, surfaceBytes: 0 };
      workerLease = lease;
      lease.unsubscribe = resourceBudget.subscribe(() => {
        if (!lease.busy && underPressure()) releaseWorker(lease, "pressure");
      });
    }
    return workerLease;
  }

  function waterRasterFeature(feature) {
    const geometries = h.collectSafeWaterRegionGeometryParts(feature)
      .map((part) => part.type === "Feature" ? part.geometry : part);
    const cached = waterRasterFeatures.get(feature);
    if (cached && geometries.length === cached.geometry.geometries.length
      && geometries.every((geometry, index) => geometry === cached.geometry.geometries[index])) return cached;
    const result = { type: "Feature", geometry: { type: "GeometryCollection", geometries } };
    waterRasterFeatures.set(feature, result);
    return result;
  }
  let detailedFrame = null;
  const detailOwner = Symbol("navigation-base-detail");
  const maxDetailBytes = 32 * 1024 * 1024;
  function clearDetail() {
    if (detailedFrame) { detailedFrame.source.width = 0; detailedFrame.source.height = 0; }
    detailedFrame = null;
    resourceBudget.release(detailOwner);
  }
  let requestedIdentity = "";
  let sourceRequest = null;
  let sourcePayloads = null;
  let failedSourceIdentity = "";
  let prewarmedSourceIdentity = "";
  const frame = createFrameOwner({ getIdentity, resourceBudget,
    shouldPause: () => state.renderPhase === "interacting" || state.renderPhase === "settling",
    recordMetric(name, duration, details) {
      if (name === "navigationFramePrepare" || name === "navigationFrameCancel") requestedIdentity = "";
      if (name === "navigationFrameCancel" && details.reason === "identity") queueMicrotask(prepare);
      h.recordMetric(name, duration, details);
    },
  });

  function getSourceIdentity() {
    const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
    return JSON.stringify([state.activeScenarioId, state.sceneGeneration,
      getObjectIdentityToken(bundle), getObjectIdentityToken(bundle?.chunkRegistry)]);
  }

  function discardStaleSources() {
    if (sourcePayloads && sourcePayloads.identity !== getSourceIdentity()) sourcePayloads = null;
  }

  function prewarm() {
    if (disposed) return;
    reconcileWorker();
    discardStaleSources();
    const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
    if (getScenarioRegion(state.activeScenarioManifest)) {
      prewarmedSourceIdentity = getSourceIdentity();
      prepare();
      return;
    }
    if (!bundle) return;
    prewarmedSourceIdentity = getSourceIdentity();
    const layers = ["political", "water", "scenario_atlantropa"]
      .filter((layer) => !bundle.chunkRegistry || getWholeLayerBases(layer).length);
    if (layers.length && !frame.isReady()) requestMissingSources(prewarmedSourceIdentity, layers);
  }

  function getWholeLayerBases(layer) {
    const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
    return (bundle?.chunkRegistry?.byLayer?.[layer] || []).filter((chunk) => (
      chunk.globalCoverage === true && chunk.lod === "coarse"
    ));
  }

  function getWholeLayerPayloads(layer) {
    const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
    const bases = getWholeLayerBases(layer);
    const prepared = sourcePayloads?.identity === getSourceIdentity() ? sourcePayloads.layers?.[layer] : null;
    return bases.length ? bases.map(({ id }, index) => bundle.chunkPayloadCacheById?.[id]?.payload
      || state.activeScenarioChunks?.payloadByChunkId?.[id] || prepared?.[index] || null) : null;
  }

  function requestMissingSources(identity, layers) {
    if (typeof h.ensureNavigationSources !== "function" || sourceRequest?.identity === identity
      || failedSourceIdentity === identity) return;
    const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
    const request = { identity, startedAt: Date.now(), bundle, registry: bundle?.chunkRegistry,
      scenarioId: state.activeScenarioId, sceneGeneration: state.sceneGeneration };
    sourceRequest = request;
    Promise.resolve().then(() => h.ensureNavigationSources(layers)).then((payloads) => {
      if (sourceRequest !== request || state.activeScenarioId !== request.scenarioId
        || state.sceneGeneration !== request.sceneGeneration
        || state.scenarioBundleCacheById?.[state.activeScenarioId] !== request.bundle
        || (request.registry && request.registry !== request.bundle?.chunkRegistry)) return;
      // Registry discovery is the one allowed source-identity transition.
      const completedIdentity = getSourceIdentity();
      if (prewarmedSourceIdentity === identity) prewarmedSourceIdentity = completedIdentity;
      const complete = layers.every((layer) => Array.isArray(payloads?.[layer])
        && payloads[layer].length === getWholeLayerBases(layer).length
        && payloads[layer].every((payload) => Array.isArray(payload?.features)));
      if (!complete) throw new Error("Incomplete global navigation sources");
      h.recordMetric("navigationSourceLoad", Date.now() - request.startedAt, { layers });
      // Retain this complete source set until a raster job captures it. Early
      // prefetch may finish while scenario apply still blocks preparation.
      sourcePayloads = { identity: completedIdentity, layers: payloads };
      prepare();
    }).catch((error) => {
      if (sourceRequest !== request || getSourceIdentity() !== identity) return;
      failedSourceIdentity = identity;
      h.recordMetric("navigationSourceLoadFailed", 0, { message: String(error?.message || error) });
    }).finally(() => {
      if (sourceRequest === request) sourceRequest = null;
    });
  }

  function getWholeLayerIdentity(layer, fallback) {
    const bases = getWholeLayerBases(layer);
    // Completed pixels outlive decoded-payload cache eviction. Immutable chunk
    // descriptors identify their content; viewport residency does not.
    return bases.length ? bases.map(({ id, sha256, url }) => [id, sha256, url]) : getObjectIdentityToken(fallback);
  }

  function getIdentity() {
    if (paintRevision !== state.colorRevision) {
      // Color revisions can also advance during viewport chunk promotion.
      // Compare once per revision, then send only a compact version through
      // frame checks and worker messages, including during long gestures.
      const signature = JSON.stringify([state.visualOverrides, state.sovereignBaseColors]);
      if (paintSignature !== signature) {
        paintSignature = signature;
        paintVersion++;
      }
      paintRevision = state.colorRevision;
    }
    return JSON.stringify([
      state.activeScenarioId, state.sceneGeneration,
      state.activeScenarioManifest?.region?.backdrop, state.activeScenarioManifest?.region?.backdrop_fill,
      getProjectionGeometryGeneration(surface.getProjection()),
      getObjectIdentityToken(state.topologyPrimary || state.topology),
      getObjectIdentityToken(state.topologyDetail), getObjectIdentityToken(state.ruCityOverrides),
      getObjectIdentityToken(state.scenarioBundleCacheById?.[state.activeScenarioId]?.chunkRegistry),
      getObjectIdentityToken(state.scenarioRuntimeTopologyData || state.runtimePoliticalTopology),
      getObjectIdentityToken(state.scenarioBaselineOwnersByFeatureId),
      state.sovereigntyRevision, state.scenarioShellOverlayRevision, state.mapSemanticMode,
      paintVersion, state.strategicChoroplethMetric,
      getThematicWgiSignature(state),
      getPoliticalDisplayModeSignature(state),
      getObjectIdentityToken(state.scenarioStrategicValuesData),
      getWholeLayerIdentity("water", state.scenarioWaterRegionsData),
      getObjectIdentityToken(state.waterRegionsData),
      getObjectIdentityToken(state.contextLayerExternalDataByName?.lakes),
      getWholeLayerIdentity("scenario_atlantropa", state.scenarioAtlantropaData),
      getWholeLayerBases("scenario_atlantropa").length ? 0 : state.scenarioAtlantropaRevision,
      state.showWaterRegions, state.showOpenOceanRegions, state.showScenarioAtlantropa,
      state.waterRegionOverrides, state.styleConfig,
      Object.keys(state).filter(key => key.startsWith("show") && typeof state[key] === "boolean")
        .map(key => [key, state[key]]),
    ]);
  }

  function getWholeSceneLand(region) {
    if (region) return state.landDataFull?.features;
    const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
    const bases = (bundle?.chunkRegistry?.byLayer?.political || []).filter(isScenarioPoliticalBaseChunk);
    if (bases.length) {
      const payloads = getWholeLayerPayloads("political");
      // Never mistake a viewport selection or a partially loaded base for a world.
      return payloads.every((payload) => Array.isArray(payload?.features))
        ? payloads.flatMap((payload) => payload.features) : null;
    }
    if (state.activeScenarioId && state.scenarioPoliticalChunkData?.globalCoverage !== true) return null;
    return (state.landDataFull || state.landData)?.features || null;
  }

  function prepare() {
    if (disposed) return;
    reconcileWorker();
    discardStaleSources();
    if (state.bootBlocking || (state.scenarioApplyInFlight
      && prewarmedSourceIdentity !== getSourceIdentity())) return;
    const identity = getIdentity();
    if (frame.isReady()) { sourcePayloads = null; return; }
    if (requestedIdentity === identity) return;
    const projection = surface.getProjection();
    const region = getScenarioRegion(state.activeScenarioManifest);
    const land = getWholeSceneLand(region);
    if (!projection || !globalThis.d3?.geoPath) return;
    const waterPayloads = getWholeLayerPayloads("water");
    const atlantropaPayloads = getWholeLayerPayloads("scenario_atlantropa");
    const missingLayers = [
      ...(!land?.length && getWholeLayerBases("political").length ? ["political"] : []),
      ...(waterPayloads?.some((payload) => !Array.isArray(payload?.features)) ? ["water"] : []),
      ...(atlantropaPayloads?.some((payload) => !Array.isArray(payload?.features)) ? ["scenario_atlantropa"] : []),
    ];
    if (missingLayers.length) {
      // Hold one complete input set across cache eviction while the missing
      // layers load; alternating independent loads could evict each other.
      requestMissingSources(getSourceIdentity(), ["political", "water", "scenario_atlantropa"]
        .filter((layer) => getWholeLayerBases(layer).length));
      return;
    }
    if (!land?.length) return;
    const path = globalThis.d3.geoPath(projection);
    path.digits?.(6);
    const bounds = region ? projectGeoBounds(projection, region.bounds) : path.bounds({ type: "Sphere" });
    const backdrop = region && getRegionalBackdrop(state);
    const atlantropa = h.getEffectiveAtlantropaFeatures(atlantropaPayloads?.flatMap((payload) => payload.features));
    function fillGeometry(context, geometries) {
      if (globalThis.Path2D) {
        // Batched native parsing avoids tens of thousands of JS-to-native path
        // calls for coastlines with many holes. This path instance is private.
        const combined = new globalThis.Path2D();
        path.context(null);
        for (const geometry of geometries) {
          const text = path(geometry);
          if (text) combined.addPath(new globalThis.Path2D(text));
        }
        context.fill(combined);
      } else {
        context.beginPath();
        for (const geometry of geometries) path.context(context)(geometry);
        context.fill();
      }
    }
    const landEntry = (feature) => {
      const id = h.getFeatureId(feature);
      if (!feature?.geometry
        || h.isBaseGeographyScenarioFeature(feature) || h.shouldExcludePoliticalVisualFeature(feature, id)) return;
      return { feature, fillColor: h.getResolvedFeatureColor(feature, id) || h.landFill, alpha: 1 };
    };
    const drawLand = (context, feature) => {
      const entry = landEntry(feature);
      if (!entry) return;
      const id = h.getFeatureId(feature);
      context.globalAlpha = entry.alpha;
      context.fillStyle = entry.fillColor;
      const cached = h.getCachedLandPath?.(feature, id);
      if (cached) { context.fill(cached); return; }
      fillGeometry(context, [feature]);
    };
    const sharedLakeIds = new Set((state.contextLayerExternalDataByName?.lakes?.features || []).map(h.getFeatureId));
    const water = h.getEffectiveWaterRegionFeatures(atlantropa, waterPayloads?.flatMap((payload) => payload.features)).filter((feature) => (
      (state.showWaterRegions || sharedLakeIds.has(h.getFeatureId(feature))) && h.isWaterRegionRenderable(feature)
    ));
    const layers = [
      { items: [{ type: "Sphere" }],
        rasterEntry: () => ({ feature: sphereFeature, fillColor: h.getOceanBaseFillColor(), alpha: 1 }),
        drawItem(context, sphere) {
          context.fillStyle = h.getOceanBaseFillColor();
          context.beginPath();
          path.context(context)(sphere);
          context.fill();
        } },
      ...(backdrop?.collection ? [{
        items: backdrop.collection.features || [backdrop.collection],
        rasterEntry: (feature) => ({ feature, fillColor: backdrop.fill, alpha: 1 }),
        drawItem(context, feature) {
          context.fillStyle = backdrop.fill;
          fillGeometry(context, [feature]);
        },
      }] : []),
      { items: land, drawItem: drawLand },
      { items: [...atlantropa.land, ...atlantropa.shoal, ...atlantropa.relief], drawItem: drawLand },
      { items: water, rasterEntry(feature) {
        const alpha = h.getWaterRegionDefaultStyle(feature).opacity;
        if (alpha > 0) return { feature: waterRasterFeature(feature),
          fillColor: h.getWaterRegionColor(h.getFeatureId(feature), feature), alpha };
      }, drawItem(context, feature) {
        const opacity = h.getWaterRegionDefaultStyle(feature).opacity;
        if (!(opacity > 0)) return;
        context.globalAlpha = opacity;
        context.fillStyle = h.getWaterRegionColor(h.getFeatureId(feature), feature);
        const parts = h.collectSafeWaterRegionGeometryParts(feature);
        const cached = h.getCachedWaterPath?.(feature, parts);
        if (cached) { context.fill(cached); return; }
        fillGeometry(context, parts);
      } },
    ];
    const projectionOptions = { factory: "geoEqualEarth", pointRadius: 4.5 };
    for (const key of ["scale", "translate", "center", "rotate", "angle", "reflectX", "reflectY", "precision", "clipAngle", "clipExtent"]) {
      if (typeof projection[key] === "function") projectionOptions[key] = projection[key]();
    }
    const renderRaster = async ({ width, height, bounds: rasterBounds, signal }) => {
      if (disposed || signal.aborted || getIdentity() !== identity) return null;
      const lease = acquireWorker();
      const worker = lease.client;
      if (!worker.available()) { releaseWorker(lease, "unavailable"); return null; }
      lease.busy = true;
      let result = null;
      const onAbort = () => releaseWorker(lease, "cancel");
      signal.addEventListener("abort", onAbort, { once: true });
      const startedAt = performance.now();
      const entries = [];
      let sliceStartedAt = startedAt;
      try {
        // Yield before collecting/packing so initiating a frame never projects
        // geometry or traverses the full scene on a pointer event's stack.
        await yieldTask();
        for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
          const items = layers[layerIndex].items;
          for (let index = 0; index < items.length; index++) {
            if (signal.aborted) return null;
            const item = items[index];
            const entry = (layers[layerIndex].rasterEntry || landEntry)(item);
            if (entry) entries.push({ ...entry, id: `${layerIndex}:${index}` });
            if (performance.now() - sliceStartedAt >= 4) {
              await yieldTask();
              if (signal.aborted || getIdentity() !== identity) return null;
              sliceStartedAt = performance.now();
            }
          }
        }
        h.recordMetric("navigationEntryPrepare", performance.now() - startedAt, { entries: entries.length });
        if (signal.aborted || getIdentity() !== identity) return null;
        const [[minX, minY], [maxX, maxY]] = rasterBounds;
        const k = width / (maxX - minX), scaleY = height / (maxY - minY);
        const sharedBudget = resourceBudget.snapshot();
        lease.surfaceBytes = width * height * 4;
        // Current job's destination bitmap is already reported by frame owner.
        // Replace only this lease's old worker reports; other owners' retained
        // geometry is never counted as reclaimable navigation capacity. Keep
        // half that capacity free for editing and frame replacement transients.
        const navigationRetentionBudgetBytes = Math.max(0, Math.floor((sharedBudget.softLimitBytes
          - sharedBudget.estimatedBytes + lease.retainedBytes - lease.surfaceBytes) / 2));
        result = await worker.request({ kind: "navigation", identity, sceneKey: lease.sceneKey,
          projectionKey: String(getProjectionGeometryGeneration(projection)), projectionOptions,
          entries, width, height, dpr: 1, navigationRetentionBudgetBytes,
          transform: { x: -minX * k, y: -minY * scaleY, k, scaleY } }, { signal });
        return result;
      } finally {
        signal.removeEventListener("abort", onAbort);
        lease.busy = false;
        if (!result?.bitmap || signal.aborted || disposed || lease.sceneKey !== workerStoreKey()
          || !worker.available() || underPressure()) {
          const reason = disposed ? "dispose" : signal.aborted ? "cancel"
            : lease.sceneKey !== workerStoreKey() ? "scene" : !result?.bitmap ? "failure"
              : !worker.available() ? "unavailable" : "pressure";
          releaseWorker(lease, reason);
        }
      }
    };
    const backgroundColor = hidesRegionalBackdrop(state.activeScenarioManifest) ? h.getOceanBaseFillColor() : "transparent";
    if (frame.prepare({ bounds, layers, renderRaster, backgroundColor }) !== false) {
      requestedIdentity = identity;
      sourcePayloads = null;
    }
  }

  function captureDetail(source, transform, dpr, { completeExact = false, drawBase = null } = {}) {
    if (disposed) return false;
    // Source supplies dimensions only. Copying the visible screenshot would
    // bake text into both the detail and the whole-world navigation raster.
    if (!completeExact || typeof drawBase !== "function" || !(transform?.k > 0) || !(dpr > 0)) return false;
    const bytes = Number(source?.width) * Number(source?.height) * 4;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return false;
    // Detail is optional. Keep the small whole-world fallback preparing even
    // when the shared budget cannot admit an extra full-resolution viewport.
    const old = detailedFrame?.source;
    const reuse = old && old.width === source.width && old.height === source.height;
    if (!reuse) clearDetail();
    if (bytes > maxDetailBytes || !resourceBudget.admitSpeculative(reuse ? 0 : bytes).admitted) {
      if (reuse) clearDetail();
      prepare();
      return false;
    }
    const canvas = reuse ? old : createCanvas();
    detailedFrame = null;
    if (!reuse) {
      canvas.width = source.width;
      canvas.height = source.height;
      resourceBudget.update(detailOwner, { bitmaps: bytes });
    }
    let complete = false;
    try {
      const context = canvas.getContext("2d");
      if (!context) return false;
      if (reuse) {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
      }
      complete = drawBase(context) === true;
      if (!complete) return false;
    } finally {
      if (!complete) {
        canvas.width = 0;
        canvas.height = 0;
        resourceBudget.release(detailOwner);
      }
    }
    detailedFrame = { source: canvas, transform: { x: transform.x, y: transform.y, k: transform.k }, dpr,
      identity: getIdentity(), detailIdentity: h.getDetailIdentity?.(transform) };
    // A global raster must not inherit viewport-only context layers; the
    // cooperative world renderer remains its one consistent source.
    prepare();
    return true;
  }

  function draw(transform) {
    if (disposed) return false;
    reconcileWorker();
    if (detailedFrame && (detailedFrame.identity !== getIdentity()
      || h.getDetailIdentity && detailedFrame.detailIdentity !== h.getDetailIdentity(detailedFrame.transform))) clearDetail();
    const detail = detailedFrame;
    const gesture = state.renderPhase === "interacting" || state.renderPhase === "settling";
    const canDrawLabels = !h.canDrawLabels || h.canDrawLabels(transform);
    if (!gesture && !canDrawLabels) return false;
    const drawn = frame.draw(surface.getContext(), transform, state.dpr || 1, {
      detailSource: detail?.source,
      detailTransform: detail?.transform,
      detailDpr: detail?.dpr,
      renderPhase: state.renderPhase,
    });
    if (!drawn) return false;
    if (!canDrawLabels) return true;
    const labelsDrawn = h.drawLabels ? h.drawLabels(transform) : true;
    return gesture || labelsDrawn;
  }

  function clear() {
    const lease = workerLease;
    if (lease) lease.releaseReason = disposed ? "dispose" : "clear";
    frame.clear(); releaseWorker(lease, disposed ? "dispose" : "clear"); requestedIdentity = ""; clearDetail();
    paintRevision = null;
    paintSignature = "";
    waterRasterFeatures = new WeakMap();
    sourceRequest = null; sourcePayloads = null; failedSourceIdentity = ""; prewarmedSourceIdentity = "";
  }
  return Object.freeze({ prepare, prewarm, draw, captureDetail, isReady: frame.isReady,
    clear, dispose() { disposed = true; clear(); } });
}
