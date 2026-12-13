// City and landmark anchors use the same elevation, coast and depth
// projection as the globe's terrain prepass.
export const CITY_GROUND_SHADER = `
uniform sampler2D structureElevation, structureHighland, structureLandMap;
uniform sampler2D structureShore, structureRiver;
uniform mat3 structureAxes, structureCamera, structureFineCamera;
uniform vec3 structureEye;
uniform vec2 structureViewport, structureFineScale;
uniform vec4 structureHighlandRect, structureShoreRect;
uniform float structureDistance, structureExtent, structureHeight, structureCells;
uniform bool structureMaskReady, structureLocalShore, structureRiverReady;
const float STRUCTURE_PI = 3.141592653589793;

vec2 structureUV(vec3 direction) {
  float lon = dot(direction.xz, direction.xz) < 1.e-12 ? 0. : atan(direction.x, direction.z);
  return vec2(.5 + lon / (2. * STRUCTURE_PI), .5 - asin(clamp(direction.y, -1., 1.)) / STRUCTURE_PI);
}

vec3 structureAnchor(vec3 direction) {
  vec2 uv = structureUV(direction);
  float inner = min(structureExtent, .039 + .32 * structureDistance);
  float angle = acos(clamp(dot(direction, structureCamera[2]), -1., 1.));
  float outer = max(.000001, structureExtent - inner);
  float r = min(angle / inner, pow(angle / outer, .2));
  float warp;
  for (int i = 0; i < 4; i++) {
    warp = r*r*r*r;
    r = max(0., r - (r * (inner + outer * warp) - angle) / (inner + 5. * outer * warp));
  }
  warp = r*r*r*r;
  float spacing = (inner + 5. * (structureExtent - inner) * warp) * 2. / structureCells;
  float lod = max(0., log2(spacing * float(textureSize(structureElevation, 0).x) / (2. * STRUCTURE_PI)) - .55);
  float height = textureLod(structureElevation, uv, lod).r;
  if (structureHighlandRect.z > 0.) {
    vec2 local = vec2(fract(uv.x - structureHighlandRect.x), uv.y - structureHighlandRect.y) / structureHighlandRect.zw;
    float edge = .5 - max(abs(local.x - .5), abs(local.y - .5));
    float fade = smoothstep(.005, .12, edge) * (1. - smoothstep(.97, .995, abs(direction.y)));
    float level = max(0., log2(spacing * float(textureSize(structureHighland, 0).x) * (9. / (2. * STRUCTURE_PI))) - .6);
    height = mix(height, textureLod(structureHighland, local, level).r, fade);
  }
  if (structureMaskReady) height *= smoothstep(.04, .85, textureLod(structureLandMap, uv, lod).r);
  return direction * (1. + height * structureHeight);
}

vec4 structureClip(vec3 world) {
  vec3 relative = transpose(structureAxes) * (world - structureEye);
  float w = -relative.z / structureDistance;
  return vec4(relative.xy / structureViewport, 1.004 * w - .12, w);
}

float structureLand(vec3 direction) {
  vec2 uv = structureUV(direction);
  float land = structureMaskReady ? textureLod(structureLandMap, uv, 0.).r : 0.;
  if (structureShoreRect.z > 0.) {
    vec2 mapped = (uv - structureShoreRect.xy) / structureShoreRect.zw;
    vec2 inset = min(mapped, 1. - mapped);
    float blend = smoothstep(0., .085, min(inset.x, inset.y));
    if (blend > 0.) land = mix(land, textureLod(structureShore, mapped, 0.).r, blend);
  }
  if (structureRiverReady || structureLocalShore) {
    vec3 q = transpose(structureFineCamera) * direction;
    vec2 p = q.xy * structureFineScale;
    float blend = smoothstep(0., .035, .5 - max(abs(p.x), abs(p.y))) * smoothstep(.08, .24, q.z);
    vec2 st = .5 + p * vec2(1., -1.);
    if (blend > 0. && structureLocalShore) land = mix(land, textureLod(structureShore, st, 0.).r, blend);
    if (blend > 0. && structureRiverReady) {
      float river = textureLod(structureRiver, st, 0.).r;
      land *= 1. - blend * smoothstep(.50, .59, river);
    }
  }
  return land;
}

// A generalized river can cover a real waterfront landmark. Select the
// closest dry bank for both its mesh and label, within one city block at
// this stylized scale. Do not place sites in the middle of a lake.
bool structureMonument(inout vec3 origin) {
  if (structureLand(origin) >= .65) return true;
  vec3 east = normalize(vec3(origin.z, 0., -origin.x));
  vec3 north = cross(origin, east);
  for (int ring = 1; ring <= 3; ring++) {
    for (int i = 0; i < 8; i++) {
      float a = float(i) * (STRUCTURE_PI / 4.);
      vec3 candidate = normalize(origin + (east * cos(a) + north * sin(a)) * (.48 * float(ring) / 6371.));
      if (structureLand(candidate) >= .70) {
        origin = candidate;
        return true;
      }
    }
  }
  return false;
}

bool structurePort(inout vec3 origin, vec3 east, vec3 north, out vec2 inland) {
  bool dry = structureLand(origin) >= .70;
  const vec2 BEARINGS[8] = vec2[8](
    vec2(1.,0.), vec2(0.,1.), vec2(-1.,0.), vec2(0.,-1.), vec2(.707,.707), vec2(-.707,-.707),
    vec2(-.707,.707), vec2(.707,-.707)
  );
  for (int ring = 1; ring <= 3; ring++) {
    float distance = 1.2 * float(ring) / 6371.;
    for (int i = 0; i < 8; i++) {
      vec2 bearing = BEARINGS[i];
      vec3 samplePoint = normalize(origin + (east * bearing.x + north * bearing.y) * distance);
      float land = structureLand(samplePoint);
      if (dry && land < .38) {
        inland = -bearing;
        return true;
      }
      if (!dry && land > .72) {
        origin = samplePoint;
        inland = bearing;
        return true;
      }
    }
  }
  return false;
}
`;

const locations = new WeakMap();
const identity = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
const emptyRect = new Float32Array(4);

// Call with the equivalent terrain pass frame and bindings before drawing.
export function bindCityGround(gl, program, frame) {
  let cache = locations.get(program);
  if (!cache) {
    cache = new Map();
    locations.set(program, cache);
  }
  function uniform(name) {
    if (!cache.has(name)) cache.set(name, gl.getUniformLocation(program, "structure" + name));
    return cache.get(name);
  }
  const highland = frame.highlandRect?.[2] > 0;
  const shore = frame.shoreRect?.[2] > 0;
  const hasFine = !!(frame.fineCamera && frame.fineScale);
  const localShore = hasFine && !shore && !!frame.localShore;
  const river = hasFine && !!frame.riverPatch;
  gl.uniformMatrix3fv(uniform("Axes"), false, frame.axes);
  gl.uniformMatrix3fv(uniform("Camera"), false, frame.camera || frame.axes);
  gl.uniformMatrix3fv(uniform("FineCamera"), false, frame.fineCamera || identity);
  gl.uniform3fv(uniform("Eye"), frame.eye);
  gl.uniform2f(uniform("Viewport"), frame.sx, frame.sy);
  gl.uniform2f(uniform("FineScale"), frame.fineScale?.[0] || 0, frame.fineScale?.[1] || 0);
  gl.uniform4fv(uniform("HighlandRect"), frame.highlandRect || emptyRect);
  gl.uniform4fv(uniform("ShoreRect"), frame.shoreRect || emptyRect);
  gl.uniform1f(uniform("Distance"), frame.distance);
  gl.uniform1f(uniform("Extent"), frame.extent);
  gl.uniform1f(uniform("Height"), frame.heightScale);
  gl.uniform1f(uniform("Cells"), frame.cells || (frame.compact ? 240 : 480));
  gl.uniform1i(uniform("MaskReady"), !!frame.maskReady);
  gl.uniform1i(uniform("LocalShore"), localShore);
  gl.uniform1i(uniform("RiverReady"), river);
  gl.uniform1i(uniform("Elevation"), 14);
  gl.uniform1i(uniform("Highland"), highland ? 16 : 14);
  gl.uniform1i(uniform("LandMap"), frame.maskReady ? 10 : 14);
  gl.uniform1i(uniform("Shore"), shore || localShore ? 7 : 14);
  gl.uniform1i(uniform("River"), river ? 6 : 14);
}
