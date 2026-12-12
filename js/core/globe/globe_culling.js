const RAD = Math.PI / 180;

// Some named seas contain thousands of island holes. Keep holes with their
// exterior and cull individual rings before D3 runs spherical clipping.
export function createGlobePolygonPath(path, view, width) {
  const scale = view?.radius ?? width / (2 * Math.PI);
  const m = view?.matrix;
  const halfX = (width / 2 + 2) / scale;
  const halfY = ((view?.height || 0) / 2 + 2) / scale;

  function visible(ring) {
    let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const point = ring[i];
      west = Math.min(west, point[0]);
      east = Math.max(east, point[0]);
      south = Math.min(south, point[1]);
      north = Math.max(north, point[1]);
    }
    // A meridian followed by a parallel bounds the angular distance from
    // the box center. Its chord is shorter still, even at high latitudes.
    const radius = (east - west + north - south) * RAD / 2;
    if (radius * scale < .20) return false;
    if (!m || radius >= Math.PI / 2) return true;
    const lon = (west + east) * RAD / 2, lat = (north + south) * RAD / 2;
    const cos = Math.cos(lat);
    const x = cos * Math.sin(lon), y = Math.sin(lat), z = cos * Math.cos(lon);
    return m[6] * x + m[7] * y + m[8] * z >= -radius
      && Math.abs(m[0] * x + m[1] * y + m[2] * z) <= halfX + radius
      && Math.abs(m[3] * x + m[4] * y + m[5] * z) <= halfY + radius;
  }

  function polygon(rings) {
    if (!rings.length || !visible(rings[0])) return;
    let coordinates = rings;
    if (rings.length > 1) {
      coordinates = [rings[0]];
      for (let i = 1; i < rings.length; i++) if (visible(rings[i])) coordinates.push(rings[i]);
    }
    path({ type: "Polygon", coordinates });
  }

  function draw(geometry) {
    if (!geometry) return;
    switch (geometry.type) {
      case "Feature": draw(geometry.geometry); break;
      case "GeometryCollection": for (const part of geometry.geometries) draw(part); break;
      case "MultiPolygon": for (const rings of geometry.coordinates) polygon(rings); break;
      case "Polygon": polygon(geometry.coordinates); break;
      default: path(geometry);
    }
  }
  return draw;
}
