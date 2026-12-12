import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { state } from "../js/core/state.js";
import { FileManager } from "../js/core/file_manager.js";
import { undoHistory, redoHistory } from "../js/core/history_manager.js";
import { previewTerritorialQuestion, applyTerritorialQuestion } from "../js/core/scenario/tno_territorial_questions.js";
import { uniquifyScenarioDefaultColors } from "../js/core/state/actions/scenario_activation_actions.js";

const read = name => JSON.parse(readFileSync(new URL(`../data/scenarios/tno_1962/${name}.json`, import.meta.url)));
const { questions } = read("territorial_questions");
const { countries } = read("countries");
const { owners } = read("owners.by_feature");
const { cores } = read("cores.by_feature");
const colors = uniquifyScenarioDefaultColors(Object.fromEntries(
  Object.entries(countries).map(([tag, entry]) => [tag, entry.color_hex]),
));
const question = id => questions.find(entry => entry.id === id);
const canal = question("panama_canal");
const hawaii = question("hawaii_accords");

function opening(paint = {}) {
  return {
    activeScenarioId: "tno_1962",
    scenarioCountriesByTag: countries,
    scenarioBaselineOwnersByFeatureId: owners,
    scenarioBaselineCoresByFeatureId: cores,
    sovereignBaseColors: colors,
    startupReadonly: false,
    scenarioApplyInFlight: false,
    historyPast: [],
    historyFuture: [],
    landIndex: new Map(),
    visualOverrides: paint,
  };
}

test("territorial questions index six grounded regional cases with map coordinates", () => {
  const target = opening();
  const seen = new Set();
  assert.deepEqual([...new Set(questions.map(q => q.group))].sort(),
    ["caribbean", "iberia", "kwantung", "nordic", "pacific", "panama"]);
  for (const q of questions) {
    assert.equal(seen.has(q.id), false, q.id);
    seen.add(q.id);
    const preview = previewTerritorialQuestion(target, q);
    assert.equal(preview.error, undefined, q.id);
    assert.deepEqual(preview.openingOwners, preview.owners, q.id);
    assert.equal(Object.values(preview.owners).reduce((sum, count) => sum + count, 0), q.ids.length);
    const [west, south, east, north] = q.bounds;
    assert.ok(west < east && south < north && east - west < 120, q.id);
    assert.ok(q.source && q.title.zh && q.title.en && q.description.zh && q.description.en);
  }
  assert.deepEqual(canal.tags, ["USA", "PAN", "PCZ"]);
  assert.deepEqual(previewTerritorialQuestion(target, canal).cores, { PAN: 2 });
  assert.deepEqual(previewTerritorialQuestion(target, question("kwantung")).cores, { MAN: 2 });
  assert.deepEqual(previewTerritorialQuestion(target, question("nordic_frontier")).owners, { FIN: 25, RKNO: 23 });
  assert.deepEqual(previewTerritorialQuestion(target, question("iberia_portugal")).cores, { POR: 23, IBR: 23 });
  assert.deepEqual(previewTerritorialQuestion(target, question("canada_jam")).owners, { JAM: 1 });
});

test("transfers cover the whole canal and Hawaiian holdings, and each is one reversible edit", () => {
  Object.assign(state, opening({ unrelated: "#112233" }));
  const mapBefore = { ...state.visualOverrides };
  for (const transfer of [canal, hawaii]) {
    const before = { ...state.visualOverrides };
    const originalCores = previewTerritorialQuestion(state, transfer).cores;
    assert.deepEqual(previewTerritorialQuestion(state, transfer).changedIds, transfer.ids);
    const count = transfer === canal ? 2 : 5;
    assert.deepEqual(applyTerritorialQuestion(transfer), { changed: true, count });
    assert.deepEqual(previewTerritorialQuestion(state, transfer).owners, { [transfer.target]: count });
    assert.deepEqual(previewTerritorialQuestion(state, transfer).cores, originalCores);
    assert.equal(state.scenarioBaselineOwnersByFeatureId[transfer.ids[0]], transfer.from);
    const historyLength = state.historyPast.length;
    assert.deepEqual(applyTerritorialQuestion(transfer), { changed: false, count: 0 });
    assert.equal(state.historyPast.length, historyLength);
    assert.ok(undoHistory());
    assert.deepEqual(state.visualOverrides, before);
    assert.ok(redoHistory());
    assert.deepEqual(previewTerritorialQuestion(state, transfer).owners, { [transfer.target]: count });
  }
  assert.equal(state.historyPast.length, 2);
  const payload = FileManager.buildProjectPayload({ ...state, styleConfig: {} });
  const saved = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(payload)));
  assert.deepEqual(saved.visualOverrides, state.visualOverrides);
  assert.ok(undoHistory());
  assert.ok(undoHistory());
  assert.deepEqual(state.visualOverrides, mapBefore);
});

test("an existing target parcel is kept and a third party or hand-painted conflict blocks the whole transfer", () => {
  const [first, second] = canal.ids;
  Object.assign(state, opening({ [first]: colors.PAN }));
  assert.deepEqual(previewTerritorialQuestion(state, canal).changedIds, [second]);
  assert.deepEqual(applyTerritorialQuestion(canal), { changed: true, count: 1 });
  assert.ok(undoHistory());
  assert.deepEqual(state.visualOverrides, { [first]: colors.PAN });
  for (const customColor of [colors.USA, "#975319"]) {
    Object.assign(state, opening({ [first]: customColor, unrelated: "#000000" }));
    const before = { ...state.visualOverrides };
    const preview = previewTerritorialQuestion(state, canal);
    assert.equal(preview.error, "conflict");
    assert.deepEqual(preview.conflictIds, [first]);
    assert.deepEqual(preview.changedIds, []);
    assert.deepEqual(applyTerritorialQuestion(canal), { error: "conflict" });
    assert.deepEqual(state.visualOverrides, before);
    assert.deepEqual(state.historyPast, []);
  }
});

test("unavailable moves leave the project unchanged", () => {
  Object.assign(state, opening());
  assert.deepEqual(applyTerritorialQuestion(question("kwantung")), { error: "read-only" });
  assert.deepEqual(applyTerritorialQuestion({ ...canal, ids: [...canal.ids, "missing"] }), { error: "coverage" });
  assert.deepEqual(applyTerritorialQuestion({ ...canal, from: "HAI" }), { error: "coverage" });
  state.activeScenarioId = "hoi4_1936";
  assert.deepEqual(applyTerritorialQuestion(canal), { error: "scenario" });
  state.activeScenarioId = "tno_1962";
  state.scenarioApplyInFlight = true;
  assert.deepEqual(applyTerritorialQuestion(canal), { error: "busy" });
  state.scenarioApplyInFlight = false;
  state.sovereignBaseColors = { ...colors, PAN: colors.USA };
  assert.deepEqual(applyTerritorialQuestion(canal), { error: "color" });
  assert.deepEqual(state.visualOverrides, {});
  assert.deepEqual(state.historyPast, []);
});
