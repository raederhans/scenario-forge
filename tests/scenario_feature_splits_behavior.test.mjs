import assert from "node:assert/strict";
import test from "node:test";
import { migrateMergedFeatureProjectData, resolveFeatureMergeLineage } from "../js/core/feature_merge_migration.js";

const splits = { CN_M: ["CN_M__SPLIT_S", "CN_M__SPLIT_N"] };

const children = splits.CN_M;
const parent = "PL_POW_2209";
const danzig = parent + "__SPLIT_DANZIG";
const danzigLeaves = [danzig + "__SPLIT_MARIENBURG", danzig + "__SPLIT_REST"];
const rest = parent + "__SPLIT_REST";
const leaves = [...danzigLeaves, rest];
const nested = { feature_splits: { [parent]: leaves, [danzig]: danzigLeaves } };

test("old parent paint and memberships copy to every child, child edits take precedence", () => {
  const data = { visualOverrides: { CN_M: "red", [children[0]]: "blue" },
    customPresets: { CN: [{ ids: ["CN_M"] }] }, specialZoneLayers: { layers: [{ memberFeatureIds: ["CN_M"] }] } };
  const result = migrateMergedFeatureProjectData(data, resolveFeatureMergeLineage(null, "hoi4_1936", splits), new Set(children));
  assert.deepEqual(result.data.visualOverrides, { [children[0]]: "blue", [children[1]]: "red" });
  assert.deepEqual(result.data.customPresets.CN[0].ids, children);
  assert.deepEqual(result.data.specialZoneLayers.layers[0].memberFeatureIds, children);
  assert.deepEqual(migrateMergedFeatureProjectData(data, resolveFeatureMergeLineage(null, "modern_world"), new Set(["CN_M"])).data, data);
});

test("nested migration inherits the nearest paint and deduplicates overlapping memberships", () => {
  const lineage = resolveFeatureMergeLineage(null, "hoi4_1936", nested.feature_splits);
  const data = { visualOverrides: { [parent]: "red", [danzig]: "blue" },
    customPresets: { PL: [{ ids: [parent, danzig, danzigLeaves[0]] }] } };
  const migrate = () => migrateMergedFeatureProjectData(data, lineage, new Set(leaves)).data;
  const expected = { [danzigLeaves[0]]: "blue", [danzigLeaves[1]]: "blue", [rest]: "red" };
  const result = migrate();
  assert.deepEqual(result.visualOverrides, expected);
  assert.deepEqual(result.customPresets.PL[0].ids, leaves);
  data.visualOverrides[danzigLeaves[0]] = "green";
  assert.deepEqual(migrate().visualOverrides, { ...expected, [danzigLeaves[0]]: "green" });
});


test("redirects preserve current bank paint, prioritize old bank edits over inherited parent paint and retain anchors", () => {
  const old = "RU_RAY_50074027B61241799946425";
  const east = "RU_CITY_VOLGOGRAD__SPLIT_EAST", west = "RU_CITY_VOLGOGRAD__SPLIT_WEST";
  const oldEast = old + "__SPLIT_EAST", oldWest = old + "__SPLIT_WEST";
  const redirects = { [oldEast]: east, [oldWest]: west };
  const lineage = resolveFeatureMergeLineage(null, "rcw_1919", { [old]: [east, west] }, redirects);
  const data = {
    visualOverrides: { [old]: "red", [oldEast]: "blue", [oldWest]: "yellow", [west]: "green" },
    customPresets: { RU: [{ ids: [oldEast, oldWest, west] }] },
    specialZoneLayers: { layers: [{ memberFeatureIds: [oldEast, oldWest] }], storySteps: [{ focusFeatureId: oldEast }] },
    unitCounters: [{ anchor: { featureId: oldEast }, layoutAnchor: { kind: "feature", key: oldWest } }],
    divisions: [{ anchor: { featureId: oldWest } }], headquarters: [{ anchor: { featureId: oldEast } }],
  };
  const discarded = [];
  // A shared base still names both retired leaves, but the target manifest retires them.
  const valid = new Set([east, west, oldEast, oldWest]);
  const result = migrateMergedFeatureProjectData(data, lineage, valid, id => discarded.push(id)).data;
  assert.deepEqual(result.visualOverrides, { [west]: "green", [east]: "blue" });
  assert.deepEqual(result.customPresets.RU[0].ids, [east, west]);
  assert.deepEqual(result.specialZoneLayers.layers[0].memberFeatureIds, [east, west]);
  assert.equal(result.specialZoneLayers.storySteps[0].focusFeatureId, east);
  assert.deepEqual(result.unitCounters[0], { anchor: { featureId: east }, layoutAnchor: { kind: "feature", key: west } });
  assert.equal(result.divisions[0].anchor.featureId, west);
  assert.equal(result.headquarters[0].anchor.featureId, east);
  assert.deepEqual(discarded, [oldWest]);
  assert.equal(data.visualOverrides[oldEast], "blue");
});

test("redirect chains settle at the current leaf and conflicting aliases never choose by order", () => {
  const lineage = resolveFeatureMergeLineage(null, "target", {}, { OLD_A: "MIDDLE", MIDDLE: "FINAL", OLD_B: "FINAL" });
  const valid = new Set(["FINAL"]);
  const migrate = visualOverrides => {
    const discarded = [];
    const result = migrateMergedFeatureProjectData({ visualOverrides }, lineage, valid, id => discarded.push(id));
    return { overrides: result.data.visualOverrides, discarded };
  };
  assert.deepEqual(migrate({ OLD_A: "blue", OLD_B: "blue" }), { overrides: { FINAL: "blue" }, discarded: [] });
  assert.deepEqual(migrate({ OLD_B: "green", OLD_A: "blue" }), { overrides: {}, discarded: ["OLD_B", "OLD_A"] });
  assert.deepEqual(migrate({ OLD_A: "blue", FINAL: "green" }), { overrides: { FINAL: "green" }, discarded: ["OLD_A"] });
});
