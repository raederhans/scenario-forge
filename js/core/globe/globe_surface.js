import { yieldToBackground } from "../background_yield.js";
import { buildGlobeLights, historicalLightSources, historicalLightTile, useHistoricalLights } from "./globe_lights.js";
import { LIGHT_OPTICS_SHADER } from "./globe_light_optics.js";
import { WATER_MOTION_SHADER } from "./globe_water_motion.js";
import { createGlobeTilePatch } from "./globe_tile_patch.js";

const FULL = new URL("../../../vendor/textures/globe/night-4096.webp", import.meta.url);
const SMALL = new URL("../../../vendor/textures/globe/night-2048.webp", import.meta.url);
const LOCAL_UNIT = 4;
const EMPTY_RECT = [0, 0, 0, 0];

export const SURFACE_SHADER = `
uniform sampler2D surfaceLandMap, surfaceLightMap;
uniform bool surfaceMaskReady;
uniform float surfaceLightStrength;

float landCoverage(vec2 uv, vec2 dx, vec2 dy) {
  if (!surfaceMaskReady) return 0.;
  return smoothstep(.14, .80, textureGrad(surfaceLandMap, uv, dx, dy).r);
}

${LIGHT_OPTICS_SHADER}

${WATER_MOTION_SHADER}
`;

export function createGlobeSurface(gl, program, snapshot, onChange, onFrame = onChange) {
  const controller = new AbortController();
  const { signal } = controller;
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const compact = globalThis.navigator?.deviceMemory <= 4 || maxSize < 4096;
  const lightWidth = Math.min(maxSize, compact ? 2048 : 4096);
  const annotations = { cities: snapshot.annotations?.cities };
  let historical = useHistoricalLights(snapshot);
  let retention = snapshot.dayNight?.historicalCityLightsSecondaryRetention;
  let request, detail, reload, settlements, detailSince;
  const textures = new Map();
  let bytes = 0, ready = false, lightsEnabled = true, lightsLoaded = false;
  const uniform = name => gl.getUniformLocation(program, name);
  const local = uniform("localLights"), rect = uniform("lightRect"), controls = uniform("lightControls");
  const fade = uniform("lightDetailFade");
  const halo = uniform("lightHalo"), density = uniform("historicalDensity"), period = uniform("periodLights");
  const stopped = () => signal.aborted || gl.isContextLost();

  function withProgram(action) {
    const previous = gl.getParameter(gl.CURRENT_PROGRAM);
    gl.useProgram(program);
    try { action(); } finally { gl.useProgram(previous); }
  }

  function upload(source, size, unit, sampler, dual = false) {
    const previous = textures.get(unit);
    const texture = gl.createTexture();
    if (!texture) throw new Error("Surface texture allocation failed.");
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT);
    try {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !(source instanceof Uint8Array));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (source instanceof Uint8Array) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, size, size / 2, 0, gl.RED, gl.UNSIGNED_BYTE, source);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, dual ? gl.RG8 : gl.R8, dual ? gl.RG : gl.RED, gl.UNSIGNED_BYTE, source);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("Surface texture upload failed.");
      gl.uniform1i(uniform(sampler), unit);
      const sizeBytes = Math.ceil(size * size / 2 * 4 / 3) * (dual ? 2 : 1);
      if (previous) {
        gl.deleteTexture(previous.texture);
        bytes -= previous.sizeBytes;
      }
      textures.set(unit, { texture, sizeBytes });
      bytes += sizeBytes;
    } catch (error) {
      gl.bindTexture(gl.TEXTURE_2D, previous?.texture || null);
      gl.deleteTexture(texture);
      throw error;
    } finally {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
      gl.activeTexture(active);
    }
  }

  function updateStrength() {
    gl.uniform1f(uniform("surfaceLightStrength"), lightsEnabled ? 1 : 0);
  }

  async function uploadModern(abort) {
    if (typeof createImageBitmap !== "function") return false;
    for (const [url, width] of [[FULL, 4096], [SMALL, 2048]]) {
      if (width > lightWidth) continue;
      let bitmap;
      try {
        const response = await fetch(url, { signal: abort });
        if (!response.ok) continue;
        bitmap = await createImageBitmap(await response.blob(), {
          colorSpaceConversion: "none", premultiplyAlpha: "none",
        });
        abort.throwIfAborted();
        if (stopped()) return false;
        if (bitmap.width !== width || bitmap.height !== width / 2) continue;
        withProgram(() => upload(bitmap, width, 11, "surfaceLightMap", true));
        return true;
      } catch {
        abort.throwIfAborted();
      } finally {
        bitmap?.close();
      }
    }
    return false;
  }

  async function loadLights() {
    if (!ready || !lightsEnabled || request || lightsLoaded || stopped()) return;
    const task = request = new AbortController();
    const abort = task.signal;
    try {
      await yieldToBackground();
      abort.throwIfAborted();
      const inputs = { annotations, dayNight: {
        enabled: true, cityLightsStyle: historical ? "historical_1930s" : "modern",
        historicalCityLightsSecondaryRetention: retention, historicalCityLightsDensity: 1,
      } };
      const satellite = !historical && await uploadModern(abort);
      abort.throwIfAborted();
      if (stopped()) return;
      if (!satellite) {
        const width = historical ? lightWidth : Math.min(2048, lightWidth);
        const source = await buildGlobeLights(inputs, width, abort);
        if (stopped() || abort.aborted || !lightsEnabled) return;
        withProgram(() => upload(source, width, 11, "surfaceLightMap"));
      }
      lightsLoaded = true;
      withProgram(updateStrength);
      if (historical) {
        settlements = historicalLightSources(inputs);
        detail?.invalidate();
        detail ??= createGlobeTilePatch(gl, onChange, {
          unit: LOCAL_UNIT, tile: compact ? 768 : 1536, minZoom: 8,
          rasterize: (x, y, size, signal) => historicalLightTile(settlements, x, y, size, signal),
        });
      } else {
        detail = createGlobeTilePatch(gl, onChange, {
          unit: LOCAL_UNIT, tile: 750, minZoom: 8, tileUrl: key => new URL("night-detail/" + key, FULL),
        });
      }
      onChange();
    } catch (error) {
      if (!stopped() && !abort.aborted) console.warn("[globe] Night lights unavailable.", error);
    } finally {
      if (task === request) request = null;
    }
  }

  function configure(settings) {
    const next = settings.cityLightsStyle === "historical_1930s";
    const changed = next !== historical;
    if (!changed && (!next || retention === settings.historicalCityLightsSecondaryRetention)) return;
    historical = next;
    retention = settings.historicalCityLightsSecondaryRetention;
    request?.abort();
    request = null;
    clearTimeout(reload);
    if (changed) {
      detail?.dispose();
      detail = settlements = detailSince = null;
    }
    lightsLoaded = false;
    if (changed) withProgram(() => gl.uniform1f(uniform("surfaceLightStrength"), 0));
    if (!ready) return;
    if (changed) loadLights();
    else reload = setTimeout(loadLights, 95);
  }

  function bind(settings, zoom, camera) {
    if (!lightsEnabled || !ready) return;
    const boost = settings.cityLightsPopulationBoostEnabled ? settings.cityLightsPopulationBoostStrength : 0;
    gl.uniform4f(controls, settings.cityLightsTextureOpacity, settings.cityLightsCorridorStrength,
      settings.cityLightsCoreSharpness, boost);
    gl.uniform1f(halo, settings.lightHalo);
    gl.uniform1f(density, settings.historicalCityLightsDensity);
    gl.uniform1i(period, historical);
    detail?.update(Math.atan2(camera[6], camera[8]) * 180 / Math.PI,
      Math.asin(Math.min(1, Math.max(-1, camera[7]))) * 180 / Math.PI, zoom);
    gl.uniform1i(local, LOCAL_UNIT);
    gl.uniform4fv(rect, detail?.rect || EMPTY_RECT);
    if (!detail?.rect) detailSince = null;
    else {
      const now = performance.now();
      detailSince ??= now;
      const weight = Math.min(1, (now - detailSince) / 260);
      gl.uniform1f(fade, weight);
      if (weight < 1) onFrame();
    }
  }

  function setLightsEnabled(enabled) {
    if (stopped() || lightsEnabled === enabled) return;
    lightsEnabled = enabled;
    if (!enabled) {
      request?.abort();
      request = null;
      detail?.update(0, 0, 0);
    }
    if (lightsLoaded) {
      withProgram(updateStrength);
      onChange();
    } else if (enabled) loadLights();
  }

  function setMask(canvas, { inlandWater = false } = {}) {
    if (ready || stopped()) return;
    try {
      withProgram(() => {
        upload(canvas, canvas.width, 10, "surfaceLandMap", inlandWater);
        gl.uniform1i(uniform("surfaceMaskReady"), 1);
      });
      ready = true;
    } catch (error) {
      if (!stopped()) console.warn("[globe] Surface effects unavailable.", error);
      return;
    }
    onChange();
    loadLights();
  }

  function releaseMask() {
    const mask = textures.get(10);
    if (!mask) return;
    withProgram(() => gl.uniform1i(uniform("surfaceMaskReady"), 0));
    gl.deleteTexture(mask.texture);
    textures.delete(10);
    bytes -= mask.sizeBytes;
    ready = false;
  }

  function dispose() {
    controller.abort();
    clearTimeout(reload);
    request?.abort();
    detail?.dispose();
    for (const { texture } of textures.values()) gl.deleteTexture(texture);
    textures.clear();
    ready = false;
    bytes = 0;
  }

  return { setMask, releaseMask, configure, bind, setLightsEnabled, dispose, get bytes() { return bytes + (detail?.bytes || 0); }, get ready() { return ready; } };
}
