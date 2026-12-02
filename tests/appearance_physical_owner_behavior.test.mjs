import assert from "node:assert/strict";
import test from "node:test";
import { createAppearancePhysicalOwner } from "../js/ui/toolbar/appearance_physical_owner.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

test("finishing a local adjustment keeps the layer effect enabled", (context) => {
  const { doc, add } = harness(context);
  const control = (suffix, tag = "button") => add(tag, doc.body, `physicalIntensityField${suffix}`);
  const paint = control("PaintBtn");
  const erase = control("EraseBtn");
  const finish = control("ToolToggleBtn");
  const enabled = control("Enabled", "input");
  const owner = createAppearancePhysicalOwner({
    runtimeState: { styleConfig: {} }, documentRef: doc,
    captureHistoryState: () => ({}), pushHistoryEntry: () => {},
  });
  owner.bindEvents();
  owner.renderPhysicalIntensityFieldUi();
  assert.equal(finish.hidden, true);
  enabled.checked = true;
  enabled.fire("change");
  paint.click();
  assert.equal(finish.hidden, false);
  assert.equal(paint.getAttribute("aria-pressed"), "true");
  erase.click();
  assert.equal(paint.getAttribute("aria-pressed"), "false");
  assert.equal(erase.getAttribute("aria-pressed"), "true");
  finish.click();
  assert.equal(finish.hidden, true);
  assert.equal(erase.getAttribute("aria-pressed"), "false");
  assert.equal(doc.activeElement, erase);
  assert.equal(enabled.checked, true);
});
