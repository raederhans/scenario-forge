import assert from "node:assert/strict";
import test from "node:test";
import { ColorManager } from "../js/core/color_manager.js";
import { autoFillMap } from "../js/core/map_renderer.js";
import { getProjectCountryBaseColors, restoreProjectCountries, serializeProjectCountries } from "../js/core/project_countries.js";
import { registerColorAsProjectCountry } from "../js/core/project_country_commands.js";
import { createBorderIdentityResolver } from "../js/core/renderer/border_identity.js";
import { state, registerRuntimeHook } from "../js/core/state.js";

const color = "#abc123";

function setup() {
  const parcel = { type: "Feature", id: "N", properties: { id: "N", cntr_code: "FR" },
    geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]] } };
  Object.assign(state, {
    activeScenarioId: "modern_world", landData: { features: [parcel] }, landIndex: new Map([["N", parcel]]),
    scenarioCountriesByTag: { FR: { tag: "FR" } }, countryPalette: {}, countryNameOverrides: {},
    historyPast: [], historyFuture: [], legendLabels: {}, legendColorOrder: [], selectedInspectorCountryCode: "",
    visualOverrides: { N: color }, hoveredId: "", devSelectedHit: null,
  });
  registerRuntimeHook(state, "resolveBorderIdentityFn", createBorderIdentityResolver({
    sovereignBaseColors: () => state.sovereignBaseColors,
    getReferenceOwner: () => "FR",
    getOverrideColor: id => state.visualOverrides[id],
  }));
}

test("auto-fill preserves a project country through a region color collision and reload", async () => {
  setup();
  const reserved = ColorManager.getRegionColor("FR");
  state.visualOverrides.N = reserved;
  assert.equal(registerColorAsProjectCountry(reserved), "P01");
  autoFillMap("region");
  assert.equal(state.sovereignBaseColors.P01, reserved);
  assert.ok(state.sovereignBaseColors.FR);
  assert.notEqual(state.sovereignBaseColors.FR.toLowerCase(), reserved);
  const draft = { activeScenarioId: state.activeScenarioId, scenarioCountriesByTag: {}, sovereignBaseColors: state.sovereignBaseColors };
  restoreProjectCountries(draft, serializeProjectCountries(state));
  assert.equal(draft.countryPalette.P01, reserved);
  delete draft.sovereignBaseColors.P01;
  assert.deepEqual(getProjectCountryBaseColors(draft), {});
});
