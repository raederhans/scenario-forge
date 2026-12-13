import { t } from "../../core/i18n.js";
import { globeCalendar, previewDate } from "../../core/globe/globe_calendar.js";
import { createButton } from "../components/button.js";
import { createUiIcon } from "../components/ui_icons.js";

const tr = key => t(key, "ui");

function element(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function choice(key, value, action) {
  const button = createButton({ className: "globe-control", ariaLabel: tr(key) });
  button.textContent = tr(key);
  button.value = value;
  button.addEventListener("click", action);
  return button;
}

function slider(key, name, min, max, step, onInput) {
  const input = element("input", "");
  input.type = "range";
  input.id = "globe" + name;
  input.setAttribute("aria-label", tr(key));
  Object.assign(input, { min, max, step });
  input.addEventListener("input", () => onInput(input.valueAsNumber));
  const value = element("span", "ge-value");
  value.setAttribute("aria-hidden", "true");
  const row = element("label", "ge-slider", element("span", "ge-row", tr(key), value), input);
  return { input, value, row };
}

function percentSlider(key, name, setting, change, min = 0, max = 100, step = 1) {
  const control = slider(key, name, min, max, step, value => change({ [setting]: value / 100 }));
  return {
    ...control,
    render(settings) {
      control.input.value = Math.round(settings[setting] * 100);
      const text = control.input.value + "%";
      control.value.textContent = text;
      control.input.setAttribute("aria-valuetext", text);
    },
  };
}

function checkbox(name, key, change) {
  const input = element("input", "");
  Object.assign(input, { id: "globe" + name[0].toUpperCase() + name.slice(1), type: "checkbox", name });
  input.addEventListener("change", () => change({ [name]: input.checked }));
  const label = element("label", "ge-switch", input, tr(key));
  return { input, label };
}

function createLightSettings(change) {
  const toggle = checkbox("lights", "City Lights", change);
  const brightness = percentSlider("City brightness", "LightBrightness", "lightBrightness", change, 0, 150);
  const halo = percentSlider("Light halo", "LightHalo", "lightHalo", change, 0, 200);
  const sharpness = percentSlider("Core Sharpness", "CityLightsCoreSharpness", "cityLightsCoreSharpness", change);
  const texture = percentSlider("Texture Opacity (Modern only)", "CityLightsTextureOpacity", "cityLightsTextureOpacity", change);
  const corridors = percentSlider("Corridor Strength (Modern only)", "CityLightsCorridorStrength", "cityLightsCorridorStrength", change);
  const boost = checkbox("cityLightsPopulationBoostEnabled", "Population / City Boost (Modern only)", change);
  const boostStrength = percentSlider("Population Boost Strength (Modern only)", "CityLightsPopulationBoostStrength",
    "cityLightsPopulationBoostStrength", change, 0, 150);
  const density = percentSlider("Historical Light Density", "HistoricalCityLightsDensity", "historicalCityLightsDensity", change, 75, 200);
  const retention = percentSlider("Secondary City Retention", "HistoricalCityLightsSecondaryRetention",
    "historicalCityLightsSecondaryRetention", change);
  const style = element("select", "");
  style.id = "globeCityLightsStyle";
  for (const [value, key] of [["modern", "Modern"], ["historical_1930s", "1930s Electrification Proxy"]]) {
    const option = element("option", "", tr(key));
    option.value = value;
    style.append(option);
  }
  style.addEventListener("change", () => change({ cityLightsStyle: style.value }));
  const styleRow = element("label", "ge-light-style", tr("Style"), style);
  const modern = element("div", "", texture.row, corridors.row, boost.label, boostStrength.row);
  const historical = element("div", "", density.row, retention.row);
  const advanced = element("fieldset", "ge-light-fields", styleRow, halo.row, sharpness.row, modern, historical);
  const details = element("details", "ge-light-settings", element("summary", "", tr("Lighting settings")), advanced);
  details.id = "globeLightSettings";
  const section = element("div", "ge-lights", toggle.label, brightness.row, details);

  return {
    section,
    render(settings) {
      toggle.input.checked = settings.lights;
      brightness.input.disabled = advanced.disabled = !settings.lights;
      style.value = settings.cityLightsStyle;
      modern.hidden = style.value !== "modern";
      historical.hidden = !modern.hidden;
      boost.input.checked = settings.cityLightsPopulationBoostEnabled;
      boostStrength.input.disabled = !boost.input.checked;
      for (const control of [brightness, halo, sharpness, texture, corridors, boostStrength, density, retention]) {
        control.render(settings);
      }
    },
  };
}

export function createGlobeEnvironmentPanel(ui, environment, signal) {
  const { settings } = environment;
  const trigger = ui.environmentBtn;
  const close = createButton({ className: "globe-control", ariaLabel: tr("Close") });
  close.append(createUiIcon("close", { size: 16 }));
  const title = element("strong", "", tr("Environment"));
  const header = element("div", "ge-row", title, close);
  const views = element("div", "ge-choices",
    choice("Map colors", "atlas", () => change({ enabled: false })),
    choice("Realistic", "realistic", () => change({ enabled: true })));
  const modes = element("div", "ge-choices");
  for (const [value, key] of [["manual", "Manual"], ["cycle", "Cycle"], ["utc", "Live UTC"], ["scenario", "Scenario time"]]) {
    if (value === "scenario" && !settings.bookmark) continue;
    modes.append(choice(key, value, () => change({ mode: value })));
  }
  const time = slider("UTC Time", "Time", 0, 1439, 1, minutes => change({ minutes, mode: "manual" }));
  const speed = slider("Day length", "DayLength", 10, 600, 1, secondsPerDay => change({ secondsPerDay }));
  const relief = percentSlider("Terrain shading", "Relief", "relief", change, 0, 200, 5);
  const land = percentSlider("Natural surface", "LandBlend", "landBlend", change);
  const density = percentSlider("Cloud opacity", "CloudDensity", "cloudDensity", change);
  const date = slider("Preview date", "YearDay", 1, settings.daysInYear, 1, yearDay =>
    change({ yearDay, ...(settings.mode === "scenario" && { mode: "manual" }) }));
  const annual = checkbox("annual", "Play seasons", change);
  const duration = slider("Year duration", "YearDuration", 20, 600, 5, secondsPerYear => change({ secondsPerYear }));
  const seasonalControls = [
    percentSlider("Snow cover", "Snow", "snow", change, 0, 200, 5),
    percentSlider("Sea ice", "SeaIce", "seaIce", change, 0, 200, 5),
    percentSlider("Lake ice", "LakeIce", "lakeIce", change, 0, 200, 5),
    percentSlider("Ocean currents", "CurrentStrength", "currentStrength", change, 0, 200, 5),
    percentSlider("Estuary sediment", "SedimentStrength", "sedimentStrength", change, 0, 200, 5),
  ];
  const seasons = element("details", "ge-light-settings", element("summary", "", tr("Seasons and currents")),
    element("div", "ge-light-fields", date.row, annual.label, duration.row, ...seasonalControls.map(control => control.row)));
  seasons.id = "globeSeasonSettings";
  const wind = percentSlider("Wind on water", "WindStrength", "windStrength", change, 0, 200, 5);
  const aurora = percentSlider("Polar lights", "Aurora", "aurora", change, 0, 200, 5);
  const skySpeed = percentSlider("Cloud and aurora speed", "SkySpeed", "skySpeed", change, 10, 300, 5);
  const weather = element("details", "ge-light-settings", element("summary", "", tr("Weather and water")),
    element("div", "ge-light-fields", wind.row, aurora.row, skySpeed.row));
  weather.id = "globeWeatherSettings";
  const bounce = percentSlider("City glow on clouds", "CloudBounce", "cloudBounce", change, 0, 200);
  const reflection = percentSlider("Coastal light reflections", "CoastalReflection", "coastalReflection", change, 0, 200);
  const fog = percentSlider("Valley fog · Terrain view", "ValleyFog", "valleyFog", change, 0, 200);
  const effects = element("details", "ge-light-settings", element("summary", "", tr("Reflections and fog")),
    element("div", "ge-light-fields", bounce.row, reflection.row, fog.row));
  effects.id = "globeAtmosphereSettings";
  const lighting = createLightSettings(change);
  const switches = element("div", "ge-switches");
  const toggles = {};
  for (const [name, key] of [["stars", "Stars and sun"],
    ["ocean", "Ocean reflections"], ["motion", "Wave motion"],
    ["clouds", "Clouds and shadows"], ["cloudMotion", "Cloud and aurora motion"], ["storms", "Cyclones"]]) {
    const { input, label } = checkbox(name, key, change);
    toggles[name] = input;
    switches.append(label);
  }
  const body = element("div", "ge-body", modes, time.row, speed.row, seasons, relief.row, land.row, lighting.section, density.row, weather, effects, switches);
  const panel = element("section", "globe-environment", header, views, body);
  panel.id = "globeEnvironment";
  panel.hidden = true;
  panel.setAttribute("aria-label", title.textContent);
  trigger.setAttribute("aria-controls", panel.id);
  trigger.setAttribute("aria-expanded", "false");
  ui.stage.append(panel);
  let timer;

  function renderTime() {
    const minutes = Math.floor(settings.minutes);
    const stamp = [Math.floor(minutes / 60), minutes % 60].map(v => String(v).padStart(2, "0")).join(":");
    const current = previewDate(settings);
    const calendar = settings.mode === "utc" ? globeCalendar(current) : settings;
    const formatted = current.toISOString().slice(0,10);
    date.input.max = calendar.daysInYear;
    date.input.value = Math.floor(calendar.yearDay);
    date.input.setAttribute("aria-valuetext", formatted);
    date.value.textContent = formatted;
    time.value.textContent = formatted + " · " + stamp;
    time.input.value = minutes;
    time.input.setAttribute("aria-valuetext", stamp + " UTC");
  }
  function render() {
    clearInterval(timer);
    views.firstElementChild.disabled = ui.dialog.dataset.terrain === "true";
    for (const button of views.children) {
      button.setAttribute("aria-pressed", String((button.value === "realistic") === settings.enabled));
    }
    body.hidden = !settings.enabled;
    if (!settings.enabled || panel.hidden) return;
    for (const button of modes.children) button.setAttribute("aria-pressed", String(button.value === settings.mode));
    renderTime();
    if (settings.annual || settings.mode === "cycle" || settings.mode === "utc") {
      timer = setInterval(renderTime, settings.mode === "utc" ? 1000 : 160);
    }
    date.input.disabled = annual.input.disabled = settings.mode === "utc";
    annual.input.checked = settings.annual;
    duration.row.hidden = !settings.annual;
    duration.input.value = settings.secondsPerYear;
    duration.value.textContent = settings.secondsPerYear + " s";
    for (const control of seasonalControls) control.render(settings);
    speed.row.hidden = settings.mode !== "cycle";
    speed.input.value = settings.secondsPerDay;
    speed.value.textContent = settings.secondsPerDay + " s";
    for (const control of [relief, land, density, lighting, bounce, reflection, fog, wind, aurora, skySpeed]) control.render(settings);
    for (const [name, input] of Object.entries(toggles)) input.checked = settings[name];
    density.input.disabled = !settings.clouds;
    const dark = !settings.lights || !settings.lightBrightness;
    bounce.input.disabled = dark || !settings.clouds || !settings.cloudDensity;
    reflection.input.disabled = dark || !settings.ocean;
    fog.input.disabled = ui.dialog.dataset.terrain !== "true";
    toggles.storms.disabled = !settings.clouds || !settings.cloudDensity;
    toggles.cloudMotion.disabled = toggles.storms.disabled && !settings.aurora;
    skySpeed.input.disabled = toggles.cloudMotion.disabled || !settings.cloudMotion;
    wind.input.disabled = toggles.motion.disabled = !settings.ocean;
  }
  function change(patch) {
    environment.update(patch);
  }
  function hide(restore = false) {
    if (panel.hidden) return false;
    clearInterval(timer);
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus({ preventScroll: true });
    return true;
  }
  environment.changes.addEventListener("change", render, { signal });
  trigger.addEventListener("click", () => {
    if (hide()) return;
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    render();
    views.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
  });
  close.addEventListener("click", () => hide(true));
  ui.dialog.addEventListener("pointerdown", event => {
    if (!panel.contains(event.target) && !trigger.contains(event.target)) hide();
  }, { signal });
  signal.addEventListener("abort", () => { clearInterval(timer); panel.remove(); }, { once: true });
  return { hide };
}
