import { t } from "../../core/i18n.js";
import { captureGlobeSnapshot, ensurePaintContoursReady } from "../../core/map_renderer/public.js";
import { createTerritoryTools, describeTerritory, worldTerritory } from "../territory_tools.js";
import { pageResourceBudget } from "../../core/runtime_resource_budget.js";
import { bakeGlobe } from "../../core/globe/globe_baker.js";
import { GLOBE_MAX_ZOOM, GLOBE_MIN_ZOOM, GLOBE_TERRAIN_MAX_ZOOM } from "../../core/globe/globe_camera.js";
import { acquireGlobeContext, createGlobeView, startGlobeProgram } from "../../core/globe/globe_view.js";
import { createGlobeBrush } from "../../core/globe/globe_brush.js";
import { createGlobeCinemaPanel } from "./globe_cinema_panel.js";
import { createGlobeEnvironmentPanel } from "./globe_environment_panel.js";
import { createGlobeTerrainPanel } from "./globe_terrain_panel.js";
import { createGlobeBrushPanel } from "./globe_brush_panel.js";
import { createButton } from "../components/button.js";
import { createUiIcon } from "../components/ui_icons.js";
import { applyDialogContract, restoreFocusOrigin } from "../ui_contract.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function control(id, key, icon, showLabel = false) {
  const label = t(key, "ui");
  const button = createButton({ id, className: "globe-control", title: label, ariaLabel: label });
  button.append(createUiIcon(icon, { size: 18 }));
  if (showLabel) button.append(element("span", "", label));
  return button;
}

function buildPreview() {
  const dialog = element("dialog", "globe-viewer");
  dialog.id = "globePreview";
  applyDialogContract(dialog, { labelledBy: "globeTitle" });
  const header = element("header", "globe-header");
  const back = control("globeBackBtn", "Back to editor", "chevron-left", true);
  const title = element("h2", "globe-title", t("Globe preview", "ui"));
  title.id = "globeTitle";
  const badge = control("globeTerritoryBtn", "Countries and territories", "territory", true);
  const paintBtn = control("globePaintBtn", "Paint parcels", "paint", true);
  paintBtn.setAttribute("aria-pressed", "false");
  const editing = element("div", "globe-actions");
  const terrainBtn = control("globeTerrainBtn", "Terrain view", "physical", true);
  terrainBtn.setAttribute("aria-pressed", "false");
  const cinemaBtn = control("globeCinemaBtn", "Cinema mode", "film", true);
  editing.append(terrainBtn, cinemaBtn, paintBtn, badge);
  badge.setAttribute("aria-expanded", "false");
  terrainBtn.disabled = cinemaBtn.disabled = badge.disabled = paintBtn.disabled = true;
  header.append(back, title, editing);

  const stage = element("div", "globe-stage");
  const canvas = element("canvas", "globe-canvas");
  canvas.id = "globeCanvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", t("Globe preview", "ui"));
  canvas.setAttribute("aria-description", t("Use the arrow keys to rotate, + and − to zoom, and Home to reset.", "ui"));
  canvas.hidden = true;
  const overlay = element("canvas", "globe-annotations");
  overlay.id = "globeAnnotations";
  overlay.setAttribute("aria-hidden", "true");
  overlay.hidden = true;
  const notice = element("div", "globe-notice");
  const status = element("div", "globe-status", t("Preparing globe…", "ui"));
  status.setAttribute("role", "status");
  const progress = element("progress", "globe-progress");
  progress.setAttribute("aria-label", t("Baking globe…", "ui"));
  notice.append(status, progress);
  const hover = element("div", "globe-hover");
  hover.id = "globeHover";
  hover.hidden = true;
  stage.append(canvas, overlay, hover, notice);

  const footer = element("footer", "globe-footer");
  const help = element("span", "globe-hint", t("Click a country for details · Drag to rotate · Scroll to zoom", "ui"));
  const controls = element("div", "globe-controls");
  const environmentBtn = control("globeEnvironmentBtn", "Environment", "daynight", true);
  const labels = control("globeLabelsBtn", "Labels", "country-names", true);
  const transport = control("globeTransportBtn", "Transport", "transport", true);
  transport.setAttribute("aria-controls", canvas.id + " " + overlay.id);
  transport.setAttribute("aria-pressed", "true");
  labels.setAttribute("aria-controls", overlay.id);
  labels.setAttribute("aria-pressed", "true");
  labels.title = t("City and map labels from the labels pass", "ui");
  const minus = control("globeZoomOut", "Zoom out", "minus");
  const percent = element("span", "globe-percent");
  const plus = control("globeZoomIn", "Zoom in", "plus");
  const reset = control("globeResetBtn", "Reset View", "reset-view", true);
  controls.append(environmentBtn, labels, transport, minus, percent, plus, reset);
  footer.append(help, controls);
  footer.hidden = true;
  dialog.append(header, stage, footer);
  return { dialog, stage, title, badge, paintBtn, terrainBtn, cinemaBtn, back, canvas, overlay, hover, help, environmentBtn, labels, transport, notice, status, progress, footer, minus, percent, plus, reset };
}

function textureWidth(view) {
  // This is a user-initiated foreground view. Heavy scenarios alone can
  // exhaust the speculative prefetch budget before the globe is even opened.
  const lowMemory = globalThis.navigator?.deviceMemory <= 4;
  return view.maxTextureSize >= 4096 && !lowMemory ? 4096 : 2048;
}

async function uploadSnapshot(snapshot, view, signal, onProgress, refresh = false) {
  const resource = Symbol("globe-bake");
  let width = textureWidth(view);
  for (;;) {
    let surface;
    try {
      pageResourceBudget.update(resource, { bitmaps: width * width * 2 });
      surface = await bakeGlobe(snapshot, {
        width, signal, onProgress, depth: view.depth,
        onSurfaceMask: refresh ? undefined : view.environment.setMask,
      });
      signal.throwIfAborted();
      if (refresh) await view.refresh(snapshot, surface, signal);
      else view.setTexture(surface);
      return;
    } catch (error) {
      if (signal.aborted || width <= 2048 || !surface) throw error;
      if (!refresh) view.environment.compact();
      width = 2048;
    } finally {
      if (surface) surface.width = surface.height = 0;
      pageResourceBudget.release(resource);
    }
  }
}

let closingContext = null;

function releaseUnusedContext(context) {
  if (context.isContextLost()) return;
  context.canvas.width = context.canvas.height = 1;
  context.getExtension("WEBGL_lose_context")?.loseContext();
}

// Resizing or explicitly losing a context while its driver is linking waits
// synchronously for the compiler. Detach the dialog immediately and retire
// this small, unused context before allowing a new WebGL preview to start.
async function retireCompilingContext(context, program) {
  try {
    await program.wait();
  } catch {
    // If a driver never signals completion, drop the handles without a
    // blocking resize or loss call. The detached canvas can be collected.
    return;
  } finally {
    program.dispose();
  }
  releaseUnusedContext(context);
}

export function openGlobePreview(trigger, { lightweight = false } = {}) {
  if (document.getElementById("globePreview")) return;
  const ui = buildPreview();
  const controller = new AbortController();
  const { signal } = controller;
  const ownEdits = new WeakSet();
  let view, snapshot, tools, brush, brushPanel, environmentPanel, terrainPanel, cinemaPanel, refreshJob, refreshTimer;
  let pendingContext, pendingProgram;
  function stopRefresh() {
    clearTimeout(refreshTimer);
    refreshJob?.abort();
  }
  function releasePendingContext() {
    const program = pendingProgram;
    pendingProgram = null;
    const context = pendingContext;
    pendingContext = null;
    if (!context) return;
    if (!program) return releaseUnusedContext(context);
    const closing = retireCompilingContext(context, program).catch(error => console.warn("[globe] Context release failed.", error));
    closingContext = closing;
    closing.then(() => { if (closingContext === closing) closingContext = null; });
  }
  function release() {
    controller.abort();
    stopRefresh();
    releasePendingContext();
    tools?.dispose();
    view?.dispose();
    view = null;
  }
  function close() {
    release();
    ui.dialog.close();
    ui.dialog.remove();
    restoreFocusOrigin(trigger);
  }
  function fail(error, key) {
    if (signal.aborted) return;
    release();
    console.warn("[globe]", error);
    ui.terrainBtn.disabled = ui.cinemaBtn.disabled = ui.paintBtn.disabled = ui.badge.disabled = true;
    ui.stage.querySelector(".globe-brush")?.remove();
    ui.dialog.dataset.stage = "error";
    ui.canvas.hidden = ui.overlay.hidden = ui.footer.hidden = ui.progress.hidden = true;
    ui.notice.hidden = false;
    ui.status.textContent = t(key, "ui");
    ui.back.focus({ preventScroll: true });
  }
  function displayError(error) {
    if (signal.aborted) return;
    fail(error, "The 3D preview stopped. You can continue in view-only mode.");
    const retry = control("globeLiteBtn", "Open lightweight globe", "globe", true);
    retry.addEventListener("click", () => {
      close();
      openGlobePreview(trigger, { lightweight: true });
    }, { once: true });
    ui.notice.append(retry);
  }
  ui.back.addEventListener("click", close);
  ui.dialog.addEventListener("close", () => {
    if (ui.dialog.isConnected) close();
  }, { once: true });
  function dismissPreviewLayer() {
    return cinemaPanel?.escape() || environmentPanel?.hide(true) || terrainPanel?.leave();
  }
  ui.dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (event.target !== ui.dialog) return;
    if (dismissPreviewLayer()) return;
    if (view?.cancelStroke?.()) return;
    if (view?.cancelArea?.() && (tools?.selectionShape || !tools?.mode)) return;
    if (brush?.tool) brush.useTool("");
    else if (tools?.mode) tools.escape();
    else close();
  });
  function syncEditing() {
    const editing = !!brush?.tool || tools?.mode === "edit";
    if (editing) environmentPanel?.hide();
    ui.terrainBtn.disabled = ui.cinemaBtn.disabled = ui.environmentBtn.disabled = editing;
    view?.environment.setEditing(editing);
  }
  function switchBrush(tool) {
    if (!brush || tools?.busy || signal.aborted) return;
    view.cancelArea();
    if (tools?.mode) tools.close();
    brush.useTool(tool);
    ui.canvas.focus({ preventScroll: true });
  }
  // Native modality keeps the editor inert. Keep its document-level shortcuts
  // out of the preview as well, including undo, save and pending tool actions.
  ui.dialog.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.defaultPrevented || event.isComposing) return;
    // Handle nested exits before a native dialog cancel, which may no longer
    // be cancelable after consecutive Escape presses.
    if (event.key === "Escape" && (cinemaPanel?.active || terrainPanel?.active)) {
      event.preventDefault();
      if (!event.repeat) dismissPreviewLayer();
      return;
    }
    if (event.target.closest("input,select")) return;
    if (cinemaPanel?.active) {
      if (event.key === " " && event.target === ui.canvas) {
        event.preventDefault();
        if (!event.repeat) cinemaPanel.toggle();
      }
      return;
    }
    if (terrainPanel?.active) return;
    const key = event.key.toLowerCase();
    if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.repeat && event.target === ui.canvas) {
      const tool = { b: "paint", e: "erase", i: "sample" }[key];
      if (tool) {
        event.preventDefault();
        switchBrush(tool);
        return;
      }
    }
    if ((!brush?.tool && tools?.mode !== "edit") || !(event.metaKey || event.ctrlKey)) return;
    if (key === "z" || key === "y") {
      event.preventDefault();
      if (event.repeat) return;
      const redo = event.shiftKey || key === "y";
      if (brush?.tool) brush.history(redo);
      else tools.action(redo ? "redo" : "undo");
    }
  });
  ui.paintBtn.addEventListener("click", () => switchBrush(brush?.tool ? "" : "paint"));
  ui.badge.addEventListener("click", () => {
    if (brush?.tool) brush.useTool("");
    if (tools?.mode) tools.close();
    else tools?.open("edit");
  });
  ui.dialog.addEventListener("keyup", (event) => event.stopPropagation());
  ui.minus.addEventListener("click", () => view?.zoomBy(0.8));
  ui.plus.addEventListener("click", () => view?.zoomBy(1.25));
  ui.reset.addEventListener("click", () => view?.reset());
  for (const key of ["labels", "transport"]) {
    const button = ui[key];
    button.addEventListener("click", () => {
      const visible = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(visible));
      view?.setLayerVisible(key, visible);
      ui.canvas.focus({ preventScroll: true });
    });
  }
  ui.dialog.dataset.stage = "preparing";
  document.body.append(ui.dialog);
  ui.dialog.showModal();

  let hoverKey = "";
  function onHover(hit, pos) {
    if (!hit || tools?.busy) {
      ui.hover.hidden = true;
      hoverKey = "";
      return;
    }
    const key = hit.id + "|" + (hit.city?.id || "");
    if (hoverKey !== key) {
      const { name, place, color } = describeTerritory(hit);
      const caption = element("strong", "", name);
      ui.hover.replaceChildren(caption);
      if (place && place !== name) ui.hover.append(element("span", "", place));
      ui.hover.style.borderLeftColor = color || "#9bc8eb";
      hoverKey = key;
    }
    ui.hover.hidden = false;
    const { offsetWidth: w, offsetHeight: h } = ui.hover;
    const x = pos.x + w + 22 > ui.canvas.clientWidth ? pos.x - w - 14 : pos.x + 14;
    const y = pos.y + h + 26 > ui.canvas.clientHeight ? pos.y - h - 12 : pos.y + 16;
    ui.hover.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
  }

  // Consecutive strokes share one background bake. A superseded bake can
  // never replace a newer project snapshot or clear its pending colors.
  function scheduleRefresh() {
    stopRefresh();
    ui.dialog.dataset.stage = "updating";
    refreshTimer = setTimeout(refreshGlobe, 400);
  }

  async function refreshGlobe() {
    stopRefresh();
    refreshJob = new AbortController();
    const signal = refreshJob.signal;
    ui.dialog.dataset.stage = "updating";
    onHover(null);
    try {
      await ensurePaintContoursReady();
      signal.throwIfAborted();
      const next = await captureGlobeSnapshot({ signal });
      signal.throwIfAborted();
      await uploadSnapshot(next, view, signal, undefined, true);
      signal.throwIfAborted();
      snapshot = next;
      brush.baked();
      if (tools.preview) view.setSelection(tools.ids, tools.preview);
      ui.dialog.dataset.stage = "ready";
    } catch (error) {
      if (!signal.aborted) fail(error, "Edits applied. Reopen the globe to refresh the map.");
    }
  }

  function onZoom(zoom) {
    ui.percent.textContent = Math.round(zoom * 100) + "%";
    ui.minus.disabled = zoom <= GLOBE_MIN_ZOOM;
    ui.plus.disabled = zoom >= (view?.terrain?.active ? GLOBE_TERRAIN_MAX_ZOOM : GLOBE_MAX_ZOOM);
  }

  async function prepareCanvas() {
    releasePendingContext();
    brush = null;
    // An acquired WebGL canvas cannot change context type, including after
    // driver or shader initialization failure. Retain its keyboard/ARIA contract.
    const replacement = ui.canvas.cloneNode(false);
    ui.canvas.replaceWith(replacement);
    ui.canvas = replacement;
    for (const control of [ui.environmentBtn, ui.transport]) {
      control.hidden = true;
    }
    ui.dialog.dataset.renderer = "canvas";
    ui.dialog.dataset.stage = "baking";
    ui.status.textContent = t("Baking globe…", "ui");
    ui.badge.parentElement.replaceChildren(element("span", "globe-mode", t("Lightweight globe · View only", "ui")));
    const { createCanvasGlobeView } = await import("../../core/globe/globe_canvas_view.js");
    signal.throwIfAborted();
    const resource = Symbol("canvas-globe-bake");
    let surface, pick = 0;
    try {
      const width = globalThis.navigator?.deviceMemory <= 4 ? 1536 : 2048;
      pageResourceBudget.update(resource, { bitmaps: width * width * 2 });
      surface = await bakeGlobe(snapshot, { width, signal, onProgress: value => { ui.progress.value = value; } });
      signal.throwIfAborted();
      ui.canvas.hidden = ui.footer.hidden = false;
      ui.overlay.hidden = ui.labels.hidden;
      ui.notice.hidden = true;
      view = createCanvasGlobeView(ui.canvas, {
        snapshot, surface, overlay: ui.overlay, onHover, onZoom,
        onError: error => fail(error, "Could not open the globe. Try again."),
        async onPick(hit) {
          const request = ++pick;
          const code = describeTerritory(hit)?.code;
          if (!code) return;
          try {
            const { openCountryDossierForCode } = await import("../country_dossier.js");
            if (signal.aborted || request !== pick) return;
            await openCountryDossierForCode(code, {
              host: ui.dialog, trigger: ui.canvas, signal, readOnly: true,
              isCurrent: () => request === pick,
              getTerritory: () => worldTerritory(snapshot, code),
            });
          } catch (error) {
            if (!signal.aborted && request === pick) console.warn("[globe] Dossier unavailable", error);
          }
        },
      });
      ui.dialog.dataset.stage = "ready";
      ui.canvas.focus({ preventScroll: true });
    } finally {
      if (surface) surface.width = surface.height = 0;
      pageResourceBudget.release(resource);
    }
  }

  async function prepare() {
    if (!lightweight && closingContext) {
      await closingContext;
      signal.throwIfAborted();
    }
    let context = pendingContext = lightweight ? null : acquireGlobeContext(ui.canvas);
    if (context) {
      try {
        pendingProgram = startGlobeProgram(context);
      } catch {
        releasePendingContext();
        context = null;
      }
    }
    snapshot = await captureGlobeSnapshot({ signal, lightweight: !context });
    signal.throwIfAborted();
    if (snapshot.scenarioName) ui.title.textContent = t(snapshot.scenarioName, "geo");
    if (snapshot.regional) ui.title.textContent += " · " + t("Regional map", "ui");
    const { countries, cities, points, mapLabels } = snapshot.annotations;
    ui.labels.hidden = !(countries.length || cities.length || mapLabels.length || points.some(point => point.label));
    ui.transport.hidden = !(snapshot.transport.length || points.length);
    if (!context) return prepareCanvas();
    const hasOverlay = !ui.labels.hidden || points.length > 0;
    brush = createGlobeBrush({
      ownEdits, getSnapshot: () => snapshot, onColors: colors => view?.setBrushColors(colors),
      onChange: scheduleRefresh, onState: () => { brushPanel.render(); syncEditing(); },
    });
    try {
      if (pendingProgram) await pendingProgram.wait(signal);
      signal.throwIfAborted();
      view = createGlobeView(ui.canvas, {
        context, snapshot, brush, preparedProgram: pendingProgram,
        overlay: ui.overlay,
        onHover,
        onPick: (hit, modifiers) => tools?.pick(hit, modifiers),
        getSelectionShape: () => tools?.busy || tools?.sampling ? null : tools?.selectionShape || "",
        onSelectArea: (ids, options) => tools?.add(ids, options),
        center: snapshot.center,
        onError: displayError,
        onZoom,
      });
      pendingContext = null;
      pendingProgram = null;
    } catch {
      if (signal.aborted) return;
      return prepareCanvas();
    }
    ui.dialog.dataset.renderer = "webgl2";
    ui.dialog.dataset.stage = "baking";
    ui.status.textContent = t("Baking globe…", "ui");
    await uploadSnapshot(snapshot, view, signal, (value) => { ui.progress.value = value; });
    signal.throwIfAborted();
    environmentPanel = createGlobeEnvironmentPanel(ui, view.environment, signal);
    brushPanel = createGlobeBrushPanel(ui, brush);
    tools = createTerritoryTools({
      mount: ui.stage, trigger: ui.badge, focus: ui.canvas, host: ui.dialog, ownEdits,
      cancelArea: () => view?.cancelArea(),
      getSnapshot: () => snapshot, onSelection: (ids, preview) => view.setSelection(ids, preview), onChange: refreshGlobe,
      onMode: (mode, previewing, shape) => {
        syncEditing();
        if (brush.tool || terrainPanel?.active) return;
        ui.help.textContent = t(shape ? "Parcels are selected by their center · Scroll to zoom"
          : previewing ? "Drag to rotate · Scroll to zoom · Esc cancel preview"
          : mode === "edit" ? "Ctrl+Z undo · Ctrl+Y redo · Esc leave tools"
          : "Click a country for details · Drag to rotate · Scroll to zoom", "ui");
      },
    });
    function prepareViewingMode() {
      environmentPanel.hide();
      view.cancelArea();
      // A country dossier can still be loading while tools.mode is empty.
      // Invalidate its request and clear any selection before changing views.
      if (!terrainPanel?.active) tools.close();
    }
    terrainPanel = createGlobeTerrainPanel(ui, view, signal, prepareViewingMode);
    cinemaPanel = createGlobeCinemaPanel(ui, view, signal, prepareViewingMode);
    ui.terrainBtn.disabled = ui.cinemaBtn.disabled = ui.badge.disabled = ui.paintBtn.disabled = false;
    ui.canvas.hidden = ui.footer.hidden = false;
    ui.overlay.hidden = !hasOverlay;
    ui.notice.hidden = true;
    ui.dialog.dataset.stage = "ready";
    ui.canvas.focus({ preventScroll: true });
  }
  prepare().catch((error) => fail(error, ui.dialog.dataset.stage === "preparing"
    ? "The map is not ready. Wait for it to load and try again." : "Could not open the globe. Try again."));
}
