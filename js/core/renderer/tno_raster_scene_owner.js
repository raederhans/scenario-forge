import { createGpuSceneCompositor } from "./gpu_scene_compositor.js";
import { scaleRasterViewportBudget, RASTER_BUDGET_MAX_PIXELS } from "./political_id_raster_cache.js";
import { createPoliticalIdRasterGpu } from "./political_id_raster_gpu.js";
import { getUncoveredRectangles, getUncoveredRatio } from "./political_id_raster_coverage.js";

const POLITICAL_TEXTURE_LIMIT = 80 * 1024 * 1024;
const SCENE_TEXTURE_LIMIT = 160 * 1024 * 1024;
const POLITICAL_TEXTURE_HARD_LIMIT = scaleRasterViewportBudget(POLITICAL_TEXTURE_LIMIT, RASTER_BUDGET_MAX_PIXELS, 1);
const WORLD_BASE_TEXTURE_LIMIT = 32 * 1024 * 1024;
const validTransform = value => !!value && [value.x, value.y, value.k].every(Number.isFinite) && value.k > 0;
const validLayout = value => !!value && [value.offsetX ?? 0, value.offsetY ?? 0].every(Number.isFinite);

export function createTnoRasterSceneOwner({
  surface, helpers: h, resourceBudget = null, onContextLost = () => {},
  createCompositor = createGpuSceneCompositor, createGpu = createPoliticalIdRasterGpu,
} = {}) {
  const resourceOwner = Symbol("tno-raster-scene");
  const revisions = new Map();
  let canvas = null, compositor = null, mapCanvas = null, politicalGpu = null, worldBaseGpu = null;
  let active = false, disposed = false, previousVisibility = null;
  let fallbackReason = "not-presented", totalFrameMs = 0, view = null;
  let published = null, overview = null, publications = 0, retainedFrames = 0, usingOverview = false;
  let colorBaselineFrame = null, composedWithOverview = false, partialPasses = false;
  let lastPresentationState = "unavailable";
  let publicationPreparation = null, preparationError = "";
  let politicalUncoveredRatio = null, passUncoveredRatios = {}, sceneIncompleteRatio = null;
  let coverageCache = null, coverageCalculations = 0, stageTimingsEnabled = false;
  const coverageTiming = { count: 0, totalMs: 0, maxMs: 0, taskKind: "present" };

  function cancelPublicationPreparation() {
    publicationPreparation = null;
    compositor?.cancelPreparedLayers?.();
    account();
  }
  function snapshotPublication(transform) {
    const names = h.getActivePassNames();
    if (!validTransform(transform) || !Array.isArray(names)) return null;
    const passes = names.filter(name => name !== "political").map(name => {
      const source = h.getPassCanvas(name), reference = h.getPassReferenceTransform(name), layout = h.getPassLayout(name);
      return { name, canvas: source, width: source?.width, height: source?.height, revision: revisions.get(name) || 0,
        reference: { ...reference }, layout: { ...layout } };
    });
    return { identity: h.getPreparationIdentity?.() ?? h.getDirectFrame(), sceneIdentity: h.getSceneIdentity?.(),
      map: surface.getMapCanvas(), compositor, transform: { ...transform }, dpr: h.getDpr?.(),
      width: mapCanvas?.width, height: mapCanvas?.height, names: [...names], passes };
  }
  function samePublication(a, b, { identity = true } = {}) {
    if (!a || !b || a.map !== b.map || a.compositor !== b.compositor || a.sceneIdentity !== b.sceneIdentity
      || (identity && a.identity !== b.identity) || a.dpr !== b.dpr || a.width !== b.width || a.height !== b.height
      || ["x", "y", "k"].some(key => a.transform[key] !== b.transform[key])
      || a.names.length !== b.names.length || a.names.some((name, i) => name !== b.names[i])) return false;
    return a.passes.every((pass, i) => {
      const next = b.passes[i];
      return pass.canvas === next.canvas && pass.width === next.width && pass.height === next.height && pass.revision === next.revision
        && ["x", "y", "k"].every(key => pass.reference[key] === next.reference[key])
        && JSON.stringify(pass.layout) === JSON.stringify(next.layout);
    });
  }
  function preparationCurrent(job, options) {
    return !disposed && compositor?.isAvailable() && publicationPreparation === job
      && samePublication(job.snapshot, snapshotPublication(h.getCurrentTransform?.() || job.snapshot.transform), options);
  }
  function preparePublication(transform) {
    if (!compositor?.prepareLayers || disposed) return true;
    const existing = publicationPreparation;
    if (existing && samePublication(existing.snapshot, snapshotPublication(transform))) return existing.status !== "pending";
    cancelPublicationPreparation();
    // Coverage refresh can commit passes. Complete it before taking any snapshot.
    try {
      if (h.ensurePassCoverage?.(transform) === false) return true;
    } catch (error) {
      preparationError = error.message;
      return true; // present() retains its existing coverage failure handling.
    }
    const snapshot = snapshotPublication(transform);
    if (!snapshot?.identity) return true;
    const job = { snapshot, status: "pending" };
    publicationPreparation = job;
    preparationError = "";
    compositor.setTextureBudget(sceneTextureBudget());
    compositor.prepareLayers({ layers: snapshot.passes.map(pass => ({ name: pass.name, canvas: pass.canvas, revision: pass.revision })),
      getReservedTextureBytes: () => politicalGpu?.getStats().gpuTextureBytes || 0,
      canStageReplacement: bytes => resourceBudget?.admitSpeculative?.(bytes).admitted ?? true,
      isCurrent: () => preparationCurrent(job), yieldControl: h.yieldControl, onProgress: account,
    }).then(ready => {
      if (publicationPreparation !== job) return;
      if (!ready || !preparationCurrent(job)) cancelPublicationPreparation();
      else job.status = "ready";
      account();
      h.requestRender?.("scene-layers-prepared");
    }).catch(error => {
      if (publicationPreparation !== job) return;
      // Keep the attempted identity: this scene gets one ordinary synchronous
      // upload attempt, never an unbounded prepare/retry cycle.
      preparationError = error.message;
      job.status = "failed";
      account();
      h.requestRender?.("scene-layers-preparation-failed");
    });
    return false;
  }

  function account() {
    const stats = compositor?.getStats();
    resourceBudget?.update(resourceOwner, {
      gpuTextures: stats?.gpuTextureBytes || 0,
      workerSurfaces: stats?.outputSurfaceBytesEstimate || 0,
    });
  }
  function hide(reason) {
    if (canvas) canvas.style.display = "none";
    if (mapCanvas && previousVisibility !== null) mapCanvas.style.visibility = previousVisibility;
    previousVisibility = null;
    active = false;
    composedWithOverview = false;
    partialPasses = false;
    fallbackReason = reason;
    return false;
  }
  function contextLost(reason = "webgl-context-lost") {
    cancelPublicationPreparation();
    hide(reason === "webgl-context-lost" ? "context-lost" : reason);
    onContextLost(reason);
  }
  function releaseSurface() {
    cancelPublicationPreparation();
    hide("surface-replaced");
    worldBaseGpu?.dispose();
    worldBaseGpu = null;
    compositor?.dispose();
    compositor = null;
    politicalGpu = null;
    published = null;
    overview = null;
    colorBaselineFrame = null;
    canvas?.remove();
    canvas = null;
    mapCanvas = null;
    resourceBudget?.release(resourceOwner);
  }
  function ensureSurface() {
    if (disposed) throw new Error("TNO raster scene is disposed.");
    const nextMapCanvas = surface.getMapCanvas();
    if (!nextMapCanvas?.parentNode || !nextMapCanvas.ownerDocument) throw new Error("TNO raster scene surface is unavailable.");
    if (mapCanvas === nextMapCanvas && compositor?.isAvailable()) return compositor;
    if (compositor || canvas) releaseSurface();
    mapCanvas = nextMapCanvas;
    canvas = mapCanvas.ownerDocument.createElement("canvas");
    canvas.id = "map-scene-canvas";
    canvas.setAttribute("aria-hidden", "true");
    const computed = mapCanvas.ownerDocument.defaultView?.getComputedStyle?.(mapCanvas);
    Object.assign(canvas.style, {
      position: "absolute", inset: "0", width: "100%", height: "100%",
      pointerEvents: "none", zIndex: mapCanvas.style.zIndex || computed?.zIndex || "auto", display: "none",
    });
    canvas.width = mapCanvas.width;
    canvas.height = mapCanvas.height;
    mapCanvas.parentNode.insertBefore(canvas, mapCanvas.nextSibling);
    try {
      compositor = createCompositor({ canvas, maxTextureBytes: sceneTextureBudget(), onContextLost: contextLost,
        onAllocationFailure: () => contextLost("gpu-out-of-memory") });
      account();
      return compositor;
    } catch (error) {
      canvas.remove();
      canvas = null;
      throw error;
    }
  }
  // Probe the real presentation surface once, before preparing geometry and
  // tiles. A separate WebGL probe would consume another context on laptops.
  function prepareSurface() {
    try {
      if (ensureSurface().isAvailable()) return true;
    } catch {
      // Context creation and shader linking may be denied by the browser.
    }
    return hide("gpu-unavailable");
  }
  function viewportBudget(base) {
    return scaleRasterViewportBudget(base, mapCanvas.width, mapCanvas.height);
  }
  function sceneTextureBudget() {
    const pixels = Math.min(mapCanvas.width * mapCanvas.height, RASTER_BUDGET_MAX_PIXELS);
    return Math.max(SCENE_TEXTURE_LIMIT, viewportBudget(POLITICAL_TEXTURE_LIMIT) + 44 * pixels);
  }
  function ensureGpu(options = {}) {
    try {
      const scene = ensureSurface();
      politicalGpu = createGpu({ ...options, canvas, gl: scene.gl, maxTextureBytes: POLITICAL_TEXTURE_HARD_LIMIT,
        // Only nonpolitical textures come from the compositor, so this does not
        // recursively count the political owner's primary/overview/candidate.
        getReservedTextureBytes: () => POLITICAL_TEXTURE_HARD_LIMIT - viewportBudget(POLITICAL_TEXTURE_LIMIT)
          + Math.max(0, (scene.getStats().gpuTextureBytes || 0)
            - (sceneTextureBudget() - viewportBudget(POLITICAL_TEXTURE_LIMIT))),
      });
      return politicalGpu;
    } catch (error) {
      hide(`gpu-unavailable: ${error.message}`);
      throw error;
    }
  }
  // An independent political instance in the shared context. It survives the
  // replacement of the sharp frame, so it has its own fixed allowance.
  function createWorldBaseGpu() {
    const { gl } = ensureSurface();
    worldBaseGpu = createGpu({ canvas, gl, maxTextureBytes: WORLD_BASE_TEXTURE_LIMIT });
    return worldBaseGpu;
  }
  function notePassCommit(name) {
    cancelPublicationPreparation();
    revisions.set(name, (revisions.get(name) || 0) + 1);
  }
  function coverage(frame, passes, transform, dpr) {
    if (!frame?.plan || !validTransform(frame.transform) || frame.dpr !== dpr) return null;
    const ratio = transform.k / frame.transform.k;
    const x = (transform.x - frame.transform.x * ratio) * dpr;
    const y = (transform.y - frame.transform.y * ratio) * dpr;
    let left = (frame.plan.outputX - (frame.layout.offsetX || 0) * dpr) * ratio + x;
    let top = (frame.plan.outputY - (frame.layout.offsetY || 0) * dpr) * ratio + y;
    let right = left + frame.plan.outputWidth * ratio, bottom = top + frame.plan.outputHeight * ratio;
    for (const pass of passes?.values() || []) {
      const scale = transform.k / pass.reference.k;
      const dx = (transform.x - (pass.reference.x + (pass.layout.offsetX || 0)) * scale) * dpr;
      const dy = (transform.y - (pass.reference.y + (pass.layout.offsetY || 0)) * scale) * dpr;
      left = Math.max(left, dx); top = Math.max(top, dy);
      right = Math.min(right, dx + pass.width * scale); bottom = Math.min(bottom, dy + pass.height * scale);
    }
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }
  function covers(rect, width, height) {
    return !!rect && rect.x <= 1e-6 && rect.y <= 1e-6
      && rect.x + rect.width >= width - 1e-6 && rect.y + rect.height >= height - 1e-6;
  }
  function coversTogether(primary, background, width, height) {
    if (!primary || !background) return false;
    const left = Math.max(0, Math.min(width, primary.x));
    const top = Math.max(0, Math.min(height, primary.y));
    const right = Math.max(left, Math.min(width, primary.x + primary.width));
    const bottom = Math.max(top, Math.min(height, primary.y + primary.height));
    return [
      { x: 0, y: 0, width: left, height },
      { x: right, y: 0, width: width - right, height },
      { x: left, y: 0, width: right - left, height: top },
      { x: left, y: bottom, width: right - left, height: height - bottom },
    ].every(rect => rect.width <= 1e-6 || rect.height <= 1e-6
      || (background.x <= rect.x + 1e-6 && background.y <= rect.y + 1e-6
        && background.x + background.width >= rect.x + rect.width - 1e-6
        && background.y + background.height >= rect.y + rect.height - 1e-6));
  }
  function measureCoverage(frame, passes, names, transform, dpr, clip) {
    const frameKey = value => {
      const plan = value.plan;
      return [value.revision, value.epoch, value.transform, value.layout, value.dpr,
        plan.scale, plan.originX, plan.originY, plan.outputX, plan.outputY,
        (plan.tiles || []).map(tile => [tile.originX, tile.originY, tile.width, tile.height])];
    };
    const key = JSON.stringify([transform.x, transform.y, transform.k, dpr, mapCanvas.width, mapCanvas.height,
      frameKey(frame), [...passes], names, [...revisions], clip, composedWithOverview,
      composedWithOverview ? [frameKey(overview.frame), [...overview.passes], overview.names] : null]);
    if (coverageCache?.key === key) return coverageCache.result;
    const started = stageTimingsEnabled ? performance.now() : 0;
    coverageCalculations++;
    const viewport = { x: 0, y: 0, width: mapCanvas.width, height: mapCanvas.height };
    const regions = new Map(names.map(name => [name, []]));
    function addScene(sceneFrame, scenePasses, sceneNames, sceneClip) {
      function add(name, rect) {
        if (!regions.has(name)) return;
        if (sceneClip) {
          const right = Math.min(rect.x + rect.width, Math.ceil(sceneClip.x + sceneClip.width));
          const bottom = Math.min(rect.y + rect.height, Math.ceil(sceneClip.y + sceneClip.height));
          rect.x = Math.max(rect.x, Math.floor(sceneClip.x));
          rect.y = Math.max(rect.y, Math.floor(sceneClip.y));
          rect.width = Math.max(0, right - rect.x); rect.height = Math.max(0, bottom - rect.y);
        }
        regions.get(name).push(rect);
      }
      for (const name of sceneNames) {
        if (name === "political") {
          const plan = sceneFrame.plan, ratio = transform.k / sceneFrame.transform.k;
          const scale = plan.scale * ratio;
          const x = (plan.outputX - plan.originX * plan.scale - (sceneFrame.layout.offsetX || 0) * dpr) * ratio
            + (transform.x - sceneFrame.transform.x * ratio) * dpr;
          const y = (plan.outputY - plan.originY * plan.scale - (sceneFrame.layout.offsetY || 0) * dpr) * ratio
            + (transform.y - sceneFrame.transform.y * ratio) * dpr;
          for (const tile of plan.tiles || []) add(name, {
            x: tile.originX * scale + x, y: tile.originY * scale + y,
            width: tile.width * scale, height: tile.height * scale,
          });
        } else {
          const pass = scenePasses.get(name);
          // A pass without a retained snapshot contributes no coverage.
          if (!pass) continue;
          const scale = transform.k / pass.reference.k;
          add(name, {
            x: (transform.x - (pass.reference.x + (pass.layout.offsetX || 0)) * scale) * dpr,
            y: (transform.y - (pass.reference.y + (pass.layout.offsetY || 0)) * scale) * dpr,
            width: pass.width * scale, height: pass.height * scale,
          });
        }
      }
    }
    if (composedWithOverview) addScene(overview.frame, overview.passes, overview.names);
    addScene(frame, passes, names, clip);
    const missing = [], groundGaps = [];
    const ratios = {};
    let isGround = true;
    for (const [name, rectangles] of regions) {
      const gaps = getUncoveredRectangles(rectangles, viewport);
      // The world base replaces the ground: the political layer and whatever is
      // painted under it. Missing overlays above it are simply left out.
      if (isGround) groundGaps.push(...gaps);
      if (name === "political") isGround = false;
      ratios[name] = gaps.reduce((sum, rect) => sum + rect.width * rect.height, 0) / (viewport.width * viewport.height);
      missing.push(...gaps);
    }
    const result = { politicalUncoveredRatio: ratios.political, passUncoveredRatios: ratios, groundGaps,
      sceneIncompleteRatio: 1 - getUncoveredRatio(missing, viewport) };
    coverageCache = { key, result };
    if (stageTimingsEnabled) {
      const ms = performance.now() - started;
      coverageTiming.count++; coverageTiming.totalMs += ms; coverageTiming.maxMs = Math.max(coverageTiming.maxMs, ms);
      h.recordMetric?.("politicalIdRasterCoverage", ms, { taskKind: "present", revision: frame.revision,
        tileKeys: (frame.plan.tiles || []).map(tile => tile.key), tileCount: frame.plan.tiles?.length || 0 });
    }
    return result;
  }
  function setVisible(transform, dpr) {
    if (previousVisibility === null) previousVisibility = mapCanvas.style.visibility || "";
    mapCanvas.style.visibility = "hidden";
    canvas.style.display = "block";
    active = true;
    view = { x: transform.x, y: transform.y, k: transform.k, dpr, width: mapCanvas.width, height: mapCanvas.height };
  }
  // Without a usable sharp frame the 2D canvas underneath still shows whatever
  // it last painted, at the old camera. The world base follows the view instead.
  function presentWorldBase(transform, reason, moving) {
    const dpr = h.getDpr?.(), draw = h.getWorldBaseLayer?.(transform, dpr);
    if (!draw) return false;
    const { width, height } = mapCanvas;
    canvas.style.width = mapCanvas.style.width || `${width / dpr}px`;
    canvas.style.height = mapCanvas.style.height || `${height / dpr}px`;
    try {
      compositor.render({ width, height, motionDpr: moving ? dpr : 1, layers: [{ name: "world-base", draw }], preserveLayers: true,
        reservedTextureBytes: politicalGpu?.getStats().gpuTextureBytes || 0 });
    } catch { return false; }
    setVisible(transform, dpr);
    composedWithOverview = false; usingOverview = false; partialPasses = true;
    fallbackReason = reason; lastPresentationState = "world-base";
    politicalUncoveredRatio = 1; passUncoveredRatios = {}; sceneIncompleteRatio = 1;
    return true;
  }
  // allowPartialPasses: while the view moves, a retained pass texture that no
  // longer covers the viewport is composed over its painted extent and the
  // uncovered edge stays empty until the exact frame after the gesture.
  // Repainting the pass instead re-runs its full producer on every input frame.
  // holdPartialUntilExact: after the gesture, while the exact frame is still
  // being prepared, the same partial composition stays on screen but the call
  // reports false so the caller keeps requesting the exact frame. Hiding here
  // would expose whatever the 2D canvas last painted, typically a startup frame.
  function present(transform, { refresh = true, allowPartialPasses = false, holdPartialUntilExact = false,
    navigationSnapshot = refresh ? null : h.getNavigationSnapshot?.() } = {}) {
    const partialAllowed = allowPartialPasses || holdPartialUntilExact;
    composedWithOverview = false;
    let uncoveredPass = false;
    if (publicationPreparation && !preparationCurrent(publicationPreparation, { identity: !refresh })) cancelPublicationPreparation();
    if (disposed) return hide("disposed");
    if (!compositor?.isAvailable() || surface.getMapCanvas() !== mapCanvas) return hide("surface-unavailable");
    // A still view keeps the 2D canvas unless the scene is already in front of
    // it: that canvas is exact for its own camera until the first gesture.
    const unavailable = reason => (allowPartialPasses || holdPartialUntilExact && active)
      && validTransform(transform) && presentWorldBase(transform, reason, allowPartialPasses) ? allowPartialPasses : hide(reason);
    const navigation = navigationSnapshot && published;
    let frame = navigation ? navigationSnapshot : h.getDirectFrame();
    if (!frame || frame.complete === false || frame.gpu !== politicalGpu || !frame.gpu?.isAvailable()) return unavailable("direct-frame-unavailable");
    if (!validTransform(transform) || !validTransform(frame.transform) || !validLayout(frame.layout)
      || !Number.isFinite(frame.dpr) || frame.dpr <= 0) return unavailable("invalid-direct-frame");
    const dpr = h.getDpr?.() ?? frame.dpr;
    if (dpr !== frame.dpr) return unavailable("direct-frame-dpr-mismatch");
    const width = mapCanvas.width, height = mapCanvas.height;
    // Match the editor's logical surface, not the bordered container's content
    // box. Percentage sizing would shrink only the GPU layer by the borders.
    canvas.style.width = mapCanvas.style.width || `${width / dpr}px`;
    canvas.style.height = mapCanvas.style.height || `${height / dpr}px`;
    const overviewFrame = h.getOverviewFrame?.();
    if (overview && overview.frame !== overviewFrame) {
      compositor.releaseRetainedLayers?.([...overview.passes.values()].map(pass => pass.textureName));
      overview = null;
    }
    const preparedCoverage = publicationPreparation && publicationPreparation.status !== "pending"
      && samePublication(publicationPreparation.snapshot, snapshotPublication(transform), { identity: false });
    const retainPrimary = !!navigation || published?.frame === frame
      && (!refresh || frame.presentationState === "retained" && !preparedCoverage);
    const primaryCoverage = coverage(frame, retainPrimary ? published.passes : null, transform, dpr);
    const overviewCoverage = overview && coverage(overview.frame, overview.passes, transform, dpr);
    const primaryCovers = covers(primaryCoverage, width, height);
    composedWithOverview = !navigation && !!overview && retainPrimary && !primaryCovers
      && coversTogether(primaryCoverage, overviewCoverage, width, height);
    usingOverview = !navigation && !composedWithOverview && !!overview && !primaryCovers && covers(overviewCoverage, width, height);
    if (usingOverview) frame = overview.frame;
    const plan = frame.plan;
    if (!plan || ![plan.scale, plan.originX, plan.originY, plan.width, plan.height,
      plan.outputX, plan.outputY, plan.outputWidth, plan.outputHeight].every(Number.isFinite)
      || plan.scale <= 0 || plan.width <= 0 || plan.height <= 0 || plan.outputWidth <= 0 || plan.outputHeight <= 0
      || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return hide("invalid-direct-plan");
    const ratio = transform.k / frame.transform.k;
    const dx = transform.x - frame.transform.x * ratio, dy = transform.y - frame.transform.y * ratio;
    const offsetX = frame.layout.offsetX ?? 0, offsetY = frame.layout.offsetY ?? 0;
    const left = (plan.outputX - offsetX * dpr) * ratio + dx * dpr;
    const top = (plan.outputY - offsetY * dpr) * ratio + dy * dpr;
    const right = left + plan.outputWidth * ratio, bottom = top + plan.outputHeight * ratio;
    if (!composedWithOverview && (left > 1e-6 || top > 1e-6 || right < width - 1e-6 || bottom < height - 1e-6)) {
      // Past the resident tiles a moving view keeps the drawn part in place;
      // hiding the scene would show the 2D canvas's stale fallback frame.
      if (!partialAllowed) return hide("direct-frame-coverage");
      uncoveredPass = true;
    }
    // Cache canvases belong to the candidate producer and can change between
    // yielded passes. Navigation only reads the uploaded published textures.
    const retainedScene = usingOverview ? overview : published;
    const retain = usingOverview || retainPrimary;
    // The caller knows the painted footprint (including culling overscan), and
    // can refresh only uncovered passes. Read their canvases/revisions after it
    // returns so a successful refresh is included in this same presentation.
    try {
      if (!retain && !preparedCoverage && h.ensurePassCoverage?.(transform) === false) return hide("pass-coverage");
    } catch (error) {
      return hide(`pass-coverage: ${error.message}`);
    }
    const directTransform = {
      a: plan.scale * ratio, d: plan.scale * ratio,
      e: (plan.outputX - plan.originX * plan.scale - offsetX * dpr) * ratio + dx * dpr,
      f: (plan.outputY - plan.originY * plan.scale - offsetY * dpr) * ratio + dy * dpr,
    };
    const layers = [];
    if (composedWithOverview) {
      const background = overview.frame, backgroundPlan = background.plan;
      const scale = transform.k / background.transform.k;
      const x = (transform.x - (background.transform.x + (background.layout.offsetX || 0)) * scale) * dpr;
      const y = (transform.y - (background.transform.y + (background.layout.offsetY || 0)) * scale) * dpr;
      for (const name of overview.names) {
        if (name === "political") {
          // Compositor layer names are unique per frame; the precise political layer follows.
          layers.push({ name: "overview:political", draw: output => background.gpu.drawLayer({ ...output, transform: {
            a: backgroundPlan.scale * scale, d: backgroundPlan.scale * scale,
            e: (backgroundPlan.outputX - backgroundPlan.originX * backgroundPlan.scale) * scale + x,
            f: (backgroundPlan.outputY - backgroundPlan.originY * backgroundPlan.scale) * scale + y,
          } }) });
        } else {
          const pass = overview.passes.get(name), ratio = transform.k / pass.reference.k;
          layers.push({ name: pass.textureName, retained: true, revision: pass.revision, transform: {
            a: ratio * pass.scaleX, d: ratio * pass.scaleY,
            e: (transform.x - (pass.reference.x + (pass.layout.offsetX || 0)) * ratio) * dpr,
            f: (transform.y - (pass.reference.y + (pass.layout.offsetY || 0)) * ratio) * dpr,
          } });
        }
      }
    }
    const clip = composedWithOverview ? primaryCoverage : undefined;
    const names = retain ? retainedScene.names : h.getActivePassNames();
    const passSnapshots = new Map();
    if (!Array.isArray(names) || !names.includes("political")) return hide("political-pass-inactive");
    for (const name of names) {
      if (name === "political") {
        layers.push({ name, clip, draw: output => {
          if (frame.drawTiles) frame.gpu.setDrawTiles(frame.drawTiles, frame.revision ?? frame);
          // Outdated tiles need their own colors: the live palette no longer has their features.
          if (navigation || frame.superseded) frame.gpu.setPalette(frame.palette, frame.paletteKey);
          frame.gpu.drawLayer({ ...output, transform: directTransform });
        } });
        continue;
      }
      const saved = retain ? retainedScene.passes.get(name) : null;
      const source = saved || h.getPassCanvas(name);
      const reference = saved?.reference || h.getPassReferenceTransform(name);
      const layout = saved?.layout || h.getPassLayout(name);
      if (!source || source.width <= 0 || source.height <= 0 || !validTransform(reference) || !validLayout(layout)) return unavailable(`pass-unavailable:${name}`);
      const scale = transform.k / reference.k;
      const x = transform.x - reference.x * scale, y = transform.y - reference.y * scale;
      const layerTransform = { a: scale * (saved?.scaleX || 1), d: scale * (saved?.scaleY || 1),
        e: (x - (layout.offsetX ?? 0) * scale) * dpr,
        f: (y - (layout.offsetY ?? 0) * scale) * dpr };
      if (!composedWithOverview && (layerTransform.e > 1e-6 || layerTransform.f > 1e-6
        || layerTransform.e + source.width * scale < width - 1e-6
        || layerTransform.f + source.height * scale < height - 1e-6)) {
        if (!(partialAllowed && saved)) return unavailable("pass-coverage");
        uncoveredPass = true;
      }
      const revision = saved?.revision ?? (revisions.get(name) || 0);
      passSnapshots.set(name, { width: source.width, height: source.height, reference: { ...reference }, layout: { ...layout }, revision });
      layers.push({ name: saved?.textureName || name, ...(retain ? { retained: true } : { canvas: source }), revision,
        transform: layerTransform, clip,
      });
    }
    const measuredCoverage = measureCoverage(frame, passSnapshots, names, transform, dpr, clip);
    if (navigation && measuredCoverage.politicalUncoveredRatio > 0) {
      if (!partialAllowed) return hide("direct-frame-coverage");
      uncoveredPass = true;
    }
    const outdated = partialAllowed && !navigation && frame.superseded;
    const clips = outdated ? [{ x: 0, y: 0, width, height }] : measuredCoverage.groundGaps;
    const worldBase = partialAllowed && clips.length ? h.getWorldBaseLayer?.(transform, dpr) : null;
    if (worldBase) {
      layers.splice(layers.findIndex(layer => layer.name === "political"), Number(!!outdated), { name: "world-base",
        draw: output => worldBase({ ...output, clips }) });
    }
    const start = performance.now();
    try {
      const reservedTextureBytes = politicalGpu.getStats().gpuTextureBytes;
      compositor.setTextureBudget(sceneTextureBudget());
      if (compositor.render({ width, height, layers, reservedTextureBytes, motionDpr: allowPartialPasses ? dpr : 1,
        preserveLayers: usingOverview || composedWithOverview }) === false) throw new Error("compositor rejected frame");
      if (!retain && publicationPreparation) {
        compositor.cancelPreparedLayers?.();
        publicationPreparation = { snapshot: snapshotPublication(transform), status: "consumed" };
      }
      if (!navigation && colorBaselineFrame !== frame) {
        h.capturePublishedColorBaseline?.({ overview: usingOverview });
        colorBaselineFrame = frame;
      }
      lastPresentationState = retain ? "retained" : "published";
      if (retain) retainedFrames++;
      else {
        if (published?.frame !== frame) publications++;
        published = { frame, names: [...names], passes: passSnapshots };
        if (overviewFrame && overviewFrame.sourceFrame === frame && overview?.frame !== overviewFrame) {
          const captured = compositor.captureRetainedLayers?.(layers, { reservedTextureBytes });
          if (captured) overview = { frame: overviewFrame, names: [...names], passes: new Map(captured.map(layer => [layer.sourceName,
            { ...passSnapshots.get(layer.sourceName), textureName: layer.name, scaleX: layer.scaleX, scaleY: layer.scaleY }])) };
        }
      }
      setVisible(transform, dpr);
      if (!navigation && !retain) compositor.scheduleMemoryCheck?.();
      partialPasses = uncoveredPass;
      fallbackReason = "";
      account();
      ({ politicalUncoveredRatio, passUncoveredRatios, sceneIncompleteRatio } = measuredCoverage);
      return !(uncoveredPass && !allowPartialPasses) && !(retain && holdPartialUntilExact);
    } catch (error) {
      cancelPublicationPreparation();
      account();
      return hide(/budget/i.test(error.message) ? "gpu-budget" : `render-failed: ${error.message}`);
    } finally {
      totalFrameMs += performance.now() - start;
    }
  }
  function clear() {
    cancelPublicationPreparation();
    hide("cleared");
    view = null;
    // Keep the shared GL alive: the raster owner may still own resident tiles.
    account();
  }
  function dispose() {
    if (disposed) return;
    releaseSurface();
    disposed = true;
    revisions.clear();
    fallbackReason = "disposed";
    view = null;
  }
  function getPresentationState() {
    return { active, usingOverview, fallbackReason,
      publicationPending: ["pending", "ready"].includes(publicationPreparation?.status) };
  }
  function getDiagnostics({ stageTimings } = {}) {
    if (stageTimings !== undefined) stageTimingsEnabled = stageTimings;
    const stats = compositor?.getStats() || {};
    return {
      budgets: { politicalTextureBytes: mapCanvas ? viewportBudget(POLITICAL_TEXTURE_LIMIT) : POLITICAL_TEXTURE_LIMIT,
        sceneTextureBytes: mapCanvas ? sceneTextureBudget() : SCENE_TEXTURE_LIMIT,
        hardSceneTextureBytes: POLITICAL_TEXTURE_HARD_LIMIT + 44 * RASTER_BUDGET_MAX_PIXELS,
        hardViewportPixels: RASTER_BUDGET_MAX_PIXELS },
      downgraded: stats.downgraded ?? false, textureScale: stats.textureScale ?? 1,
      ...getPresentationState(), frames: stats.frames || 0, textureUploads: stats.textureUploads || 0,
      bytes: (stats.gpuTextureBytes || 0) + (stats.outputSurfaceBytesEstimate || 0),
      gpuTextureBytes: stats.gpuTextureBytes || 0, outputSurfaceBytesEstimate: stats.outputSurfaceBytesEstimate || 0,
      lastFrameMs: stats.lastFrameMs || 0, totalFrameMs, view: view ? { ...view } : null,
      navigationDownscaled: !!stats.navigationDownscaled, scaledNavigationFrames: stats.scaledNavigationFrames || 0,
      presentationState: active ? lastPresentationState : "unavailable",
      publishedEpoch: published?.frame?.epoch ?? null, publications, retainedFrames,
      composedWithOverview, partialPasses, overviewReady: !!overview,
      politicalUncoveredRatio, passUncoveredRatios: { ...passUncoveredRatios }, sceneIncompleteRatio,
      coverageCalculations, stageTimingsEnabled, stageTimings: { coverage: { ...coverageTiming } },
      preparationError,
      preparedPassCount: stats.preparedPassCount || 0, preparedBytes: stats.preparedBytes || 0,
      privateTextureBytes: stats.privateTextureBytes || 0, maxUploadTaskMs: stats.maxUploadTaskMs || 0,
    };
  }
  return { prepareSurface, ensureGpu, createWorldBaseGpu, preparePublication, cancelPublicationPreparation, present,
    scheduleMemoryCheck: () => compositor?.scheduleMemoryCheck?.(),
    presentNavigation: (transform, navigationSnapshot, options) => present(transform, { ...options, navigationSnapshot }),
    notePassCommit, clear, dispose, getPresentationState, getDiagnostics, isActive: () => active };
}
