import { yieldToBackground } from "../background_yield.js";
import { createGlobePolygonPath } from "./globe_culling.js";

const REFERENCE_WIDTH = 4096;
const SLICE_MS = 6;

function createSurface(width, height) {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// A world border mesh can contain thousands of lines. Keep individual lines
// intact so that batching never creates caps along a continuous border.
function* borderBatches(geometry) {
  if (geometry.type !== "MultiLineString") {
    yield geometry;
    return;
  }
  const lines = geometry.coordinates;
  let start = 0, points = 0;
  for (let i = 0; i < lines.length; i++) {
    points += lines[i].length;
    if (points >= 8192 || i === lines.length - 1) {
      yield { type: "MultiLineString", coordinates: lines.slice(start, i + 1) };
      start = i + 1;
      points = 0;
    }
  }
}

// The caller owns the completed canvas until texture upload. A failed or
// cancelled bake releases its only backing surface here.
export async function bakeGlobe({ oceanColor, entries, borders = [], landCount, drawPhysical }, {
  width = REFERENCE_WIDTH, signal, onProgress = () => {}, depth = false, view = null,
} = {}) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(width) || width <= 0 || width % 2 !== 0) {
    throw new RangeError("Globe texture width must be a positive even integer.");
  }
  const height = view?.height ?? width / 2;
  const zoom = view?.zoom ?? 1;
  const d3 = globalThis.d3;
  // Use the full sphere, independent of editor zoom and viewport. D3 splits
  // at the antimeridian and consumes the snapshot's normalized ring winding.
  const projection = view ? d3.geoOrthographic().rotate(view.rotation)
    .scale(view.radius).translate([width / 2, height / 2]).precision(.2)
    : d3.geoEquirectangular()
    .scale(width / (2 * Math.PI)).translate([width / 2, height / 2]).precision(0.25);
  const lineScale = view ? (view.radius * 2 * Math.PI / REFERENCE_WIDTH) / Math.pow(zoom, .55)
    : width / REFERENCE_WIDTH;
  const total = entries.length + borders.length;
  let completed = 0;
  let sliceStart;
  async function pause() {
    onProgress(completed / Math.max(1, total));
    signal?.throwIfAborted();
    await yieldToBackground();
    signal?.throwIfAborted();
    sliceStart = performance.now();
  }
  await pause();
  const canvas = createSurface(width, height);
  try {
    const context = canvas.getContext("2d", { alpha: depth });
    if (!context) throw new Error("Globe baking requires a 2D canvas.");
    const path = d3.geoPath(projection, context);
    const polygonPath = createGlobePolygonPath(path, view, width);
    if (!depth) {
      context.fillStyle = oceanColor;
      context.fillRect(0, 0, width, height);
    }
    context.lineJoin = "round";
    context.lineCap = "round";
    context.lineWidth = 0.75;
    const physical = () => {
      context.globalAlpha = 1;
      drawPhysical?.(context, path, zoom);
    };
    for (const { feature, fillColor, alpha = 1, stroke, oceanSurface } of entries) {
      if (completed === landCount) physical();
      if (performance.now() - sliceStart >= SLICE_MS) await pause();
      completed++;
      if (!(alpha > 0)) continue;
      context.globalAlpha = alpha;
      context.beginPath();
      if (view || oceanSurface) polygonPath(feature);
      else path(feature);
      context.fillStyle = fillColor;
      // Unpainted marine polygons cut through land to reveal live bathymetry.
      if (depth && oceanSurface) context.globalCompositeOperation = "destination-out";
      context.fill();
      if (depth && oceanSurface) context.globalCompositeOperation = "source-over";
      if (stroke === true) {
        context.strokeStyle = fillColor;
        context.stroke();
      }
    }
    if (landCount === entries.length) physical();
    for (const { geometry, color, width: lineWidth, alpha = 1, minZoom = 0, maxZoom = Infinity, dash } of borders) {
      if (alpha > 0 && lineWidth > 0 && zoom >= minZoom && zoom < maxZoom) {
        context.globalAlpha = alpha;
        context.strokeStyle = color;
        context.lineWidth = lineWidth * lineScale;
        if (dash?.length) context.setLineDash(dash.map(value => value * lineScale));
        for (const batch of borderBatches(geometry)) {
          if (performance.now() - sliceStart >= SLICE_MS) await pause();
          context.beginPath();
          path(batch);
          context.stroke();
        }
        if (dash?.length) context.setLineDash([]);
      }
      completed++;
    }
    context.beginPath();
    onProgress(1);
    signal?.throwIfAborted();
    return canvas;
  } catch (error) {
    canvas.width = canvas.height = 0;
    throw error;
  }
}
