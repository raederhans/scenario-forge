import { yieldToBackground } from "../background_yield.js";
import { findParcelAnchor } from "../renderer/parcel_anchor.js";

const DEG = 180 / Math.PI;
const CELL = 2;
const COLS = 360 / CELL;
const ROWS = 180 / CELL;
const col = lon => Math.min(COLS - 1, Math.max(0, Math.floor((lon + 180) / CELL)));
const row = lat => Math.min(ROWS - 1, Math.max(0, Math.floor((lat + 90) / CELL)));

// Same orthographic front hemisphere and column-major rotation as the shader.
// Do not clamp to the rim: there is no geographic location in the outer haze.
export function globeCoordinates(x, y, { matrix, width, height, radius }) {
  const u = (x - width / 2) / radius;
  const v = (height / 2 - y) / radius;
  const d = 1 - u * u - v * v;
  if (!(radius > 0 && d >= 0)) return null;
  const w = Math.sqrt(d);
  const a = matrix[0] * u + matrix[3] * v + matrix[6] * w;
  const b = matrix[1] * u + matrix[4] * v + matrix[7] * w;
  const c = matrix[2] * u + matrix[5] * v + matrix[8] * w;
  const horizontal = Math.hypot(a, c);
  return [horizontal < 1e-12 ? 0 : Math.atan2(a, c) * DEG, Math.atan2(b, horizontal) * DEG];
}

// The snapshot contains normalized geographic polygons, including islands
// and named seas with many thousands of holes. Cache only immutable ring data.
const ringBounds = new WeakMap();

export function bounds(ring, d3) {
  if (!ring || ring.length < 4) return null;
  if (ringBounds.has(ring)) return ringBounds.get(ring);
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity, step = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    if (!Number.isFinite(p?.[0]) || !Number.isFinite(p[1])) return null;
    west = Math.min(west, p[0]);
    south = Math.min(south, p[1]);
    east = Math.max(east, p[0]);
    north = Math.max(north, p[1]);
    if (i) step = Math.max(step, Math.abs(p[0] - ring[i - 1][0]) + Math.abs(p[1] - ring[i - 1][1]));
  }
  if (west === east || west < -180 || east > 180 || south < -90 || north > 90) return null;
  if (east - west >= 180 || north === 90 || south === -90) {
    // D3 knows about pole-enclosing polygons and wrapped longitude intervals.
    const outer = { type: "Polygon", coordinates: [ring] };
    if (d3.geoArea(outer) > 2 * Math.PI) outer.coordinates = [ring.slice().reverse()];
    [[west, south], [east, north]] = d3.geoBounds(outer);
  } else {
    // Great-circle edges stay between the endpoint meridians but can extend
    // poleward. Half the longest edge bounds the distance to a near endpoint.
    south = Math.max(-90, south - step / 2);
    north = Math.min(90, north + step / 2);
  }
  const result = { west, south, east, north };
  ringBounds.set(ring, result);
  return result;
}

function inside(box, lon, lat) {
  return box && lat >= box.south && lat <= box.north && (box.west <= box.east
    ? lon >= box.west && lon <= box.east : lon >= box.west || lon <= box.east);
}

function contains(part, coordinates, d3) {
  const [lon, lat] = coordinates;
  if (!inside(part.box, lon, lat)) return false;
  const rings = part.geometry.coordinates;
  if (rings.length < 16) return d3.geoContains(part.geometry, coordinates);
  // Only holes that could contain the query can change its membership.
  const local = [rings[0]];
  for (let i = 1; i < rings.length; i++) {
    if (inside(bounds(rings[i], d3), lon, lat)) local.push(rings[i]);
  }
  return d3.geoContains({ type: "Polygon", coordinates: local }, coordinates);
}

function indexGeometry(grid, geometry, entry, d3) {
  if (geometry?.type === "GeometryCollection") {
    for (const child of geometry.geometries) indexGeometry(grid, child, entry, d3);
    return;
  }
  const polygons = geometry?.type === "Polygon" ? [geometry.coordinates]
    : geometry?.type === "MultiPolygon" ? geometry.coordinates : [];
  for (const rings of polygons) {
    const box = bounds(rings?.[0], d3);
    if (!box) continue;
    const part = { entry, box, geometry: { type: "Polygon", coordinates: rings } };
    const first = col(box.west), last = col(box.east) + (box.west > box.east ? COLS : 0);
    for (let y = row(box.south); y <= row(box.north); y++) {
      for (let x = first; x <= last; x++) {
        const key = y * COLS + x % COLS;
        (grid[key] ??= []).push(part);
      }
    }
  }
}

export function createGlobePicker({ entries, landCount = entries.length }, d3 = globalThis.d3) {
  const land = [], water = [];
  const byId = new Map();
  const centers = new Map();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.alpha <= 0) continue;
    if (i >= landCount || entry.oceanSurface) {
      indexGeometry(water, entry.feature?.geometry, entry, d3);
    } else if (entry.id && entry.feature?.geometry && entry.selectable !== false
      && entry.borders !== false && entry.feature.properties?.interactive !== false) {
      byId.set(entry.id, entry.feature);
      indexGeometry(land, entry.feature?.geometry, entry, d3);
    }
  }

  function at(coordinates) {
    const key = row(coordinates[1]) * COLS + col(coordinates[0]);
    // The last fill wins, just as in the baker. Test marine masks only if
    // a parcel was found, so open ocean never scans a complex shoreline.
    const cell = land[key];
    for (let i = (cell?.length || 0) - 1; i >= 0; i--) {
      if (!contains(cell[i], coordinates, d3)) continue;
      if (water[key]?.some(part => contains(part, coordinates, d3))) return null;
      const { id, feature } = cell[i].entry;
      return { id, feature, coordinates };
    }
    return null;
  }

  function pick(x, y, view, annotations) {
    if (x < 0 || y < 0 || x > view.width || y > view.height) return null;
    const coordinates = globeCoordinates(x, y, view);
    if (!coordinates) return null;
    const city = annotations?.cityAt(x, y);
    if (!city) return at(coordinates);
    const host = at(city.coordinates);
    return { id: host?.id || "", feature: host?.feature || null, city, coordinates: city.coordinates };
  }

  async function selectArea({ type, points }, { width, height, radius, matrix }, signal) {
    const lasso = type === "lasso";
    if (signal?.aborted || radius <= 0 || points.length < (lasso ? 3 : 2)) return [];
    const m = matrix.slice();
    const halfWidth = width / 2, halfHeight = height / 2;
    const frame = points.map(([x, y]) => [(x - halfWidth) / radius, (halfHeight - y) / radius]);
    const xs = frame.map(p => p[0]), ys = frame.map(p => p[1]);
    const left = Math.max(-halfWidth / radius, Math.min(...xs));
    const right = Math.min(halfWidth / radius, Math.max(...xs));
    const bottom = Math.max(-halfHeight / radius, Math.min(...ys));
    const top = Math.min(halfHeight / radius, Math.max(...ys));
    if (right <= left || top <= bottom) return [];
    const insideFrame = (lon, lat, pad, checkLasso = false) => {
      const latRad = lat / DEG, lonRad = lon / DEG;
      const cos = Math.cos(latRad);
      const x = cos * Math.sin(lonRad), y = Math.sin(latRad), z = cos * Math.cos(lonRad);
      if (m[6] * x + m[7] * y + m[8] * z <= -pad) return false;
      const u = m[0] * x + m[1] * y + m[2] * z;
      const v = m[3] * x + m[4] * y + m[5] * z;
      return u >= left - pad && u <= right + pad && v >= bottom - pad && v <= top + pad
        && (!checkLasso || d3.polygonContains(frame, [u, v]));
    };
    const seen = new Set(), ids = [];
    // A cell center is at most half a parallel + half a meridian from
    // any point inside. Reject distant cells before computing centroids.
    let deadline = performance.now() + 6;
    for (let key = 0; key < land.length; key++) {
      const parts = land[key];
      if (!parts) continue;
      const lon = (key % COLS + .5) * CELL - 180;
      const lat = (Math.floor(key / COLS) + .5) * CELL - 90;
      if (!insideFrame(lon, lat, CELL / DEG)) continue;
      for (const { entry: { id, feature } } of parts) {
        if (seen.has(id)) continue;
        if (performance.now() >= deadline) {
          await yieldToBackground();
          deadline = performance.now() + 6;
        }
        if (signal?.aborted) return [];
        seen.add(id);
        // Check against the actual topmost fill and water masks. A partially
        // submerged parcel can still have a selectable point on dry land.
        if (!centers.has(id)) centers.set(id, findParcelAnchor(feature, d3, point => at(point)?.id === id));
        const point = centers.get(id);
        if (point && insideFrame(point[0], point[1], 0, lasso)) ids.push(id);
      }
    }
    return ids;
  }

  // Reuse the picking grid so a local highlight only needs the water polygons
  // that share cells with selected land, not the world's entire coastline.
  function waterMasks(ids) {
    const masks = new Set();
    for (let key = 0; key < water.length; key++) {
      if (!water[key] || !land[key]?.some(part => ids.has(part.entry.id))) continue;
      for (const part of water[key]) masks.add(part.geometry);
    }
    return [...masks];
  }

  return { pick, at, byId, selectArea, waterMasks };
}

// Hover and small selections use vector outlines in screen coordinates. The
// underlying WebGL scene and label layout do not redraw on pointer motion.
export function createGlobeHighlights(canvas) {
  const layer = canvas.ownerDocument.createElement("canvas");
  layer.className = "globe-annotations globe-highlights";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  canvas.after(layer);
  const ctx = layer.getContext("2d");

  function draw(view, selection, hovered, previewColor, water = []) {
    layer.hidden = !ctx || (!selection.length && !hovered);
    if (layer.hidden) return;
    const { width, height, radius, matrix } = view;
    if (layer.width !== canvas.width || layer.height !== canvas.height) {
      layer.width = canvas.width;
      layer.height = canvas.height;
    }
    ctx.setTransform(layer.width / width, 0, 0, layer.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const d3 = globalThis.d3;
    const projection = d3.geoOrthographic()
      .rotate([-Math.atan2(-matrix[2], matrix[0]) * DEG, -Math.atan2(matrix[7], matrix[4]) * DEG, 0])
      .scale(radius).translate([width / 2, height / 2]).precision(.2);
    const path = d3.geoPath(projection, ctx);
    ctx.lineJoin = "round";
    function paint(features, fill, stroke, preview = false) {
      ctx.beginPath();
      for (const feature of features) path(feature);
      ctx.fillStyle = fill;
      if (!preview) ctx.fill();
      ctx.strokeStyle = "rgba(9,28,46,.68)";
      ctx.lineWidth = preview ? 4 : 3;
      ctx.stroke();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = preview ? 2 : 1.5;
      ctx.stroke();
      // The opaque compound fill covers all shared strokes, leaving only
      // the outer rim and holes outlined. Labels sit above this canvas.
      if (preview) ctx.fill();
    }
    if (selection.length) {
      if (previewColor) paint(selection, previewColor, "#fff6d6", true);
      else paint(selection, "rgba(63,203,255,.38)", "#91ecff");
    }
    if (hovered) paint([hovered], "rgba(255,244,179,.26)", "#fff1ae");
    if (selection.length && previewColor && water.length) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.beginPath();
      for (const mask of water) path(mask);
      ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    }
  }

  function dispose() {
    layer.width = layer.height = 0;
    layer.remove();
  }
  return { draw, dispose, get bytes() { return layer.width * layer.height * 4; } };
}
