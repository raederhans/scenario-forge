import test from "node:test";
import assert from "node:assert/strict";
import { balanceFlows } from "../tools/plan_golden.mjs";

test("golden flows run once, even when timing data is stale or discovery order changes", () => {
  const keys = ["slow", "new", "also new", "fast"];
  const costs = { slow: 120, fast: 5, removed: 1 };
  const groups = balanceFlows(keys, costs, 2);
  assert.deepEqual(groups, balanceFlows([...keys].reverse(), costs, 2));
  assert.deepEqual(groups.flatMap(g => g.keys).sort(), [...keys].sort());
  assert.deepEqual(groups.map(g => g.seconds), [125, 120]);
  assert.throws(() => balanceFlows(["same", "same"], {}, 2), /Ambiguous/);
});
