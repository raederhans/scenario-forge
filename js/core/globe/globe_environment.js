import { getSolarDeclinationRadians, subsolarLongitudeAt } from "../renderer/solar_geometry.js";
import { createGlobeRelief } from "./globe_relief.js";
import { createGlobeSky } from "./globe_sky.js";
import { createGlobeSurface } from "./globe_surface.js";
import { createGlobeWeather } from "./globe_weather.js";
import { stormCells } from "./globe_circulation.js";
import { auroraInView } from "./globe_aurora.js";
import { globeCalendar, previewDate, seasonalPhase, inertialSun } from "./globe_calendar.js";
import { normalizeDayNightStyleConfig } from "../state_defaults.js";
import { useHistoricalLights } from "./globe_lights.js";

const DAY = 1440;
const wrap = minutes => ((minutes % DAY) + DAY) % DAY;
const utcMinutes = date => date.getUTCHours() * 60 + date.getUTCMinutes();

export function readGlobeBookmark(value) {
  const parts = /^(\d{1,4})[.-](\d{1,2})[.-](\d{1,2})(?:\.(\d{1,2}))?$/.exec(value);
  if (!parts) return null;
  const [, year, month, day] = parts.map(Number);
  const hour = Number(parts[4] ?? 12);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date : null;
}

export function sunDirection(date, minutes, fraction = 0) {
  const lon = subsolarLongitudeAt(minutes) * Math.PI / 180;
  const lat = getSolarDeclinationRadians(date, minutes + fraction * DAY);
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
}

// Solar time belongs to the preview. Changing it must not start the flat
// renderer's animation timer or write a project history entry.
export function createGlobeClock({ bookmarkDate, center, dayNight }, reduced, now = new Date()) {
  const bookmark = readGlobeBookmark(bookmarkDate);
  const config = dayNight?.enabled ? dayNight : {};
  const lighting = normalizeDayNightStyleConfig(config);
  const secondsPerDay = config.cycleSecondsPerDay || 120;
  const longitude = Number.isFinite(center?.[0]) ? center[0] : 0;
  // Open on a sunlit subject with a visible late-afternoon terminator.
  let minutes = config.manualUtcMinutes ?? wrap(Math.round(4 * (180 - longitude + 42)));
  if (config.mode === "cycle") minutes = wrap(now.getTime() / 1000 / secondsPerDay * DAY);
  if (config.mode === "utc") minutes = utcMinutes(now);
  const settings = {
    ...globeCalendar(bookmark || now), annual: false, secondsPerYear: 120,
    snow: 1, seaIce: 1, lakeIce: 1, currentStrength: 1, sedimentStrength: 1,
    enabled: true, mode: reduced && config.mode === "cycle" ? "manual" : config.mode || "manual",
    minutes, secondsPerDay, relief: 1, stars: true, lights: config.cityLightsEnabled !== false,
    lightBrightness: Math.min(1.5, Math.max(0, (config.cityLightsIntensity ?? 1.15) * .6)),
    landBlend: 0, lightHalo: 1, cloudBounce: 1, coastalReflection: 1, valleyFog: 1,
    cityLightsStyle: useHistoricalLights({ dayNight, bookmarkDate }) ? "historical_1930s" : "modern",
    cityLightsTextureOpacity: lighting.cityLightsTextureOpacity,
    cityLightsCorridorStrength: lighting.cityLightsCorridorStrength,
    cityLightsCoreSharpness: lighting.cityLightsCoreSharpness,
    cityLightsPopulationBoostEnabled: lighting.cityLightsPopulationBoostEnabled,
    cityLightsPopulationBoostStrength: lighting.cityLightsPopulationBoostStrength,
    historicalCityLightsDensity: lighting.historicalCityLightsDensity,
    historicalCityLightsSecondaryRetention: lighting.historicalCityLightsSecondaryRetention,
    ocean: true, motion: !reduced, windStrength: 1, bookmark,
    aurora: 1, skySpeed: 1,
    clouds: true, cloudDensity: .45, storms: true, cloudMotion: !reduced,
    cinema: false, exposure: 1, flare: .55,
  };
  let previous = null, seconds = 0, cloudSeconds = 0, auroraSeconds = 0;
  let turn = 0;
  const phase = new Float32Array(2);
  function advance(time, date, rotationDelta = null) {
    const delta = previous == null ? 0 : Math.max(0, time - previous) / 1000;
    previous = time;
    const fixed = settings.cinema && rotationDelta != null;
    if (fixed) turn = (turn + rotationDelta) % 360;
    else {
      if (settings.mode === "utc") settings.minutes = utcMinutes(date);
      if (settings.mode === "cycle") settings.minutes = wrap(settings.minutes + delta * DAY / settings.secondsPerDay);
      if (settings.annual && settings.mode !== "utc") {
        const year = settings.daysInYear;
        settings.yearDay = 1 + (settings.yearDay - 1 + delta * year / settings.secondsPerYear) % year;
      }
    }
    if (settings.motion && settings.ocean) seconds += delta;
    if (settings.cloudMotion) {
      if (settings.clouds && settings.cloudDensity > 0) cloudSeconds += delta * settings.skySpeed;
      if (settings.aurora > 0) auroraSeconds += delta * settings.skySpeed;
    }
    const fraction = settings.mode === "utc" ? 0 : settings.yearDay % 1;
    const solar = sunDirection(previewDate(settings, date), settings.minutes, fraction);
    const season = seasonalPhase(settings.mode === "utc" ? globeCalendar(date) : settings, phase);
    return { seconds, cloudSeconds, auroraSeconds, season, turn, sun: turn ? inertialSun(solar, turn) : solar };
  }
  function update(changes) {
    Object.assign(settings, changes);
    if (changes.cinema === false) turn = 0;
    if (changes.mode === "scenario" && bookmark) {
      Object.assign(settings, globeCalendar(bookmark), { minutes: utcMinutes(bookmark), annual: false });
    }
    if (changes.mode === "utc") settings.annual = false;
    if (changes.yearDay != null) {
      settings.yearDay = Math.min(settings.daysInYear, Math.max(1, Math.floor(changes.yearDay)));
      settings.annual = false;
    }
    previous = null;
  }
  return { settings, advance, update, suspend() { previous = null; } };
}

// For a tilted lens the specular point can be far from the orthographic
// midpoint. Include the lens field of view and the moving wave lobe.
export function waterMotionVisible(settings, incidence, visibleRadius, zoom, terrainView) {
  if (!settings.motion || !settings.ocean) return false;
  if (terrainView) {
    // The near sea reflects the sky even away from the specular point.
    if (incidence > -visibleRadius - .26) return true;
  } else if (incidence > -.995 && Math.sqrt(Math.max(0, (1 - incidence) / 2)) < visibleRadius + .34) {
    return true;
  }
  return zoom > 4 && settings.lights && settings.lightBrightness > 0 && settings.coastalReflection > 0
    && incidence < .14 + visibleRadius + (terrainView ? .26 : 0) && (terrainView || visibleRadius > .39);
}

export function createGlobeEnvironment(gl, program, snapshot, onChange, onFrame, signal) {
  const doc = gl.canvas.ownerDocument;
  const view = doc.defaultView;
  const media = view.matchMedia("(prefers-reduced-motion: reduce)");
  const clock = createGlobeClock(snapshot, media.matches);
  const { settings } = clock;
  const uniform = key => gl.getUniformLocation(program, key);
  const enabled = uniform("litGlobe"), sun = uniform("sunDirection"), stars = uniform("starsEnabled");
  const terrain = uniform("terrainStrength"), ocean = uniform("oceanReflection"), night = uniform("nightLights");
  const waves = uniform("waveSeconds"), zoomFactor = uniform("globeZoom");
  const brightness = uniform("lightBrightness"), clouds = uniform("cloudDensity"), storms = uniform("storms");
  const blend = uniform("landBlend");
  const bounce = uniform("cloudBounce"), reflection = uniform("coastalReflection"), fog = uniform("valleyFog");
  const economy = uniform("compactEffects");
  let compact = view.navigator?.deviceMemory <= 4 || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 4096;
  const cloudTime = uniform("cloudSeconds"), cinema = uniform("cinematic");
  const cells = uniform("weatherCells[0]"), tracks = new Float32Array(12);
  const wind = uniform("windStrength");
  const season = uniform("seasonPhase"), frost = uniform("frostStrength");
  const currents = uniform("currentStrength"), sediment = uniform("sedimentStrength");
  const rotation = uniform("celestialRotation");
  const aurora = uniform("auroraStrength"), auroraTime = uniform("auroraSeconds");
  const exposure = uniform("exposure"), flare = uniform("flare");
  let weather = createGlobeWeather(gl, program, onChange);
  const sky = createGlobeSky(gl, program);
  let relief = createGlobeRelief(gl, program, onChange);
  const surface = createGlobeSurface(gl, program, snapshot, onChange, onFrame);
  surface.configure(settings);
  surface.setLightsEnabled(settings.lights);
  let timer, editing = false;
  const changes = new EventTarget();
  function pause() {
    view.clearTimeout(timer);
    clock.suspend();
  }
  function update(patch) {
    clock.update(patch);
    if ("landBlend" in patch) relief.setLandEnabled(settings.landBlend > 0);
    if ("cityLightsStyle" in patch || "historicalCityLightsSecondaryRetention" in patch) surface.configure(settings);
    if ("lights" in patch) surface.setLightsEnabled(settings.lights);
    view.clearTimeout(timer);
    changes.dispatchEvent(new Event("change"));
    onChange();
  }
  function setEditing(active) {
    if (active === editing) return;
    editing = active;
    pause();
    onChange();
  }
  function bind(time, zoom, camera, visibleRadius, terrainView, rotationDelta, rivers = true) {
    view.clearTimeout(timer);
    // Use the original palette while a tool is matching or applying paint.
    const lit = settings.enabled && !editing;
    gl.uniform1i(enabled, lit);
    if (!lit) return null;
    const now = new Date();
    const frame = clock.advance(time, now, rotationDelta);
    const angle = frame.turn * Math.PI / 180;
    gl.uniform2f(rotation, Math.cos(angle), Math.sin(angle));
    gl.uniform2fv(season, frame.season);
    gl.uniform3f(frost, settings.snow, settings.seaIce, settings.lakeIce);
    gl.uniform1f(currents, settings.currentStrength);
    gl.uniform1f(sediment, rivers ? settings.sedimentStrength : 0);
    gl.uniform3fv(sun, frame.sun);
    gl.uniform1i(stars, settings.stars);
    gl.uniform1f(terrain, settings.relief);
    gl.uniform1f(blend, settings.landBlend);
    gl.uniform1f(bounce, settings.cloudBounce);
    gl.uniform1f(reflection, settings.coastalReflection);
    gl.uniform1f(fog, settings.valleyFog);
    gl.uniform1i(economy, compact);
    gl.uniform1i(ocean, settings.ocean);
    gl.uniform1i(night, settings.lights);
    gl.uniform1f(brightness, settings.lightBrightness);
    const [x, y, z] = frame.sun;
    const incidence = x * camera[6] + y * camera[7] + z * camera[8];
    // The 2×2 local window extends up to 32° on either axis. Skip it when
    // even its farthest corner is clear of the twilight band.
    surface.bind(settings, incidence < .82 && settings.lightBrightness > 0 ? zoom : 0, camera);
    const density = settings.clouds && weather.ready ? settings.cloudDensity : 0;
    gl.uniform1f(clouds, density);
    gl.uniform1f(cloudTime, frame.cloudSeconds);
    gl.uniform1i(storms, settings.storms);
    if (density && settings.storms) gl.uniform4fv(cells, stormCells(frame.cloudSeconds, tracks));
    gl.uniform1f(wind, settings.windStrength);
    const polar = settings.aurora > 0 && auroraInView(camera, incidence, visibleRadius, terrainView);
    gl.uniform1f(aurora, polar ? settings.aurora : 0);
    gl.uniform1f(auroraTime, frame.auroraSeconds);
    gl.uniform1i(cinema, settings.cinema);
    gl.uniform1f(exposure, settings.exposure);
    gl.uniform1f(flare, settings.flare);
    gl.uniform1f(waves, frame.seconds);
    gl.uniform1f(zoomFactor, zoom);
    if (doc.hidden) return;
    // Input runs at display refresh. Only the inexpensive environment redraw
    // is scheduled while stationary, without invalidating labels or map tiles.
    const glintInView = surface.ready && waterMotionVisible(settings, incidence, visibleRadius, zoom, terrainView);
    const fixed = settings.cinema && rotationDelta != null;
    const delay = !fixed && (settings.mode === "cycle" || settings.annual) ? 1000 / 24
      : glintInView ? 1000 / 12
      : settings.cloudMotion && (density > 0 || polar) ? 1000 / 8
      : !fixed && settings.mode === "utc" ? 60000 - now.getTime() % 60000 : 0;
    if (delay) timer = view.setTimeout(onFrame, delay);
    return frame.sun;
  }
  doc.addEventListener("visibilitychange", () => {
    pause();
    if (!doc.hidden) onFrame();
  }, { signal });
  media.addEventListener("change", () => {
    if (media.matches) update({ motion: false, cloudMotion: false, annual: false, ...(settings.mode === "cycle" && { mode: "manual" }) });
  }, { signal });
  function dispose() {
    pause();
    weather.dispose();
    sky.dispose();
    relief.dispose();
    surface.dispose();
  }
  return {
    bind, settings, changes, update, setEditing, dispose, setMask: surface.setMask,
    compact() {
      compact = true;
      surface.releaseMask();
      weather.dispose();
      weather = createGlobeWeather(gl, program, onChange, true);
      relief.dispose();
      gl.useProgram(program);
      gl.uniform1i(uniform("terrainReady"), 0);
      relief = createGlobeRelief(gl, program, onChange, true);
      relief.setLandEnabled(settings.landBlend > 0);
      onChange();
    },
    get maskReady() { return surface.ready; },
    get lit() { return settings.enabled && !editing; },
    get bytes() { return weather.bytes + sky.bytes + relief.bytes + surface.bytes; },
  };
}
