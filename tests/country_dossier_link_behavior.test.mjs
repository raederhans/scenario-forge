import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { harness, Node } from "./helpers/toolbar_document_fixture.mjs";
import { emit, STATE_BUS_EVENTS } from "../js/core/state/index.js";
import { commitChange } from "../js/core/state/changes.js";
import { openCountryDossier, openCountryDossierForCode } from "../js/ui/country_dossier.js";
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

function nativeDossierHarness(context, scenarioId) {
  const { doc, add } = harness(context);
  doc.head = add("head", doc);
  const original = { activeScenarioId: state.activeScenarioId, currentLanguage: state.currentLanguage,
    countryProfileOverrides: state.countryProfileOverrides, scenarioCountriesByTag: state.scenarioCountriesByTag };
  Object.assign(state, { activeScenarioId: scenarioId, currentLanguage: "zh", countryProfileOverrides: {}, scenarioCountriesByTag: {} });
  context.after(() => Object.assign(state, original));
  doc.createElement = (tag) => {
    const node = new Node(tag, doc);
    node.style.setProperty = (key, value) => { node.style[key] = value; };
    Object.defineProperty(node, "firstChild", { get: () => node.children[0] });
    node.append = (...children) => children.forEach((child) => {
      node.appendChild(typeof child === "string" ? Object.assign(new Node("#text", doc), { textContent: child }) : child);
    });
    node.replaceWith = (next) => {
      const parent = node.parentElement;
      parent.children[parent.children.indexOf(node)] = next;
      next.parentElement = parent;
      node.parentElement = null;
    };
    if (tag === "dialog") {
      node.showModal = () => { node.open = true; };
      node.close = () => { node.open = false; };
    }
    return node;
  };
  const host = add("dialog");
  host.setAttribute("aria-modal", "true");
  host.showModal();
  const trigger = add("canvas", host);
  trigger.tabIndex = 0;
  trigger.focus();
  return { doc, host, trigger };
}

test("球面打开完整档案，保留已调整的政策档位，退出回到球面", async (context) => {
  const scenarioId = "hoi4_1939";
  const { doc, host, trigger } = nativeDossierHarness(context, scenarioId);
  const fixture = readJson(new URL(`../data/country_profiles/v1/${scenarioId}.json`, import.meta.url));
  context.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => fixture }));
  const [category, [opening]] = Object.entries(fixture.countries.ENG.policies).find(([name]) => fixture.policies[name].options.length > 1);
  const position = opening === 0 ? 1 : 0;
  state.countryProfileOverrides.ENG = { policies: { [category]: position } };
  const options = { host, trigger, name: "英国", capitalName: () => "伦敦" };
  const controller = new AbortController();
  await openCountryDossierForCode("ENG", { ...options, signal: controller.signal });
  const overlay = host.querySelector(".country-dossier-overlay");
  assert.equal(overlay.tagName, "DIALOG");
  assert.equal(overlay.open, true);
  assert.equal(doc.querySelector("#countryDossierTitle").textContent, "英国");
  assert.ok(doc.querySelector(".cd-flag").src.endsWith(".webp"));
  assert.ok(doc.querySelector(".cd-facts").children.some((item) => item.textContent === "首都 · 伦敦"));
  const adjustedCard = doc.querySelectorAll(".cd-policy").find(item => item.dataset.category === category);
  assert.ok(adjustedCard.classList.contains("is-adjusted"));
  assert.equal(adjustedCard.querySelector(".cd-steps").children[position].classList.contains("is-on"), true);
  assert.equal(doc.querySelector(".cd-step"), null);
  assert.equal(doc.querySelector(".cd-policy-select"), null);
  assert.equal(doc.querySelector(".cd-catalogue"), null);
  assert.equal(doc.querySelector(".cd-history"), null);
  const closeButton = doc.querySelector(".cd-close");
  assert.equal(doc.activeElement, closeButton);
  const peopleTab = doc.querySelector('[data-tab="people"]');
  peopleTab.click();
  assert.equal(doc.querySelector("#cd-page-people").hidden, false);
  assert.equal(doc.querySelector("#cd-page-overview").hidden, true);
  assert.ok(doc.activeElement === peopleTab);
  const escape = peopleTab.fire("keydown", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(host.open, true);
  assert.equal(host.querySelector(".country-dossier-overlay"), null);
  assert.equal(doc.activeElement, trigger);

  await openCountryDossierForCode("ENG", { ...options, signal: controller.signal });
  const reopened = host.querySelector(".country-dossier-overlay");
  assert.notEqual(reopened, overlay);
  const canceled = reopened.fire("cancel");
  assert.equal(canceled.defaultPrevented, true);
  assert.equal(host.open, true);
  assert.equal(doc.activeElement, trigger);
  await openCountryDossierForCode("ENG", { ...options, signal: controller.signal });
  controller.abort();
  assert.equal(host.querySelector(".country-dossier-overlay"), null);

  await openCountryDossierForCode("ENG", { trigger, name: "英国" });
  assert.ok(doc.querySelector(".cd-step"));
  doc.querySelector(".cd-close").click();
});

test("简报加载失败可以重试，关闭后返回的请求不会把弹窗重新打开", async context => {
  const { doc, host, trigger } = nativeDossierHarness(context, "rcw_1919");
  state.scenarioCountriesByTag = readJson(new URL("../data/scenarios/rcw_1919/countries.json", import.meta.url)).countries;
  const fixture = readJson(new URL("../data/country_profiles/v1/rcw_1919.briefings.json", import.meta.url));
  let finish;
  const retry = new Promise(resolve => { finish = resolve; });
  let first = true;
  context.mock.method(console, "warn", () => {});
  const fetch = context.mock.method(globalThis, "fetch", async () => {
    if (first) { first = false; return { ok: false, status: 503 }; }
    return retry;
  });
  const opening = await openCountryDossierForCode("SOV", { host, trigger });
  const again = doc.querySelector(".cd-briefing").querySelector("button");
  assert.equal(again.textContent, "重试");
  again.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(again.disabled, true);
  opening.close();
  finish({ ok: true, json: async () => fixture });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(doc.querySelector(".country-dossier-overlay"), null);
  assert.equal(doc.activeElement, trigger);
});

test("1919 军队档案显示简报，不显示政府、首都或编辑器，地球仪内只显示地名", async context => {
  const { doc, host, trigger } = nativeDossierHarness(context, "rcw_1919");
  const fixture = readJson(new URL("../data/country_profiles/v1/rcw_1919.briefings.json", import.meta.url));
  state.scenarioCountriesByTag = readJson(new URL("../data/scenarios/rcw_1919/countries.json", import.meta.url)).countries;
  context.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => fixture }));
  const army = fixture.countries.VOLR;
  const globe = await openCountryDossierForCode("VOLR", { host, trigger, capitalName: "司令部" });
  const facts = doc.querySelector(".cd-facts").children.map(item => item.textContent);
  assert.ok(facts.includes(army.kind.zh));
  assert.ok(!facts.some(fact => /首都|司令部|当前政体/.test(fact)));
  assert.equal(doc.querySelector(".cd-opening-summary").textContent, army.body.zh);
  assert.equal(doc.querySelector(".cd-tabs"), null);
  assert.equal(doc.querySelector(".cd-locate"), null);
  assert.equal(doc.querySelector(".cd-places").children[1].textContent, army.places[0].zh);
  globe.close();
  host.close();
  state.currentLanguage = "en";
  const flat = await openCountryDossierForCode("VOLR");
  assert.equal(doc.querySelector(".cd-opening-summary").textContent, army.body.en);
  assert.equal(doc.querySelectorAll(".cd-locate").length, army.places.length);
  assert.equal(doc.querySelector(".cd-locate").textContent, army.places[0].en);
  flat.close();
});

test("缺少完整档案时显示国家名称和基础国情，点击结束后不会打开过期档案", async (context) => {
  const { doc, host, trigger } = nativeDossierHarness(context, "rcw_1919");
  state.scenarioCountriesByTag = {
    TST: { display_name_zh: "示例自治区", subject_kind: "autonomous_region", parent_owner_tag: "PAR" },
    PAR: { display_name_zh: "示例共和国" },
  };
  const fallback = await openCountryDossierForCode("tst", { host, trigger });
  assert.equal(doc.querySelector("#countryDossierTitle").textContent, "示例自治区");
  const facts = doc.querySelector(".cd-facts").children.map(item => item.textContent);
  assert.deepEqual(facts, ["TST", "示例共和国的自治区"]);
  assert.equal(doc.querySelector(".cd-body"), null);
  fallback.close();

  state.activeScenarioId = "modern_world";
  let respond;
  context.mock.method(globalThis, "fetch", () => new Promise((resolve) => { respond = resolve; }));
  const controller = new AbortController();
  const outdated = openCountryDossierForCode("TST", { host, trigger, signal: controller.signal });
  controller.abort();
  respond({ ok: true, json: async () => ({ countries: {} }) });
  assert.equal(await outdated, null);
  assert.equal(host.querySelector(".country-dossier-overlay"), null);
});
