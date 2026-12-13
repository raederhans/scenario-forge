// Tangent-space normals from tools/build_globe_relief.py. Keep the two maps
// independent of scenario colours and the camera's re-baked detail patch.
const STANDARD = new URL("../../../vendor/textures/globe/relief-4096.webp", import.meta.url);
const COMPACT = new URL("../../../vendor/textures/globe/relief-2048.webp", import.meta.url);
const LAND_STANDARD = new URL("../../../vendor/textures/globe/land-4096.webp", import.meta.url);
const LAND_COMPACT = new URL("../../../vendor/textures/globe/land-2048.webp", import.meta.url);
const RELEASE_DELAY_MS = 1500;

export const RELIEF_SHADER = `
uniform sampler2D terrainNormals;
uniform bool terrainReady;
float terrainLight(vec3 point, vec2 uv, vec2 dx, vec2 dy, vec3 sunDir) {
  if (!terrainReady) return 0.;
  vec2 slope = (textureGrad(terrainNormals, uv, dx * .75, dy * .75).rg * 255. - 128.) / 124.;
  vec3 east = vec3(point.z, 0., -point.x) * inversesqrt(max(dot(point.xz, point.xz), 1.e-10));
  vec3 north = cross(point, east);
  float up = sqrt(max(0., 1. - dot(slope, slope)));
  float daylight = dot(point, sunDir);
  // Only apply the difference from the smooth sphere. Plains keep the map palette.
  float delta = dot(east * slope.x + north * slope.y, sunDir) + (up - 1.) * daylight;
  return clamp(.46 * delta, -.32, .28) * smoothstep(-.14, .06, daylight);
}
`;

export function createGlobeRelief(gl, program, onChange, forceCompact = false) {
  const controller = new AbortController();
  const { signal } = controller;
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const compact = forceCompact || maxSize < 4096 || globalThis.navigator?.deviceMemory <= 4;
  let texture = null;
  let bytes = 0;
  let landEnabled = false, landLoaded = false, loading = false;
  let releaseTimer;

  function upload(bitmap, land) {
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    const previous = gl.getParameter(gl.CURRENT_PROGRAM);
    const next = gl.createTexture();
    if (!next) return;
    try {
      gl.activeTexture(gl.TEXTURE0 + 8);
      gl.bindTexture(gl.TEXTURE_2D, next);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, land ? gl.RGBA8 : gl.RG8, land ? gl.RGBA : gl.RG, gl.UNSIGNED_BYTE, bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) return;
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, "terrainNormals"), 8);
      gl.uniform1i(gl.getUniformLocation(program, "terrainReady"), 1);
      gl.uniform1i(gl.getUniformLocation(program, "landMaterialReady"), land ? 1 : 0);
      if (texture) gl.deleteTexture(texture);
      texture = next;
      landLoaded = land;
      bytes = Math.ceil(bitmap.width * bitmap.height * (land ? 4 : 2) * 4 / 3);
      return true;
    } finally {
      if (next !== texture) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.deleteTexture(next);
      }
      gl.activeTexture(active);
      gl.useProgram(previous);
    }
  }

  async function loadTier(land) {
    const standard = land ? LAND_STANDARD : STANDARD;
    const small = land ? LAND_COMPACT : COMPACT;
    const stale = () => signal.aborted || gl.isContextLost() || (land ? !landEnabled : landLoaded && landEnabled);
    for (const url of compact ? [small] : [standard, small]) {
      if (stale() || maxSize < 2048) return;
      let bitmap;
      let published = false;
      try {
        const response = await fetch(url, { signal });
        if (!response.ok) continue;
        bitmap = await createImageBitmap(await response.blob(), {
          colorSpaceConversion: "none", premultiplyAlpha: "none",
        });
        if (stale()) return;
        if (bitmap.width === (url === standard ? 4096 : 2048) && bitmap.height * 2 === bitmap.width) {
          published = upload(bitmap, land);
        }
      } catch {
        // Optional relief can fall back to a smaller texture or the smooth sphere.
      } finally {
        bitmap?.close();
      }
      if (published) {
        onChange();
        return;
      }
    }
  }
  // Reuse the relief sampler so that all layers still fit WebGL2's minimum
  // fragment texture budget. Keep the last good normals until upload succeeds.
  async function load(land) {
    if (loading || signal.aborted) return;
    loading = true;
    try {
      await loadTier(land);
    } finally {
      loading = false;
    }
    if (!land && landEnabled && !landLoaded) load(true);
  }
  load(false);
  return {
    get bytes() { return bytes; },
    get ready() { return !!texture; },
    setLandEnabled(enabled) {
      if (landEnabled === enabled || signal.aborted) return;
      landEnabled = enabled;
      clearTimeout(releaseTimer);
      if (enabled && !landLoaded) load(true);
      // Crossing zero while adjusting a slider should not churn GPU textures.
      if (!enabled && landLoaded) releaseTimer = setTimeout(() => load(false), RELEASE_DELAY_MS);
    },
    dispose() {
      controller.abort();
      clearTimeout(releaseTimer);
      if (texture) gl.deleteTexture(texture);
      texture = null;
      bytes = 0;
    },
  };
}
