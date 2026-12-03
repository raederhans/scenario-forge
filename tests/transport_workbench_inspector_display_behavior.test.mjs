import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultTransportWorkbenchDisplayConfig, state } from "../js/core/state.js";
import { t } from "../js/core/i18n.js";
import { createTransportWorkbenchInspectorOwner } from "../js/ui/transport_workbench/transport_workbench_inspector_owner.js";
import { createTransportWorkbenchRightDeckOwner } from "../js/ui/transport_workbench/transport_workbench_right_deck_owner.js";
import { createTransportWorkbenchShellOwner } from "../js/ui/transport_workbench/transport_workbench_shell_owner.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

test("density settings stay editable inside Advanced across refreshes", (context) => {
  const { add } = harness(context);
  const mount = add();
  const family = { id: "port" };
  const display = createDefaultTransportWorkbenchDisplayConfig(family.id);
  const deck = createTransportWorkbenchRightDeckOwner({
    getDisplayConfig: () => display,
    getPreviewSnapshot: () => ({}),
    updateDisplayConfig: (_id, update) => update(display),
  });
  deck.renderTabSections(family, {}, "display", mount);
  const advanced = mount.querySelector(".transport-workbench-advanced");
  assert.equal(advanced.open, false);
  const labels = mount.querySelectorAll(".transport-workbench-shell-label");
  assert.deepEqual(labels.filter(label => !advanced.contains(label)).map(label => label.textContent), ["Mode", "Preset"]);
  advanced.open = true;
  const budgetInput = () => mount.querySelectorAll(".transport-workbench-shell-label")
    .find(label => label.textContent === "Label budget").parentElement.querySelector("input");
  budgetInput().value = "12";
  budgetInput().fire("change");
  deck.renderTabSections(family, {}, "display", mount);
  assert.equal(mount.querySelector(".transport-workbench-advanced").open, true);
  assert.equal(budgetInput().value, "12");
  assert.equal(display.labels.budget, 12);
});

test("language changes refresh the selected country, preview title and inspector error", (context) => {
  const { add } = harness(context);
  const previousLanguage = state.currentLanguage;
  context.after(() => { state.currentLanguage = previousLanguage; });
  const countryStatus = add();
  const previewTitle = add();
  const detailsNode = add();
  const shell = createTransportWorkbenchShellOwner({
    countryStatus,
    previewTitle,
    translate: (key, params) => t(key, "ui", params),
  });
  const inspector = createTransportWorkbenchInspectorOwner();
  const family = { id: "logistics_hubs" };
  for (const [lang, country, preview, error] of [
    ["en", "Germany", "Germany preview", "Logistics hubs could not be loaded."],
    ["zh", "德国", "德国预览", "无法载入物流枢纽。"],
  ]) {
    state.currentLanguage = lang;
    shell.render({ family, activePackMeta: { country: "Germany" } });
    inspector.renderInspectorDetails({ detailsNode, family, previewSnapshot: { status: "error", error: "HTTP 404" } });
    assert.equal(countryStatus.textContent, country);
    assert.equal(previewTitle.textContent, preview);
    const card = detailsNode.querySelector(".transport-workbench-inspector-state-card");
    assert.deepEqual(card.children.map(node => node.textContent), [error]);
  }
});
