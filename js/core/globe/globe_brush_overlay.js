import { createGlobePolygonPath } from "./globe_culling.js";
import { bounds as ringBounds } from "./globe_picking.js";

const DEG = 180 / Math.PI;

// A single Baltic Sea polygon can have thousands of island holes. Reject
// distant rings before spherical clipping, even when the whole sea is on screen.
function localWater(masks, features) {
  if (!masks.length) return [];
  const [[w, s], [e, n]] = globalThis.d3.geoBounds({ type: "FeatureCollection", features });
  function touches(ring) {
    const box = ringBounds(ring, globalThis.d3);
    if (!box) return true;
    if (box.north < s || box.south > n) return false;
    if (box.west > box.east && w > e) return true;
    if (box.west > box.east || w > e) return box.west <= e || box.east >= w;
    return box.west <= e && box.east >= w;
  }
  const result = [];
  for (const mask of masks) {
    if (!touches(mask.coordinates[0])) continue;
    result.push({ type: "Polygon", coordinates: mask.coordinates.filter(touches) });
  }
  return result;
}

// A stroke may outlive its pointer gesture while the new world texture is
// baking. The caller supplies the complete set of outstanding parcel colors.
export function createGlobeBrushOverlay(canvas) {
  const layer = canvas.ownerDocument.createElement("canvas");
  layer.className = "globe-annotations globe-brush-overlay";
  layer.setAttribute("aria-hidden", "true");
  layer.hidden = true;
  layer.width = layer.height = 0;
  canvas.after(layer);
  const ctx = layer.getContext("2d");
  let source, water = [], disposed = false;
  const features = new Map();

  function clear() {
    layer.hidden = true;
    if (layer.width) layer.width = layer.height = 0;
    features.clear();
    source = null;
    water = [];
  }

  function draw(scene, picker, colors) {
    if (disposed || !ctx) return;
    if (!scene || !picker || !colors?.size || !canvas.width || !canvas.height) return clear();
    if (source !== picker || colors.size !== features.size || [...features.keys()].some(id => !colors.has(id))) {
      source = picker;
      features.clear();
      for (const id of colors.keys()) {
        const feature = picker.byId.get(id);
        if (feature) features.set(id, feature);
      }
      if (!features.size) return clear();
      water = localWater(picker.waterMasks(new Set(features.keys())), [...features.values()]);
    }
    const { width, height, radius, matrix } = scene;
    if (layer.width !== canvas.width || layer.height !== canvas.height) {
      layer.width = canvas.width;
      layer.height = canvas.height;
    }
    layer.hidden = false;
    ctx.setTransform(layer.width / width, 0, 0, layer.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const d3 = globalThis.d3;
    const projection = d3.geoOrthographic()
      .rotate([-Math.atan2(-matrix[2], matrix[0]) * DEG, -Math.atan2(matrix[7], matrix[4]) * DEG, 0])
      .scale(radius).translate([width / 2, height / 2]).precision(.2);
    const drawPolygon = createGlobePolygonPath(d3.geoPath(projection, ctx), scene, width);
    ctx.lineJoin = "round";
    ctx.lineWidth = .7;
    ctx.strokeStyle = "rgba(15, 28, 43, .38)";
    for (const [id, feature] of features) {
      ctx.beginPath();
      drawPolygon(feature);
      ctx.fillStyle = colors.get(id);
      ctx.fill();
      ctx.stroke();
    }
    if (water.length) {
      ctx.beginPath();
      for (const mask of water) drawPolygon(mask);
      ctx.globalCompositeOperation = "destination-out";
      ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clear();
    layer.remove();
  }

  return { draw, dispose, get bytes() { return layer.width * layer.height * 4; } };
}
