import { t } from "../../core/i18n.js";
import { createButton } from "../components/button.js";
import { createUiIcon } from "../components/ui_icons.js";

const tr = key => t(key, "ui");

function node(tag, className, ...children) {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...children);
  return el;
}

function button(id, key, icon, onClick) {
  const title = tr(key);
  const el = createButton({ id, className: "globe-control", title, ariaLabel: title });
  if (icon) el.append(createUiIcon(icon, { size: 18 }));
  else el.textContent = title;
  el.addEventListener("click", onClick);
  return el;
}

function selector(id, key, options) {
  const el = node("select", "");
  el.id = id;
  el.setAttribute("aria-label", tr(key));
  for (const [value, text] of options) el.add(new Option(text, value));
  return el;
}

export function createGlobeCinemaPanel(ui, view, signal, beforeEnter) {
  const { cinema, environment } = view;
  const { dialog, canvas } = ui;
  let active = false, previousLighting, timer;
  const globePlayback = { mode: "rotation", speed: "1" };
  const terrainPlayback = { mode: "orbit", speed: "1" };
  const preferences = () => view.terrain.active ? terrainPlayback : globePlayback;
  const play = button("globeCinemaPlay", "Play", "film-play", toggle);
  const mode = selector("globeCinemaMode", "Camera motion", [
    ["rotation", tr("Earth rotation")], ["spin", tr("Longitude sweep")],
    ["orbit", tr("Camera orbit")], ["tour", tr("Tour")],
  ]);
  const tourOption = mode.querySelector('option[value="tour"]');
  const speed = selector("globeCinemaSpeed", "Playback speed", [["0.5", "0.5×"], ["1", "1×"], ["2", "2×"]]);
  const settings = button("globeCinemaSettingsBtn", "Camera settings", "film-settings", () => showSettings(panel.hidden));
  const exit = button("globeCinemaExit", "Exit cinema mode", "close", leave);
  const bar = node("div", "gc-bar", play, mode, speed, settings, exit);
  const heading = node("div", "ge-row", node("strong", "", tr("Camera settings")),
    button("", "Close", "close", () => showSettings(false)));

  function slider(key, name, id, min, max) {
    const input = node("input", "");
    const output = node("span", "ge-value");
    const value = Math.round(environment.settings[name] * 100);
    Object.assign(input, { id, type: "range", min, max, step: 5, value });
    input.setAttribute("aria-label", tr(key));
    output.textContent = value + "%";
    input.addEventListener("input", () => {
      output.textContent = input.value + "%";
      environment.update({ [name]: input.valueAsNumber / 100 });
    });
    return node("label", "ge-slider", node("span", "ge-row", tr(key), output), input);
  }

  const count = node("span", "ge-value");
  count.setAttribute("aria-live", "polite");
  const add = button("globeAddWaypoint", "Save view", "plus", () => {
    cinema.addWaypoint();
    syncTour();
  });
  add.append(tr("Save view"));
  const clear = button("globeClearWaypoints", "Clear", "", () => {
    cinema.clearWaypoints();
    syncTour();
  });
  const panel = node("section", "globe-environment gc-settings", heading,
    slider("Exposure", "exposure", "globeExposure", 50, 150),
    slider("Lens flare", "flare", "globeFlare", 0, 100),
    node("div", "ge-body",
      node("div", "ge-row", node("strong", "", tr("Tour")), count),
      node("p", "", tr("Drag or zoom, then save at least two views to play a tour.")),
      node("div", "ge-row", add, clear)));
  panel.id = "globeCinemaSettings";
  panel.setAttribute("aria-label", tr("Camera settings"));
  settings.setAttribute("aria-controls", panel.id);
  settings.setAttribute("aria-expanded", "false");
  panel.hidden = bar.hidden = true;
  ui.stage.append(bar, panel);

  function syncTour() {
    count.textContent = tr("Saved views") + " · " + cinema.count;
    clear.disabled = !cinema.count;
    tourOption.disabled = cinema.count < 2;
    if (tourOption.disabled && mode.value === "tour") mode.value = view.terrain.active ? "orbit" : "rotation";
  }

  function wake() {
    if (!active) return;
    clearTimeout(timer);
    delete dialog.dataset.quiet;
    if (panel.hidden) {
      timer = setTimeout(() => {
        if (!bar.contains(document.activeElement) && !bar.matches(":hover")) dialog.dataset.quiet = "true";
      }, cinema.playing ? 2600 : 4200);
    }
  }

  function showSettings(visible) {
    panel.hidden = !visible;
    settings.setAttribute("aria-expanded", String(visible));
    if (visible) panel.querySelector("input").focus({ preventScroll: true });
    else canvas.focus({ preventScroll: true });
    wake();
  }

  function syncPlayback() {
    const playing = cinema.playing;
    play.title = tr(playing ? "Pause" : "Play");
    play.setAttribute("aria-label", play.title);
    play.setAttribute("aria-pressed", String(playing));
    play.replaceChildren(createUiIcon(playing ? "film-pause" : "film-play", { size: 18 }));
    wake();
  }

  function start() {
    cinema.start(mode.value, Number(speed.value));
  }

  function toggle() {
    showSettings(false);
    if (cinema.playing) cinema.stop();
    else start();
  }

  function enter() {
    beforeEnter();
    active = true;
    previousLighting = environment.settings.enabled;
    dialog.dataset.cinema = "true";
    bar.hidden = false;
    environment.update({ enabled: true, cinema: true });
    view.setLayerVisible("labels", false);
    view.setLayerVisible("transport", false);
    canvas.focus({ preventScroll: true });
    const saved = preferences();
    mode.value = saved.mode;
    speed.value = saved.speed;
    syncTour();
    syncPlayback();
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) start();
  }

  function leave() {
    Object.assign(preferences(), { mode: mode.value, speed: speed.value });
    cinema.stop();
    active = false;
    clearTimeout(timer);
    delete dialog.dataset.quiet;
    delete dialog.dataset.cinema;
    bar.hidden = true;
    showSettings(false);
    environment.update({ enabled: previousLighting, cinema: false });
    for (const layer of ["labels", "transport"]) {
      view.setLayerVisible(layer, ui[layer].getAttribute("aria-pressed") === "true");
    }
  }

  for (const select of [mode, speed]) {
    select.addEventListener("change", () => {
      if (cinema.playing) start();
      if (panel.hidden) canvas.focus({ preventScroll: true });
    });
  }
  cinema.playback.addEventListener("change", syncPlayback, { signal });
  ui.cinemaBtn.addEventListener("click", enter, { signal });
  for (const type of ["pointermove", "pointerdown", "focusin", "keydown"]) {
    dialog.addEventListener(type, wake, { signal, capture: true });
  }
  canvas.addEventListener("pointerdown", () => {
    if (active && !panel.hidden) showSettings(false);
  }, { signal });
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    active = false;
    delete dialog.dataset.cinema;
    delete dialog.dataset.quiet;
    panel.remove();
    bar.remove();
  }, { once: true });

  return {
    toggle,
    get active() { return active; },
    escape() {
      if (!active) return false;
      if (!panel.hidden) showSettings(false);
      else leave();
      return true;
    },
  };
}
