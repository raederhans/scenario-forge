import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getCountryGroupSystems } from "../js/core/country_group_provider.js";
import { createQuickFillHierarchyResolver } from "../js/core/quick_fill_hierarchy.js";

function fixture(extra = {}) {
  return {
    runtimeState: {
      activeScenarioId: "example",
      hierarchyData: {
        groups: { DE_north: ["a", "b"], DE_south: ["c"] },
        labels: { DE_north: "North", DE_south: "South" },
      },
      scenarioDistrictGroupsData: {
        tags: { GER: { districts: {
          one: { name_en: "District One", name_zh: "第一大区", feature_ids: ["a", "b", "outside"] },
          two: { name_en: "District Two", feature_ids: ["c"] },
        } } },
      },
      ...extra,
    },
    ownerCode: "GER", groupingCode: "DE",
    getOwnerCode: (id) => ["a", "outside"].includes(id) ? "GER" : "OTHER",
  };
}

test("scenario districts precede geographic groups and both are clipped to reference ownership", () => {
  const systems = getCountryGroupSystems(fixture());
  assert.deepEqual(systems.map((system) => system.id), ["scenario_districts", "geographic"]);
  assert.deepEqual(systems[0].groups.map(group => group.children), [["a", "outside"]]);
  assert.deepEqual(systems[1].groups.map(group => group.children), [["a"]]);
});

test("no scenario and blank mode return only untrimmed geography", () => {
  for (const extra of [{ activeScenarioId: "" }, { mapSemanticMode: "blank" }]) {
    const input = fixture(extra);
    input.getOwnerCode = () => { throw new Error("must not clip"); };
    const systems = getCountryGroupSystems(input);
    assert.deepEqual(systems.map((system) => system.id), ["geographic"]);
    assert.deepEqual(systems[0].groups.map((group) => group.children), [["a", "b"], ["c"]]);
  }
});

test("modern Russia drills down and fills Crimea using its starting owners", () => {
  const load = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
  const manifest = load("data/scenarios/modern_world/manifest.json");
  const owners = load(manifest.owners_url).owners;
  const state = {
    activeScenarioId: "modern_world",
    activeScenarioManifest: manifest,
    hierarchyData: load("data/hierarchy.json"),
    scenarioBaselineOwnersByFeatureId: owners,
    scenarioDistrictGroupsData: load(manifest.district_groups_url),
  };
  const [system] = getCountryGroupSystems({
    runtimeState: state, ownerCode: "RU", groupingCode: "RU", getOwnerCode: id => owners[id],
  });
  assert.equal(system.id, "scenario_districts");
  const crimea = system.groups.find(group => group.labelZh === "克里米亚共和国");
  const simferopol = "UA_RAY_74538382B84040377374615";
  assert.ok(crimea.children.includes(simferopol));
  state.landIndex = new Map(Object.keys(owners).filter(id => id.startsWith("UA_") && !id.startsWith("UA_SHELL_FB_"))
    .map(id => [id, { properties: { id, cntr_code: "UA" } }]));
  const resolver = createQuickFillHierarchyResolver(state, {
    getFeatureCountryCodeNormalized: feature => feature.properties.cntr_code,
    shouldExcludePoliticalInteractionFeature: () => false,
  });
  const fill = resolver.resolve(state.landIndex.get(simferopol), simferopol, "parent");
  assert.equal(fill.status, "ready");
  assert.deepEqual(new Set(fill.targetIds), new Set(crimea.children));
  assert.ok(fill.targetIds.every(id => owners[id] === "RU"));
});



test("inspector exposes reviewed explicit levels and supplemental overseas regions", () => {
  const input = fixture({ activeScenarioId: "blank_base", mapSemanticMode: "blank" });
  input.runtimeState.hierarchyData = {
    groups: { NO_coast: ["a"] }, labels: { NO_coast: "Coast" },
    quick_fill: { countries: { NO: { default_level: "nuts2", levels: {
      nuts2: { label: "Statistical region", groups: { NO_NUTS2_NO09: { label: "Arctic", feature_ids: ["b"] } } },
    } } }, scope_groups: { blank_base: {
      groups: { NO_Bouvet: { label: "Bouvet", feature_ids: ["c"] } },
    } } },
  };
  input.groupingCode = "NO";
  const systems = getCountryGroupSystems(input);
  assert.deepEqual(systems.map(system => system.id), ["geographic", "geographic:parent"]);
  assert.deepEqual(systems[0].groups.map(group => group.children), [["b"]]);
  assert.deepEqual(systems[1].groups.map(group => group.children), [["c"], ["a"]]);
});
