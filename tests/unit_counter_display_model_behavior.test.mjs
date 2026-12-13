import assert from "node:assert/strict";
import test from "node:test";
import {
  createUnitCounterDisplayModel,
  DEFAULT_MILSTD_SIDC,
  getUnitCounterEffectiveSidc,
  getUnitCounterSlotOffset,
  unitCounterFootprint,
  unitCounterCaption,
} from "../js/core/renderer/unit_counter_display_model.js";

function createModel(runtimeState = {}) {
  return createUnitCounterDisplayModel(runtimeState, {
    canonicalCountryCode: (value) => String(value || "").trim().toUpperCase(),
    getScenarioCountryDisplayName: (entry, fallback) => entry?.name || fallback,
    ColorManager: { getPoliticalFallbackColor: () => "#123456" },
    t: (value) => value,
    getOperationalLineById: (id) => runtimeState.operationalLines?.find((line) => line.id === id),
    getLineMidpointFromCoordinates: (points) => points[1],
    clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  });
}

function mockMilSymbol(t, render) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "ms");
  Object.defineProperty(globalThis, "ms", { configurable: true, writable: true, value: {
    Symbol: class { constructor(sidc, options) { this.asSVG = () => render(sidc, options); } },
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, "ms", previous) : delete globalThis.ms);
}

test("unit symbols accept full SIDC and aliases with preset and unknown fallbacks", () => {
  const fullSidc = "123456789012345678901234567890";
  assert.equal(getUnitCounterEffectiveSidc({ sidc: ` ${fullSidc} ` }), fullSidc);
  assert.equal(getUnitCounterEffectiveSidc({ symbolCode: " arm " }), "130310001712110000000000000000");
  assert.equal(getUnitCounterEffectiveSidc({ sidc: "unknown", symbolCode: "ARM" }), DEFAULT_MILSTD_SIDC);
  assert.equal(getUnitCounterEffectiveSidc({}), DEFAULT_MILSTD_SIDC);
});

test("manual artwork uses the short code for its branch and respects custom unit text", () => {
  const model = createModel();
  const card = (presetId, unitType) => model.getUnitCounterCardModel({ presetId, unitType, renderer: "game" });
  assert.equal(card("mountain", "MOUNTAIN").shortCode, "MTN");
  assert.equal(card("destroyer", "DESTROYER").shortCode, "DD");
  assert.equal(card("mountain", "  IX ").shortCode, "IX");
  const custom = { presetId: "mountain", unitType: "MOUNTAIN", renderer: "game" };
  assert.equal(model.getUnitCounterCardModel({ ...custom, symbolCode: "IX" }).shortCode, "IX");
  assert.equal(model.getUnitCounterCardModel({ ...custom, sidc: "山1" }).shortCode, "山1");
  assert.equal(model.getUnitCounterCardModel({ ...custom, sidc: DEFAULT_MILSTD_SIDC }).shortCode, "MTN");
});

test("military symbol URIs escape SVG", (t) => {
  mockMilSymbol(t, () => '<svg id="unit">&</svg>');
  const model = createModel();
  const first = model.getUnitCounterCardModel({ renderer: "milstd", sidc: "ARM", size: "small" });
  assert.equal(first.symbolUri, `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg id="unit">&</svg>')}`);
});

test("stack slots center a partial last row", () => {
  assert.deepEqual(getUnitCounterSlotOffset(4, 5, { width: 100, height: 50 }), [38, 21]);
});

test("mixed-size manual stacks reserve the printed title and keep their slots when selection changes", () => {
  const anchor = { lon: 12, lat: 50 };
  const state = { unitCounters: [
    { id: "a", anchor, label: "一个很长很长的测试兵牌名称", subLabel: "独立标记", size: "large" },
    { id: "b", anchor, label: "2", size: "small" }, { id: "c", anchor, size: "medium" },
  ], zoomTransform: { k: 6.2 }, unitCounterEditor: {} };
  const model = createModel(state);
  const first = model.getUnitCounterRenderEntries()[0].slotMetrics;
  state.unitCounterEditor.selectedId = "a";
  assert.deepEqual(model.getUnitCounterRenderEntries()[0].slotMetrics, first);
  state.zoomTransform.k = 14;
  const rows = model.getUnitCounterRenderEntries();
  const { width, height, captionHeight } = unitCounterFootprint(state.unitCounters[0], 3, 14, true);
  assert.equal(captionHeight, 32);
  assert.equal(unitCounterCaption(state.unitCounters[0].label, 3), "一个很长很长的测试…");
  assert.ok(width > first.width && height > first.height);
  const slots = rows.map(row => getUnitCounterSlotOffset(row.slotIndex, row.stackCount, row.slotMetrics));
  assert.ok(slots[1][0] - slots[0][0] > width);
  assert.ok(slots[2][1] - slots[0][1] > height);
  state.annotationView = { showUnitLabels: false };
  assert.deepEqual(model.getUnitCounterRenderEntries()[0].slotMetrics, first);
});
