import { decodeBathymetryDepth } from "../renderer/bathymetry_texture_math.js";
import { depthToToneIndex } from "../renderer/bathymetry_texture_palette.js";

// The globe already knows lon/lat. Keep depths in their original one-channel
// encoding so the ocean never passes through the flat editor's projection.
export const OCEAN_SHADER = `
uniform int oceanMode;
uniform sampler2D soundings, scenarioDepth, localDepth;
// Store four 24-bit colours per vector to stay below the WebGL2 minimum
// uniform budget and leave a fragment sampler free for the local night map.
uniform highp uvec4 depthColors[64];
vec3 depthColor(int index) {
  highp uint packedColor = depthColors[index >> 2][index & 3];
  return vec3(uvec3(packedColor, packedColor >> 8u, packedColor >> 16u) & 255u) / 255.;
}
uniform vec4 scenarioRect, depthRect;
uniform vec4 relief;
uniform float rootMaxDepth;

vec2 patchUV(vec2 uv, vec4 rect) {
  return vec2(fract(uv.x - rect.x), uv.y - rect.y) / max(rect.zw, vec2(.000001));
}

float readDepth(vec2 uv, vec2 dx, vec2 dy) {
  float v = textureGrad(soundings, uv, dx * .68, dy * .68).r;
  if (depthRect.z > 0.) {
    vec2 q = patchUV(uv, depthRect);
    float mixIn = smoothstep(0., .06, min(min(q.x, q.y), min(1. - q.x, 1. - q.y)));
    if (mixIn > 0.) v = mix(v, textureGrad(localDepth, q, dx / depthRect.zw, dy / depthRect.zw).r, mixIn);
  }
  if (scenarioRect.z > 0.) {
    vec2 q = patchUV(uv, scenarioRect);
    if (q.x <= 1. && q.y >= 0. && q.y <= 1.) {
      float s = textureGrad(scenarioDepth, q, dx / scenarioRect.zw, dy / scenarioRect.zw).r;
      if (s > .5 / 255.) v = s;
    }
  }
  return v;
}

vec3 oceanSurface(vec2 uv, vec2 dx, vec2 dy, float water, out float seaDepth) {
  // When looking across the sea, resolve broad banks without projecting
  // the individual cells and quantized slopes of the seabed onto the waves.
  if (water > 0. && oceanMode != 3) {
    float footprint = .00033 * water;
    if (length(dx) < footprint) dx = vec2(footprint, 0.);
    if (length(dy) < footprint) dy = vec2(0., footprint);
  }
  float v = readDepth(uv, dx, dy);
  float rootDepth = max(0., v * 255. - 1.) * (rootMaxDepth / 254.);
  seaDepth = v > .5 / 255. ? rootDepth * rootDepth : -1.;
  float tone = v * 255.;
  int index = int(tone);
  vec3 base = mix(depthColor(index), depthColor(min(255, index + 1)), fract(tone));
  if (oceanMode == 2) {
    // Central differences avoid the 2x2 blocks of screen-space derivatives
    // on a quantized depth raster, especially over flat continental shelves.
    vec2 slope = vec2(readDepth(uv + dx, dx, dy) - readDepth(uv - dx, dx, dy),
                      readDepth(uv - dy, dx, dy) - readDepth(uv + dy, dx, dy));
    slope *= .5 * rootMaxDepth * (255. / 254.) * relief.y;
    float light = dot(normalize(vec3(slope, 1.)), vec3(.5, .5, .70710678));
    return base * (1. + clamp(light - .70710678, -relief.x, relief.x) * relief.z * (1. - .9 * water));
  }
  if (oceanMode == 3) {
    float depth = max(0.,seaDepth);
    float span = max(fwidth(depth), .0001);
    vec4 lines = max(vec4(0.), 1. - abs(depth - vec4(200., 1000., 2000., 4000.)) / span);
    return base * (1. - .35 * min(1., dot(lines, vec4(1.))) * relief.w * relief.z);
  }
  return base;
}
`;

export function depthPalette(tones, scale) {
  const { encoding } = tones.source.getManifest();
  const result = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const index = depthToToneIndex(decodeBathymetryDepth(i, encoding), scale);
    result.set(tones.colors.subarray(index * 4, index * 4 + 4), i * 4);
  }
  return result;
}

export function depthWindow(manifest, center, maxSize, capacity) {
  const { cols, rows, tile_pixels: side } = manifest.tiles;
  const limit = Math.min(Math.floor(maxSize / side), Math.floor(Math.sqrt(capacity)));
  if (!(limit >= 2)) return null;
  const w = Math.min(limit, cols, 6);
  const h = Math.min(limit, rows, 4);
  const start = Math.round((center[0] / 360 + .5) * cols - w / 2);
  const left = (start % cols + cols) % cols;
  const top = Math.max(0, Math.min(rows - h, Math.round((.5 - center[1] / 180) * rows - h / 2)));
  const present = new Set(manifest.tiles.present);
  const tiles = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const key = ((left + x) % cols) + "_" + (top + y);
    if (present.has(key)) tiles.push({ key, x: x * side, y: y * side });
  }
  return { rect: [left / cols, top / rows, w / cols, h / rows], width: w * side, height: h * side, tiles };
}

export function createGlobeOcean(gl, program, { tones, oceanStyle }, maxSize, onChange) {
  const { source, overlay } = tones;
  const manifest = source.getManifest();
  const textures = [];
  let bytes = 0;
  let localBytes = 0;
  let lastWindow = null;
  const uniform = name => gl.getUniformLocation(program, name);
  function bind(name, unit) {
    const texture = gl.createTexture();
    if (!texture) throw new Error("Ocean texture allocation failed.");
    textures.push(texture);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(uniform(name), unit);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, name === "soundings" ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return texture;
  }
  function upload(image) {
    let src = image;
    if (Math.max(src.width, src.height) > maxSize) {
      const ratio = maxSize / Math.max(src.width, src.height);
      src = document.createElement("canvas");
      src.width = Math.floor(image.width * ratio);
      src.height = Math.floor(image.height * ratio);
      src.getContext("2d").drawImage(image, 0, 0, src.width, src.height);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    bytes += Math.ceil(src.width * src.height * 4 / 3);
    if (src !== image) src.width = src.height = 0;
  }
  function dispose() {
    for (const texture of textures) gl.deleteTexture(texture);
    textures.length = 0;
  }
  let local;
  try {
    gl.useProgram(program);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    bind("soundings", 2);
    upload(source.getOverview());
    if (overlay) {
      bind("scenarioDepth", 3);
      upload(overlay.bitmap);
      const [west, south, east, north] = overlay.bounds;
      gl.uniform4f(uniform("scenarioRect"), west / 360 + .5, .5 - north / 180,
        ((east - west + 360) % 360 || 360) / 360, (north - south) / 180);
    }
    const palette = depthPalette(tones, oceanStyle.scale);
    const colors = Uint32Array.from({ length: 256 }, (_, i) =>
      palette[4 * i] | (palette[4 * i + 1] << 8) | (palette[4 * i + 2] << 16));
    gl.uniform4uiv(uniform("depthColors[0]"), colors);
    local = bind("localDepth", 5);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.uniform4f(uniform("relief"), oceanStyle.hillshadeStrength ?? .12, oceanStyle.hillshadeExaggeration ?? 4,
      oceanStyle.opacity, oceanStyle.contourStrength ?? 0);
    gl.uniform1f(uniform("rootMaxDepth"), Math.sqrt(manifest.encoding.max_depth_m));
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Could not upload depth imagery.");
    gl.uniform1i(uniform("oceanMode"), oceanStyle.preset === "bathymetry_soft" ? 2
      : oceanStyle.preset === "bathymetry_contours" ? 3 : 1);
  } catch (error) {
    dispose();
    throw error;
  } finally {
    gl.activeTexture(gl.TEXTURE0);
  }

  // Use the editor's bounded cache. A partially loaded window keeps the
  // complete overview until all of its sea tiles can be swapped together.
  async function refine(center, zoom, signal) {
    if (zoom < 2.2 || globalThis.navigator?.deviceMemory <= 4) return;
    const window = depthWindow(manifest, center, maxSize, source.getCapacity());
    if (!window?.tiles.length || lastWindow?.every((n, i) => n === window.rect[i])) return;
    await source.requestTiles(window.tiles.map(tile => tile.key));
    if (signal.aborted || gl.isContextLost()) return;
    const loaded = source.getLoadedTiles();
    if (window.tiles.some(({ key }) => !loaded.has(key))) return;
    gl.useProgram(program);
    local ||= bind("localDepth", 5);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, local);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, window.width, window.height, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    for (const { key, x, y } of window.tiles) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RED, gl.UNSIGNED_BYTE, loaded.get(key));
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.activeTexture(gl.TEXTURE0);
    lastWindow = gl.getError() === gl.NO_ERROR ? window.rect : null;
    localBytes = Math.ceil(window.width * window.height * 4 / 3);
    gl.uniform4fv(uniform("depthRect"), lastWindow || [0, 0, 0, 0]);
    onChange();
  }
  function releaseCloseUp() {
    if (!localBytes) return;
    gl.useProgram(program);
    gl.uniform4fv(uniform("depthRect"), [0, 0, 0, 0]);
    gl.deleteTexture(local);
    textures.splice(textures.indexOf(local), 1);
    local = null;
    lastWindow = null;
    localBytes = 0;
  }
  return { dispose, refine, releaseCloseUp, get bytes() { return bytes + localBytes; } };
}
