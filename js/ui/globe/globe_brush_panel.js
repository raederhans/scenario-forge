import { state } from "../../core/state.js";
import { callRuntimeHook } from "../../core/state/index.js";
import { markDirty } from "../../core/dirty_state.js";
import { PALETTE_THEMES } from "../../core/state_defaults.js";
import { normalizeHexColor } from "../../core/color_hex_utils.js";
import { t } from "../../core/i18n.js";
import { createButton } from "../components/button.js";
import { createUiIcon } from "../components/ui_icons.js";

const tr = key => t(key, "ui");
const toolKeys = { paint: "Brush", erase: "Eraser", sample: "Pick color" };

function element(tag, name, ...children) {
  const node = document.createElement(tag);
  node.className = name;
  node.append(...children);
  return node;
}

function button(icon, key, action, shortcut = "") {
  const label = tr(key);
  const title = shortcut ? label + " (" + shortcut + ")" : label;
  const node = createButton({ title, ariaLabel: label, className: "globe-control" });
  node.dataset.action = action;
  node.append(createUiIcon(icon, { size: 17 }));
  if (shortcut) node.append(element("span", "", label));
  return node;
}

export function createGlobeBrushPanel({ stage, canvas, paintBtn, help }, brush) {
  const title = tr("Paint parcels");
  const undo = button("undo", "Undo", "undo");
  const redo = button("redo", "Redo", "redo");
  const close = button("close", "Close", "close");
  const header = element("div", "gb-row gb-header", element("strong", "", title), undo, redo, close);
  const modes = element("div", "gb-row gb-modes",
    button("paint", toolKeys.paint, "paint", "B"), button("eraser", toolKeys.erase, "erase", "E"),
    button("eyedropper", toolKeys.sample, "sample", "I"));
  const color = element("input", "gb-color");
  color.type = "color";
  color.id = "globeBrushColor";
  color.setAttribute("aria-label", tr("Selected color"));
  const hex = element("span", "gb-hex");
  const swatches = element("div", "gb-row gb-swatches");
  swatches.setAttribute("aria-label", tr("Quick Colors"));
  const palette = element("div", "gb-row gb-palette", element("label", "gb-row gb-current", color, hex), swatches);
  const protect = element("input", "");
  protect.type = "checkbox";
  protect.checked = !!state.onlyUnpainted;
  const protection = element("label", "gb-row gb-protect", protect, tr("Paint only unpainted regions"));
  const root = element("section", "globe-brush", header, modes, palette, protection);
  root.hidden = true;
  root.setAttribute("aria-label", title);
  stage.append(root);

  function render() {
    const tool = brush.tool;
    paintBtn.setAttribute("aria-pressed", String(!!tool));
    root.hidden = !tool;
    canvas.dataset.brush = tool;
    if (!tool) {
      help.textContent = tr("Click a country for details · Drag to rotate · Scroll to zoom");
      return;
    }
    help.textContent = tr(tool === "sample" ? "Click land to pick its color · Space-drag to rotate · Esc to exit"
      : tool === "erase" ? "Drag to restore parcels · Space-drag to rotate · Esc to exit"
      : "Drag to paint · Alt to pick a color · Space-drag to rotate · Esc to exit");
    undo.disabled = !brush.canUndo;
    redo.disabled = !brush.canRedo;
    for (const node of modes.children) node.setAttribute("aria-pressed", String(node.dataset.action === tool));
    color.value = brush.color;
    hex.textContent = brush.color.toUpperCase();
    const colors = new Set([...(state.recentColors || []), ...(state.paletteQuickSwatches || []).map(item => item.color),
      ...(PALETTE_THEMES[state.currentPaletteTheme] || [])].map(normalizeHexColor).filter(Boolean));
    swatches.replaceChildren(...[...colors].slice(0, 6).map(value => {
      const label = value.toUpperCase();
      const swatch = createButton({ className: "gb-swatch", title: label, ariaLabel: label });
      swatch.style.backgroundColor = value;
      swatch.dataset.color = value;
      swatch.setAttribute("aria-pressed", String(brush.color === value));
      return swatch;
    }));
  }

  function focus() {
    canvas.focus({ preventScroll: true });
  }
  root.addEventListener("click", event => {
    const control = event.target.closest("button");
    if (!control) return;
    const { action, color } = control.dataset;
    if (color) brush.choose(color);
    else if (action === "undo" || action === "redo") brush.history(action === "redo");
    else brush.useTool(action === "close" ? "" : action);
    focus();
  });
  color.addEventListener("input", () => brush.choose(color.value));
  color.addEventListener("change", focus);
  protect.addEventListener("change", () => {
    state.onlyUnpainted = protect.checked;
    markDirty("only-unpainted");
    callRuntimeHook(state, "updatePaintModeUIFn");
    focus();
  });
  return { render };
}
