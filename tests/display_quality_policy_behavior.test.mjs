import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRenderingStyleConfig, resolveDisplayPixelRatio } from "../js/core/renderer/display_quality_policy.js";
import { hasLimitedDeviceMemory } from "../js/core/runtime_resource_budget.js";

test("compact defaults lower canvas memory on small laptops and respect explicit quality choices", () => {
  const laptop = { deviceMemory: 4, hardwareConcurrency: 8 };
  assert.deepEqual(normalizeRenderingStyleConfig(undefined, laptop), { quality: "performance" });
  assert.deepEqual(normalizeRenderingStyleConfig({ quality: "high" }, laptop), { quality: "high" });
  assert.deepEqual(normalizeRenderingStyleConfig(undefined, { deviceMemory: 8 }), { quality: "high" });
  assert.equal(hasLimitedDeviceMemory({ hardwareConcurrency: 4, userAgent: "Mozilla/5.0" }), true);
  assert.equal(hasLimitedDeviceMemory({ deviceMemory: 8, hardwareConcurrency: 2, userAgent: "Mozilla/5.0" }), false);
  assert.equal(hasLimitedDeviceMemory({}), false);
  for (const [quality, expected] of [["performance", 1], ["balanced", 1.5], ["high", 2]]) {
    assert.equal(resolveDisplayPixelRatio({ quality, devicePixelRatio: 2, limitedMemory: true }), expected);
  }
});

test("display density respects device and quality caps across common DPRs", () => {
  const caps = { performance: 1.25, balanced: 1.5, high: 2 };
  for (const devicePixelRatio of [1, 1.25, 1.5, 2, 3]) {
    for (const [quality, cap] of Object.entries(caps)) {
      assert.equal(
        resolveDisplayPixelRatio({ quality, devicePixelRatio, width: 1000, height: 1000 }),
        Math.min(devicePixelRatio, cap),
        `${quality} at device DPR ${devicePixelRatio}`,
      );
    }
  }
  assert.equal(resolveDisplayPixelRatio({ quality: "unknown", devicePixelRatio: 3, width: 1000, height: 1000 }), 2);
});

test("a large viewport keeps DPR at least one", () => {
  assert.equal(resolveDisplayPixelRatio({ quality: "high", devicePixelRatio: 3, width: 4000, height: 3000 }), 1);
});
