import assert from "node:assert/strict";
import test from "node:test";
import { FileManager } from "../js/core/file_manager.js";
import { stageImportedProjectPatch } from "../js/core/interaction_funnel.js";
import { commitImportedProjectPatch } from "../js/core/interaction_funnel/import_apply_orchestration.js";
import { createScenarioLifecycleRuntime } from "../js/core/scenario/lifecycle_runtime.js";
import { captureScenarioApplyRollbackSnapshot, restoreScenarioApplyRollbackSnapshot } from "../js/core/scenario/scenario_rollback.js";
import { state } from "../js/core/state.js";

test("同剧本项目往返时整表替换，旧项目清空覆盖", () => {
  const target = { activeScenarioId: "tno_1962" };
  const load = payload => {
    const data = FileManager.normalizeImportedProjectData(JSON.parse(JSON.stringify(payload)));
    const { patch } = stageImportedProjectPatch(data, {
      scenarioState: target,
      preparedScenario: { staged: { scenarioColorMap: {} } },
      importedOwnershipState: { sovereigntyByFeatureId: {} },
    });
    commitImportedProjectPatch(target, patch);
  };
  const save = overrides => FileManager.buildProjectPayload({ ...target, countryProfileOverrides: overrides });
  for (const overrides of [{ AA: { policies: { industry: 0, tax: 2 } } }, { BB: { policies: { tax: 1 } } }]) {
    load(save(overrides));
    assert.deepEqual(target.countryProfileOverrides, overrides);
  }
  const legacy = save(target.countryProfileOverrides);
  delete legacy.countryProfileOverrides;
  load(legacy);
  assert.deepEqual(target.countryProfileOverrides, {});
});

test("项目规范化只接受合法国家键、类别键和非负整数档位", () => {
  const policies = { "tax-rate_2": 0, negative: -1, decimal: 0.5, text: "1", "bad key": 1,
    ["__proto__"]: 1, prototype: 1, constructor: 1 };
  const entry = { policies, extra: 1 };
  const raw = { "A-1": entry, ["__proto__"]: entry, prototype: entry, constructor: entry, "bad tag": entry,
    BB: { policies: [2] }, CC: null, DD: {}, EE: { policies: {} } };
  for (const value of [null, [entry], 1, "x"]) {
    assert.deepEqual(FileManager.normalizeImportedProjectData({ countryProfileOverrides: value }).countryProfileOverrides, {});
  }
  assert.deepEqual(FileManager.normalizeImportedProjectData({ countryProfileOverrides: raw }).countryProfileOverrides,
    { "A-1": { policies: { "tax-rate_2": 0 } } });
});

test("项目往返保留人物和精神编号且拒绝路径值", () => {
  const target = { activeScenarioId: "tno_1962" };
  const overrides = { AA: { policies: { tax: 1 }, leaderId: "leader_2", spirits: ["spirit_a", "spirit_b"] } };
  const payload = FileManager.buildProjectPayload({ ...target, countryProfileOverrides: overrides });
  const normalized = FileManager.normalizeImportedProjectData(payload).countryProfileOverrides;
  assert.deepEqual(normalized, overrides);
  assert.deepEqual(FileManager.normalizeImportedProjectData({ countryProfileOverrides: {
    AA: { leaderId: "../portrait.png", spirits: ["../spirit", "spirit_ok"] },
  } }).countryProfileOverrides, { AA: { spirits: ["spirit_ok"] } });
});

test("重置和退出剧本清空档位，激活事务回滚恢复原值", () => {
  const overrides = { AA: { policies: { tax: 2 } } };
  state.activeScenarioId = "tno_1962";
  state.scenarioBaselineOwnersByFeatureId = {};
  state.countryProfileOverrides = overrides;
  const snapshot = captureScenarioApplyRollbackSnapshot();
  const noop = () => {};
  const lifecycle = createScenarioLifecycleRuntime({
    state, getScenarioMapSemanticMode: () => "countries", ensureSovereigntyState: noop,
    getScenarioDefaultCountryCode: () => "AA", setScenarioAuditUiState: noop, markDirty: noop,
    runPostScenarioResetEffects: noop, normalizeScenarioId: String, releaseScenarioAuditPayload: noop,
    resetScenarioChunkRuntimeState: noop, applyBlankScenarioPresentationDefaults: noop,
    createDefaultScenarioReleasableIndex: () => ({}), syncResolvedDefaultCountryPalette: () => ({}),
    restoreScenarioOceanFillAfterExit: noop, restoreScenarioDisplaySettingsAfterExit: noop, runPostScenarioClearEffects: noop,
  });
  assert.ok(lifecycle.resetToScenarioBaseline());
  assert.deepEqual(state.countryProfileOverrides, {});
  assert.ok(restoreScenarioApplyRollbackSnapshot(snapshot));
  assert.deepEqual(state.countryProfileOverrides, overrides);
  lifecycle.clearActiveScenario();
  assert.deepEqual(state.countryProfileOverrides, {});
});
