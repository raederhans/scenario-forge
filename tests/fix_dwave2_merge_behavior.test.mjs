import assert from "node:assert/strict";
import test from "node:test";
import { state } from "../js/core/state.js";
import { initShortcuts } from "../js/ui/shortcuts.js";
import { createProjectSupportDiagnosticsController } from "../js/ui/sidebar/project_support_diagnostics_controller.js";
import { harness } from "./helpers/toolbar_document_fixture.mjs";

function setDocument(t, fields) {
  const original = Object.fromEntries(Object.keys(fields).map(key => [key, state[key]]));
  Object.assign(state, fields);
  t.after(() => Object.assign(state, original));
}

const file = payload => ({ name: "paint.json", text: async () => JSON.stringify(payload) });

test("undo leaves map history intact while the merge report is open and resumes on close", async t => {
  const { doc, win } = harness(t);
  const createElement = doc.createElement;
  doc.createElement = tag => {
    const node = createElement(tag);
    if (tag === "dialog") {
      node.showModal = () => { node.open = true; };
      node.close = () => { node.open = false; node.fire("close"); };
    }
    return node;
  };
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({}) }));
  const entry = { kind: "fill", before: { visualOverrides: { A: null } } };
  setDocument(t, { bootBlocking: false, startupReadonly: false, visualOverrides: { A: "#123456" },
    historyPast: [entry], historyFuture: [] });
  createProjectSupportDiagnosticsController({ documentRef: doc, hosts: { projectManagementStack: doc.body },
    state, helpers: { t: key => key, showToast: message => assert.fail(message) } });
  initShortcuts();
  const input = doc.getElementById("mergeProjectFileInput");
  input.files = [file({ colors: {} })];
  await input.listeners.get("change")[0].handler();
  const dialog = doc.querySelector("dialog");
  assert.ok(dialog.open);
  const button = dialog.querySelector(".btn-primary");
  button.focus();
  for (const modifier of ["ctrlKey", "metaKey"]) {
    win.fire("keydown", { key: "z", [modifier]: true, target: doc.activeElement });
    assert.deepEqual(state.historyPast, [entry]);
    assert.deepEqual(state.historyFuture, []);
  }
  dialog.close();
  win.fire("keydown", { key: "z", ctrlKey: true, target: doc.body });
  assert.deepEqual(state.historyPast, []);
  assert.deepEqual(state.historyFuture, [entry]);
});
