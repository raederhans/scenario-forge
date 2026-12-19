import assert from "node:assert/strict";
import test from "node:test";
import { state } from "../js/core/state.js";
import { FileManager } from "../js/core/file_manager.js";
import { undoHistory, redoHistory } from "../js/core/history_manager.js";
import { getEffectiveCountryMembership } from "../js/core/effective_country_membership.js";
import { registerOwnedRuntimeHook } from "../js/core/state/index.js";
import {
  applyTerritoryEdit, canEditTerritory, getTerritoryIds, getTerritoryOwner, previewTerritoryTransfer,
} from "../js/core/territory_edit.js";

const feature = (id, properties = {}) => ({
  type: "Feature", properties: { id, ...properties },
  geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] },
});

function prepare(t) {
  const entries = ["a", "b", "c"].map(id => ({ id, feature: feature(id) }));
  const initial = {
    activeScenarioId: "hoi4_1936", mapSemanticMode: "political", scenarioApplyInFlight: false,
    startupReadonly: false, bootBlocking: false, onlyUnpainted: false, selectedColor: "#D9A",
    landIndex: new Map([["a", entries[0].feature]]),
    landData: null, landDataFull: null, runtimePoliticalTopology: null, scenarioRuntimeTopologyData: null,
    scenarioBundleCacheById: {}, scenarioCountriesByTag: { FRA: {}, GER: {}, ITA: {} },
    scenarioBaselineOwnersByFeatureId: Object.freeze({ a: "FRA", b: "FRA", c: "GER" }),
    sovereignBaseColors: { FRA: "#111155", GER: "#557799", ITA: "#88bb99" },
    historyPast: [], historyFuture: [], visualOverrides: {}, isDirty: false, dirtyRevision: 0,
  };
  const previous = Object.fromEntries(Object.keys(initial).map(key => [key, state[key]]));
  Object.assign(state, initial);
  const calls = [];
  const release = registerOwnedRuntimeHook(state, "refreshColorStateFn", options => calls.push(options));
  t.after(() => { release(); Object.assign(state, previous); });
  return { entries, calls };
}

test("named shore splits are editable under their own owners while the original shell is not", t => {
  prepare(t);
  const shell = "UA_SHELL_FB_204";
  const west = shell + "__SPLIT_AKKERMAN", east = shell + "__SPLIT_OVIDIOPOL";
  state.landIndex = new Map([shell, west, east].map(id => [id, feature(id, { cntr_code: "UA" })]));
  state.landDataFull = { features: [...state.landIndex.values()] };
  state.scenarioBaselineOwnersByFeatureId = Object.freeze({ [west]: "FRA", [east]: "GER", [shell]: "FRA" });
  assert.equal(canEditTerritory(shell), false);
  assert.equal(canEditTerritory(west, feature(west, { scenario_helper_kind: "shell_fallback" })), false);
  assert.equal(canEditTerritory(west), true);
  assert.equal(canEditTerritory(east), true);
  assert.deepEqual(getTerritoryIds("FRA"), [west]);
  assert.deepEqual(getEffectiveCountryMembership(state, "GER").memberIds, [east]);
  assert.equal(applyTerritoryEdit([east], { action: "transfer", tag: "FRA" }).changed, 1);
  assert.deepEqual(new Set(getTerritoryIds("FRA")), new Set([west, east]));
  assert.equal(undoHistory(), true);
  assert.deepEqual(getTerritoryIds("GER"), [east]);
});

test("whole-country selection and edits exclude backing regions only while fine coverage exists", t => {
  prepare(t);
  const leaf = feature("a", { cntr_code: "GB", __source: "detail" });
  const parent = feature("b", { cntr_code: "GB", __source: "detail", detail_tier: "nuts1_basic" });
  state.landIndex = new Map([["a", leaf]]);
  state.landDataFull = { features: [parent, leaf] };
  assert.deepEqual(getTerritoryIds("FRA"), ["a"]);
  assert.equal(applyTerritoryEdit(["a", "b"], { action: "paint", color: "#ffaabb" }).changed, 1);
  assert.deepEqual(state.visualOverrides, { a: "#ffaabb" });
  state.landDataFull = { features: [parent] };
  assert.equal(canEditTerritory("b", parent), true);
  state.scenarioBundleCacheById = { hoi4_1936: {
    chunkRegistry: { byLayer: { political: [{ id: "all", globalCoverage: true, lod: "coarse" }] } },
    chunkPayloadCacheById: { all: { payload: { features: [parent, leaf] } } },
  } };
  assert.equal(canEditTerritory("b", parent), false);
});

test("one globe transfer updates effective membership, refreshes the flat map and survives save and undo", t => {
  const { entries, calls } = prepare(t);
  assert.deepEqual(getTerritoryIds("FRA", { entries }), ["a", "b"]);
  assert.deepEqual(applyTerritoryEdit(["a", "a", "b", "c", "missing"], { entries, action: "transfer", tag: "GER" }),
    { changed: 2, skipped: 2, featureIds: ["a", "b"] });
  assert.equal(state.landIndex.has("b"), false);
  assert.deepEqual(calls.map(call => call.featureIds), [["a", "b"]]);
  assert.equal(getTerritoryOwner("b"), "GER");
  assert.deepEqual(getTerritoryIds("FRA", { entries }), []);
  assert.deepEqual(getTerritoryIds("GER", { entries }), ["a", "b", "c"]);
  assert.deepEqual(getEffectiveCountryMembership(state, "GER").memberIds.sort(), ["a", "b", "c"]);
  assert.equal(state.scenarioBaselineOwnersByFeatureId.b, "FRA");
  assert.equal(state.historyPast.length, 1);
  assert.equal(state.dirtyRevision, 1);
  const payload = FileManager.buildProjectPayload({ ...state, styleConfig: {} });
  const saved = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(payload)));
  assert.deepEqual(saved.visualOverrides, { a: "#557799", b: "#557799" });
  assert.ok(undoHistory());
  assert.deepEqual(state.visualOverrides, {});
  assert.equal(getTerritoryOwner("b"), "FRA");
  assert.ok(redoHistory());
  assert.deepEqual(state.visualOverrides, saved.visualOverrides);
});

test("flat-map selection reuses global source metadata outside the land index and groups mixed transfers in one edit", t => {
  const { entries } = prepare(t);
  state.scenarioBundleCacheById = { hoi4_1936: {
    chunkRegistry: { byLayer: { political: [{ id: "world", globalCoverage: true, lod: "coarse" }] } },
    chunkPayloadCacheById: { world: { payload: { features: [entries[1].feature] } } },
  } };
  state.runtimePoliticalTopology = { objects: { political: { geometries: [{ type: "Polygon", properties: { id: "c" }, arcs: [[0]] }] } } };
  state.visualOverrides = { a: "#557799" };
  assert.deepEqual(getTerritoryIds("GER").sort(), ["a", "c"]);
  assert.deepEqual(getTerritoryIds("FRA"), ["b"]);
  assert.equal(applyTerritoryEdit(["a", "b", "c"], { action: "transfer", tag: "FRA" }).changed, 2);
  assert.deepEqual(state.visualOverrides, { c: "#111155" });
  assert.equal(state.historyPast.length, 1);
  assert.ok(undoHistory());
  assert.deepEqual(state.visualOverrides, { a: "#557799" });
});

test("protected paint respects only-unpainted, explicit reset restores original identity and no-ops add no history", t => {
  const { entries, calls } = prepare(t);
  state.onlyUnpainted = true;
  state.visualOverrides = { a: "#557799" };
  assert.deepEqual(applyTerritoryEdit(["a", "b"], { entries, action: "paint" }), { featureIds: ["b"], changed: 1, skipped: 1 });
  assert.equal(getTerritoryOwner("a"), "GER");
  assert.equal(getTerritoryOwner("b"), "");
  assert.deepEqual(state.visualOverrides, { a: "#557799", b: "#dd99aa" });
  assert.equal(applyTerritoryEdit(["a", "b"], { entries, action: "transfer", tag: "ITA" }).changed, 0);
  assert.equal(applyTerritoryEdit(["a", "b"], { entries, action: "reset" }).changed, 2);
  assert.deepEqual(state.visualOverrides, {});
  assert.equal(getTerritoryOwner("b"), "FRA");
  assert.equal(applyTerritoryEdit(["a", "b"], { entries, action: "reset" }).changed, 0);
  assert.equal(calls.length, 2);
  assert.equal(state.historyPast.length, 2);
});

test("both surfaces skip helpers, water, noninteractive geometry, unknown targets and entries outside this snapshot", t => {
  prepare(t);
  const invalid = [
    feature("lake", { water_type: "lake" }), feature("base", { render_as_base_geography: true }),
    feature("ice", { detail_tier: "antarctic_sector", cntr_code: "AQ" }),
    feature("US_FB_12"), feature("shell", { scenario_helper_kind: "shell_fallback" }),
    feature("passive", { interactive: false }), feature("atl", { atl_color_rule: "atlantropa_sea", atl_interactive: true }),
    feature("constructor"), { ...feature("road"), geometry: { type: "LineString" } },
  ];
  for (const item of invalid) assert.equal(canEditTerritory(item.properties.id, item), false, item.properties.id);
  assert.equal(canEditTerritory("a", feature("b")), false);
  const entries = invalid.map(item => ({ id: item.properties.id, feature: item }));
  entries.push({ id: "b", selectable: false, feature: feature("b") });
  const requested = [...entries.map(item => item.id), "a", "missing"];
  assert.deepEqual(getTerritoryIds("FRA", { entries }), []);
  assert.equal(applyTerritoryEdit(requested, { action: "paint", entries }).changed, 0);
  assert.equal(applyTerritoryEdit(["missing"], { action: "paint" }).changed, 0);
  assert.deepEqual(state.visualOverrides, {});
  assert.equal(state.historyPast.length, 0);
});

test("preview includes only real changes, stays out of saves and matches a mixed transfer back to baseline", t => {
  const { entries, calls } = prepare(t);
  state.visualOverrides = { a: "#557799" };
  const ids = ["a", "b", "c", "c", "missing"];
  const options = { entries, tag: "FRA" };
  const preview = previewTerritoryTransfer(ids, options);
  assert.deepEqual(preview, {
    tag: "FRA", color: "#111155", featureIds: ["c", "a"], changed: 2, skipped: 2,
    breakdown: {
      changes: [{ owner: "GER", featureIds: ["a", "c"] }],
      unchanged: [
        { reason: "already-owned", featureIds: ["b"] },
        { reason: "unavailable", featureIds: ["missing"] },
      ],
    },
  });
  assert.deepEqual(getTerritoryIds("FRA", { entries }), ["b"]);
  assert.deepEqual(FileManager.buildProjectPayload({ ...state, styleConfig: {} }).visualOverrides, { a: "#557799" });
  assert.equal(state.isDirty, false);
  assert.equal(state.dirtyRevision, 0);
  assert.equal(state.historyPast.length, 0);
  assert.equal(calls.length, 0);
  const applied = applyTerritoryEdit(ids, { ...options, action: "transfer", preview });
  assert.deepEqual(applied.featureIds, preview.featureIds);
  assert.equal(applied.skipped, preview.skipped);
  assert.deepEqual(state.visualOverrides, { c: "#111155" });
  assert.equal(state.historyPast.length, 1);
  assert.ok(undoHistory());
  assert.deepEqual(state.visualOverrides, { a: "#557799" });
});

test("transfer details use current ownership and account for every selected parcel exactly once", t => {
  const { entries } = prepare(t);
  entries.push({ id: "d", feature: feature("d") }, { id: "e", feature: feature("e") },
    { id: "f", feature: feature("f"), selectable: false });
  state.scenarioBaselineOwnersByFeatureId = Object.freeze({ a: "FRA", b: "ITA", c: "GER", d: "FRA" });
  state.visualOverrides = { a: "#88bb99", d: "#557799" };
  state.onlyUnpainted = true;
  const ids = ["a", "b", "c", "d", "e", "f", "missing", "c"];
  const preview = previewTerritoryTransfer(ids, { tag: "GER", entries });
  assert.deepEqual(preview.breakdown, {
    changes: [
      { owner: "ITA", featureIds: ["b"] },
      { owner: "", featureIds: ["e"] },
    ],
    unchanged: [
      { reason: "protected", featureIds: ["a"] },
      { reason: "already-owned", featureIds: ["c", "d"] },
      { reason: "unavailable", featureIds: ["f", "missing"] },
    ],
  });
  assert.deepEqual(preview.featureIds, ["b", "e"]);
  assert.equal(preview.changed + preview.skipped, new Set(ids).size);
  const unchanged = previewTerritoryTransfer(["a", "c", "f"], { tag: "GER", entries });
  assert.equal(unchanged.changed, 0);
  assert.equal(unchanged.skipped, 3);
  assert.equal(unchanged.breakdown.unchanged.length, 3);
  state.onlyUnpainted = false;
  const unprotected = previewTerritoryTransfer(["a", "b"], { tag: "GER", entries });
  assert.deepEqual(unprotected.breakdown.changes, [{ owner: "ITA", featureIds: ["a", "b"] }]);
});

test("a changed owner or skip reason invalidates confirmation even when the changed parcel set is identical", t => {
  const { entries, calls } = prepare(t);
  state.onlyUnpainted = true;
  state.visualOverrides = { c: "#88bb99" };
  const ids = ["a", "b", "c"];
  const options = { tag: "GER", entries };
  const preview = previewTerritoryTransfer(ids, options);
  assert.deepEqual(preview.featureIds, ["a", "b"]);
  const commit = () => applyTerritoryEdit(ids, { ...options, action: "transfer", preview });
  state.scenarioBaselineOwnersByFeatureId = Object.freeze({ a: "ITA", b: "FRA", c: "GER" });
  assert.equal(commit().error, "stale");
  state.scenarioBaselineOwnersByFeatureId = Object.freeze({ a: "FRA", b: "FRA", c: "GER" });
  state.visualOverrides = {};
  assert.equal(commit().error, "stale");
  assert.equal(state.historyPast.length, 0);
  assert.equal(calls.length, 0);
  assert.equal(state.dirtyRevision, 0);
});

test("changed protection, destination, colors and same-size selections require a fresh preview", t => {
  const { entries, calls } = prepare(t);
  state.visualOverrides = { a: "#88bb99" };
  const ids = ["a", "b"];
  const options = { entries, tag: "GER" };
  const preview = previewTerritoryTransfer(ids, options);
  const apply = (targetIds = ids, tag = options.tag) =>
    applyTerritoryEdit(targetIds, { action: "transfer", entries, preview, tag });
  assert.equal(apply(ids, "FRA").error, "stale");
  assert.equal(apply(["b", "c"]).error, "stale");
  state.onlyUnpainted = true;
  assert.equal(apply().error, "stale");
  assert.deepEqual(previewTerritoryTransfer(ids, options).featureIds, ["b"]);
  state.onlyUnpainted = false;
  state.sovereignBaseColors.GER = "#777777";
  assert.equal(apply().error, "stale");
  state.sovereignBaseColors.GER = "#111155";
  assert.equal(previewTerritoryTransfer(ids, options).error, "ambiguous");
  assert.equal(apply().error, "ambiguous");
  assert.deepEqual(state.visualOverrides, { a: "#88bb99" });
  assert.equal(state.historyPast.length, 0);
  assert.equal(state.dirtyRevision, 0);
  assert.equal(calls.length, 0);
});

test("busy, invalid and ambiguous targets never mutate a project or initiate a refresh", t => {
  const { calls } = prepare(t);
  const transfer = tag => applyTerritoryEdit(["a"], { action: "transfer", tag });
  state.scenarioApplyInFlight = true;
  assert.equal(transfer("GER").error, "busy");
  state.scenarioApplyInFlight = false;
  state.sovereignBaseColors.ITA = "#557799";
  assert.equal(transfer("GER").error, "ambiguous");
  assert.equal(transfer("missing").error, "country");
  state.sovereignBaseColors.ITA = "invalid";
  assert.equal(transfer("ITA").error, "color");
  assert.equal(applyTerritoryEdit(["a"], { action: "paint", color: "none" }).error, "color");
  assert.equal(applyTerritoryEdit(["a"], { action: "delete" }).error, "action");
  assert.deepEqual(state.visualOverrides, {});
  assert.equal(calls.length, 0);
  assert.equal(state.dirtyRevision, 0);
});
