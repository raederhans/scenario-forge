import { t } from "../core/i18n.js";
import { createButton } from "./components/button.js";
import { createUiIcon } from "./components/ui_icons.js";

const tr = key => t(key, "ui");
function element(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function button(action, key, icon, iconOnly = false) {
  const label = tr(key);
  const node = createButton({ className: "tt-button", title: label, ariaLabel: label });
  node.dataset.action = action;
  if (icon) node.append(createUiIcon(icon, { size: 16 }));
  if (!iconOnly) node.append(label);
  return node;
}

function createSelectionControls() {
  const point = button("point", "Click", "pointer");
  const rect = button("rect", "Box", "box-select");
  const lasso = button("lasso", "Lasso", "lasso");
  const expand = button("expand", "Add ring", "expand-selection");
  const domestic = button("domestic", "Inside borders");
  const connected = button("connected", "Connected");
  rect.title = tr("Box") + " · Ctrl/⌘";
  lasso.title = tr("Lasso") + " · Ctrl/⌘ + Shift";
  expand.title = tr("Add one ring of parcels sharing a border, including across countries.");
  domestic.title = tr("Add one ring without crossing any current country border.");
  connected.title = tr("Add all parcels connected to the last pick within its current country.");
  const row = element("div", "tt-row tt-shapes", point, rect, lasso);
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", tr("Select parcels"));
  const growth = element("div", "tt-row tt-growth", expand, domestic, connected);
  growth.setAttribute("role", "group");
  growth.setAttribute("aria-label", tr("Extend selection"));
  const lastRing = element("span", "tt-ring-count");
  const shrink = button("shrink", "Undo expansion", "minus");
  const ring = element("div", "tt-row tt-ring", lastRing, shrink);
  function render(shape, ringSize, size, busy, canConnect) {
    for (const control of [point, rect, lasso]) {
      control.disabled = busy;
      control.setAttribute("aria-pressed", String(control.dataset.action === (shape || "point")));
    }
    expand.disabled = domestic.disabled = !size || busy;
    connected.disabled = !canConnect || busy;
    ring.hidden = !ringSize;
    shrink.disabled = busy;
    lastRing.textContent = ringSize ? t("Added {count} parcels", "ui", { count: ringSize }) : "";
  }
  return { row, growth, ring, render };
}

function createRegionChoices() {
  const choices = element("div", "tt-choices");
  const label = tr("Select by region");
  const root = element("div", "tt-regions", element("span", "tt-region-label", label), choices);
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", label);
  let previous;
  function render(regions, selected, busy) {
    root.hidden = !regions.length;
    if (previous !== regions) {
      previous = regions;
      choices.replaceChildren(...regions.map(({ key, name, ids }) => {
        const source = tr(key.startsWith("district:") ? "Scenario" : "Geography");
        const label = source + " · " + t("{region} · {count} parcels", "ui", { region: name, count: ids.length });
        const node = createButton({ className: "tt-button tt-region", title: label, ariaLabel: label });
        node.dataset.action = "region";
        node.dataset.region = key;
        node.append(element("span", "tt-region-source", source), element("span", "tt-region-name", name),
          element("span", "tt-region-count", String(ids.length)));
        return node;
      }));
    }
    regions.forEach(({ ids }, i) => {
      const node = choices.children[i];
      node.disabled = busy;
      node.setAttribute("aria-pressed", String(ids.every(id => selected.has(id))));
    });
  }
  return { root, render };
}

// Both map surfaces share the same controls. The caller owns the selection,
// history and camera, and supplies a fresh state after each operation.
export function createTerritoryPanel({ mount, countries, initialColor, globe, onAction }) {
  const root = element("section", "territory-tools");
  root.hidden = true;
  root.setAttribute("aria-label", tr("Countries and territories"));
  const title = element("h3", "tt-title", createUiIcon("territory"), tr("Countries and territories"));
  const close = button("close", "Close", "close", true);
  const header = element("div", "tt-header", title, close);
  const inspect = button("inspect", "Country dossier", "info");
  const edit = button("edit", "Edit parcels", "borders");
  const modes = element("div", "tt-modes", inspect, edit);
  const hint = element("div", "tt-hint");
  const swatch = element("span", "tt-swatch");
  const name = element("strong", "tt-name");
  const place = element("div", "tt-place");
  const info = button("dossier", "Country dossier", "external-link", true);
  const picked = element("div", "tt-picked", swatch, element("div", "tt-identity", name, place), info);
  const regionChoices = createRegionChoices();
  const shapes = createSelectionControls();
  const count = element("strong", "tt-count");
  count.setAttribute("aria-live", "polite");
  const entire = button("entire", "Select whole country");
  const clear = button("clear", "Clear");
  const selection = element("div", "tt-row", count, entire, clear);
  const target = element("select", "tt-target");
  target.setAttribute("aria-label", tr("Choose destination country"));
  target.add(new Option(tr("Choose destination country"), ""));
  for (const { name, tag } of countries) target.add(new Option(name + " · " + tag, tag));
  const sample = button("sample", "Pick destination on map", "target", true);
  const destination = element("div", "tt-row", target, sample);
  const previewColor = element("span", "tt-preview-color");
  const previewCount = element("strong", "tt-preview-count");
  const previewSkipped = element("div", "tt-skipped");
  const summary = element("div", "tt-summary", previewCount, previewSkipped);
  summary.setAttribute("role", "status");
  const cancel = button("cancel-preview", "Cancel");
  const transfer = button("transfer", "Confirm transfer", "territory");
  transfer.classList.add("tt-primary");
  const approval = element("div", "tt-row tt-preview", previewColor, summary, cancel, transfer);
  const color = element("input", "tt-color");
  color.type = "color";
  color.value = initialColor;
  color.setAttribute("aria-label", tr("Selected color"));
  const paint = button("paint", "Fill", "paint");
  const reset = button("reset", "Restore parcels");
  const undo = button("undo", "Undo", "undo", true);
  const redo = button("redo", "Redo", "redo", true);
  const actions = element("div", "tt-row", color, paint, reset, undo, redo);
  const editing = element("div", "tt-editing", shapes.row, shapes.growth, shapes.ring, selection, regionChoices.root, destination, approval, actions);
  const status = element("div", "tt-status");
  status.setAttribute("role", "status");
  root.append(header, modes, hint, picked, editing, status);
  root.addEventListener("click", event => {
    const control = event.target.closest("button");
    if (control?.dataset.action) onAction(control.dataset.action, control.dataset.region, event.detail > 0);
  });
  target.addEventListener("change", () => onAction("target"));
  target.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !target.value) return;
    event.preventDefault();
    event.stopPropagation();
    onAction("cancel-preview");
  });
  mount.append(root);

  function render({ mode, hit, selected, regions, preview, sampling, shape, ringSize, busy, canUndo, canRedo, message, error }) {
    root.hidden = !mode;
    if (!mode) return;
    const batch = mode === "edit";
    root.setAttribute("aria-busy", String(busy));
    inspect.setAttribute("aria-pressed", String(!batch));
    edit.setAttribute("aria-pressed", String(batch));
    sample.setAttribute("aria-pressed", String(sampling));
    hint.textContent = tr(sampling ? "Click the destination country on the map."
      : batch && shape ? (globe ? "Drag to add · Alt-drag to subtract · Space-drag to rotate"
        : "Drag to add · Alt-drag to subtract · Space-drag to pan")
      : preview ? "Adjust the selection or change the destination. Esc cancels the preview."
      : !batch ? "Click a country to open its dossier."
      : globe ? "Click parcels to toggle them. Ctrl-drag to select, drag to rotate."
      : "Click parcels to toggle them, or Ctrl-drag to select an area.");
    picked.hidden = !hit;
    if (hit) {
      name.textContent = hit.name;
      name.title = hit.name;
      place.textContent = hit.place;
      place.title = hit.place;
      swatch.style.background = hit.color || "transparent";
      info.disabled = !hit.code || busy;
    }
    editing.hidden = !batch;
    const size = selected.size;
    shapes.render(shape, ringSize, size, busy, !!hit?.code && !!hit?.parcel);
    regionChoices.render(regions, selected, busy);
    count.textContent = t("{count} parcels selected", "ui", { count: size });
    entire.disabled = busy || !hit?.code;
    clear.disabled = paint.disabled = reset.disabled = busy || !size;
    destination.hidden = !countries.length;
    close.disabled = sample.disabled = color.disabled = target.disabled = inspect.disabled = edit.disabled = busy;
    const wasHidden = approval.hidden;
    approval.hidden = !target.value || !size || sampling;
    actions.hidden = !approval.hidden;
    cancel.disabled = busy;
    transfer.disabled = !preview || busy;
    previewColor.hidden = !preview;
    previewColor.style.backgroundColor = preview?.color || "";
    previewCount.textContent = t("Preview · {count}", "ui", { count: preview?.changed || 0 });
    previewSkipped.hidden = !preview?.skipped;
    previewSkipped.textContent = preview?.skipped ? t("{count} unchanged", "ui", { count: preview.skipped }) : "";
    undo.disabled = busy || !canUndo;
    redo.disabled = busy || !canRedo;
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("tt-error", !!error);
    if (wasHidden && !approval.hidden) root.scrollTop = root.scrollHeight;
  }
  return { root, target, color, render };
}
