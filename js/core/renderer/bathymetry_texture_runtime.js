import { resolveDataUrl } from "../data_base_url.js";
import { yieldToBackground } from "../background_yield.js";
import { createProjectionInverseParams, decodeBathymetryDepth, invertProjectedPoint } from './bathymetry_texture_math.js';
import { buildBathymetryColorRamp, depthToToneIndex } from './bathymetry_texture_palette.js';
import { createBathymetryTextureSource } from './bathymetry_texture_source.js';
import { createBathymetryTextureRenderer, estimateGeographicBounds } from './bathymetry_texture_renderer.js';

const LOAD_RETRY_COOLDOWN_MS = 10_000;
const CPU_SLICE_MS = 8;

export function createBathymetryTextureRuntime({
  globalManifestUrl, fetchJson, loadImageBitmap, createCanvas,
  getProjection, getProjectionGeneration, onAssetsChanged = () => {}, now = Date.now,
  onCpuSurfaceReady = () => {}, yieldControl = yieldToBackground,
  createRenderer = createBathymetryTextureRenderer, maxCachedTiles = 64,
}) {
  const slot = () => ({ value: null, pending: null, error: null, retryAt: 0 });
  const global = slot();
  let scenario = slot(), scenarioUrl = null, renderer = null, disposed = false;
  let status = 'off', projectionGeneration, projectionParams, rampKey, ramp;
  let tileBatch = null;
  // The screen and each export may need different detail tiles. Associate
  // readiness with the actual background pass without retaining old canvases.
  const missingDetail = new WeakSet();
  function markDetail(canvas, pending) {
    if (pending) missingDetail.add(canvas);
    else missingDetail.delete(canvas);
  }
  let gpuReadyTimer = null;
  let lastOutput = null;
  let cpuSurface = null;
  let toneSurface = null, toneRevision = 0;

  const matrixOf = (transform) => ({ a: transform.a, b: transform.b, c: transform.c, d: transform.d, e: transform.e, f: transform.f });
  // now · last⁻¹: maps pixels of the previous output onto the current canvas transform.
  function deltaTransform(now, last) {
    const det = last.a * last.d - last.b * last.c;
    if (!det) return null;
    const inv = { a: last.d / det, b: -last.b / det, c: -last.c / det, d: last.a / det,
      e: (last.c * last.f - last.d * last.e) / det, f: (last.b * last.e - last.a * last.f) / det };
    return {
      a: now.a * inv.a + now.c * inv.b, b: now.b * inv.a + now.d * inv.b,
      c: now.a * inv.c + now.c * inv.d, d: now.b * inv.c + now.d * inv.d,
      e: now.a * inv.e + now.c * inv.f + now.e, f: now.b * inv.e + now.d * inv.f + now.f,
    };
  }

  function getState() {
    const failedSources = [global.error && 'global', scenario.error && 'scenario'].filter(Boolean);
    const loadedTileCount = global.value?.getLoadedTiles().size || 0;
    return {
      status, backend: null, detail: false, missingTileCount: 0, coveredBounds: null,
      error: global.error || scenario.error,
      activeBathymetrySource: global.value ? (scenario.value ? 'merged' : 'global') : 'none',
      globalVisibleCount: status === 'ready' ? 1 : 0,
      scenarioVisibleCount: status === 'ready' && scenario.value ? 1 : 0,
      loadedTileCount,
      load: {
        status: failedSources.length ? (global.value ? 'partial' : 'error')
          : global.pending || scenario.pending ? 'loading' : global.value ? 'ready' : 'off',
        failedSources, loadedTileCount,
      },
    };
  }

  function updateStatus() {
    // A missing scenario overlay degrades to global depth instead of hiding it.
    status = global.error ? 'error'
      : global.pending || scenario.pending ? 'loading'
        : global.value ? 'ready' : 'off';
  }

  function load(target, loader, release, isCurrent) {
    if (target.value || target.pending || now() < target.retryAt) return;
    target.error = null;
    target.pending = Promise.resolve().then(loader).then((value) => {
      if (disposed || !isCurrent()) release(value);
      else target.value = value;
    }, (error) => {
      if (disposed || !isCurrent()) return;
      target.error = error instanceof Error ? error.message : String(error);
      target.retryAt = now() + LOAD_RETRY_COOLDOWN_MS;
    }).finally(() => {
      target.pending = null;
      if (disposed || !isCurrent()) return;
      updateStatus();
      onAssetsChanged('bathymetry-loaded');
    });
  }

  function releaseSource(source) {
    source.getOverview()?.close?.();
    for (const bitmap of source.getLoadedTiles().values()) bitmap.close?.();
  }

  function ensure() {
    if (disposed) return Promise.resolve(getState());
    if (!renderer) {
      renderer = createRenderer({ createCanvas });
      renderer.prewarm();
    }
    load(global, async () => {
      const source = createBathymetryTextureSource({
        manifestUrl: globalManifestUrl, fetchJson, now, maxCachedTiles,
        loadImageBitmap: async (url) => {
          if (disposed) throw new Error('Bathymetry runtime disposed');
          const bitmap = await loadImageBitmap(url);
          if (disposed) {
            bitmap.close?.();
            throw new Error('Bathymetry runtime disposed');
          }
          return bitmap;
        },
      });
      await source.load();
      return source;
    }, releaseSource, () => true);
    if (scenarioUrl) {
      const target = scenario, url = scenarioUrl;
      load(target, async () => {
        const manifest = await fetchJson(resolveDataUrl(url));
        const bitmap = await loadImageBitmap(manifest.overlay.url);
        return { bitmap, bounds: manifest.bounds };
      }, (overlay) => overlay.bitmap.close?.(), () => scenario === target);
    }
    updateStatus();
    return Promise.all([global.pending, scenario.pending]).then(getState);
  }

  function setScenarioOverlayUrl(url) {
    const next = url || null;
    if (next === scenarioUrl) return;
    cpuSurface = null;
    scenario.value?.bitmap.close?.();
    scenario = slot();
    scenarioUrl = next;
    status = 'off';
  }

  const isStyleActive = (oceanStyle, preset = oceanStyle.preset) =>
    !disposed && oceanStyle.experimentalAdvancedStyles && preset !== 'flat' && oceanStyle.opacity > 0;

  function syncProjectionParams() {
    const generation = getProjectionGeneration();
    if (projectionParams === undefined || generation !== projectionGeneration) {
      projectionParams = createProjectionInverseParams(getProjection());
      projectionGeneration = generation;
    }
    return projectionParams;
  }

  // Detail tiles for a target surface, or null when the overview should be used.
  function resolveDetailTileKeys(width, height, transform) {
    // The 5-arcminute overview holds 12 texels per degree; tiles pay off once it is magnified.
    if (!(transform.a * getProjection().scale() * Math.PI / 180 > 18)) return null;
    const { a, b, c, d, e, f } = transform, det = a * d - b * c;
    const bounds = estimateGeographicBounds(width, height, (x, y) =>
      invertProjectedPoint(projectionParams, (d * (x - e) - c * (y - f)) / det, (a * (y - f) - b * (x - e)) / det));
    if (!bounds) return null;
    const keys = global.value.getTileKeysForBounds(bounds);
    // A view needing more tiles than the cache holds would evict visible tiles and refetch forever.
    return keys.length <= global.value.getCapacity() ? keys : null;
  }

  // Loads what a draw at this surface would need, so exports never fall back to the overview.
  async function prepareForSurface({ width, height, transform, oceanStyle }) {
    if (!isStyleActive(oceanStyle) || !syncProjectionParams()) return;
    await ensure();
    if (disposed || !global.value) return;
    const keys = resolveDetailTileKeys(width, height, transform);
    if (!keys?.length) return;
    const source = global.value, revision = source.getRevision();
    await source.requestTiles(keys);
    if (!disposed && source.getRevision() !== revision) onAssetsChanged('bathymetry-tile');
  }

  function syncRamp(oceanStyle, baseRgb, preset) {
    const key = [baseRgb.r, baseRgb.g, baseRgb.b, preset, oceanStyle.scale].join('|');
    if (key !== rampKey) {
      ramp = buildBathymetryColorRamp({ baseRgb, preset, scale: oceanStyle.scale });
      rampKey = key;
    }
    return key;
  }

  // Depth tones of the whole world on a longitude/latitude grid. Reads the loaded
  // images through a CPU canvas, so it never waits for the GPU.
  function readWorldTones(source, overlay, scale) {
    const perDegree = 4, width = 360 * perDegree, height = 180 * perDegree;
    const read = (image, w, h) => {
      const context = createCanvas(w, h).getContext('2d', { willReadFrequently: true });
      context.imageSmoothingEnabled = false;
      context.drawImage(image, 0, 0, w, h);
      return context.getImageData(0, 0, w, h).data;
    };
    const { encoding } = source.getManifest();
    const tones = Uint8Array.from({ length: 256 }, (_, v) => depthToToneIndex(decodeBathymetryDepth(v, encoding), scale));
    const pixels = read(source.getOverview(), width, height);
    const data = Uint8Array.from({ length: width * height }, (_, i) => tones[pixels[i * 4]]);
    if (overlay) {
      const [west, south, east, north] = overlay.bounds;
      const left = Math.round((west + 180) * perDegree), top = Math.round((90 - north) * perDegree);
      const w = Math.round(((east - west + 360) % 360 || 360) * perDegree), h = Math.round((north - south) * perDegree);
      const patch = read(overlay.bitmap, w, h);
      for (let i = 0; i < w * h; i++) {
        // Zero marks places without scenario depth.
        if (patch[i * 4]) data[(top + Math.floor(i / w)) * width + (left + i % w) % width] = tones[patch[i * 4]];
      }
    }
    return { data, width, height };
  }

  /**
   * The sea bed as indexed color, for a map that keeps its own pixels: `colors`
   * is the RGBA ramp and read() the world's tones. Null when depth is not drawn;
   * `key` is null while its data is still loading.
   */
  function getToneSurface({ oceanStyle, baseRgb, preset = oceanStyle.preset }) {
    if (!isStyleActive(oceanStyle, preset) || status === 'error') return null;
    if (status !== 'ready') return { key: null };
    const colorKey = `${syncRamp(oceanStyle, baseRgb, preset)}|${oceanStyle.opacity}`;
    const source = global.value, overlay = scenario.value;
    if (toneSurface?.source === source && toneSurface.overlay === overlay && toneSurface.colorKey === colorKey) return toneSurface;
    if (toneSurface?.source !== source || toneSurface.overlay !== overlay) toneRevision++;
    const { scale } = ramp, alpha = Math.min(1, oceanStyle.opacity), under = [baseRgb.r, baseRgb.g, baseRgb.b, 255];
    toneSurface = { source, overlay, colorKey, key: `${toneRevision}|${scale}`,
      colors: Uint8Array.from(ramp, (value, i) => Math.round(value * alpha + under[i % 4] * (1 - alpha))),
      read: () => readWorldTones(source, overlay, scale) };
    return toneSurface;
  }

  function surfaceOptions(width, height, transform, oceanStyle, preset) {
    return {
      width, height, transform, projectionParams, source: global.value, ramp, preset,
      detail: !!resolveDetailTileKeys(width, height, transform),
      contourStrength: oceanStyle.contourStrength, overlay: scenario.value,
      hillshadeStrength: oceanStyle.hillshadeStrength, hillshadeExaggeration: oceanStyle.hillshadeExaggeration,
    };
  }

  function cpuIdentity({ width, height, transform, source, overlay, detail, contourStrength,
    hillshadeStrength, hillshadeExaggeration }, opacity) {
    const { a, b, c, d, e, f } = transform;
    return { source, overlay, projectionParams, revision: source.getRevision(),
      values: [width, height, a, b, c, d, e, f, rampKey, opacity,
        detail, contourStrength, hillshadeStrength, hillshadeExaggeration] };
  }

  function matches(identity, other) {
    return !!identity && identity.source === other.source && identity.overlay === other.overlay
      && identity.projectionParams === other.projectionParams && identity.revision === other.revision
      && identity.values.every((value, i) => value === other.values[i] || Object.is(value, other.values[i]));
  }

  // The only pending job owns private pixels. Replacing the slot cancels the
  // previous job at its next yield, without touching the last displayed image.
  function prepareCpuSurface({ width, height, transform, oceanStyle, baseRgb,
    preset = oceanStyle?.preset, isCurrent = () => true }) {
    if (!renderer?.isCpu?.()) return null;
    if (status !== 'ready' || !oceanStyle || !isStyleActive(oceanStyle, preset) || !syncProjectionParams()
      || !isCurrent() || !(width > 0 && height > 0)) {
      cpuSurface = null;
      return null;
    }
    syncRamp(oceanStyle, baseRgb, preset);
    const options = surfaceOptions(width, height, matrixOf(transform), oceanStyle, preset);
    const identity = cpuIdentity(options, oceanStyle.opacity);
    if (matches(lastOutput?.identity, identity)) {
      cpuSurface = null;
      return null;
    }
    if (matches(cpuSurface?.identity, identity)) {
      if (cpuSurface.ready || cpuSurface.failed) return null;
      if (cpuSurface.isCurrent()) return cpuSurface.promise;
    }
    const generation = projectionGeneration;
    const entry = { identity, isCurrent, ready: null, failed: false };
    cpuSurface = entry;
    const valid = () => cpuSurface === entry && !disposed && isCurrent()
      && generation === getProjectionGeneration() && identity.source.getRevision() === identity.revision
      && identity.overlay === scenario.value;
    entry.promise = (async () => {
      let job;
      try {
        do {
          await yieldControl();
          if (!valid()) return false;
          const deadline = performance.now() + CPU_SLICE_MS;
          job ||= renderer.beginCpuSurface(options);
          if (!job) throw new Error('CPU bathymetry is unavailable');
          if (job.advance(deadline)) break;
        } while (true);
        if (!valid()) return false;
        entry.ready = job;
      } catch (error) {
        if (!valid()) return false;
        // Let the next draw fall back to synchronous rendering. The failed
        // identity must survive preflight so it cannot start a retry loop.
        entry.failed = true;
        console.warn('Bathymetry preparation failed, using synchronous draw', error);
      } finally {
        if (!entry.ready && !entry.failed && cpuSurface === entry) cpuSurface = null;
      }
      try {
        await onCpuSurfaceReady();
      } catch (error) {
        console.warn('Could not schedule the prepared bathymetry draw', error);
      }
      return !!entry.ready;
    })();
    return entry.promise;
  }

  function draw(context, { oceanStyle, baseRgb, preset = oceanStyle.preset, isExport = false, reuseLastOutput = false }) {
    if (!isStyleActive(oceanStyle, preset)) {
      if (!isExport) cpuSurface = null;
      status = 'off';
      return getState();
    }
    if (!syncProjectionParams()) {
      if (!isExport) cpuSurface = null;
      status = 'unsupported-projection';
      return getState();
    }
    ensure();
    if (status !== 'ready') return getState();
    const key = syncRamp(oceanStyle, baseRgb, preset);
    const transform = context.getTransform();
    // During a zoom or pan gesture the previous frame's depth image is moved
    // with the camera instead of re-shading every frame; the idle render that
    // follows the gesture produces the exact image again.
    if (reuseLastOutput && !isExport && lastOutput
      && lastOutput.width === context.canvas.width && lastOutput.height === context.canvas.height
      && lastOutput.projectionGeneration === projectionGeneration && lastOutput.rampKey === key
      && lastOutput.overlay === scenario.value && lastOutput.source === global.value) {
      const delta = deltaTransform(matrixOf(transform), lastOutput.transform);
      if (delta) {
        cpuSurface = null;
        context.save();
        context.setTransform(delta.a, delta.b, delta.c, delta.d, delta.e, delta.f);
        context.globalAlpha = Math.max(0, Math.min(1, oceanStyle.opacity));
        context.drawImage(lastOutput.canvas, 0, 0);
        context.restore();
        markDetail(context.canvas, lastOutput.detail && lastOutput.missingTileCount > 0);
        return { ...getState(), backend: lastOutput.backend, detail: lastOutput.detail, reused: true,
          missingTileCount: lastOutput.missingTileCount, coveredBounds: lastOutput.coveredBounds };
      }
    }
    const options = surfaceOptions(context.canvas.width, context.canvas.height, transform, oceanStyle, preset);
    const { detail } = options;
    const identity = renderer.isCpu?.() ? cpuIdentity(options, oceanStyle.opacity) : null;
    let output;
    // An export can run between CPU slices. Its private target must neither
    // cancel the visible job nor replace the image used for the next gesture.
    if (isExport) output = renderer.render({ ...options, waitForGpu: true, transient: true });
    else if (identity && matches(cpuSurface?.identity, identity) && cpuSurface.ready) output = cpuSurface.ready.publish();
    else if (identity && matches(lastOutput?.identity, identity)) output = lastOutput;
    else output = renderer.render({ ...options, waitForGpu: false });
    if (!isExport) cpuSurface = null;
    if (output.backend === 'pending') {
      if (gpuReadyTimer === null) gpuReadyTimer = setTimeout(checkGpuReady, 50);
      return { ...getState(), backend: 'pending' };
    }
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = Math.max(0, Math.min(1, oceanStyle.opacity));
      context.drawImage(output.canvas, 0, 0);
    } finally {
      context.restore();
      if (output.transient) output.canvas.width = output.canvas.height = 0;
    }
    if (!isExport) lastOutput = { canvas: output.canvas, transform: matrixOf(transform), width: context.canvas.width,
      height: context.canvas.height, projectionGeneration, rampKey: key, overlay: scenario.value, source: global.value,
      backend: output.backend, detail, identity, missingTileKeys: output.missingTileKeys,
      missingTileCount: output.missingTileKeys.length, coveredBounds: output.coveredBounds };
    // One repaint per batch: every arriving tile would otherwise rebuild the background pass.
    const needsTiles = detail && output.missingTileKeys.length > 0;
    markDetail(context.canvas, needsTiles);
    if (needsTiles && !tileBatch) {
      const source = global.value, revision = source.getRevision();
      tileBatch = source.requestTiles(output.missingTileKeys).then(() => {
        tileBatch = null;
        // Tiles in failure cooldown settle without loading; repainting then would request them again at once.
        if (!disposed && source.getRevision() !== revision) onAssetsChanged('bathymetry-tile');
      });
    }
    return { ...getState(), backend: output.backend, detail,
      missingTileCount: output.missingTileKeys.length, coveredBounds: output.coveredBounds };
  }

  function checkGpuReady() {
    gpuReadyTimer = null;
    if (renderer.isReady()) onAssetsChanged('bathymetry-gpu-ready');
    else gpuReadyTimer = setTimeout(checkGpuReady, 50);
  }

  function dispose() {
    disposed = true;
    cpuSurface = null;
    lastOutput = null;
    toneSurface = null;
    clearTimeout(gpuReadyTimer);
    gpuReadyTimer = null;
    if (global.value) releaseSource(global.value);
    scenario.value?.bitmap.close?.();
    global.value = null;
    scenario.value = null;
    renderer?.dispose();
    status = 'off';
  }

  return { ensure, draw, getToneSurface, prepareForSurface, prepareCpuSurface, setScenarioOverlayUrl, getState, dispose,
    cancelCpuPreparation() { cpuSurface = null; },
    hasCpuSurfacePending: () => !!cpuSurface && cpuSurface.isCurrent(),
    isCpu: () => !!renderer?.isCpu?.(), hasPendingDetail: canvas => missingDetail.has(canvas) };
}
