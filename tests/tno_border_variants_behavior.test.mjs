import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { state } from "../js/core/state.js";
import { undoHistory, redoHistory } from "../js/core/history_manager.js";
import {
  getResolvedReleasableBoundaryVariant, resolveBoundaryVariantFeatureIds,
  resolveCatalogEntryForTag, resolveVariantUnion, setReleasableBoundaryVariant,
} from "../js/core/releasable_manager.js";
import { migrateScenarioPaintEntries } from "../js/core/sovereignty_manager.js";
import { createScenarioTerritoryController } from "../js/ui/sidebar/scenario_territory_controller.js";

const scenario = "tno_1962";
const data = (name) => JSON.parse(readFileSync(new URL(`../data/scenarios/${scenario}/${name}.json`, import.meta.url)));
const manifest = data("manifest");
const { countries } = data("countries");
const { owners } = data("owners.by_feature");

function setup(t) {
  const saved = { ...state };
  t.after(() => Object.assign(state, saved));
  Object.assign(state, {
    activeScenarioId: scenario, activeScenarioManifest: manifest, scenarioCountriesByTag: { ...countries },
    releasableCatalog: null, scenarioReleasableIndex: { byTag: {} }, releasableBoundaryVariantByTag: {},
    historyPast: [], historyFuture: [], historyMax: 32, visualOverrides: { outside: "#bb6611" },
    scenarioBaselineOwnersByFeatureId: { ...owners }, landIndex: new Map(),
  });
  const controller = createScenarioTerritoryController({
    t: (text) => text, getCountryState: (code) => countries[code],
    getResolvedCountryColor: (country) => country.color_hex,
    render() {}, renderList() {}, showToast() {},
  });
  return (filterToVisibleFeatureIds = (ids) => ({ matchedIds: ids })) =>
    controller.applyScenarioReleasableCoreTerritory({ code: "BRG" }, { filterToVisibleFeatureIds });
}

test("active Burgundy opens on the actual 1962 owners even before the release catalog arrives", (t) => {
  setup(t);
  const entry = resolveCatalogEntryForTag("BRG");
  const selected = getResolvedReleasableBoundaryVariant(entry);
  const variant = (key) => new Set(resolveBoundaryVariantFeatureIds(entry, key));
  const opening = variant(selected.id);
  const northern = variant("current_tno_initial");
  const war = variant("fbw_expanded");
  const maximum = variant("early_maximum");
  assert.deepEqual(opening, new Set(Object.keys(owners).filter((id) => owners[id] === "BRG")));
  assert.ok(northern.size > 0 && northern.size < opening.size && opening.size < war.size && war.size < maximum.size);
  assert.ok(war.has("FR_ARR_75001__SPLIT_RIVE_DROITE"));
  assert.ok(war.has("FR_ARR_76003__SPLIT_NORTH"));
  assert.ok(!maximum.has("FR_ARR_75001__SPLIT_RIVE_GAUCHE"));
  assert.ok(!maximum.has("FR_ARR_76003__SPLIT_SOUTH"));
  assert.deepEqual(new Set(resolveVariantUnion(entry)), maximum);
  assert.ok([...maximum].every((id) => ["BRG", "FRA"].includes(owners[id])));
});

test("switching Burgundy borders repaints France and Burgundy in one reversible edit", (t) => {
  const apply = setup(t);
  setReleasableBoundaryVariant("BRG", "early_maximum");
  assert.equal(apply(), true);
  const previous = { ...state.visualOverrides };
  setReleasableBoundaryVariant("BRG", "current_tno_initial");
  assert.deepEqual(state.visualOverrides, previous);
  assert.equal(apply(), true);
  const smaller = { ...state.visualOverrides };
  assert.equal(smaller.FR_ARR_54003, countries.FRA.color_hex); // Nancy, Burgundy at opening
  assert.equal(smaller.FR_ARR_21002, countries.FRA.color_hex); // Dijon, France at opening
  assert.equal(smaller.BE310, countries.BRG.color_hex);
  assert.equal(smaller.outside, "#bb6611");
  assert.equal(state.scenarioCountriesByTag.BRG.feature_count, countries.BRG.feature_count);
  assert.deepEqual(state.scenarioBaselineOwnersByFeatureId, owners);
  assert.equal(state.historyPast.length, 2);
  assert.equal(undoHistory(), true);
  assert.deepEqual(state.visualOverrides, previous);
  assert.equal(redoHistory(), true);
  assert.deepEqual(state.visualOverrides, smaller);
  assert.equal(apply((ids) => ({ matchedIds: ids.filter((id) => id !== "FR_ARR_21002") })), false);
  assert.deepEqual(state.visualOverrides, smaller);
});

test("paint saved on pre-review precincts reaches all descendants without painting the city", () => {
  const splits = manifest.hierarchy_overrides.feature_splits;
  for (const fid of ["BY_INT_MINSK", "PL_MRG_4a7fdf2f215b", "RU_RAY_50074027B96103137717036"]) {
    const result = migrateScenarioPaintEntries({ [fid]: "#445566" }, {
      sourceScenarioId: scenario, lineageScenarioId: scenario, scenarioManifest: manifest,
      validFeatureIds: new Set(Object.keys(owners)),
    });
    assert.ok(splits[fid].length >= 2);
    assert.deepEqual(result.visualOverrides, Object.fromEntries(splits[fid].map((id) => [id, "#445566"])));
    assert.equal(result.migratedEntries, 1);
  }
});

test("another catalog's Burgundy default cannot replace an opening border or saved choice", (t) => {
  setup(t);
  const earlier = { ...countries.BRG, default_boundary_variant_id: "current_tno_initial" };
  assert.equal(getResolvedReleasableBoundaryVariant(earlier).id, "current_tno_initial");
  assert.equal(getResolvedReleasableBoundaryVariant(countries.BRG).id, "tno_1962_opening");
  assert.deepEqual(state.releasableBoundaryVariantByTag, {});
  setReleasableBoundaryVariant("BRG", "fbw_expanded");
  getResolvedReleasableBoundaryVariant({ ...earlier, boundary_variants: earlier.boundary_variants.slice(0, 2) });
  assert.equal(getResolvedReleasableBoundaryVariant(countries.BRG).id, "fbw_expanded");
});
