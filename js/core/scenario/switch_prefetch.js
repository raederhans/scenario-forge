import { preferredPoliticalDelivery } from "./political_delivery.js";

// Only one pending dropdown choice. Keep speculative work out of the active
// scenario's scheduler, generation counters, undo state and bundle LRU.
export function createSwitchPrefetch({ loadManifest, loadChunk, now = Date.now }) {
  const jobs = new WeakMap();
  let pending;
  function discard() {
    clearTimeout(pending?.expiry);
    pending?.controller.abort();
    pending = null;
  }
  function start(manifest, controller, d3Client) {
    if (!manifest?.detail_chunk_manifest_url || jobs.has(manifest)) return;
    const scenarioId = manifest.scenario_id;
    const job = new Map();
    jobs.set(manifest, job);
    const warm = (url, resourceLabel) => {
      const promise = loadChunk(url, { d3Client, scenarioId, resourceLabel, signal: controller.signal })
        .catch(() => null);
      job.set(url, promise);
      return promise;
    };
    void warm(manifest.detail_chunk_manifest_url, "detail_chunk_manifest").then(result => {
      const registry = result?.payload;
      if (controller.signal.aborted || registry?.scenario_id !== scenarioId || !Array.isArray(registry.chunks)) return;
      // Only the single global political base, never detail, deltas or optional layers.
      for (const chunk of registry.chunks) {
        if (chunk?.layer !== "political" || chunk.lod !== "coarse" || chunk.global_coverage !== true) continue;
        const base = preferredPoliticalDelivery(chunk) || chunk;
        if (!base.url || !(base.byte_size > 0 && base.byte_size <= 6 * 1024 * 1024)) continue;
        warm(base.url, "chunk:political:" + chunk.id);
        break;
      }
    });
  }
  function prepare(scenarioId, url, d3Client) {
    discard();
    if (!url || !scenarioId || !d3Client?.json) return;
    const controller = new AbortController();
    const choice = { scenarioId, url, controller, d3Client, time: now() };
    pending = choice;
    choice.expiry = setTimeout(() => { if (pending === choice) discard(); }, 30000);
    choice.expiry.unref?.();
    choice.promise = loadManifest(d3Client, url, { scenarioId, resourceLabel: "manifest", signal: controller.signal })
      .then(result => {
        if (result?.payload?.scenario_id !== scenarioId || controller.signal.aborted) return null;
        start(result.payload, controller, d3Client);
        return result;
      }).catch(() => null);
  }
  function take(scenarioId, url, client) {
    const choice = pending;
    if (!choice || choice.scenarioId !== scenarioId || choice.url !== url || client !== choice.d3Client) return null;
    if (now() - choice.time > 30000) { discard(); return null; }
    clearTimeout(choice.expiry);
    pending = null;
    return choice.promise;
  }
  function read(manifest, url, options) {
    const job = jobs.get(manifest);
    const hit = job?.get(url);
    if (!hit) return loadChunk(url, options);
    job.delete(url);
    return hit.then(result => {
      options.signal?.throwIfAborted?.();
      return result?.payload ? result : loadChunk(url, options);
    });
  }
  return { prepare, take, read, discard, start };
}
