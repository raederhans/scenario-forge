import assert from "node:assert/strict";
import test from "node:test";
import { createClickSelectionTransactionOwner } from "../js/core/map_renderer/click_selection_transaction_owner.js";
import { state } from "../js/core/state.js";
import { emit, STATE_BUS_EVENTS } from "../js/core/state/index.js";
import { buildCityDossierModel, openCityDossier } from "../js/ui/city_dossier.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

function clickHarness({ currentTool = "select", territory, editor, facility } = {}) {
  const calls = [];
  const target = { currentTool, landData: {}, landIndex: new Map(), ...editor };
  const record = key => (...args) => { calls.push([key, ...args]); };
  const ports = values => new Proxy(values, {
    get: (object, key) => object[key] ?? (() => assert.fail(`unexpected interaction: ${key}`)),
  });
  const owner = createClickSelectionTransactionOwner({
    constants: { clickSnapRadiusPx: 5 },
    getters: { getClickState: () => target, getSelectedFacilityEntry: () => null },
    effects: ports({
      consumeSuppressedBrushClick: () => false,
      setHoveredFacilityEntry: record("facility-hover"),
      setSelectedFacilityEntry: record("facility-select"),
      setFacilityInfoCardExpanded: () => {},
      setClickHoverOverlayDirty: () => {},
    }),
    services: ports({
      nowMs: () => 0,
      dismissOnboardingHint: () => {},
      getIntensityFieldTool: () => ({ active: false }),
      getTerritoryInteraction: () => territory ? { ...territory, pick: record("territory") } : null,
      getHitFromEvent: () => ({ targetType: null }),
      getHoveredFacilityEntryFromEvent: () => facility || null,
      isFacilityDetailsSurfaceActive: () => true,
      applyFacilityInfoCardState: record("facility"),
      renderHoverOverlayIfNeeded: () => {},
      noteRenderAction: () => {},
      clearInspectorLandSelection: record("ordinary"),
      tryOpenCityDossier: () => { calls.push(["city"]); return true; },
      queueTooltipUpdate: () => {},
      appendSpecialZoneVertexFromEvent: record("zone"),
    }),
  });
  return {
    calls, click: (event = {}) => owner.handleClick({ detail: 1, preventDefault() {}, ...event }),
  };
}

test("city inspection works in select and territory inspect, not editing tools or selection gestures", async () => {
  let cancelled = 0;
  const context = clickHarness({ territory: { mode: "inspect", cancelPendingDossier: () => cancelled++ } });
  await context.click();
  assert.equal(cancelled, 1);
  for (const options of [{}, { territory: { mode: "inspect" } }]) {
    const h = clickHarness(options);
    await h.click();
    assert.deepEqual(h.calls, [["city"]]);
  }
  for (const currentTool of ["fill", "eraser", "eyedropper", "special-zone-membership"]) {
    const h = clickHarness({ currentTool });
    await h.click();
    assert.deepEqual(h.calls, [["ordinary"]]);
  }
  for (const key of ["ctrlKey", "shiftKey", "metaKey", "altKey"]) {
    const ordinary = clickHarness();
    await ordinary.click({ [key]: true });
    assert.deepEqual(ordinary.calls, [["ordinary"]]);
    const territory = clickHarness({ territory: { mode: "inspect" } });
    await territory.click({ [key]: true });
    assert.equal(territory.calls[0][0], "territory");
  }
  for (const territory of [{ mode: "edit" }, { mode: "inspect", sampling: true }, { mode: "inspect", busy: true }]) {
    const h = clickHarness({ territory });
    await h.click();
    assert.equal(h.calls[0][0], "territory");
  }
});

test("map drawing and facility interactions keep their existing priority", async () => {
  const drawing = clickHarness({ editor: { specialZoneEditor: { active: true } } });
  await drawing.click();
  assert.equal(drawing.calls[0][0], "zone");
  const facility = clickHarness({ facility: { familyId: "ports" } });
  await facility.click();
  assert.ok(facility.calls.some(([key]) => key === "facility"));
  assert.ok(!facility.calls.some(([key]) => key === "city"));
});

const feature = {
  type: "Feature",
  properties: {
    __city_id: "test-leningrad",
    __city_source: "world_cities",
    __city_dataset_source: "merged",
    __city_display_name_override: { en: "Leningrad", zh: "列宁格勒" },
    __city_base_display_name: { en: "Saint Petersburg", zh: "圣彼得堡" },
    __city_is_admin_capital: true,
    __city_population: 5_000_000,
    __city_scenario_victory_points: 20,
  },
};

test("historic city dossiers keep period names and exclude undated modern population figures", () => {
  const model = buildCityDossierModel({
    feature, name: "列宁格勒", language: "zh", scenarioId: "hoi4_1936",
    countryCode: "SOV", countryName: "苏联", parcelName: "列宁格勒市",
    canLocateParcel: true, coordinates: [30.3158, 59.9386], isCapital: false,
  });
  assert.equal(model.title, "列宁格勒");
  assert.equal(model.cityId, "test-leningrad");
  const values = Object.fromEntries(model.rows.map(({ label, value }) => [label, value]));
  assert.equal(values["现代地名"], "圣彼得堡");
  assert.equal(values["当前国家或政权"], "苏联");
  assert.equal(values["所属地块"], "列宁格勒市");
  assert.equal(values["剧本胜利点"], "20");
  assert.equal(values["坐标"], "59.94° N · 30.32° E");
  assert.ok(!model.rows.some(row => row.label.includes("人口")));
  const host = buildCityDossierModel({
    feature, name: "自定义名称", language: "zh", scenarioId: "hoi4_1936", parcelName: "Saint Petersburg · City",
  });
  assert.equal(host.rows.find(row => row.label === "所属地块").value, "圣彼得堡 · 市区");
  assert.equal(values["地位"], undefined);
  const modern = buildCityDossierModel({
    feature: { ...feature, properties: { ...feature.properties, __city_display_name_override: null } },
    name: "Saint Petersburg", language: "en", scenarioId: "modern_world",
  });
  const modernValues = Object.fromEntries(modern.rows.map(({ label, value }) => [label, value]));
  assert.equal(modernValues.Role, "Administrative centre");
  assert.equal(modernValues["Modern name"], undefined);
  assert.match(modernValues["Population reference"], /year unspecified/);
  const fictional = buildCityDossierModel({
    feature: { ...feature, properties: { ...feature.properties, __city_source: "scenario_city_overrides" } },
    name: "Leningrad", language: "en", scenarioId: "tno_1962", isCapital: true,
  });
  assert.ok(fictional.rows.some(row => row.value === "Capital"));
  assert.ok(!fictional.rows.some(row => row.label.includes("population")));
});

test("city dossier supports focus, Escape, parcel navigation and scenario cleanup", t => {
  const { doc, add } = harness(t);
  const map = add("div", doc.body, "mapContainer");
  const origin = { activeScenarioId: state.activeScenarioId, currentLanguage: state.currentLanguage };
  t.after(() => Object.assign(state, origin));
  state.activeScenarioId = "hoi4_1936";
  state.currentLanguage = "zh";
  let located = 0;
  const open = () => openCityDossier({
    readCity: () => ({ feature, name: state.currentLanguage === "zh" ? "列宁格勒" : "Leningrad",
      scenarioId: "hoi4_1936", language: state.currentLanguage, countryCode: "SOV", parcelId: "A",
      parcelName: "Leningrad", canLocateParcel: true, isCapital: false }),
    isCurrent: () => state.activeScenarioId === "hoi4_1936",
    locate: () => located++,
  });
  t.after(() => doc.querySelector(".city-dossier-close")?.click());
  map.focus();
  open();
  const close = doc.querySelector(".city-dossier-close");
  assert.equal(doc.activeElement, close);
  assert.equal(doc.querySelector(".city-dossier").getAttribute("aria-modal"), "true");
  assert.equal(doc.querySelector("#cityDossierTitle").textContent, "列宁格勒");
  close.fire("keydown", { key: "Escape" });
  assert.equal(doc.querySelector(".city-dossier"), null);
  assert.equal(doc.activeElement, map);
  open();
  const actions = doc.querySelector(".city-dossier-actions");
  assert.deepEqual(actions.children.map(item => item.textContent), ["定位地块", "查看国家档案"]);
  actions.children[0].click();
  assert.equal(located, 1);
  assert.equal(doc.querySelector(".city-dossier"), null);
  open();
  state.currentLanguage = "en";
  emit(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST);
  assert.equal(doc.querySelector("#cityDossierTitle").textContent, "Leningrad");
  state.activeScenarioId = "tno_1962";
  emit(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI);
  assert.equal(doc.querySelector(".city-dossier"), null);
});
