import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { state } from "../js/core/state.js";
import { FileManager } from "../js/core/file_manager.js";
import { stageImportedProjectPatch } from "../js/core/interaction_funnel.js";
import { commitImportedProjectPatch } from "../js/core/interaction_funnel/import_apply_orchestration.js";
import { undoHistory, redoHistory } from "../js/core/history_manager.js";
import { applyUnification, planUnification, unificationCapitals } from "../js/core/scenario/tno_unification.js";
import { getUnificationFlag, normalizeCountryProfileOverrides } from "../js/core/country_profiles.js";
import { resetCountryPolicyLevels } from "../js/core/country_profile_override_commands.js";
import { hasAtlantropaLayers } from "../js/core/scenario/tno_layers.js";
import { uniquifyScenarioDefaultColors } from "../js/core/state/actions/scenario_activation_actions.js";
import { createBorderIdentityResolver } from "../js/core/renderer/border_identity.js";

const read = file => JSON.parse(readFileSync(new URL("../data/scenarios/tno_1962/" + file + ".json", import.meta.url)));
const catalog = { territories: read("unification"), identities: read("unification_identities") };
const { countries } = read("countries");
const { owners } = read("owners.by_feature");
const colors = uniquifyScenarioDefaultColors(Object.fromEntries(Object.entries(countries).map(([tag, entry]) => [tag, entry.color_hex])));
const route = catalog.identities.byTag.WRS.find(item => item.id === "national-wrs_ussr_zhukov");
const region = catalog.territories.regions.find(item => item.id === "russia");
const request = { tag: "WRS", routeId: route.id, cityId: route.capitals[1].cityId, regionId: "russia", rename: true, flag: true };

function opening() {
  return {
    activeScenarioId: "tno_1962", scenarioCountriesByTag: countries, scenarioBaselineOwnersByFeatureId: owners,
    sovereignBaseColors: colors, startupReadonly: false, scenarioApplyInFlight: false,
    countryNameOverrides: {}, countryProfileOverrides: { WRS: { policies: { tax: 1 } } }, capitalOverrides: {},
    historyPast: [], historyFuture: [], landIndex: new Map(), visualOverrides: { unrelated: "#112233" },
  };
}

test("each home country and staged route resolves to the chosen sovereign on the activated palette", () => {
  const target = opening();
  const resolve = createBorderIdentityResolver({
    sovereignBaseColors: colors, getReferenceOwner: id => owners[id], getOverrideColor: id => target.visualOverrides[id],
  });
  for (const [tag, home] of Object.entries(catalog.territories.homeByTag)) {
    for (const item of catalog.identities.byTag[tag] || [null]) {
      const regionId = item?.stage === "national" ? "russia" : item?.stage === "superregional"
        ? (["west_russia", "west_siberia", "southern_urals"].includes(home) ? "western_union" : "eastern_union")
        : home;
      const plan = planUnification(target, catalog, {
        tag, regionId, routeId: item?.id, cityId: item?.capitals[0].cityId, flag: true, rename: true,
      });
      assert.equal(plan.error, undefined, item?.id || tag);
      if (item) {
        assert.equal(plan.flag, item.flag);
        assert.deepEqual(plan.name, item.name);
      }
      for (const id of plan.ids) {
        target.visualOverrides[id] = plan.color;
        assert.equal(resolve(id), tag);
      }
    }
  }
});

test("all regions apply to offscreen parcels and a missing host fails before any change", () => {
  const target = opening();
  for (const r of catalog.territories.regions) {
    const plan = planUnification(target, catalog, { tag: "WRS", regionId: r.id });
    assert.equal(plan.error, undefined, r.id);
    assert.deepEqual(plan.ids, r.ids);
  }
  assert.equal(planUnification(target, catalog, { ...request, regionId: "" }).error, "capital");
  assert.equal(unificationCapitals(target, "WRS", route, region).length, 3);
  assert.equal(planUnification({ ...target, activeScenarioId: "hoi4_1936" }, catalog, request).error, "country");
  assert.equal(planUnification({ ...target, scenarioBaselineOwnersByFeatureId: {} }, catalog, request).error, "coverage");
  assert.equal(planUnification({ ...target, sovereignBaseColors: { WRS: "#111111", SAM: "#111111" } }, catalog, request).error, "color");
  assert.deepEqual(target.visualOverrides, { unrelated: "#112233" });
});

test("a territory plus its identity is one reversible edit, preserving custom policies and unrelated paint", () => {
  Object.assign(state, opening());
  assert.deepEqual(applyUnification(catalog, request), { changed: true, count: region.ids.length });
  assert.equal(state.historyPast.length, 1);
  assert.ok(region.ids.every(id => state.visualOverrides[id].toLowerCase() === colors.WRS.toLowerCase()));
  assert.equal(state.capitalOverrides.WRS.cityId, request.cityId);
  assert.deepEqual(state.countryNameOverrides.WRS, route.name);
  assert.equal(getUnificationFlag(state, "WRS"), route.flag);
  assert.equal(applyUnification(catalog, request).changed, false);
  assert.ok(undoHistory());
  assert.deepEqual(state.visualOverrides, { unrelated: "#112233" });
  assert.deepEqual(state.capitalOverrides, {});
  assert.deepEqual(state.countryNameOverrides, {});
  assert.deepEqual(state.countryProfileOverrides, { WRS: { policies: { tax: 1 } } });
  assert.ok(redoHistory());
  assert.equal(getUnificationFlag(state, "WRS"), route.flag);
  assert.equal(state.capitalOverrides.WRS.cityId, request.cityId);
  resetCountryPolicyLevels("WRS");
  assert.equal(getUnificationFlag(state, "WRS"), route.flag);
  applyUnification(catalog, { tag: "WRS", resetIdentity: true });
  assert.equal(getUnificationFlag(state, "WRS"), "");
  assert.equal(Object.keys(state.visualOverrides).length, region.ids.length + 1);
});

test("project round trip restores geography and route flag, old projects clear both, unsafe URLs never load", () => {
  const target = opening();
  const load = payload => {
    const data = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(payload)));
    const { patch } = stageImportedProjectPatch(data, {
      scenarioState: target, preparedScenario: { staged: { scenarioColorMap: colors } },
      importedOwnershipState: { sovereigntyByFeatureId: owners },
    });
    commitImportedProjectPatch(target, patch);
  };
  const payload = FileManager.buildProjectPayload({ ...target, styleConfig: {},
    atlantropaLayers: { hydrology: true, unknown: true, oldCoast: false },
    countryProfileOverrides: { WRS: { unificationFlag: route.flag } },
  });
  load(payload);
  assert.equal(getUnificationFlag(target, "WRS"), route.flag);
  assert.deepEqual(target.atlantropaLayers, { hydrology: true });
  assert.ok(hasAtlantropaLayers(target));
  assert.equal(hasAtlantropaLayers({ ...target, activeScenarioId: "modern_world" }), false);
  delete payload.layerVisibility.atlantropaLayers;
  delete payload.countryProfileOverrides;
  load(payload);
  assert.deepEqual(target.atlantropaLayers, {});
  assert.equal(getUnificationFlag(target, "WRS"), "");
  for (const unificationFlag of ["https://example.org/f.svg", "data/scenarios/tno_1962/unification_flags/../evil.svg"]) {
    assert.deepEqual(normalizeCountryProfileOverrides({ WRS: { unificationFlag } }), {});
  }
});
