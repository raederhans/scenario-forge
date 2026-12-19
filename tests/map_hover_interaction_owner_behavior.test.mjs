import test from "node:test";
import assert from "node:assert/strict";
import { createMapHoverInteractionOwner } from "../js/core/map_renderer/map_hover_interaction_owner.js";
import { createCityPointsRenderOwner } from "../js/core/renderer/city_points_render_owner.js";

function harness() {
  const state = {
    currentLanguage: "en", renderPhase: "idle", landData: {}, showCityPoints: true,
    zoomTransform: { x: 0, y: 0, k: 1 }, styleConfig: { cityPoints: { opacity: 1 } },
  };
  const svg = {};
  const projection = () => [0, 0];
  const markers = createCityPointsRenderOwner({
    state,
    getters: { getMapSvg: () => svg, getProjection: () => projection },
    helpers: {
      getPointer: event => [event.clientX, event.clientY],
      getCityTooltipText: entry => entry.id,
      getHoverEntryHitPriority: entry => entry.isCapital ? 10 : 0,
      isCityEntryEligibleForLandHit: (entry, hit) => entry?.feature?.properties?.__city_host_feature_id === hit?.id,
    },
  });
  const feature = { type: "Feature", properties: { __city_host_feature_id: "parcel" } };
  markers.cacheVisibleCityHoverEntries([
    { id: "capital", screenPoint: [100, 100], markerSizePx: 10, isCapital: true, feature },
    { id: "town", screenPoint: [110, 100], markerSizePx: 8, feature },
  ]);
  const tooltip = { textContent: "", style: {} };
  const rectStyle = {};
  const scheduled = new Map();
  let nextFrame = 0;
  const clock = {
    requestAnimationFrame(callback) {
      const id = ++nextFrame;
      scheduled.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { scheduled.delete(id); },
  };
  const flush = () => {
    while (scheduled.size) {
      const [id, callback] = scheduled.entries().next().value;
      scheduled.delete(id);
      callback();
    }
  };
  const noop = () => {};
  const hover = createMapHoverInteractionOwner({
    state,
    surfaceHost: {
      getTooltip: () => tooltip,
      getInteractionRect: () => ({ style: (key, value) => { rectStyle[key] = value; } }),
    },
    getters: {
      getGlobal: () => clock,
      nowMs: () => 10,
      getHitFromEvent: () => ({ targetType: "land", id: "parcel" }),
      getFeatureForHit: () => null,
      getHoveredFacilityEntryFromEvent: () => null,
      isFacilityDetailsSurfaceActive: () => false,
      getHoveredCityTooltipEntry: markers.getHoveredCityTooltipEntry,
      canInspectCity: event => !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey),
      getTooltipTextForFeature: () => "",
      getFillTargetPolicy: () => ({}),
      getOverlayProjectionSignature: () => "",
      getSelectedFacilityEntry: () => null,
      shouldBlockUnderlyingSelectionForFacility: () => false,
    },
    effects: {
      updateDevHoverHit: noop, renderHoverOverlay: noop,
      recordInteractionDurationMetric: noop, hidePhysicalIntensityBrushPreview: noop,
    },
    helpers: { getFacilityKey: () => "" },
  });
  return { state, hover, flush, tooltip, rectStyle };
}

test("city hover displays the same city as a click and advertises only its actionable marker", () => {
  const { hover, flush, tooltip, rectStyle, state } = harness();
  hover.scheduleMouseMove({ clientX: 108, clientY: 100 });
  flush();
  assert.equal(tooltip.textContent, "town\nClick the city marker for details");
  assert.equal(rectStyle.cursor, "pointer");
  hover.scheduleMouseMove({ clientX: 90, clientY: 100 });
  flush();
  assert.equal(tooltip.textContent, "capital", "the wider hover-only region does not promise a dossier");
  assert.equal(rectStyle.cursor, null);
  state.currentLanguage = "zh";
  hover.scheduleMouseMove({ clientX: 108, clientY: 100 });
  flush();
  assert.equal(tooltip.textContent, "", "the old language view is stale until repaint");
});

test("coalesced map hover retains multi-selection and editing modifiers", () => {
  const { hover, flush, tooltip, rectStyle } = harness();
  for (const key of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) {
    hover.scheduleMouseMove({ clientX: 108, clientY: 100, [key]: true });
    flush();
    assert.equal(tooltip.textContent, "capital", key);
    assert.equal(rectStyle.cursor, null);
  }
});
