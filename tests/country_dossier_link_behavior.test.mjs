import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { harness, Node } from "./helpers/toolbar_document_fixture.mjs";
import { emit, STATE_BUS_EVENTS } from "../js/core/state/index.js";
import { commitChange } from "../js/core/state/changes.js";
import { openCountryDossier } from "../js/ui/country_dossier.js";
import { getIdeologyOption } from "../js/core/political_overrides.js";
import { state } from "../js/core/state.js";
import { getDossierHeader, getDossierPartyIdeology, getScenarioSubjectKindLabel } from "../js/ui/country_dossier_terms.js";

const readJson = (url) => JSON.parse(readFileSync(url, "utf8"));

test("档案标题区区分剧本值、覆盖、继承和缺失", (context) => {
  const original = state.currentLanguage;
  context.after(() => { state.currentLanguage = original; });
  state.currentLanguage = "zh";
  const countriesPayload = readJson(new URL("../data/scenarios/hoi4_1936/countries.json", import.meta.url));
  const model = {
    activeScenarioId: "hoi4_1936", currentLanguage: "zh",
    scenarioBundleCacheById: { hoi4_1936: { countriesPayload } },
    scenarioCountriesByTag: { CHILD: { releasable: true, parent_owner_tag: "ENG" } },
  };
  assert.deepEqual(getDossierHeader(model, "ENG", "伦敦").facts, [
    "当前政体 · 民主", `阵营 · ${countriesPayload.alliances.allies.name_zh}`, "首都 · 伦敦",
  ]);
  model.politicalOverrides = { ENG: { ideology: "fascism", alliance: null } };
  model.capitalOverrides = { ENG: { cityId: null } };
  assert.deepEqual(getDossierHeader(model, "ENG").facts, ["当前政体 · 法西斯", "阵营 · 未结盟", "无首都"]);
  assert.deepEqual(getDossierHeader(model, "CHILD").facts, ["当前政体 · 法西斯"]);
  assert.deepEqual(getDossierHeader(model, "MISSING").facts, []);
});

test("政党副标题和颜色使用编辑器词表，同一政体的派系仍可区分", () => {
  globalThis.d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
  const { ideologies } = readJson(new URL("../data/country_profiles/v1/tno_1962.json", import.meta.url));
  for (const zh of [true, false]) {
    const base = "national_socialism";
    const editor = getIdeologyOption(base, zh);
    const slots = [base, ...[1, 2, 3].map(n => `${base}_${n}`)]
      .map(id => getDossierPartyIdeology(id, ideologies[id], zh));
    assert.ok(slots.every(slot => slot.label === editor.label));
    assert.equal(slots[0].color, editor.color);
    assert.equal(new Set(slots.map(slot => slot.color)).size, slots.length);
  }
  const entry = { name: { zh: "地方派系", en: "Local faction" }, color: "#234567" };
  assert.deepEqual(getDossierPartyIdeology("local_2", entry, true), { label: "地方派系", color: "#234567" });
});

test("所有剧本实际使用的附属类型均有中文，所属关系使用当前语言语序", (context) => {
  const original = state.currentLanguage;
  context.after(() => { state.currentLanguage = original; });
  state.currentLanguage = "zh";
  const scenarios = new URL("../data/scenarios/", import.meta.url);
  for (const scenario of readdirSync(scenarios)) {
    const file = new URL(`${scenario}/countries.json`, scenarios);
    if (!existsSync(file)) continue;
    for (const [code, { subject_kind }] of Object.entries(readJson(file).countries)) {
      if (!subject_kind) continue;
      assert.match(getScenarioSubjectKindLabel({ code, subject_kind }), /\p{Script=Han}/u, `${scenario} ${subject_kind}`);
    }
  }
  assert.equal(getScenarioSubjectKindLabel({ subjectKind: "commonwealth", code: "PHI" }), "自治邦");
  const mandate = { subjectKind: "mandate" };
  assert.equal(getScenarioSubjectKindLabel(mandate, "法国"), "法国的委任统治地");
  state.currentLanguage = "en";
  assert.equal(getScenarioSubjectKindLabel(mandate, "France"), "Mandate of France");
});

test("档案保留开局党派数据，随语言刷新，切换项目或剧本后关闭", (context) => {
  const { doc, win, add } = harness(context);
  context.mock.timers.enable({ apis: ["setTimeout"] });
  doc.head = add("head", doc);
  doc.createElement = (tag) => {
    const node = new Node(tag, doc);
    node.style.setProperty = (key, value) => { node.style[key] = value; };
    Object.defineProperty(node, "firstChild", { get: () => node.children[0] });
    return node;
  };
  const scenarioId = "hoi4_1936";
  const opening = readJson(new URL(`../data/country_profiles/v1/${scenarioId}.json`, import.meta.url));
  const { ideology, parties, leader } = opening.countries.ENG;
  const original = { activeScenarioId: state.activeScenarioId, currentLanguage: state.currentLanguage,
    projectFileBinding: state.projectFileBinding };
  context.after(() => Object.assign(state, original));
  Object.assign(state, { activeScenarioId: scenarioId, currentLanguage: "zh" });
  let mapDraws = 0;
  const open = () => openCountryDossier({
    scenarioId, doc: { ...opening, policy_groups: {} }, profile: { ideology, parties, leader: { name: leader.name } },
    zh: state.currentLanguage === "zh", name: "UK", facts: [], color: "#123456",
    currentIdeology: getIdeologyOption("fascism", state.currentLanguage === "zh"),
    reopen: open,
    getTerritory: () => {
      mapDraws++;
      return { features: [], owned: [] };
    },
  });
  open();
  const ruling = doc.querySelector(".is-ruling");
  assert.equal(ruling.querySelector("small").textContent, "保守主义 · 执政");
  assert.equal(ruling.querySelector("em").textContent, "62.9%");
  assert.equal(doc.querySelector(".cd-note").textContent, "开局时的政治力量；当前政体已改为 法西斯");
  assert.equal(doc.querySelector(".cd-opening-date").textContent, "1936年1月1日 开局资料");
  win.fire("resize");
  win.fire("resize");
  context.mock.timers.tick(149);
  assert.equal(mapDraws, 0);
  context.mock.timers.tick(1);
  assert.equal(mapDraws, 1);
  assert.equal(doc.querySelector(".is-ruling"), ruling);
  state.currentLanguage = "en";
  emit(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST);
  assert.equal(doc.querySelector(".cd-opening-date").textContent, "Opening situation, January 1, 1936");
  assert.equal(doc.querySelectorAll(".country-dossier").length, 1);
  state.projectFileBinding = { handle: null };
  commitChange({ domains: ["history"], reason: "history-clear" });
  assert.equal(doc.querySelector(".country-dossier"), null);
  open();
  state.activeScenarioId = "tno_1962";
  emit(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST);
  assert.equal(doc.querySelector(".country-dossier"), null);
});
