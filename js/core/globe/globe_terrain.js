import { createElevationPatch } from "./globe_elevation_patch.js";
import { createGlobeElevation } from "./globe_elevation.js";

const METRES_PER_RADIUS = 6_371_000;
const MAX_HEIGHT = 9000 / METRES_PER_RADIUS;
const DEPTH_UNIT = 15;
const RADIANS = Math.PI / 180;

// Both passes use the same projection. w is distance along the optical
// axis in units of the distance to the target. Reserve 1 for empty sky.
const DEPTH_OFFSET = 1.002;
const DEPTH_SCALE = .06;

export function terrainProjection(matrix, zoom, pitch, bearing, exaggeration) {
  const a = pitch * RADIANS, b = bearing * RADIANS;
  const height = MAX_HEIGHT * exaggeration;
  // A conservative lower bound keeps the near plane above even the tallest
  // peak when orbiting a steep slope. No GPU readback during camera motion.
  // At city scale the old mid-mountain pivot could put a coastal
  // landmark below the viewport. Keep the eye above the highest peak.
  const fraction = .28 * Math.min(1, 60 / zoom);
  const pivot = 1 + fraction * height;
  const distance = Math.max(2 / zoom, ((1 - fraction) * height + .002) / Math.cos(a));
  const axes = new Float32Array(9);
  const eye = new Float32Array(3);
  for (let i = 0; i < 3; ++i) {
    const east = matrix[i], north = matrix[i + 3], up = matrix[i + 6];
    const forward = east * Math.sin(b) + north * Math.cos(b);
    axes[i] = east * Math.cos(b) - north * Math.sin(b);
    axes[i + 3] = forward * Math.cos(a) + up * Math.sin(a);
    axes[i + 6] = up * Math.cos(a) - forward * Math.sin(a);
    eye[i] = pivot * up + distance * axes[i + 6];
  }
  const eyeRadius = Math.hypot(...eye);
  const offset = Math.asin(distance * Math.sin(a) / eyeRadius);
  // Extend the mesh beyond the sea-level horizon to include silhouettes
  // of peaks on its far side. Concentrate samples around the camera target.
  const extent = offset + Math.acos(1 / eyeRadius) + Math.acos(1 / (1 + height)) + .025;
  return { axes, eye, distance, extent, height };
}

const DEPTH_VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D elevationMap, surfaceLandMap, highlands;
uniform vec4 highlandRect;
uniform bool surfaceMaskReady;
uniform mat3 camera, terrainAxes;
uniform vec3 terrainEye;
uniform vec2 viewportScale;
uniform float terrainDistance, heightScale, extent;
uniform int cells;
const float PI = 3.141592653589793;

void main() {
  // Generate latitude-independent strips around the current target. Duplicate
  // the two end vertices at each row boundary to connect strips without a VBO.
  int stride = (cells + 2) * 2;
  int column = gl_VertexID % stride;
  int index = clamp(column - 1, 0, 2 * cells + 1);
  vec2 grid = vec2(index / 2, gl_VertexID / stride + index % 2) * (2. / float(cells)) - 1.;
  float r = length(grid);
  float inner = min(extent, .039 + .32 * terrainDistance);
  float warp = r * r * r * r;
  float angle = min(3.10, r * (inner + (extent - inner) * warp));
  vec3 dir = camera * vec3(grid * (sin(angle) / max(r, .000001)), cos(angle));
  float lon = dot(dir.xz, dir.xz) < 1.e-12 ? 0. : atan(dir.x, dir.z);
  vec2 uv = vec2(.5 + lon / (2. * PI), .5 - asin(clamp(dir.y, -1., 1.)) / PI);
  float spacing = (inner + 5. * (extent - inner) * warp) * 2. / float(cells);
  float lod = max(0., log2(spacing * float(textureSize(elevationMap, 0).x) / (2. * PI)) - .55);
  float h = textureLod(elevationMap, uv, lod).r;
  if (highlandRect.z > 0.) {
    vec2 local = vec2(fract(uv.x - highlandRect.x), uv.y - highlandRect.y) / highlandRect.zw;
    float edge = .5 - max(abs(local.x - .5), abs(local.y - .5));
    float blend = smoothstep(.005, .12, edge) * (1. - smoothstep(.97, .995, abs(dir.y)));
    float level = max(0., log2(spacing * float(textureSize(highlands, 0).x) * (9. / (2. * PI))) - .6);
    h = mix(h, textureLod(highlands, local, level).r, blend);
  }
  if (surfaceMaskReady) h *= smoothstep(.04, .85, textureLod(surfaceLandMap, uv, lod).r);
  vec3 relative = transpose(terrainAxes) * (dir * (1. + h * heightScale) - terrainEye);
  float w = -relative.z / terrainDistance;
  gl_Position = vec4(relative.xy / viewportScale, (2. * ${DEPTH_OFFSET} - 1.) * w - 2. * ${DEPTH_SCALE}, w);
}`;

const DEPTH_FRAGMENT = `#version 300 es
precision highp float;
void main() {}
`;

export const TERRAIN_SHADER = `
uniform bool terrainView;
uniform sampler2D terrainDepth, highlands;
uniform vec4 highlandRect;
uniform float heightScale;
uniform mat3 terrainAxes;
uniform vec3 terrainEye;
uniform float terrainDistance;
const float NATIVE_HEIGHT = ${MAX_HEIGHT};

vec3 terrainRay(vec2 p) {
  return terrainAxes * vec3(p, -terrainDistance);
}

vec2 highlandUV(vec2 uv) {
  return vec2(fract(uv.x - highlandRect.x), uv.y - highlandRect.y) / highlandRect.zw;
}

float highlandCoverage(vec2 local, vec3 point) {
  float edge = .5 - max(abs(local.x - .5), abs(local.y - .5));
  return smoothstep(.005, .12, edge) * (1. - smoothstep(.97, .995, abs(point.y)));
}

float terrainRange(float depth) {
  return ${DEPTH_SCALE} / (${DEPTH_OFFSET} - depth);
}
`;

export const HIGHLANDS_SHADER = `
// The detailed height grid controls exposure of the rock. Shape the finer
// material in Earth coordinates so it follows the slope during an orbit.
vec3 rockFace(vec3 base, vec3 point, float h, vec3 normal, vec3 sun,
              float exposure, float scree, float slope, float footprint) {
  float strength = landBlend * max(exposure, .72 * scree);
  if (strength <= .001) return base;
  float luminance = dot(base, vec3(.24, .66, .10));
  float ink = smoothstep(.08, .24, luminance);
  float snow = smoothstep(.56, .82, min(base.r, min(base.g, base.b)))
             * smoothstep(-.02, .15, base.b - base.r + .07);
  float warmth = clamp(.5 + 1.5 * (base.r - base.b), 0., 1.);
  vec3 stone = mix(vec3(.38,.42,.45), vec3(.61,.535,.437), warmth);
  stone *= .87 + .29 * ink;
  float relief = 0.;
  // Stop each texture scale before it falls below a pixel. When seen at
  // grazing angles use the wider screen axis to avoid shivering bands.
  if (skyNoiseReady && !compactEffects && footprint < .00038 && globeZoom > 17.) {
    float resolved = 1. - smoothstep(.00009,.00038,footprint);
    vec3 strataPos = point * (1. + NATIVE_HEIGHT * h);
    vec3 warp = worldNoise(strataPos * 725. + vec3(2.1,3.7,-7.6));
    // The bedding planes follow elevation with a shallow dip and folds.
    // Include the height gradient in the footprint of the narrow ledges.
    float phase = 92. * h + 930. * dot(point, vec3(.54,.69,-.48)) + 3.1 * warp.g + .8 * warp.b;
    float layerDetail = 1. - smoothstep(.25,1.16,footprint * (930. + 92. * slope / NATIVE_HEIGHT));
    float bed = .5 + .5 * sin(phase);
    float ledges = (smoothstep(.38,.84,bed) - .44) * layerDetail;
    float outcrop = .13 * warp.r + .14 * warp.b;
    relief = resolved * (outcrop + exposure * ledges * .17);
    if (footprint < .00013) {
      float resolvedGrain = 1. - smoothstep(.000025,.00013,footprint);
      vec3 grain = worldNoise(strataPos * 19400. + warp * 2.8);
      float clefts = smoothstep(.15,.87,abs(grain.g + .45 * warp.g));
      float stoneBed = sin(phase * 1.71 + 1.4 * grain.g) * layerDetail;
      float split = smoothstep(.44,.89,abs(grain.r - .46 * grain.g));
      relief += resolvedGrain * (.15 * grain.b + exposure * (.082 * stoneBed - .14 * split * clefts) + .17 * scree * grain.g);
    }
    relief *= mix(.64, 1., smoothstep(-.2,.35,dot(normal,sun)));
  }
  vec3 material = mix(base, stone, .71 * strength * ink * (1. - .88 * snow));
  return material * (1. + relief * ink * min(1.,strength * 2.4) * (1. - .65 * snow));
}

// Gradient, valley occlusion and a short sunward horizon test all use
// the same metre grid as the geometry, independent of the political map.
vec3 shadeHighlands(vec3 base, vec3 point, vec2 uv, vec2 dx, vec2 dy, vec3 sun, float land) {
  if (highlandRect.z <= 0. || land <= 0.) return base;
  float light = dot(point, sun);
  vec2 local = highlandUV(uv);
  float blend = highlandCoverage(local, point) * land * smoothstep(-.08, .20, light);
  if (blend <= 0.) return base;
  float texels = float(textureSize(highlands, 0).x);
  vec2 footprint = max(abs(dx), abs(dy)) / highlandRect.zw;
  float lod = clamp(log2(max(.01, texels * max(footprint.x, footprint.y))) - .9, 0., 4.);
  float h = textureLod(highlands, local, lod).r;
  vec2 stepUV = vec2(exp2(lod) / texels, 0.);
  float west = textureLod(highlands, local - stepUV, lod).r;
  float east = textureLod(highlands, local + stepUV, lod).r;
  float north = textureLod(highlands, local - stepUV.yx, lod).r;
  float south = textureLod(highlands, local + stepUV.yx, lod).r;
  vec3 E = normalize(vec3(point.z, 0., -point.x));
  vec3 N = cross(point, E);
  float linear = exp2(lod) * (2. * PI / (9. * texels));
  float parallel = max(.10, length(point.xz));
  vec2 gradient = vec2((west - east) / parallel, south - north) * (.5 / linear);
  // Geometry exaggeration affects the lighting, while physical slope
  // drives exposure. A height-scale adjustment cannot turn meadows to rock.
  float physicalSlope = length(gradient) * NATIVE_HEIGHT;
  vec3 normal = normalize(point + (E * gradient.x + N * gradient.y) * min(heightScale, .017));
  float diffuse = max(0., dot(normal, sun));
  float middle = textureLod(highlands, local, lod + 2.).r;
  float broad = textureLod(highlands, local, lod + 3.8).r;
  float localRise = h - middle;
  float broadRise = h - broad;
  float ridge = smoothstep(.004, .074, localRise);
  float hollow = smoothstep(.005, .065, -localRise);
  float relief = clamp(3.3 * localRise + 1.85 * broadRise, -.32, .14);
  float mountain = smoothstep(.061, .25, h + 2.4 * abs(localRise));
  float exposure = mountain * smoothstep(.08,.42,physicalSlope + .08 * ridge);
  float scree = mountain * hollow * smoothstep(.045,.18,physicalSlope)
              * (1. - smoothstep(.23,.52,physicalSlope));
  float shade = 0.;
  if (light > .015 && light < .94 && h > .01) {
    vec2 walk = vec2(dot(E, sun) / parallel, -dot(N, sun));
    float stride = exp2(lod) * 1.65;
    float spacing = compactEffects ? 2.52 : 1.82;
    for (int i = 0; i < 7; ++i) {
      if (compactEffects && i == 5) break;
      float terrain = textureLod(highlands, local + walk * (stride / texels), lod + .38 * float(i)).r;
      float slope = (terrain - h) * heightScale / (stride * (2. * PI / (9. * texels)));
      shade = max(shade, smoothstep(light + .03, light + .32, slope));
      stride *= spacing;
    }
  }
  vec2 angularScale = vec2(2. * PI * parallel, PI);
  float angularFootprint = max(length(dx * angularScale), length(dy * angularScale));
  vec3 rock = rockFace(base, point, h, normal, sun, exposure, scree, physicalSlope, angularFootprint);
  vec3 skylight = mix(vec3(.39, .49, .65), vec3(.62, .69, .80), dot(normal, point));
  vec3 lit = rock * (skylight + vec3(.63, .54, .42) * diffuse * (1. - shade * .88));
  lit *= 1. + relief * .90 + .060 * ridge * exposure - .059 * hollow * mountain - .18 * shade;
  return mix(base, lit, blend);
}
`;

// Cache the hardware depth buffer across lighting, cloud and wave frames.
// Only movement, displacement or a viewport change invalidates geometry.
export function createGlobeTerrain(gl, program, compile, onChange, compact) {
  const small = compact || globalThis.navigator?.deviceMemory <= 4 || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 4096;
  const cells = small ? 240 : 480;
  let pass, target, depth, elevation, projection, patch;
  let width = 0, height = 0, failed = false;
  const locations = {};
  const display = {};
  const names = ["terrainEye", "terrainAxes", "terrainDistance", "highlands", "highlandRect", "heightScale"];
  function release() {
    patch?.dispose();
    patch = null;
    elevation?.dispose();
    elevation = null;
    if (depth) gl.deleteTexture(depth);
    if (target) gl.deleteFramebuffer(target);
    if (pass) gl.deleteProgram(pass);
    depth = target = pass = projection = null;
    width = height = 0;
  }
  function fallback() {
    release();
    failed = true;
    onChange();
  }
  function load() {
    if (elevation || failed) return;
    try {
      pass = compile(gl, DEPTH_VERTEX, DEPTH_FRAGMENT);
      for (const key of [...names, "surfaceMaskReady", "surfaceLandMap", "camera", "extent", "cells", "viewportScale"]) {
        locations[key] = gl.getUniformLocation(pass, key);
      }
      for (const key of [...names, "terrainDepth"]) display[key] = gl.getUniformLocation(program, key);
      patch = createElevationPatch(gl, onChange, small);
      elevation = createGlobeElevation(gl, pass, () => {
        if (elevation.failed) fallback();
        else onChange();
      }, small);
    } catch {
      fallback();
    }
  }

  function allocate(w, h) {
    target ||= gl.createFramebuffer();
    depth ||= gl.createTexture();
    if (!depth || !target) return false;
    gl.activeTexture(gl.TEXTURE0 + DEPTH_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE || gl.getError() !== gl.NO_ERROR) return false;
    width = w;
    height = h;
    return true;
  }
  function setProjection(uniforms) {
    gl.uniformMatrix3fv(uniforms.terrainAxes, false, projection.axes);
    gl.uniform3fv(uniforms.terrainEye, projection.eye);
    gl.uniform1f(uniforms.terrainDistance, projection.distance);
    gl.uniform1f(uniforms.heightScale, projection.height);
    gl.uniform1i(uniforms.highlands, 16);
    gl.uniform4fv(uniforms.highlandRect, patch?.rect || [0, 0, 0, 0]);
  }
  function render(matrix, camera, exaggeration, viewport, dirty, maskReady) {
    if (!elevation?.ready) return false;
    const { w, h, sx, sy } = viewport;
    const resize = width !== w || height !== h;
    if (!dirty && !resize && projection) return true;
    try {
      if (resize && !allocate(w, h)) {
        fallback();
        return false;
      }
      patch?.update(Math.atan2(matrix[6], matrix[8]) / RADIANS,
        Math.asin(Math.min(1, Math.max(-1, matrix[7]))) / RADIANS, camera.zoom);
      projection = terrainProjection(matrix, camera.zoom, camera.pitch, camera.bearing, exaggeration);
      gl.useProgram(pass);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      setProjection(locations);
      gl.uniformMatrix3fv(locations.camera, false, matrix);
      gl.uniform2f(locations.viewportScale, sx, sy);
      gl.uniform1i(locations.cells, cells);
      gl.uniform1i(locations.surfaceMaskReady, maskReady);
      gl.uniform1i(locations.surfaceLandMap, 10);
      gl.uniform1f(locations.extent, projection.extent);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, cells * (cells + 2) * 2);
      gl.useProgram(program);
      setProjection(display);
      gl.uniform1i(display.terrainDepth, DEPTH_UNIT);
      return true;
    } finally {
      gl.disable(gl.DEPTH_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.useProgram(program);
    }
  }
  return {
    load, render, compact: small, dispose: release,
    get projection() { return projection; },
    get cells() { return cells; },
    get highlandRect() { return patch?.rect || [0, 0, 0, 0]; },
    get status() { return failed ? "failed" : elevation?.ready ? "ready" : elevation ? "loading" : "idle"; },
    get bytes() { return (patch?.bytes || 0) + (elevation?.bytes || 0) + width * height * 4; },
  };
}
