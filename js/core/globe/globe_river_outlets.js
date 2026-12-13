// The global lines have no flow direction. Only resolve gaps at known
// seaward endpoints. A spring near a coast is not evidence of an outlet.
const OUTLETS = [
  { name: "Rosetta Branch", id: "river_1127", lon: 30.3985, lat: 31.4434 },
  { name: "Damietta Branch", id: "river_1128", lon: 31.8447, lat: 31.5253 },
];
const KM = 6371 * Math.PI / 180;
// The simplified globe coast at Rosetta is up to 8.3 km from the source
// tip along the terminal bearing, farther than the full scenario polygon.
const MAX_GAP = 9;
const OVERLAP = 1.2;

// A short strip of the active coastline suffices. Never make a second
// global index or connect to a political border crossing the delta.
function coastNear(borders, lon, lat, scale) {
  const segments = [];
  const ex = (MAX_GAP + OVERLAP) / scale, ey = (MAX_GAP + OVERLAP) / KM;
  for (const { coastline, geometry } of borders) {
    if (!coastline || geometry?.type !== "MultiLineString") continue;
    for (const path of geometry.coordinates) {
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1], b = path[i];
        if ((a[1] < lat - ey && b[1] < lat - ey) || (a[1] > lat + ey && b[1] > lat + ey)
          || (a[0] < lon - ex && b[0] < lon - ex) || (a[0] > lon + ex && b[0] > lon + ex)
          || Math.abs(a[0] - b[0]) > 180) continue;
        const dx = (b[0] - a[0]) * scale, dy = (b[1] - a[1]) * KM;
        const length = Math.hypot(dx, dy);
        if (length > 0) segments.push({ x: (a[0] - lon) * scale, y: (a[1] - lat) * KM, dx, dy, length });
      }
    }
  }
  return segments;
}

function crosses({ x, y, dx, dy }, ax, ay, bx, by) {
  const u = bx - ax, v = by - ay;
  const det = u * dy - v * dx;
  if (Math.abs(det) < 1e-10) return false;
  const t = ((x - ax) * dy - (y - ay) * dx) / det;
  const s = ((x - ax) * v - (y - ay) * u) / det;
  return t >= 0 && t <= 1 && s >= 0 && s <= 1;
}

function extend(lines, line, reverse, borders) {
  const path = line.coordinates;
  const at = i => reverse ? path[i] : path[path.length - 1 - i];
  const tip = at(0);
  const [lon, lat] = tip;
  const scale = KM * Math.cos(lat * Math.PI / 180);
  const touches = p => Math.abs(p[0] - lon) < .002 && Math.abs(p[1] - lat) < .002;
  if (lines.some(other => other !== line && (touches(other.coordinates[0]) || touches(other.coordinates.at(-1))))) {
    return null;
  }
  const coast = coastNear(borders, lon, lat, scale);
  if (!coast.length) return null;
  // Use several kilometres of the terminal reach to suppress a final kink.
  // If it already crossed a bank, a second crossing would pull it inland.
  let ux = 0, uy = 0, span = 0;
  for (let i = 1; i < path.length && span < 4; i++) {
    const p = at(i), x = (p[0] - lon) * scale, y = (p[1] - lat) * KM;
    if (coast.some(segment => crosses(segment, ux, uy, x, y))) return null;
    ux = x;
    uy = y;
    span = Math.hypot(ux, uy);
  }
  if (span < 2) return null;
  let hit;
  for (const segment of coast) {
    const { x, y, dx, dy, length } = segment;
    const t = -(x * dx + y * dy) / (length * length);
    const closest = Math.min(1, Math.max(0, t));
    if (Math.hypot(x + closest * dx, y + closest * dy) <= .85) return null;
    // Leave about one channel radius clear of a vertex. A tangency
    // there could strand most of the widened mouth on the adjacent bank.
    const inset = Math.min(.3, .95 / length);
    const f = Math.min(1 - inset, Math.max(inset, t));
    const hx = x + f * dx, hy = y + f * dy, gap = Math.hypot(hx, hy);
    const alignment = -(ux * hx + uy * hy) / (span * Math.max(.001, gap));
    const cost = gap / Math.max(.01, alignment);
    if (gap > MAX_GAP || alignment < .72 || cost >= (hit?.cost ?? Infinity)) continue;
    if (Math.abs(hx * dy - hy * dx) < .15 * gap * length) continue;
    const k = 1 + OVERLAP / gap;
    if (coast.some(other => other !== segment && crosses(other, 0, 0, hx * k, hy * k))) continue;
    hit = { cost, bank: [lon + hx / scale, lat + hy / KM], sea: [lon + hx * k / scale, lat + hy * k / KM] };
  }
  if (!hit) return null;
  return {
    ...line, id: line.id + ":outlet", estuary: true, cartographic: true,
    coordinates: [tip, hit.bank, hit.sea], halfWidthsKm: [.65, 1.05, 1.3],
  };
}

export function connectRiverOutlets(rivers, borders) {
  if (rivers?.source !== "global" || !rivers.lines?.length || !borders?.some(b => b.coastline)) return rivers;
  const extra = [];
  for (const { name, id, lon, lat } of OUTLETS) {
    const near = p => Math.abs(p[0] - lon) <= .019 && Math.abs(p[1] - lat) <= .01;
    const line = rivers.lines.find(l => !l.estuary && l.classKind === "river" && (l.name_en === name || l.id === id)
      && (near(l.coordinates[0]) || near(l.coordinates.at(-1))));
    if (!line) continue;
    const extension = extend(rivers.lines, line, near(line.coordinates[0]), borders);
    if (extension) extra.push(extension);
  }
  return extra.length ? { ...rivers, lines: rivers.lines.concat(extra) } : rivers;
}
