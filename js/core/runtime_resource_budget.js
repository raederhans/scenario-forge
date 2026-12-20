// Shared accounting only. Owners retain/release their own data and decide what
// may be evicted. Numbers are retention estimates, never a browser heap limit.
export const RUNTIME_RESOURCE_SOFT_LIMIT_BYTES = 256 * 1024 * 1024;

export function hasLimitedDeviceMemory(device = globalThis.navigator) {
  const memory = Number(device?.deviceMemory);
  if (Number.isFinite(memory) && memory > 0) return memory <= 4;
  // Some browsers omit memory information. Only use an actual browser's
  // reported core count, never the host CPU running a build or server.
  const cores = Number(device?.hardwareConcurrency);
  return !!device?.userAgent && !device.userAgent.startsWith("Node.js/")
    && Number.isFinite(cores) && cores > 0 && cores <= 4;
}
export const RESOURCE_CATEGORIES = Object.freeze([
  "inFlight", "decodeTransient", "mainChunkPayload", "mainGeometry",
  "workerGeometry", "projectedPaths", "workerSurfaces", "bitmaps", "transport",
  "rasterTiles", "gpuTextures",
]);

export function createRuntimeResourceBudget({ softLimitBytes = RUNTIME_RESOURCE_SOFT_LIMIT_BYTES } = {}) {
  if (!Number.isSafeInteger(softLimitBytes) || softLimitBytes <= 0) {
    throw new TypeError("Resource soft limit must be a positive safe byte count.");
  }
  const reports = new Map();
  const listeners = new Set();
  let peakEstimatedBytes = 0;
  let revision = 0;
  // Admission is queried during rendering. Update the total once per changed
  // report instead of traversing every owner for each candidate surface.
  let estimatedBytes = 0;
  const reportBytes = report => Object.values(report).reduce((sum, bytes) => sum + (bytes ?? 0), 0);
  const notify = () => {
    revision++;
    peakEstimatedBytes = Math.max(peakEstimatedBytes, estimatedBytes);
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* Accounting cannot break owner lifecycles. */ }
    }
  };
  function update(owner, estimates = {}) {
    if (typeof owner !== "symbol") throw new TypeError("Resource owner must be a private Symbol.");
    const next = {};
    for (const [category, bytes] of Object.entries(estimates)) {
      if (!RESOURCE_CATEGORIES.includes(category)
        || (bytes !== null && (!Number.isSafeInteger(bytes) || bytes < 0))) {
        throw new TypeError(`Invalid resource estimate: ${category}`);
      }
      next[category] = bytes;
    }
    const previous = reports.get(owner);
    if (previous && Object.keys(previous).length === Object.keys(next).length
      && Object.keys(next).every((key) => previous[key] === next[key])) return;
    estimatedBytes += reportBytes(next) - (previous ? reportBytes(previous) : 0);
    if (Object.keys(next).length) reports.set(owner, next);
    else reports.delete(owner);
    notify();
  }
  function release(owner) {
    const previous = reports.get(owner);
    if (!previous) return;
    estimatedBytes -= reportBytes(previous);
    reports.delete(owner);
    notify();
  }
  // A path insertion can notify the navigation worker for every single
  // projected feature. Only diagnostics need the full per-category breakdown.
  function isUnderPressure() {
    return estimatedBytes >= softLimitBytes;
  }
  function snapshot() {
    const categories = {};
    const reported = new Set();
    const unknown = new Set();
    for (const report of reports.values()) for (const [category, bytes] of Object.entries(report)) {
      reported.add(category);
      if (bytes === null) unknown.add(category);
      else categories[category] = (categories[category] || 0) + bytes;
    }
    return {
      accounting: "reported-retention-estimates-not-heap",
      estimatedBytes, peakEstimatedBytes, softLimitBytes,
      pressure: isUnderPressure(),
      overBudgetEstimatedBytes: Math.max(0, estimatedBytes - softLimitBytes),
      categories,
      unmeasuredCategories: RESOURCE_CATEGORIES.filter((key) => !reported.has(key) || unknown.has(key)),
      ownerCount: reports.size, revision,
    };
  }
  function admitSpeculative(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new TypeError("Invalid requested resource bytes.");
    const current = estimatedBytes;
    return { admitted: current + bytes <= softLimitBytes,
      reason: current + bytes <= softLimitBytes ? "within-observed-budget" : "shared-resource-pressure",
      estimatedBytes: current, requestedBytes: bytes, softLimitBytes };
  }
  function subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("Resource listener must be callable.");
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  return Object.freeze({ update, release, isUnderPressure, snapshot, admitSpeculative, subscribe });
}

// Each browser page has one module graph. Worker cache estimates are reported
// back by its client rather than pretending separate Worker globals are shared.
export const pageResourceBudget = createRuntimeResourceBudget();
