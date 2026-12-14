import { startEditorTiming } from "../../core/perf/editor_feedback.js";
import { requestRender } from "../../core/render_boundary.js";
import { callCompatRuntimeHook, callRuntimeHook } from "../../core/state/index.js";

export function beginLayerToggle(state, layer, enabled) {
  return startEditorTiming("layer-toggle", { layer, enabled, scenarioId: state.activeScenarioId });
}

// The toggle/preset already schedules its own frame. Cached data needs no
// extra frame. Let newly published layers join the shared render dispatcher
// independently so a slow optional pack never holds up a ready base layer.
function watchLayer(state, revision, visible, reason, load) {
  const { activeScenarioId, activeScenarioManifest, currentScenarioApplyRequestId } = state;
  const before = state[revision];
  const result = load({ reason, renderNow: false });
  if (!result?.then) return;
  result.then(() => {
    if (activeScenarioId !== state.activeScenarioId || activeScenarioManifest !== state.activeScenarioManifest
      || currentScenarioApplyRequestId !== state.currentScenarioApplyRequestId || !visible()
      || state[revision] === before) return;
    requestRender("appearance-ready:" + revision);
  }, error => {
    // A failed pack must not cancel the frame for other layers.
    if (error?.name !== "AbortError") console.warn("[appearance] Layer load failed", reason, error);
  });
}

export function loadCityPointLayers(state, ensureOptional, reason = "toolbar-toggle") {
  const visible = () => state.showCityPoints;
  watchLayer(state, "cityLayerRevision", visible, reason,
    options => callRuntimeHook(state, "ensureBaseCityDataFn", options));
  if (typeof ensureOptional === "function") {
    watchLayer(state, "cityLayerRevision", visible, reason, options => ensureOptional("cities", options));
  }
}

export function loadContextLayers(state, names, visibilityField, reason = "toolbar-toggle") {
  watchLayer(state, "contextLayerRevision", () => !visibilityField || state[visibilityField], reason,
    options => callCompatRuntimeHook(state, "ensureContextLayerDataFn", names, options));
}

export function loadStrategicValues(state, ensureOptional) {
  watchLayer(state, "scenarioStrategicValuesRevision",
    () => state.showStrategicResourceMarkers || state.strategicChoroplethMetric,
    "appearance-preset-apply", options => ensureOptional("strategicvalues", options));
}
