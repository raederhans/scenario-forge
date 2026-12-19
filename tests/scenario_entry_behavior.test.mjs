import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { harness } from "./helpers/toolbar_document_fixture.mjs";
import { state } from "../js/core/state.js";
import { emit, STATE_BUS_EVENTS } from "../js/core/state/index.js";
import { t } from "../js/core/i18n.js";
import { resolvePublicSampleProjectListFromManifest } from "../js/core/sample_project_registry.js";
import { createScenarioIntroCard } from "../js/ui/scenario_intro_card.js";
import { openAtlantropaTour } from "../js/ui/atlantropa_tour.js";
import { createAtlantropaControls, setAtlantropaLayers } from "../js/ui/toolbar/atlantropa_controls.js";
import {
  createSampleProjectGuideCardController, resolveSampleProjectBannerView, resolveSampleProjectGuideContext,
} from "../js/ui/toolbar/sample_project_banner_controller.js";
import { resolveExportWorkbenchSampleContext } from "../js/ui/toolbar/export_workbench_controller.js";

const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const samples = resolvePublicSampleProjectListFromManifest(read("landing/assets/sample-runs.json"));
const sampleState = entry => ({
  activeScenarioId: entry.scenarioId,
  sampleProjectDeeplink: { ...entry, sampleId: entry.id, status: "success" },
});

test("示例切换、导出和横幅使用一致的中文标题，下载文件名和链接保持原值", context => {
  const original = state.currentLanguage;
  context.after(() => { state.currentLanguage = original; });
  const { add } = harness(context);
  const root = add();
  const list = add("div", root);
  const tour = add("button", root);
  const runtime = {};
  let visits = 0;
  const controller = createSampleProjectGuideCardController(runtime, {
    root, sampleListNode: list, tourButton: tour, onTour: () => visits++, t,
  });
  controller.bindEvents();
  controller.setSampleProjects(samples);
  assert.equal(samples.length, 6);
  for (const sample of samples) {
    state.currentLanguage = "zh";
    Object.assign(runtime, sampleState(sample));
    const guide = controller.render();
    assert.match(guide.title, /\p{Script=Han}/u);
    assert.ok(!guide.title.includes(sample.title));
    assert.ok(!guide.recommendedExportLabel.includes(sample.recommendedExport.label));
    assert.ok(list.querySelectorAll("span").every(node => /\p{Script=Han}/u.test(node.textContent)));
    assert.equal(guide.downloadName, sample.fileName);
    assert.equal(guide.downloadHref, sample.appProjectUrl);
    assert.equal(resolveSampleProjectBannerView(runtime.sampleProjectDeeplink, { t }).title, guide.title);
    const workbench = resolveExportWorkbenchSampleContext(runtime, { t });
    assert.ok(workbench.title.includes(t(sample.title, "ui")));
    assert.ok(workbench.recommendation.includes(t(sample.recommendedExport.target === "per-layer" ? "Per-layer PNG" : "Composite image", "ui")));
    assert.equal(tour.hidden, sample.scenarioId !== "tno_1962");
    tour.click();
    controller.setSwitcherState({ status: "loading", activeSampleId: sample.id });
    assert.equal(tour.hidden, true);
    controller.setSwitcherState();
    state.currentLanguage = "en";
    assert.ok(resolveSampleProjectGuideContext(runtime, { t }).title.includes(sample.title));
  }
  assert.equal(visits, 1);
});

test("简介沿用当前国名和颜色，换势力、关闭或切换项目会取消异步访问", context => {
  const { doc, add } = harness(context);
  const scenarioId = "tno_1962";
  const current = {
    activeScenarioId: scenarioId, currentLanguage: "zh", scenarioApplyInFlight: false,
    scenarioCountriesByTag: read("data/scenarios/tno_1962/countries.json").countries,
    countryNameOverrides: { GER: { zh: "自定名称" } }, sovereignBaseColors: { GER: "#decade" },
    projectFileBinding: {},
  };
  const original = Object.fromEntries(Object.keys(current).map(key => [key, state[key]]));
  context.after(() => Object.assign(state, original));
  Object.assign(state, current);
  const presentation = read("data/scenarios/index.json").scenarios.find(item => item.scenario_id === scenarioId).presentation;
  const trigger = add("button", doc.body, "lblScenario");
  const mount = add("section", doc.body, "mapContainer");
  const visits = [];
  let tours = 0;
  const card = createScenarioIntroCard(mount, {
    onPower: (tag, controls) => { visits.push({ tag, ...controls }); },
    onTour: () => { tours++; },
  });
  card.show(presentation);
  const first = mount.querySelector('[data-intro-action="GER"]');
  assert.ok(first.title.includes("自定名称"));
  assert.equal(first.querySelector(".scenario-intro-swatch").style.backgroundColor, "#decade");
  first.click();
  first.click();
  assert.equal(visits.length, 1);
  assert.ok(visits[0].current());
  mount.querySelector('[data-intro-action="JAP"]').click();
  assert.equal(visits[0].current(), false);
  assert.equal(visits[1].current(), true);
  state.projectFileBinding = {};
  assert.equal(visits[1].current(), false);
  card.show(presentation);
  mount.querySelector(".scenario-intro-power").click();
  doc.fire("keydown", { key: "Escape" });
  assert.equal(visits.at(-1).current(), false);
  assert.equal(card.visible, false);
  assert.equal(doc.activeElement, trigger);
  card.show(presentation);
  mount.querySelector(".scenario-intro-tour").click();
  assert.equal(tours, 1);
  assert.equal(card.visible, false);
  state.activeScenarioId = "hoi4_1939";
  card.show(presentation);
  assert.equal(mount.querySelector(".scenario-intro-tour"), null);
  mount.fire("pointerdown");
  assert.equal(card.visible, false);
  card.dispose();
  assert.equal(mount.children.length, 0);
});

test("导览的显式应用会恢复所需底图，普通单层开关保留其他手动选择", context => {
  const { doc, add } = harness(context);
  const rivers = add("input", doc.body, "toggleRivers");
  const target = { activeScenarioId: "tno_1962", showScenarioAtlantropa: false, showRivers: false, atlantropaLayers: {} };
  const choice = { oldCoast: true, hydrology: true, engineering: false, unknown: true };
  assert.equal(setAtlantropaLayers(target, {}), false);
  assert.equal(target.showScenarioAtlantropa, false);
  target.atlantropaLayers = { landUse: true };
  assert.equal(setAtlantropaLayers(target, {}), true);
  assert.equal(target.showScenarioAtlantropa, false);
  assert.equal(setAtlantropaLayers(target, choice), true);
  assert.deepEqual(target.atlantropaLayers, { oldCoast: true, hydrology: true });
  assert.equal(target.showScenarioAtlantropa, true);
  assert.equal(target.showRivers, true);
  assert.equal(rivers.checked, true);
  assert.equal(setAtlantropaLayers(target, choice), false);
  target.showRivers = false;
  assert.equal(setAtlantropaLayers(target, { ...choice, landUse: true }, { changedLayer: "landUse" }), true);
  assert.equal(target.showRivers, false);
  target.activeScenarioId = "hoi4_1936";
  assert.equal(setAtlantropaLayers(target, {}), false);
  assert.equal(target.atlantropaLayers.landUse, true);
});

test("同一剧本的新项目不会收到旧项目未完成的图层开关或错误消息", async context => {
  const { doc, add } = harness(context);
  const host = add("section", doc.body, "atlantropaGeography");
  const runtime = { activeScenarioId: "tno_1962", activeScenarioManifest: {}, projectFileBinding: {},
    atlantropaLayers: {}, showRivers: false, currentLanguage: "zh" };
  let fail;
  context.mock.method(globalThis, "fetch", () => new Promise(resolve => { fail = resolve; }));
  const render = createAtlantropaControls(runtime, () => assert.fail("stale change applied"), doc);
  render();
  const rivers = host.querySelector('[data-atlantropa-layer="hydrology"]');
  rivers.checked = true;
  rivers.fire("change");
  assert.equal(rivers.disabled, true);
  runtime.projectFileBinding = {};
  runtime.atlantropaLayers = { landUse: true };
  render();
  fail({ ok: false, status: 503 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rivers.disabled, false);
  assert.equal(rivers.checked, false);
  assert.equal(host.querySelector('[role="status"]').textContent, "");
  assert.deepEqual(runtime.atlantropaLayers, { landUse: true });
});

test("导览加载失败仍能阅读与重试，项目切换后迟到的响应不会重写图层", async context => {
  const { doc, add } = harness(context);
  const create = doc.createElement;
  doc.createElement = tag => {
    const element = create(tag);
    if (tag === "dialog") {
      element.showModal = () => { element.open = true; };
      element.close = () => { element.open = false; element.fire("close"); };
    }
    return element;
  };
  const original = { activeScenarioId: state.activeScenarioId, scenarioApplyInFlight: state.scenarioApplyInFlight,
    currentLanguage: state.currentLanguage, projectFileBinding: state.projectFileBinding, atlantropaLayers: state.atlantropaLayers };
  const resize = globalThis.ResizeObserver;
  context.after(() => {
    Object.assign(state, original);
    if (resize) globalThis.ResizeObserver = resize;
    else delete globalThis.ResizeObserver;
  });
  let disconnected = false;
  globalThis.ResizeObserver = class { observe() {} disconnect() { disconnected = true; } };
  const layers = Object.freeze({ landUse: true });
  Object.assign(state, { activeScenarioId: "tno_1962", currentLanguage: "zh", projectFileBinding: {},
    scenarioApplyInFlight: false, atlantropaLayers: layers });
  let resolveRetry;
  const request = context.mock.method(globalThis, "fetch", async () => {
    if (!resolveRetry) {
      resolveRetry = true;
      return { ok: false, status: 503 };
    }
    return new Promise(resolve => { resolveRetry = resolve; });
  });
  openAtlantropaTour(add("button"));
  await new Promise(resolve => setImmediate(resolve));
  const status = doc.querySelector(".atlas-tour-status");
  const apply = doc.querySelector(".atlas-tour-footer").querySelector("button");
  assert.equal(apply.disabled, true);
  assert.match(status.querySelector("p").textContent, /重试/);
  doc.querySelectorAll(".atlas-tour-step")[2].click();
  assert.match(doc.querySelector("h3").textContent, /潟湖/);
  status.querySelector("button").click();
  assert.equal(request.mock.callCount(), 2);
  state.projectFileBinding = {};
  emit(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI);
  assert.equal(disconnected, true);
  assert.equal(doc.querySelector(".atlas-tour"), null);
  resolveRetry({ ok: true, json: async () => read("data/scenarios/tno_1962/atlantropa_geography.geojson") });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(apply.disabled, true);
  assert.equal(state.atlantropaLayers, layers);
});
