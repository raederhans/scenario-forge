import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { createQuickFillHierarchyResolver, getQuickFillGeography } from "../js/core/quick_fill_hierarchy.js";
import { getCountryCode } from "../js/core/feature_identity.js";
import { createPoliticalCollectionOwner } from "../js/core/renderer/political_collection_owner.js";
import { createRuntimePoliticalFeaturePolicy } from "../js/core/renderer/political_feature_policy.js";
import { createFillTargetPolicy } from "../js/core/renderer/fill_target_policy.js";
import { getPoliticalAggregateIds } from "../js/core/renderer/political_aggregate_tiers.js";

function fixture() {
  const features = ["a", "b", "c"].map((id) => ({ properties: { id, cntr_code: "CN", admin1_group: "direct" } }));
  const state = {
    hierarchyData: { groups: { CN_north: ["a", "b"], CN_south: ["c"] } },
    landIndex: new Map(features.map((f) => [f.properties.id, f])),
    countryToFeatureIds: new Map([["CN", ["a", "b", "c"]]]),
    currentTool: "fill", interactionGranularity: "subdivision", batchFillScope: "parent",
    scenarioBaselineOwnersByFeatureId: {}, activeScenarioId: "", parentGroupByFeatureId: new Map(),
  };
  const helpers = {
    getAdmin1Group: (f) => f?.properties.admin1_group,
    getFeatureCountryCodeNormalized: (f) => f?.properties.cntr_code,
    getFeatureInteractionCountryCodeNormalized: (f, id) => state.scenarioBaselineOwnersByFeatureId[id] || f.properties.cntr_code,
    shouldExcludePoliticalInteractionFeature: (f) => f?.properties.interactive === false,
  };
  const resolver = createQuickFillHierarchyResolver(state, helpers);
  const policy = createFillTargetPolicy(state, helpers);
  return { state, features, resolver, policy, helpers, resolve: (id = "a", scope = "parent") => resolver.resolve(state.landIndex.get(id), id, scope) };
}

test("semantic parents do not depend on visible border cache or minimum group size", () => {
  const f = fixture();
  f.state.parentGroupByFeatureId = new Map([["a", "wrong"]]);
  assert.deepEqual(f.resolve().targetIds, ["a", "b"]);
  assert.deepEqual(f.resolve("c").targetIds, ["c"]);
  const plan = f.policy.buildDoubleClickBatchPlan(f.features[2], "c");
  assert.deepEqual(plan.targetIds, ["c"]);
  assert.equal(plan.fallbackToCountry, false);
});

test("a territory outside the statistical series retains its own administrative selection", () => {
  const { state, resolve } = fixture();
  state.hierarchyData.quick_fill = { countries: { CN: { default_level: "nuts2", levels: {
    nuts2: { groups: { sample: { feature_ids: ["a"] } }, unmapped_feature_ids: ["c"] },
  } } } };
  assert.deepEqual(resolve("c").targetIds, ["c"]);
  assert.equal(resolve("c", "level:nuts2").status, "unsupported_level");
  assert.equal(resolve("b", "level:nuts2").status, "missing_membership");
  assert.deepEqual(resolve("a", "level:nuts2").targetIds, ["a"]);
});

test("upper levels reuse projected parents, preserve the default and reject incomplete regions", () => {
  const f = fixture();
  const configure = parents => {
    const statistical = { groups: { CN_both: { label: "Both", label_zh: "两区", parent_groups: parents } } };
    f.state.hierarchyData = { ...f.state.hierarchyData, quick_fill: {
      countries: { CN: { levels: { statistical } } },
    } };
  };
  f.state.currentLanguage = "zh";
  configure(["CN_north", "CN_south"]);
  assert.deepEqual(f.resolve().targetIds, ["a", "b"]);
  const result = f.resolve("a", "level:statistical");
  assert.deepEqual(result.targetIds, ["a", "b", "c"]);
  assert.equal(result.label, "两区");
  configure(["CN_north", "CN_missing"]);
  assert.equal(f.resolve("a", "level:statistical").status, "incomplete_group");
});

test("duplicate membership blocks the entire conflicting group", () => {
  const f = fixture();
  f.state.hierarchyData = { groups: { CN_first: ["a", "b"], CN_second: ["b", "c"] } };
  assert.equal(f.resolve().status, "conflict");
  assert.equal(f.resolve("b").status, "conflict");
});

test("parent fill is intersected with the read-only scenario group", () => {
  const f = fixture();
  f.state.activeScenarioId = "hoi4_1936";
  f.state.scenarioBaselineOwnersByFeatureId = { a: "CHI", b: "JAP", c: "CHI" };
  assert.deepEqual(f.resolve().targetIds, ["a"]);
  assert.deepEqual(f.resolve("a", "country").targetIds, ["a", "c"]);
  f.state.scenarioBaselineOwnersByFeatureId.b = "CHI";

  assert.deepEqual(f.resolve("a", "country").targetIds, ["a", "b", "c"]);
});

test("numeric opening tags use localized districts and reject overlapping or stale editions", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "tno_1962";
  state.currentLanguage = "zh";
  state.scenarioBaselineOwnersByFeatureId = { a: "OE03", b: "OE03", c: "OE03" };
  const north = { name_en: "Minsk", name_zh: "明斯克", feature_ids: ["c", "a"] };
  const setDistricts = (districts, scenario_id = "tno_1962") => {
    state.scenarioDistrictGroupsData = { scenario_id, tags: { OE03: { districts } } };
  };
  setDistricts({ north });
  assert.deepEqual(resolve().targetIds, ["a", "c"]);
  assert.equal(resolve().label, "明斯克");
  assert.equal(resolve().level, "scenario_district");
  state.currentLanguage = "en";
  assert.equal(resolve("c").label, "Minsk");
  assert.equal(resolve("b").status, "missing_membership");
  setDistricts({ north, east: { feature_ids: ["b", "c"] } });
  for (const id of ["a", "b", "c"]) {
    assert.equal(resolve(id).status, "conflict");
    assert.deepEqual(resolve(id).targetIds, []);
  }
  setDistricts({ north }, "hoi4_1936");
  assert.equal(resolve().status, "stale_scenario");
});

test("overlapping island and port coverage waits for each complete editable layer", () => {
  const island = "CN_CITY_17275852B14733597733322";
  const port = "CN_CITY_17275852B66204891178522";
  const base = [island, port, "CN_CITY_17275852B29365851049062"];
  const hk = Array.from({ length: 18 }, (_, i) => "HK_ADM1_HKG-" + (5153 + i));
  const tw = [1156, 1158, ...Array.from({ length: 15 }, (_, i) => 1160 + i), 1176, 1177].map(i => "TWN-" + i);
  const excluded = (detail, disabled = "") => getPoliticalAggregateIds(
    [...base, ...detail].map(id => ({ properties: { id, interactive: id !== disabled } })),
  );
  assert.deepEqual(excluded([...tw.slice(1), ...hk.slice(1)]), new Set());
  assert.deepEqual(excluded([...tw, ...hk], hk[4]), new Set([island]));
  assert.deepEqual(excluded([...hk, ...tw.slice(1)]), new Set([port]));
  assert.deepEqual(excluded([...hk, ...tw]), new Set([island, port]));
});

test("a dedicated archipelago takes over only its own loaded backing", () => {
  const kinmen = "CN_CITY_17275852B81539652141986";
  const aland = "FI200";
  const wrap = (id, interactive = true) => ({ properties: { id, interactive } });
  const base = [wrap(kinmen), wrap(aland)];
  assert.deepEqual(getPoliticalAggregateIds(base), new Set());
  assert.deepEqual(getPoliticalAggregateIds([...base, wrap("AX")]), new Set([aland]));
  assert.deepEqual(getPoliticalAggregateIds([...base, wrap("AX", false), wrap("TWN-3415")]), new Set([kinmen]));
  assert.deepEqual(getPoliticalAggregateIds([...base, wrap("TWN-3415"), wrap("AX")]), new Set([kinmen, aland]));
});

test("unloaded scenario members prevent partial fill, absent scenario IDs do not", () => {
  const f = fixture();
  f.state.activeScenarioId = "hoi4_1936";
  f.state.scenarioBaselineOwnersByFeatureId = { a: "CHI", b: "CHI", c: "CHI" };
  f.state.landIndex.delete("b");
  assert.equal(f.resolve().status, "loading");
  assert.equal(f.resolve("a", "country").status, "loading");
  delete f.state.scenarioBaselineOwnersByFeatureId.b;
  assert.deepEqual(f.resolve().targetIds, ["a"]);
});

test("original parcels use declared outer splits, preserve districts and wait for all same-owner members", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "example";
  state.scenarioBaselineOwnersByFeatureId = { a: "A", b: "B", c: "A" };
  state.activeScenarioManifest = { hierarchy_overrides: { feature_splits: {
    inner: ["a", "b"], outer: ["a", "b", "c"],
  } } };
  state.scenarioDistrictGroupsData = { tags: { A: { districts: { d: { feature_ids: ["a"] } } } } };
  assert.deepEqual(resolve().targetIds, ["a"]);
  assert.deepEqual(resolve("a", "level:original").targetIds, ["a", "c"]);
  state.scenarioDistrictGroupsData = null;
  state.hierarchyData = {};
  for (const feature of state.landIndex.values()) feature.properties.admin1_group = "";
  assert.equal(resolve().groupId, "outer");
  assert.deepEqual(resolve("c").targetIds, ["a", "c"]);
  state.landIndex.delete("c");
  assert.equal(resolve().status, "loading");
  assert.deepEqual(resolve("a", "level:original").missingIds, ["c"]);
  state.activeScenarioId = "tno_1962";
  assert.equal(resolve().status, "scenario_level_unavailable");
});

test("overlapping splits, stale manifests and undeclared siblings never widen quick fill", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "example";
  state.mapSemanticMode = "blank";
  state.activeScenarioManifest = { hierarchy_overrides: { feature_splits: { one: ["a", "b"], two: ["b", "c"] } } };
  for (const id of ["a", "b", "c"]) assert.deepEqual(resolve(id, "level:original").targetIds, []);
  state.activeScenarioManifest = { scenario_id: "other", hierarchy_overrides: { feature_splits: { one: ["a", "b"] } } };
  assert.deepEqual(resolve("a", "level:original").targetIds, []);
  state.activeScenarioManifest = { scenario_id: "example", hierarchy_overrides: { feature_splits: { one: ["a", "c"] } } };
  assert.deepEqual(resolve("a", "level:original").targetIds, ["a", "c"]);
  assert.deepEqual(resolve("a", "parent").targetIds, ["a", "b"]);
  assert.equal(resolve("b", "level:original").status, "missing_membership");
});

test("blank membership uses a projected geographic ID, independent of ID prefix and owner", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "blank_base";
  state.mapSemanticMode = "blank";
  state.hierarchyData = { groups: { CN_asia: ["old", "c"] } };
  state.activeScenarioManifest = { hierarchy_overrides: { feature_splits: { old: ["a", "b"] } } };
  for (const feature of state.landIndex.values()) feature.properties.cntr_code = "XX";
  assert.deepEqual(resolve().targetIds, ["a", "b", "c"]);
  assert.deepEqual(resolve("a", "level:original").targetIds, ["a", "b"]);
  assert.deepEqual(state.scenarioBaselineOwnersByFeatureId, {});
  state.activeScenarioManifest = {};
  assert.deepEqual(resolve().targetIds, []);
});

test("noninteractive shells, hidden sectors and suppressed aggregates do not block real members", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "example";
  const shell = "RU_ARCTIC_FB_32";
  const aggregate = "GB_NUTS1_UKC";
  state.scenarioBaselineOwnersByFeatureId = { a: "ENG", b: "ENG", [shell]: "ENG", [aggregate]: "ENG", hidden: "ENG" };
  const members = ["a", shell, "b", aggregate, "hidden"];
  state.scenarioDistrictGroupsData = { tags: { ENG: { districts: { d: { feature_ids: members } } } } };
  const coarse = { properties: { id: aggregate, cntr_code: "GB", detail_tier: "nuts1_basic" } };
  const hidden = { properties: { id: "hidden", interactive: false } };
  const leaf = { properties: { id: "a", cntr_code: "GB", __source: "detail" } };
  state.landDataFull = { features: [leaf, state.landIndex.get("b"), coarse, hidden] };
  assert.deepEqual(resolve().targetIds, ["a", "b"]);
  assert.deepEqual(resolve("a", "country").targetIds, ["a", "b"]);
  state.landIndex.delete("b");
  assert.deepEqual(resolve().missingIds, ["b"]);
  state.landDataFull = { features: [coarse, hidden] };
  assert.deepEqual(new Set(resolve().missingIds), new Set(["b", aggregate]));
});

test("statistical labels only describe same-owner targets, and regional names follow the UI language", () => {
  const { state, features, policy, resolve } = fixture();
  state.activeScenarioId = "example";
  state.scenarioBaselineOwnersByFeatureId = { a: "A", b: "B", c: "A" };
  state.hierarchyData = { quick_fill: { countries: { CN: { levels: {
    nuts2: { groups: { r: { label: "NUTS 2 · ITC1", feature_ids: ["a", "b", "c"] } } },
    ne_region: { groups: { n: { label: "Central Thailand", label_zh: "泰国中部", feature_ids: ["a", "c"] } } },
  } } } } };
  features.forEach((feature, index) => { feature.properties.name = ["Westshire", "Foreignshire", "Eastshire"][index]; });
  const plan = policy.buildDoubleClickBatchPlan(features[0], "a", "level:nuts2");
  assert.equal(plan.groupLabel, "NUTS 2 · ITC1 · Westshire, Eastshire");
  assert.equal(resolve("a", "level:ne_region").label, "Central Thailand");
  state.currentLanguage = "zh";
  assert.equal(resolve("a", "level:ne_region").label, "泰国中部");
  assert.equal(policy.buildDoubleClickBatchPlan(features[0], "a", "level:nuts2").groupLabel, "统计区 ITC1 · Westshire、Eastshire");
});

test("a direct region stays ahead of a wider statistical region, also after stripping blank-map attributes", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "blank_base";
  state.mapSemanticMode = "blank";
  state.hierarchyData = { quick_fill: { countries: { DK: { default_level: "nuts2", levels: {
    nuts2: { groups: { DK03: { feature_ids: ["a", "b", "c"] } } },
    admin1: { status: "partial", groups: { Sydjylland: { feature_ids: ["a", "b"] } } },
  } } } } };
  assert.deepEqual(resolve().targetIds, ["a", "b"]);
  assert.deepEqual(resolve("a", "level:nuts2").targetIds, ["a", "b", "c"]);
  assert.deepEqual(resolve("c").targetIds, ["a", "b", "c"]);
  assert.deepEqual(resolve("c", "level:admin1").targetIds, []);
});

test("restored districts join projected parents only on the ownerless blank map", () => {
  const { state, resolve } = fixture();
  state.activeScenarioId = "blank_base";
  state.mapSemanticMode = "blank";
  state.hierarchyData = {
    groups: { IN_Assam: ["old"] },
    quick_fill: {
      countries: { IN: { default_level: "state", levels: { state: { alias: "parent" } } } },
      blank_base_groups: { IN_Assam: { feature_ids: ["c"] } },
    },
  };
  state.activeScenarioManifest = { hierarchy_overrides: { feature_splits: { old: ["a", "b"] } } };
  for (const feature of state.landIndex.values()) feature.properties.cntr_code = "IN";
  assert.deepEqual(resolve("c").targetIds, ["a", "b", "c"]);
  assert.deepEqual(resolve("a", "level:state").targetIds, ["a", "b", "c"]);
  state.landIndex.delete("c");
  assert.equal(resolve("a").status, "loading");
  state.activeScenarioId = "";
  state.mapSemanticMode = "political";
  assert.deepEqual(resolve("a").targetIds, ["a", "b"]);
  assert.deepEqual(state.hierarchyData.groups.IN_Assam, ["old"]);
});

test("original parcels follow transfers and the pre-paint seed, while country and parent retain the baseline", () => {
  const { state, policy, resolve, features } = fixture();
  Object.assign(state, {
    activeScenarioId: "example", activeScenarioManifest: { hierarchy_overrides: { feature_splits: { root: ["a", "b", "c"] } } },
    scenarioBaselineOwnersByFeatureId: { a: "A", b: "A", c: "B" }, sovereignBaseColors: { A: "#123456", B: "#223344" },
    visualOverrides: { b: "#223344", c: "#123456" }, batchFillScope: "level:original",
  });
  assert.deepEqual(resolve("a", "country").targetIds, ["a", "b"]);
  assert.deepEqual(resolve("a", "parent").targetIds, ["a", "b"]);
  assert.deepEqual(resolve("a", "level:original").targetIds, ["a", "c"]);
  const seed = policy.captureOriginalSeed("a");
  state.visualOverrides.a = "#abcdef";
  assert.equal(resolve("a", "level:original").status, "missing_owner");
  assert.equal(policy.isDoubleClickBatchEligible({ id: "a" }, features[0], {}, seed), true);
  assert.deepEqual(policy.buildDoubleClickBatchPlan(features[0], "a", "level:original", undefined, seed).targetIds, ["a", "c"]);
  state.landIndex.delete("c");
  assert.equal(policy.resolveQuickFillPlan(features[0], "a", "level:original", undefined, seed).status, "loading");
});

test("blank country clicks unite source recoveries and ordinary geography even without a hierarchy", () => {
  const { state, helpers } = fixture();
  const ids = ["UG_ADM1_A", "UG_ADM1_B", "UG_ADM1_C", "UG_ADM1_D", "BLANK_SOURCE_NE_UGA-2631", "BLANK_SOURCE_NE_UGA-5598"];
  Object.assign(state, { mapSemanticMode: "blank", activeScenarioId: "blank_base", hierarchyData: null,
    interactionGranularity: "country", landIndex: new Map(), countryToFeatureIds: new Map() });
  for (const id of [...ids, "BLANK_SOURCE_NE_MEX+99?"]) {
    const feature = { properties: { id } };
    const key = getCountryCode(feature);
    state.landIndex.set(id, feature);
    if (!state.countryToFeatureIds.has(key)) state.countryToFeatureIds.set(key, []);
    state.countryToFeatureIds.get(key).push(id);
  }
  const policy = createFillTargetPolicy(state, { ...helpers, getFeatureCountryCodeNormalized: getCountryCode });
  for (const id of ids) assert.deepEqual(policy.resolveInteractionTargetIds(state.landIndex.get(id), id), ids);
});

test("water and hidden Atlantropa land never block country fill, but visible missing geometry still does", () => {
  const { state, helpers, features } = fixture();
  Object.assign(state, { activeScenarioId: "tno_1962", scenarioBaselineOwnersByFeatureId: { a: "A", b: "A", c: "A" } });
  features[1].properties.atl_interactive = features[2].properties.atl_interactive = true;
  features[1].properties.atl_render_layer = "water";
  features[2].properties.atl_render_layer = "shoal";
  state.scenarioAtlantropaData = { features: features.slice(1) };
  state.landIndex.delete("b");
  const policy = createRuntimePoliticalFeaturePolicy(state);
  const resolver = createQuickFillHierarchyResolver(state, { ...helpers,
    shouldExcludePoliticalInteractionFeature: policy.shouldExcludePoliticalInteractionFeature });
  const fill = () => resolver.resolve(features[0], "a", "country");
  assert.deepEqual(fill().targetIds, ["a", "c"]);
  state.landIndex.delete("c");
  assert.deepEqual(fill().missingIds, ["c"]);
  state.showScenarioAtlantropa = false;
  assert.deepEqual(fill().targetIds, ["a"]);
  state.scenarioAtlantropaData = null;
  assert.deepEqual(fill().missingIds, ["b", "c"]);
});

test("a dated region respects split footprints, owner boundaries, and the scenario default", () => {
  const { state, resolve } = fixture();
  const read = path => JSON.parse(readFileSync(new URL("../data/" + path, import.meta.url), "utf8"));
  const manifest = read("scenarios/hoi4_1936/manifest.json");
  const split = manifest.hierarchy_overrides.feature_splits["AFG-1749"];
  const ids = [...split, "AFG-1741", "AFG-1742"];
  Object.assign(state, {
    activeScenarioId: "hoi4_1936", activeScenarioManifest: manifest, currentLanguage: "zh",
    hierarchyData: read("hierarchy.json"),
    scenarioBaselineOwnersByFeatureId: Object.fromEntries(ids.map(id => [id, id === "AFG-1742" ? "IRN" : "AFG"])),
    landIndex: new Map(ids.map(id => [id, { properties: { id, cntr_code: "AF" } }])),
  });
  assert.deepEqual(resolve(split[0]).targetIds, split);
  const region = resolve(split[0], "level:regional_series");
  assert.equal(region.label, "西部 · 2016–17 年生活状况调查统计区");
  assert.deepEqual(new Set(region.targetIds), new Set([...split, "AFG-1741"]));
  state.scenarioDistrictGroupsData = { tags: { AFG: { districts: { d: { feature_ids: [split[0]] } } } } };
  assert.deepEqual(resolve(split[0]).targetIds, [split[0]]);
  state.scenarioDistrictGroupsData = null;
  state.activeScenarioId = "tno_1962";
  state.activeScenarioManifest = null;
  assert.equal(resolve("AFG-1741").status, "scenario_level_unavailable");
});

test("unreviewed upper geography never silently becomes a whole-country fill", () => {
  const f = fixture();
  f.state.hierarchyData = { quick_fill: { countries: {
    CN: { parent_available: false, country_fallback: false, levels: {} },
  } } };
  assert.equal(f.resolve().status, "no_parent_level");
  assert.equal(f.policy.buildDoubleClickBatchPlan(f.features[0], "a", "parent"), null);
  assert.deepEqual(f.policy.buildDoubleClickBatchPlan(f.features[0], "a", "country").targetIds, ["a", "b", "c"]);
});



test("scenario owner codes cannot replace reviewed geographic membership", () => {
  const f = fixture();
  f.state.activeScenarioId = "tno_1962";
  for (const feature of f.features) feature.properties.cntr_code = "NCP";
  f.state.scenarioBaselineOwnersByFeatureId = { a: "NCP", b: "NCP", c: "OTHER" };
  f.state.hierarchyData.quick_fill = { countries: { CN: {
    default_level: "province", levels: { province: { label: "Province", alias: "parent" } },
  } } };
  const result = f.resolve("a", "level:province");
  assert.equal(getQuickFillGeography(f.state, "a", "NCP"), "CN");
  assert.equal(result.countryCode, "CN");
  assert.deepEqual(result.targetIds, ["a", "b"]);
  assert.deepEqual(f.resolve("a", "country").targetIds, ["a", "b"]);
});


test("scope-specific reviewed parents replace mixed projected members without affecting the shared source", () => {
  const f = fixture();
  f.state.activeScenarioId = "modern_world";
  f.state.scenarioBaselineOwnersByFeatureId = { a: "CN", b: "CN", c: "CN" };
  f.state.activeScenarioManifest = { hierarchy_overrides: { feature_splits: { old: ["a", "b"] } } };
  const shared = { groups: { CN_north: ["old"], CN_south: ["old", "c"] }, quick_fill: {
    scope_groups: { modern_world: { remove_ids: ["a", "b"],
      groups: { CN_north: { feature_ids: ["a"] }, CN_south: { feature_ids: ["b"] } },
      no_parent_feature_ids: ["c"],
    } },
  } };
  f.state.hierarchyData = shared;
  assert.deepEqual(f.resolve("a").targetIds, ["a"]);
  assert.deepEqual(f.resolve("b").targetIds, ["c", "b"]);
  const missing = f.resolve("c");
  assert.equal(missing.status, "no_parent_level");
  assert.equal(missing.countryFallback, false);
  assert.deepEqual(shared.groups.CN_north, ["old"]);
  assert.deepEqual(shared.groups.CN_south, ["old", "c"]);
});



test("primary-source Cuba provinces remain interactive and have an explicit geographic parent", () => {
  const ids = ["CU__SPLIT_HAVANA", "CU__SPLIT_ARTEMISA", "CU__SPLIT_CAMAGUEY"];
  const [a, b, c] = ids.map(id => ({ type: "Polygon", properties: { id, __source: "primary" } }));
  const state = {
    activeScenarioId: "blank_base", mapSemanticMode: "blank", landIndex: new Map(),
    countryToFeatureIds: new Map([["CU", ids]]), scenarioBaselineOwnersByFeatureId: {},
    hierarchyData: { groups: {}, quick_fill: { countries: { CU: { parent_available: false, levels: {} } },
      scope_groups: { blank_base: {
        groups: { CU_West: { feature_ids: ids.slice(0, 2) }, CU_Central: { feature_ids: [ids[2]] } },
        levels: { CU: { geographic_region: { label: "Geographic region", alias: "parent", groups: {} } } },
      } } } },
  };
  const policy = createRuntimePoliticalFeaturePolicy(state);
  const collection = createPoliticalCollectionOwner({ state, helpers: {
    getFeatureId: feature => feature.properties.id, getFeatureCountryCodeNormalized: getCountryCode,
    isPoliticalInteractionRenderableFeature: policy.isPoliticalInteractionRenderableFeature,
  } });
  state.landDataFull = { type: "FeatureCollection", features: [a, b, c] };
  const interactive = collection.buildInteractiveLandData(state.landDataFull);
  assert.equal(interactive.features.length, 3);
  for (const feature of interactive.features) state.landIndex.set(feature.properties.id, feature);
  const resolver = createQuickFillHierarchyResolver(state, {
    getFeatureCountryCodeNormalized: getCountryCode, getAdmin1Group: () => "",
    shouldExcludePoliticalInteractionFeature: policy.shouldExcludePoliticalInteractionFeature,
  });
  assert.deepEqual(resolver.resolve(a, ids[0], "parent").targetIds, ids.slice(0, 2));
  assert.deepEqual(resolver.resolve(a, ids[0], "level:geographic_region").targetIds, ids.slice(0, 2));
  assert.deepEqual(resolver.resolve(c, ids[2], "parent").targetIds, [ids[2]]);
});
