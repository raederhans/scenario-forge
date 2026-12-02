import test from "node:test";
import assert from "node:assert/strict";
import { state } from "../js/core/state.js";
import { FileManager } from "../js/core/file_manager.js";
import { clearHistory, captureHistoryState, pushHistoryEntry, undoHistory } from "../js/core/history_manager.js";
import { getUnitCounterPresetById } from "../js/core/unit_counter_presets.js";
import { getNormalizedUnitCounterCombatState } from "../js/core/renderer/unit_counter_display_model.js";
import { createStrategicOverlayRuntimeOwner } from "../js/core/renderer/strategic_overlay_runtime_owner.js";
import { loadScenarioAnnotationEntries } from "../js/core/scenario/scenario_annotation_packs.js";
import { createStrategicOverlayController } from "../js/ui/sidebar/strategic_overlay_controller.js";

const line = { id: "front", kind: "frontline", label_en: "Front", label_zh: "战线", points: [[1, 2], [3, 4]] };
const graphic = { ...line, id: "arrow", kind: "attack", label_en: "Arrow", label_zh: "箭头" };
const unit = { id: "unit", nationTag: "DON", presetId: "cav", echelon: "army",
  label_en: "Army", label_zh: "集团军", strengthText: "12", lon: 20, lat: 30 };
const pack = { lines: [line], graphics: [graphic], counters: [unit, { ...unit, id: "sea", lon: -20 }] };
const response = payload => ({ ok: true, json: async () => payload });

test("one batch creates editable entities, preserves edited ids, and undoes all three collections", async t => {
  const requests = [];
  const fetchPack = async url => {
    requests.push(url);
    return response(pack);
  };
  const load = (group, language) => loadScenarioAnnotationEntries("rcw_1919", group, language, fetchPack);
  const entries = { ...await load("operations", "en"), ...await load("deployment", "zh") };
  const zh = await load("operations", "zh");
  assert.equal(zh.operationalLines[0].label, "战线");
  assert.equal(zh.operationGraphics[0].label, "箭头");
  assert.deepEqual(requests, ["data/operational_presets/packs/rcw_1919.json"]);

  const original = { operationalLines: state.operationalLines, operationGraphics: state.operationGraphics,
    unitCounters: state.unitCounters };
  const document = globalThis.document;
  globalThis.document = { getElementById: () => null };
  clearHistory();
  t.after(() => {
    Object.assign(state, original);
    clearHistory();
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
  });
  const baseline = { operationalLines: [{ id: "user-line", points: [[5, 6], [7, 8]] }], operationGraphics: [], unitCounters: [] };
  Object.assign(state, baseline);
  const owner = createStrategicOverlayRuntimeOwner({ state, helpers: {
    captureHistoryState, commitHistoryEntry: pushHistoryEntry, getNormalizedUnitCounterCombatState, getUnitCounterPresetById,
    getProjection: () => ([x, y]) => [x + 10, y + 10],
    getLandHitFromPointer: (_, pointer, options) => {
      assert.equal(options.enableSnap, false);
      assert.deepEqual([pointer.px, pointer.py], pointer.lonLat.map(n => n + 10));
      return { id: pointer.lonLat[0] > 0 ? "parcel" : "" };
    },
  } });
  assert.deepEqual(owner.addScenarioAnnotationPresets(entries), { operationalLines: 1, operationGraphics: 1, unitCounters: 2 });
  const path = { points: line.points, stroke: null, width: 0, opacity: 1, labelSize: 11, labelOnPath: false };
  assert.deepEqual(state.operationalLines[1], { ...path, kind: "frontline", stylePreset: "frontline",
    id: "preset_rcw_1919_front", label: "Front", attachedCounterIds: [] });
  assert.deepEqual(state.operationGraphics[0], { ...path, kind: "attack", stylePreset: "attack",
    id: "preset_rcw_1919_arrow", label: "Arrow" });
  const preset = getUnitCounterPresetById("cav");
  assert.deepEqual(state.unitCounters[0], {
    id: "preset_rcw_1919_unit", renderer: "game", sidc: preset.baseSidc, symbolCode: preset.baseSidc,
    label: "集团军", nationTag: "DON", nationSource: "manual", presetId: "cav", iconId: preset.iconId,
    unitType: preset.unitType, echelon: "army", strengthText: "12", subLabel: "", baseFillColor: "",
    organizationPct: 78, equipmentPct: 74, statsPresetId: "regular", statsSource: "preset",
    size: "medium", facing: 0, zIndex: 0, attachment: null,
    anchor: { lon: 20, lat: 30, featureId: "parcel" }, layoutAnchor: { kind: "feature", key: "parcel", slotIndex: null },
  });
  assert.deepEqual(state.unitCounters[1].anchor, { lon: -20, lat: 30, featureId: "" });
  const project = FileManager.buildProjectPayload(state);
  const imported = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(project)));
  assert.deepEqual(imported.operationalLines.find(e => e.id === "preset_rcw_1919_front").points, line.points);
  assert.equal(imported.operationGraphics[0].id, "preset_rcw_1919_arrow");
  assert.equal(imported.unitCounters[0].nationSource, "manual");
  assert.deepEqual(imported.unitCounters.map(counter => counter.anchor), state.unitCounters.map(counter => counter.anchor));
  for (const entity of [state.operationalLines[1], state.operationGraphics[0], state.unitCounters[0]]) {
    entity.label = "Edited";
  }
  assert.deepEqual(owner.addScenarioAnnotationPresets(entries), { operationalLines: 0, operationGraphics: 0, unitCounters: 0 });
  assert.deepEqual([state.operationalLines[1], state.operationGraphics[0], state.unitCounters[0]].map(e => e.label),
    ["Edited", "Edited", "Edited"]);
  assert.equal(state.historyPast.length, 1);
  undoHistory();
  for (const key of Object.keys(baseline)) assert.deepEqual(state[key], baseline[key]);
});

test("operations combine legacy defense lines with pack paths, deployment only fetches the pack", async () => {
  const requests = [];
  const fetchPack = async url => {
    requests.push(url);
    return response(url.endsWith("defense_lines.json") ? { scenarios: { hoi4_1939: [{ ...line, id: "legacy" }] } } : pack);
  };
  await loadScenarioAnnotationEntries("hoi4_1939", "deployment", "en", fetchPack);
  assert.deepEqual(requests, ["data/operational_presets/packs/hoi4_1939.json"]);
  const entries = await loadScenarioAnnotationEntries("hoi4_1939", "operations", "en", fetchPack);
  assert.deepEqual(entries.operationalLines.map(e => e.kind), ["defensive_line", "frontline"]);
  assert.equal(entries.operationGraphics.length, 1);
  assert.equal(requests[1], "data/operational_presets/defense_lines.json");
});

test("buttons load on click, hide for empty scenarios, and discard a stale deployment", async t => {
  const document = globalThis.document;
  globalThis.document = { createElement: () => ({ addEventListener(event, handler) { this[event] = handler; } }) };
  t.after(() => {
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
  });
  let resolve;
  const fetch = t.mock.method(globalThis, "fetch", () => new Promise(done => { resolve = done; }));
  const uiState = { activeScenarioId: "tno_1962", currentLanguage: "en" };
  const added = [];
  const messages = [];
  function buttonsForScenario() {
    const buttons = [];
    createStrategicOverlayController({ state: uiState,
      elements: { operationalLineStartBtn: { parentElement: { append: button => buttons.push(button) } } },
      helpers: { t: (key, _scope, params = {}) => key.replace(/\{(\w+)\}/g, (_, name) => String(params[name])), showToast: message => messages.push(message), mapRenderer: {
        addScenarioAnnotationPresets(entries) {
          added.push(entries);
          return { operationalLines: 0, operationGraphics: 0, unitCounters: entries.unitCounters.length };
        },
      } },
    });
    return buttons;
  }
  const buttons = buttonsForScenario();
  assert.deepEqual(buttons.map(b => b.hidden), [false, false]);
  assert.equal(fetch.mock.callCount(), 0);
  const pending = buttons[1].click();
  uiState.activeScenarioId = "modern_world";
  resolve(response(pack));
  await pending;
  assert.deepEqual(added, []);
  assert.deepEqual(messages, []);
  for (const id of ["modern_world", "blank_base"]) {
    uiState.activeScenarioId = id;
    assert.deepEqual(buttonsForScenario().map(b => b.hidden), [true, true]);
    for (const group of ["operations", "deployment"]) assert.deepEqual(await loadScenarioAnnotationEntries(id, group, "en"), {});
  }
  uiState.activeScenarioId = "tno_1962";
  uiState.currentLanguage = "zh";
  const current = buttons[1].click();
  uiState.currentLanguage = "en";
  await current;
  assert.equal(added[0].unitCounters[0].label, "集团军");
  assert.deepEqual(messages, ["Added 2 units. Zoom above 600% to see units."]);
  assert.equal(fetch.mock.callCount(), 1);
});
