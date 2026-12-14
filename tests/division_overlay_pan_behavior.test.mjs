import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createDivisionOverlay } from "../js/core/renderer/division_overlay.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");

test("panning leaves symbol transforms alone, zoom and a replacement layer apply the current scale", () => {
  const state = { divisions: [{}], zoomTransform: { x: 0, y: 0, k: 2 } };
  function layer() {
    const writes = [];
    function symbol(projected, offsetX = 0) {
      return {
        __data__: { projected, offsetX },
        setAttribute(name, value) { this[name] = String(value); writes.push(name); },
      };
    }
    const marker = symbol([15, 25], 8);
    const target = symbol([6, 10]);
    const circle = symbol([0, 0]);
    return {
      writes, marker, target, circle,
      querySelectorAll(selector) { return selector.includes("circle") ? [circle] : [marker, target]; },
    };
  }
  let root = layer();
  const overlay = createDivisionOverlay(state, { getGroup: () => d3.select(root) });
  overlay.syncScale();
  assert.equal(root.marker.transform, "translate(19,25) scale(0.5)");
  assert.equal(root.circle.r, "2.25");
  root.writes.length = 0;
  state.zoomTransform = { x: 23, y: -8, k: 2 };
  overlay.syncScale();
  assert.deepEqual(root.writes, []);
  state.zoomTransform.k = 4;
  overlay.syncScale();
  assert.equal(root.marker.transform, "translate(17,25) scale(0.25)");
  assert.equal(root.target.transform, "translate(6,10) scale(0.25)");
  assert.equal(root.circle.r, "1.125");
  root = layer();
  overlay.syncScale();
  assert.equal(root.marker.transform, "translate(17,25) scale(0.25)");
  assert.equal(root.circle.r, "1.125");
});

test("a preview redrawn at a different scale resizes when zoom returns to the previous scale", context => {
  const { add, doc } = harness(context);
  const group = add("g");
  group.style.setProperty = () => {};
  group.querySelectorAll = selector => {
    if (selector === "g.division-preview") return group.children;
    if (selector === ".division-preview circle") return group.children.flatMap(child => child.querySelectorAll("circle"));
    return [];
  };
  const create = doc.createElementNS;
  doc.createElementNS = (...args) => {
    const node = create(...args);
    node.insertBefore = child => node.appendChild(child);
    return node;
  };
  group.insertBefore = child => group.appendChild(child);
  const state = { zoomTransform: { k: 2 }, divisionEditor: { active: true, preview: { points: [[1, 2]] } } };
  const overlay = createDivisionOverlay(state, { getGroup: () => d3.select(group), project: p => p });
  overlay.render();
  overlay.syncScale();
  state.zoomTransform.k = 3;
  overlay.render();
  const circle = group.children[0].querySelector("circle");
  assert.equal(circle.getAttribute("r"), "1.5");
  state.zoomTransform.k = 2;
  overlay.syncScale();
  assert.equal(circle.getAttribute("r"), "2.25");
});
