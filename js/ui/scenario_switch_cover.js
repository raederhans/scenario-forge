import { flushRenderBoundary, requestRender } from "../core/render_boundary.js";
import { getPoliticalIdRasterDiagnostics } from "../core/map_renderer/public.js";

// A frame can be presented before the target's political data is installed.
// Match the pixels, not just the active scenario or the last fetch.
export function isScenarioFrameReady(state, id, requestId) {
  const cache = state.renderPassCache;
  const frame = cache?.lastFrame;
  if (state.scenarioApplyInFlight || state.activeScenarioId !== id
    || state.latestScenarioApplyRequestId !== requestId || !state.firstVisibleFramePainted
    || !frame?.presented || frame.frameMode !== "exact" || cache.dirty?.political
    || frame.scenarioId !== id || frame.requestId !== requestId
    || frame.sceneGeneration !== state.sceneGeneration
    || frame.scenarioDataGeneration !== state.scenarioDataGeneration
    || frame.colorRevision !== state.colorRevision
    || !state.landData?.features?.length) return false;
  const view = state.zoomTransform;
  if (view && !["k", "x", "y"].every(key => Math.abs(view[key] - frame.transform?.[key]) < 1e-5)) return false;
  if (!state.activeScenarioManifest?.detail_chunk_manifest_url) return true;
  const chunks = state.runtimeChunkLoadState;
  return !!(chunks?.selectionVersion > 0 && frame.selectionVersion === chunks.selectionVersion
    && !chunks.pendingPromotion && !chunks.pendingVisualPromotion && !chunks.promotionCommitInFlight
    && frame.politicalReady && state.scenarioPoliticalChunkData?.features?.length);
}

export function hasPublishedView(raster, view) {
  if (!raster?.selected) return true;
  if (raster.displayState === "preparing" || raster.gpu?.pendingFrameReady) return false;
  if (raster.actualBackend !== "raster") return true;
  const scene = raster.scene;
  if (scene?.publicationPending || scene?.partialPasses || !scene?.view) return false;
  return Math.abs(scene.view.k - (view?.k ?? 1)) < 1e-6
    && Math.abs(scene.view.x - (view?.x ?? 0)) < 0.5
    && Math.abs(scene.view.y - (view?.y ?? 0)) < 0.5;
}

export function waitForScenarioFrame(state, id, requestId, signal, timeoutMs = 20000) {
  return new Promise(resolve => {
    let frame, requested = false;
    const stop = result => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      signal.removeEventListener("abort", abort);
      resolve(result);
    };
    const abort = () => stop("superseded");
    const timer = setTimeout(() => {
      if (signal.aborted || state.latestScenarioApplyRequestId !== requestId || state.activeScenarioId !== id) abort();
      else stop("timeout");
    }, timeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    function check() {
      if (signal.aborted || state.latestScenarioApplyRequestId !== requestId || state.activeScenarioId !== id) {
        return abort();
      }
      if (isScenarioFrameReady(state, id, requestId)
        && hasPublishedView(getPoliticalIdRasterDiagnostics(), state.zoomTransform)) return stop("ready");
      // The dispatcher already requested a frame. Ask once more only when
      // data arrived later or the opening camera changed after that request.
      if (!requested && (!state.activeScenarioManifest?.detail_chunk_manifest_url
        || state.scenarioPoliticalChunkData?.features?.length)) {
        requested = true;
        requestRender("scenario-switch-ready");
      }
      frame = requestAnimationFrame(check);
    }
    frame = requestAnimationFrame(check);
  });
}

export function showScenarioSwitchCover(label, signal) {
  const map = document.getElementById("mapContainer");
  if (!map?.getBoundingClientRect || signal.aborted) return null;
  const dialog = document.createElement("dialog");
  if (!dialog.showModal) return null;
  const status = document.createElement("span");
  status.textContent = label + "…";
  status.setAttribute("role", "status");
  dialog.className = "scenario-switch-cover";
  dialog.setAttribute("aria-label", status.textContent);
  dialog.addEventListener("cancel", event => event.preventDefault());
  dialog.addEventListener("keydown", event => event.stopPropagation());
  const canvas = document.createElement("canvas");
  const fit = () => {
    const rect = map.getBoundingClientRect();
    Object.assign(dialog.style, { left: rect.left + "px", top: rect.top + "px",
      width: rect.width + "px", height: rect.height + "px" });
  };
  fit();
  try {
    const gpu = document.getElementById("map-scene-canvas");
    // The WebGL drawing buffer is transient. Copy immediately after a redraw.
    if (gpu && gpu.style.display !== "none") flushRenderBoundary("scenario-switch-snapshot");
    const source = gpu?.isConnected && gpu.style.display !== "none" ? gpu : document.getElementById("colorCanvas");
    if (source?.width && source.height) {
      const scale = Math.min(1, Math.sqrt(2400000 / (source.width * source.height)));
      canvas.width = Math.round(source.width * scale);
      canvas.height = Math.round(source.height * scale);
      const context = canvas.getContext("2d");
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      dialog.append(canvas);
      for (const id of ["lineCanvas", "mapTitleCanvas"]) {
        const layer = document.getElementById(id);
        if (!layer?.width || !layer.height || layer.hidden || layer.style.display === "none") continue;
        context.drawImage(layer, 0, 0, canvas.width, canvas.height);
      }
    }
  } catch { /* A lost surface leaves the opaque neutral background. */ }
  dialog.append(status);
  document.body.append(dialog);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    window.removeEventListener("resize", fit);
    dialog.close();
    dialog.remove();
    canvas.width = canvas.height = 0;
  };
  signal.addEventListener("abort", close, { once: true });
  window.addEventListener("resize", fit);
  try { dialog.showModal(); } catch { close(); return null; }
  return close;
}
