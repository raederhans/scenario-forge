import assert from "node:assert/strict";
import test from "node:test";
import { createBrushInteractionSessionOwner, createBrushWaterPreview } from "../js/core/renderer/brush_interaction_session_owner.js";

function stroke({ preview = true, waterAt = -1, previewWater, resolveLand, currentTool = "fill", overrides = {} } = {}) {
  let session;
  const renders = [], history = [], refreshes = [];
  const state = { brushModeEnabled: true, currentTool, visualOverrides: { ...overrides }, waterRegionOverrides: {} };
  const noop = () => {};
  const owner = createBrushInteractionSessionOwner(state, {
    getBrushSession: () => session, setBrushSession: value => { session = value; },
    getContext: () => ({}), nowMs: () => 0,
    getStrategicOverlayRuntimeOwner: () => ({ hasSpecialZoneMembershipDragSession: () => false }),
    isBrushNavigationModifier: () => false, handlePhysicalIntensityPointerDown: noop, handlePhysicalIntensityPointerMove: noop,
    getHitFromEvent: ({ clientX }) => ({ id: String(clientX), targetType: clientX === waterAt ? "water" : "land" }),
    resolveBrushLandIds: resolveLand || (hit => [hit.id]),
    getBrushLandColor: () => "#abcdef",
    getBrushWaterColor: () => "#ff0000",
    refreshResolvedColorsForFeatures: (ids, opts) => refreshes.push({ ids, ...opts }),
    hasLandPreview: () => preview, previewWater,
    requestInteractionRender: reason => renders.push(reason),
    requestRendererRender: (reason, options) => renders.push([reason, options.flush]),
    captureHistoryState: ({ featureIds, waterRegionIds }) => ({
      featureIds, waterRegionIds,
      visualOverrides: Object.fromEntries(featureIds.map(id => [id, state.visualOverrides[id] ?? null])),
      waterRegionOverrides: Object.fromEntries(waterRegionIds.map(id => [id, state.waterRegionOverrides[id] ?? null])),
    }),
    pushHistoryEntry: entry => history.push(entry),
    cancelBrushPatchPreview: noop, refreshColorState: noop, noteRenderAction: noop,
    suppressNextClick: noop, refreshSidebarAfterPaint: noop, addRecentColor: noop, markDirty: noop,
  });
  const pointer = { pointerType: "mouse", pointerId: 1, buttons: 1, clientX: 0, clientY: 0 };
  owner.handleBrushPointerDown(pointer);
  owner.handleBrushPointerMove({ ...pointer, clientX: 8, getCoalescedEvents: () => [{ ...pointer, clientX: 4 }] });
  return { renders, history, state, refreshes,
    move: clientX => owner.handleBrushPointerMove({ ...pointer, clientX }),
    end: type => owner.handleBrushPointerEnd({ ...pointer, type }) };
}

test("a covered land stroke commits one render and one history entry on release", () => {
  const { renders, history, end } = stroke();
  assert.deepEqual(renders, []);
  end("pointerup");
  end("lostpointercapture");
  assert.deepEqual(renders, [["brush-stroke", true]]);
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].after.featureIds, ["0", "4", "8"]);
});

test("an uncovered stroke or a water sample between land hits requests a full preview", () => {
  assert.deepEqual(stroke({ preview: false }).renders, ["brush-preview"]);
  const { renders, history, state, end } = stroke({ waterAt: 4 });
  assert.deepEqual(renders, ["brush-preview"]);
  assert.equal(state.waterRegionOverrides[4], "#ff0000");
  end("pointercancel");
  end("pointerup");
  assert.deepEqual(state.waterRegionOverrides, {});
  assert.deepEqual(history, []);
  assert.deepEqual(renders, ["brush-preview", ["brush-cancel", true]]);
});

test("a mixed stroke only skips the scene draw when both previews cover the event", () => {
  const seen = [];
  const previewWater = ids => { seen.push([...ids]); return true; };
  const h = stroke({ waterAt: 4, previewWater });
  assert.deepEqual(h.renders, []);
  assert.deepEqual(seen, [["4"]]);
  h.end("pointerup");
  assert.deepEqual(h.renders, [["brush-stroke", true]]);
  assert.equal(h.history.length, 1);
  assert.equal(h.history[0].after.waterRegionOverrides["4"], "#ff0000");
  assert.deepEqual(stroke({ waterAt: 4, previewWater, preview: false }).renders, ["brush-preview"]);
});

test("cached water paths share a temporary surface and are cleared on a miss or a changed camera", () => {
  const painted = [];
  const context = {
    canvas: { width: 200, height: 90 },
    save() {}, restore() {}, setTransform() {},
    clearRect(...args) { painted.push(args); },
    fill(path) { painted.push([path.id, this.fillStyle]); },
  };
  let key = "origin";
  const preview = createBrushWaterPreview({
    getContext: () => context, getFrameKey: () => key, applyTransform() {},
    getFill: id => id === "missing" ? null : { path: { id }, color: "#abcdef" },
  });
  assert.equal(preview.paint(["a"]), true);
  assert.equal(preview.paint(["b"]), true);
  preview.clearIfStale();
  assert.deepEqual(painted, [["a", "#abcdef"], ["b", "#abcdef"]]);
  key = "moved";
  preview.clearIfStale();
  assert.deepEqual(painted.at(-1), [0, 0, 200, 90]);
  assert.equal(preview.paint(["c"]), true);
  assert.equal(preview.paint(["d", "missing"]), false);
  assert.deepEqual(painted.slice(3), [["c", "#abcdef"], [0, 0, 200, 90]]);
  key = "";
  assert.equal(preview.paint(["e"]), false);
  preview.clear();
  assert.equal(painted.length, 5);
});

test("one color refresh per event keeps every land hit and one undo snapshot across the stroke", () => {
  const h = stroke({ overrides: { 4: "#112233" } });
  assert.deepEqual(h.refreshes.map(r => r.ids), [["0", "4", "8"]]);
  assert.equal(h.refreshes[0].coalescePatchPreview, false);
  assert.equal(h.state.visualOverrides[4], "#abcdef");
  h.move(16);
  h.move(0);
  assert.deepEqual(h.refreshes.map(r => r.ids), [["0", "4", "8"], ["12", "16"]]);
  assert.equal(h.refreshes[1].coalescePatchPreview, true);
  h.end("pointerup");
  assert.equal(h.history.length, 1);
  assert.deepEqual(h.history[0].before.visualOverrides, { 0: null, 4: "#112233", 8: null, 12: null, 16: null });
  assert.deepEqual(h.history[0].after.visualOverrides, h.state.visualOverrides);
});

test("overlapping groups and water in one eraser event roll back without duplicating land", () => {
  const overrides = { a: "#abcdef", b: "#fedcba", c: "#445566" };
  const h = stroke({ waterAt: 4, currentTool: "eraser", overrides,
    resolveLand: hit => hit.id === "0" ? ["a", "b"] : ["b", "c"] });
  assert.deepEqual(h.state.visualOverrides, {});
  assert.deepEqual(h.refreshes.map(r => r.ids), [["a", "b", "c"]]);
  assert.equal(h.refreshes[0].inputLabel, "brush-erase-feature-color");
  assert.equal(h.state.selectedWaterRegionId, "4");
  h.end("pointercancel");
  assert.deepEqual(h.state.visualOverrides, overrides);
  assert.deepEqual(h.history, []);
});

test("a fast move keeps all 64 bounded samples in order and publishes them together", () => {
  const h = stroke();
  h.move(264);
  assert.equal(h.refreshes.length, 2);
  assert.deepEqual(h.refreshes[1].ids, Array.from({ length: 64 }, (_, i) => String(12 + i * 4)));
  h.end("pointerup");
  assert.equal(h.history.length, 1);
  assert.equal(Object.keys(h.history[0].after.visualOverrides).length, 67);
  assert.equal(h.history[0].after.visualOverrides[264], "#abcdef");
});

test("brushing over a matching area or erasing untouched land skips rendering and history", () => {
  const overrides = { 0: "#abcdef", 4: "#abcdef", 8: "#abcdef" };
  for (const h of [stroke({ overrides, preview: false }), stroke({ currentTool: "eraser", preview: false })]) {
    h.move(0);
    h.end("pointerup");
    assert.deepEqual(h.refreshes, []);
    assert.deepEqual(h.renders, []);
    assert.deepEqual(h.history, []);
  }
});

test("a brush crossing an already filled country only records the newly painted parcel", () => {
  const ids = Array.from({ length: 10_000 }, (_, i) => "p" + i);
  const overrides = Object.fromEntries(ids.map(id => [id, "#abcdef"]));
  delete overrides.p5000;
  const h = stroke({ overrides, resolveLand: () => ids });
  h.move(0);
  h.end("pointerup");
  assert.deepEqual(h.refreshes.map(r => r.ids), [["p5000"]]);
  assert.equal(h.history.length, 1);
  assert.deepEqual(h.history[0].before.visualOverrides, { p5000: null });
  assert.deepEqual(h.history[0].after.visualOverrides, { p5000: "#abcdef" });
});
