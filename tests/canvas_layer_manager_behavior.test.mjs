import assert from "node:assert/strict";
import test from "node:test";
import { resizeCanvasLayers, shouldClearStaleCanvasOverlay } from "../js/core/map_renderer/canvas_layer_manager.js";

test("shouldClearStaleCanvasOverlay clears on transform, phase, or deferred exact drift", () => {
  assert.equal(shouldClearStaleCanvasOverlay({ overlayTransformSignature: "" }), false);
  assert.equal(shouldClearStaleCanvasOverlay({
    overlayTransformSignature: "x:0;y:0;k:1",
    currentTransformSignature: "x:0;y:0;k:1",
    renderPhase: "idle",
    idleRenderPhase: "idle",
  }), false);
  assert.equal(shouldClearStaleCanvasOverlay({
    overlayTransformSignature: "x:0;y:0;k:1",
    currentTransformSignature: "x:10;y:0;k:1",
    renderPhase: "idle",
    idleRenderPhase: "idle",
  }), true);
  assert.equal(shouldClearStaleCanvasOverlay({
    overlayTransformSignature: "x:0;y:0;k:1",
    currentTransformSignature: "x:0;y:0;k:1",
    renderPhase: "interacting",
    idleRenderPhase: "idle",
  }), true);
  assert.equal(shouldClearStaleCanvasOverlay({
    overlayTransformSignature: "x:0;y:0;k:1",
    currentTransformSignature: "x:0;y:0;k:1",
    renderPhase: "idle",
    idleRenderPhase: "idle",
    deferExactAfterSettle: true,
  }), true);
});

test("DPR transitions preserve the scene and paint, then release the temporary backing surface", () => {
  const draws = [];
  const temp = { getContext: () => ({ drawImage: canvas => draws.push(canvas) }) };
  const composite = {
    width: 200, height: 100, style: {}, ownerDocument: { createElement: () => temp },
    getContext: () => ({ drawImage: (canvas, x, y, w, h) => draws.push([canvas.width, canvas.height, w, h]) }),
  };
  const patch = { width: 200, height: 100, style: {} };
  const layers = { composite: { canvas: composite }, politicalPatch: { canvas: patch } };
  const resize = dpr => resizeCanvasLayers(layers, { width: 200, height: 100, dpr, preserveComposite: true });
  resize(1.5);
  assert.deepEqual(draws, [composite, patch, [200, 100, 300, 150]]);
  assert.equal(temp.width, 0);
  assert.equal(temp.height, 0);
  temp.getContext = () => null;
  resize(1);
  assert.equal(composite.width, 200);
  assert.equal(draws.length, 3);
  assert.equal(temp.width, 0);
  temp.getContext = () => ({ drawImage() { throw new Error("lost context"); } });
  assert.throws(() => resize(2), /lost context/);
  assert.equal(temp.height, 0);
});
