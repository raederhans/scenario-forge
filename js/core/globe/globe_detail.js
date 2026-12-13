import { bakeGlobe } from "./globe_baker.js";
import { buildRiverPatch } from "./globe_river_patch.js";
import { chooseShore, readShore, shoreRect } from "./globe_shore.js";
import { createHabitat } from "./globe_habitat.js";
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
uniform bool riverPatch;
uniform bool localShore;
uniform vec4 shoreRect;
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
  if (riverPatch) return surface;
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
    && a.riverSurface === b.riverSurface
    && a.inset === b.inset
    && a.lakes === b.lakes && a.urban === b.urban
    && a.matrix.every((v, i) => v === b.matrix[i]);
}

export function createGlobeDetail(gl, program, { snapshot, ocean, maxSize, onChange }) {
  const uniform = name => gl.getUniformLocation(program, name);
  const lowMemory = globalThis.navigator?.deviceMemory <= 4;
  const habitat = createHabitat(snapshot);
  const fine = { name: "fine", unit: 1, source: snapshot, bytes: 0, strength: uniform("fineStrength") };
  // Keep transport independent of the land and depth textures. Only allocate
  // a viewport-sized overlay when the scenario actually supplies linework.
  const route = { name: "route", unit: 6, bytes: 0, strength: uniform("routeStrength"),
    source: snapshot.transport?.length ? { entries: [], borders: snapshot.transport } : null };
  const riverMode = uniform("riverPatch");
  const shoreMode = uniform("localShore"), shoreMap = uniform("selectedMap");
  const insetRect = uniform("shoreRect");
  const shore = { bytes: 0 };
  const riverPaint = uniform("riverPaint"), style = snapshot.rivers?.style;
  const tint = style && globalThis.d3.rgb(style.color);
  let timer, pending, lastView, transportVisible = true;
  function cancel() {
    clearTimeout(timer);
    pending?.abort();
    pending = null;
  }

  function release(layer) {
    if (layer.texture && !gl.isContextLost()) gl.deleteTexture(layer.texture);
    layer.texture = layer.patch = null;
    layer.bytes = 0;
  }

  // The global land mask can be coarser than the entire estuary. The
  // picking overlay is inactive in terrain view, so its sampler can instead
  // hold the coverage of the fine parcels, including holes for inland lakes.
  function uploadShore(canvas, geographic = false) {
    const texture = gl.createTexture();
    if (!texture) return null;
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    gl.activeTexture(gl.TEXTURE0 + 7);
    const previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, geographic ? gl.RG8 : gl.R8,
        geographic ? gl.RG : gl.RED, gl.UNSIGNED_BYTE, canvas);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() === gl.NO_ERROR) return texture;
      gl.deleteTexture(texture);
      return null;
    } catch (error) {
      gl.deleteTexture(texture);
      console.warn("[globe] Using the global shore mask.", error);
      return null;
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, previous);
      gl.activeTexture(active);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    }
  }

  // The terrain camera hides transport. Reuse that slot for raw bank
  // distances and directions. Alpha is data here, never premultiply it.
  function uploadRiver(patch, view) {
    const { width, height, data } = patch;
    const texture = gl.createTexture();
    if (!texture) throw new Error("No texture available for river detail.");
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    try {
      gl.activeTexture(gl.TEXTURE0 + route.unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("Could not upload river detail.");
      gl.uniform1i(uniform("routeMap"), route.unit);
      release(route);
      Object.assign(route, { texture, patch: view, bytes: Math.ceil(data.byteLength * 4 / 3) });
    } catch (error) {
      gl.deleteTexture(texture);
      gl.bindTexture(gl.TEXTURE_2D, route.texture || null);
      throw error;
    } finally {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
      gl.activeTexture(gl.TEXTURE0);
    }
  }

  async function refine(layer, view, signal) {
    const owner = Symbol("globe-detail-surface");
    const water = layer === fine && view.riverSurface;
    pageResourceBudget.update(owner, { bitmaps: view.width * view.height * (water ? 8 : 4) });
    let surface, coast, region, dual = false;
    try {
      if (layer === fine && view.inset) {
        if (view.inset === shore.region && shore.texture) {
          region = shore.region;
        } else {
          const bitmap = await readShore(view.inset, signal);
          if (bitmap) {
            try {
              if (!signal.aborted && !gl.isContextLost()) coast = uploadShore(bitmap, true);
              if (coast) region = view.inset;
            } finally {
              bitmap.close();
            }
          }
          signal.throwIfAborted();
        }
      }
      let patch;
      if (water) {
        try {
          patch = await buildRiverPatch(snapshot.rivers, view, signal);
        } catch (error) {
          signal.throwIfAborted();
          console.warn("[globe] Using river linework.", error);
        }
      }
      const drawHabitat = layer === fine && view.urban ? await habitat.prepare(view, signal) : null;
      const options = { width: view.width, view, signal, depth: layer === route || !!ocean,
        detailedShore: !!region, drawHabitat };
      surface = await bakeGlobe(layer.source, { ...options, riverSurface: !!patch,
        onSurfaceMask: layer === fine && (patch || view.lakes) && !lowMemory && !region
          ? (canvas, { inlandWater }) => {
            dual = inlandWater;
            coast = uploadShore(canvas, dual);
          } : undefined });
      if (signal.aborted || gl.isContextLost()) return;
      gl.useProgram(program);
      // Publish both maps in the same frame. A delayed transport bake
      // cannot replace this data after the terrain mode has changed.
      if (patch) {
        try {
          uploadRiver(patch, view);
        } catch (error) {
          console.warn("[globe] Using river linework.", error);
          surface.width = surface.height = 0;
          surface = await bakeGlobe(layer.source, options);
          if (signal.aborted || gl.isContextLost()) return;
          gl.useProgram(program);
        }
      }
      // A line overlay has no mip chain. Drop the old field before changing
      // formats so its lower levels cannot outlive the river view.
      if (route.patch?.riverSurface && route.patch !== view) release(route);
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
      if (layer === fine) {
        fine.needsRiver = view.riverSurface && route.patch === view;
        if (!region || region !== shore.region) {
          release(shore);
          shore.region = null;
        }
        if (coast && (region || fine.needsRiver || view.lakes)) {
          const bytes = region ? region.width * region.height * 2 : view.width * view.height * (dual ? 2 : 1);
          Object.assign(shore, { texture: coast, region, bytes: Math.ceil(bytes * 4 / 3) });
          coast = null;
        }
      }
      onChange();
    } finally {
      if (coast && !gl.isContextLost()) gl.deleteTexture(coast);
      if (surface) surface.width = surface.height = 0;
      pageResourceBudget.release(owner);
    }
  }

  function updateRoutes() {
    if (!route.source || !transportVisible || !pending || lastView.riverSurface
        || sameView(route.patch, lastView) || route.loading === lastView) return;
    const view = route.loading = lastView;
    const { signal } = pending;
    refine(route, view, signal).catch(error => {
      if (!signal.aborted) console.warn("[globe] Transport lines unavailable.", error);
    }).finally(() => {
      if (route.loading === view) route.loading = null;
    });
  }

  function schedule(matrix, width, height, radius, zoom, riverSurface = false, detailedShore = false,
    terrain = false, urban = false) {
    if (zoom < 1.35 && !route.source) {
      cancel();
      lastView = null;
      return;
    }
    const view = detailView(matrix, width, height, radius, zoom, maxSize, lowMemory);
    view.riverSurface = !!(riverSurface && zoom >= 14 && snapshot.rivers?.lines.length);
    view.inset = detailedShore && !lowMemory && !snapshot.regional
      ? chooseShore(view, maxSize) : null;
    view.lakes = !!(terrain && !lowMemory && snapshot.hasInlandWater && zoom >= 7);
    view.urban = terrain && urban && zoom >= 8;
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

  function bind(zoom, terrain = false) {
    const river = !!route.patch?.riverSurface;
    const paired = river && route.patch === fine.patch;
    gl.uniform1i(riverMode, terrain && paired);
    const geographic = terrain && shore.texture && shore.region;
    const local = !!(terrain && shore.texture && !shore.region && (paired || fine.patch?.lakes));
    gl.uniform1i(shoreMode, local);
    if (geographic) gl.uniform4f(insetRect, ...shoreRect(geographic));
    else gl.uniform4f(insetRect, 0, 0, 0, 0);
    if (terrain && paired) {
      gl.uniform4f(riverPaint, tint.r / 255, tint.g / 255, tint.b / 255, style.alpha);
    }
    if (geographic || local) {
      gl.activeTexture(gl.TEXTURE0 + 7);
      gl.bindTexture(gl.TEXTURE_2D, shore.texture);
      gl.uniform1i(shoreMap, 7);
      gl.activeTexture(gl.TEXTURE0);
    }
    bindLayer(fine, zoom, zoom >= 1.35 && (!fine.needsRiver || (paired && terrain)));
    bindLayer(route, zoom, !river && transportVisible && !terrain);
    if (terrain) return {
      shoreRect: geographic ? shoreRect(geographic) : [0, 0, 0, 0],
      localShore: local, riverPatch: paired,
      fineCamera: fine.patch?.matrix,
      fineScale: fine.patch ? [fine.patch.radius / fine.patch.width, fine.patch.radius / fine.patch.height] : [0, 0],
    };
  }

  function setTransportVisible(visible) {
    transportVisible = visible;
    if (visible) updateRoutes();
  }

  function releaseCloseUp() {
    cancel();
    lastView = null;
    release(fine);
    release(shore);
    shore.region = null;
    if (route.patch?.riverSurface) release(route);
    ocean?.releaseCloseUp();
  }

  function dispose() {
    cancel();
    for (const layer of [fine, route, shore]) {
      if (layer.texture && !gl.isContextLost()) gl.deleteTexture(layer.texture);
    }
  }
  return {
    schedule, bind, setTransportVisible, releaseCloseUp, dispose,
    get bytes() { return fine.bytes + route.bytes + shore.bytes; },
    get readyView() { return fine.patch && lastView?.zoom >= 1.35 ? lastView : null; },
    prepare: (view, signal) => refine(fine, view, signal),
  };
}
