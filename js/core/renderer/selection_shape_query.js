import { collectSpatialItemsForProjectedRects } from "./spatial_query_index.js";

// Clip the segment to the open box. An edge along the perimeter does not cut the box.
function edgeEntersBox(a, b, box) {
  if (Math.max(a[0], b[0]) <= box.minX || Math.min(a[0], b[0]) >= box.maxX
    || Math.max(a[1], b[1]) <= box.minY || Math.min(a[1], b[1]) >= box.maxY) return false;
  let enter = 0;
  let leave = 1;
  for (const [axis, min, max] of [[0, box.minX, box.maxX], [1, box.minY, box.maxY]]) {
    const delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] <= min || a[axis] >= max) return false;
      continue;
    }
    const t0 = (min - a[axis]) / delta;
    const t1 = (max - a[axis]) / delta;
    enter = Math.max(enter, Math.min(t0, t1));
    leave = Math.min(leave, Math.max(t0, t1));
    if (enter >= leave) return false;
  }
  return true;
}

// Index the original segments for this gesture only. Keep the open-box test
// and D3's half-open crossing rule, including the order of the arithmetic.
function indexLasso(points, bounds, candidateCount) {
  const height = bounds.maxY - bounds.minY;
  if (points.length < 64 || candidateCount < 64 || !(height > 0) || !Number.isFinite(height)) return null;
  const count = Math.min(64, Math.ceil(Math.sqrt(points.length)));
  const bands = Array.from({ length: count }, () => []);
  const band = y => Math.max(0, Math.min(count - 1, Math.floor((y - bounds.minY) / height * count)));
  let references = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const first = band(Math.min(a[1], b[1]));
    const last = band(Math.max(a[1], b[1]));
    // A zigzag spanning most bands gains little from an index.
    references += last - first + 1;
    if (references > points.length * 4) return null;
    const edge = { a, b, first };
    for (let j = first; j <= last; j++) bands[j].push(edge);
  }
  return {
    cuts(box) {
      const first = band(box.minY), last = band(box.maxY);
      for (let j = first; j <= last; j++) {
        for (const edge of bands[j]) {
          if (j !== first && edge.first !== j) continue;
          if (edgeEntersBox(edge.a, edge.b, box)) return true;
        }
      }
      return false;
    },
    contains([x, y]) {
      if (!(y >= bounds.minY && y < bounds.maxY)) return false;
      let inside = false;
      for (const { a, b } of bands[band(y)]) {
        if ((b[1] > y) !== (a[1] > y)
          && x < (a[0] - b[0]) * (y - b[1]) / (a[1] - b[1]) + b[0]) inside = !inside;
      }
      return inside;
    },
  };
}

export function querySelectionShape({ shape, grid, gridMeta, items, isEligible, getCentroid }) {
  const { points } = shape;
  const xs = points.map(p => p[0]);
  const ys = points.map(p => p[1]);
  const bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  const lasso = shape.type === "lasso";
  const candidates = collectSpatialItemsForProjectedRects({
    grid, gridMeta, items, projectedRects: [bounds],
    shouldIncludeItem: item => item.interactive && isEligible(item.feature, item.id),
  });
  if (!candidates) return null;
  if (lasso && points.length < 3) return [];
  const index = lasso && indexLasso(points, bounds, candidates.items.length);
  const inside = point => index ? index.contains(point) : d3.polygonContains(points, point);
  const contains = ([x, y]) => x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY;
  return candidates.items.filter(item => {
    if (lasso) {
      // If no edge enters the box, one interior point classifies the whole box.
      const cuts = index ? index.cuts(item)
        : points.some((p, i) => edgeEntersBox(p, points[(i + 1) % points.length], item));
      if (!cuts) {
        return inside([(item.minX + item.maxX) / 2, (item.minY + item.maxY) / 2]);
      }
    } else if (contains([item.minX, item.minY]) && contains([item.maxX, item.maxY])) {
      return true;
    }
    const centroid = getCentroid(item.feature);
    return centroid && (lasso ? inside(centroid) : contains(centroid));
  }).map(item => item.id);
}
