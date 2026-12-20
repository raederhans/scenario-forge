import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prepareScenarioLocalizationState, syncScenarioLocalizationState, syncScenarioLocalizationStateAsync } from "../js/core/scenario/scenario_localization_state.js";
import { state } from "../js/core/state.js";
import { prepareFullLocalizationData } from "../js/core/state/content_state.js";
import { cloneScenarioStateValue } from "../js/core/scenario/shared.js";

const LOCALIZATION_RUNTIME_KEYS = Object.freeze([
  "activeScenarioId", "activeScenarioManifest", "currentLanguage", "cityLayerRevision",
  "baseGeoLocales", "baseGeoAliasToStableKey", "baseCityAliasesData", "worldCitiesData", "ruCityOverrides",
  "scenarioCityOverridesData", "scenarioGeoLocalePatchData", "locales", "geoAliasToStableKey",
]);

let savedRuntimeState = null;
beforeEach(() => {
  savedRuntimeState = { ...state };
});
afterEach(() => {
  for (const key of Object.keys(state)) {
    if (!Object.hasOwn(savedRuntimeState, key)) delete state[key];
  }
  Object.assign(state, savedRuntimeState);
});

function bindRuntimeState(fields) {
  for (const key of LOCALIZATION_RUNTIME_KEYS) state[key] = undefined;
  return Object.assign(state, fields);
}

function optionalCityFixture() {
  const snapshot = {
    activeScenarioId: "optional-city", cityLayerRevision: 0,
    baseGeoLocales: Object.fromEntries(Array.from({ length: 768 }, (_, i) => [`base-${i}`, { en: `Base ${i}` }])),
    baseGeoAliasToStableKey: { alias: "base-0" },
    worldCitiesData: { features: [{ id: "source", properties: { host_feature_id: "HOST" } }] },
    ruCityOverrides: null, scenarioCityOverridesData: null,
    scenarioGeoLocalePatchData: { geo: { EXPLICIT: { en: "Explicit" } } },
    locales: { ui: { old: "UI" }, geo: { old: { en: "Old" } } },
    geoAliasToStableKey: { old: "old" },
  };
  const payload = { cities: { source: { city_id: "source", display_name: { en: "New city" } } } };
  let clock = 0;
  return { snapshot, payload, options: { nowMs: () => ++clock, sliceBudgetMs: 1 } };
}

test("city edits during async preparation cancel publication and preserve the edit", async () => {
  const { snapshot: fields, payload, options } = optionalCityFixture();
  const snapshot = bindRuntimeState(fields);
  const editedCity = { cities: { edit: { display_name: { en: "Edited" } } } };
  let yields = 0;
  assert.equal(await syncScenarioLocalizationStateAsync({ cityOverridesPayload: payload }, {
    ...options, yieldControl: async () => {
      if (++yields !== 2) return;
      snapshot.scenarioCityOverridesData = editedCity;
      snapshot.cityLayerRevision++;
    },
  }), false);
  assert.equal(snapshot.scenarioCityOverridesData, editedCity);
  assert.equal(snapshot.cityLayerRevision, 1);
  assert.deepEqual(snapshot.locales.geo, { old: { en: "Old" } });
});

test("scenario-scoped merges point member aliases at the merged feature only in that scenario", async () => {
  // RU_D, RU_E -> RU_MRG_S, then RU_MRG_S, RU_G -> RU_MRG_T, both scoped to TNO.
  const baseAliasMap = { Zmeinogorsky: "id::RU_D", "Old merge": "id::RU_MRG_S", Barnaul: "id::RU_F" };
  const overrides = { feature_merges: { RU_MRG_T: ["RU_D", "RU_E", "RU_G"] }, feature_redirects: { RU_MRG_S: "RU_MRG_T" } };
  const options = { yieldControl: async () => {} };
  const tno = await prepareScenarioLocalizationState({
    activeScenarioId: "tno_1962", activeScenarioManifest: { hierarchy_overrides: overrides },
  }, { baseGeoLocales: {}, baseAliasMap }, options);
  assert.deepEqual(tno.aliasToStableKey, { Zmeinogorsky: "id::RU_MRG_T", "Old merge": "id::RU_MRG_T", Barnaul: "id::RU_F" });
  const hoi4 = await prepareScenarioLocalizationState({ activeScenarioId: "hoi4_1936", activeScenarioManifest: {} },
    { baseGeoLocales: {}, baseAliasMap }, options);
  assert.deepEqual(hoi4.aliasToStableKey, baseAliasMap);
  assert.equal(baseAliasMap.Zmeinogorsky, "id::RU_D");
});

test("explicit alias redirects take priority over merged members", async () => {
  const stableKeys = ["id::RU_D", "id::RU_E", "id::RU_OLD", "id::RU_KEEP", "plain-alias"];
  const baseAliasMap = Object.fromEntries(stableKeys.map((key, index) =>
    [`alias-${index}`, key]));
  const snapshot = {
    activeScenarioId: "tno_1962",
    activeScenarioManifest: { hierarchy_overrides: {
      feature_merges: { RU_MERGED: ["RU_D", "RU_E"] },
      feature_redirects: { RU_OLD: "RU_MERGED", RU_D: "RU_FINAL" },
    } },
    baseGeoLocales: {}, baseGeoAliasToStableKey: baseAliasMap,
    locales: { ui: {}, geo: {} },
  };
  const result = await prepareScenarioLocalizationState(snapshot);
  assert.equal(result.aliasToStableKey["alias-0"], "id::RU_FINAL");
  assert.equal(result.aliasToStableKey["alias-1"], "id::RU_MERGED");
  assert.equal(result.aliasToStableKey["alias-2"], "id::RU_MERGED");
  assert.equal(result.aliasToStableKey["alias-3"], "id::RU_KEEP");
  assert.equal(result.aliasToStableKey["alias-4"], "plain-alias");
  assert.equal(baseAliasMap["alias-0"], "id::RU_D");
});

test("city translations respect reviewed hosts, hidden places, bank labels and shared districts", async () => {
  const { snapshot } = optionalCityFixture();
  const entries = [
    ["a", "OLD", "New name", { host_feature_id: "NEW" }],
    ["b", "SHARED", "One"], ["c", "SHARED", "Two"], ["d", "SHARED", "One"],
    ["e", "HIDDEN", "Invisible", { hidden: true }], ["f", "BANK", "River city"],
  ];
  snapshot.worldCitiesData.features = entries.map(([id, host]) => ({ id, properties: { host_feature_id: host } }));
  snapshot.scenarioCityOverridesData = { cities: Object.fromEntries(entries.map(([id, , en, extra]) =>
    [id, { city_id: id, display_name: { en }, ...extra }])) };
  snapshot.scenarioGeoLocalePatchData.geo["id::BANK"] = { en: "River city · East bank" };
  snapshot.baseGeoLocales["id::NEW"] = { zh: "旧译" };
  const { geo } = await prepareScenarioLocalizationState(snapshot);
  assert.deepEqual(geo.NEW, { en: "New name", zh: "旧译" });
  assert.equal(geo["id::BANK"].en, "River city · East bank");
  for (const id of ["OLD", "SHARED", "HIDDEN", "BANK"]) assert.equal(geo[id], undefined);
});


test("unchanged owned alias registry reuses a plain immutable snapshot", async () => {
  const original = JSON.parse('{"__proto__":"id::p","constructor":"id::ctor","ordinary":"id::base"}');
  const base = await prepareFullLocalizationData({ aliasToStableKey: original });
  const aliases = base.baseGeoAliasToStableKey;
  assert.notEqual(aliases, original);
  assert.equal(Object.isFrozen(aliases), true);
  const candidate = await prepareScenarioLocalizationState({ activeScenarioId: "empty" },
    { baseGeoLocales: {}, baseAliasMap: aliases });
  assert.equal(candidate.aliasToStableKey, aliases);
  assert.equal(candidate.aliasToStableKey instanceof Object, true);
  assert.equal(Object.getPrototypeOf(candidate.aliasToStableKey), Object.prototype);
  assert.equal(Object.hasOwn(candidate.aliasToStableKey, "__proto__"), true);
  assert.deepEqual(Object.keys(candidate.aliasToStableKey), Object.keys(original));
  assert.deepEqual(JSON.parse(JSON.stringify(candidate.aliasToStableKey)), original);
  assert.deepEqual(structuredClone(candidate.aliasToStableKey), original);
  // The same table is the shared registry, so accidental edits fail closed.
  assert.throws(() => { candidate.aliasToStableKey.ordinary = "changed"; }, TypeError);
  assert.throws(() => { delete candidate.aliasToStableKey.ordinary; }, TypeError);
  original.ordinary = "external";
  assert.equal(aliases.ordinary, "id::base");
});

test("arbitrary caller-owned maps retain independent writable dictionary semantics", async () => {
  const baseAliasMap = { a: "id::a" };
  Object.defineProperty(baseAliasMap, "hidden", { value: "private" });
  Object.freeze(baseAliasMap);
  const candidate = await prepareScenarioLocalizationState({ activeScenarioId: "empty" },
    { baseGeoLocales: {}, baseAliasMap });
  assert.notEqual(candidate.aliasToStableKey, baseAliasMap);
  assert.equal(Object.hasOwn(candidate.aliasToStableKey, "hidden"), false);
  candidate.aliasToStableKey.a = "changed";
  candidate.aliasToStableKey.b = "new";
  delete candidate.aliasToStableKey.b;
  assert.equal(baseAliasMap.a, "id::a");
  assert.equal(Object.hasOwn(baseAliasMap, "b"), false);
});

test("a city alias that restores its base value cancels a simultaneous merge remap", async () => {
  const base = await prepareFullLocalizationData({
    aliasToStableKey: { x: "id::RU_D", "id::RU_D": "id::RU_D", city: "id::RU_D" },
  });
  const candidate = await prepareScenarioLocalizationState({
    activeScenarioId: "city-cancel",
    activeScenarioManifest: { hierarchy_overrides: { feature_merges: { RU_M: ["RU_D", "RU_E"] } } },
    scenarioCityOverridesData: {
      cities: { city: { city_id: "city", stable_key: "id::RU_D", aliases: ["x"] } },
    },
  }, { baseGeoLocales: {}, baseAliasMap: base.baseGeoAliasToStableKey });
  assert.equal(candidate.aliasToStableKey, base.baseGeoAliasToStableKey);
  assert.equal(candidate.aliasToStableKey.x, "id::RU_D");
});

test("geo-only edits reuse the same alias snapshot and a new scenario gets the correct projection", async () => {
  const base = await prepareFullLocalizationData({
    geoLocales: { "id::RU_D": { en: "Base name", zh: "旧名" } },
    aliasToStableKey: { alias: "id::RU_D", untouched: "id::OTHER" },
  });
  const snapshot = bindRuntimeState({
    activeScenarioId: "first", activeScenarioManifest: {
      hierarchy_overrides: { feature_merges: { RU_M: ["RU_D", "RU_E"] } },
    },
    baseGeoLocales: base.baseGeoLocales,
    baseGeoAliasToStableKey: base.baseGeoAliasToStableKey,
    scenarioCityOverridesData: null, worldCitiesData: null, ruCityOverrides: null,
    scenarioGeoLocalePatchData: { geo: { "id::RU_D": { en: "First name" } } },
    cityLayerRevision: 0, locales: { ui: {}, geo: {} }, geoAliasToStableKey: {},
  });
  syncScenarioLocalizationState();
  const previousAliases = snapshot.geoAliasToStableKey;
  const previousGeo = snapshot.locales.geo;
  assert.notEqual(previousAliases, base.baseGeoAliasToStableKey);
  assert.equal(previousAliases.alias, "id::RU_M");
  syncScenarioLocalizationState({ geoLocalePatchPayload: { geo: { "id::RU_D": { zh: "新名" } } } });
  assert.equal(snapshot.geoAliasToStableKey, previousAliases);
  assert.notEqual(snapshot.locales.geo, previousGeo);
  assert.equal(snapshot.locales.geo["id::RU_D"].zh, "新名");
  // Closing the first scenario changes its alias inputs and must discard
  // the projection. An enumerated rollback copy retains independent values.
  const rollbackAliases = cloneScenarioStateValue(previousAliases);
  assert.deepEqual(rollbackAliases, { alias: "id::RU_M", untouched: "id::OTHER" });
  rollbackAliases.alias = "rollback-only";
  assert.equal(previousAliases.alias, "id::RU_M");
  snapshot.activeScenarioId = "second";
  snapshot.activeScenarioManifest = {};
  syncScenarioLocalizationState({ geoLocalePatchPayload: null });
  assert.equal(snapshot.geoAliasToStableKey, base.baseGeoAliasToStableKey);
  assert.equal(snapshot.geoAliasToStableKey.alias, "id::RU_D");
  assert.equal(snapshot.locales.geo["id::RU_D"].en, "Base name");
  assert.equal(base.baseGeoAliasToStableKey.alias, "id::RU_D");
});


test("a redirect-only scenario resolves old aliases without modifying the shared registry", async () => {
  const base = await prepareFullLocalizationData({ aliasToStableKey: { old: "id::OLD", current: "id::CURRENT" } });
  const target = { activeScenarioId: "rcw_1919",
    activeScenarioManifest: { hierarchy_overrides: { feature_redirects: { OLD: "CURRENT" } } } };
  const candidate = await prepareScenarioLocalizationState(target, {
    baseGeoLocales: base.baseGeoLocales, baseAliasMap: base.baseGeoAliasToStableKey,
  });
  assert.deepEqual(candidate.aliasToStableKey, { old: "id::CURRENT", current: "id::CURRENT" });
  assert.equal(base.baseGeoAliasToStableKey.old, "id::OLD");
  const returned = await prepareScenarioLocalizationState({ activeScenarioId: "modern_world" }, {
    baseGeoLocales: base.baseGeoLocales, baseAliasMap: base.baseGeoAliasToStableKey,
  });
  assert.equal(returned.aliasToStableKey, base.baseGeoAliasToStableKey);
});
