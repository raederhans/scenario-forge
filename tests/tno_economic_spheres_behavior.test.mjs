import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { state } from "../js/core/state.js";
import { undoHistory, redoHistory } from "../js/core/history_manager.js";
import { loadTnoRelations, loadTnoInstitutions, loadTnoQuestions } from "../js/core/scenario/tno_layers.js";
import { getEconomicSphere, sphereOption } from "../js/core/scenario/tno_economic_spheres.js";
import { getPoliticalIdentity } from "../js/core/political_overrides.js";
import { resetCountryPolitical, setCountryEconomicSphere } from "../js/core/political_override_commands.js";
import { resolvePoliticalDisplayColor, getPoliticalDisplayLegend, NO_DATA_COLOR } from "../js/core/political_display_mode.js";
import { FileManager } from "../js/core/file_manager.js";

const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url)));
const payload = read("data/scenarios/tno_1962/countries.json");
const fresh = () => ({
  activeScenarioId: "tno_1962", politicalDisplayMode: "economic_sphere", currentLanguage: "zh",
  scenarioBundleCacheById: { tno_1962: { countriesPayload: payload } }, scenarioCountriesByTag: payload.countries,
  politicalOverrides: {}, politicalAlliances: {}, historyPast: [], historyFuture: [], styleConfig: {},
});

test("registered TNO resources retry a failed request and resolve institutional and bilateral entries", async t => {
  let count = 0;
  t.mock.method(globalThis, "fetch", async path => {
    if (++count === 1) return { ok: false, status: 503 };
    return { ok: true, json: async () => read(path) };
  });
  await assert.rejects(loadTnoRelations(), /503/);
  const [doc, second, institutions, territories] = await Promise.all([
    loadTnoRelations(), loadTnoRelations(), loadTnoInstitutions(), loadTnoQuestions(),
  ]);
  assert.equal(second, doc);
  assert.equal(count, 4);
  assert.equal(doc.byTag.BRA.status, "OFN_Observer");
  assert.equal(doc.byTag.SHX.sourceParent, "CHI");
  assert.equal(payload.countries.SHX.parent_owner_tag, "JAP");
  assert.ok(institutions.byTag.GNG.sections.length >= 2);
  assert.ok(territories.questions.some(q => q.target === "PAN" && q.ids.length === 2));
  for (const { sphere } of Object.values(doc.byTag)) if (sphere) assert.ok(sphereOption(sphere, true), sphere);
});

test("an observer can lead a sphere and a sphere edit changes the legend without changing political or territorial ownership", async t => {
  t.mock.method(globalThis, "fetch", async path => ({ ok: true, json: async () => read(path) }));
  await loadTnoRelations();
  Object.assign(state, fresh(), { visualOverrides: { other: "#123456" } });
  const alliance = getPoliticalIdentity(state, "BRA").alliance;
  assert.equal(alliance, null);
  assert.equal(getEconomicSphere(state, "BRA"), "BRA");
  const color = tag => resolvePoliticalDisplayColor(state, tag);
  const legend = () => getPoliticalDisplayLegend(state, { presentOwners: ["BRA", "PAN"] });
  assert.notEqual(color("BRA"), color("PAN"));
  assert.ok(legend().entries.some(entry => entry.label === "巴西经济圈"));
  assert.equal(setCountryEconomicSphere("BRA", "USA"), true);
  assert.equal(getPoliticalIdentity(state, "BRA").alliance, alliance);
  assert.equal(color("BRA"), color("PAN"));
  assert.ok(!legend().entries.some(entry => entry.label === "巴西经济圈"));
  assert.ok(undoHistory());
  assert.equal(getEconomicSphere(state, "BRA"), "BRA");
  assert.ok(redoHistory());
  assert.equal(getEconomicSphere(state, "BRA"), "USA");
  assert.equal(setCountryEconomicSphere("BRA", "unknown"), false);
  assert.equal(setCountryEconomicSphere("BRA", null), true);
  assert.equal(color("BRA"), NO_DATA_COLOR);
  assert.deepEqual(state.visualOverrides, { other: "#123456" });
  assert.ok(resetCountryPolitical("BRA", "sphere"));
  assert.equal(getEconomicSphere(state, "BRA"), "BRA");
  state.activeScenarioId = "hoi4_1936";
  assert.equal(setCountryEconomicSphere("BRA", "GER"), false);
  assert.equal(color("BRA"), null);
});

test("project save and import preserve explicit sphere membership, opt-outs and independent alliance selections", () => {
  const source = fresh();
  source.politicalOverrides = { BRA: { sphere: "USA", alliance: null }, CAN: { sphere: null }, SIA: { sphere: "constructor" } };
  const project = FileManager.buildProjectPayload(source);
  const normalized = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(project)));
  assert.deepEqual(normalized.politicalOverrides, { BRA: { sphere: "USA", alliance: null }, CAN: { sphere: null } });
});
