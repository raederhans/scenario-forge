const KM_PER_DEGREE = 111.195;
const RAD = Math.PI / 180;
const wrap = degrees => ((degrees + 540) % 360) - 180;

function lonAt(a, delta) {
  const value = a + delta;
  return value >= -180 && value <= 180 ? value : wrap(value);
}

export function closestPointOnBorderPath(path, point, radius = Infinity) {
  if (!Array.isArray(path) || !Array.isArray(point)) return null;
  const [lon, lat] = point;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const scale = Math.max(0.01, Math.cos(lat * RAD));
  let best = null;
  let limit = radius / KM_PER_DEGREE;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (!a || !b) continue;
    if (lat < Math.min(a[1], b[1]) - limit || lat > Math.max(a[1], b[1]) + limit) continue;
    const delta = wrap(b[0] - a[0]);
    const dx = delta * scale, dy = b[1] - a[1];
    const x = wrap(lon - a[0]) * scale, y = lat - a[1];
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) continue;
    const fraction = Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared));
    const distanceSquared = (x - dx * fraction) ** 2 + (y - dy * fraction) ** 2;
    if (distanceSquared >= limit * limit) continue;
    limit = Math.sqrt(distanceSquared);
    best = {
      segmentIndex: i - 1,
      fraction,
      point: [lonAt(a[0], delta * fraction), a[1] + dy * fraction],
      distanceKm: limit * KM_PER_DEGREE,
    };
  }
  return best;
}

export function closestPointOnBorder(paths, point, radius = Infinity) {
  let best = null;
  for (let i = 0; i < paths.length; i++) {
    const hit = closestPointOnBorderPath(paths[i], point, best?.distanceKm ?? radius);
    if (hit) best = { ...hit, pathIndex: i };
  }
  return best;
}

function samePoint(a, b) {
  return Math.abs(wrap(a[0] - b[0])) < 1e-8 && Math.abs(a[1] - b[1]) < 1e-8;
}

export function sliceBorderPath(path, start, end) {
  if (!Array.isArray(path) || !start || !end) return [];
  const order = value => value.segmentIndex + value.fraction;
  const reverse = order(start) > order(end);
  const [first, last] = reverse ? [end, start] : [start, end];
  if (Math.abs(order(first) - order(last)) < 1e-9) return [];
  const points = [first.point];
  for (let i = first.segmentIndex + 1; i <= last.segmentIndex; i++) {
    const middle = path[i];
    if (middle && !samePoint(points.at(-1), middle)) points.push(middle);
  }
  if (!samePoint(points.at(-1), last.point)) points.push(last.point);
  const result = points.map(([lon, lat]) => [lon, lat]);
  return reverse ? result.reverse() : result;
}
