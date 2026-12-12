import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createGlobeBrushOverlay } from "../js/core/globe/globe_brush_overlay.js";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { createGlobePicker } from "../js/core/globe/globe_picking.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const box = (x, y, r) => [[x-r, y-r], [x-r, y+r], [x+r, y+r], [x+r, y-r], [x-r, y-r]];
const parcel = (id, ...coordinates) => ({ id, feature: { type: "Feature", geometry: { type: "Polygon", coordinates } } });
function scene(lon = 0, lat = 0, radius = 240) {
  const camera = createGlobeCamera([lon, 0]);
  camera.nudge(0, lat);
  return { width: 600, height: 500, radius, matrix: camera.writeMatrix(new Float32Array(9)) };
}

// Record the projected paths sent to the canvas, including the cutouts. Test
// points below lie well inside polygons, away from antialiasing and strokes.
function setup(t) {
  const previous = globalThis.d3;
  globalThis.d3 = d3;
  t.after(() => { globalThis.d3 = previous; });
  const fills = [];
  let rings;
  const context = {
    globalCompositeOperation: "source-over",
    setTransform(...args) { this.transform = args; },
    clearRect() { fills.length = 0; },
    beginPath() { rings = []; },
    moveTo(x, y) { rings.push([[x, y]]); },
    lineTo(x, y) { rings.at(-1).push([x, y]); },
    closePath() {},
    fill() { fills.push({ rings, color: this.globalCompositeOperation === "destination-out" ? null : this.fillStyle }); },
    stroke() {},
  };
  const layer = { getContext: () => context, setAttribute() {}, remove() { this.removed = true; } };
  const canvas = { ownerDocument: { createElement: () => layer }, width: 1200, height: 1000, after() {} };
  const overlay = createGlobeBrushOverlay(canvas);
  function at(x, y) {
    if (layer.hidden) return null;
    let color = null;
    for (const fill of fills) {
      const hits = fill.rings.filter(ring => d3.polygonContains(ring, [x, y]));
      if (hits.length % 2) color = fill.color;
    }
    return color;
  }
  return { overlay, at, layer, fills, context, canvas };
}

test("pending colors track the camera and edited IDs, including replacements, rebakes and cancellation", t => {
  const { overlay, at, layer, canvas, context } = setup(t);
  const picker = createGlobePicker({ entries: [
    parcel("a", box(0, 0, 6)), parcel("b", box(30, 0, 6)), parcel("c", box(160, 0, 7)),
  ] });
  const colors = new Map([["a", "#aabbcc"], ["b", "#ee0000"]]);
  assert.equal(overlay.bytes, 0);
  overlay.draw(scene(), picker, colors);
  assert.deepEqual(context.transform, [2, 0, 0, 2, 0, 0]);
  assert.equal(overlay.bytes, 1200 * 1000 * 4);
  assert.equal(at(300, 250), "#aabbcc");
  assert.equal(at(420, 250), "#ee0000");
  colors.set("a", "#443322");
  colors.delete("b");
  colors.set("c", "#aaffdd");
  canvas.width = 600;
  overlay.draw(scene(), picker, colors);
  assert.equal(overlay.bytes, 600 * 1000 * 4);
  assert.equal(at(300, 250), "#443322");
  assert.equal(at(420, 250), null);
  assert.equal(at(382, 250), null); // Far hemisphere.
  overlay.draw(scene(160, 0, 800), picker, colors);
  assert.equal(at(300, 250), "#aaffdd");
  assert.equal(at(380, 250), "#aaffdd");
  const next = createGlobePicker({ entries: [parcel("a", box(160, 0, 6)), parcel("c", box(30, 0, 6))] });
  overlay.draw(scene(160), next, colors);
  assert.equal(at(300, 250), "#443322");
  overlay.draw(scene(), next, new Map());
  assert.equal(at(300, 250), null);
  assert.equal(overlay.bytes, 0);
  overlay.draw(scene(), next, colors);
  overlay.dispose();
  assert.equal(layer.removed, true);
  assert.equal(overlay.bytes, 0);
});

test("a local sea cuts through a stroke but preserves islands and culls distant holes", t => {
  const { overlay, at, fills, context } = setup(t);
  const holes = Array.from({ length: 120 }, (_, i) => box(9 + i / 10, 0, .04).reverse());
  const picker = createGlobePicker({ landCount: 1, entries: [
    parcel("a", box(0, 0, 5)), parcel("sea", box(0, 0, 25), box(0, 0, 1).reverse(), ...holes),
  ] });
  overlay.draw(scene(), picker, new Map([["a", "#44aa55"]]));
  assert.equal(at(300, 250), "#44aa55");
  assert.equal(at(310, 250), null);
  assert.equal(fills.at(-1).rings.length, 2);
  assert.equal(context.globalCompositeOperation, "source-over");
});

test("water masking follows both sides of the antimeridian and the camera can cross a pole", t => {
  const { overlay, at } = setup(t);
  const wrap = r => [[180-r, -r], [180-r, r], [-180+r, r], [-180+r, -r], [180-r, -r]];
  const picker = createGlobePicker({ landCount: 2, entries: [
    parcel("coast", wrap(6)), parcel("polar", box(0, 79, 3)), parcel("sea", wrap(2)),
  ] });
  overlay.draw(scene(180), picker, new Map([["coast", "#6688cc"]]));
  assert.equal(at(300, 250), null);
  assert.equal(at(315, 250), "#6688cc");
  assert.equal(at(285, 250), "#6688cc");
  overlay.draw(scene(180, 101), picker, new Map([["polar", "#00eeff"]]));
  assert.equal(at(300, 250), "#00eeff");
});
