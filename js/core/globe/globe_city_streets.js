import { CITY_GROUND_SHADER } from "./globe_city_model_ground.js";

// Receiver quads are projected conservatively. The fragment shader then
// reconstructs the terrain position, so a road follows the actual slope
// and a foreground ridge never receives another valley's street grid.
const COMMON = `
precision highp float;
precision highp sampler2D;
${CITY_GROUND_SHADER}
uniform vec3 structureSun;
uniform float structurePixelScale;
uniform sampler2D structureTerrainDepth;
`;

export const STREET_VERTEX = `#version 300 es
${COMMON}
layout(location=3) in vec3 anchor;
layout(location=4) in vec3 size;
layout(location=5) in vec4 placement;
layout(location=6) in vec4 material;
flat out vec3 centre, rightAxis, upAxis;
flat out vec3 dimensions;
flat out vec4 detail;
flat out vec2 shadowVector;
void main() {
  vec3 east = normalize(vec3(anchor.z, 0., -anchor.x));
  vec3 north = cross(anchor, east);
  vec3 direction = normalize(anchor + (east * placement.x + north * placement.y) / 6371.);
  bool surface = material.w >= 4.;
  bool monument = material.w == 2.;
  if (!surface && (monument ? !structureMonument(direction) : structureLand(direction) < .65)) {
    gl_Position = vec4(0., 0., 2., 1.);
    return;
  }
  rightAxis = east * placement.z + north * placement.w;
  upAxis = north * placement.z - east * placement.w;
  if (!surface && !monument && max(size.x, size.y) > .67) {
    vec3 span = .42 / 6371. * (rightAxis * size.x + upAxis * size.y);
    if (min(structureLand(normalize(direction + span)), structureLand(normalize(direction - span))) < .55) {
      gl_Position = vec4(0., 0., 2., 1.);
      return;
    }
  }
  centre = direction;
  vec3 base = structureAnchor(centre);
  float daylight = dot(centre, structureSun);
  vec2 sunPlane = vec2(dot(rightAxis, structureSun), dot(upAxis, structureSun));
  float reach = min(3.6, size.z / max(.32, daylight));
  shadowVector = surface ? vec2(0.) : -sunPlane * reach * smoothstep(.0,.12,daylight);
  dimensions = size;
  detail = material;
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  vec2 extent = (surface ? .51 : .92) * size.xy + .5 * abs(shadowVector);
  vec2 offset = shadowVector * .5 + corner * extent;
  vec3 point = base + (rightAxis * offset.x + upAxis * offset.y) / 6371.;
  vec4 clip = structureClip(point);
  // Pad in screen Y as well, even when looking almost along a street.
  vec2 viewY = vec2(dot(rightAxis,structureAxes[1]),dot(upAxis,structureAxes[1]));
  clip.y += dot(corner, sign(viewY)) * min(.32, .18 * length(extent)) / (6371. * structureViewport.y);
  gl_Position = clip;
}`;

export const STREET_FRAGMENT = `#version 300 es
${COMMON}
flat in vec3 centre, rightAxis, upAxis;
flat in vec3 dimensions;
flat in vec4 detail;
flat in vec2 shadowVector;
uniform bool lamps;
uniform float lampBrightness;
out vec4 color;

void main() {
  vec2 screen = gl_FragCoord.xy / vec2(textureSize(structureTerrainDepth, 0));
  float depth = texelFetch(structureTerrainDepth, ivec2(gl_FragCoord.xy), 0).r;
  if (depth >= 1.) discard;
  vec2 plane = (screen * 2. - 1.) * structureViewport;
  float distanceRatio = .06 / (1.002 - depth);
  vec3 point = normalize(structureEye + structureAxes * vec3(plane,-structureDistance) * distanceRatio);
  vec3 delta = (point - centre) * 6371.;
  vec2 p = vec2(dot(delta,rightAxis),dot(delta,upAxis));
  vec2 halfSize = .5 * dimensions.xy;
  float incidence = dot(centre, structureSun);
  float day = smoothstep(-.14,.15,incidence);
  float scale = structurePixelScale / (6371. * distanceRatio);
  float visibility = smoothstep(1.7,6.5,scale);
  float dry = smoothstep(.42,.85,structureLand(point));
  if (dry < .01 || visibility < .01) discard;
  float alpha;
  vec3 tint;
  if (detail.w == 6.) {
    // Low relief roofs and garden courts dissolve into the landscape.
    // A displaced street pattern breaks the radial silhouette at the edge.
    vec2 q = p / halfSize;
    vec2 neighbourhood = p * vec2(2.13,2.61) + detail.z * 8.;
    neighbourhood += .49 * sin(neighbourhood.yx * .57);
    vec2 cell = floor(neighbourhood);
    vec3 h = fract(vec3(cell.xyx) * vec3(.1031,.103,.0973));
    h += dot(h,h.yzx + 33.33);
    vec2 seed = fract((h.xx+h.yz)*h.zy);
    float envelope = length(q) + .21 * (seed.x - .5);
    float presence = 1. - smoothstep(.42,1.,envelope);
    vec2 within = abs(fract(neighbourhood) - .5 + .19 * (seed - .5));
    vec2 footprint = within / (.44 + .47 * seed.yx);
    float parcel = 1. - smoothstep(.28,.52,max(footprint.x,footprint.y));
    vec3 stone = mix(vec3(.535,.43,.335),vec3(.56,.55,.51),detail.x);
    vec3 garden = mix(vec3(.37,.38,.31),vec3(.215,.345,.196),detail.y);
    bool green = seed.y < .34;
    tint = mix(vec3(.44,.415,.37), green ? garden : stone * (.72 + .49 * seed.x), parcel);
    tint *= mix(vec3(.10,.12,.18),vec3(.60 + .41 * max(incidence,0.)),day);
    if (lamps && !green) tint += vec3(.37,.21,.093) * parcel * seed.x * (1. - day)
      * lampBrightness / (.55 + lampBrightness);
    alpha = presence * (.24 + .27 * parcel) * smoothstep(3.,9.,scale);
  } else if (detail.w >= 4.) {
    vec2 edge = halfSize - abs(p);
    if (min(edge.x,edge.y) < 0.) discard;
    float aa = .84 / scale;
    bool link = detail.w == 5.;
    float width = dimensions.z;
    // Intersecting roads share the same edge in the adjacent cells.
    // The low-contrast outer band acts as a sidewalk.
    float margin = link ? abs(p.y) : min(edge.x, edge.y);
    float lane = 1. - smoothstep(width - aa, width + aa, margin);
    float walk = 1. - smoothstep(width + .025 - aa, width + .05 + aa, margin);
    float axis = 1. - smoothstep(.006, .006 + aa, margin);
    vec3 paving = mix(vec3(.51,.45,.37),vec3(.42,.42,.40),detail.x);
    vec3 asphalt = mix(vec3(.53,.433,.315),vec3(.332,.331,.315),detail.x);
    tint = mix(paving * (.90 + .18 * detail.z), vec3(.66,.61,.51), walk);
    tint = mix(tint,asphalt,lane);
    tint += vec3(.20,.17,.11) * axis * smoothstep(.034,.067,width);
    tint *= mix(vec3(.072,.102,.158), vec3(.64 + .39 * max(.0,incidence)),day);
    if (lamps) {
      float light = mix(.58,1.,detail.z) * (link ? .41 : 1.);
      float spill = .26 + .61 * walk + .53 * lane + .26 * axis;
      tint += vec3(1.,.62,.29) * (1. - day) * light * spill * lampBrightness / (.55 + lampBrightness);
    }
    if (link) {
      float verge = 1. - smoothstep(.10,.36,margin);
      tint = mix(vec3(.30,.355,.222) * (.1 + .8 * day),tint,walk);
      alpha = .24 * verge + .38 * walk;
    } else {
      alpha = mix(.36 + .19 * detail.y,.73,walk);
    }
  } else {
    bool tree = detail.w == 3.;
    vec2 span = halfSize * (tree ? .87 : detail.w == 2. ? .62 : .96);
    vec2 n = p / span;
    vec2 ray = shadowVector / span;
    float along = clamp(dot(n,ray) / max(.001,dot(ray,ray)),0.,1.);
    vec2 d = abs(n - ray * along);
    float shadow = tree ? length(d) : mix(max(d.x,d.y), length(d), .32);
    float edge = .24 + .25 * along + min(.49,.35 / (scale * min(span.x,span.y)));
    float shade = 1. - smoothstep(.88 - edge, .88 + edge, shadow);
    float contact = 1. - smoothstep(.72,1.59,max(abs(n.x),abs(n.y)));
    float direct = shade * smoothstep(-.02,.17,incidence) * (1. - along * .36);
    alpha = (tree ? .63 : 1.) * ((.19 + .22 * day) * contact + .45 * direct * (1. - .42 * contact));
    tint = vec3(.031,.043,.068) * day;
  }
  alpha *= dry * visibility;
  color = vec4(tint * alpha, alpha);
}`;
