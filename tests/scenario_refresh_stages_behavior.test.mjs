import test from "node:test";
import assert from "node:assert/strict";
import { createScenarioRefreshRuntime } from "../js/core/map_renderer/scenario_refresh_runtime.js";

function fixture({ refit = false, onYield = () => {} } = {}) {
  const runtimeState = { activeScenarioId: "world", currentScenarioApplyRequestId: 3 };
  const events = [];
  const noop = () => {};
  const refresh = createScenarioRefreshRuntime({
    runtimeState, nowMs: () => 0, getEffectiveAtlantropaFeatures: () => ({ water: [] }),
    resetRendererTransactionState: noop, clearLastGoodFrame: noop, invalidateInteractionComposite: noop,
    resetFirstVisibleFramePainted: noop, invalidateRenderPasses: noop, clearRenderPassReferenceTransforms: noop,
    markAllOverlaysDirty: noop, invalidateBorderCache: noop, updateDynamicBorderStatusUI: noop,
    updateSpecialZonesPaths: noop, renderSpecialZoneEditorOverlay: noop, resetScenarioWaterCacheAdaptiveState: noop,
    scheduleSecondarySpatialIndexBuild: noop, recordRenderPerfMetric: noop,
    needsScenarioRefit: () => refit,
    rebuildPrimaryPoliticalDerivedState: ({ preparedBounds, buildSpatial }) => events.push([preparedBounds, buildSpatial]),
    rebuildStaticMeshes: () => events.push("borders"),
    updateZoomTranslateExtent: () => events.push("extent"),
    fitProjection: () => events.push("fit"),
    resetZoomToFit: () => events.push("zoom"),
    render: () => {
      assert.equal(refresh.isPreparingScenarioFrame(), false);
      events.push("render");
    },
    yieldToMain: async () => {
      assert.equal(refresh.isPreparingScenarioFrame(), true);
      events.push("yield");
      onYield(runtimeState);
    },
  });
  return { refresh, events };
}

test("scenario switch keeps intermediate stages private until the camera and opening view are ready", async () => {
  const { refresh, events } = fixture();
  const preparedBounds = {};
  const result = await refresh.refreshMapDataForScenarioApply({
    cooperativeRefresh: true, preparedBounds, applyOpeningView: () => events.push("open"),
  });
  assert.equal(result.mode, "full");
  assert.deepEqual(events, [[preparedBounds, true], "yield", "borders", "yield", "extent", "yield", "open", "render"]);
});

test("refit discards bounds from the previous projection and synchronous callers keep their render policy", () => {
  const { refresh, events } = fixture({ refit: true });
  const result = refresh.refreshMapDataForScenarioApply({ preparedBounds: {}, suppressRender: true });
  assert.equal(result.mode, "full");
  assert.deepEqual(events, [[null, false], "borders", "fit", "zoom"]);
});

test("superseded and failed refreshes release the frame guard without publishing", async () => {
  for (const fail of [false, true]) {
    const { refresh, events } = fixture({ onYield(state) {
      if (fail) throw new Error("interrupted");
      state.currentScenarioApplyRequestId++;
    } });
    const pending = refresh.refreshMapDataForScenarioApply({ cooperativeRefresh: true });
    if (fail) await assert.rejects(pending, /interrupted/);
    else assert.equal((await pending).mode, "superseded");
    assert.equal(refresh.isPreparingScenarioFrame(), false);
    assert.deepEqual(events, [[null, true], "yield"]);
  }
});
