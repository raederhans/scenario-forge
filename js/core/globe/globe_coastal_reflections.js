// The far bank supplies the light. Only the reflected ray changes with
// wave slope, so a fixed city keeps its place as the camera orbits.
export const COASTAL_REFLECTION_SHADER = `
vec3 coastalLights(vec3 point, vec3 eyeDir, vec2 uv, vec2 dx, vec2 dy) {
  float view = max(0., dot(point, eyeDir));
  if (globeZoom <= 4. || view >= .92 || surfaceLightStrength <= 0.) return vec3(0.);
  float parallel = length(point.xz);
  if (parallel < .06) return vec3(0.);
  vec3 east = vec3(point.z, 0., -point.x) / parallel;
  vec3 north = cross(point, east);
  vec2 towardBank = normalize(vec2(-dot(eyeDir, east), dot(eyeDir, north)));
  // One kilometre in the equirectangular atlas. At grazing incidence a
  // taller or more distant section of the waterfront can come into view.
  vec2 km = vec2(1. / parallel, 2.) / 40030.;
  float grazing = 1. - smoothstep(.04, .92, view);
  float reach = mix(6., 23., grazing);
  vec2 span = towardBank * km * reach;
  vec2 middle = uv + span * .5;
  float width = max(abs(span.x), abs(span.y));
  float coastLod = log2(max(1., 1.7 * width * float(textureSize(surfaceLandMap, 0).x)));
  if (textureLod(surfaceLandMap, middle, coastLod).r <= .003) return vec3(0.);
  // Check a wider light footprint to include districts near the edge of
  // the ray. Unlit coasts can skip all wave and shoreline samples.
  float lightLod = log2(max(3., 2.5 * width * float(textureSize(surfaceLightMap, 0).x)));
  vec2 district = textureLod(surfaceLightMap, middle, lightLod).rg;
  if (district.r + district.g <= 0.) return vec3(0.);

  // Follow the mirror direction up to the first shore, including dark
  // islands. Interpolate the crossing to avoid bands at the sample spacing.
  float footprint = max(length(dx / km), length(dy / km));
  vec3 sea = oceanRoughness(point, waveSeconds, footprint / 12742.);
  vec2 ray = (towardBank + vec2(-towardBank.y, towardBank.x) * (.30 * sea.x)) * km;
  int steps = compactEffects ? 4 : 7;
  float stride = reach / float(steps);
  float previous = textureLod(surfaceLandMap, uv, 0.).r;
  float distanceKm = reach;
  for (int i = 1; i <= 7; i++) {
    if (i > steps) break;
    float coverage = textureLod(surfaceLandMap, uv + ray * (stride * float(i)), 0.).r;
    if (coverage >= .48) {
      float fraction = clamp((.48 - previous) / max(.001, coverage - previous), 0., 1.);
      distanceKm = (float(i - 1) + fraction) * stride;
      break;
    }
    previous = coverage;
  }
  if (distanceKm >= reach) return vec3(0.);
  // A waterfront is a line of emitters just inside the land mask. The
  // receiver remains water, including where two nearby shores overlap.
  vec2 bank = uv + ray * (distanceKm + 2.4);
  vec3 source = cityEmission(bank, dx, dy);
  if (max(source.r, source.b) < .001) return vec3(0.);

  // Foreshortening compresses these world-space facets into broken
  // crosswise streaks. Filter them out once a pixel spans several facets.
  float visible = 1. - smoothstep(1.7, 5.8, footprint);
  float glints = .46;
  if (skyNoiseReady && visible > 0.) {
    vec3 phase = vec3(.21, -.33, .14) * waveSeconds;
    float crest = skyCloud(point * 4780. + sea * .73 + phase);
    if (!compactEffects) {
      float fine = skyCloud(point * 10570. - phase.yzx + sea.zxy);
      crest += .63 * (fine - .5) * (1. - smoothstep(.45, 1.9, footprint));
    }
    float peaks = smoothstep(.46, .89, crest + sea.y * .26);
    glints = mix(glints, .09 + 1.52 * peaks * peaks, visible);
  }
  float attenuation = exp2(-2.35 * distanceKm / reach) * (1. - smoothstep(.68, 1., distanceKm / reach));
  float fresnel = grazing * (.25 + .75 * grazing);
  float size = smoothstep(4., 14., globeZoom);
  vec3 reflection = source * (1.75 * size * fresnel * attenuation * glints);
  return reflection / (1. + 1.4 * reflection.r);
}
`;
