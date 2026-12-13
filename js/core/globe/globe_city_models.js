import { STYLE_SHAPES, EXTRA_PAINT, EXTRA_ROOF_PAINT, addStyleMeshes, cityStyle, styleBuilding } from "./globe_city_styles.js";
import { TREE_SHAPES, addTreeMeshes, buildCityGreenery } from "./globe_city_greenery.js";
import { STREET_VERTEX, STREET_FRAGMENT } from "./globe_city_streets.js";
import { monumentHeightKm } from "./globe_landmark_policy.js";
import { CITY_GROUND_SHADER, bindCityGround } from "./globe_city_model_ground.js";
import { kayKitBuildingVertices } from "./globe_kaykit_building.js";

export { CITY_GROUND_SHADER, bindCityGround };

const DEG = Math.PI / 180;
const TAU = 2 * Math.PI;
const INSTANCE_FLOATS = 16;
// Pack two sRGB triples into exact 24-bit integers once per upload.
// Buildings, monuments and trees then share a constant-cost fragment path.
function packColor([r,g,b]) {
  return (Math.round(255*r) << 16) + (Math.round(255*g) << 8) + Math.round(255*b);
}
const PAINT = [
  [.46,.48,.49], [.69,.66,.59], [.62,.43,.36], [.38,.49,.55],
  [.49,.53,.51], [.24,.27,.28], [.50,.32,.23], ...EXTRA_PAINT,
].map(packColor);
const ROOF = EXTRA_ROOF_PAINT.map(packColor);
const LEAVES = [[.29,.43,.19],[.12,.30,.19],[.42,.54,.21],[.46,.49,.26]].map(packColor);
const BARK = packColor([.33,.215,.13]);
const MIN_ZOOM = 22;
const MAX_INSTANCES = 880;
const DISTRICT = {
  metropolis: { count: 44, grid: 5, step: 1.24, minZoom: MIN_ZOOM, height: 1.00, spacing: 1 },
  large: { count: 33, grid: 4, step: 1.05, minZoom: 25, height: .78, spacing: 1 },
  medium: { count: 20, grid: 3, step: .95, minZoom: 29, height: .53, spacing: .94 },
  small: { count: 10, grid: 2, step: .72, minZoom: 35, height: .36, spacing: .86 },
  town: { count: 6, grid: 1, step: .55, minZoom: 42, height: .28, spacing: .8 },
};
const MONUMENT = {
  clock: [.36, .34, 2], spire: [.38, .38, 2], lattice: [.61, .61, 6], gate: [.92, .37, 1],
  dome: [.73, .70, 2], pearl: [.61, .61, 4], stepped: [.46, .46, 1],
  pyramid: [1.32, 1.32, 1], mausoleum: [1.08, 1.08, 1], sails: [1.32, .83, 1],
  needle: [.45, .45, 3], radio: [.65, .65, 2], pavilion: [1.08, .64, 6],
};
const MODELS = ["block", "tower", "house", "crane", "kaykit", ...Object.keys(MONUMENT), ...STYLE_SHAPES, ...TREE_SHAPES];
const SURFACES = ["outskirts", "links", "plots", "shadows"];
const BATCHES = [...MODELS, ...SURFACES];

function earthDirection([lon, lat]) {
  const parallel = Math.cos(lat * DEG);
  return [Math.sin(lon * DEG) * parallel, Math.sin(lat * DEG), Math.cos(lon * DEG) * parallel];
}

function randomFor(id) {
  let state = 2166136261;
  for (const unit of String(id)) state = Math.imul(state ^ unit.codePointAt(0), 16777619);
  if (!state) state = 438917;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function block(shape, x, y, width, length, height, bearing, paint, windows, seed, kind = 0) {
  return { shape, x, y, width, length, height, bearing, paint, windows, seed, kind };
}

// Use the same parcel edges for walls, sidewalks, roadside trees and
// the road centreline. Each axis shares a boundary array across all rows.
function streetAxis(grid, step, variation, random) {
  const spans = Array.from({ length: grid * 2 + 1 }, () => step * (1 + variation * (random() - .5)));
  let edge = -.5 * spans[grid] - spans.slice(0, grid).reduce((a,b) => a + b, 0);
  return spans.map(span => {
    const center = edge + .5 * span;
    edge += span;
    return { center, span };
  });
}

export function buildCityDistrict(city, historical = false, year) {
  const type = DISTRICT[city.rank] || DISTRICT.medium;
  const style = cityStyle(city, year, historical);
  const random = randomFor(city.id ?? city.coordinates.join(","));
  const cells = [];
  const bearing = Math.PI * (.06 + .46 * random());
  const cos = Math.cos(bearing), sin = Math.sin(bearing);
  const irregular = style.roadPattern === "irregular";
  const variation = irregular ? .70 : style.roadPattern === "grid" ? .20 : .33;
  const scale = type.step * (style.roadPattern === "superblock" ? 1.16 : 1);
  const columns = streetAxis(type.grid, scale * 1.11, variation, random);
  const rows = streetAxis(type.grid, scale * .92, variation, random);
  for (const {center: y, span: stepY} of rows) for (const {center: x, span: stepX} of columns) {
    const distance = Math.hypot(x, y * 1.24) / scale;
    cells.push({ x, y, stepX, stepY, distance, order: distance * (.74 + .52 * random()) + .58 * random() });
  }
  cells.sort((a, b) => a.order - b.order);
  const count = historical ? Math.ceil(type.count * .72) : type.count;
  const district = [];
  for (const { x, y, stepX, stepY, distance } of cells.slice(0, count)) {
    const core = Math.max(0, 1 - distance / (type.grid * .88 + 1));
    const tower = !historical && type.height >= .78 && distance < 2.4 && (distance < .1 || random() < .55);
    const height = tower
      ? type.height * (.52 + .64 * core + .46 * random())
      : historical ? .14 + .19 * type.height * (.25 + .75 * core) * random()
        : .11 + type.height * (.20 + .31 * core) * random();
    const cellX = x * cos - y * sin, cellY = x * sin + y * cos;
    const raw = block(tower ? "tower" : "house", cellX, cellY,
      stepX * type.spacing * (.49 + .22 * random()), stepY * type.spacing * (.48 + .23 * random()),
      height, bearing, 0, tower ? 1 : .58 + .22 * random(), random());
    const part = styleBuilding(style, raw, { core, random, rank: city.rank });
    // Break up homogeneous roof fields with occasional secondary uses.
    if (!tower && raw.seed < .17 && style.region !== "arid") {
      part.shape = historical ? "house" : core > .44 ? "streetWall" : "slab";
      part.height *= .83;
    }
    part.width = Math.min(part.width, stepX * .78);
    part.length = Math.min(part.length, stepY * .76);
    const dx = (stepX * .80 - part.width) * (random() - .5);
    const dy = (stepY * .80 - part.length) * (random() - .5);
    part.x += dx * cos - dy * sin;
    part.y += dx * sin + dy * cos;
    district.push({ ...part, cellX, cellY, stepX, stepY, core,
      roadWidth: Math.min(.06 * Math.min(stepX,stepY), (historical ? .026 : .035) + .026 * core) });
  }
  return district;
}

// Join the facing outer intersections of nearby urban cores. Each
// smaller district has at most one parent, with a stable ID tie-breaker.
export function districtLinks(entries, historical) {
  const cities = entries.filter(entry => entry.parts[0]?.stepX).sort((a,b) =>
    b.parts.length - a.parts.length || String(a.record.item.id).localeCompare(String(b.record.item.id)));
  const links = [];
  for (let i = 1; i < cities.length; i++) {
    const { record, parts } = cities[i];
    const [lon,lat] = record.item.coordinates;
    let nearest, distance = 22;
    for (let j = 0; j < i; j++) {
      const [u,v] = cities[j].record.item.coordinates;
      const x = ((u - lon + 540) % 360 - 180) * DEG * 6371 * Math.cos(.5 * (lat + v) * DEG);
      const y = (v - lat) * DEG * 6371;
      const span = Math.hypot(x,y);
      if (span < distance) {
        nearest = { x,y,other: cities[j].parts };
        distance = span;
      }
    }
    if (!nearest || distance < 2) continue;
    const { x,y,other } = nearest;
    const a = facingCorner(parts, x,y), b = facingCorner(other,-x,-y);
    const dx = x + b.x - a.x, dy = y + b.y - a.y;
    if (dx * x + dy * y < distance * .35) continue;
    // Subdivide long approaches so their support follows steep terrain.
    const length = Math.hypot(dx,dy);
    const count = Math.ceil(length / 1.35);
    const random = randomFor(record.item.id + ":road");
    const bend = (random() - .5) * .26, sway = (random() - .5) * .065;
    const offset = t => bend * Math.sin(Math.PI * t) + sway * Math.sin(TAU * t);
    let px = a.x, py = a.y;
    for (let k = 0; k < count; k++) {
      const t = (k + 1) / count;
      const u = a.x + dx * t - dy * offset(t), v = a.y + dy * t + dx * offset(t);
      const part = block("", (px + u) / 2, (py + v) / 2, Math.hypot(u-px,v-py) + .024,
        .74, historical ? .049 : .072, Math.atan2(v-py,u-px), historical ? .18 : 1, 1, .5, 5);
      links.push({ record, part });
      px = u;
      py = v;
    }
  }
  return links;
}

function facingCorner(parts, x, y) {
  const c = Math.cos(parts[0].bearing), s = Math.sin(parts[0].bearing);
  const sx = Math.sign(x*c+y*s), sy = Math.sign(y*c-x*s);
  let best, distance = Infinity;
  for (const part of parts) {
    const u = part.cellX + .5 * (sx * c * part.stepX - sy * s * part.stepY);
    const v = part.cellY + .5 * (sx * s * part.stepX + sy * c * part.stepY);
    const d = (u-x)**2 + (v-y)**2;
    if (d < distance) {
      best = { x:u, y:v };
      distance = d;
    }
  }
  return best;
}

export function buildFacilityDistrict(facility, historical = false) {
  const random = randomFor(facility.id ?? facility.coordinates.join(","));
  const yaw = random() * TAU;
  if (facility.kind === "monument") {
    const shape = facility.shape || "clock";
    const profile = MONUMENT[shape];
    if (!profile) return [];
    const [wide, long, paint] = profile;
    const height = monumentHeightKm(facility);
    const footprint = Math.sqrt(height / .27);
    return [block(shape, 0, 0, wide * footprint, long * footprint, height, yaw, paint, .24, random(), 2)];
  }
  if (facility.kind === "port") {
    const ship = [];
    for (const x of [-.75, .50, 1.70]) {
      ship.push(block("house", x, .90 + random() * .20, .88, .46, .18, 0, 4, .30, random(), 1));
      if (!historical) ship.push(block("crane", x - .25, .18, .34, .29, .46, 0, 6, .08, random(), 1));
    }
    if (historical) ship.push(block("crane", -.30, .25, .26, .26, .29, 0, 5, .04, random(), 1));
    return ship;
  }
  if (facility.kind === "airport") {
    const parts = [
      block("block", 0, 0, historical ? 1.75 : 3.3, .19, .036, yaw, 5, 0, random()),
      block("house", 0, .34, historical ? .48 : 1.21, .34, .15, yaw, 4, .51, random()),
    ];
    if (!historical) parts.push(block("block", 0, .76, .60, .39, .18, yaw, 1, .54, random()));
    return parts;
  }
  if (facility.kind === "rail") {
    return [
      block("block", 0, 0, .95, .22, .063, yaw, 5, .05, random()),
      block("house", 0, .24, .64, .28, .14, yaw, historical ? 2 : 4, .51, random()),
    ];
  }
  return [];
}

const modelVertices = (() => {
  const vertices = [];
  const ranges = {};
  function face(points, uv) {
    const [p, q, r] = points;
    const a = q.map((v, i) => v - p[i]), b = r.map((v, i) => v - p[i]);
    const normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const magnitude = Math.hypot(...normal);
    for (let i = 1; i < points.length - 1; i++) {
      for (const j of [0, i, i + 1]) vertices.push(...points[j], ...normal.map(n => n / magnitude), ...uv[j]);
    }
  }
  const uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
  function box(x0, x1, y0, y1, z0, z1, top = true, clock = false) {
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const ring = z => corners.map(([x,y]) => [x, y, z]);
    const low = ring(z0), high = ring(z1);
    const sides = clock ? uv.map(([x, y]) => [x + 2, y]) : uv;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      face([low[i], low[j], high[j], high[i]], sides);
    }
    if (top) face(high, uv);
  }
  function beam(from, to, width) {
    const diff = to.map((v, i) => v - from[i]);
    const z = Math.hypot(...diff);
    const basis = Math.hypot(diff[0], diff[1]);
    const right = basis > .0001 ? [-width * diff[1] / basis, width * diff[0] / basis, 0] : [width, 0, 0];
    const across = [
      (diff[1] * right[2] - diff[2] * right[1]) / z,
      (diff[2] * right[0] - diff[0] * right[2]) / z,
      (diff[0] * right[1] - diff[1] * right[0]) / z,
    ];
    const ring = p => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) =>
      p.map((v, i) => v + x * right[i] + y * across[i]));
    const low = ring(from), high = ring(to);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      face([low[i], low[j], high[j], high[i]], uv);
    }
    face(high, uv);
  }
  function ringPrism(profile, sides = 8) {
    const ring = (z, radius) => Array.from({ length: sides }, (_, i) => {
      const a = i * TAU / sides;
      return [radius * Math.cos(a), radius * Math.sin(a), z];
    });
    let low = ring(...profile[0]);
    for (const point of profile.slice(1)) {
      const high = ring(...point);
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        face([low[i], low[j], high[j], high[i]], uv);
      }
      low = high;
    }
    face(low, low.map(([x, y]) => [x + .5, y + .5]));
  }
  function add(shape, emit) {
    const first = vertices.length / 8;
    emit();
    ranges[shape] = { first, count: vertices.length / 8 - first };
  }
  add("block", () => box(-.5, .5, -.5, .5, -.40, 1));
  add("tower", () => {
    box(-.5, .5, -.5, .5, -.30, .21);
    box(-.38, .38, -.38, .38, .18, .79);
    box(-.25, .25, -.25, .25, .77, 1);
  });
  add("house", () => {
    box(-.5, .5, -.5, .5, -.56, .62, false);
    const ridge = [[0, -.5, 1], [0, .5, 1]];
    const floor = (x, y) => [x, y, .62];
    face([floor(-.5,-.5), floor(.5,-.5), ridge[0]], uv);
    face([floor(.5,.5), floor(-.5,.5), ridge[1]], uv);
    face([floor(-.52,.52), floor(-.52,-.52), ridge[0], ridge[1]], uv);
    face([floor(.52,-.52), floor(.52,.52), ridge[1], ridge[0]], uv);
  });
  add("crane", () => {
    box(-.32, -.16, -.24, -.07, -.45, .83);
    box(.16, .32, -.24, -.07, -.45, .83);
    box(-.36, .36, -.25, -.04, .71, .91);
    box(-.39, -.23, -.73, .35, .80, .98);
    box(.23, .39, -.73, .35, .80, .98);
    box(.28, .35, -.69, -.60, .42, .86);
  });
  add("kaykit", () => {
    const mesh = kayKitBuildingVertices();
    for (const value of mesh) vertices.push(value);
  });
  add("clock", () => {
    box(-.49, .49, -.46, .46, -.31, .18);
    box(-.24, .24, -.23, .23, .16, .74);
    box(-.33, .33, -.29, .29, .64, .84, true, true);
    ringPrism([[.82, .35], [.95, .15], [1, .027]]);
  });
  add("spire", () => {
    box(-.48, .48, -.48, .48, -.31, .47);
    box(-.34, .34, -.34, .34, .45, .59);
    ringPrism([[.57, .43], [.71, .26], [.86, .13], [1, .024]]);
  });
  add("lattice", () => {
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      beam([.46*x, .46*y, -.20], [.20*x, .20*y, .39], .06);
      beam([.20*x, .20*y, .38], [.07*x, .07*y, .78], .033);
    }
    box(-.26, .26, -.26, .26, .34, .43);
    box(-.15, .15, -.15, .15, .75, .82);
    beam([0,0,.78], [0,0,1], .036);
  });
  add("gate", () => {
    for (const x of [-.46, -.27, -.09, .09, .27, .46]) box(x-.043, x+.043, -.28, .28, -.31, .69);
    box(-.52, .52, -.44, .44, .66, .88);
    box(-.22, .22, -.26, .26, .87, 1);
  });
  add("dome", () => {
    box(-.50, .50, -.50, .50, -.32, .54);
    ringPrism([[.50, .40], [.72, .38], [.86, .29], [.94, .14], [1, .036]]);
  });
  add("pearl", () => {
    for (const a of [0, TAU / 3, 2 * TAU / 3]) {
      beam([.39*Math.cos(a), .39*Math.sin(a), -.21], [0,0,.54], .056);
    }
    beam([0,0,-.24], [0,0,.99], .069);
    ringPrism([[.33,.11],[.39,.25],[.48,.27],[.56,.13]]);
    ringPrism([[.68,.09],[.72,.17],[.78,.17],[.82,.09]]);
    beam([0,0,.82], [0,0,1.10], .023);
  });
  add("pyramid", () => {
    const base = [[-.55,-.55,-.14], [.55,-.55,-.14], [.55,.55,-.14], [-.55,.55,-.14]];
    base.forEach((point, i) => face([point, base[(i + 1) % 4], [0,0,1]], uv));
  });
  add("mausoleum", () => {
    box(-.52,.52,-.52,.52,-.25,.10);
    box(-.30,.30,-.30,.30,.09,.49);
    ringPrism([[.47,.17], [.62,.24], [.77,.20], [.90,.05], [1,.014]]);
    for (const x of [-.43,.43]) for (const y of [-.43,.43]) {
      beam([x,y,.09], [x,y,.65], .034);
      box(x-.052,x+.052,y-.052,y+.052,.58,.64);
    }
  });
  add("sails", () => {
    box(-.5,.5,-.50,.50,-.18,.16);
    for (const y of [-.22,.22]) for (const [x,h] of [[-.32,.64],[0,1],[.31,.76]]) {
      const tip = [x - .17, y, h], back = [x + .20,y,.15];
      const right = [x - .13,y + .20,.15], left = [x - .13,y - .20,.15];
      face([left,back,tip], uv);
      face([back,right,tip], uv);
      face([right,left,tip], uv);
    }
  });
  add("needle", () => {
    for (let i = 0; i < 3; i++) {
      const a = i * TAU / 3;
      beam([.33*Math.sin(a),.33*Math.cos(a),-.24], [0,0,.52 + .13*i], .145);
    }
    ringPrism([[-.2,.20],[.73,.14],[.92,.06],[1.12,.017]]);
  });
  add("radio", () => {
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      beam([.47*x,.47*y,-.18], [.14*x,.14*y,.44], .053);
      beam([.14*x,.14*y,.44], [0,0,.85], .037);
    }
    box(-.20,.20,-.20,.20,.40,.49);
    box(-.09,.09,-.09,.09,.70,.77);
    beam([0,0,.75], [0,0,1.08], .031);
  });
  add("pavilion", () => {
    box(-.50,-.11,-.46,.46,-.24,.36);
    box(.11,.50,-.46,.46,-.24,.36);
    box(-.49,.49,-.46,.46,.32,.45);
    for (const z of [.44,.73]) {
      box(-.36,.36,-.35,.35,z,z+.18);
      const eaves = [[-.54,-.57,z+.16],[.54,-.57,z+.16],[.54,.57,z+.16],[-.54,.57,z+.16]];
      const a = [-.33,0,z+.30], b = [.33,0,z+.30];
      face([eaves[0],eaves[1],b,a], uv);
      face([eaves[1],eaves[2],b], uv);
      face([eaves[2],eaves[3],a,b], uv);
      face([eaves[3],eaves[0],a], uv);
    }
  });
  add("stepped", () => {
    box(-.5, .5, -.5, .5, -.37, .20);
    box(-.37, .37, -.35, .35, .18, .67);
    box(-.27, .27, -.25, .25, .65, .81);
    box(-.18, .18, -.18, .18, .80, .92);
    beam([0,0,.90], [0,0,1.07], .04);
  });
  const primitives = { add, box, face, beam, ringPrism, uv };
  addStyleMeshes(primitives);
  addTreeMeshes(primitives);
  return { data: new Float32Array(vertices), ranges };
})();

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec3 vertex;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 texCoord;
layout(location=3) in vec3 anchor;
layout(location=4) in vec3 size;
layout(location=5) in vec4 localPlacement;
layout(location=6) in vec4 material;
layout(location=7) in vec2 colors;
flat out vec3 facade, cap;
vec3 unpackColor(float v) {
  uvec3 channels = uvec3(uint(v)) >> uvec3(16,8,0);
  return vec3(channels & uvec3(255)) / 255.;
}
out vec3 cityNormal, cityPoint;
out vec2 cityUV;
flat out vec4 cityMaterial;
flat out vec3 citySize;
${CITY_GROUND_SHADER}
void main() {
  vec3 east = normalize(vec3(anchor.z, 0., -anchor.x));
  vec3 north = cross(anchor, east);
  vec3 origin = anchor;
  vec2 site = localPlacement.xy;
  vec2 turn = localPlacement.zw;
  if (material.w > .5 && material.w < 1.5) {
    vec2 inland;
    if (!structurePort(origin, east, north, inland)) {
      gl_Position = vec4(0., 0., 2., 1.);
      return;
    }
    // Local Y heads inland; the booms extend toward the water.
    turn = vec2(inland.y, -inland.x);
    site = mat2(turn, vec2(-turn.y, turn.x)) * site;
  }
  vec3 direction = normalize(origin + (east * site.x + north * site.y) / 6371.);
  bool monument = material.w == 2.;
  if (monument ? !structureMonument(direction) : structureLand(direction) < .65) {
    gl_Position = vec4(0., 0., 2., 1.);
    return;
  }
  vec3 along = east * turn.x + north * turn.y;
  vec3 across = north * turn.x - east * turn.y;
  // Broad roofs and airport strips also require land under their ends.
  vec3 span = .42 / 6371. * (along * size.x + across * size.y);
  if (!monument && max(size.x, size.y) > .67 && min(structureLand(normalize(direction + span)),
      structureLand(normalize(direction - span))) < .55) {
    gl_Position = vec4(0., 0., 2., 1.);
    return;
  }
  vec3 ground = structureAnchor(direction);
  vec3 world = ground + (along * vertex.x * size.x + across * vertex.y * size.y
    + direction * (vertex.z * size.z + .025)) / 6371.;
  gl_Position = structureClip(world);
  cityNormal = normalize(along * (normal.x / size.x) + across * (normal.y / size.y)
    + direction * (normal.z / size.z));
  cityPoint = world;
  cityUV = texCoord;
  facade = unpackColor(colors.x);
  cap = unpackColor(colors.y);
  cityMaterial = material;
  citySize = size;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D structureTerrainDepth;
uniform vec3 structureSun, structureEye;
uniform float structureDistance, structureBrightness, structurePixelScale;
uniform bool structureLights;
in vec3 cityNormal, cityPoint;
in vec2 cityUV;
flat in vec4 cityMaterial;
flat in vec3 citySize;
out vec4 color;
flat in vec3 facade, cap;
void main() {
  float ground = texelFetch(structureTerrainDepth, ivec2(gl_FragCoord.xy), 0).r;
  if (gl_FragCoord.z > ground + .000018) discard;
  bool monument = cityMaterial.w == 2.;
  bool tree = cityMaterial.w == 3.;
  float alpha = tree ? smoothstep(1.2, 3.4, citySize.z * structurePixelScale * gl_FragCoord.w / 6371.) : 1.;
  if (alpha < .035) discard;
  if (monument) {
    float height = citySize.z * structurePixelScale * gl_FragCoord.w / 6371.;
    alpha = smoothstep(.65, 2.50, height);
    if (alpha < .035) discard;
  }
  vec3 point = normalize(cityPoint);
  vec3 normal = normalize(cityNormal);
  float incidence = dot(point, structureSun);
  float day = smoothstep(-.14,.15,incidence);
  float top = smoothstep(.29, .92, dot(normal, point));
  int materialId = int(cityMaterial.x);
  bool roof = !tree && materialId >= 7 && (cityUV.x >= 4. || top > .88);
  vec3 paint = roof || (tree && cityUV.x >= 6.) ? cap : facade;
  if (monument) {
    paint = mix(paint, vec3(.98,.85,.59), .34);
    if (cityMaterial.x == 4.) {
      paint = abs(dot(normal, point)) > .81 ? vec3(.8,.65,.58) : vec3(.85,.29,.34);
    }
  }
  float variation = .86 + .25 * cityMaterial.z;
  vec3 base = paint * variation * mix(.99, .86, top)
    * (.68 + .46 * max(0., dot(normal, structureSun)))
    * mix(vec3(.21,.26,.38), vec3(1.), day);
  if (!tree && (materialId == 3 || materialId == 14 || materialId == 15) && top < .22 && incidence > .004) {
    vec3 halfLight = normalize(structureSun + normalize(structureEye - cityPoint));
    base += vec3(.19,.24,.26) * pow(max(0., dot(normal, halfLight)), 12.) * day;
  }
  if (!monument && !tree && structureLights && day < .995) {
    float warm = structureBrightness / (.63 + structureBrightness);
    base += vec3(.37,.198,.091) * warm * (1. - day) * (1. - .47 * top)
      * (.62 + .38 * cityMaterial.z) * smoothstep(4., 12., structurePixelScale * gl_FragCoord.w / 6371.);
  }
  if (tree) {
    base *= 1.08 + .17 * top;
  } else if (roof) {
    base *= 1.12;
  } else if (cityUV.x > 1.5) {
    vec2 dial = cityUV - vec2(2.5, .5);
    float radius = length(dial);
    float filterWidth = max(.035, .52 * fwidth(radius));
    float face = 1. - smoothstep(.31 - filterWidth, .31 + filterWidth, radius);
    float needle = 1. - smoothstep(.015, .075, min(abs(dial.x), abs(dial.x + dial.y)));
    needle *= 1. - smoothstep(.14, .21, radius);
    vec3 enamel = mix(vec3(.82,.71,.49), vec3(.20,.18,.15), needle);
    base = mix(base, enamel * (.24 + .65 * day), face);
  } else if (structureLights && structureBrightness > 0. && day < .995 && cityMaterial.y > 0. && top < .15) {
    vec2 windows = vec2(max(2., floor(citySize.x * 6.)), max(2., floor(citySize.z * 8.)));
    vec2 grid = cityUV * windows;
    vec2 cell = fract(grid) - .5;
    vec2 filterWidth = max(fwidth(grid), vec2(.04));
    vec2 mark = 1. - smoothstep(vec2(.23) - .13 * filterWidth, vec2(.23) + .52 * filterWidth, abs(cell));
    float key = fract(sin(dot(floor(grid), vec2(27.5, 11.7)) + 123. * cityMaterial.z) * 5192.9);
    float window = mix(mark.x * mark.y * smoothstep(.22, .58, key), .29,
      smoothstep(.5, 1.4, max(filterWidth.x, filterWidth.y)));
    float l = structureBrightness / (.66 + structureBrightness);
    base += vec3(1.,.73,.38) * (1.20 * l * (1. - day) * window * cityMaterial.y);
  }
  vec3 eye = normalize(structureEye - cityPoint);
  float grazing = 1. - max(0., dot(point, eye));
  float range = length(structureEye - cityPoint) / max(structureDistance, .001);
  if (monument) base += paint * (.25 + .35 * (1. - day));
  float haze = grazing * grazing * (.075 + .72 * smoothstep(.72, 2.5, range));
  vec3 air = mix(vec3(.06,.11,.22), vec3(.55,.69,.83), day);
  color = vec4(mix(base, air, haze) * alpha, alpha);
}`;

function visibleSite(direction, frame, zoomMin) {
  const { axes, eye, distance, sx, sy, zoom } = frame;
  if (zoom < zoomMin) return null;
  const x = direction[0] - eye[0], y = direction[1] - eye[1], z = direction[2] - eye[2];
  const depth = -(x * axes[6] + y * axes[7] + z * axes[8]) / distance;
  if (depth < .17 || depth > 2.7) return null;
  const px = (x * axes[0] + y * axes[1] + z * axes[2]) / (sx * depth);
  const py = (x * axes[3] + y * axes[4] + z * axes[5]) / (sy * depth);
  if (Math.abs(px) > 1.32 || Math.abs(py) > 1.34) return null;
  return { depth, score: depth + .32 * Math.hypot(px, py) };
}

function minZoom(site, facility) {
  const reveal = facility ? { port: 26, monument: 32 }[site.kind] || 34 : DISTRICT[site.rank]?.minZoom || 29;
  return Math.max(reveal, site.minZoom || 0);
}

function sameSites(a, b) {
  return a === b || !!a && a.length === b?.length && a.every((site, i) => site === b[i]);
}

export function createCityModels(gl, createProgram) {
  const program = createProgram(gl, VERTEX, FRAGMENT);
  let streets;
  const vertices = gl.createBuffer();
  const batches = {};
  let lastCities, lastLandmarks, records = [], lastHistorical, previous = [];
  let lastYear, lastDetail, streetUniforms;
  let bytes = 0, disposed = false;
  const location = name => gl.getUniformLocation(program, name);
  const uniforms = {
    sun: location("structureSun"), depth: location("structureTerrainDepth"),
    brightness: location("structureBrightness"), lights: location("structureLights"),
    pixelScale: location("structurePixelScale"),
  };

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (vertices) gl.deleteBuffer(vertices);
    for (const batch of Object.values(batches)) {
      gl.deleteBuffer(batch.buffer);
      gl.deleteVertexArray(batch.vao);
    }
    if (streets) gl.deleteProgram(streets);
    gl.deleteProgram(program);
    bytes = 0;
    records = previous = [];
    lastCities = lastLandmarks = null;
  }

  try {
    if (!vertices) throw new Error("Globe city model vertices unavailable.");
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    gl.bufferData(gl.ARRAY_BUFFER, modelVertices.data, gl.STATIC_DRAW);
    bytes = modelVertices.data.byteLength;
    for (const name of BATCHES) {
      const batch = { vao: gl.createVertexArray(), buffer: gl.createBuffer(), count: 0, capacity: 0 };
      batches[name] = batch;
      if (!batch.vao || !batch.buffer) throw new Error("Globe city model instances unavailable.");
      gl.bindVertexArray(batch.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      if (!SURFACES.includes(name)) {
        for (const [i, size, offset] of [[0, 3, 0], [1, 3, 3], [2, 2, 6]]) {
          gl.enableVertexAttribArray(i);
          gl.vertexAttribPointer(i, size, gl.FLOAT, false, 32, offset * 4);
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
      for (const [i, size, offset] of [[3, 3, 0], [4, 3, 3], [5, 4, 6], [6, 4, 10], [7, 2, 14]]) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, size, gl.FLOAT, false, INSTANCE_FLOATS * 4, offset * 4);
        gl.vertexAttribDivisor(i, 1);
      }
    }
  } catch (error) {
    dispose();
    throw error;
  } finally {
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  function sources(cities, landmarks) {
    if (sameSites(lastCities, cities) && sameSites(lastLandmarks, landmarks)) return;
    // Panning usually changes only a few candidates at the viewport edge.
    // Carry the other layouts forward without retaining a global city cache.
    const retained = new Map(records.map(record => [record.item, record]));
    records = [];
    for (const [list, facility] of [[landmarks, true], [cities, false]]) {
      for (const item of list || []) {
        if (!item.coordinates || !item.coordinates.every(Number.isFinite) || Math.abs(item.coordinates[1]) > 88.5) continue;
        const record = retained.get(item) || {
          item, facility, direction: earthDirection(item.coordinates), minZoom: minZoom(item, facility),
        };
        record.order = records.length;
        records.push(record);
      }
    }
    lastCities = cities;
    lastLandmarks = landmarks;
  }

  function upload(entries, historical, detail) {
    for (const batch of Object.values(batches)) batch.count = 0;
    const byModel = new Map(BATCHES.map(name => [name, []]));
    function append(batch, record, part) {
      const [x, y, z] = record.direction;
      const wall = part.kind === 3 ? LEAVES[part.paint] : PAINT[part.paint] ?? 0;
      const roof = part.kind === 3 ? BARK : ROOF[part.paint - 7] ?? wall;
      byModel.get(batch).push(x, y, z, part.width, part.length, part.height, part.x, part.y,
        Math.cos(part.bearing), Math.sin(part.bearing), part.paint, part.windows, part.seed, part.kind, wall, roof);
    }
    if (detail) {
      for (const {record, part} of districtLinks(entries, historical)) append("links", record, part);
    }
    for (const { record, parts, trees } of entries) {
      if (detail && !record.facility) {
        const area = parts.reduce((sum, part) => sum + part.stepX * part.stepY, 0);
        const span = 2.36 * Math.sqrt(area);
        append("outskirts", record, block("", 0, 0, span, span * .82, .04, parts[0].bearing,
          historical ? .18 : 1, trees ? 1 : 0, parts[0].seed, 6));
      }
      for (const part of parts) {
        append(part.shape, record, part);
        if (!detail) continue;
        if (part.stepX) {
          append("plots", record, block("", part.cellX, part.cellY, part.stepX, part.stepY,
            part.roadWidth, part.bearing, historical ? .18 : 1, part.core, part.seed, 4));
        }
        // Port cranes can move at draw time to face the shoreline.
        if (part.kind !== 1) append("shadows", record, part);
      }
      if (trees) for (const part of trees) {
        append(part.shape, record, part);
        append("shadows", record, part);
      }
    }
    for (const [name, values] of byModel) {
      const batch = batches[name];
      batch.count = values.length / INSTANCE_FLOATS;
      if (!values.length) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
      if (batch.capacity < values.length) {
        const capacity = Math.ceil(values.length / 256) * 256;
        gl.bufferData(gl.ARRAY_BUFFER, capacity * 4, gl.DYNAMIC_DRAW);
        bytes += (capacity - batch.capacity) * 4;
        batch.capacity = capacity;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(values));
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    previous = entries;
    lastDetail = detail;
    lastHistorical = historical;
  }

  function drawStreets(frame, pixelScale) {
    if (!streets) {
      streets = createProgram(gl, STREET_VERTEX, STREET_FRAGMENT);
      streetUniforms = ["structureTerrainDepth", "structureSun", "structurePixelScale", "lamps", "lampBrightness"]
        .map(name => gl.getUniformLocation(streets, name));
    }
    gl.useProgram(streets);
    bindCityGround(gl, streets, frame);
    gl.uniform1i(streetUniforms[0], 15);
    gl.uniform3fv(streetUniforms[1], frame.sun);
    gl.uniform1f(streetUniforms[2], pixelScale);
    gl.uniform1i(streetUniforms[3], !!frame.nightLights);
    gl.uniform1f(streetUniforms[4], frame.lightBrightness);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    try {
      for (const name of SURFACES) {
        const batch = batches[name];
        if (!batch.count) continue;
        gl.bindVertexArray(batch.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count);
      }
    } finally {
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }
  }

  function draw(frame, cities, landmarks) {
    if (disposed || !frame || frame.zoom < MIN_ZOOM || !(frame.maskReady || frame.shoreRect?.[2] > 0)) return;
    if (lastYear !== frame.year) {
      records = [];
      lastCities = null;
      lastYear = frame.year;
    }
    sources(cities, landmarks);
    const historical = frame.historical || (Number.isFinite(frame.year) && frame.year < 1975);
    const candidates = [];
    for (const record of records) {
      const footprint = visibleSite(record.direction, frame, record.minZoom);
      if (!footprint) continue;
      const rank = +(record.item.priority ?? 0);
      const priority = Number.isFinite(rank) ? Math.min(.15, Math.log1p(Math.max(0, rank)) * .019) : 0;
      candidates.push({ record, depth: footprint.depth, score: footprint.score - (record.facility ? .28 : 0) - priority });
    }
    candidates.sort((a, b) => a.score - b.score);
    const limit = frame.compact ? Math.ceil(MAX_INSTANCES * .56) : MAX_INSTANCES;
    const chosen = [];
    let instances = 0;
    const pixelScale = frame.height / (2 * frame.sy);
    const detail = frame.zoom >= 48 && pixelScale / 6371 >= 1.7;
    let treesLeft = detail && frame.vegetation && !frame.compact && frame.zoom >= 88 ? 420 : 0;
    let modelCount = 0;
    for (const { record, depth } of candidates) {
      const key = historical ? "historical" : "modern";
      let parts = record[key] ??= record.facility
        ? buildFacilityDistrict(record.item, historical) : buildCityDistrict(record.item, historical, frame.year);
      const imported = !historical && !record.facility && record.item.rank === "metropolis"
        && !frame.compact && frame.zoom >= 48 && pixelScale / (depth * 6371) >= 3.6 && modelCount < 6;
      if (imported) {
        const firstTower = parts.findIndex(part => part.shape === "tower");
        if (firstTower >= 0) {
          parts = record.kaykit ??= parts.map((part, i) => firstTower === i ? { ...part, shape: "kaykit" } : part);
          modelCount++;
        }
      }
      if (!parts.length) continue;
      if (instances + parts.length > limit) continue;
      instances += parts.length;
      let trees;
      if (treesLeft > 0 && !record.facility && pixelScale / (depth * 6371) >= 7) {
        const canopy = record[key + "Trees"] ??= buildCityGreenery(record.item, parts, {
          year: frame.year, historical, limit: 36,
        });
        if (canopy.length <= treesLeft) {
          trees = canopy;
          treesLeft -= canopy.length;
        }
      }
      chosen.push({ record, parts, trees });
    }
    if (!instances) return;
    // Camera movement can reorder the score without changing the selected
    // sites. Keep their upload order independent of that score.
    chosen.sort((a, b) => a.record.order - b.record.order);
    if (historical !== lastHistorical || lastDetail !== detail || chosen.length !== previous.length
      || chosen.some(({ parts, trees }, i) => parts !== previous[i].parts || trees !== previous[i].trees)) {
      upload(chosen, historical, detail);
    }
    if (detail) drawStreets(frame, pixelScale);
    gl.useProgram(program);
    bindCityGround(gl, program, frame);
    gl.uniform1i(uniforms.depth, 15);
    gl.uniform3fv(uniforms.sun, frame.sun);
    gl.uniform1f(uniforms.brightness, frame.lightBrightness);
    gl.uniform1i(uniforms.lights, !!frame.nightLights);
    gl.uniform1f(uniforms.pixelScale, pixelScale);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    try {
      for (const name of MODELS) {
        const batch = batches[name];
        if (!batch.count) continue;
        const { first, count } = modelVertices.ranges[name];
        gl.bindVertexArray(batch.vao);
        gl.drawArraysInstanced(gl.TRIANGLES, first, count, batch.count);
      }
    } finally {
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
    }
  }
  return { draw, dispose, get bytes() { return bytes; } };
}
