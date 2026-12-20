function* packContourPolygonsSteps(collection) {
  const polygons = [];
  const lakePolygons = [];
  function visit(value) {
    if (!value) return;
    if (Array.isArray(value)) value.forEach(visit);
    else if (value.type === 'FeatureCollection') value.features.forEach(visit);
    else if (value.type === 'Feature') {
      const start = polygons.length;
      visit(value.geometry);
      if (value.properties?.water_type === 'lake') {
        for (let i = start; i < polygons.length; i++) lakePolygons.push(i);
      }
    }
    else if (value.type === 'GeometryCollection') value.geometries.forEach(visit);
    else if (value.type === 'Polygon') polygons.push(value.coordinates);
    else if (value.type === 'MultiPolygon') polygons.push(...value.coordinates);
  }
  visit(collection);
  let count = 0, rings = 0;
  for (const polygon of polygons) for (const ring of polygon) { count += ring.length; rings++; }
  const coordinates = new Float64Array(count * 2), ringOffsets = new Uint32Array(rings + 1);
  const polygonOffsets = new Uint32Array(polygons.length + 1);
  let point = 0, r = 0;
  for (let p = 0; p < polygons.length; p++) {
    const polygon = polygons[p];
    polygonOffsets[p] = r;
    for (const ring of polygon) {
      ringOffsets[r++] = point;
      let previous = polygon[0]?.[0]?.[0] || 0;
      for (const coordinate of ring) {
        let x = coordinate[0];
        while (x - previous > 180) x -= 360;
        while (x - previous < -180) x += 360;
        coordinates[point * 2] = x; coordinates[point++ * 2 + 1] = coordinate[1]; previous = x;
        if (point % 4096 === 0) yield;
      }
    }
  }
  ringOffsets[r] = point; polygonOffsets[polygons.length] = r;
  return { coordinates, ringOffsets, polygonOffsets,
    ...(lakePolygons.length ? { lakePolygons: Uint32Array.from(lakePolygons) } : {}) };
}

export function packContourPolygons(collection) {
  const steps = packContourPolygonsSteps(collection);
  let next = steps.next(); while (!next.done) next = steps.next(); return next.value;
}

function allocateRowEdges(coordinates, ringOffsets) {
  // Only non-horizontal edges participate in the ray crossing test. A long
  // edge is indexed once for every quarter-degree row it intersects.
  let count = 0;
  for (let r = 0; r < ringOffsets.length - 1; r++) {
    for (let i = ringOffsets[r]; i < ringOffsets[r + 1] - 1; i++) {
      const y = coordinates[2 * i + 1], next = coordinates[2 * i + 3];
      if (y !== next) count += 1 + Math.abs(Math.floor(y * 4) - Math.floor(next * 4));
    }
  }
  return new Uint32Array(count);
}

export function createContourPolygonQuery(packed, cacheCells = true) {
  const { coordinates: c, ringOffsets, polygonOffsets } = packed;
  const lakes = new Set(packed.lakePolygons);
  const latitudeIndex = new Map();
  // A world mask can touch hundreds of thousands of quarter-degree cells.
  // Share one byte between the coast flag and the cached containment result.
  // Per-parcel queries don't need a world grid.
  const BOUNDARY = 1, INSIDE = 2, OUTSIDE = 3;
  const dense = cacheCells && c.length >= 32768;
  const cells = dense ? new Uint8Array(1440 * 721) : null;
  const sparse = cacheCells && !dense ? new Map() : null;
  const packedEdges = dense ? allocateRowEdges(c, ringOffsets) : null;
  let cursor = 0;
  const cellKey = (x, y) => (((x + 720) % 1440 + 1440) % 1440) * 721 + y + 360;
  for (let p = 0; p < polygonOffsets.length - 1; p++) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const rows = new Map();
    for (let r = polygonOffsets[p]; r < polygonOffsets[p + 1]; r++) {
      for (let i = ringOffsets[r]; i < ringOffsets[r + 1] - 1; i++) {
        const x = c[i * 2], y = c[i * 2 + 1], ny = c[i * 2 + 3];
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        const nx = c[i * 2 + 2];
        for (let row = Math.floor(Math.min(y, ny) * 4); row <= Math.floor(Math.max(y, ny) * 4); row++) {
          for (let column = Math.floor(Math.min(x, nx) * 4); cacheCells && column <= Math.floor(Math.max(x, nx) * 4); column++) {
            const key = cellKey(column, row);
            if (dense) cells[key] = BOUNDARY;
            else sparse.set(key, BOUNDARY);
          }
          if (y === ny) continue;
          let edges = rows.get(row); if (!edges) rows.set(row, edges = []); edges.push(i);
        }
      }
    }
    // Each lookup uses one latitude row. Keep its edge list directly in the
    // row index, releasing the temporary map for this polygon immediately.
    for (const [row, edges] of rows) {
      let bucket = latitudeIndex.get(row);
      if (!bucket) latitudeIndex.set(row, bucket = []);
      const start = dense ? cursor : 0;
      if (dense) {
        packedEdges.set(edges, start);
        cursor += edges.length;
      }
      bucket.push({ x0, x1, y0, y1, edges: packedEdges || edges, start, end: start + edges.length, lake: lakes.has(p) });
    }
  }
  function exact(x, y, skipLakes = false) {
    for (const polygon of latitudeIndex.get(Math.floor(y * 4)) || []) {
      if (skipLakes && polygon.lake) continue;
      if (y < polygon.y0 || y > polygon.y1) continue;
      const px = x + 360 * Math.round(((polygon.x0 + polygon.x1) / 2 - x) / 360);
      if (px < polygon.x0 || px > polygon.x1) continue;
      let inside = false;
      for (let edge = polygon.start; edge < polygon.end; edge++) {
        const i = polygon.edges[edge];
        const ax = c[i * 2], ay = c[i * 2 + 1], bx = c[i * 2 + 2], by = c[i * 2 + 3];
        if ((ay > y) !== (by > y) && px < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
      }
      if (inside) return true;
    }
    return false;
  }
  if (!cacheCells) return exact;
  const contains = (x, y) => {
    if (y < -90 || y > 90) return exact(x, y);
    const key = cellKey(Math.floor(x * 4), Math.floor(y * 4));
    const value = dense ? cells[key] : sparse.get(key);
    if (value === BOUNDARY) return exact(x, y);
    if (value) return value === INSIDE;
    const result = exact(x, y);
    if (dense) cells[key] = result ? INSIDE : OUTSIDE;
    else sparse.set(key, result ? INSIDE : OUTSIDE);
    return result;
  };
  // The coarse physical mask and detailed coasts can disagree within a cell.
  // Only an entirely inland cell is strong enough evidence to hide a gap.
  contains.interior = (x, y) => {
    const key = cellKey(Math.floor(x * 4), Math.floor(y * 4));
    return (dense ? cells[key] : sparse.get(key)) !== BOUNDARY && contains(x, y);
  };
  contains.exceptLakes = (x, y) => contains(x, y) && (!lakes.size || exact(x, y, true));
  return contains;
}

export function packContourWaterMask({ land = null, water = null, addedLand = null } = {}) {
  const packedLand = packContourPolygons([land, addedLand]), packedWater = packContourPolygons(water);
  if (packedLand.polygonOffsets.length === 1 && packedWater.polygonOffsets.length === 1) return null;
  return { land: packedLand, water: packedWater };
}

export async function packContourWaterMaskCooperatively({ land = null, water = null, addedLand = null } = {}, yieldControl) {
  const result = [];
  for (const source of [[land, addedLand], water]) {
    const steps = packContourPolygonsSteps(source);
    let next = steps.next(), started = performance.now();
    while (!next.done) {
      if (performance.now() - started >= 4) { await yieldControl(); started = performance.now(); }
      next = steps.next();
    }
    result.push(next.value);
  }
  return result.every(p => p.polygonOffsets.length === 1) ? null : { land: result[0], water: result[1] };
}

export function createContourWaterQuery(mask) {
  if (!mask) return null;
  const land = createContourPolygonQuery(mask.land), water = createContourPolygonQuery(mask.water);
  const hasLand = mask.land.polygonOffsets.length > 1;
  const dry = (x, y) => (!hasLand || land(x, y)) && !water(x, y);
  // A country outline can span a thin reservoir between its own parcels.
  // Coast generation and actual land adjacency still use the full water mask.
  dry.interior = (x, y) => hasLand && land.interior(x, y) && !water.exceptLakes(x, y);
  return dry;
}
