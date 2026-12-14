import assert from "node:assert/strict";
import test from "node:test";
import { createBrushInteractionSessionOwner } from "../js/core/renderer/brush_interaction_session_owner.js";

function stroke({ preview = true, waterAt = -1 } = {}) {
  let session;
  const renders = [], history = [];
  const state = { brushModeEnabled: true, currentTool: "fill", waterRegionOverrides: {} };
  const noop = () => {};
  const owner = createBrushInteractionSessionOwner(state, {
    getBrushSession: () => session, setBrushSession: value => { session = value; },
    getContext: () => ({}), nowMs: () => 0,
    getStrategicOverlayRuntimeOwner: () => ({ hasSpecialZoneMembershipDragSession: () => false }),
    isBrushNavigationModifier: () => false, handlePhysicalIntensityPointerDown: noop, handlePhysicalIntensityPointerMove: noop,
    getHitFromEvent: ({ clientX }) => ({ id: String(clientX), water: clientX === waterAt }),
    applyBrushHit({ id, water }) {
      const affected = water ? session.affectedWaterRegionIds : session.affectedFeatureIds;
      if (affected.has(id)) return false;
      affected.add(id);
      if (water) {
        session.before.waterRegionOverrides = { [id]: null };
        state.waterRegionOverrides[id] = "#ff0000";
      }
      session.changed = true;
      return true;
    },
    hasLandPreview: () => preview,
    requestInteractionRender: reason => renders.push(reason),
    requestRendererRender: (reason, options) => renders.push([reason, options.flush]),
    captureHistoryState: ids => ids, pushHistoryEntry: entry => history.push(entry),
    cancelBrushPatchPreview: noop, refreshColorState: noop, noteRenderAction: noop,
    suppressNextClick: noop, refreshSidebarAfterPaint: noop, addRecentColor: noop, markDirty: noop,
  });
  const pointer = { pointerType: "mouse", pointerId: 1, buttons: 1, clientX: 0, clientY: 0 };
  owner.handleBrushPointerDown(pointer);
  owner.handleBrushPointerMove({ ...pointer, clientX: 8, getCoalescedEvents: () => [{ ...pointer, clientX: 4 }] });
  return { renders, history, state, end: type => owner.handleBrushPointerEnd({ ...pointer, type }) };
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
