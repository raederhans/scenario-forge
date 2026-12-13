// One field of ground emissions, sampled separately for direct light and
// the column of illuminated air along the line of sight.
export const LIGHT_OPTICS_SHADER = `
uniform sampler2D localLights;
uniform vec4 lightRect, lightControls;
uniform float lightHalo, historicalDensity, lightDetailFade;
uniform bool periodLights;

float nightDetail(vec2 uv, vec2 dx, vec2 dy, float global, float lodBias) {
  // The overview intentionally enlarges unresolved historical points.
  // Match their integrated brightness to the sparse near-field districts.
  if (periodLights) global *= mix(1., .32, smoothstep(4., 13., globeZoom));
  if (lightRect.z <= 0.) return global;
  vec2 q = patchUV(uv, lightRect);
  float edge = .5 - max(abs(q.x - .5), abs(q.y - .5));
  float blend = smoothstep(.015, .14, edge) * smoothstep(7., 13., globeZoom);
  if (blend <= 0.) return global;
  vec2 scale = exp2(lodBias) / lightRect.zw;
  float detail = textureGrad(localLights, q, dx * scale, dy * scale).r;
  return mix(global, detail, blend * smoothstep(0., 1., lightDetailFade));
}

float emissionPower(float radiance, float populationMask, float close) {
  float power;
  if (periodLights) {
    power = radiance * historicalDensity * mix(1.64, 1.33, smoothstep(.8, 4., globeZoom));
  } else {
    float corridor = 4. * radiance * (1. - radiance);
    power = lightControls.x * (1.22 * radiance + .51 * lightControls.y * corridor);
    // Population modulates existing settlements. Limit the footprint of
    // the lower-resolution demographic layer when inspecting a city.
    float population = populationMask * (.20 + lightControls.w * .68);
    power += population * mix(1., min(1., radiance * 3.), close);
    power *= mix(1.32, 1., smoothstep(1., 6., globeZoom));
  }
  return power;
}

// Upward flux for indirect light. Sample individual lamps only in the
// direct pass. The bank and cloud base see an area of the same city.
vec3 cityEmission(vec2 uv, vec2 dx, vec2 dy) {
  float land = landCoverage(uv, dx, dy);
  if (land <= 0.) return vec3(0.);
  vec2 field = textureGrad(surfaceLightMap, uv, dx, dy).rg;
  float radiance = nightDetail(uv, dx, dy, field.r, 0.);
  float power = emissionPower(radiance, field.g, smoothstep(3., 16., globeZoom));
  vec3 tint = periodLights ? vec3(1., .51, .22) : mix(vec3(1., .62, .32),
      vec3(1., .85, .67), smoothstep(.20, .96, radiance));
  return tint * (land * surfaceLightStrength * power);
}

// Unresolved neighbourhoods become a continuous field at distance. Up
// close, light points remain fixed to geographic cells, including at ±180°.
vec2 lampCells(vec2 uv, vec2 dx, vec2 dy, vec2 direction, vec2 grid) {
  float footprint = max(length(dx * grid), length(dy * grid));
  if (footprint >= 1.3) return vec2(1., .5);
  vec2 cell = uv * grid;
  vec3 h = fract(floor(cell).xyx * vec3(.1031, .1030, .0973));
  h += dot(h, h.yzx + 33.33);
  vec3 jitter = fract((h.xxy + h.yzz) * h.zyx);
  vec2 offset = fract(cell) - .5 - .66 * (jitter.xy - .5);
  float pin = exp2(-dot(offset, offset) * mix(27., 54., lightControls.z));
  float fade = 1. - smoothstep(.26, 1.3, footprint);
  // Different street orientations expose or screen individual sources when
  // seen from the side. No time-based flicker or screen-space noise.
  vec2 axis = normalize(jitter.xy - .5 + vec2(.0001, 0.));
  float aligned = dot(axis, direction);
  float aspect = 1. + .87 * (2. * aligned * aligned - dot(direction, direction));
  float intensity = .16 + .56 * jitter.z + pin * (.55 + 4.3 * jitter.z) * aspect;
  return mix(vec2(1., .5), vec2(intensity, jitter.z), fade);
}

vec3 cityGlow(vec3 point, vec3 eyeDir, vec2 uv, vec2 dx, vec2 dy, float land) {
  if (surfaceLightStrength <= 0. || lightBrightness <= 0.) return vec3(0.);
  float view = clamp(dot(point, eyeDir), .0, 1.);
  float slant = 1. / sqrt(.024 + .976 * view * view);
  float sharpness = lightControls.z;
  float close = smoothstep(3., 16., globeZoom);
  float bias = mix(.38, -1.15, sharpness);
  vec2 global = textureGrad(surfaceLightMap, uv, dx * exp2(bias), dy * exp2(bias)).rg;
  if (land <= 0. && (lightHalo <= 0. || global.r <= .001)) return vec3(0.);
  float radiance = nightDetail(uv, dx, dy, global.r, bias);
  // Sample higher in the atmosphere along the eye ray. At shallow angles
  // this displaces the glow toward the skyline without moving the source.
  vec3 east = vec3(point.z, 0., -point.x) / max(.001, length(point.xz));
  vec2 direction = vec2(dot(east, eyeDir), dot(cross(point, east), eyeDir));
  vec2 offset = direction * vec2(1. / max(.08, length(point.xz)), -2.) * (.000043 * slant);
  float halo = 0.;
  if (lightHalo > 0.) {
    vec2 haloUV = uv + offset;
    vec2 blur = vec2(.00075, .0015) * mix(1., .38, close);
    vec2 hx = length(dx) > blur.x ? dx * 1.6 : vec2(blur.x, 0.);
    vec2 hy = length(dy) > blur.y ? dy * 1.6 : vec2(0., blur.y);
    halo = textureGrad(surfaceLightMap, haloUV, hx, hy).r;
    halo = nightDetail(haloUV, hx, hy, halo, .12);
    // Only the scatter crosses a shoreline. Check for nearby land on the
    // emitting side so isolated light data on scenario water stay hidden.
    if (halo > 0. && land < 1.) halo *= max(land, landCoverage(haloUV, hx * 1.65, hy * 1.65));
  }
  if (radiance + halo + global.g < .001) return vec3(0.);
  // The overview grid is ~1.2 km across at the equator. Use a fixed
  // second grid at street scale so the original light cells never cover
  // a whole parcel. Crossfade between fixed origins to avoid swimming.
  float streetScale = terrainView ? smoothstep(48., 152., globeZoom) : 0.;
  vec2 lamp = vec2(0.);
  if (streetScale < 1.) lamp = lampCells(uv, dx, dy, direction, vec2(32768., 16384.));
  if (streetScale > 0.) {
    vec2 fine = lampCells(uv, dx, dy, direction, vec2(114688., 57344.));
    // Dark gaps between groups keep the existing satellite field from
    // turning the countryside around a city into uniformly lit speckle.
    float neighbourhood = skyNoiseReady ? skyCloud(point * 3270.) : .5;
    float cluster = smoothstep(.28,.73,neighbourhood);
    // At the last few zoom stops windows and street lamps carry the
    // highlights. Keep a diffuse background, compress isolated hot pixels.
    fine.x *= (.18 + .97 * cluster) * (.32 + .81 * smoothstep(.35,.79,fine.y));
    fine.x = mix(fine.x, .028 + .42 * fine.x / (1. + .56 * fine.x),
                 smoothstep(132., 360., globeZoom));
    lamp = mix(lamp, fine, streetScale);
  }
  float power = emissionPower(radiance, global.g, close);
  halo *= periodLights ? historicalDensity : lightControls.x;
  float contrast = mix(.82, 1.12, sharpness);
  float transmission = exp2(-.29 * (slant - 1.));
  float direct = power * contrast * lamp.x * transmission * land;
  float scattered = halo * lightHalo * (.36 + .12 * slant) * (.64 + .36 * transmission);
  vec3 warm = periodLights ? vec3(1., .52, .19) : vec3(1., .65, .30);
  if (!periodLights && skyNoiseReady && close > 0.) {
    float district = skyCloud(point * 1170.);
    warm = mix(warm, vec3(.82, .92, 1.), close * smoothstep(.36, .72, district));
    direct *= mix(1., .66 + .64 * smoothstep(.17, .78, district), close);
    scattered *= 1. - .28 * close;
  }
  vec3 core = mix(warm, vec3(1., .93, .80), smoothstep(.10, 1.2, direct) *
                  (.58 + .42 * lamp.y) * (periodLights ? .68 : 1.));
  core.gb *= mix(vec2(.76, .53), vec2(1.), transmission);
  return (direct * core + scattered * vec3(1., .46, .14)) * surfaceLightStrength;
}
`;
