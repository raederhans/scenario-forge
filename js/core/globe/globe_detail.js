import { bakeGlobe } from "./globe_baker.js";
import { pageResourceBudget } from "../runtime_resource_budget.js";

// Keep the shader's 3.5% edge blend outside the settled viewport, with
// room for small movements. The padding shares the existing pixel budget.
const PATCH_PADDING = 1.1;
const WORLD_TEXELS_PER_RADIAN = 4096 / (2 * Math.PI);

// An orthographic patch has a fixed screen-space resolution at the requested
// zoom. Reproject it while moving so a small drag keeps the previous detail.
export const DETAIL_SHADER = `
uniform sampler2D fineMap;
uniform mat3 fineCamera;
uniform vec2 fineScale;
uniform float fineStrength;
uniform sampler2D routeMap;
uniform mat3 routeCamera;
uniform vec2 routeScale;
uniform float routeStrength;
vec4 samplePatch(sampler2D image, mat3 rotation, vec2 scale, float strength, vec3 point, vec4 base) {
  if (strength <= 0.) return base;
  vec3 p = transpose(rotation) * point;
  vec2 xy = p.xy * scale;
  float edge = .5 - max(abs(xy.x), abs(xy.y));
  float fade = smoothstep(0., .035, edge) * smoothstep(.08, .24, p.z);
  vec4 fine = textureLod(image, vec2(.5) + xy * vec2(1., -1.), 0.);
  return mix(base, fine, strength * fade);
}
vec4 refineSurface(vec3 point, vec4 base) {
  vec4 surface = samplePatch(fineMap, fineCamera, fineScale, fineStrength, point, base);
  vec4 routes = samplePatch(routeMap, routeCamera, routeScale, routeStrength, point, vec4(0.));
  return routes + surface * (1. - routes.a);
}
`;

export function detailView(matrix, width, height, radius, zoom, maxSize, lowMemory) {
  const deg = 180 / Math.PI;
  const lon = Math.atan2(-matrix[2], matrix[0]) * deg;
  const tilt = Math.atan2(matrix[7], matrix[4]) * deg;
  const center = [Math.atan2(matrix[6], matrix[8]) * deg,
    Math.atan2(matrix[7], Math.hypot(matrix[6], matrix[8])) * deg];
  const pixels = (lowMemory ? 2 : 4) * 1024 * 1024;
  const ratio = Math.min(1.35 * PATCH_PADDING, Math.sqrt(pixels / (width * height)), maxSize / Math.max(width, height));
  return {
    width: Math.max(2, Math.floor(width * ratio / 2) * 2), height: Math.max(1, Math.floor(height * ratio)),
    radius: radius * ratio / PATCH_PADDING, zoom, matrix: new Float32Array(matrix), rotation: [-lon, -tilt, 0], center,
  };
}

function sameView(a, b) {
  return a?.width === b.width && a.height === b.height && a.radius === b.radius && a.zoom === b.zoom
    && a.matrix.every((v, i) => v === b.matrix[i]);
}

export function createGlobeDetail(gl, program, { snapshot, ocean, maxSize, onChange }) {
  const uniform = name => gl.getUniformLocation(program, name);
  const lowMemory = globalThis.navigator?.deviceMemory <= 4;
  const fine = { name: "fine", unit: 1, source: snapshot, bytes: 0, strength: uniform("fineStrength") };
  // Keep transport independent of the land and depth textures. Only allocate
  // a viewport-sized overlay when the scenario actually supplies linework.
  const route = { name: "route", unit: 6, bytes: 0, strength: uniform("routeStrength"),
    source: snapshot.transport?.length ? { entries: [], borders: snapshot.transport } : null };
  let timer, pending, lastView, transportVisible = true;
  function cancel() {
    clearTimeout(timer);
    pending?.abort();
    pending = null;
  }

  async function refine(layer, view, signal) {
    const owner = Symbol("globe-detail-surface");
    pageResourceBudget.update(owner, { bitmaps: view.width * view.height * 4 });
    let surface;
    try {
      surface = await bakeGlobe(layer.source, { width: view.width, view, signal, depth: layer === route || !!ocean });
      if (signal.aborted || gl.isContextLost()) return;
      gl.useProgram(program);
      layer.texture ||= gl.createTexture();
      if (!layer.texture) throw new Error("No texture available for globe detail.");
      gl.activeTexture(gl.TEXTURE0 + layer.unit);
      gl.bindTexture(gl.TEXTURE_2D, layer.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, surface);
      gl.activeTexture(gl.TEXTURE0);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("Could not upload globe detail.");
      gl.uniform1i(uniform(layer.name + "Map"), layer.unit);
      gl.uniformMatrix3fv(uniform(layer.name + "Camera"), false, view.matrix);
      gl.uniform2f(uniform(layer.name + "Scale"), view.radius / view.width, view.radius / view.height);
      layer.bytes = surface.width * surface.height * 4;
      layer.patch = view;
      onChange();
    } finally {
      if (surface) surface.width = surface.height = 0;
      pageResourceBudget.release(owner);
    }
  }

  function updateRoutes() {
    if (!route.source || !transportVisible || !pending || sameView(route.patch, lastView) || route.loading === lastView) return;
    const view = route.loading = lastView;
    const { signal } = pending;
    refine(route, view, signal).catch(error => {
      if (!signal.aborted) console.warn("[globe] Transport lines unavailable.", error);
    }).finally(() => {
      if (route.loading === view) route.loading = null;
    });
  }

  function schedule(matrix, width, height, radius, zoom) {
    if (zoom < 1.35 && !route.source) {
      cancel();
      lastView = null;
      return;
    }
    const view = detailView(matrix, width, height, radius, zoom, maxSize, lowMemory);
    if (sameView(lastView, view)) return;
    cancel();
    lastView = view;
    timer = setTimeout(() => {
      const { signal } = pending = new AbortController();
      updateRoutes();
      if (zoom < 1.35) return;
      const warn = error => {
        if (!signal.aborted) console.warn("[globe] Detail unavailable, retaining the world texture.", error);
      };
      ocean?.refine(view.center, zoom, signal).catch(warn);
      // A paint refresh can already have prepared this precise camera view.
      if (sameView(fine.patch, view)) return;
      refine(fine, view, signal).catch(warn);
    }, 160);
  }

  function bindLayer(layer, zoom, visible) {
    const { strength, patch } = layer;
    // A magnified local patch can still carry much more detail than the
    // world map. Keep it until replaced, but retain the usual zoom-out fade
    // and the transport layer's independent zoom thresholds.
    if (layer === fine && visible && patch?.radius >= WORLD_TEXELS_PER_RADIAN && zoom >= patch.zoom) {
      gl.uniform1f(strength, 1);
      return;
    }
    const factor = patch && visible ? Math.min(zoom / patch.zoom, patch.zoom / zoom) : 0;
    gl.uniform1f(strength, Math.max(0, Math.min(1, (factor - .55) / .25)));
  }

  function bind(zoom) {
    bindLayer(fine, zoom, zoom >= 1.35);
    bindLayer(route, zoom, transportVisible);
  }

  function setTransportVisible(visible) {
    transportVisible = visible;
    if (visible) updateRoutes();
  }

  function dispose() {
    cancel();
    for (const layer of [fine, route]) {
      if (layer.texture && !gl.isContextLost()) gl.deleteTexture(layer.texture);
    }
  }
  return {
    schedule, bind, setTransportVisible, dispose,
    get bytes() { return fine.bytes + route.bytes; },
    get readyView() { return fine.patch && lastView?.zoom >= 1.35 ? lastView : null; },
    prepare: (view, signal) => refine(fine, view, signal),
  };
}
