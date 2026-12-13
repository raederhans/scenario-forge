// A tilted oval around each magnetic pole. The same axis and conservative
// angular bounds keep a stationary, low-latitude close-up asleep.
const POLE = [-.16515, .98481, .05366];
export function auroraInView(camera, incidence, radius, terrain) {
  const span = Math.min(1.6, radius * (terrain ? 4 : 1.6) + .12);
  if (incidence > span - .025) return false;
  const latitude = Math.abs(camera[6] * POLE[0] + camera[7] * POLE[1] + camera[8] * POLE[2]);
  return latitude + span > .83 && latitude - span < .99;
}

export const AURORA_SHADER = `
uniform float auroraStrength, auroraSeconds;

// Project separate emissions at the foot, folds and top of the curtain
// onto concentric shells. Their parallax is strongest along the limb.
vec3 polarLight(vec2 p) {
  if (auroraStrength <= 0. || !skyNoiseReady) return vec3(0.);
  vec3 eye = camera[2];
  vec3 impact = camera * vec3(p, 0.);
  float reach = 2.;
  if (terrainView) {
    eye = -normalize(terrainRay(p));
    reach = dot(eye,terrainEye);
    impact = terrainEye - reach * eye;
  }
  float r2 = dot(impact,impact);
  if (reach <= 0. || r2 > 1.093) return vec3(0.);
  vec3 pole = vec3(${POLE.join(",")});
  float depth = sqrt(max(0.,1.055 - r2));
  vec3 centre = (impact + depth * eye) * .9736;
  float mag = abs(dot(centre,pole));
  if (mag < .78 || dot(centre,sunDirection) > .12) return vec3(0.);
  vec3 emission = vec3(0.);
  int layers = compactEffects ? 1 : 3;
  for (int i = 0; i < layers; ++i) {
    float h = i == 0 ? .016 : i == 1 ? .025 : .041;
    float chord = (1. + h) * (1. + h) - r2;
    if (chord <= 0.) continue;
    float z = sqrt(chord);
    if (z > reach) continue;
    vec3 q = (impact + z * eye) / (1. + h);
    float night = 1. - smoothstep(-.26,-.025,dot(q,sunDirection));
    float latitude = abs(dot(q,pole));
    if (night <= 0. || latitude < .83 || latitude > .99) continue;
    vec3 radial = normalize(q - dot(q,pole) * pole);
    vec3 drift = cross(pole,radial);
    vec3 ribbon = radial * 4. + drift * (.32 * sin(auroraSeconds * .19));
    vec3 folds = worldNoise(ribbon + auroraSeconds * vec3(.035,-.016,.021));
    float threads = compactEffects ? .5 : skyCloud(5.4 * ribbon + .83 * folds + .13 * auroraSeconds);
    float d = latitude - .923 + .023 * folds.r + .008 * folds.g + .005 * threads;
    float width = .007 + h * .23;
    float strip = exp2(-abs(d) / width * 1.68) + .38 * exp2(-abs(d + .022 + .01 * folds.b) * 190.);
    float glow = strip * (.43 + .7 * threads) * (.6 + .4 * folds.b);
    vec3 hue = i == 0 ? vec3(.045,.72,.46) : i == 1 ? vec3(.036,.40,.43) : vec3(.28,.073,.29);
    if (compactEffects) hue = vec3(.09,.92,.69);
    emission += hue * glow * night * smoothstep(0.,.105,z) * smoothstep(0.,.07,reach - z);
  }
  return emission * auroraStrength * (1. - .56 * smoothstep(.11,.74,depth));
}
`;
