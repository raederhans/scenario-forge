// River and ground maps share the orthographic projection. Only the bank
// footprint is in patch pixels. Wave phase and light sources live on Earth.
export const RIVER_SURFACE_SHADER = `
uniform vec4 riverPaint;

// Advect the same Earth-fixed detail twice, half a cycle apart. Each sample
// resets at zero weight, so bends don't stretch into streaks over time.
vec3 riverCurrent(vec3 point, vec3 tangent, float channel, float marine, float pixelRadius) {
  float detail = 1. - smoothstep(.00012, .00042, pixelRadius);
  vec3 grain = point * 3550.;
  float time = waveSeconds * .21;
  float phase = fract(time);
  float alternate = fract(time + .5);
  float speed = mix(1.1, 3.1, channel);
  // Reduce the current and add slow tidal oscillation in the mixing zone.
  vec3 sweep = tangent * speed * (1. - .76 * marine);
  grain -= tangent * (.8 * marine * sin(waveSeconds * .29));
  vec3 a = worldNoise(grain - sweep * (phase - .5));
  vec3 b = worldNoise(grain - sweep * (alternate - .5));
  return detail * mix(a, b, smoothstep(.0, .5, abs(phase - .5)));
}

vec3 riverWater(vec3 ground, vec3 point, vec3 eyeDir, vec2 uv, vec2 dx, vec2 dy,
                float pixelRadius, float land, Shore coast) {
  vec3 q = transpose(fineCamera) * point;
  vec2 xy = q.xy * fineScale;
  float edge = .5 - max(abs(xy.x), abs(xy.y));
  if (edge <= 0. || q.z <= .08) return ground;
  vec2 coord = .5 + xy * vec2(1., -1.);
  float radius = fineScale.x * float(textureSize(routeMap, 0).x);
  vec4 field = textureLod(routeMap, coord, 0.);
  // In tidal channels the mapped water polygon supplies the banks. Use
  // a filtered footprint of the branch to tint the whole channel instead
  // of projecting a second, narrower pair of banks onto the sea.
  float tidal = 0.;
  float plume = 0.;
  if (land < 1.) {
    float spread = log2(max(2., radius * .0024));
    plume = textureLod(routeMap, coord, spread).r;
    if (coast.weight > 0.) {
      float tail = textureLod(routeMap, coord, spread + 1.35).r;
      plume = max(plume, tail * .78 * coast.weight);
    }
    tidal = smoothstep(.015, .31, plume);
  }
  if (field.r <= .001 && tidal <= 0.) return ground;
  float fade = fineStrength * smoothstep(0., .035, edge) * smoothstep(.08, .24, q.z);
  float shore = (field.r * 255. - 128.) / 32.;
  float width = field.g * (255. / 16.);
  // Width is a half-width. A narrow stream can be smaller than one
  // screen pixel in an oblique view, even with a full resolution map.
  float aa = clamp(pixelRadius * radius, .52, 2.8);
  float fringe = min(3.7,aa + mix(1.15,2.45,landBlend));
  if (shore < -fringe && tidal <= 0.) return ground;
  float broad = smoothstep(1., 5., width);
  float wet = smoothstep(-aa, aa, shore) * min(1., width / aa);
  float deep = smoothstep(-.1, min(3.6, .86 * width + .45), shore);
  float cosine = dot(point, sunDirection);
  float day = smoothstep(-.17, .14, cosine);
  float grazing = 1. - clamp(dot(point, eyeDir), 0., 1.);
  // Let the real coastal colour and glints take over in the open sea.
  // The coarser mask blends gradually across the sheltered mouth.
  if (land < 1.) {
    float nearby = surfaceMaskReady ? textureLod(surfaceLandMap, uv, 1.6).r : .5;
    float banks = localShore ? textureLod(selectedMap, coord, log2(max(2., radius * .00045))).r : .2;
    wet = mix(tidal * smoothstep(.025, .77, nearby), wet, land);
    deep = mix(1. - smoothstep(.0, .62, banks), deep, land);
    broad = mix(1., broad, land);
    width = mix(6., width, land);
  }
  // A surveyed channel can be wider or displaced relative to its source
  // line. Shade its actual footprint and keep the intervening islands dry.
  float estuary = coast.weight * coast.marine;
  if (coast.weight > 0.) {
    float inlet = (1. - land) * smoothstep(.002, .14, plume) * mix(.46, .63, estuary);
    // Narrow rivers can disappear under bridges or be smaller than one
    // land-cover cell. Preserve a fine core only on these reaches.
    float km = field.g * (255. / 16.) * 6371. / radius;
    float core = smoothstep(-aa, aa, shore - .32 * field.g * (255. / 16.))
               * (1. - smoothstep(.72, 1.35, km));
    wet = mix(wet, max(inlet, core * land), coast.weight);
    deep = mix(deep, 1. - smoothstep(.04, .88, coast.banks), coast.weight);
    if (wet < .002) return ground;
  }
  float dry = .46, wetland = 0., slope = 0.;
  if (landBlend > 0. && land > .02 && terrainReady) {
    vec4 atlas = textureGrad(terrainNormals,uv,dx,dy);
    slope = length((atlas.rg * 255. - 128.) / 124.);
    if (landMaterialReady) {
      dry = atlas.b;
      wetland = clamp((128. - atlas.a * 255.) / 112.,0.,1.);
    }
  }
  float grain = 0.;
  if (land > .02 && landBlend > 0. && skyNoiseReady && !compactEffects && pixelRadius < .00057) {
    grain = worldNoise(point * 731.).g * (1. - smoothstep(.00019,.00057,pixelRadius));
  }
  float gentle = 1. - smoothstep(.19,.65,slope);
  float riverEdge = fringe * mix(.64,1.,gentle);
  // Keep the moisture strip on the floodplain side of the distance
  // field. Rock and narrow upstream reaches carry only a fine damp edge.
  float outside = smoothstep(-riverEdge,-.25,shore) * (1. - smoothstep(-.15,.9,shore));
  float bank = outside * land * day * (1. - coast.weight);
  float strength = fade * riverPaint.a;
  float ink = smoothstep(.045,.19,dot(ground,vec3(.24,.66,.10)));
  vec3 margin = mix(ground,ground * vec3(.76,.83,.77),strength * bank * ink);
  if (bank > 0. && landBlend > 0.) {
    vec3 mud = mix(vec3(.24,.21,.148),vec3(.42,.34,.224),smoothstep(.31,.88,dry));
    float reeds = vegetation ? wetland * gentle * (.62 + .3 * grain) : 0.;
    vec3 soil = mix(mud,vec3(.138,.229,.118),reeds);
    soil *= (.76 + .24 * smoothstep(.0,.6,cosine)) * (1. + .24 * grain);
    margin = mix(margin,soil,landBlend * gentle * strength * bank * ink * (.23 + .28 * wetland));
  }
  if (wet <= .001) return margin;

  vec3 inland = mix(vec3(.088, .275, .318), riverPaint.rgb, .18);
  vec3 shallow = mix(vec3(.255, .425, .396), inland, .36);
  vec3 riverBed = mix(vec3(.173,.327,.300),vec3(.334,.355,.255),smoothstep(.34,.92,dry));
  riverBed = mix(riverBed,vec3(.281,.326,.245),.60 * wetland);
  shallow = mix(shallow,riverBed,landBlend * land * (.32 + .11 * grain));
  vec3 water = mix(shallow, inland, deep);
  // Brackish shallows pick up suspended sediment. Keep this local to the
  // lower course and feather the plume over the live ocean colour.
  float sediment = smoothstep(.015, .27, plume) * coast.weight * min(1., sedimentStrength);
  if (sediment > 0. && skyNoiseReady) {
    vec3 eddy = worldNoise(point * 610. + .026 * waveSeconds);
    float silt = clamp(.46 + .2 * eddy.r + .13 * eddy.g + .09 * estuary, 0., .8);
    water = mix(water, vec3(.43, .39, .245), silt * sediment);
    wet *= 1. - .17 * estuary * (1. + eddy.b);
  }
  water *= .76 + .24 * smoothstep(0., .6, cosine);
  water = mix(vec3(.022, .053, .099), water, day);
  float film = smoothstep(.4, 2.7, width) * (.35 + .65 * deep);
  if (oceanReflection && film > 0.) {
    // Directed reaches store a unit vector. Undirected reaches use a
    // shorter doubled angle, sufficient for glints but never for flow.
    vec2 vector = field.ba * 2. - 1.;
    float magnitude = length(vector);
    vec2 unit = vector / max(.001, magnitude);
    float flow = smoothstep(.56, .80, magnitude) * smoothstep(.05, .30, field.r);
    vec2 axis = mix(unit, vec2(unit.x * unit.x - unit.y * unit.y, 2. * unit.x * unit.y), flow);
    axis *= smoothstep(.02, .28, field.r);
    vec2 eye = (transpose(fineCamera) * eyeDir).xy;
    float crossView = clamp(.5 * (dot(eye, eye) -
      dot(vec2(eye.x * eye.x - eye.y * eye.y, 2. * eye.x * eye.y), axis)), 0., 1.);
    vec3 waves = oceanRoughness(point, waveSeconds, pixelRadius);
    if (flow > 0. && skyNoiseReady && !compactEffects) {
      vec3 tangent = fineCamera * vec3(unit, -dot(unit, q.xy) / q.z);
      vec3 current = riverCurrent(point, normalize(tangent), deep, estuary, pixelRadius);
      waves = mix(waves, current, flow * .72);
      water += day * flow * (.075 * current.r + .032 * current.g) * vec3(.78, .95, 1.);
    }
    float facet = dot(waves, eyeDir - point * dot(point, eyeDir));
    if (cosine > 0.) {
      vec3 normal = normalize(point + waves * (.026 + .024 * broad));
      vec3 h = normalize(sunDirection + eyeDir);
      float spec = exp2(-940. * max(0., 1. - dot(normal, h)));
      vec3 light = mix(vec3(1., .62, .29), vec3(.93, .97, 1.), smoothstep(.04, .52, cosine));
      float reflection = (.085 + .57 * pow(grazing, 3.)) * (1. + .83 * facet);
      float ripple = .032 * waves.y + .018 * facet;
      water += day * film * vec3(.65, .92, 1.) * ripple;
      water += film * smoothstep(0., .15, cosine) * (light * (.43 * spec) +
        vec3(.36, .52, .72) * reflection * (1. - .31 * crossView));
    }
    if (nightLights && day < 1. && surfaceLightStrength > 0. && lightBrightness > 0.
        && coastalReflection > 0. && surfaceMaskReady) {
      // Project onto the opposite bank in the mirror direction. Limit
      // travel along the channel, where the far bank is beyond the reach.
      float km = min(12., max(.5, width * 6371. / radius) / max(.25, sqrt(crossView)));
      vec3 bank = normalize(point - eyeDir * (km / 6371.));
      vec3 glow = cityEmission(cloudCoordinates(bank), dx, dy);
      float peaks = smoothstep(-.18, .38, facet + waves.y * .24);
      float glints = film * (.08 + peaks * peaks) * (.12 + .88 * crossView);
      water += glow * ((1. - day) * lightBrightness * coastalReflection * glints / (1. + glow.r));
    }
  }
  return mix(margin, water, wet * strength);
}
`;
