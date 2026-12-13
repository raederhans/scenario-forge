// Illustrative storm tracks. The phase wraps only while the cell is
// dormant, so a decaying system never reverses course to reach its start.
const TRACKS = [
  // mid-track longitude, latitude, westward travel, poleward travel, seconds
  [-43, 24, 37, 14, 206],
  [140, 19, 29, 18, 177],
  [69, -18, 35, -12, 233],
];
const RAD = Math.PI / 180;
const ramp = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);

export function stormCells(seconds, target = new Float32Array(12)) {
  for (let i = 0; i < TRACKS.length; ++i) {
    const [lon, lat, west, pole, duration] = TRACKS[i];
    const time = seconds / duration;
    const t = time - Math.floor(time + .5);
    const x = (lon - west * t + 1.1 * west * t * t) * RAD;
    const y = (lat + pole * t * (1 + .62 * t)) * RAD;
    target[4 * i] = Math.sin(x) * Math.cos(y);
    target[4 * i + 1] = Math.sin(y);
    target[4 * i + 2] = Math.cos(x) * Math.cos(y);
    target[4 * i + 3] = ramp((.48 - Math.abs(t)) / .32) * (.90 + .10 * Math.cos(time * 13 + i));
  }
  return target;
}

export const CIRCULATION_SHADER = `
uniform vec4 weatherCells[3];
uniform float windStrength;

vec3 prevailingWind(vec3 p) {
  vec3 east = vec3(p.z, 0., -p.x);
  east = dot(east,east) < 1.e-9 ? vec3(1.,0.,0.) : normalize(east);
  vec3 north = cross(p,east);
  float belt = smoothstep(.29,.64,abs(p.y)) - smoothstep(.84,.995,abs(p.y));
  float angle = mix(3.42,.39,belt) + .21 * sin(9. * p.x + 4. * p.z);
  return normalize(east * cos(angle) + north * sin(angle) * smoothstep(0.,.12,abs(p.y)) * sign(p.y));
}

float stormInfluence(vec3 p) {
  if (!storms || cloudDensity <= 0.) return 0.;
  float intensity = 0.;
  for (int i = 0; i < 3; ++i) {
    float c = dot(p,weatherCells[i].xyz);
    float wall = smoothstep(.981,.9993,c) * (1. - smoothstep(.99978,.99999,c));
    intensity = max(intensity,wall * weatherCells[i].w);
  }
  return intensity * smoothstep(0.,.38,cloudDensity);
}
`;
