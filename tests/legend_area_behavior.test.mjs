import assert from "node:assert/strict";
import test from "node:test";
import { getLegendEditorEntries } from "../js/core/legend_state_normalizers.js";

test("legend reranks paint edits, replacing areas on geometry and topology changes", () => {
  const red = "#aa0000", blue = "#0000bb";
  const state = {
    colorRevision: 0, topologyRevision: 1, colors: { a: red, b: blue, c: blue },
    landIndex: new Map([["a", { geometry: { size: 4 } }], ["b", { geometry: { size: 3 } }],
      ["c", { geometry: { size: 2 } }]]),
  };
  let calls = 0;
  const measure = ({ geometry }) => { calls++; return geometry.size; };
  const rank = () => getLegendEditorEntries(state, measure, () => "").map(entry => entry.color);
  assert.deepEqual(rank(), [blue, red]);
  state.colors.c = red;
  state.colorRevision++;
  assert.deepEqual(rank(), [red, blue]);
  assert.equal(calls, 3);
  state.landIndex.get("b").geometry = { size: 7 };
  state.colorRevision++;
  assert.deepEqual(rank(), [blue, red]);
  assert.equal(calls, 4);
  state.landIndex.get("b").geometry.size = 1;
  state.topologyRevision++;
  assert.deepEqual(rank(), [red, blue]);
  assert.equal(calls, 7);
  state.landIndex.delete("c");
  state.colors.c = blue;
  state.colorRevision++;
  assert.deepEqual(rank(), [blue, red]);
});
