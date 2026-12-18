export function calculateRenderPassSurfaceLayout({
  width, height, dpr: requestedDpr, overscanRatio, paintOverscanPx, overscanLimitPx = Infinity,
}) {
  const dpr = Math.max(requestedDpr || 1, 1);
  const logicalWidth = Math.max(1, Number(width || 1));
  const logicalHeight = Math.max(1, Number(height || 1));
  const paintOverscan = Math.max(0, Number(paintOverscanPx) || 0);
  // Match each axis to usable painted coverage. Preserve explicit producer
  // margins and round the far edge outward when cropping at fractional DPR.
  const padding = extent => Math.max(paintOverscan, Math.min(overscanLimitPx, Math.ceil(extent * overscanRatio)));
  const offsetX = padding(logicalWidth);
  const offsetY = padding(logicalHeight);
  const paddedWidth = logicalWidth + offsetX * 2;
  const paddedHeight = logicalHeight + offsetY * 2;
  return {
    offsetX,
    offsetY,
    logicalWidth,
    logicalHeight,
    paddedWidth,
    paddedHeight,
    pixelWidth: Math.max(1, offsetX === overscanLimitPx ? Math.ceil(paddedWidth * dpr) : Math.floor(paddedWidth * dpr)),
    pixelHeight: Math.max(1, offsetY === overscanLimitPx ? Math.ceil(paddedHeight * dpr) : Math.floor(paddedHeight * dpr)),
    dpr,
  };
}

// Owns internal surface retention and accounting across visible and export roots.
export function createRenderCacheSurfaceResources({
  initialCache, getValidatedCacheState, renderPassNames, resourceBudget,
  invalidateInteractionComposite, invalidateLastGoodFrame,
}) {
  const surfaceResourceOwner = Symbol("render-cache-surfaces");
  const retainedSurfaceCaches = new Map();
  let surfaceCacheRoot = initialCache;

  function collectSurfaceCanvases(cache, surfaces = new Set()) {
    if (!cache || typeof cache !== "object") return surfaces;
    for (const canvas of Object.values(cache.canvases || {})) if (canvas) surfaces.add(canvas);
    for (const entry of Object.values(cache.contextScenarioLayerCache || {})) if (entry?.canvas) surfaces.add(entry.canvas);
    for (const name of ["lastGoodFrame", "interactionComposite", "compositeBuffer", "borderSnapshot"]) {
      if (cache[name]?.canvas) surfaces.add(cache[name].canvas);
    }
    return surfaces;
  }

  function collectPoliticalPathCaches(cache, pathCaches = new Set()) {
    if (cache?.politicalPathCache instanceof Map) pathCaches.add(cache.politicalPathCache);
    return pathCaches;
  }

  function getProtectedSurfaceCanvases(excludedCache) {
    const surfaces = new Set();
    if (surfaceCacheRoot !== excludedCache) collectSurfaceCanvases(surfaceCacheRoot, surfaces);
    for (const cache of retainedSurfaceCaches.keys()) {
      if (cache !== excludedCache) collectSurfaceCanvases(cache, surfaces);
    }
    return surfaces;
  }

  function getProtectedPoliticalPathCaches(excludedCache) {
    const pathCaches = new Set();
    if (surfaceCacheRoot !== excludedCache) collectPoliticalPathCaches(surfaceCacheRoot, pathCaches);
    for (const cache of retainedSurfaceCaches.keys()) {
      if (cache !== excludedCache) collectPoliticalPathCaches(cache, pathCaches);
    }
    return pathCaches;
  }

  function releaseCanvasBackings(surfaces, protectedSurfaces = new Set()) {
    for (const canvas of surfaces) {
      if (protectedSurfaces.has(canvas)) continue;
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  function releaseCacheSurfaces(cache) {
    if (!cache || typeof cache !== "object" || retainedSurfaceCaches.has(cache)) return false;
    const surfaces = collectSurfaceCanvases(cache);
    releaseCanvasBackings(surfaces, getProtectedSurfaceCanvases(cache));
    const politicalPathCache = cache.politicalPathCache;
    const releasedPoliticalPathCache = politicalPathCache instanceof Map
      && politicalPathCache.size > 0
      && !getProtectedPoliticalPathCaches(cache).has(politicalPathCache);
    if (releasedPoliticalPathCache) politicalPathCache.clear();
    cache.canvases = {};
    cache.contextScenarioLayerCache = {};
    cache.referenceTransform = null;
    cache.referenceTransforms = {};
    cache.fullReferenceTransforms = {};
    cache.signatures = {};
    cache.layouts = {};
    for (const passName of renderPassNames) {
      if (cache.dirty) cache.dirty[passName] = true;
      if (cache.reasons) cache.reasons[passName] = "surface-released";
    }
    for (const name of ["lastGoodFrame", "interactionComposite", "compositeBuffer", "borderSnapshot"]) {
      const entry = cache[name];
      if (!entry || typeof entry !== "object") continue;
      entry.canvas = null;
      entry.layout = null;
      entry.coverage = null;
      entry.referenceTransform = null;
      entry.valid = false;
      entry.signature = "";
      entry.reason = "surface-released";
    }
    return surfaces.size > 0 || releasedPoliticalPathCache;
  }

  function updateSurfaceResourceAccounting() {
    const surfaces = collectSurfaceCanvases(surfaceCacheRoot);
    for (const cache of retainedSurfaceCaches.keys()) collectSurfaceCanvases(cache, surfaces);
    let bytes = 0;
    for (const canvas of surfaces) {
      const width = Number(canvas.width);
      const height = Number(canvas.height);
      if (Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0) {
        bytes += width * height * 4;
      }
    }
    if (bytes > 0) resourceBudget.update(surfaceResourceOwner, { bitmaps: bytes });
    else resourceBudget.release(surfaceResourceOwner);
    return bytes;
  }

  function getRenderPassCacheState() {
    const cache = getValidatedCacheState();
    if (cache !== surfaceCacheRoot) {
      const previous = surfaceCacheRoot;
      surfaceCacheRoot = cache;
      releaseCacheSurfaces(previous);
      updateSurfaceResourceAccounting();
    }
    return cache;
  }

  function syncSurfaceResourceAccounting() {
    getRenderPassCacheState();
    return updateSurfaceResourceAccounting();
  }

  // Export may temporarily replace the current root; retain the visible root
  // until the caller restores it in finally and ends this scope.
  function retainSurfaceCacheForScope(cache) {
    retainedSurfaceCaches.set(cache, (retainedSurfaceCaches.get(cache) || 0) + 1);
    syncSurfaceResourceAccounting();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      getRenderPassCacheState();
      const count = retainedSurfaceCaches.get(cache) || 0;
      if (count > 1) retainedSurfaceCaches.set(cache, count - 1);
      else {
        retainedSurfaceCaches.delete(cache);
        if (cache !== surfaceCacheRoot) releaseCacheSurfaces(cache);
      }
      updateSurfaceResourceAccounting();
    };
  }

  // Only internal cache surfaces are traversed; the returned export canvas is
  // owned by the caller and is not a member of this cache.
  function releaseSurfaceCache(cache) {
    getRenderPassCacheState();
    const changed = releaseCacheSurfaces(cache);
    updateSurfaceResourceAccounting();
    return changed;
  }

  function clearContextScenarioLayerSurfaces(cache) {
    const entries = Object.values(cache.contextScenarioLayerCache || {});
    const surfaces = new Set(entries.map((entry) => entry?.canvas).filter(Boolean));
    cache.contextScenarioLayerCache = {};
    const protectedSurfaces = getProtectedSurfaceCanvases(cache);
    collectSurfaceCanvases(cache, protectedSurfaces);
    releaseCanvasBackings(surfaces, protectedSurfaces);
  }

  function releaseInactivePassSurfaces(activePassNames) {
    const cache = getRenderPassCacheState();
    const active = new Set(activePassNames);
    const releasedSurfaces = new Set();
    let changed = false;
    for (const passName of renderPassNames) {
      if (active.has(passName)) continue;
      for (const field of ["canvases", "referenceTransforms", "fullReferenceTransforms", "signatures", "layouts"]) {
        if (Object.hasOwn(cache[field] || {}, passName)) {
          if (field === "canvases" && cache[field][passName]) releasedSurfaces.add(cache[field][passName]);
          delete cache[field][passName];
          changed = true;
        }
      }
      cache.dirty[passName] = true;
      cache.reasons[passName] = "pass-inactive";
      if (passName === "contextScenario" && Object.keys(cache.contextScenarioLayerCache || {}).length) {
        clearContextScenarioLayerSurfaces(cache);
        changed = true;
      }
    }
    const protectedSurfaces = getProtectedSurfaceCanvases(cache);
    collectSurfaceCanvases(cache, protectedSurfaces);
    releaseCanvasBackings(releasedSurfaces, protectedSurfaces);
    if (changed) {
      invalidateInteractionComposite("pass-inactive");
      invalidateLastGoodFrame("pass-inactive");
    }
    updateSurfaceResourceAccounting();
    return changed;
  }

  const canvasIds = new WeakMap();
  let nextCanvasId = 1;
  let reclaimedBytes = 0;
  let reclaimedCount = 0;
  const auxiliaryNames = ["lastGoodFrame", "interactionComposite", "compositeBuffer", "borderSnapshot"];

  // Caller has successfully presented the replacement GPU scene and invalidated
  // the exact composite replay key. A valid fallback frame remains protected.
  function releaseObsoleteSceneSurfaces({ directPolitical = false } = {}) {
    const cache = getRenderPassCacheState();
    if (retainedSurfaceCaches.size) return 0;
    const candidates = new Set();
    for (const name of auxiliaryNames) {
      const entry = cache[name];
      if (!entry?.canvas || (name !== "compositeBuffer" && entry.valid !== false)) continue;
      candidates.add(entry.canvas);
      entry.canvas = null;
    }
    if (directPolitical && cache.canvases?.political) {
      candidates.add(cache.canvases.political);
      delete cache.canvases.political;
    }
    const protectedSurfaces = getProtectedSurfaceCanvases(cache);
    collectSurfaceCanvases(cache, protectedSurfaces);
    let bytes = 0;
    for (const canvas of candidates) {
      if (protectedSurfaces.has(canvas)) continue;
      bytes += Math.max(0, canvas.width) * Math.max(0, canvas.height) * 4;
      if (canvas.width && canvas.height) reclaimedCount++;
    }
    releaseCanvasBackings(candidates, protectedSurfaces);
    reclaimedBytes += bytes;
    updateSurfaceResourceAccounting();
    return bytes;
  }

  function getSurfaceDiagnostics() {
    const cache = getRenderPassCacheState();
    const rows = new Map();
    function add(canvas, role, valid, retained) {
      if (!canvas) return;
      if (!canvasIds.has(canvas)) canvasIds.set(canvas, nextCanvasId++);
      let row = rows.get(canvas);
      if (!row) {
        row = { id: canvasIds.get(canvas), width: canvas.width, height: canvas.height,
          estimatedBytes: canvas.width * canvas.height * 4, references: [] };
        rows.set(canvas, row);
      }
      row.references.push({ role, valid, retained });
    }
    for (const root of new Set([cache, ...retainedSurfaceCaches.keys()])) {
      const retained = retainedSurfaceCaches.has(root);
      for (const [name, canvas] of Object.entries(root?.canvases || {})) add(canvas, `pass:${name}`, !root.dirty?.[name], retained);
      for (const [name, entry] of Object.entries(root?.contextScenarioLayerCache || {})) add(entry?.canvas, `scenario:${name}`, !!entry?.signature, retained);
      for (const name of auxiliaryNames) add(root?.[name]?.canvas, name, root?.[name]?.valid ?? null, retained);
    }
    return { estimateKind: "rgba-backing-dimensions-not-heap", reclaimedBytes, reclaimedCount,
      retainedScopes: [...retainedSurfaceCaches.values()].reduce((a, b) => a + b, 0), surfaces: [...rows.values()] };
  }

  function getContextScenarioLayerCacheEntry(layerName) {
    const cache = getRenderPassCacheState();
    const resolvedLayerName = String(layerName || "default").trim() || "default";
    const existing = cache.contextScenarioLayerCache?.[resolvedLayerName];
    if (existing && typeof existing === "object") {
      return existing;
    }
    const next = {
      canvas: null,
      signature: "",
      referenceTransform: null,
      renderedCount: 0,
    };
    cache.contextScenarioLayerCache[resolvedLayerName] = next;
    return next;
  }

  function clearContextScenarioLayerIdentity(entry) {
    entry.signature = "";
    entry.referenceTransform = null;
    entry.renderedCount = 0;
  }

  return Object.freeze({
    getRenderPassCacheState, syncSurfaceResourceAccounting, retainSurfaceCacheForScope,
    releaseSurfaceCache, releaseInactivePassSurfaces, clearContextScenarioLayerSurfaces,
    releaseObsoleteSceneSurfaces, getSurfaceDiagnostics,
    getContextScenarioLayerCacheEntry, clearContextScenarioLayerIdentity,
  });
}
