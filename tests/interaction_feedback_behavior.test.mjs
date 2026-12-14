import assert from "node:assert/strict";
import test from "node:test";
import { createSelectionFeedback } from "../js/core/renderer/selection_feedback.js";
import { createRenderDispatcher } from "../js/bootstrap/startup_bootstrap_support.js";
import { bindRenderBoundary, markRenderBoundaryFlushed, requestRender } from "../js/core/render_boundary.js";
import { registerRuntimeHook } from "../js/core/state/index.js";
import { createAppearanceCityPointsOwner } from "../js/ui/toolbar/appearance_city_points_owner.js";
import { createAppearancePhysicalOwner } from "../js/ui/toolbar/appearance_physical_owner.js";
import { loadContextLayers, loadCityPointLayers } from "../js/ui/toolbar/appearance_layer_refresh.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

function selection() {
  const state = { activeScenarioId: "a", sceneGeneration: 1, devSelectionOverlayDirty: true };
  const frames = [], timers = [], calls = [];
  const feedback = createSelectionFeedback(state, {
    frame: fn => frames.push(fn), afterPaint: fn => timers.push(fn),
    canDraw: () => !state.busy,
    draw: () => calls.push(["overlay", state.selected]),
    refreshPanels: () => calls.push(["panels", state.selected]),
    requestFull: reason => calls.push(["full", reason]),
  });
  return { feedback, state, frames, timers, calls };
}

test("a burst of selections paints just the latest outline, then refreshes panels once", () => {
  const { state, feedback, frames, timers, calls } = selection();
  for (const count of [100, 1000, 2000]) {
    state.selected = count;
    feedback.refreshPanels();
    feedback.request("dev-selection-add");
  }
  assert.deepEqual(calls, []);
  assert.equal(frames.length, 1);
  assert.equal(timers.length, 1);
  frames.shift()();
  assert.deepEqual(calls, [["overlay", 2000]]);
  timers.shift()();
  assert.deepEqual(calls.at(-1), ["panels", 2000]);
});

test("a full frame consumes pending selection work, navigation falls back and scene changes discard stale callbacks", () => {
  const { state, feedback, frames, timers, calls } = selection();
  feedback.request("clear");
  state.devSelectionOverlayDirty = false;
  frames.shift()();
  state.devSelectionOverlayDirty = true;
  feedback.request("old");
  feedback.refreshPanels();
  state.sceneGeneration++;
  feedback.request("new");
  state.busy = true;
  frames.forEach(fn => fn());
  timers.forEach(fn => fn());
  assert.deepEqual(calls, [["full", "new"]]);
});

function renderer(t) {
  const pending = [], painted = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = fn => pending.push(fn);
  const dispatcher = createRenderDispatcher(() => {
    painted.push("render");
    markRenderBoundaryFlushed();
  });
  bindRenderBoundary({ scheduleRender: dispatcher.schedule, flushRender: dispatcher.flush });
  t.after(() => {
    globalThis.requestAnimationFrame = original;
    bindRenderBoundary();
  });
  return { pending, painted, paint: () => pending.splice(0).forEach(fn => fn()), renderDirty: dispatcher.schedule };
}

test("city and terrain controls share one frame on a cache hit, without loader flushes", async t => {
  const { doc, add } = harness(t);
  const city = add("input", doc.body, "toggleCityPoints");
  const terrain = add("input", doc.body, "togglePhysical");
  const { renderDirty, painted, paint } = renderer(t);
  const state = { styleConfig: {}, activeScenarioId: "tno_1962" };
  const loads = [];
  const record = async (kind, options) => { loads.push([kind, options.renderNow]); };
  registerRuntimeHook(state, "ensureBaseCityDataFn", opts => record("base", opts));
  registerRuntimeHook(state, "ensureContextLayerDataFn", (_, opts) => record("physical", opts));
  t.after(() => {
    registerRuntimeHook(state, "ensureBaseCityDataFn", null);
    registerRuntimeHook(state, "ensureContextLayerDataFn", null);
  });
  const args = { runtimeState: state, documentRef: doc, renderDirty, ensureActiveScenarioOptionalLayerLoaded: record };
  createAppearanceCityPointsOwner(args).bindEvents();
  createAppearancePhysicalOwner(args).bindEvents();
  city.checked = terrain.checked = true;
  city.fire("change");
  terrain.fire("change");
  assert.deepEqual(loads, [["base", false], ["cities", false], ["physical", false]]);
  assert.deepEqual(painted, []);
  paint();
  await Promise.resolve();
  paint();
  assert.deepEqual(painted, ["render"]);
});

test("ready packs share the dispatcher without waiting for slow data or repainting hidden and replaced scenes", async t => {
  const { painted, pending, paint } = renderer(t);
  const state = { showCityPoints: true, showRivers: true, cityLayerRevision: 0, contextLayerRevision: 0 };
  let base, optional, rivers;
  registerRuntimeHook(state, "ensureBaseCityDataFn", () => new Promise(resolve => { base = resolve; }));
  registerRuntimeHook(state, "ensureContextLayerDataFn", () => new Promise(resolve => { rivers = resolve; }));
  t.after(() => {
    registerRuntimeHook(state, "ensureBaseCityDataFn", null);
    registerRuntimeHook(state, "ensureContextLayerDataFn", null);
  });
  loadCityPointLayers(state, () => new Promise(resolve => { optional = resolve; }));
  loadContextLayers(state, "rivers", "showRivers");
  state.cityLayerRevision++;
  state.contextLayerRevision++;
  base();
  rivers();
  await Promise.resolve();
  assert.equal(pending.length, 1);
  paint();
  assert.equal(painted.length, 1);
  state.showCityPoints = false;
  state.cityLayerRevision++;
  optional();
  await Promise.resolve();
  assert.equal(pending.length, 0);
  loadContextLayers(state, "rivers", "showRivers");
  state.currentScenarioApplyRequestId = 2;
  state.contextLayerRevision++;
  rivers();
  await Promise.resolve();
  assert.equal(pending.length, 0);
  loadContextLayers(state, "rivers", "showRivers");
  requestRender("unrelated-edit");
  state.contextLayerRevision++;
  rivers();
  await Promise.resolve();
  paint();
  assert.equal(painted.length, 2);
});

test("a shell joins only a majority selection and does not mutate the selected set", async () => {
  const { createSelectionBoundaryBuilder } = await import("../js/core/renderer/selection_boundary.js");
  const graph = {
    featureIds: ["a", "shell", "b"], owners: [0, 1, 1, 2],
    offsets: [0, 2, 4], coordinates: [0, 0, 0, 3, 1, 0, 1, 1],
  };
  const index = createSelectionBoundaryBuilder(graph, { isPassive: id => id === "shell" }).finish();
  const selected = new Set(["a"]);
  assert.deepEqual(index.getBoundaryLines(selected, { adoptPassive: true }).coordinates, [[[1, 0], [1, 1]]]);
  assert.deepEqual([...selected], ["a"]);
  assert.deepEqual(index.getBoundaryLines(selected).coordinates, [[[0, 0], [0, 3]]]);
  assert.deepEqual(index.getBoundaryLines(["b"], { adoptPassive: true }).coordinates, [[[1, 0], [1, 1]]]);
});
