import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { startAutosave } from "../js/core/autosave_manager.js";
import { LegendManager } from "../js/core/legend_manager.js";
import { clearDirty, markDirty } from "../js/core/dirty_state.js";
import { state } from "../js/core/state.js";
import { registerOwnedRuntimeHook } from "../js/core/state/index.js";

const NOW = Date.UTC(2026, 10, 20);

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
  Object.assign(state, {
    activeScenarioId: "1936", activeScenarioManifest: { display_name: "Europe" },
    currentLanguage: "zh", customPresets: {}, isDirty: false,
  });
  const page = new EventTarget();
  const records = new Map();
  const storage = {
    put: t.mock.fn(record => records.set(record.scenarioId, record)),
    remove: id => records.delete(id),
    edit: visit => visit([...records.values()], { put: storage.put, delete: storage.remove }),
  };
  const manager = startAutosave({ storage, page, ...options });
  t.after(manager.dispose);
  return { records, storage, manager, page };
}

test("edits restart the 30-second delay and persist the last project payload once", async t => {
  const { records, storage } = setup(t);
  markDirty("paint");
  t.mock.timers.tick(29_999);
  state.customPresets = { final: "#224466" };
  markDirty("palette");
  t.mock.timers.tick(29_999);
  await nextTurn();
  assert.equal(records.size, 0);
  t.mock.timers.tick(1);
  await nextTurn();
  const record = records.get("1936");
  assert.equal(record.scenarioName, "Europe");
  assert.equal(record.savedAt, NOW + 59_999);
  const payload = JSON.parse(await record.payload.text());
  assert.equal(payload.scenario.id, "1936");
  assert.deepEqual(payload.customPresets, state.customPresets);
  assert.equal(storage.put.mock.callCount(), 1);
});

test("project export removes its snapshot after an outstanding write completes", async t => {
  const { records, storage } = setup(t);
  records.set("other", {});
  let completeWrite;
  storage.put.mock.mockImplementation(record => new Promise(resolve => {
    completeWrite = () => { records.set(record.scenarioId, record); resolve(); };
  }));
  markDirty("paint");
  t.mock.timers.tick(30_000);
  await nextTurn();
  clearDirty("project-export");
  completeWrite();
  await nextTurn();
  assert.deepEqual([...records.keys()], ["other"]);
});

function snapshot(scenarioId, age) {
  return {
    scenarioId, scenarioName: "欧洲", savedAt: NOW - age,
    payload: new Blob([JSON.stringify({ scenario: { id: scenarioId } })]),
  };
}

test("recovery defers the previous TNO autosave before the first edit to a shared project is saved", async t => {
  const { records, manager } = setup(t, { dialog: () => false });
  state.activeScenarioId = "tno_1962";
  const previous = snapshot("tno_1962", 60_000);
  records.set("tno_1962", previous);
  clearDirty("project-import");
  await manager.recover();
  const deferred = records.get(`tno_1962@${previous.savedAt}`);
  assert.equal(records.has("tno_1962"), false);
  assert.equal(deferred.type, "deferred");
  markDirty("shared-project-edit");
  t.mock.timers.tick(30_000);
  await nextTurn();
  assert.equal(records.get("tno_1962").type, "auto");
  assert.equal(records.get(deferred.scenarioId).payload, previous.payload);
});

test("oversized UTF-8 payload leaves the previous snapshot intact", async t => {
  const { records, storage, page } = setup(t);
  const previous = snapshot("1936", 10_000);
  records.set("1936", previous);
  let serializations = 0;
  const large = "图".repeat(Math.ceil(64 * 1024 * 1024 / 3));
  state.customPresets = { toJSON() { serializations++; return { large }; } };
  markDirty("palette");
  t.mock.timers.tick(30_000);
  await nextTurn();
  hide(page);
  await nextTurn();
  assert.equal(serializations, 1);
  assert.equal(storage.put.mock.callCount(), 0);
  assert.equal(records.get("1936"), previous);
  state.customPresets = {};
  markDirty("palette");
  hide(page);
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 1);
});

function hide(page) {
  page.visibilityState = "hidden";
  page.dispatchEvent(new Event("visibilitychange"));
}

test("hiding repeatedly does not serialize or write an unchanged autosave and deletion permits a new one", async t => {
  const { page, storage, records, manager } = setup(t);
  let serializations = 0;
  state.customPresets = { toJSON() { serializations++; return { first: "#123456" }; } };
  markDirty("paint");
  t.mock.timers.tick(30_000);
  hide(page);
  hide(page);
  await nextTurn();
  hide(page);
  await nextTurn();
  assert.equal(serializations, 1);
  assert.equal(storage.put.mock.callCount(), 1);
  await manager.deleteSnapshot(records.get("1936"));
  hide(page);
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 2);
  assert.equal(records.size, 1);
});

test("a slow disk retains the in-flight write and the latest pending edit, without merging different scenarios", async t => {
  const { page, storage, records } = setup(t);
  let finish;
  storage.put.mock.mockImplementationOnce(record => new Promise(resolve => {
    finish = () => { records.set(record.scenarioId, record); resolve(); };
  }));
  markDirty("paint");
  hide(page);
  await nextTurn();
  for (let n = 1; n <= 8; n++) {
    state.customPresets = { name: String(n) };
    markDirty("paint");
    hide(page);
  }
  state.activeScenarioId = "tno_1962";
  state.customPresets = { name: "tno" };
  markDirty("paint");
  hide(page);
  assert.equal(storage.put.mock.callCount(), 1);
  finish();
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 3);
  assert.equal(JSON.parse(await records.get("1936").payload.text()).customPresets.name, "8");
  assert.equal(JSON.parse(await records.get("tno_1962").payload.text()).customPresets.name, "tno");
});

test("failed autosave retries on hide, and an ordered read still sees the preceding save", async t => {
  const { page, storage, manager, records } = setup(t);
  storage.put.mock.mockImplementationOnce(() => Promise.reject(new Error("quota exceeded")));
  markDirty("paint");
  hide(page);
  await nextTurn();
  assert.equal(records.size, 0);
  hide(page);
  const reading = manager.listHistory();
  state.customPresets = { after: "#345678" };
  markDirty("edit");
  hide(page);
  const history = await reading;
  assert.deepEqual(JSON.parse(await history[0].payload.text()).customPresets, {});
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 3);
  assert.deepEqual(JSON.parse(await records.get("1936").payload.text()).customPresets, state.customPresets);
});

test("a camera change can refresh a dirty autosave without another edit", async t => {
  const { page, storage, records } = setup(t);
  let zoom = 1;
  t.after(registerOwnedRuntimeHook(state, "captureProjectViewFn", () => ({ zoom })));
  markDirty("paint");
  hide(page);
  await nextTurn();
  zoom = 2;
  hide(page);
  await nextTurn();
  hide(page);
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 2);
  assert.equal(JSON.parse(await records.get("1936").payload.text()).viewState.zoom, 2);
});

test("a dirty project can refresh an expired autosave without another paint edit", async t => {
  const { storage, page, manager } = setup(t);
  markDirty("paint");
  hide(page);
  await nextTurn();
  t.mock.timers.tick(8 * 24 * 60 * 60 * 1000);
  hide(page);
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 2);
  assert.equal((await manager.listHistory()).length, 1);
});

test("a quick-fill setting or recent color can update an autosave without a new dirty revision", async t => {
  const { page, storage, records } = setup(t);
  const { batchFillScope, recentColors } = state;
  t.after(() => Object.assign(state, { batchFillScope, recentColors }));
  state.batchFillScope = "parent";
  state.recentColors = [];
  markDirty("paint");
  hide(page);
  await nextTurn();
  state.batchFillScope = "country";
  hide(page);
  await nextTurn();
  state.recentColors.push("#abcdef");
  hide(page);
  hide(page);
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 3);
  const saved = JSON.parse(await records.get("1936").payload.text());
  assert.equal(saved.batchFillScope, "country");
  assert.deepEqual(saved.recentColors, ["#abcdef"]);
});

test("autosave follows legend position, size, opacity and configuration without another paint", async t => {
  const { page, storage, records } = setup(t);
  const { legendControl, legendConfig, legendLabels, legendColorOrder } = state;
  t.after(() => Object.assign(state, { legendControl, legendConfig, legendLabels, legendColorOrder }));
  LegendManager.updateControlState(state, { xRatio: 0.2, width: 240, opacity: 0.9 });
  LegendManager.updateConfig(state, { title: "Before" });
  markDirty("paint");
  const revision = state.dirtyRevision;
  hide(page);
  await nextTurn();
  for (const change of [{ opacity: 0.5 }, { width: 300 }, { xRatio: 0.4, yRatio: 0.6 }]) {
    LegendManager.updateControlState(state, change);
    hide(page);
    hide(page);
    await nextTurn();
    const saved = JSON.parse(await records.get("1936").payload.text());
    assert.deepEqual(saved.legendControl, LegendManager.getControlState(state));
  }
  LegendManager.updateConfig(state, { title: "After" });
  hide(page);
  await nextTurn();
  assert.equal(JSON.parse(await records.get("1936").payload.text()).legendConfig.title, "After");
  assert.equal(state.dirtyRevision, revision);
  assert.equal(storage.put.mock.callCount(), 5);
});

test("layer and export changes use the same serialized settings as the next autosave", async t => {
  const { page, storage, records } = setup(t);
  const { showRivers, exportWorkbenchUi } = state;
  t.after(() => Object.assign(state, { showRivers, exportWorkbenchUi }));
  state.showRivers = false;
  state.exportWorkbenchUi = { scale: "1" };
  let captures = 0;
  t.after(registerOwnedRuntimeHook(state, "captureProjectViewFn", () => { captures++; return { zoom: 1 }; }));
  markDirty("paint");
  hide(page);
  await nextTurn();
  assert.equal(captures, 1);
  const first = JSON.parse(await records.get("1936").payload.text());
  assert.equal(first.viewState.zoom, 1);
  assert.equal(first.layerVisibility.showRivers, false);
  assert.equal(first.exportWorkbenchUi.scale, "1");
  state.showRivers = true;
  hide(page);
  await nextTurn();
  state.exportWorkbenchUi.scale = "4";
  hide(page);
  await nextTurn();
  assert.equal(captures, 3);
  assert.equal(storage.put.mock.callCount(), 3);
  const last = JSON.parse(await records.get("1936").payload.text());
  assert.equal(last.layerVisibility.showRivers, true);
  assert.equal(last.exportWorkbenchUi.scale, "4");
  assert.equal(last.viewState.zoom, 1);
});

test("a page hide immediately after requesting deletion queues one replacement after the delete", async t => {
  const { page, storage, records, manager } = setup(t);
  markDirty("paint");
  hide(page);
  await nextTurn();
  const deletion = manager.deleteSnapshot(records.get("1936"));
  hide(page);
  await deletion;
  await nextTurn();
  assert.equal(records.get("1936")?.type, "auto");
  hide(page);
  await nextTurn();
  assert.equal(storage.put.mock.callCount(), 2);
  assert.equal(records.get("1936").type, "auto");
});
