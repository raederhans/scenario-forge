import { GLOBE_SHORES } from "./globe_shore_data.js";

// Use a static anchor so the editor bundle can rebase import.meta.url.
const APP_ROOT = new URL("../../../index.html", import.meta.url);

// Include the edges of an oblique patch so the inset is ready before its
// centre passes under the camera. All insets are clear of the date line.
export function chooseShore(view, maxSize) {
  if (view.zoom < 14) return null;
  const [lon, lat] = view.center;
  const extent = Math.min(5, 180 / Math.PI * Math.hypot(view.width, view.height) / (2 * view.radius));
  for (const region of GLOBE_SHORES) {
    if (Math.max(region.width, region.height) > maxSize) continue;
    const [w, s, e, n] = region.bounds;
    const x = Math.max(w - lon, 0, lon - e) * Math.cos(lat * Math.PI / 180);
    if (Math.hypot(x, Math.max(s - lat, 0, lat - n)) <= extent) return region;
  }
  return null;
}

export function shoreRect({ bounds: [w, s, e, n] }) {
  return [(180 + w) / 360, (90 - n) / 180, (e - w) / 360, (n - s) / 180];
}

export async function readShore(region, signal) {
  try {
    const response = await fetch(new URL(region.url, APP_ROOT), { signal });
    if (!response.ok) return null;
    const bitmap = await createImageBitmap(await response.blob(), {
      colorSpaceConversion: "none", premultiplyAlpha: "none",
    });
    if (!signal.aborted && bitmap.width === region.width && bitmap.height === region.height) return bitmap;
    bitmap.close();
  } catch (error) {
    signal.throwIfAborted();
    console.warn("[globe] Using parcel coastlines.", error);
  }
  return null;
}

export const SHORE_SHADER = `
// Red is fractional land, green is marine water. Their complement is
// perennial inland water. No second shoreline is drawn over these banks.
struct Shore {
  float weight;
  float banks;
  float marine;
};

Shore resolveShore(inout vec3 rgb, inout float land, vec4 surface, vec3 ocean,
                   vec2 uv, vec2 dx, vec2 dy) {
  Shore result = Shore(0., 0., 0.);
  if (shoreRect.z <= 0.) return result;
  vec2 st = (uv - shoreRect.xy) / shoreRect.zw;
  vec2 edge = min(st, 1. - st);
  float fade = smoothstep(0., .085, min(edge.x, edge.y)) * smoothstep(12., 18., globeZoom);
  if (fade <= 0.) return result;
  vec2 water = textureGrad(selectedMap, st, dx / shoreRect.zw, dy / shoreRect.zw).rg;
  float dry = water.r;
  float bank = textureLod(selectedMap, st, 3.2).r;
  // The water classes meet at a survey cut. Estimate the marine fraction
  // over a wider footprint, normalizing out land to preserve tiny channels.
  vec2 reach = textureLod(selectedMap, st, 6.4).rg;
  float marine = smoothstep(.015, .99, reach.g / max(.012, 1. - reach.r));
  vec3 soil = surface.rgb;
  // Extend the local political colour into newly resolved spits and islands
  // using the premultiplied world mip. Keep the full-resolution ink inland.
  if (dry > 0. && surface.a < .999) {
    vec4 hinterland = textureLod(world, uv, 1.45);
    vec3 fallback = mix(vec3(.42, .46, .29), hinterland.rgb / max(.03, hinterland.a),
                        smoothstep(.03, .21, hinterland.a));
    soil += (1. - surface.a) * fallback;
  }
  vec3 lake = mix(vec3(.09, .252, .312), vec3(.157, .318, .341), bank);
  vec3 shoal = mix(ocean, vec3(.22, .44, .46), .32 * bank);
  vec3 resolved = mix(mix(lake, shoal, marine), soil, dry);
  rgb = mix(rgb, resolved, fade);
  land = mix(land, dry, fade);
  return Shore(fade, bank, marine);
}
`;
