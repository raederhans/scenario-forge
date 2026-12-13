import { yieldToBackground } from "../background_yield.js";
import { riverFlowDirections } from "./globe_river_flow.js";

const RAD = Math.PI / 180;
const EARTH_KM = 6371;
const DISTANCE_SCALE = 32;
const FRINGE = 128 / DISTANCE_SCALE;
const bounds = new WeakMap();

// The coordinate arrays belong to an immutable snapshot. Cache only a
// bounding cap per part, not a second copy of all the projected vertices.
function riverCap(coordinates) {
  let cap = bounds.get(coordinates);
  if (cap) return cap;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [lon, lat] of coordinates) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  const lon = (east + west) * RAD / 2;
  const lat = (north + south) * RAD / 2;
  const span = (east - west + north - south) * RAD / 2;
  cap = {
    x: Math.sin(lon) * Math.cos(lat), y: Math.sin(lat), z: Math.cos(lon) * Math.cos(lat),
    // Large caps, including parts crossing ±180°, go through spherical clipping.
    radius: span < Math.PI / 2 ? span : 2,
  };
  bounds.set(coordinates, cap);
  return cap;
}

function inView({ x, y, z, radius }, m, halfX, halfY) {
  return m[6] * x + m[7] * y + m[8] * z >= -radius
    && Math.abs(m[0] * x + m[1] * y + m[2] * z) <= halfX + radius
    && Math.abs(m[3] * x + m[4] * y + m[5] * z) <= halfY + radius;
}

// A cartographic estimate, not measured channel width. Keep tributaries
// legible at the transition from strokes, then let the banks separate.
function halfWidth(line, pxPerKm, scale) {
  const rank = line.scalerank ?? 8;
  const main = rank <= 2 ? 1.32 : rank <= 5 ? .8 : .48;
  const km = line.classKind === "canal" ? .22 : line.classKind === "intermittent" ? .33 : main;
  const weight = scale * (line.widthFactor ?? 1);
  return weight * Math.hypot(.68, km * pxPerKm / 2);
}

// Texel centres sample the union of round-ended segments. At a confluence
// the deepest channel wins so no bank crosses the joined water surface.
// RG = signed bank distance (positive inside), half width, both in texels.
// BA = unit downstream vector or a double-angle axis of length 0.4 where
// the flow is unknown. Both interpolate across bends without an angle wrap.
function rasterize(patch, x0, y0, x1, y1, startRadius, endRadius, downstream) {
  const { width, height } = patch;
  const pad = Math.max(startRadius, endRadius) + FRINGE;
  const left = Math.min(x0, x1) - pad, right = Math.max(x0, x1) + pad;
  const top = Math.max(0, Math.ceil(Math.min(y0, y1) - pad - .5));
  const bottom = Math.min(height - 1, Math.floor(Math.max(y0, y1) + pad - .5));
  if (top > bottom || right < .5 || left > width - .5) return;
  const dx = x1 - x0, dy = y1 - y0, length2 = dx * dx + dy * dy;
  if (length2 < 1e-10) return;
  // For a taper, the disc nearest the texel can be farther down the
  // centreline than its perpendicular projection. If the radius grows
  // faster than the length, the larger end disc contains the whole reach.
  const growth = endRadius - startRadius;
  const nested = growth * growth >= length2;
  const bias = nested ? 0 : growth / Math.sqrt(length2 - growth * growth);
  const length = Math.sqrt(length2);
  const tangentX = downstream ? downstream * dx / length : .4 * (dx * dx - dy * dy) / length2;
  const tangentY = downstream ? -downstream * dy / length : -.8 * dx * dy / length2;
  const encodedX = Math.round(127.5 * (1 + tangentX));
  const encodedY = Math.round(127.5 * (1 + tangentY));
  const data = patch.data ??= new Uint8Array(width * height * 4);
  for (let y = top; y <= bottom; y++) {
    const v = y + .5 - y0;
    // Intersect the segment with this row's vertical neighbourhood before
    // scanning. A long diagonal should cost its length, not its bounding box.
    let start = left, end = right;
    if (Math.abs(dy) > pad) {
      const center = x0 + v * dx / dy;
      const extent = pad * (1 + Math.abs(dx / dy));
      start = Math.max(start, center - extent);
      end = Math.min(end, center + extent);
    }
    const last = Math.min(width - 1, Math.floor(end - .5));
    for (let x = Math.max(0, Math.ceil(start - .5)); x <= last; x++) {
      const u = x + .5 - x0;
      const t = nested ? Number(growth > 0)
        : Math.max(0, Math.min(1, (u * dx + v * dy + bias * Math.abs(u * dy - v * dx)) / length2));
      const a = u - t * dx, b = v - t * dy;
      const radius = startRadius + growth * t;
      const index = (y * width + x) * 4;
      // Neighbouring segments share most of their footprint. Reject a
      // shallower sample before taking the square root, allowing half a
      // quantization step for ties. Remaining values are non-negative.
      const limit = radius + (128.5 - data[index]) / DISTANCE_SCALE;
      const distance2 = a * a + b * b;
      if (limit <= 0 || distance2 > limit * limit) continue;
      const code = Math.min(255, (128.5 + (radius - Math.sqrt(distance2)) * DISTANCE_SCALE) | 0);
      const hint = Math.min(255, (radius * 16 + .5) | 0);
      if (code === 0) continue;
      if (code === data[index] && hint <= data[index + 1]) continue;
      data[index] = code;
      data[index + 1] = hint;
      data[index + 2] = encodedX;
      data[index + 3] = encodedY;
      // Even a channel between two rows of texel centres contributes
      // fractional coverage to the filtered water surface.
      if (code > 128 - .5 * DISTANCE_SCALE) patch.wet = true;
    }
  }
}

// Project through the same D3 stream as the colour bake. The stream
// separates clipped pieces at the limb and resamples long great-circle arcs.
export async function buildRiverPatch(rivers, view, signal) {
  signal?.throwIfAborted();
  if (!rivers?.lines?.length || rivers.style?.width === 0 || rivers.style?.alpha === 0) return null;
  const { width, height, radius, rotation, matrix, zoom } = view;
  const pxPerKm = radius / EARTH_KM;
  const scale = Math.sqrt(Math.min(4, Math.max(0, rivers.style?.width ?? .5)) / .5);
  const patch = { width, height, data: null, wet: false };
  const halfX = width / (2 * radius), halfY = height / (2 * radius);
  const projection = globalThis.d3.geoOrthographic().rotate(rotation)
    .scale(radius).translate([width / 2, height / 2]).precision(.2);
  const directions = riverFlowDirections(rivers);
  let previousX, previousY, previousBank, bank, intermittent, phase, taper, downstream;
  const period = Math.max(6, 8 * pxPerKm);
  const stream = projection.stream({
    lineStart() { previousX = undefined; phase = 0; },
    lineEnd() {},
    point(x, y) {
      let nextBank = bank;
      if (taper) {
        // D3 may insert new points along a curved reach or at the horizon.
        const t = ((x - taper.x) * taper.dx + (y - taper.y) * taper.dy) / taper.length2;
        nextBank = taper.start + Math.max(0, Math.min(1, t)) * (taper.end - taper.start);
      }
      if (previousX !== undefined) {
        if (!intermittent) {
          rasterize(patch, previousX, previousY, x, y, previousBank, nextBank, downstream);
        } else {
          // Carry the dry gaps across vertices, including outside the patch.
          const dx = x - previousX, dy = y - previousY;
          const length = Math.hypot(dx, dy);
          for (let s = -phase; s < length && length > 0; s += period) {
            const from = Math.max(0, s / length), to = Math.min(1, (s + .61 * period) / length);
            if (to > from) rasterize(patch, previousX + from * dx, previousY + from * dy,
              previousX + to * dx, previousY + to * dy, bank, bank, 0);
          }
          phase = (phase + length) % period;
        }
      }
      previousX = x;
      previousY = y;
      previousBank = nextBank;
    },
  });
  let deadline = performance.now() + 6;
  for (const line of rivers.lines) {
    if (performance.now() >= deadline) {
      await yieldToBackground();
      signal?.throwIfAborted();
      deadline = performance.now() + 6;
    }
    const { coordinates, halfWidthsKm } = line;
    if (line.minZoom > zoom || !coordinates || coordinates.length < 2) continue;
    bank = halfWidth(line, pxPerKm, scale);
    if (bank <= 0) continue;
    let maxWidth = bank;
    if (halfWidthsKm) {
      for (const km of halfWidthsKm) maxWidth = Math.max(maxWidth, (km || 0) * pxPerKm);
    }
    const pad = (maxWidth + FRINGE) / radius;
    if (!inView(riverCap(coordinates), matrix, halfX + pad, halfY + pad)) continue;
    downstream = directions?.get(line) || 0;
    intermittent = line.classKind === "intermittent";
    if (!halfWidthsKm || intermittent) {
      globalThis.d3.geoStream({ type: "LineString", coordinates }, stream);
      continue;
    }
    // At a wide estuary only the G hint saturates. Keep the bank at
    // its projected distance even when the half-width exceeds 16 texels.
    let [x, y] = projection(coordinates[0]);
    let start = Math.max(bank, (halfWidthsKm[0] || 0) * pxPerKm);
    for (let i = 1; i < coordinates.length; i++) {
      const [nextX, nextY] = projection(coordinates[i]);
      const dx = nextX - x, dy = nextY - y;
      const end = Math.max(bank, (halfWidthsKm[i] || 0) * pxPerKm);
      taper = { x, y, dx, dy, length2: Math.max(1e-10, dx * dx + dy * dy), start, end };
      stream.lineStart();
      stream.point(coordinates[i - 1][0], coordinates[i - 1][1]);
      stream.point(coordinates[i][0], coordinates[i][1]);
      stream.lineEnd();
      x = nextX;
      y = nextY;
      start = end;
    }
    taper = null;
  }
  signal?.throwIfAborted();
  return patch.wet ? { width, height, data: patch.data } : null;
}
