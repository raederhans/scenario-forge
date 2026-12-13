import { yieldToBackground } from "../background_yield.js";
import { pageResourceBudget } from "../runtime_resource_budget.js";
import { createGlobePolygonPath } from "./globe_culling.js";
import { detailedLakeFeature } from "./globe_lakes.js";
import { riverStrokes } from "./globe_rivers.js";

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

// At the land/water boundary, the main canvas already contains the coverage
// of every parcel (including polar ice and reclaimed seabed). Capture just
// that alpha before adding any physical shading, water, borders or routes.
function captureLand(canvas, inlandWater) {
  const { width, height } = canvas;
  const mask = createSurface(width, height);
  try {
    const context = mask.getContext("2d");
    if (!context) throw new Error("Mask canvas unavailable.");
    context.fillStyle = inlandWater ? "#f00" : "#fff";
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "destination-in";
    context.drawImage(canvas, 0, 0);
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "#000";
    return context;
  } catch (error) {
    mask.width = mask.height = 0;
    throw error;
  }
}

// The caller owns the completed canvas until texture upload. The optional
// coverage canvas is only valid during the synchronous onSurfaceMask call.
// Red contains land coverage. When inland water is present, green contains
// its coverage, including the same antialiasing at the water's edge.
export async function bakeGlobe({ oceanColor, entries, borders = [], rivers, landCount, drawPhysical, hiddenSurfaceWater = [] }, {
  width = REFERENCE_WIDTH, signal, onProgress = () => {}, depth = false, view = null, onSurfaceMask,
  riverSurface = false, detailedShore = false, drawHabitat,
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
  // Cartographic rivers sit below boundaries. A matching terrain patch
  // supplies the water instead when it can resolve the individual banks.
  const strokes = rivers && !riverSurface ? [...riverStrokes(rivers, zoom), ...borders] : borders;
  const total = entries.length + strokes.length;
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
  const capture = Number.isInteger(landCount) && typeof onSurfaceMask === "function";
  const banks = entries.filter(entry => entry.bankSupport && (entry.alpha ?? 1) > 0);
  const preserveLandAlpha = capture || banks.length > 0 || typeof drawHabitat === "function";
  const inlandWater = capture && entries.some(entry => entry.inlandWater && (entry.alpha ?? 1) > 0);
  const resource = capture && Symbol("globe-surface-bake");
  let mask, drawMaskWater;
  try {
    const context = canvas.getContext("2d", { alpha: depth || preserveLandAlpha });
    if (!context) throw new Error("Globe baking requires a 2D canvas.");
    const path = d3.geoPath(projection, context);
    const polygonPath = createGlobePolygonPath(path, view, width);
    if (!depth && !preserveLandAlpha) {
      context.fillStyle = oceanColor;
      context.fillRect(0, 0, width, height);
    }
    context.lineJoin = "round";
    context.lineCap = "round";
    context.lineWidth = 0.75;
    const fillOcean = () => {
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = oceanColor;
      context.fillRect(0, 0, width, height);
      context.globalCompositeOperation = "source-over";
    };
    const physical = () => {
      context.globalAlpha = 1;
      if (banks.length) {
        // Bridge the narrow donor-mesh holes behind an authored basin.
        // Destination-over preserves every existing parcel and color.
        context.save();
        try {
          context.globalCompositeOperation = "destination-over";
          const radius = view?.radius ?? width / (2 * Math.PI);
          for (const { feature, bankSupport } of banks) {
            context.beginPath();
            polygonPath(feature);
            context.lineWidth = 2 * bankSupport.widthKm * radius / 6371;
            context.strokeStyle = bankSupport.color;
            context.stroke();
          }
        } finally {
          context.restore();
        }
      }
      if (capture) {
        try {
          mask = captureLand(canvas, inlandWater);
          pageResourceBudget.update(resource, { bitmaps: width * height * 4 });
          drawMaskWater = createGlobePolygonPath(d3.geoPath(projection, mask), view, width);
        } catch (error) {
          console.warn("[globe] Surface coverage unavailable.", error);
        }
      }
      if (!depth && preserveLandAlpha && !drawHabitat) fillOcean();
      drawPhysical?.(context, path, zoom);
      if (drawHabitat) {
        // Land alpha is still intact here. Water fills subsequently cover
        // city ink where a lake sits on top of an otherwise solid parcel.
        context.save();
        try {
          context.globalCompositeOperation = "source-atop";
          drawHabitat(context, projection, view);
        } finally {
          context.restore();
        }
        if (!depth) fillOcean();
      }
    };
    let hiddenWaterApplied = false;
    async function applyHiddenWater() {
      hiddenWaterApplied = true;
      mask.fillStyle = "#000";
      for (const feature of hiddenSurfaceWater) {
        if (performance.now() - sliceStart >= SLICE_MS) await pause();
        mask.beginPath();
        drawMaskWater(feature);
        mask.fill();
      }
    }
    for (const { feature, fillColor, alpha = 1, stroke, oceanSurface, inlandWater: lake, lakeView, shoreAnchor } of entries) {
      if (completed === landCount) physical();
      if (performance.now() - sliceStart >= SLICE_MS) await pause();
      completed++;
      if (!(alpha > 0)) continue;
      // Basins have precedence over broad marine regions in the coverage map.
      if (lake && mask && !hiddenWaterApplied) await applyHiddenWater();
      if (mask) mask.fillStyle = lake ? "#0f0" : "#000";
      context.globalAlpha = alpha;
      const geometry = lake ? detailedLakeFeature(feature, lakeView, zoom, shoreAnchor) : feature;
      // Both canvases consume exactly the same clipped water path, including
      // lakes and painted seas which are opaque on the political texture.
      const shared = mask && typeof Path2D === "function" ? new Path2D() : null;
      if (shared) path.context(shared);
      else context.beginPath();
      if (view || oceanSurface) polygonPath(geometry);
      else path(geometry);
      if (shared) path.context(context);
      context.fillStyle = fillColor;
      // Unpainted marine polygons cut through land to reveal live bathymetry.
      if (depth && oceanSurface && !lake) context.globalCompositeOperation = "destination-out";
      if (shared) {
        context.fill(shared);
        mask.fill(shared);
      } else {
        context.fill();
        if (mask) {
          mask.beginPath();
          drawMaskWater(geometry);
          mask.fill();
        }
      }
      if (depth && oceanSurface && !lake) context.globalCompositeOperation = "source-over";
      if (stroke === true) {
        context.strokeStyle = fillColor;
        if (shared) context.stroke(shared);
        else context.stroke();
      }
    }
    if (landCount === entries.length) physical();
    if (mask) {
      if (!hiddenWaterApplied) await applyHiddenWater();
      signal?.throwIfAborted();
      onSurfaceMask(mask.canvas, { inlandWater });
      mask.canvas.width = mask.canvas.height = 0;
      mask = null;
      pageResourceBudget.release(resource);
    }
    for (const { geometry, color, width: lineWidth, alpha = 1, minZoom = 0, maxZoom = Infinity, dash, coastline } of strokes) {
      if (coastline && detailedShore) continue;
      if (alpha > 0 && lineWidth > 0 && zoom >= minZoom && zoom < maxZoom) {
        context.globalAlpha = riverSurface && coastline ? alpha * .12 : alpha;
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
  } finally {
    if (mask) mask.canvas.width = mask.canvas.height = 0;
    if (resource) pageResourceBudget.release(resource);
  }
}
