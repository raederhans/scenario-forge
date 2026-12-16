import { createChunkLoadScheduler, estimateChunkLoadBytes } from "./chunk_load_scheduler.js";
import {
  beginScenarioChunkLoadState,
  completeScenarioChunkLoadState,
  ensureScenarioChunkRuntimeState,
  failScenarioChunkLoadState,
  finishScenarioChunkLoadState,
} from "../state/actions/scenario_chunk_runtime_actions.js";
import { recordScenarioChunkPayloadSourceBytes, touchScenarioChunkPayloadCache, trimScenarioChunkPayloadCache } from "./bundle_cache.js";
import { getScenarioChunkPayloadEvictionIds } from "./bundle_cache_policy.js";
import { decodePoliticalDetailDelta, resolvePoliticalDeltaBase } from "./political_detail_delta.js";
import {
  clearScenarioBundleChunkProtectionState,
  removeScenarioBundleChunkPayloadState,
} from "../state/actions/scenario_activation_actions.js";

const geometrySetByEntry = new WeakMap();

function chunkVersion(meta) {
  // Both encodings carry the same topology. Invalidate when a new manifest
  // reuses a chunk id but points to a different political base.
  const digest = meta.baseSha256 || (meta.dataFormat === "political-topology-v1" && meta.sha256);
  return digest ? (meta.geometrySetId || "") + ":" + digest : meta.geometrySetId || undefined;
}

function ensureScenarioChunkPayloadCache(bundle) {
  if (!bundle || typeof bundle !== "object") return {};
  bundle.chunkPayloadCacheById = bundle.chunkPayloadCacheById && typeof bundle.chunkPayloadCacheById === "object"
    ? bundle.chunkPayloadCacheById : {};
  return bundle.chunkPayloadCacheById;
}

function ensureScenarioChunkPromiseCache(bundle) {
  if (!bundle || typeof bundle !== "object") return {};
  bundle.chunkPayloadPromisesById = bundle.chunkPayloadPromisesById && typeof bundle.chunkPayloadPromisesById === "object"
    ? bundle.chunkPayloadPromisesById : {};
  return bundle.chunkPayloadPromisesById;
}

// Owns bundle caches and in-flight requests; selection and promotion stay in the controller.
export function createScenarioChunkPayloadLoader({ runtimeState, normalizeScenarioId, getScenarioBundleId, loadScenarioChunkFile, loadScheduler = null, onLoadMetric = () => {} }) {
  const chunkRequestsByRequest = new Map();
  const scheduler = loadScheduler || createChunkLoadScheduler({ onMetric: onLoadMetric });
  let activeRequestScenarioId = normalizeScenarioId(String(runtimeState.activeScenarioChunks?.scenarioId || runtimeState.activeScenarioId || ""));

  function activePayloadIds(bundle) {
    return getScenarioBundleId(bundle) === activeRequestScenarioId
      && getScenarioBundleId(bundle) === normalizeScenarioId(String(runtimeState.activeScenarioChunks?.scenarioId || ""))
      ? Object.keys(runtimeState.activeScenarioChunks?.payloadByChunkId || {}) : [];
  }

  async function loadScenarioChunkPayloadEntries(bundle, chunks, options) {
    // Persist the latest selection through prewarm -> apply and load -> promotion.
    // Older concurrent callers own their returned entries and cannot lose them
    // when a newer selection replaces these pins.
    bundle.chunkPayloadProtectedIds = chunks.map((chunk) => String(chunk.id));
    const selected = new Set(bundle.chunkPayloadProtectedIds);
    for (const [request, entry] of chunkRequestsByRequest) {
      if (entry.bundle !== bundle) continue;
      // A delta may still be waiting for its base, outside the scheduler.
      request.priority = selected.has(entry.chunkId) ? 1 : -1;
      scheduler.reprioritize(request, request.priority);
    }
    trimScenarioChunkPayloadCache(bundle, activePayloadIds(bundle));
    let loaded = 0;
    return Promise.all(chunks.map(async (chunk) => {
      const payload = await loadScenarioChunkPayload(bundle, chunk, { priority: 1, ...options });
      loaded += 1;
      options?.onChunkLoaded?.({ chunkId: chunk.id, loaded, total: chunks.length });
      return { chunkId: chunk.id, payload };
    }));
  }

  function resetScenarioChunkRequests(scenarioId) {
    const outgoingScenarioId = String(activeRequestScenarioId
      || normalizeScenarioId(String(runtimeState.activeScenarioChunks?.scenarioId || "")));
    if (outgoingScenarioId && outgoingScenarioId !== scenarioId) {
      const outgoingBundle = runtimeState.scenarioBundleCacheById?.[outgoingScenarioId];
      if (outgoingBundle) {
        clearScenarioBundleChunkProtectionState(runtimeState, outgoingScenarioId);
        for (const chunkId of getScenarioChunkPayloadEvictionIds(outgoingBundle, [], { preferPoliticalBase: true })) {
          removeScenarioBundleChunkPayloadState(runtimeState, outgoingScenarioId, chunkId);
        }
      }
      // The active ID may already be incoming; track every replaced outgoing bundle.
      for (const [request, { bundle, chunkId }] of chunkRequestsByRequest) {
        if (getScenarioBundleId(bundle) !== outgoingScenarioId) continue;
        chunkRequestsByRequest.delete(request);
        const promiseCache = ensureScenarioChunkPromiseCache(bundle);
        if (promiseCache[chunkId] === request.promise) delete promiseCache[chunkId];
        request.controller.abort();
      }
    }
    activeRequestScenarioId = scenarioId;
  }

  async function loadScenarioChunkPayload(bundle, chunkMeta, { d3Client = globalThis.d3, priority = 0 } = {}) {
    const chunkId = String(chunkMeta?.id || "").trim();
    if (!bundle || !chunkId) return null;
    const payloadCache = ensureScenarioChunkPayloadCache(bundle);
    if (payloadCache[chunkId] && geometrySetByEntry.get(payloadCache[chunkId]) !== chunkVersion(chunkMeta)) {
      delete payloadCache[chunkId];
    }
    if (payloadCache[chunkId]) {
      const payload = payloadCache[chunkId];
      recordScenarioChunkPayloadSourceBytes(payload, chunkMeta);
      touchScenarioChunkPayloadCache(bundle, chunkId, activePayloadIds(bundle));
      return payload;
    }
    const promiseCache = ensureScenarioChunkPromiseCache(bundle);
    ensureScenarioChunkRuntimeState(runtimeState);
    if (!activeRequestScenarioId) activeRequestScenarioId = normalizeScenarioId(String(runtimeState.activeScenarioId || ""));
    const generation = Math.max(0, Number(runtimeState.runtimeChunkLoadState?.generation || 0));
    beginScenarioChunkLoadState(runtimeState, chunkId, { expectedLoadStateGeneration: generation });
    if (promiseCache[chunkId]) {
      for (const [request, entry] of chunkRequestsByRequest) {
        // Joining a visible request from speculative prewarm must not demote it.
        // Only a new selection above may explicitly lower obsolete priorities.
        if (entry.bundle !== bundle || entry.chunkId !== chunkId) continue;
        request.priority = Math.max(request.priority, priority);
        scheduler.promote(request, priority);
      }
      try {
        const payload = await promiseCache[chunkId];
        if (geometrySetByEntry.get(payload) !== chunkVersion(chunkMeta)) {
          throw new Error(`Political geometry version changed while loading ${chunkId}.`);
        }
        completeScenarioChunkLoadState(runtimeState, chunkId, { expectedLoadStateGeneration: generation });
        return payload;
      } catch (error) {
        failScenarioChunkLoadState(runtimeState, chunkId,
          String(error?.message || error || "Unknown chunk load error."),
          { expectedLoadStateGeneration: generation });
        throw error;
      } finally {
        finishScenarioChunkLoadState(runtimeState, chunkId, { expectedLoadStateGeneration: generation });
      }
    }
    const request = { controller: new AbortController(), promise: null, priority };
    chunkRequestsByRequest.set(request, { bundle, chunkId });
    let loadStarted = false;
    // Keep cache publication and generation settlement in the fetch continuation,
    // inside admission; the scheduler must not add an observer-visible gap.
    const scheduleLoad = (base) => scheduler.schedule(async () => {
      loadStarted = true;
      try {
        const options = {
          d3Client,
          scenarioId: getScenarioBundleId(bundle),
          resourceLabel: `chunk:${chunkMeta.layer}:${chunkId}`,
          signal: request.controller.signal,
        };
        let result;
        try {
          result = await loadScenarioChunkFile(chunkMeta.url, options, bundle.manifest);
        } catch (error) {
          if (!chunkMeta.fallbackUrl || error?.name === "AbortError") throw error;
          options.signal.throwIfAborted();
          result = await loadScenarioChunkFile(chunkMeta.fallbackUrl, options, bundle.manifest);
        }
        request.controller.signal.throwIfAborted();
        const data = decodePoliticalDetailDelta(result?.payload || null, chunkMeta, base?.payload);
        const payload = { layerKey: chunkMeta.layer, payload: data };
        if (chunkVersion(chunkMeta)) geometrySetByEntry.set(payload, chunkVersion(chunkMeta));
        recordScenarioChunkPayloadSourceBytes(payload, chunkMeta);
        payloadCache[chunkId] = payload;
        completeScenarioChunkLoadState(runtimeState, chunkId, { expectedLoadStateGeneration: generation });
        return payload;
      } catch (error) {
        failScenarioChunkLoadState(runtimeState, chunkId,
          String(error?.message || error || "Unknown chunk load error."),
          { expectedLoadStateGeneration: generation });
        throw error;
      } finally {
        finishScenarioChunkLoadState(runtimeState, chunkId, { expectedLoadStateGeneration: generation });
      }
    }, { key: request, bytes: estimateChunkLoadBytes(chunkMeta), priority: request.priority, speculative: request.priority < 0,
      signal: request.controller.signal });
    // An oversized base must be able to run alone. Resolve it through the same
    // cache before reserving any scheduler bytes or slots for the dependent.
    const loadBase = async () => {
      const meta = resolvePoliticalDeltaBase(bundle, chunkMeta);
      return loadScenarioChunkPayload(bundle, meta, { d3Client, priority });
    };
    const loadPromise = (chunkMeta.deltaBaseId ? loadBase().then(scheduleLoad) : scheduleLoad(null)).catch((error) => {
      // Queued cancellation never enters the operation's try/finally.
      if (!loadStarted) {
        failScenarioChunkLoadState(runtimeState, chunkId,
          String(error?.message || error || "Unknown chunk load error."),
          { expectedLoadStateGeneration: generation });
        finishScenarioChunkLoadState(runtimeState, chunkId, { expectedLoadStateGeneration: generation });
      }
      throw error;
    });
    request.promise = loadPromise;
    promiseCache[chunkId] = loadPromise;
    const clearCachedLoadPromise = () => {
      if (promiseCache[chunkId] === loadPromise) delete promiseCache[chunkId];
      chunkRequestsByRequest.delete(request);
      if (payloadCache[chunkId]) touchScenarioChunkPayloadCache(bundle, chunkId, activePayloadIds(bundle));
    };
    void loadPromise.then(clearCachedLoadPromise, clearCachedLoadPromise);
    return loadPromise;
  }

  return Object.freeze({ loadScenarioChunkPayload, loadScenarioChunkPayloadEntries, resetScenarioChunkRequests, getLoadSchedulerStats: scheduler.getStats });
}
