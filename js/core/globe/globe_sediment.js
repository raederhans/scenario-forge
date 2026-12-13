import { riverFlowDirections } from "./globe_river_flow.js";

const RAD = Math.PI / 180;
const EARTH_KM = 6371;
const PORT_TOLERANCE_KM = 2.25;

// Georeference the known seaward tips. The rendering axis comes from
// the active snapshot's validated downstream reaches. Lengths and initial
// widths describe the presentation, in kilometres.
const DELTAS = [
  {
    view: "yangtzePlume", center: [121.94, 31.53], capKm: 360,
    outlets: [
      ["Yangtze", [121.8696, 31.6466], 7, 169],
      ["Yangtze", [121.9286, 31.3975], 12, 224],
      ["Yangtze", [121.9293, 31.2364], 10, 173],
    ],
  },
  {
    view: "amazonPlume", center: [-50.04, .36], capKm: 740,
    outlets: [
      ["Amazon", [-50.4653, .5494], 13, 330],
      ["Amazon", [-49.9557, .4281], 24, 440],
      ["Amazon", [-49.7467, -.1751], 13, 258],
    ],
  },
  {
    center: [31.1, 31.5], capKm: 195,
    outlets: [
      ["Rosetta Branch", [30.3985, 31.4434], 4.2, 77],
      ["Damietta Branch", [31.8447, 31.5253], 4, 65],
    ],
  },
];
const OUTLETS = DELTAS.flatMap(delta => delta.outlets);

function toSphere([lon, lat]) {
  const phi = RAD * lat, lambda = RAD * lon;
  return [Math.sin(lambda) * Math.cos(phi), Math.sin(phi), Math.cos(lambda) * Math.cos(phi)];
}

function arcKm([ax, ay], [bx, by]) {
  const longitude = ((bx - ax + 540) % 360 - 180) * Math.cos((ay + by) * RAD / 2);
  return EARTH_KM * RAD * Math.hypot(longitude, by - ay);
}

function offshoreAxis(path, flow, width) {
  const origin = flow > 0 ? path.length - 1 : 0;
  const tip = path[origin];
  let up;
  // Follow several kilometres of the final reach so its last vertex
  // cannot orient the whole plume by itself. A synthetic outlet can be
  // much shorter, but is already aligned with the local coastline.
  for (let i = origin - flow; i >= 0 && i < path.length; i -= flow) {
    up = path[i];
    if (arcKm(tip, up) > Math.min(16, Math.max(3, width))) break;
  }
  if (!up) return null;
  const point = toSphere(tip);
  const previous = toSphere(up);
  const cosine = point[0] * previous[0] + point[1] * previous[1] + point[2] * previous[2];
  const axis = point.map((coord, i) => coord * cosine - previous[i]);
  const length = Math.hypot(...axis);
  if (length < 1e-7) return null;
  return { point, axis: axis.map(value => value / length) };
}

export function sedimentMouths(rivers) {
  const sources = new Float32Array(4 * OUTLETS.length);
  const directions = new Float32Array(sources.length);
  if (!rivers?.lines?.length) return { sources, directions, count: 0 };
  const flow = riverFlowDirections(rivers);
  if (!flow) return { sources, directions, count: 0 };
  let count = 0;
  OUTLETS.forEach(([name, tip, width, length], slot) => {
    const branch = slot >= 6;
    let best;
    for (const line of rivers.lines) {
      if ((line.name_en || line.name) !== name) continue;
      const sign = flow.get(line);
      if (!sign) continue;
      const path = line.coordinates;
      if (branch && line.estuary && line.id?.endsWith(":outlet")) {
        const start = sign > 0 ? path[0] : path.at(-1);
        if (arcKm(start, tip) < PORT_TOLERANCE_KM) {
          best = { path, sign };
          break;
        }
      }
      if (Boolean(line.estuary) === branch) continue;
      const target = sign > 0 ? path.at(-1) : path[0];
      const offset = arcKm(target, tip);
      if (offset < (best?.offset ?? PORT_TOLERANCE_KM)) best = { path, sign, offset };
    }
    if (!best) return;
    const outlet = offshoreAxis(best.path, best.sign, width);
    if (!outlet) return;
    sources.set([...outlet.point, width], 4 * slot);
    directions.set([...outlet.axis, length], 4 * slot);
    count++;
  });
  return { sources, directions, count };
}

export function bindGlobeSediment(gl, program, rivers) {
  const { sources, directions, count } = sedimentMouths(rivers);
  const previous = gl.getParameter(gl.CURRENT_PROGRAM);
  gl.useProgram(program);
  try {
    gl.uniform1i(gl.getUniformLocation(program, "sedimentMouthCount"), count);
    if (count) {
      gl.uniform4fv(gl.getUniformLocation(program, "sedimentSources[0]"), sources);
      gl.uniform4fv(gl.getUniformLocation(program, "sedimentDirections[0]"), directions);
    }
  } finally {
    gl.useProgram(previous);
  }
  const views = [];
  let start = 0;
  for (const { view, outlets } of DELTAS) {
    if (view && outlets.some((_, i) => sources[4 * (start + i) + 3] > 0)) views.push(view);
    start += outlets.length;
  }
  return views;
}

function deltaCap({ center, capKm }) {
  const normal = toSphere(center).map(value => value.toFixed(8)).join(", ");
  const cutoff = Math.cos(capKm / EARTH_KM).toFixed(8);
  return `dot(point, vec3(${normal})) > ${cutoff}`;
}

export const SEDIMENT_SHADER = `
uniform int sedimentMouthCount;
uniform vec4 sedimentSources[${OUTLETS.length}], sedimentDirections[${OUTLETS.length}];

float sedimentConcentration(int index, vec3 point, vec3 flow, float fresh, vec3 eddies, float pixelKm) {
  vec4 source = sedimentSources[index];
  if (source.w <= 0.) return 0.;
  vec4 downstream = sedimentDirections[index];
  vec3 side = cross(source.xyz, downstream.xyz);
  vec2 q = 6371. * vec2(dot(point, downstream.xyz), dot(point, side));
  float width = source.w;
  float reach = downstream.w * mix(.66, 1.08, fresh);
  float aa = max(.3, pixelKm);
  if (q.x < -width - aa || q.x >= reach + aa) return 0.;

  // End up to 50% of the length away from the original direction. Let
  // the strong current displace the outer water first, with the mouth
  // held at its geographic source and density falling as water mixes.
  float spread = max(0., q.x) / reach;
  float current = dot(flow, side) * reach * .54 * spread * spread;
  float filament = width * min(2.8, 2.7 * spread) * (eddies.r + .45 * eddies.b);
  float crossDistance = q.y - current - filament;
  float sigma = width + reach * .09 * sqrt(spread);
  float wide = sigma + aa * .65;
  float across = crossDistance / wide;
  if (abs(across) > 2.85) return 0.;
  float enter = smoothstep(-width - aa, max(aa, width * .45), q.x);
  float exit = 1. - smoothstep(.62 * reach, reach + aa, q.x);
  float shape = exp2(-1.75 * across * across - 1.63 * spread);
  float layers = 1. + (eddies.g + .38 * eddies.b) * mix(.19, .34, spread);
  return shape * enter * exit * layers * sigma / wide;
}

vec3 sedimentPlume(vec3 base, vec3 point, float marine, float pixelRadius, vec3 current) {
  if (marine <= .001 || sedimentStrength <= 0. || sedimentMouthCount == 0 || globeZoom <= 2.5) return base;
  int start, end;
  float fresh;
  vec3 pigment;
  if (${deltaCap(DELTAS[0])}) {
    start = 0; end = 3;
    fresh = .6 + .4 * dot(seasonPhase, vec2(.94, -.34));
    pigment = vec3(.48, .45, .28);
  } else if (${deltaCap(DELTAS[1])}) {
    start = 3; end = 6;
    fresh = .69 + .31 * dot(seasonPhase, vec2(.46, -.89));
    pigment = vec3(.52, .395, .245);
  } else if (${deltaCap(DELTAS[2])}) {
    start = 6; end = 8;
    fresh = .49 + .23 * dot(seasonPhase, vec2(.97, .24));
    pigment = vec3(.45, .49, .33);
  } else {
    return base;
  }
  if (compactEffects && globeZoom < 5.) return base;
  vec3 eddies = vec3(0.);
  if (skyNoiseReady && !compactEffects) {
    // Move through the existing periodic volume and attenuate turbulent
    // detail once pixels span several kilometres.
    float visible = 1. - smoothstep(.0010, .0050, pixelRadius);
    if (visible > 0.) {
      vec3 swirls = worldNoise(point * 293. + waveSeconds * vec3(.028, -.015, .021));
      eddies = swirls * visible;
    }
  }
  float pixelKm = pixelRadius * 6371.;
  float density = 0.;
  for (int i = start; i < end; i++) {
    float contribution = sedimentConcentration(i, point, current, fresh, eddies, pixelKm);
    density += contribution * (1. - min(.88, density));
  }
  float reveal = smoothstep(2.5, 9., globeZoom);
  float alpha = min(.9, density * sedimentStrength * (.52 + .36 * fresh)) * marine * reveal;
  return mix(base, pigment, alpha);
}
`;
