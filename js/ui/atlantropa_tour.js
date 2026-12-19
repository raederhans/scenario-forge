import { state } from "../core/state.js";
import { t } from "../core/i18n.js";
import { markDirty } from "../core/dirty_state.js";
import { requestRender } from "../core/render_boundary.js";
import { callRuntimeHook, on, off, STATE_BUS_EVENTS } from "../core/state/index.js";
import { subscribeChanges } from "../core/state/changes.js";
import { geographyKeys, loadAtlantropaGeography } from "../core/scenario/tno_layers.js";
import { focusGeoBounds } from "../core/map_renderer/public.js";
import { drawAtlantropaGeography } from "../core/renderer/atlantropa_geography.js";
import { atlantropaLayerLabels, setAtlantropaLayers } from "./toolbar/atlantropa_controls.js";
import { applyDialogContract, restoreFocusOrigin, trapSurfaceTab } from "./ui_contract.js";
import { setUiIcon } from "./components/ui_icons.js";

const stops = [
  {
    id: "new_venice", compare: "oldCoast", layers: { oldCoast: true, settlements: true },
    name: ["新威尼斯", "Nuova Venezia"],
    title: ["港口跟着海岸走了吗？", "Where did the port go?"],
    body: ["新威尼斯建在退海后的海床上，与旧城直线相距约 19 公里。向西的铁路支线通往旧岸，东南方向的另一条支线伸向盐场。",
      "Nuova Venezia stands on the former seabed, about 19 km east of Venice. Trace the railway west toward the old shore, then follow the branch southeast to the salt works."],
    prompt: ["把旧海岸关掉再打开，看看哪座城更靠近红色虚线。", "Hide and restore the dashed red coastline. Which town is closer to it?"],
  },
  {
    id: "po_port", compare: "landUse", layers: { oldCoast: true, hydrology: true, settlements: true, landUse: true },
    name: ["波河港", "Porto del Po"],
    title: ["两条河在哪里相遇？", "Where do the rivers meet?"],
    body: ["从港口往南，波河和阿迪杰河在旧岸之外汇流。绿色的冲积地沿河向南延伸，东边大片浅色地带却成了盐漠。",
      "South of the port the Po and the Adige meet beyond the former shore. A green belt of alluvium follows the river south, beside a wide expanse of salt flats to the east."],
    prompt: ["对照围垦镇和盐场的位置，看看铁路支线分别通向哪种土地。", "Compare the ground at the ends of the rail branches to the polder town and the salt works."],
  },
  {
    id: "lagoon_gate", compare: "engineering", layers: { hydrology: true, settlements: true, landUse: true, engineering: true },
    name: ["潟湖节制闸", "Chiusa della Laguna"],
    title: ["河水怎样进入潟湖？", "How does water reach the lagoon?"],
    body: ["沿波河下游来到第三站。过闸后，引水渠把河水送进拉文纳潟湖。向西看，围垦地的堤线在排涝泵站附近转弯。",
      "Follow the lower Po to the third stop. Beyond the sluice a canal carries water into the Ravenna lagoon. To the west, the embankment bends by a drainage pump."],
    prompt: ["找到潟湖港北边的泵站。隐藏水利设施，看看围垦地边缘少了哪条线。", "Find the pump north of the lagoon port. Hide the waterworks and look along the edge of the polder."],
  },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(className, label, action) {
  const node = el("button", className, label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

// The inset has its own camera and layers. The editor and autosave continue
// to see the user's original project until the explicit handoff below.
function drawInset(canvas, geography, layers, pins, language) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext("2d");
  const k = 32;
  const d3 = globalThis.d3;
  const projection = d3.geoMercator().fitExtent([[0, 0], [width / k, height / k]], {
    type: "MultiPoint", coordinates: [[11.67, 43.97], [13.60, 45.73]],
  });
  context.scale(ratio * k, ratio * k);
  drawAtlantropaGeography({
    context, projection, pathCanvas: d3.geoPath(projection, context), k,
    data: geography, layers, language, riverStyle: { color: "#226d95", width: 1.8 },
    // Reference city CITY::ne::1159150277 from the base world city layer.
    inset: { pins: stops.map(stop => stop.id), venice: [12.3326, 45.4371] },
  });
  pins.forEach((pin, index) => {
    const coords = geography.features.find(item => item.properties.id === stops[index].id)?.geometry.coordinates;
    pin.hidden = !coords;
    if (!coords) return;
    const [x, y] = projection(coords);
    pin.style.left = `${x * k}px`;
    pin.style.top = `${y * k}px`;
  });
}

export function openAtlantropaTour(trigger) {
  const { activeScenarioManifest, projectFileBinding, sceneGeneration, currentLanguage } = state;
  const current = () => state.activeScenarioId === "tno_1962" && !state.scenarioApplyInFlight
    && state.activeScenarioManifest === activeScenarioManifest && state.projectFileBinding === projectFileBinding
    && state.sceneGeneration === sceneGeneration;
  if (!current()) return;
  const local = pair => pair[currentLanguage === "zh" ? 0 : 1];
  const tr = key => t(key, "ui");
  const dialog = el("dialog", "atlas-tour");
  applyDialogContract(dialog, { labelledBy: "atlasTourTitle" });
  const heading = el("header", "atlas-tour-heading");
  const title = el("h2", "", tr("Follow the Po to the new coast"));
  title.id = "atlasTourTitle";
  const close = button("btn--icon", "", () => dialog.close());
  close.setAttribute("aria-label", tr("Close"));
  setUiIcon(close, "close");
  heading.append(title, close);

  const layout = el("div", "atlas-tour-layout");
  const guide = el("section", "atlas-tour-copy");
  const nav = el("nav", "atlas-tour-stops");
  nav.setAttribute("aria-label", tr("Tour stops"));
  const story = el("div", "atlas-tour-story");
  story.setAttribute("aria-live", "polite");
  story.setAttribute("aria-atomic", "true");
  const tools = el("div", "atlas-tour-tools");
  const compare = button("btn--secondary btn--sm", "", () => toggle(stops[index].compare));
  const next = button("btn--primary btn--sm", "", () => visit((index + 1) % stops.length));
  tools.append(compare, next);
  const layerPanel = el("fieldset", "atlas-tour-layers");
  layerPanel.append(el("legend", "", tr("Preview layers")));
  const inputs = geographyKeys.map(key => {
    const label = el("label", "toggle-label");
    const input = el("input", "checkbox-input");
    input.type = "checkbox";
    input.dataset.tourLayer = key;
    input.addEventListener("change", () => toggle(key));
    label.append(input, el("span", "", local(atlantropaLayerLabels[key])));
    layerPanel.append(label);
    return input;
  });
  guide.append(el("p", "atlas-tour-region", tr("Northern Adriatic · TNO 1962")), nav, story, tools, layerPanel,
    el("p", "atlas-tour-small", tr("Changing stops resets the preview layers.")));
  const figure = el("figure", "atlas-tour-figure");
  const map = el("div", "atlas-tour-map");
  const canvas = el("canvas");
  canvas.setAttribute("aria-label", tr("Tour map of the northern Adriatic"));
  const status = el("div", "atlas-tour-status");
  status.setAttribute("role", "status");
  const pins = stops.map((stop, i) => {
    const name = local(stop.name);
    const choose = () => visit(i);
    const tab = button("atlas-tour-step", `0${i + 1}  ${name}`, choose);
    nav.append(tab);
    const pin = button("atlas-tour-pin", String(i + 1), choose);
    pin.setAttribute("aria-label", name);
    pin.title = name;
    pin.hidden = true;
    return pin;
  });
  map.append(canvas, ...pins, status);
  figure.append(map, el("figcaption", "atlas-tour-small", tr("Use the numbered points to change stops.")));
  layout.append(guide, figure);
  const footer = el("footer", "atlas-tour-footer");
  const apply = button("btn--secondary", tr("Show these layers on my map"), () => {
    if (!current() || !geography || !dialog.open) return;
    const point = geography.features.find(f => f.properties.id === stops[index].id)?.geometry.coordinates;
    if (!point) return;
    const [x, y] = point;
    if (setAtlantropaLayers(state, layers)) {
      markDirty("atlantropa-geography");
      callRuntimeHook(state, "updateSpecialZoneEditorUIFn");
      requestRender("atlantropa-geography");
    }
    focusGeoBounds([x - 0.65, y - 0.60, x + 0.65, y + 0.60], { maxScale: 48 });
    dialog.close("apply");
  });
  footer.append(el("p", "atlas-tour-small", tr("The former coastline follows the base map. The new waterways, towns and engineering works are fictional.")), apply);
  dialog.append(heading, layout, footer);
  let geography = null;
  let index = 0;
  let layers;
  function paint() {
    inputs.forEach(input => { input.checked = !!layers[input.dataset.tourLayer]; });
    const key = stops[index].compare;
    compare.textContent = t(layers[key] ? "Hide {layer}" : "Show {layer}", "ui", { layer: local(atlantropaLayerLabels[key]) });
    if (geography && dialog.open) drawInset(canvas, geography, layers, pins, currentLanguage);
  }
  function toggle(key) {
    layers[key] = !layers[key];
    paint();
  }
  function visit(i) {
    index = i;
    const step = stops[i];
    layers = { ...step.layers };
    pins.forEach((pin, j) => {
      pin.setAttribute("aria-pressed", String(i === j));
      nav.children[j].setAttribute("aria-pressed", String(i === j));
    });
    story.replaceChildren(el("h3", "", local(step.title)), el("p", "", local(step.body)),
      el("p", "atlas-tour-prompt", local(step.prompt)));
    next.textContent = tr(i === stops.length - 1 ? "Back to the first stop" : "Next stop");
    paint();
  }

  async function load() {
    apply.disabled = true;
    status.textContent = tr("Loading…");
    try {
      const data = await loadAtlantropaGeography();
      if (!dialog.open || !current()) return;
      geography = data;
      paint();
      status.hidden = true;
      apply.disabled = false;
    } catch {
      if (!dialog.open || !current()) return;
      geography = null;
      status.replaceChildren(el("p", "", tr("The tour could not be loaded. Please try again.")),
        button("btn--secondary", tr("Retry"), load));
    }
  }

  const observer = new ResizeObserver(paint);
  const checkScene = () => { if (!current()) dialog.close(); };
  const unsubscribe = subscribeChanges(checkScene);
  on(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI, checkScene);
  dialog.addEventListener("close", () => {
    observer.disconnect();
    unsubscribe();
    off(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI, checkScene);
    dialog.remove();
    if (current()) restoreFocusOrigin(dialog.returnValue === "apply" ? null : trigger, document.getElementById("mapContainer"));
  }, { once: true });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      visit((index + (event.key === "ArrowRight" ? 1 : -1) + stops.length) % stops.length);
    } else trapSurfaceTab(event, dialog);
  });
  document.body.append(dialog);
  visit(0);
  dialog.showModal();
  observer.observe(map);
  void load();
}
