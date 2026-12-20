import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { state } from "../js/core/state.js";
import { getTerritoryRegions } from "../js/core/territory_regions.js";

const land = (id, properties = {}) => ({
  type: "Feature", properties: { id, cntr_code: "FR", ...properties },
  geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] },
});
const district = (ids, name = "West") => ({ name_en: name, name_zh: "西部", feature_ids: ids });
function prepare(t, extra = {}) {
  const values = {
    activeScenarioId: "example", activeScenarioManifest: {}, mapSemanticMode: "political",
    scenarioBaselineOwnersByFeatureId: Object.freeze({ a: "FRA", b: "FRA", c: "FRA", d: "FRA", e: "GER" }),
    scenarioCountriesByTag: { FRA: {}, GER: {} }, sovereignBaseColors: { FRA: "#111155", GER: "#557799" },
    currentLanguage: "zh", visualOverrides: {}, scenarioDistrictGroupsData: null, hierarchyData: null,
    landIndex: new Map([["a", land("a")]]), landData: null, landDataFull: null,
    scenarioRuntimeTopologyData: null, runtimePoliticalTopology: null, scenarioBundleCacheById: {},
    ...extra,
  };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, state[key]]));
  Object.assign(state, values);
  t.after(() => Object.assign(state, previous));
}

test("both views resolve the complete scenario district first, preserving distinct geographic levels and aliases", t => {
  const features = ["a", "b", "c", "d", "e"].map(id => land(id));
  prepare(t, {
    scenarioDistrictGroupsData: { tags: { FRA: { districts: { west: district(["a", "a", "c", "e"]) } } } },
    hierarchyData: {
      groups: { FR_north: ["a", "b", "c", "e"] }, labels_zh: { FR_north: "北部" },
      quick_fill: { countries: { FR: { levels: {
        region: { alias: "parent" },
        department: { groups: { sub: { label: "Department", feature_ids: ["a", "b"] } } },
      } } } },
    },
  });
  assert.deepEqual(getTerritoryRegions("a"), [], "a partial land index alone must not offer a partial district");
  state.scenarioRuntimeTopologyData = { objects: { political: { geometries: features.map(f => ({
    type: "Polygon", properties: f.properties, arcs: [],
  })) } } };
  const entries = features.map(feature => ({ id: feature.properties.id, feature }));
  const regions = getTerritoryRegions("a");
  assert.deepEqual(regions.map(({ name, ids }) => [name, ids]), [
    ["西部", ["a", "c"]], ["Department", ["a", "b"]], ["北部", ["a", "b", "c"]],
  ]);
  assert.deepEqual(getTerritoryRegions("a", { entries }), regions);
  state.currentLanguage = "en";
  assert.equal(getTerritoryRegions("c")[0].key, regions[0].key);
  assert.equal(getTerritoryRegions("c")[0].name, "West");
  assert.equal(state.landIndex.size, 1);
});

test("transferred parcels keep their district shape, clipped to the current owner without leaking edits to neighbours", t => {
  const entries = ["a", "b", "c", "d", "e"].map(id => ({ id, feature: land(id) }));
  prepare(t, {
    scenarioDistrictGroupsData: { tags: { FRA: { districts: { west: district(["a", "b", "c"]) } } } },
    hierarchyData: { groups: { FR_west: ["c", "b", "a"] } },
  });
  const pick = id => getTerritoryRegions(id, { entries }).map(group => group.ids);
  assert.deepEqual(pick("a"), [["a", "b", "c"]]);
  state.visualOverrides = { a: "#557799", b: "#557799" };
  assert.deepEqual(pick("a"), [["a", "b"]]);
  assert.deepEqual(pick("c"), []);
  state.visualOverrides = { d: "#557799" };
  assert.deepEqual(pick("a"), [], "the entire country already has its own action");
  state.visualOverrides.e = "#111155";
  assert.deepEqual(pick("a"), [["a", "b", "c"]]);
  state.visualOverrides.a = "#123456";
  assert.deepEqual(pick("a"), []);
});

test("blocked, conflicting, incomplete and stale groups cannot become transfer targets", t => {
  const entries = ["a", "b", "c", "d"].map(id => ({ id, feature: land(id) }));
  const groups = { first: { label: "Part", feature_ids: ["a", "b"] } };
  prepare(t, {
    hierarchyData: {
      groups: { FR_north: ["a", "b"], FR_south: ["b", "c"] },
      quick_fill: { countries: { FR: { levels: {
        blocked: { blocked_parent_groups: ["FR_north"], groups },
        partial: { groups: { first: { ...groups.first, complete: false } } },
        unmapped: { unmapped_feature_ids: ["a"], groups },
      } } } },
    },
    scenarioDistrictGroupsData: { scenario_id: "prior", tags: { FRA: { districts: { one: district(["a", "b"]) } } } },
  });
  assert.deepEqual(getTerritoryRegions("a", { entries }), []);
  state.scenarioDistrictGroupsData = { countries: { FR: { districts: {
    one: district(["a", "b"]), two: district(["b", "c"]),
  } } } };
  assert.deepEqual(getTerritoryRegions("a", { entries }), []);
  state.scenarioDistrictGroupsData = { countries: { FR: { districts: { one: district(["a", "b"]) } } } };
  assert.deepEqual(getTerritoryRegions("a", { entries })[0].ids, ["a", "b"]);
});

test("administrative fallback respects geographic borders, ineligible geometry and explicit no-parent settings", t => {
  const entries = ["a", "b", "c", "d", "e"].map(id => ({
    id, feature: land(id, { admin1_group: "West", cntr_code: id === "d" ? "DE" : "FR" }), selectable: id !== "c",
  }));
  prepare(t);
  const pick = () => getTerritoryRegions("a", { entries });
  assert.deepEqual(pick().map(region => region.ids), [["a", "b"]]);
  assert.deepEqual(getTerritoryRegions("c", { entries }), []);
  state.hierarchyData = { quick_fill: { countries: { FR: { parent_available: false } } } };
  assert.deepEqual(pick(), []);
  state.hierarchyData = null;
  for (const { feature } of entries) feature.properties.admin1_group = "Unknown";
  assert.deepEqual(pick(), []);
});

test("scenario merges and splits determine the geographic group without changing the original hierarchy", t => {
  const entries = ["a", "b", "c", "d"].map(id => ({ id, feature: land(id) }));
  const groups = { FR_north: ["oldA1", "oldA2", "oldBC"] };
  prepare(t, {
    hierarchyData: { groups },
    activeScenarioManifest: { hierarchy_overrides: {
      feature_merges: { a: ["oldA1", "oldA2"] }, feature_splits: { oldBC: ["b", "c"] },
    } },
  });
  const regions = getTerritoryRegions("c", { entries });
  assert.deepEqual(regions.map(group => [group.key, group.ids]), [
    ["original:oldBC", ["b", "c"]],
    ["geographic:FR:parent:FR_north", ["a", "b", "c"]],
  ]);
  assert.deepEqual(groups.FR_north, ["oldA1", "oldA2", "oldBC"]);
});

test("TNO distinguishes the Pilbara district, former state parcel and geographic Western Australia", t => {
  const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
  const manifest = read("data/scenarios/tno_1962/manifest.json");
  const owners = read(manifest.owners_url).owners;
  const entries = Object.keys(owners).filter(id => owners[id] === "AST").map(id => ({
    id, feature: land(id, { cntr_code: "AU" }),
  }));
  prepare(t, {
    activeScenarioId: "tno_1962", activeScenarioManifest: manifest, hierarchyData: read("data/hierarchy.json"),
    scenarioBaselineOwnersByFeatureId: Object.freeze(owners), scenarioDistrictGroupsData: read(manifest.district_groups_url),
  });
  const former = "AU_ADM1_AUS-2651";
  const id = former + "__SPLIT_EAST_PILBARA";
  const groups = getTerritoryRegions(id, { entries });
  const members = new Map(groups.map(group => [group.key, new Set(group.ids)]));
  assert.equal(groups[0].key, "district:AST:state_674");
  const district = members.get(groups[0].key);
  assert.ok(district.has(id) && district.has(former + "__SPLIT_WEST_PILBARA"));
  assert.ok(!district.has(former + "__SPLIT_KIMBERLEY") && !district.has("AU_CITY_PERTH"));
  const original = members.get("original:" + former);
  assert.deepEqual(original, new Set(manifest.hierarchy_overrides.feature_splits[former]));
  const state = members.get("geographic:AU:parent:AU_Western_Australia");
  assert.ok(state.has("AU_CITY_PERTH") && [...original].every(child => state.has(child)));
  for (const group of members.values()) {
    assert.ok(!group.has("AU_REMOTE_INDIAN_OCEAN_TERRITORIES") && !group.has("ISLAND_AU_COCOS"));
  }
});

test("blank maps allow geographic selection in both views without mixing arbitrary paint or loading a subset", t => {
  const entries = ["a", "b", "c"].map(id => ({ id, feature: land(id, { cntr_code: "" }) }));
  prepare(t, {
    activeScenarioId: "blank_base", mapSemanticMode: "blank", scenarioBaselineOwnersByFeatureId: {},
    hierarchyData: { groups: { FR_west: ["a", "b", "c"] } },
    landIndex: new Map(entries.map(({ id, feature }) => [id, feature])),
  });
  assert.deepEqual(getTerritoryRegions("a").map(group => group.ids), [["a", "b", "c"]]);
  assert.deepEqual(getTerritoryRegions("a", { entries }), getTerritoryRegions("a"));
  state.visualOverrides = { b: "#abcdef" };
  assert.deepEqual(getTerritoryRegions("a").map(group => group.ids), [["a", "c"]]);
  assert.deepEqual(getTerritoryRegions("b"), []);
  state.landIndex.delete("c");
  assert.deepEqual(getTerritoryRegions("a"), []);
});

test("Northern Ireland has the same selectable district in both views after its shells and support areas are removed", t => {
  const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
  const manifest = read("data/scenarios/hoi4_1936/manifest.json");
  const owners = read(manifest.owners_url).owners;
  const districts = read(manifest.district_groups_url);
  const members = districts.tags.ENG.districts.state_119.feature_ids;
  const fineIds = members.filter(id => !id.includes("_FB_") && !id.startsWith("GB_NUTS1_"));
  assert.ok(fineIds.includes("UKN06") && fineIds.length < members.length);
  const outside = Object.keys(owners).find(id => owners[id] === "ENG" && id.startsWith("UKC"));
  const detailed = [...fineIds, outside].map(id => land(id, { cntr_code: "GB", __source: "detail" }));
  const support = members.filter(id => id.startsWith("GB_NUTS1_")).map(id => land(id, {
    cntr_code: "GB", detail_tier: "nuts1_basic",
  }));
  prepare(t, {
    activeScenarioId: "hoi4_1936", activeScenarioManifest: manifest,
    scenarioBaselineOwnersByFeatureId: Object.freeze(owners), scenarioDistrictGroupsData: districts,
    landDataFull: { features: [...detailed, ...support] },
    landIndex: new Map(detailed.map(feature => [feature.properties.id, feature])),
  });
  const entries = detailed.map(feature => ({ id: feature.properties.id, feature }));
  for (const options of [{}, { entries }]) {
    const [district] = getTerritoryRegions("UKN06", options);
    assert.equal(district.key, "district:ENG:state_119");
    assert.deepEqual(new Set(district.ids), new Set(fineIds));
  }
});

test("blank source parishes form two named islands, with the same boundaries in both views", t => {
  const hierarchyData = JSON.parse(readFileSync(new URL("../data/hierarchy.json", import.meta.url), "utf8"));
  const entries = Array.from({ length: 14 }, (_, offset) => {
    const id = "BLANK_SOURCE_NE_KNA-" + (5099 + offset);
    return { id, feature: land(id, { cntr_code: "" }) };
  });
  prepare(t, {
    activeScenarioId: "blank_base", mapSemanticMode: "blank", scenarioBaselineOwnersByFeatureId: {},
    hierarchyData, landIndex: new Map(entries.map(({ id, feature }) => [id, feature])),
  });
  const [kitts] = getTerritoryRegions("BLANK_SOURCE_NE_KNA-5107");
  const [nevis] = getTerritoryRegions("BLANK_SOURCE_NE_KNA-5108", { entries });
  assert.deepEqual([kitts.name, kitts.ids.length, nevis.name, nevis.ids.length], ["圣基茨岛", 9, "尼维斯岛", 5]);
  assert.deepEqual(new Set([...kitts.ids, ...nevis.ids]), new Set(state.landIndex.keys()));
  state.currentLanguage = "en";
  assert.equal(getTerritoryRegions(nevis.ids[0])[0].name, "Nevis");
  assert.equal(getTerritoryRegions(kitts.ids[0], { entries })[0].name, "Saint Kitts");
});

test("absent globe siblings block a partial original parcel unless excluded or transferred", t => {
  prepare(t, { activeScenarioManifest: { hierarchy_overrides: { feature_splits: { root: ["a", "b", "c"] } } } });
  const entries = ["a", "b", "d"].map(id => ({ id, feature: land(id) }));
  assert.deepEqual(getTerritoryRegions("a", { entries }), []);
  const disabled = [...entries, { id: "c", feature: land("c"), selectable: false }];
  assert.deepEqual(getTerritoryRegions("a", { entries: disabled }).map(region => region.ids), [["a", "b"]]);
  state.visualOverrides.c = "#557799";
  assert.deepEqual(getTerritoryRegions("a", { entries }).map(region => region.ids), [["a", "b"]]);
  state.visualOverrides = {};
  state.landIndex.set("c", land("c", { interactive: false }));
  assert.deepEqual(getTerritoryRegions("a", { entries }).map(region => region.ids), [["a", "b"]]);
});
