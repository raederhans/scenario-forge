import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createStrategicOverlayHelpersOwner } from "../js/core/renderer/strategic_overlay_helpers.js";
import { forceSymbolModel, formationNumber, paintForceSymbol } from "../js/core/renderer/force_symbols.js";
import { createUnitCounterDisplayModel, getUnitCounterSlotOffset, getUnitCounterNodeTransform,
  compareUnitCounterRenderOrder } from "../js/core/renderer/unit_counter_display_model.js";
import { getUnitCounterIconPathById, getUnitCounterPresetById, UNIT_COUNTER_PRESETS } from "../js/core/unit_counter_presets.js";
import { bindUnitCounterSidebarEvents } from "../js/ui/sidebar/strategic_overlay/unit_counter_bind_events_helper.js";
import { DIVISION_PRESETS } from "../js/core/divisions/model.js";
import { createOperationGraphicsEditorRenderOwner } from "../js/core/renderer/operation_graphics_editor_render_owner.js";
import { getOperationGraphicLabelAnchor, getOperationGraphicPreset, getOperationalLinePreset } from "../js/core/renderer/operation_graphic_geometry.js";

class SvgNode {
  constructor(tagName, ownerDocument) {
    Object.assign(this, { tagName, ownerDocument, namespaceURI: "http://www.w3.org/2000/svg", parentNode: null, children: [], attributes: new Map() });
    const styles = new Map();
    this.style = { setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key) };
  }
  set textContent(value) {
    for (const child of [...this.children]) this.removeChild(child);
    this.text = value;
  }
  removeAttribute(key) { this.attributes.delete(key); }
  replaceChildren() { this.textContent = ""; }
  addEventListener() {}
  removeEventListener() {}
  get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] || null; }
  compareDocumentPosition(other) {
    if (other === this) return 0;
    if (other.parentNode !== this.parentNode) return 1;
    return this.parentNode.children.indexOf(this) < this.parentNode.children.indexOf(other) ? 4 : 2;
  }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, next) {
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = next ? this.children.indexOf(next) : this.children.length;
    this.children.splice(index, 0, child); child.parentNode = this; return child;
  }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  querySelectorAll(selector) {
    const [tag, cls] = selector.split(".");
    return this.children.flatMap((child) => [
      ...(child.tagName === tag && (!cls || child.getAttribute("class")?.split(" ").includes(cls)) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function renderLabels(t) {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL("../vendor/d3.v7.min.js", import.meta.url), "utf8"), context);
  const previous = Object.getOwnPropertyDescriptor(globalThis, "d3");
  Object.defineProperty(globalThis, "d3", { configurable: true, value: context.d3 });
  t.after(() => previous ? Object.defineProperty(globalThis, "d3", previous) : delete globalThis.d3);
  const document = { createElementNS: (_ns, tag) => new SvgNode(tag, document) };
  const lines = new SvgNode("g", document);
  const graphics = new SvgNode("g", document);
  const line = { id: "a b", points: [[30, 0], [0, 0]], label: "East", labelSize: 14, labelOnPath: true };
  const uLine = { ...line, id: 'a"b', points: [[2, 0], [8, 10], [0, 10], [6, 0]] };
  const state = {
    operationalLines: [line, uLine],
    operationGraphics: [line],
  };
  const owner = createStrategicOverlayHelpersOwner({
    state,
    groupGetters: {
      getOperationalLinesGroup: () => context.d3.select(lines),
      getOperationGraphicsGroup: () => context.d3.select(graphics),
    },
    helpers: {
      ensureOperationalLineEditorState() {},
      getOperationalLinePreset: () => ({ width: 2, curved: false }),
      getOperationGraphicPreset: () => ({ width: 2, curved: false }),
      projectOperationSegments: points => [points],
      getOperationGraphicLabelAnchor,
    },
  });
  owner.renderOperationalLinesOverlay();
  return { lines, graphics, owner, state, uLine };
}

test("mapped designations come from names, never global order, dates or a stale custom alias", () => {
  for (const [name, value] of [
    ["25. Infanterie-Division", "25"], ["第３师", "3"], ["第十二师", "12"], ["第一百一十五师", "115"],
    ["第六十师", "60"], ["第一〇一师", "101"], ["1ère Division de Cavalerie", "1"], ["42ème Division", "42"],
    ["31st Infantry", "31"], ["18ya Strelkovaya Diviziya", "18"], ["No. 08 Division", "08"],
    ["1 Lie/115 Bubing Shi", "115"], ["4 Lie / 129 Bubing Shi", "129"],
    ["Independent 39th Brigade", "39"], ["New 36th Division", "36"], ["Division 10", "10"],
    ["Zhonghua Minguo Lujun Bubing Di 1 Shi", "1"], ["Guomin Gemingjun Bubing Di 170 Shi", "170"],
    ["Xin 5 Juntuán", "5"], ["Dai-79 'So' Shidan", "79"], ["Konoe Dai-4 Shidan", "4"],
    ["1ye Sibirskoye Opolcheniye", "1"], ["4ta. División del Ejército", "4"], ["1ú Cathlán Coisithe", "1"],
    ["División N°1 del Ejército", "1"], ["Divizia 12 Munte", "12"], ["Gebirgsbrigade 10", "10"],
    ["Regimiento de Infantería Nº23 'Copiapó'", "23"], ["Guard (Nr. 28)", "28"],
    ["2tiya Bama Amyodh'a Tatmadaw", "2"], ["4yém. Unité de Défense Territoriale", "4"],
    ["Infanterie de montagne 10", "10"], ["Pasukan Marinir 1", "1"], ["Blindata 1 Brigada", "1"],
    ["Division 1942", ""], ["1936 formation", ""], ["Motorized · #02", ""], ["第十二万师", ""],
    ["Division 19th Century", ""], ["No. 1936", ""], ["Guard 123", ""], ["Sector 4", ""],
  ]) assert.equal(formationNumber(name), value, name);
  const unit = { label: "Divizie 9 Infanterie", labelZh: "第9步兵师", id: "unit_005", presetId: "inf", nationTag: "ROM" };
  const row = { unit, stationCount: 1, units: [unit] };
  assert.equal(forceSymbolModel(row, {}).number, "9");
  unit.label = "Mountain Guard";
  unit.customLabel = true;
  assert.equal(forceSymbolModel(row, {}).number, "");
});

test("each branch has a distinct printed mark and only a real stack uses offset backs", () => {
  const doc = { createElementNS: (_, tag) => new SvgNode(tag, doc) };
  const root = new SvgNode("g", doc);
  const unit = { label: "第12师", nationTag: "GER", presetId: "inf" };
  const state = { sovereignBaseColors: { GER: "#484848", POL: "#cc7799" } };
  const row = { unit, stationCount: 1, units: [unit] };
  const shapes = new Set();
  for (const preset of DIVISION_PRESETS) {
    unit.presetId = preset.id;
    paintForceSymbol(root, forceSymbolModel(row, state));
    const face = root.querySelector("rect.division-face");
    assert.equal(root.querySelector("text.division-ordinal").text, "12");
    assert.equal(root.querySelector("text.division-tag").text, "GER");
    assert.equal(root.querySelector("rect.unit-counter-org-fill"), null);
    shapes.add(root.querySelector("path.division-type").getAttribute("d"));
    paintForceSymbol(root, forceSymbolModel({ ...row, selected: true }, state));
    assert.equal(root.querySelector("rect.division-face"), face);
  }
  assert.equal(shapes.size, DIVISION_PRESETS.length);
  const stack = { ...row, units: [unit, { ...unit, pinned: true }, unit] };
  paintForceSymbol(root, forceSymbolModel(stack, state, false));
  assert.equal(root.querySelectorAll("rect.division-stack-back").length, 2);
  assert.equal(root.querySelector("text.division-tag"), null);
  assert.equal(root.querySelector("text.division-count").text, "×3");
  assert.ok(root.querySelector("path.division-pin"));
  const mixed = { ...stack, units: [unit, unit, { ...unit, nationTag: "POL" }], stationCount: 2, nationTags: ["GER", "POL"] };
  paintForceSymbol(root, forceSymbolModel(mixed, state));
  assert.equal(root.querySelectorAll("rect.division-stack-back").length, 0);
  assert.equal(root.querySelector("text.division-count").text, 3);
  assert.equal(root.querySelector("text.division-sites").text, 2);
  assert.deepEqual(root.querySelectorAll("rect.division-color").map(n => n.getAttribute("fill")), ["#484848", "#cc7799"]);
  paintForceSymbol(root, forceSymbolModel({ ...mixed, compact: true, stationCount: 33, units: Array(167).fill(unit) }, state));
  assert.equal(root.querySelector("text.division-sites"), null);
  assert.equal(root.querySelector("text.division-count").text, 167);
});

test("manual counters keep editable gauges, contrasting custom stock, and transient selection without altering the base", t => {
  const { state, graphics } = renderLabels(t);
  const anchor = { lon: 12, lat: 52 };
  state.sovereignBaseColors = { POL: "#abc" };
  state.unitCounters = [{ id: "a", renderer: "game", label: "Mobile", iconId: "motorized", nationTag: "POL",
    baseFillColor: "#131414", equipmentPct: 0, organizationPct: 50, anchor }];
  state.unitCounterEditor = { selectedId: "a" };
  state.zoomTransform = { k: 6.5 };
  const model = createUnitCounterDisplayModel(state, {
    canonicalCountryCode: tag => tag, getScenarioCountryDisplayName: (_, tag) => tag,
    clamp: (v, min, max) => Math.max(min, Math.min(max, v)), t: key => key,
  });
  const owner = createStrategicOverlayHelpersOwner({
    state, groupGetters: { getUnitCountersGroup: () => globalThis.d3.select(graphics) },
    helpers: { ...model, ensureUnitCounterEditorState() {}, getProjectedPoint: point => point,
      getUnitCounterSlotOffset, compareUnitCounterRenderOrder, getUnitCounterNodeTransform, getUnitCounterIconPath: getUnitCounterIconPathById },
  });
  owner.renderUnitCountersOverlay();
  const face = graphics.querySelector("rect.unit-counter-shell");
  assert.equal(face.getAttribute("fill"), "#131414");
  assert.equal(graphics.querySelector("rect.unit-counter-strip").getAttribute("fill"), "#aabbcc");
  assert.equal(graphics.querySelector("rect.unit-counter-org-fill").getAttribute("width"), "11");
  assert.equal(graphics.querySelector("rect.unit-counter-equip-fill").getAttribute("width"), "0");
  assert.equal(graphics.querySelector("rect.unit-counter-selection").getAttribute("data-strategic-transient"), "");
  assert.equal(graphics.querySelector("text.unit-counter-label").getAttribute("data-strategic-transient"), "");
  state.unitCounterEditor.selectedId = "";
  state.zoomTransform.k = 8;
  owner.renderUnitCountersOverlay();
  assert.equal(graphics.querySelector("rect.unit-counter-shell"), face);
  assert.equal(graphics.querySelector("rect.unit-counter-selection").getAttribute("display"), "none");
  assert.equal(graphics.querySelector("text.unit-counter-label").getAttribute("data-strategic-transient"), null);
  assert.equal(graphics.querySelector("text.unit-counter-label").text, "Mobile");
});

test("operation labels follow readable open paths", t => {
  const { lines } = renderLabels(t);
  assert.equal(lines.children[0].querySelector("path.operation-label-path").getAttribute("d"), "M0,0L30,0");
  assert.equal(lines.children[1].querySelector("path.operation-label-path").getAttribute("d"), "M6,0L0,10L8,10L2,0");
});

test("overlong operation labels fall back to the anchor", t => {
  const { lines, owner, uLine } = renderLabels(t);
  lines.children[1].querySelector("text").getComputedTextLength = () => 100;
  lines.children[1].querySelector("path.operation-label-path").getTotalLength = () => 35;
  uLine.label = "Too long for the path";
  owner.renderOperationalLinesOverlay();
  assert.equal(lines.children[1].querySelector("textPath"), null);
  assert.equal(lines.children[1].querySelector("text").text, uLine.label);
  assert.equal(lines.children[1].querySelector("g.operational-line-label").getAttribute("transform"), "translate(4,1)");
});

test("linked plan labels can be picked in the forces panel and release the map while drawing", t => {
  const { graphics, owner, state } = renderLabels(t);
  state.divisionEditor = { active: true };
  const assertLabel = (interactive) => {
    owner.renderOperationGraphicsOverlay();
    const label = graphics.querySelector("g.operation-graphic-label");
    assert.equal(label.getAttribute("pointer-events"), interactive ? "all" : "none");
    assert.equal(label.getAttribute("cursor"), interactive ? "pointer" : null);
  };
  assertLabel(false);
  state.operationGraphics[0].forcePlan = { nationTag: "GER", unitIds: [] };
  assertLabel(true);
  state.divisionEditor.selectionShape = "lasso";
  assertLabel(false);
  state.divisionEditor.selectionShape = "";
  state.mapPointPicker = { active: true };
  assertLabel(false);
  state.mapPointPicker.active = false;
  assertLabel(true);
  state.divisionEditor.active = false;
  assertLabel(false);
});

test("line and graphic labels keep their screen metrics and reconsider path fit after zoom", t => {
  const { lines, graphics, state, owner } = renderLabels(t);
  owner.renderOperationGraphicsOverlay();
  for (const root of [lines, graphics]) {
    const text = root.querySelector("text");
    text.getComputedTextLength = () => Number(text.getAttribute("font-size")) * 4;
    text.getBBox = () => ({ width: text.getComputedTextLength(), height: Number(text.getAttribute("font-size")) });
    root.querySelector("path.operation-label-path").getTotalLength = () => 30;
  }
  state.operationalLines[0].label = "West";
  for (const zoom of [1, 4]) {
    state.zoomTransform = { k: zoom };
    owner.renderOperationalLinesOverlay();
    owner.renderOperationGraphicsOverlay();
    for (const root of [lines, graphics]) {
      const text = root.querySelector("text");
      assert.equal(Number(text.getAttribute("font-size")) * zoom, 14);
      assert.equal(!!text.querySelector("textPath"), zoom === 4);
      if (zoom === 4) {
        assert.equal(Number(text.getAttribute("dy")) * zoom, 3);
        assert.equal(Number(text.getAttribute("stroke-width")) * zoom, 1);
      }
    }
  }
  state.operationalLines[0].labelOnPath = false;
  for (const zoom of [1, 4]) {
    state.zoomTransform = { k: zoom };
    owner.renderOperationalLinesOverlay();
    owner.renderOperationGraphicsOverlay();
    for (const root of [lines, graphics]) {
      const plate = root.querySelector("rect");
      assert.equal(Number(plate.getAttribute("width")) * zoom, root === lines ? 68 : 66);
      assert.equal(Number(plate.getAttribute("height")) * zoom, 20);
      assert.equal(Number(plate.getAttribute("rx")) * zoom, 2);
      assert.equal(Number(plate.getAttribute("stroke-width")) * zoom, 0.8);
      const label = root.children[0].querySelector(root === lines ? "g.operational-line-label" : "g.operation-graphic-label");
      assert.equal(label.getAttribute("transform"), `translate(15,${-9 / zoom})`);
    }
  }
});

test("formal shapes and drawing previews use the same inline paint, while editor and selection layers stay transient", t => {
  const { lines, graphics, state } = renderLabels(t);
  const { d3 } = globalThis;
  const edit = new SvgNode("g", lines.ownerDocument);
  const projectOperationSegments = points => [points];
  const mapSurface = {
    getOperationGraphicsEditorGroup: () => d3.select(edit),
    getInteractionRect: () => null,
  };
  state.zoomTransform = { k: 2 };
  state.operationGraphicsEditor = { active: true };
  state.operationalLineEditor = { active: false };
  const hooks = {
    ensureOperationalLineEditorState() {}, ensureOperationGraphicsEditorState() {},
    getOperationGraphicById: id => state.operationGraphics.find(graphic => graphic.id === id),
    getOperationalLineById: id => state.operationalLines.find(line => line.id === id),
    getOperationGraphicPreset, getOperationalLinePreset, getOperationGraphicLabelAnchor, projectOperationSegments,
    getProjectedPoint: point => point,
  };
  const editor = createOperationGraphicsEditorRenderOwner(state, { ...hooks, rendererSurfaceHost: mapSurface });
  const owner = createStrategicOverlayHelpersOwner({ state, helpers: hooks, groupGetters: {
    getOperationalLinesGroup: () => d3.select(lines), getOperationGraphicsGroup: () => d3.select(graphics),
  } });
  const readPaint = layer => layer.querySelectorAll("path.strategic-figure-piece").map(node =>
    ["d", "stroke", "fill", "stroke-width", "stroke-dasharray", "opacity"].map(key => node.getAttribute(key)));
  for (const [kind, points] of [["rally", [[10, 10]]], ["retreat", [[40, 0], [0, 0]]], ["attack", [[0, 0], [24, 0], [40, 9]]],
    ["theater", [[0, 0], [50, 0], [50, 50], [0, 50]]]]) {
    const entity = { id: "plan", kind, points, label: "", stroke: "#115544", width: 3, opacity: 0.7 };
    state.operationGraphics = [entity];
    Object.assign(state.operationGraphicsEditor, entity, { selectedId: entity.id });
    editor.renderOperationGraphicsEditorOverlay();
    owner.renderOperationGraphicsOverlay();
    assert.ok(readPaint(edit).length > 1);
    assert.deepEqual(readPaint(edit), readPaint(graphics));
    assert.equal(edit.querySelector("g.strategic-figure").getAttribute("opacity"), "0.7");
    assert.equal(graphics.querySelector("g.strategic-figure").getAttribute("opacity"), "0.7");
    assert.equal(edit.getAttribute("data-strategic-transient"), "");
    const highlight = graphics.querySelector("path.operation-graphic-selection");
    assert.ok(highlight.getAttribute("d"));
    assert.equal(highlight.getAttribute("data-strategic-transient"), "");
    const hit = graphics.querySelector("path.operation-graphic-hit");
    assert.equal(hit.getAttribute("pointer-events"), "none");
    assert.equal(hit.getAttribute("data-strategic-transient"), "");
    state.operationGraphicsEditor.selectedId = "";
    owner.renderOperationGraphicsOverlay();
    assert.equal(highlight.getAttribute("d"), null);
    assert.deepEqual(readPaint(edit), readPaint(graphics));
  }
});

test("choosing another branch keeps the chosen renderer and resolves the selected preset when switching styles", () => {
  const state = { unitCounterEditor: { selectedId: "marker-1", renderer: "game" } };
  const updates = [];
  const control = () => Object.assign(new EventTarget(), { dataset: {} });
  const preset = control(), style = control();
  const change = (target, value) => {
    target.value = value;
    target.dispatchEvent(new Event("change"));
  };
  bindUnitCounterSidebarEvents({
    state,
    elements: { unitCounterPresetSelect: preset, unitCounterRendererSelect: style, unitCounterStatsPresetButtons: [] },
    uiState: {},
    helpers: {
      getUnitCounterPresetMeta: getUnitCounterPresetById,
      unitCounterPresets: UNIT_COUNTER_PRESETS,
      mapRenderer: { updateSelectedUnitCounter(patch) { updates.push(patch); } },
      markDirty() {}, scheduleStrategicOverlayRefresh() {},
    },
  });
  change(preset, "ARM");
  assert.equal(state.unitCounterEditor.renderer, "game");
  assert.equal(updates.at(-1).iconId, "armor");
  assert.equal(updates.at(-1).sidc, "ARM");
  change(style, "milstd");
  assert.equal(updates.at(-1).sidc, getUnitCounterPresetById("arm").baseSidc);
  change(preset, "MOUNTAIN");
  assert.equal(updates.at(-1).renderer, "milstd");
  assert.equal(updates.at(-1).sidc, getUnitCounterPresetById("mountain").baseSidc);
  change(style, "game");
  assert.equal(state.unitCounterEditor.sidc, "MTN");
  assert.equal(updates.at(-1).symbolCode, "MTN");
  change(style, "milstd");
  state.unitCounterEditor.sidc = "123456789012345678901234567890";
  change(style, "game");
  change(style, "milstd");
  assert.equal(state.unitCounterEditor.sidc, "123456789012345678901234567890");
});
