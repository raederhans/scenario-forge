// Detail records can have their own properties and contour precision while
// borrowing the base polygon's immutable coordinate tree. Only use this
// identity for work that depends exclusively on the projected shape.
export function sharesProjectedShape(left, right) {
  if (!left || !right) return false;
  if (left === right) return true;
  return (left.type === "Polygon" || left.type === "MultiPolygon")
    && left.type === right.type && Array.isArray(left.coordinates)
    && left.coordinates === right.coordinates;
}

export function createProjectedShapeCache() {
  const polygons = new WeakMap();
  const multiPolygons = new WeakMap();
  const other = new WeakMap();
  function bucket(geometry) {
    if (Array.isArray(geometry?.coordinates)) {
      if (geometry.type === "Polygon") return polygons;
      if (geometry.type === "MultiPolygon") return multiPolygons;
    }
    return other;
  }
  return {
    get(geometry) {
      const entries = bucket(geometry);
      return entries.get(entries === other ? geometry : geometry.coordinates);
    },
    set(geometry, value) {
      const entries = bucket(geometry);
      entries.set(entries === other ? geometry : geometry.coordinates, value);
    },
  };
}
