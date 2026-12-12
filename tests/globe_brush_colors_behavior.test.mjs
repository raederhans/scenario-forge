import assert from "node:assert/strict";
import test from "node:test";
import { getGlobeParcelColor } from "../js/core/globe/globe_brush_colors.js";
import { state } from "../js/core/state.js";
import { applyFeaturePaintState } from "../js/core/state/color_state.js";

const entry = (id, code, fields = {}) => ({
  id, feature: { type: "Feature", properties: { id, cntr_code: code } },
  selectable: true, landFallback: "#f0f0f0", ...fields,
});

function setProjectState(t, fields) {
  const previous = Object.fromEntries(Object.keys(fields).map(key => [key, state[key]]));
  Object.assign(state, fields);
  t.after(() => Object.assign(state, previous));
}

test("sampling follows live project paint through consecutive strokes and history restores", t => {
  const parcel = Object.freeze(entry("berlin", "DE", { paintGroupCode: "GER", fillColor: "#904730" }));
  setProjectState(t, {
    mapSemanticMode: "political",
    visualOverrides: {},
    sovereignBaseColors: { GER: "#806244", DE: "#30a57e" },
    colors: { berlin: "#bb9977" },
  });
  assert.equal(getGlobeParcelColor(parcel), "#806244");
  applyFeaturePaintState(state, [parcel.id], "#b23f80");
  assert.equal(getGlobeParcelColor(parcel), "#b23f80");
  applyFeaturePaintState(state, [parcel.id], "#f4b12e");
  assert.equal(getGlobeParcelColor(parcel), "#f4b12e");
  assert.equal(getGlobeParcelColor(parcel, { reset: true }), "#806244");
  state.visualOverrides = { berlin: "#b23f80" };
  assert.equal(getGlobeParcelColor(parcel), "#b23f80");
  applyFeaturePaintState(state, [parcel.id], null, { remove: true });
  state.sovereignBaseColors.GER = "#805040";
  assert.equal(getGlobeParcelColor(parcel), "#805040");
  assert.equal(parcel.fillColor, "#904730");
});

test("eraser resolves the original scenario assignment without changing the current paint", t => {
  const parcel = entry("berlin", "DE");
  const visualOverrides = Object.freeze({ berlin: "#b23f80" });
  setProjectState(t, {
    activeScenarioId: "example", mapSemanticMode: "political", visualOverrides,
    scenarioBaselineOwnersByFeatureId: Object.freeze({ berlin: "GER" }),
    sovereignBaseColors: Object.freeze({ GER: "#806244", DE: "#30a57e" }),
  });
  assert.equal(getGlobeParcelColor(parcel, { reset: true }), "#806244");
  assert.equal(getGlobeParcelColor(parcel), "#b23f80");
  assert.equal(state.visualOverrides, visualOverrides);
});

test("blank maps restore assigned country colors and ownerless neutral land", t => {
  const own = entry("owned", "DE", { fillColor: "#ffffff", paintGroupCode: "GER" });
  const neutral = entry("neutral", "DE", { fillColor: "#ffffff", paintGroupCode: "" });
  setProjectState(t, {
    mapSemanticMode: "blank",
    visualOverrides: { owned: "#ffffff", neutral: "#ffffff" },
    sovereignBaseColors: { GER: "#666", DE: "#883388" },
  });
  assert.equal(getGlobeParcelColor(own, { reset: true }), "#666666");
  assert.equal(getGlobeParcelColor(neutral, { reset: true }), "#d7d3c7");
  assert.equal(getGlobeParcelColor(neutral), "#ffffff");
});

test("invalid colors use the land fallback and nonselectable entries cannot be sampled", t => {
  const land = entry("ownerless", "", { landFallback: "#c0d5c5", fillColor: "#628992", paintGroupCode: "" });
  setProjectState(t, {
    mapSemanticMode: "political", visualOverrides: Object.create({ ownerless: "#f00000" }),
    sovereignBaseColors: {},
  });
  assert.equal(getGlobeParcelColor(land), "#c0d5c5");
  assert.equal(getGlobeParcelColor({ ...land, selectable: false }), null);
  assert.equal(getGlobeParcelColor(null), null);
});
