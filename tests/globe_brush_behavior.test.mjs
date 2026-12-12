import assert from "node:assert/strict";
import test from "node:test";
import { createGlobeBrush } from "../js/core/globe/globe_brush.js";
import { state } from "../js/core/state.js";
import { applyTerritoryEdit } from "../js/core/territory_edit.js";

function setup(t) {
  const entries = ["a", "b", "c", "ice"].map(id => ({
    id, selectable: id !== "ice", paintGroupCode: "FR",
    feature: {
      type: "Feature", properties: { id, cntr_code: "FR" },
      geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] },
    },
  }));
  const fields = {
    activeScenarioId: "", startupReadonly: false, bootBlocking: false, sceneGeneration: 1,
    scenarioApplyInFlight: false, onlyUnpainted: false, visualOverrides: {}, historyPast: [], historyFuture: [],
    landIndex: new Map(entries.map(item => [item.id, item.feature])), sovereignBaseColors: { FR: "#001144" },
    selectedColor: "#ff2288", isDirty: false, dirtyRevision: 0, recentColors: [],
  };
  const old = Object.fromEntries(Object.keys(fields).map(key => [key, state[key]]));
  Object.assign(state, fields);
  t.after(() => Object.assign(state, old));
  const rendered = { colors: {}, bakes: 0 };
  const brush = createGlobeBrush({
    getSnapshot: () => ({ entries, landCount: entries.length }),
    ownEdits: new WeakSet(), onState() {},
    onColors(colors) { rendered.colors = Object.fromEntries(colors); },
    onChange() { rendered.bakes++; },
  });
  brush.useTool("paint");
  return { brush, rendered };
}

test("a previous bake completing mid-drag keeps only the draft and cancellation does not change the project", t => {
  const { brush, rendered } = setup(t);
  brush.start({ id: "a" });
  brush.end();
  brush.choose("#11ffaa");
  brush.start(null);
  brush.move({ id: "b" });
  brush.move({ id: "ice" });
  brush.move({ id: "b" });
  assert.deepEqual(rendered.colors, { a: "#ff2288", b: "#11ffaa" });
  assert.deepEqual(state.visualOverrides, { a: "#ff2288" });
  brush.baked();
  assert.deepEqual(rendered.colors, { b: "#11ffaa" });
  brush.cancel();
  brush.end();
  assert.deepEqual(rendered.colors, {});
  assert.deepEqual(state.visualOverrides, { a: "#ff2288" });
  assert.equal(state.historyPast.length, 1);
  assert.equal(rendered.bakes, 1);
});

test("brush respects protection, erases to base color, and won't undo an edit from before the globe opened", t => {
  const { brush, rendered } = setup(t);
  applyTerritoryEdit(["a"], { action: "paint", color: "#654321" });
  state.onlyUnpainted = true;
  brush.start({ id: "a" });
  brush.move({ id: "b" });
  brush.end();
  assert.deepEqual(state.visualOverrides, { a: "#654321", b: "#ff2288" });
  assert.deepEqual(rendered.colors, { b: "#ff2288" });
  brush.useTool("erase");
  brush.start({ id: "a" });
  brush.end();
  assert.deepEqual(rendered.colors, { a: "#001144", b: "#ff2288" });
  brush.start({ id: "a" }, { altKey: true });
  brush.end();
  assert.equal(brush.color, "#001144");
  assert.equal(brush.tool, "erase");
  assert.equal(rendered.bakes, 2);
  brush.history(false);
  brush.history(false);
  assert.equal(brush.canUndo, false);
  brush.history(false);
  assert.deepEqual(state.visualOverrides, { a: "#654321" });
  assert.equal(state.historyPast.length, 1);
  brush.history(true);
  assert.deepEqual(state.visualOverrides, { a: "#654321", b: "#ff2288" });
});

test("a superseded scene cannot receive a late stroke", t => {
  const { brush, rendered } = setup(t);
  brush.start({ id: "c" });
  state.sceneGeneration++;
  brush.end();
  assert.deepEqual(rendered.colors, {});
  assert.equal(state.isDirty, false);
  assert.equal(rendered.bakes, 0);
  assert.equal(brush.start({ id: "a" }), false);
});
