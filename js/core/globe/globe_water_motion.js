export const WATER_MOTION_SHADER = `
float reflectedCloud(vec3 point, vec3 mirror, float pixelRadius);

float waveBand(float frequency, float pixelRadius) {
  // One pixel can span kilometres at the horizon, even at high zoom.
  return 1. - smoothstep(.13, .50, frequency * pixelRadius);
}

vec3 advectWaveBand(vec3 position, vec3 velocity, float time) {
  // Two overlapping, one-way journeys keep the wind deformation bounded.
  // Each resets at zero weight, including at high latitude.
  float phase = fract(time);
  float alternate = fract(time + .5);
  vec3 first = worldNoise(position - velocity * (phase - .5));
  vec3 second = worldNoise(position - velocity * (alternate - .5));
  return mix(first, second, smoothstep(0., .5, abs(phase - .5)));
}

// World-space swell bends shorter waves. Rotation and scale-dependent
// warping keep the noise lattice from turning into visible wave rows.
vec4 waterFacets(vec3 point, vec3 wind, float seconds, float pixelRadius, float lake, float shore) {
  if (!skyNoiseReady) return vec4(0.);
  const mat3 turn = mat3(.36, .48, -.8, -.8, .60, 0., .48, .64, .60);
  vec3 crossWind = cross(point, wind);
  // Broad swell and fine ripples translate uniformly through the periodic
  // noise volume. Only the middle bands follow the latitude-dependent wind.
  vec3 swell = worldNoise(turn * point * 83. + seconds * vec3(.031, -.045, .062));
  float shortScale = mix(333., 1510., lake);
  vec3 chopPosition = turn * (point.yzx * shortScale + 1.67 * swell) + vec3(7.31, 2.12, 4.56);
  vec3 chop = advectWaveBand(chopPosition, turn * (4.2 * wind.yzx + 1.12 * crossWind),
    seconds / 22.7 + dot(point, vec3(.12, -.57, .34)));
  float shortVisible = waveBand(shortScale, pixelRadius);
  float longEnergy = mix(.34 - .17 * shore, .023, lake);
  vec3 rough = swell * longEnergy * waveBand(83., pixelRadius) + .59 * chop * shortVisible;
  float crest = chop.g * shortVisible;

  float gustScale = mix(1570., 5840., lake);
  float gustVisible = waveBand(gustScale, pixelRadius);
  if (gustVisible > 0.) {
    vec3 gustPosition = turn * (point.zxy * gustScale + 2.1 * chop) + vec3(5.9, 13.3, 3.14);
    vec3 gust = advectWaveBand(gustPosition, turn * (4.64 * wind.zxy - .96 * crossWind),
      seconds / 12.9 + dot(point, vec3(-.31, .16, .50)));
    rough += mix(.53, .39, lake) * gust * gustVisible;
    crest = mix(crest, .42 * crest + .78 * gust.r, gustVisible);

    float fineScale = mix(8370., 17920., lake);
    float fineVisible = waveBand(fineScale, pixelRadius);
    if (!compactEffects && fineVisible > 0.) {
      vec3 capillary = worldNoise(point * fineScale + .87 * chop + 1.23 * gust
        + seconds * vec3(-.52, .12, .29));
      rough += mix(.42, .28, lake) * capillary * fineVisible;
      crest += .18 * capillary.b * fineVisible;
    }
  }
  return vec4(rough, crest);
}

vec3 oceanRoughness(vec3 point, float seconds, float pixelRadius) {
  return waterFacets(point, prevailingWind(point), seconds, pixelRadius, 0., 0.).xyz;
}

vec3 oceanGlint(vec3 point, vec3 sunDir, vec3 eyeDir, float seconds, float pixelRadius,
                float lake, float shore, vec3 drift) {
  float day = dot(point, sunDir);
  if (!surfaceMaskReady || day <= -.10) return vec3(0.);
  vec3 h = sunDir + eyeDir;
  float h2 = dot(h, h);
  if (h2 < .0001) return vec3(0.);
  h *= inversesqrt(h2);
  float facing = clamp(dot(point, h), -1., 1.);
  float nearSea = terrainView ? smoothstep(4., 18., globeZoom) : 0.;
  float storm = windStrength > 0. && (facing > .82 || nearSea > 0. || day > .10)
    ? stormInfluence(point) : 0.;
  storm *= 1. - .82 * lake;
  if (facing < .82 && nearSea <= 0. && storm <= 0.) return vec3(0.);
  vec4 facets = vec4(0.);
  if (windStrength > 0.) {
    vec3 wind = prevailingWind(point);
    if (nearSea > 0. && lake < .99 && currentStrength > 0.) {
      float coupling = nearSea * (1. - lake) * (.53 - .21 * shore);
      wind += drift * coupling + cross(point,drift) * (.21 * coupling);
    }
    facets = waterFacets(point, wind, seconds, pixelRadius, lake, shore);
  }
  vec3 rough = facets.xyz * windStrength;
  float grazing = 1. - clamp(dot(point, eyeDir), 0., 1.);
  float oblique = smoothstep(.04, .77, grazing);
  float tilt = mix(.048, .089 + .044 * grazing, oblique) * mix(1. + .7 * storm, .36, lake);
  vec3 tangentSlope = rough - point * dot(rough, point);
  vec3 normal = normalize(point + tangentSlope * tilt);
  float offset = max(0., 1. - dot(normal, h));
  // A smooth lake concentrates the sun into a narrow streak. Storm
  // waves broaden and dim that streak as the surface normals scatter.
  float sharpness = mix(mix(1.28, 1. - .31 * storm, min(1., windStrength)), 2.8, lake);
  float sheen = mix(.046, .112, oblique) * exp2(-43. * sharpness * (1. - facing));
  sheen += mix(.137, .42, oblique) * exp2(-mix(700., 290., oblique) * sharpness * offset);
  sheen += (.085 + .41 * grazing) * exp2(-mix(5100., 1780., oblique) * sharpness * offset);
  sheen *= (1. - .38 * storm) * smoothstep(0., .17, day);
  float dusk = 1. - smoothstep(.08, .55, day);
  vec3 sunTint = mix(vec3(.88, .96, 1.), vec3(1., .59, .27), dusk);

  // The sky still reflects away from the sun's specular path. A lake
  // has a smoother mirror and a steeper transition at grazing angles.
  float slope = dot(tangentSlope, eyeDir);
  float fresnel = mix(.035 + .56 * pow(grazing, 3.), .039 + .79 * pow(grazing, 4.), lake);
  float ripple = clamp(1. + mix(.94, .82, lake) * slope, .45, 1.64);
  vec3 tint = mix(vec3(.19, .33, .47), vec3(.27, .43, .55), lake);
  vec3 mirror = reflect(-eyeDir, normal);
  float warmSky = dusk * smoothstep(.54, .95, dot(mirror, sunDir));
  tint = mix(tint, vec3(.43, .31, .25), warmSky);
  float sky = nearSea * fresnel * ripple * smoothstep(-.10, .09, day);
  if (nearSea > 0. && !compactEffects && cloudDensity > 0. && dot(mirror,point) > 0.) {
    float clouds = reflectedCloud(point,mirror,pixelRadius);
    tint += mix(vec3(.53,.60,.67),vec3(.92,.49,.24),warmSky) * clouds;
  }
  // Small changes in the mirror angle can expose much more sky in
  // sheltered water, even when the solar disk is outside the frame.
  float fringe = smoothstep(.16,.74,facets.w + .32 * slope);
  sky += nearSea * lake * fringe * (.048 + .09 * grazing) * min(1.,windStrength)
       * smoothstep(.0,.22,day);

  // Wave crests break into scattered whitecaps in strong winds. At the
  // shore keep them as small broken crests rather than a repeating rim.
  float foam = smoothstep(.36, .73, facets.w) * (1. - lake);
  float breaking = max(.35 * storm, .115 * shore * nearSea) * windStrength;
  foam *= breaking * smoothstep(.06, .43, day);
  return sunTint * sheen + tint * sky + vec3(.64, .77, .80) * foam;
}
`;
