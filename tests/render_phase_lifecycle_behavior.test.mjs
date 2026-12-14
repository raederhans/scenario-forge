import assert from "node:assert/strict";
import test from "node:test";
import { createRenderPhaseLifecycleOwner } from "../js/core/map_renderer/render_phase_lifecycle_owner.js";

test("a canceled idle callback cannot end the next gesture or schedule a second refresh", () => {
  const callbacks = [];
  const refreshes = [];
  let phase = "settling";
  let timer = null;
  const owner = createRenderPhaseLifecycleOwner({
    getters: {
      getRenderPhase: () => phase, getRenderPhaseTimerId: () => timer,
      nowMs: () => 100, getAdaptiveSettleProfile: () => ({ settleDurationMs: 150 }),
      hasPendingDayNightRefresh: () => false, shouldStartExactAfterSettleFastPath: () => false,
    },
    effects: {
      setTimeout: callback => callbacks.push(callback), clearTimeout() {},
      setRenderPhaseValue(value) { phase = value; }, setRenderPhaseTimerId(value) { timer = value; },
      scheduleScenarioChunkRefresh({ reason }) { refreshes.push(reason); },
      setPhaseEnteredAt() {}, setIsInteracting() {}, cancelPoliticalPathWarmup() {},
      setHoverOverlayDirty() {}, setPendingDayNightRefresh() {}, invalidateRenderPasses() {},
      updateDprStage() {}, setCanvasSize() {}, setAdaptiveSettleProfile() {},
      setDeferExactAfterSettle() {}, render() {}, scheduleExactAfterSettleRefresh() {},
    },
  });
  owner.scheduleRenderPhaseIdle({ reason: "old" });
  owner.clearRenderPhaseTimer();
  owner.setRenderPhase("interacting");
  callbacks[0]();
  assert.equal(phase, "interacting");
  assert.deepEqual(refreshes, []);
  owner.setRenderPhase("settling");
  owner.scheduleRenderPhaseIdle({ reason: "latest" });
  callbacks[0]();
  assert.equal(timer, 2);
  callbacks[1]();
  assert.equal(timer, null);
  assert.equal(phase, "idle");
  assert.deepEqual(refreshes, ["latest"]);
});
