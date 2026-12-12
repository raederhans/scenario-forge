import { t } from "../../core/i18n.js";
import { captureGlobeSnapshot, ensurePaintContoursReady } from "../../core/map_renderer/public.js";
import { createTerritoryTools, describeTerritory } from "../territory_tools.js";
import { pageResourceBudget } from "../../core/runtime_resource_budget.js";
import { bakeGlobe } from "../../core/globe/globe_baker.js";
import { GLOBE_MAX_ZOOM, GLOBE_MIN_ZOOM } from "../../core/globe/globe_camera.js";
import { createGlobeView } from "../../core/globe/globe_view.js";
import { createGlobeBrush } from "../../core/globe/globe_brush.js";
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
  editing.append(paintBtn, badge);
  badge.setAttribute("aria-expanded", "false");
  badge.disabled = paintBtn.disabled = true;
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
  controls.append(labels, transport, minus, percent, plus, reset);
  footer.append(help, controls);
  footer.hidden = true;
  dialog.append(header, stage, footer);
  return { dialog, stage, title, badge, paintBtn, back, canvas, overlay, hover, help, labels, transport, notice, status, progress, footer, minus, percent, plus, reset };
}

function textureWidth(view) {
  // This is a user-initiated foreground view. Heavy scenarios alone can
  // exhaust the speculative prefetch budget before the globe is even opened.
  const lowMemory = navigator.deviceMemory && navigator.deviceMemory <= 4;
  return view.maxTextureSize >= 4096 && !lowMemory ? 4096 : 2048;
}

async function uploadSnapshot(snapshot, view, signal, onProgress, refresh = false) {
  const resource = Symbol("globe-bake");
  let width = textureWidth(view);
  for (;;) {
    let surface;
    try {
      pageResourceBudget.update(resource, { bitmaps: width * width * 2 });
      surface = await bakeGlobe(snapshot, { width, signal, onProgress, depth: view.depth });
      signal.throwIfAborted();
      if (refresh) await view.refresh(snapshot, surface, signal);
      else view.setTexture(surface);
      return;
    } catch (error) {
      if (signal.aborted || width <= 2048 || !surface) throw error;
      width = 2048;
    } finally {
      if (surface) surface.width = surface.height = 0;
      pageResourceBudget.release(resource);
    }
  }
}

export function openGlobePreview(trigger) {
  if (document.getElementById("globePreview")) return;
  const ui = buildPreview();
  const controller = new AbortController();
  const { signal } = controller;
  const ownEdits = new WeakSet();
  let view, snapshot, tools, brush, brushPanel, refreshJob, refreshTimer;
  function stopRefresh() {
    clearTimeout(refreshTimer);
    refreshJob?.abort();
  }
  function release() {
    controller.abort();
    stopRefresh();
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
    ui.paintBtn.disabled = ui.badge.disabled = true;
    ui.stage.querySelector(".globe-brush")?.remove();
    ui.dialog.dataset.stage = "error";
    ui.canvas.hidden = ui.overlay.hidden = ui.footer.hidden = ui.progress.hidden = true;
    ui.notice.hidden = false;
    ui.status.textContent = t(key, "ui");
    ui.back.focus({ preventScroll: true });
  }
  function displayError(error) {
    fail(error, "Globe preview requires WebGL 2. Check hardware acceleration and try again.");
  }
  ui.back.addEventListener("click", close);
  ui.dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (event.target !== ui.dialog) return;
    if (view?.cancelStroke()) return;
    if (view?.cancelArea() && (tools?.selectionShape || !tools?.mode)) return;
    if (brush?.tool) brush.useTool("");
    else if (tools?.mode) tools.escape();
    else close();
  });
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
    if (event.defaultPrevented || event.target.closest("input,select") || event.isComposing) return;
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

  async function prepare() {
    snapshot = await captureGlobeSnapshot({ signal });
    signal.throwIfAborted();
    if (snapshot.scenarioName) ui.title.textContent = t(snapshot.scenarioName, "geo");
    if (snapshot.regional) ui.title.textContent += " · " + t("Regional map", "ui");
    const { countries, cities, points, mapLabels } = snapshot.annotations;
    ui.labels.hidden = !(countries.length || cities.length || mapLabels.length || points.some(point => point.label));
    ui.transport.hidden = !(snapshot.transport.length || points.length);
    const hasOverlay = !ui.labels.hidden || points.length > 0;
    brush = createGlobeBrush({
      ownEdits, getSnapshot: () => snapshot, onColors: colors => view?.setBrushColors(colors),
      onChange: scheduleRefresh, onState: () => brushPanel.render(),
    });
    try {
      view = createGlobeView(ui.canvas, {
        snapshot, brush,
        overlay: ui.overlay,
        onHover,
        onPick: (hit, modifiers) => tools?.pick(hit, modifiers),
        getSelectionShape: () => tools?.busy || tools?.sampling ? null : tools?.selectionShape || "",
        onSelectArea: (ids, options) => tools?.add(ids, options),
        center: snapshot.center,
        onError: displayError,
        onZoom(zoom) {
          ui.percent.textContent = Math.round(zoom * 100) + "%";
          ui.minus.disabled = zoom <= GLOBE_MIN_ZOOM;
          ui.plus.disabled = zoom >= GLOBE_MAX_ZOOM;
        },
      });
    } catch (error) {
      displayError(error);
      return;
    }
    ui.dialog.dataset.stage = "baking";
    ui.status.textContent = t("Baking globe…", "ui");
    await uploadSnapshot(snapshot, view, signal, (value) => { ui.progress.value = value; });
    signal.throwIfAborted();
    brushPanel = createGlobeBrushPanel(ui, brush);
    tools = createTerritoryTools({
      mount: ui.stage, trigger: ui.badge, focus: ui.canvas, host: ui.dialog, ownEdits,
      cancelArea: () => view?.cancelArea(),
      getSnapshot: () => snapshot, onSelection: (ids, preview) => view.setSelection(ids, preview), onChange: refreshGlobe,
      onMode: (mode, previewing, shape) => {
        if (brush.tool) return;
        ui.help.textContent = t(shape ? "Parcels are selected by their center · Scroll to zoom"
          : previewing ? "Drag to rotate · Scroll to zoom · Esc cancel preview"
          : mode === "edit" ? "Ctrl+Z undo · Ctrl+Y redo · Esc leave tools"
          : "Click a country for details · Drag to rotate · Scroll to zoom", "ui");
      },
    });
    ui.badge.disabled = ui.paintBtn.disabled = false;
    ui.canvas.hidden = ui.footer.hidden = false;
    ui.overlay.hidden = !hasOverlay;
    ui.notice.hidden = true;
    ui.dialog.dataset.stage = "ready";
    ui.canvas.focus({ preventScroll: true });
  }
  prepare().catch((error) => fail(error, ui.dialog.dataset.stage === "preparing"
    ? "The map is not ready. Wait for it to load and try again." : "Could not open the globe. Try again."));
}
