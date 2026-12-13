const TAU = 2 * Math.PI;
const DRY_COUNTRIES = new Set(
  "AE BH DZ EG IL IQ IR JO KW LY MA OM PS QA SA SD SY TN YE".split(" "),
);
const OLD_BOULEVARD_REGIONS = new Set("AT BE CH CZ DE ES FR GB HU IT NL PL PT".split(" "));
const CITY_LIMIT = { metropolis: 36, large: 26, medium: 16, small: 10, town: 7 };
const SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const coordinateKey = km => Math.round(km * 1e6);

export const TREE_SHAPES = ["treeBroadleaf", "treeConifer", "treePalm"];

function randomFor(key) {
  let seed = 2166136261;
  for (const character of key) seed = Math.imul(seed ^ character.codePointAt(0), 16777619);
  seed ||= 1;
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
}

function plantingProfile(city, year, historical) {
  const country = city.countryCode?.toUpperCase();
  const [lon, lat] = city.coordinates || [0, 40];
  const dry = DRY_COUNTRIES.has(country)
    || (!country && lat > 12 && lat < 37 && lon > -13 && lon < 60);
  const tropical = !dry && Math.abs(lat) < 25;
  const early = Number.isFinite(year) ? year < 1950 : historical;
  const oldBoulevards = OLD_BOULEVARD_REGIONS.has(country);
  return {
    dry,
    palm: dry ? (Math.abs(lat) < 32 ? .63 : .24) : tropical ? .37 : 0,
    conifer: dry || tropical ? 0 : Math.abs(lat) > 52 ? .64 : Math.abs(lat) > 35 ? .22 : .08,
    streetDensity: dry ? .29 : early && !oldBoulevards ? .40 : .73,
    groveDensity: dry ? .27 : early ? .78 : .57,
    density: dry ? .65 : early && !oldBoulevards ? .82 : 1,
  };
}

function tree(profile, random, scale) {
  const form = random();
  const shape = form < profile.palm ? "treePalm"
    : form < profile.palm + profile.conifer ? "treeConifer" : "treeBroadleaf";
  const spread = (shape === "treeConifer" ? .115 : .158) * (.84 + .48 * random()) * scale;
  const height = (shape === "treeBroadleaf" ? .155 : .232) * (.72 + .58 * random()) * scale;
  const paint = profile.dry ? 3 : shape === "treeConifer" ? 1 : random() < .32 ? 2 : 0;
  return {
    shape, width: spread, length: spread * (.82 + .26 * random()), height,
    bearing: TAU * random(), paint, windows: 0, seed: random(), kind: 3,
  };
}

function overlapsRoof(x, y, radius, { part, cos, sin }) {
  const east = x - part.x, north = y - part.y;
  // Include eaves and small decorations outside the regular model footprint.
  const u = Math.max(0, Math.abs(east * cos + north * sin) - part.width * .58);
  const v = Math.max(0, Math.abs(north * cos - east * sin) - part.length * .58);
  return u * u + v * v < radius * radius;
}

// Coordinates and dimensions are local kilometres in the same basis as the
// buildings and roads. Tree crowns are widened for the globe's closest views.
export function buildCityGreenery(city, parts, { year, historical = false, limit = Infinity } = {}) {
  if (!parts.length || !(limit > 0)) return [];
  const profile = plantingProfile(city, year, historical);
  const cap = Math.min(Math.floor(limit), Math.ceil((CITY_LIMIT[city.rank] || 12) * profile.density));
  const { gridBearing = parts[0].bearing } = parts[0];
  if (!cap || !Number.isFinite(gridBearing)) return [];
  const cos = Math.cos(gridBearing), sin = Math.sin(gridBearing);
  const key = ({ x, y }) => coordinateKey(x) + ":" + coordinateKey(y);
  const grid = new Map();
  const columns = new Map(), rows = new Map();
  const left = new Map(), right = new Map(), bottom = new Map(), top = new Map();
  const name = city.id ?? city.coordinates?.join(",") ?? "";
  const buildings = [];
  for (const part of parts) {
    const { cellX, cellY, stepX, stepY } = part;
    if (!Number.isFinite(cellX) || !Number.isFinite(cellY) || !(stepX > 0 && stepY > 0)) continue;
    const x = cellX * cos + cellY * sin, y = cellY * cos - cellX * sin;
    const cell = { x, y, stepX, stepY };
    grid.set(key(cell), cell);
    columns.set(coordinateKey(x), { x, stepX });
    rows.set(coordinateKey(y), { y, stepY });
    left.set(coordinateKey(x - stepX / 2), coordinateKey(x));
    right.set(coordinateKey(x + stepX / 2), coordinateKey(x));
    bottom.set(coordinateKey(y - stepY / 2), coordinateKey(y));
    top.set(coordinateKey(y + stepY / 2), coordinateKey(y));
    buildings.push({ part, cos: Math.cos(part.bearing), sin: Math.sin(part.bearing) });
  }

  function adjacent(cell, east, north) {
    const { x, y, stepX, stepY } = cell;
    if (east) {
      const edge = coordinateKey(x + east * stepX / 2);
      const target = columns.get((east > 0 ? left : right).get(edge));
      return { x: x + east * stepX, y, stepX, stepY, ...target };
    }
    const edge = coordinateKey(y + north * stepY / 2);
    const target = rows.get((north > 0 ? bottom : top).get(edge));
    return { x, y: y + north * stepY, stepX, stepY, ...target };
  }

  const candidates = [];
  const gardens = new Map();
  function collect({ x, y, stepX, stepY }, positions, priority, random, relativeSize = 1) {
    const scale = Math.max(.72, Math.min(1.22, Math.sqrt(Math.min(stepX, stepY) / .85)));
    for (const [u, v] of positions) {
      const part = tree(profile, random, scale * relativeSize);
      const radius = Math.max(part.width, part.length) * .5 + .014;
      const halfX = .44 * stepX - radius, halfY = .44 * stepY - radius;
      if (halfX < 0 || halfY < 0) continue;
      const dx = x + u * halfX, dy = y + v * halfY;
      part.x = dx * cos - dy * sin;
      part.y = dx * sin + dy * cos;
      candidates.push({ part, radius, priority });
    }
  }

  for (const cell of grid.values()) {
    const { x, y, stepX, stepY } = cell;
    const random = randomFor(name + "/" + key(cell));
    const axis = Math.abs(y / stepY) <= Math.abs(x / stepX) ? 1 : 0;
    const side = (axis === 1 ? y : x) < -1e-6 ? -1 : 1;
    const alignedSide = axis === 1 ? [0, side] : [side, 0];
    // A pair on one curb reads as street planting. Connected streets have
    // more pairs toward the core and the seed leaves breaks along the block.
    const hasOppositeBlock = grid.has(key(adjacent(cell, ...alignedSide)));
    if (hasOppositeBlock && random() < profile.streetDensity) {
      const jitter = (random() - .5) * .14;
      const positions = axis === 1 ? [[-.89 + jitter, side], [.89 + jitter, side]]
        : [[side, -.89 + jitter], [side, .89 + jitter]];
      collect(cell, positions, 2.6 + random() - .11 * Math.hypot(x, y), random);
    }
    // The empty cells touching the street grid can hold pocket greens.
    // Require a local decision so scattered settlements leave open ground.
    for (const [east, north] of SIDES) {
      const neighbor = adjacent(cell, east, north);
      const id = key(neighbor);
      if (grid.has(id)) continue;
      const garden = gardens.get(id);
      if (garden) garden.contacts++;
      else gardens.set(id, { ...neighbor, contacts: 1 });
    }
    if (!hasOppositeBlock && random() < profile.groveDensity * .84) {
      const corner = [[side, -.79], [-.82, side], [.74, side]][Math.floor(random() * 3)];
      collect(cell, [corner], 1.3 + random(), random, .94);
    }
  }
  for (const cell of gardens.values()) {
    const random = randomFor(name + "/green/" + key(cell));
    const pocket = cell.contacts > 1;
    if (random() > profile.groveDensity * (pocket ? .74 : .26)) continue;
    const u = (random() - .5) * .62, v = (random() - .5) * .60;
    collect(cell, [[u - .42, v + .24], [u + .45, v - .24]],
      (pocket ? 2.6 : .9) + random(), random, 1.04);
  }

  candidates.sort((a, b) => b.priority - a.priority);
  const chosen = [];
  for (const candidate of candidates) {
    if (chosen.length >= cap) break;
    const { part, radius } = candidate;
    if (buildings.some(building => overlapsRoof(part.x, part.y, radius, building))) continue;
    if (chosen.some(({ part: other, radius: otherRadius }) =>
      Math.hypot(part.x - other.x, part.y - other.y) < radius + otherRadius)) continue;
    chosen.push(candidate);
  }
  return chosen.map(({ part }) => part);
}

export function addTreeMeshes({ add, face, ringPrism, uv }) {
  const bark = uv.map(([x, y]) => [x + 6, y]);
  function trunk(top, width = .075, lean = 0) {
    const base = [[-width, -width], [width, -width], [width, width], [-width, width]];
    for (const [i, a] of base.entries()) {
      const b = base[(i + 1) % base.length];
      face([[...a, -.36], [...b, -.36], [.65 * b[0] + lean, .65 * b[1], top],
        [.65 * a[0] + lean, .65 * a[1], top]], bark);
    }
  }
  add("treeBroadleaf", () => {
    trunk(.55);
    ringPrism([[.24, .14], [.43, .46], [.72, .48], [.94, .28], [1, .10]], 5);
  });
  add("treeConifer", () => {
    trunk(.42);
    ringPrism([[.25, .44], [.71, .055]], 5);
    ringPrism([[.54, .35], [1, .025]], 5);
  });
  add("treePalm", () => {
    const lean = .055;
    trunk(.88, .056, lean);
    for (let frond = 0; frond < 6; frond++) {
      const angle = frond * TAU / 6;
      const x = Math.cos(angle), y = Math.sin(angle);
      const center = [lean, 0, .88], tip = [lean + .42 * x, .42 * y, .68 + .10 * (frond % 2)];
      const ridge = [lean + .24 * x, .24 * y, 1];
      const left = [ridge[0] + .124 * y, ridge[1] - .124 * x, .92];
      const right = [ridge[0] - .124 * y, ridge[1] + .124 * x, .92];
      face([center, left, ridge], uv);
      face([left, tip, ridge], uv);
      face([ridge, tip, right], uv);
      face([center, ridge, right], uv);
    }
  });
}
