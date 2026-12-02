import assert from "node:assert/strict";
import test from "node:test";
import { createScenarioContextBarController } from "../js/ui/toolbar/scenario_context_bar_controller.js";

test("active country uses the project name or a single country code", () => {
  const runtimeState = {
    ui: {},
    activeSovereignCode: "P01",
    scenarioCountriesByTag: { P01: { project_country: true, display_name: "New country" } },
  };
  const activeText = {
    classList: { toggle() {} },
    setAttribute(name, value) { this[name] = value; },
  };
  const controller = createScenarioContextBarController({
    runtimeState,
    scenarioContextBar: { classList: { toggle() {} } },
    scenarioContextActiveText: activeText,
    getWorkspaceSelectionLabel: () => "No selection",
  });
  controller.refreshScenarioContextBar();
  assert.equal(activeText.textContent, "New country");
  assert.equal(activeText.title, "Country: New country (P01)");
  runtimeState.activeSovereignCode = "ABC";
  controller.refreshScenarioContextBar();
  assert.equal(activeText.textContent, "ABC");
  assert.equal(activeText.title, "Country: ABC");
});
