import { t } from "../../core/i18n.js";
import { GLOBE_MAX_PITCH } from "../../core/globe/globe_camera.js";
import { createButton } from "../components/button.js";
import { createUiIcon } from "../components/ui_icons.js";

const tr = key => t(key, "ui");
// Longitude, latitude, zoom, pitch, clockwise bearing and optional local solar minutes.
const VIEWS = [
  ["shanghai", "Shanghai · The Bund", [121.49, 31.23, 300, 68, 27, 560]],
  ["paris", "Paris · Seine", [2.30, 48.855, 275, 64, -17, 710]],
  ["moscow", "Moscow · City centre", [37.62, 55.75, 275, 65, 11, 756]],
  ["tokyoDay", "Tokyo · Central districts", [139.75, 35.67, 295, 65, -12, 610]],
  ["yangtze", "Yangtze estuary", [120.64, 31.91, 59, 62, 111, 493]],
  ["nile", "Nile Delta", [30.85, 30.91, 57, 51, 8, 957]],
  ["amazon", "Amazon estuary", [-52.43, -1.32, 56, 57, 49, 860]],
  ["ravenna", "Ravenna Lagoon", [12.57, 44.267, 57, 58, 10, 530], true],
  ["congo", "Congo Lake", [18.1, -1.7, 14, 53, 16, 920], true],
  ["kariba", "Lake Kariba", [28.03, -16.98, 37, 55, 16, 535], true],
  ["nasser", "Lake Nasser", [32.33, 22.89, 42, 54, 18, 875], true],
  ["baikal", "Lake Baikal", [107.62, 53.39, 25, 53, -18, 690], true],
  ["arcticIce", "Labrador Sea · Ice margin", [-55, 60, 8.2, 41, -11, 720]],
  ["gulfStream", "North Atlantic · Gulf Stream", [-66, 37.5, 5.3, 35, -23, 840]],
  ["amazonPlume", "Amazon · Sediment plume", [-49.6, .7, 26, 46, -10, 810], true],
  ["yangtzePlume", "Yangtze · Sediment plume", [122.45, 31.56, 34, 46, 19, 750], true],
  ["montBlanc", "Mont Blanc · Ridges", [6.84, 45.85, 132, 68, -28, 556]],
  ["sahara", "Sahara · Sand sea", [9.5, 28.65, 148, 68, 36, 531]],
  ["steppe", "Mongolia · Steppe", [112.9, 46.6, 88, 60, 19, 900]],
  ["boreal", "Siberia · Taiga", [98.6, 58.7, 106, 61, -41, 797]],
  ["rainforest", "Amazon · Floodplain", [-60.1, -3.15, 113, 59, 7, 586]],
  ["delta", "Ganges · Tidal flats", [89.4, 21.88, 97, 53, 6, 753]],
  ["himalaya", "Himalayas", [86.9, 27.96, 49, 79, -18]],
  ["andes", "Andes", [-70.03, -32.67, 43, 79, 64]],
  ["alps", "Alps", [7.44, 46.05, 51, 78, -34]],
  ["tokyo", "Tokyo Bay at night", [139.73, 35.67, 54, 72, -30, 1320]],
  ["pacific", "South Pacific at dusk", [-151, -20, 42, 77, -110, 1056]],
  ["atlanticStorm", "North Atlantic · Storm track", [-43, 24, 5.5, 33, -15, 850]],
  ["auroraNorth", "Hudson Bay · Northern lights", [-87, 57, 4.2, 58, -6, 0]],
  ["auroraSouth", "Southern Ocean · Southern lights", [108, -57, 4.2, 58, 175, 0]],
];

function node(tag, className, ...children) {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...children);
  return el;
}

function slider(id, label, min, max, unit, apply) {
  const input = node("input", "");
  Object.assign(input, { id, type: "range", min, max, step: 1 });
  input.setAttribute("aria-label", tr(label));
  input.addEventListener("input", () => apply(input.valueAsNumber));
  const value = node("span", "ge-value");
  const row = node("label", "gt-slider", node("span", "", tr(label)), input, value);
  function sync(amount) {
    const rounded = Math.round(amount);
    if (value.textContent === rounded + unit) return;
    input.value = rounded;
    value.textContent = rounded + unit;
    input.setAttribute("aria-valuetext", value.textContent);
  }
  return { row, sync };
}

export function createGlobeTerrainPanel(ui, view, signal, prepareViewingMode) {
  const { terrain, environment } = view;
  const { terrainBtn, canvas, dialog } = ui;
  const preset = node("select", "");
  preset.id = "globeTerrainPreset";
  preset.setAttribute("aria-label", tr("Viewpoints"));
  preset.add(new Option(tr("Jump to a viewpoint"), ""));
  preset.options[0].disabled = true;
  for (const [id, label, , waterOnly] of VIEWS) {
    if (!waterOnly || terrain.waterViews.includes(id)) preset.add(new Option(tr(label), id));
  }
  const destinations = new Map(VIEWS.map(([id, , camera]) => [id, camera]));
  if (terrain.monuments.length) {
    const group = node("optgroup", "");
    group.label = tr("Landmarks");
    for (const site of terrain.monuments) {
      const id = "site-" + site.id;
      destinations.set(id, [...site.coordinates, 300, 68, 25, 570, site.id]);
      group.append(new Option(site.name, id));
    }
    preset.append(group);
  }
  preset.value = "";
  preset.addEventListener("change", () => {
    const selected = destinations.get(preset.value);
    if (!selected) return;
    terrain.frame(...selected);
    // A jump is a command. Let the same location be revisited after a drag.
    preset.value = "";
    canvas.focus({ preventScroll: true });
  });

  const pitch = slider("globePitch", "Tilt", 0, GLOBE_MAX_PITCH, "°", angle => terrain.setAngles(angle, terrain.bearing));
  const bearing = slider("globeBearing", "Bearing", -180, 180, "°", angle => terrain.setAngles(terrain.pitch, angle));
  const height = slider("globeExaggeration", "Height scale", 1, 24, "×", amount => terrain.setExaggeration(amount));
  const river = node("input", "");
  Object.assign(river, { type: "checkbox", id: "globeRiverSurface", checked: terrain.riverSurface });
  river.addEventListener("change", () => terrain.setRiverSurface(river.checked));
  const water = node("label", "ge-switch", river, tr("River surfaces (14×+)"));
  const shore = node("input", "");
  Object.assign(shore, { type: "checkbox", id: "globeDetailedShore", checked: terrain.detailedShore });
  shore.addEventListener("change", () => terrain.setDetailedShore(shore.checked));
  const coastline = node("label", "ge-switch", shore, tr("Detailed shores (14×+)"));
  coastline.title = tr("Yangtze, Amazon, Manaus, Ganges, Nile, Tokyo, Sydney and New York");
  coastline.hidden = !terrain.supportsShore;
  const scenery = node("div", "gt-scenery");
  for (const [key, label] of [["buildings", "City blocks"], ["placeLabels", "Town names"],
    ["landmarks", "Landmarks"], ["vegetation", "Vegetation"]]) {
    const box = node("input", "");
    Object.assign(box, { type: "checkbox", name: key, id: "globeTerrain" + key[0].toUpperCase() + key.slice(1),
      checked: terrain.scenery[key] });
    box.addEventListener("change", () => terrain.setScenery(key, box.checked));
    scenery.append(node("label", "ge-switch", box, tr(label)));
  }
  const body = node("div", "gt-body", preset,
    node("div", "gt-hint", tr("Choose a viewpoint to set the camera and local time.")),
    pitch.row, bearing.row, height.row, scenery,
    node("div", "gt-hint", tr("Named landmarks appear up close from 32×, depending on the scenario.")),
    coastline, water);
  body.id = "globeTerrainControls";
  const summary = node("span", "ge-value");
  const toggle = createButton({ id: "globeTerrainToggle", className: "globe-control" });
  toggle.setAttribute("aria-controls", body.id);
  toggle.append(createUiIcon("physical", { size: 17 }), tr("Terrain view"), summary, createUiIcon("chevron-down"));
  toggle.addEventListener("click", () => {
    body.hidden = !body.hidden;
    toggle.setAttribute("aria-expanded", String(!body.hidden));
  });
  const status = node("div", "gt-status");
  status.setAttribute("role", "status");
  const panel = node("section", "globe-environment gt-panel", toggle, status, body);
  panel.id = "globeTerrainPanel";
  panel.setAttribute("aria-label", tr("Terrain view"));
  panel.hidden = true;
  terrainBtn.setAttribute("aria-controls", panel.id);
  ui.stage.append(panel);

  function sync() {
    if (panel.hidden || dialog.dataset.cinema === "true") return;
    if (panel.dataset.status !== terrain.status) {
      panel.dataset.status = terrain.status;
      status.hidden = terrain.status === "ready";
      status.textContent = status.hidden ? "" : terrain.status === "failed"
        ? tr("Elevation unavailable. Exit terrain view to return to the globe.")
        : tr("Loading elevation…");
    }
    pitch.sync(terrain.pitch);
    bearing.sync(terrain.bearing);
    height.sync(terrain.exaggeration);
    water.hidden = !terrain.hasRivers;
    river.checked = terrain.riverSurface;
    const readout = Math.round(terrain.pitch) + "° · " + Math.round(terrain.exaggeration) + "×";
    if (summary.textContent !== readout) summary.textContent = readout;
  }

  // Layer switches describe what is actually visible. Cinema reads these
  // switches on exit, so nested playback restores the terrain view too.
  let previous, terrainBlend = .65;
  function enter() {
    prepareViewingMode();
    const { enabled, mode, minutes, landBlend } = environment.settings;
    previous = { environment: { enabled, mode, minutes, landBlend }, hint: ui.help.textContent };
    dialog.dataset.terrain = "true";
    terrainBtn.setAttribute("aria-pressed", "true");
    ui.paintBtn.disabled = ui.badge.disabled = true;
    ui.hover.hidden = true;
    ui.help.textContent = tr("Shift-drag to tilt and rotate · Esc to exit terrain view");
    for (const key of ["labels", "transport"]) {
      previous[key] = ui[key].getAttribute("aria-pressed") === "true";
      ui[key].disabled = true;
      ui[key].setAttribute("aria-pressed", "false");
      view.setLayerVisible(key, false);
    }
    environment.update({ enabled: true, landBlend: terrainBlend });
    terrain.setActive(true);
    panel.hidden = body.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    sync();
    canvas.focus({ preventScroll: true });
  }

  function leave() {
    if (!previous) return false;
    panel.hidden = true;
    delete dialog.dataset.terrain;
    terrainBtn.setAttribute("aria-pressed", "false");
    ui.paintBtn.disabled = ui.badge.disabled = false;
    ui.help.textContent = previous.hint;
    terrain.setActive(false);
    for (const key of ["labels", "transport"]) {
      ui[key].disabled = false;
      ui[key].setAttribute("aria-pressed", String(previous[key]));
      view.setLayerVisible(key, previous[key]);
    }
    terrainBlend = environment.settings.landBlend;
    environment.update(previous.environment);
    previous = null;
    canvas.focus({ preventScroll: true });
    return true;
  }

  terrain.changes.addEventListener("change", sync, { signal });
  environment.changes.addEventListener("change", sync, { signal });
  terrainBtn.addEventListener("click", () => {
    if (!leave()) enter();
  }, { signal });
  signal.addEventListener("abort", () => {
    delete dialog.dataset.terrain;
    panel.remove();
    previous = null;
  }, { once: true });
  return { leave, get active() { return !!previous; } };
}
