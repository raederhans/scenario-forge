import assert from "node:assert/strict";
import test from "node:test";
import { applyCountryColor } from "../js/core/country_color_commands.js";
import { replaceFeatureColor } from "../js/core/replace_color_command.js";
import { clearHistory, redoHistory, undoHistory } from "../js/core/history_manager.js";
import { state } from "../js/core/state.js";

const oldColor = "#ff0000";
const newColor = "#223344";

function setup(t) {
  const patch = {
    landData: { features: [] },
    countryPalette: { FR: oldColor },
    sovereignBaseColors: { FR: oldColor },
    visualOverrides: { P: "#F00", distant: oldColor, unrelated: "#123456" },
    legendLabels: { [oldColor]: "France" },
    legendColorOrder: [oldColor],
  };
  const previous = Object.fromEntries(Object.keys(patch).map(key => [key, state[key]]));
  Object.assign(state, patch);
  clearHistory();
  t.after(() => { clearHistory(); Object.assign(state, previous); });
}

test("inspector confirmation replaces base, paint and legend in one reversible edit", async t => {
  setup(t);
  let prompts = 0;
  await applyCountryColor("FR", newColor, async ({ message }) => {
    prompts++;
    assert.ok(message.includes("2"));
    assert.equal(state.sovereignBaseColors.FR, oldColor);
    return true;
  });
  assert.equal(prompts, 1);
  function check(color, paint) {
    assert.equal(state.sovereignBaseColors.FR, color);
    assert.equal(state.countryPalette.FR, color);
    assert.deepEqual(state.visualOverrides, { P: paint, distant: color, unrelated: "#123456" });
    assert.deepEqual(state.legendLabels, { [color]: "France" });
    assert.deepEqual(state.legendColorOrder, [color]);
  }
  assert.deepEqual(state.historyPast.map(entry => entry.kind), ["replace-color"]);
  check(newColor, newColor);
  assert.equal(undoHistory(), true);
  check(oldColor, "#F00");
  assert.equal(redoHistory(), true);
  check(newColor, newColor);
});

test("standalone replacement preserves an existing destination label", t => {
  setup(t);
  delete state.visualOverrides.P;
  delete state.visualOverrides.distant;
  state.legendLabels[newColor] = "Destination";
  replaceFeatureColor("#F00", newColor);
  assert.deepEqual(state.historyPast.map(entry => entry.kind), ["replace-color"]);
  assert.deepEqual(state.legendLabels, { [newColor]: "Destination" });
  assert.equal(state.sovereignBaseColors.FR, oldColor);
  assert.equal(undoHistory(), true);
  assert.deepEqual(state.legendLabels, { [oldColor]: "France", [newColor]: "Destination" });
});
