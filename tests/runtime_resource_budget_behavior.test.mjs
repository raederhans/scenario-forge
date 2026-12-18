import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeResourceBudget } from "../js/core/runtime_resource_budget.js";

test("surface admission follows changed reports, releases and failed updates without drifting", () => {
  const budget = createRuntimeResourceBudget({ softLimitBytes: 100 });
  const active = Symbol(), candidate = Symbol();
  const totals = [];
  budget.subscribe(() => totals.push(budget.snapshot().estimatedBytes));
  budget.update(active, { bitmaps: 45, gpuTextures: 15, workerGeometry: null });
  assert.equal(budget.admitSpeculative(40).admitted, true);
  assert.equal(budget.admitSpeculative(41).admitted, false);
  budget.update(candidate, { gpuTextures: 55 });
  budget.update(candidate, { gpuTextures: 55 });
  assert.equal(budget.snapshot().pressure, true);
  assert.throws(() => budget.update(active, { bitmaps: 2, gpuTextures: -1 }), TypeError);
  assert.equal(budget.snapshot().estimatedBytes, 115);
  budget.update(active, { bitmaps: 10 });
  assert.equal(budget.admitSpeculative(35).admitted, true);
  budget.release(candidate);
  budget.release(candidate);
  budget.update(active, {});
  assert.deepEqual(totals, [60, 115, 65, 10, 0]);
  assert.equal(budget.snapshot().peakEstimatedBytes, 115);
  assert.equal(budget.snapshot().ownerCount, 0);
});
