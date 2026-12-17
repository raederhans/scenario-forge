// Leaf positions are numeric arrays. Reading a ring, polygon and position at
// the same indexed access site can convert millions of double arrays to boxed
// elements in V8. Use GeoJSON depth to keep leaf reads separate from traversal.
const depths = Object.freeze({
  Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3,
});

// Visit original positions (including closing vertices), and count coordinate
// arrays for the geometry retention estimate without a second traversal.
export function visitGeometryPositions(geometry, onPosition) {
  if (geometry?.type === "GeometryCollection") {
    let count = 0;
    for (const child of geometry.geometries || []) count += visitGeometryPositions(child, onPosition);
    return count;
  }
  return visitCoordinates(geometry?.coordinates, depths[geometry?.type], onPosition);
}

function visitCoordinates(values, depth, onPosition) {
  if (!Array.isArray(values)) return 0;
  if (depth === 0) {
    if (typeof values[0] === "number") {
      onPosition(values);
      return 1;
    }
    // Missing type information or extra nesting can occur in imported data.
    return visitUntyped(values, onPosition);
  }
  if (!(depth > 0)) return visitUntyped(values, onPosition);
  let count = 1;
  for (const child of values) {
    if (count === 1 && typeof child === "number") return visitUntyped(values, onPosition);
    count += visitCoordinates(child, depth - 1, onPosition);
  }
  return count;
}

function visitUntyped(values, onPosition) {
  if (!Array.isArray(values)) return 0;
  if (typeof values[0] === "number") {
    onPosition(values);
    return 1;
  }
  let count = 1;
  for (const child of values) count += visitUntyped(child, onPosition);
  return count;
}
