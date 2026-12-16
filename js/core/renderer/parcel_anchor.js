// A marquee needs one stable point per parcel. A spherical centroid can be
// in a lake, a neighbouring parcel, or the sea between two islands.
const anchors = new WeakMap();

function* polygonCandidates(polygon, center, d3) {
  // Great circles project to straight lines here, including at the date line.
  // Use the same scan lines at every zoom, and pair crossings across *all*
  // rings so that a hole never becomes the preferred interior interval.
  const local = d3.geoGnomonic().rotate([-center[0], -center[1]]).scale(1).translate([0, 0]);
  const rings = polygon.coordinates.map(ring => ring.map(point => local(point)));
  let top = Infinity, bottom = -Infinity;
  for (const [, y] of rings[0] || []) {
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (!(bottom > top) || !Number.isFinite(bottom - top)) return;
  const candidates = [];
  for (const fraction of [.5, .25, .75, .375, .625, .125, .875, .03125, .96875]) {
    const y = top + fraction * (bottom - top);
    const crossings = [];
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1], b = ring[i];
        if ((a[1] > y) !== (b[1] > y)) {
          crossings.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        }
      }
    }
    crossings.sort((a, b) => a - b);
    for (let i = 1; i < crossings.length; i += 2) {
      const left = crossings[i - 1], right = crossings[i];
      if (right > left) candidates.push({ x: (left + right) / 2, y, width: right - left });
    }
  }
  candidates.sort((a, b) => b.width - a.width);
  // When another fill or a marine mask covers every midpoint, try the
  // remaining sides of each span. Stay strictly inside the original ring.
  const widest = candidates.slice(0, 16);
  for (const offset of [0, .25, .4375, .484375, .49609375]) {
    for (const { x, y, width } of widest) {
      yield local.invert([x - offset * width, y]);
      if (offset) yield local.invert([x + offset * width, y]);
    }
  }
}

export function findParcelAnchor(feature, d3, contains) {
  const geometry = feature?.geometry || feature;
  if (geometry?.type !== "Polygon" && geometry?.type !== "MultiPolygon") return null;
  const usable = point => point?.every(Number.isFinite) && contains(point);
  const centroid = d3.geoCentroid(geometry);
  if (usable(centroid)) return centroid;
  const parts = geometry.type === "Polygon" ? [geometry] : geometry.coordinates
    .map(coordinates => ({ type: "Polygon", coordinates }))
    .map(part => ({ part, area: d3.geoArea(part) }))
    .sort((a, b) => b.area - a.area)
    .map(({ part }) => part);
  for (const part of parts) {
    const center = part === geometry ? centroid : d3.geoCentroid(part);
    if (part !== geometry && usable(center)) return center;
    if (!center.every(Number.isFinite)) continue;
    for (const point of polygonCandidates(part, center, d3)) {
      if (usable(point)) return point;
    }
  }
  return null;
}

// Geometry is immutable. Visibility checks, by contrast, belong to a specific
// globe snapshot and are cached by its picker rather than globally.
export function getParcelAnchor(feature, d3 = globalThis.d3) {
  const geometry = feature?.geometry || feature;
  if (!geometry || !d3?.geoContains) return null;
  if (!anchors.has(geometry)) {
    anchors.set(geometry, findParcelAnchor(feature, d3, point => d3.geoContains(geometry, point)));
  }
  return anchors.get(geometry);
}
