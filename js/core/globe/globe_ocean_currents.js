// Approximate surface paths and cross-stream widths. The control points
// follow the basin-scale direction in NOAA's Major Ocean Currents atlas
// (https://www.noaa.gov/jetstream/ocean/circulations/jetstream-max-major-ocean-currents).
// Widths, drift and tint are scaled for the globe view.
const ATLANTIC = [
  // Gulf Stream and North Atlantic Drift
  [2.2, .66, .95, [[-81, 26], [-75, 36], [-63, 40], [-49, 43], [-25, 49], [-11, 57]]],
  // Labrador and East Greenland
  [3.8, .48, -.82, [[-46, 65], [-51, 55], [-49, 47], [-46, 44]]],
  // Canary Current
  [4.5, .45, -.71, [[-15, 40], [-17, 30], [-20, 20], [-32, 16]]],
  // North Brazil and Guiana
  [4.1, .64, .68, [[-41, -10], [-48, -2], [-53, 5], [-59, 13], [-65, 17]]],
  // Brazil and Falkland confluence
  [3.7, .49, .63, [[-36, -12], [-39, -22], [-47, -33], [-44, -39]]],
  [3.3, .44, -.81, [[-62, -53], [-57, -43], [-54, -39]]],
  // Benguela
  [4.1, .50, -.83, [[13, -35], [10, -25], [7, -18], [-4, -14]]],
];

const PACIFIC = [
  // Kuroshio, with a wider eastward extension past Japan
  [2.5, .65, .93, [[125, 18], [123, 26], [129, 32], [143, 34], [156, 37], [176, 41]]],
  // Oyashio
  [3.7, .49, -.88, [[162, 53], [151, 47], [145, 42], [148, 39]]],
  // California and Peru currents
  [4.5, .49, -.82, [[-135, 46], [-129, 38], [-122, 29], [-118, 21]]],
  [4.0, .54, -.94, [[-77, -46], [-76, -31], [-79, -17], [-86, -5], [-109, -2]]],
  // East Australian Current
  [3.2, .57, .80, [[155, -15], [156, -25], [155, -33], [160, -39], [170, -40]]],
];

const INDIAN = [
  // Agulhas and its return current
  [4.0, .66, .88, [[42, -24], [35, -28], [29, -35], [22, -39], [33, -42], [53, -41]]],
  // West Australian Current
  [4.2, .48, -.76, [[106, -40], [107, -30], [109, -19], [100, -14]]],
];

const RAD = Math.PI / 180;
const unit = vector => {
  const length = Math.hypot(...vector);
  return vector.map(value => value / length);
};
const vector = ([lon, lat]) => [Math.sin(lon * RAD) * Math.cos(lat * RAD),
  Math.sin(lat * RAD), Math.cos(lon * RAD) * Math.cos(lat * RAD)];
const glsl = value => value.toFixed(6);
const glslVector = v => `vec3(${v.map(glsl).join(", ")})`;

function currentPaths(paths) {
  const lines = [];
  for (const [width, speed, temperature, coordinates] of paths) {
    const points = coordinates.map(vector);
    for (let i = 1; i < points.length; ++i) {
      const start = points[i - 1], end = points[i];
      const bisector = unit(start.map((value, axis) => value + end[axis]));
      const heading = unit(end.map((value, axis) => value - start[axis]));
      const halfLength = Math.hypot(...start.map((value, axis) => value - end[axis])) * .5;
      const extent = Math.sin(width * RAD);
      const cut = Math.sqrt(1 - Math.min(.99, (halfLength + 2.9 * extent) ** 2));
      lines.push(`  currentReach(p, ${glslVector(bisector)}, ${glslVector(heading)},`
        + ` ${[halfLength,extent,cut,speed,temperature].map(glsl).join(", ")}, jets, energy);`);
    }
  }
  return lines.join("\n");
}

export const OCEAN_CURRENT_SHADER = `
void currentReach(vec3 p, vec3 middle, vec3 heading, float halfLength, float width, float cutoff,
                  float speed, float temperature, inout vec4 field, inout float energy) {
  if (dot(p, middle) <= cutoff) return;
  float along = dot(p, heading);
  float outside = max(0., abs(along) - halfLength);
  float offset = dot(p, cross(middle, heading));
  float distance = (offset * offset + outside * outside) / (width * width);
  if (distance > 6.4) return;
  float weight = exp2(-1.6 * distance) * (1. - smoothstep(4.,6.4,distance));
  vec3 direction = heading - along * p;
  field += weight * vec4(direction * speed, temperature);
  energy += weight;
}

vec4 oceanFlow(vec3 p) {
  vec3 axis = vec3(p.z, 0., -p.x);
  float parallel = length(axis);
  vec3 east = axis / max(.0001, parallel);
  vec3 north = cross(p, east);
  float latitude = abs(p.y);
  float westerly = smoothstep(.20,.72,latitude);
  // Slow broad drift carries the narrow jets into the subtropical gyres.
  float trade = mix(-.34,.31,westerly);
  float returnFlow = .13 * p.y * (1. - westerly);
  float circumpolar = (1. - smoothstep(-.83 + .045 * p.x,-.61,p.y)) * smoothstep(-.998,-.91,p.y);
  trade += .49 * circumpolar;
  float winter = -seasonPhase.x * clamp(3. * p.y,-1.,1.);
  float seasonal = .94 + .10 * winter;
  vec4 jets = vec4(0.);
  float energy = 0.;
  // These overlapping longitude ranges reject whole basins. Individual
  // reaches have already faded to zero before a range ends.
  if (p.z > -.11 && p.x < .52) {
${currentPaths(ATLANTIC)}
  }
  if (p.z < .15 || p.x < -.49) {
${currentPaths(PACIFIC)}
  }
  if (p.x > .16 && p.z > -.56 && p.y < -.07) {
${currentPaths(INDIAN)}
  }
  vec3 drift = east * trade + north * returnFlow;
  vec3 flow = (drift * (1. - .65 * min(1.,energy)) + jets.xyz / max(1.,energy)) * seasonal;
  float thermal = clamp(jets.w / max(1.,energy) * seasonal - .60 * circumpolar,-1.,1.);
  return vec4(flow * min(1.,parallel * 6.), thermal);
}

vec3 currentSurface(vec3 base, vec3 point, float pixelRadius, out vec3 drift) {
  drift = vec3(0.);
  if (currentStrength <= 0.) return base;
  vec4 current = oceanFlow(point);
  drift = current.xyz * currentStrength;
  float heat = current.w;
  float speed = length(current.xyz);
  float filament = 0.;
  if (!compactEffects && skyNoiseReady && speed > .04) {
    vec3 axis = current.xyz / speed;
    float unresolved = 1. - smoothstep(.00025,.0018,pixelRadius);
    vec3 disruption = worldNoise(point * 78. + vec3(1.8,4.1,11.));
    // Broader eddies keep the temperature fronts irregular at globe scale.
    heat *= clamp(.97 + .31 * disruption.r + .27 * disruption.g, .52, 1.4);
    if (unresolved > 0.) {
      vec3 coordinate = point * 189. + disruption * 2.8;
      // Both pulses travel with the flow. A pulse wraps only at zero weight,
      // so a fast jet stays smooth without distorting the whole noise field.
      float shift = terrainView ? .050 * waveSeconds * smoothstep(3.,10.,globeZoom) : 0.;
      float first = fract(shift + .17 + .11 * point.x);
      float second = fract(first + .5);
      float a = worldNoise(coordinate + axis * (1.4 - 3.2 * first)).g;
      float b = worldNoise(coordinate + axis * (1.4 - 3.2 * second)).g;
      filament = mix(a,b,smoothstep(0.,.5,abs(first - .5))) * unresolved;
    }
  }
  float warm = max(0.,heat);
  float cold = max(0.,-heat);
  vec3 warmth = vec3(.075,.50,.42);
  vec3 coldness = vec3(.045,.27,.46);
  float contrast = .80 + .30 * filament;
  vec3 mixed = mix(base,warmth,min(.46,.30 * warm * currentStrength * contrast));
  mixed = mix(mixed,coldness,min(.40,.29 * cold * currentStrength * contrast));
  return max(vec3(0.),mixed + vec3(.020,.043,.047)
    * (speed + .14 * abs(heat)) * filament * min(1.5,currentStrength));
}
`;
