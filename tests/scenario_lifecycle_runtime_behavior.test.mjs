import test from "node:test";
import assert from "node:assert/strict";
import { createScenarioLifecycleRuntime } from "../js/core/scenario/lifecycle_runtime.js";
import { createScenarioApplyPipeline } from "../js/core/scenario/scenario_apply_pipeline.js";
import { captureScenarioReadinessState } from "../js/core/state/actions/scenario_readiness_actions.js";
import { state as appState } from "../js/core/state.js";
import { resolveScenarioShellOwnerCode } from "../js/core/scenario/scenario_shell_overlay.js";
import { getPoliticalBorderSources, selectPoliticalBorderTopology } from "../js/core/renderer/regional_backdrop.js";
import { createDeferredDetailPromotionOwner } from "../js/bootstrap/deferred_detail_promotion.js";

test("scenario shell explicit hints outrank inferred neighbor majority", () => {
  const ownerVotes = new Map([
    ["NBR", 3],
    ["MIN", 1],
  ]);

  assert.equal(resolveScenarioShellOwnerCode({
    directOwnerCode: "DIR",
    ownerHintCode: "OWN",
    controllerHintCode: "CTL",
    ownerVotes,
    countryFallbackCode: "FBK",
  }), "DIR");
  assert.equal(resolveScenarioShellOwnerCode({
    ownerHintCode: "OWN",
    controllerHintCode: "CTL",
    ownerVotes,
    countryFallbackCode: "FBK",
  }), "OWN");
  assert.equal(resolveScenarioShellOwnerCode({
    controllerHintCode: "CTL",
    ownerVotes,
    countryFallbackCode: "FBK",
  }), "CTL");
  assert.equal(resolveScenarioShellOwnerCode({ ownerVotes, countryFallbackCode: "FBK" }), "NBR");
  assert.equal(resolveScenarioShellOwnerCode({ countryFallbackCode: "FBK" }), "FBK");
});
function createLifecycleRuntime(runtimeState, overrides = {}) {
  return createScenarioLifecycleRuntime({
    state: runtimeState,
    countryNames: { FR: "France", DE: "Germany" },
    defaultCountryPalette: { FR: "#00f", DE: "#000" },
    createDefaultScenarioReleasableIndex: () => ({ ids: [] }),
    ensureSovereigntyState: () => {},
    getScenarioDefaultCountryCode: () => "FR",
    getScenarioMapSemanticMode: () => "countries",
    markDirty: () => {},
    disableScenarioParentBorders: () => {},
    normalizeScenarioId: (value) => String(value || "").trim(),
    releaseScenarioAuditPayload: () => {},
    resetScenarioChunkRuntimeState: () => {},
    restoreScenarioDisplaySettingsAfterExit: () => {},
    restoreScenarioOceanFillAfterExit: () => {},
    runPostScenarioClearEffects: () => {},
    runPostScenarioResetEffects: () => {},
    scenarioDetailMinRatioStrict: 0.75,
    setScenarioAuditUiState: () => {},
    syncResolvedDefaultCountryPalette: () => ({ FR: "#00f", DE: "#000" }),
    applyBlankScenarioPresentationDefaults: () => {},
    ...overrides,
  });
}
function createBaseState(overrides = {}) {
  return {
    activeScenarioId: "tno_1962",
    activeScenarioManifest: { scenario_id: "tno_1962" },
    ui: {},
    ...overrides,
  };
}

function createRenderableScenarioTopology() {
  return {
    type: "Topology",
    objects: {
      political: {
        type: "GeometryCollection",
        geometries: [
          {
            type: "Polygon",
            properties: { id: "POL-A" },
            arcs: [],
          },
        ],
      },
    },
    arcs: [],
  };
}

function createApplyPipelineForRuntimeTest(runtimeState, overrides = {}) {
  return createScenarioApplyPipeline({
    runtimeState,
    countryNames: {},
    normalizeScenarioId: (value) => String(value || "").trim(),
    scenarioSupportsChunkedRuntime: () => false,
    scenarioBundleUsesChunkedLayer: () => false,
    scenarioBundleHasChunkedData: () => false,
    prepareScenarioDetailTopologyState: async () =>
      ({ detailPromoted: true, scenarioReadinessPatch: captureScenarioReadinessState(runtimeState).values }),
    hasUsablePoliticalTopology: () => true,
    scenarioNeedsDetailTopology: () => false,
    getScenarioDisplayName: () => "Sample",
    getScenarioTargetPaletteId: () => "default",
    hasActiveScenarioPaletteLoaded: () => true,
    applyActivePaletteState: () => {},
    setActivePaletteSource: async () => true,
    publishScenarioPaletteAndToolbarState: () => {},
    getScenarioDefaultCountryCode: () => "AAA",
    getScenarioMapSemanticMode: () => "political",
    buildScenarioReleasableIndex: () => ({}),
    getScenarioReleasableCountries: () => ({}),
    normalizeScenarioCoreMap: (value) => value || {},
    normalizeScenarioDistrictGroupsPayload: () => null,
    getActiveScenarioMergedChunkLayerPayload: () => undefined,
    getScenarioDecodedCollection: () => null,
    getScenarioTopologyFeatureCollection: () => null,
    getScenarioNameMap: () => ({ AAA: "Alpha" }),
    getMissingScenarioNameTags: () => [],
    getScenarioFixedOwnerColors: () => ({ AAA: "#111111" }),
    buildHoi4FarEastSovietOwnerBackfill: () => ({}),
    buildScenarioRuntimeVersionTag: () => "sample:sha",
    mergeReleasableCatalogs: () => null,
    buildScenarioDistrictGroupByFeatureId: () => new Map(),
    syncScenarioLocalizationState: () => {},
    applyBlankScenarioPresentationDefaults: () => {},
    setScenarioAuditUiState: () => {},
    getScenarioBaselineHashFromBundle: (bundle) => bundle?.manifest?.baseline_hash || "baseline",
    disableScenarioParentBorders: () => {},
    syncScenarioInspectorSelection: () => {},
    applyScenarioPaintMode: () => {},
    syncScenarioOceanFillForActivation: () => {},
    applyScenarioPerformanceHints: () => {},
    scheduleScenarioChunkRefresh: () => {},
    resetScenarioChunkRuntimeState: () => {},
    ensureRuntimeChunkLoadState: () => ({}),
    hasRenderableScenarioPoliticalTopology: () => true,
    normalizeScenarioFeatureCollection: (value) => value,
    cloneScenarioStateValue: (value) => value,
    ...overrides,
  });
}

function createScenarioApplyBundleForRuntimeTest(scenarioId = "sample") {
  return {
    manifest: {
      scenario_id: scenarioId,
      baseline_hash: `${scenarioId}:baseline`,
    },
    countriesPayload: {
      countries: {
        AAA: {
          display_name: "Alpha",
          color_hex: "#111111",
        },
      },
    },
    ownersPayload: {
      owners: {
        "AAA-1": "AAA",
      },
    },
    coresPayload: {
      cores: {
        "AAA-1": ["AAA"],
      },
    },
    runtimeTopologyPayload: createRenderableScenarioTopology(),
  };
}

function completeWorldBundle() {
  const bundle = createScenarioApplyBundleForRuntimeTest("modern_world");
  bundle.manifest.runtime_topology_url = "data/scenarios/modern_world/runtime_topology.topo.pgeom.gz";
  bundle.manifest.summary = { feature_count: 1000 };
  bundle.runtimeTopologyPayload.arcs = [[[0, 0], [0, 1], [1, 0], [0, 0]]];
  bundle.runtimeTopologyPayload.objects.political.geometries = Array.from({ length: 1000 }, (_, index) =>
    ({ type: "Polygon", properties: { id: "AAA-" + (index + 1) }, arcs: [[0]] }));
  return bundle;
}

test("complete standalone maps supply their own detail and borders without replacing the base map", async () => {
  for (const mapMode of ["blank", "political"]) {
    const model = createBaseState({ topologyBundleMode: "single", topologyDetail: null, detailDeferred: true });
    const bundle = completeWorldBundle();
    const pipeline = createApplyPipelineForRuntimeTest(model, {
      getScenarioMapSemanticMode: () => mapMode,
      prepareScenarioDetailTopologyState: () => assert.fail("downloaded an unused global topology"),
      hasUsablePoliticalTopology: () => false, scenarioNeedsDetailTopology: () => true,
    });
    const staged = await pipeline.prepareScenarioApplyState(bundle, { syncPalette: false });
    const patch = staged.scenarioReadinessPatch;
    assert.equal(patch.topologyBundleMode, "composite");
    assert.equal(patch.topologyDetail, null);
    assert.equal(patch.detailPromotionCompleted, true);
    assert.equal(patch.detailDeferred, false);
    assert.equal(model.topologyBundleMode, "single");
    const state = { ...model, ...patch, activeScenarioId: bundle.manifest.scenario_id,
      activeScenarioManifest: bundle.manifest, scenarioRuntimeTopologyData: bundle.runtimeTopologyPayload };
    const primary = createRenderableScenarioTopology();
    assert.equal(selectPoliticalBorderTopology(state, primary), bundle.runtimeTopologyPayload);
    const sources = getPoliticalBorderSources(state);
    assert.equal(sources.length, 1);
    assert.equal(sources[0].topology, bundle.runtimeTopologyPayload);
    state.activeScenarioId = "";
    assert.equal(selectPoliticalBorderTopology(state, primary), primary);
  }
});

test("partial and explicitly sourced scenarios retain the detail loading fallback", async () => {
  for (const change of [
    bundle => { bundle.manifest.summary.feature_count++; },
    bundle => { bundle.manifest.detail_source = "na_v1"; },
    bundle => { bundle.runtimeTopologyPayload.arcs = []; },
    bundle => { delete bundle.manifest.runtime_topology_url; },
  ]) {
    const bundle = completeWorldBundle();
    change(bundle);
    const model = createBaseState();
    let calls = 0;
    const pipeline = createApplyPipelineForRuntimeTest(model, {
      prepareScenarioDetailTopologyState: async () => {
        calls++;
        return { detailPromoted: true, scenarioReadinessPatch: captureScenarioReadinessState(model).values };
      },
    });
    await pipeline.prepareScenarioApplyState(bundle, { syncPalette: false });
    assert.equal(calls, 1);
  }
});

test("clearing a standalone scene drops its decoded parcels before rebuilding the base map", () => {
  const bundle = completeWorldBundle();
  const baseline = createRenderableScenarioTopology();
  const model = createBaseState({
    activeScenarioId: bundle.manifest.scenario_id, activeScenarioManifest: bundle.manifest,
    topologyBundleMode: "composite", topologyDetail: null, detailPromotionCompleted: true,
    runtimePoliticalTopology: bundle.runtimeTopologyPayload, scenarioRuntimeTopologyData: bundle.runtimeTopologyPayload,
    defaultRuntimePoliticalTopology: baseline,
    runtimePoliticalFeatureCollectionSeed: { features: [{ id: "previous" }] },
    runtimePoliticalMetaSeed: { featureIds: ["previous"] },
  });
  let refreshed = false;
  createLifecycleRuntime(model, { runPostScenarioClearEffects() {
    refreshed = true;
    assert.equal(model.runtimePoliticalTopology, baseline);
    assert.equal(model.runtimePoliticalFeatureCollectionSeed, null);
    assert.equal(model.runtimePoliticalMetaSeed, null);
  } }).clearActiveScenario();
  assert.equal(refreshed, true);
  assert.equal(model.detailDeferred, true);
});

test("deferred promotion accepts a complete active scenario but restores independent detail on exit", async t => {
  const bundle = completeWorldBundle();
  const model = createBaseState({
    activeScenarioId: bundle.manifest.scenario_id, activeScenarioManifest: bundle.manifest,
    topologyBundleMode: "single", topologyDetail: null, detailDeferred: true,
    runtimePoliticalTopology: bundle.runtimeTopologyPayload, scenarioRuntimeTopologyData: bundle.runtimeTopologyPayload,
  });
  const previous = appState.scenarioDataHealth;
  t.after(() => { appState.scenarioDataHealth = previous; });
  const detail = createRenderableScenarioTopology();
  const base = createRenderableScenarioTopology();
  let loads = 0;
  const owner = createDeferredDetailPromotionOwner({ runtimeState: model, helpers: {
    loadDetailBundle: async ({ includeRuntimePolitical }) => {
      loads++;
      return { topologyDetail: detail, runtimePoliticalTopology: includeRuntimePolitical ? base : null };
    },
    yieldToInput: async () => {},
  } });
  assert.equal(await owner.ensureDetailTopologyReady({ applyMapData: false }), true);
  assert.equal(model.topologyBundleMode, "composite");
  assert.equal(model.detailPromotionCompleted, true);
  assert.equal(loads, 0);
  Object.assign(model, { activeScenarioId: "", activeScenarioManifest: null, topologyBundleMode: "single",
    topologyDetail: null, runtimePoliticalTopology: null, scenarioRuntimeTopologyData: null,
    detailDeferred: true, detailPromotionCompleted: false });
  assert.equal(await owner.ensureDetailTopologyReady({ applyMapData: false }), true);
  assert.equal(model.topologyDetail, detail);
  assert.equal(model.runtimePoliticalTopology, base, "exiting after a skipped load must restore the same base parcels");
  assert.equal(model.defaultRuntimePoliticalTopology, base);
  assert.equal(loads, 1);
});

test("default activation rollback restores localization, audit, and blank defaults with absent-key semantics", async () => {
  const model = createBaseState({
    activeScenarioId: "before-default-observer",
    mapSemanticMode: "political",
  });
  const pipeline = createApplyPipelineForRuntimeTest(model, {
    getScenarioMapSemanticMode: () => "blank",
    syncScenarioLocalizationState: () => {
      model.scenarioGeoLocalePatchData = { id: "geo-after" };
      model.scenarioCityOverridesData = { id: "cities-after" };
      model.cityLayerRevision = 42;
      model.locales = { geo: { After: { en: "After" } } };
      model.geoAliasToStableKey = { after: "After" };
    },
    applyBlankScenarioPresentationDefaults: () => {
      model.showCityPoints = false;
    },
    setScenarioAuditUiState: () => {
      model.scenarioAuditUi = {
        loading: false,
        loadedForScenarioId: "blank_target",
        errorMessage: "",
      };
    },
    disableScenarioParentBorders: () => {
      throw new Error("injected observer failure after localization");
    },
  });
  const bundle = createScenarioApplyBundleForRuntimeTest("blank_target");
  bundle.manifest.map_mode = "blank";
  const staged = await pipeline.prepareScenarioApplyState(bundle, {
    syncPalette: false,
  });

  assert.throws(
    () => pipeline.applyPreparedScenarioState(bundle, staged),
    /injected observer failure after localization/,
  );
  [
    "scenarioGeoLocalePatchData",
    "scenarioCityOverridesData",
    "cityLayerRevision",
    "scenarioAuditUi",
    "locales",
    "geoAliasToStableKey",
    "showCityPoints",
  ].forEach((key) => {
    assert.equal(
      Object.prototype.hasOwnProperty.call(model, key),
      false,
      `${key} should remain absent after default rollback`,
    );
  });
});

test("deferred metadata cannot publish after a scenario switch", async (t) => {
  const { scheduleScenarioDeferredBundleMetadataLoad } = await import("../js/core/scenario/scenario_resources.js");
  const previous = appState.activeScenarioId;
  t.after(() => { appState.activeScenarioId = previous; });
  appState.activeScenarioId = "alpha";
  let timerCallback;
  t.mock.method(globalThis, "setTimeout", callback => { timerCallback = callback; return 1; });
  const bundle = { bundleLevel: "full", manifest: { scenario_id: "alpha", district_groups_url: "/districts.json" } };
  const payload = { scenario_id: "alpha", tags: { AAA: { districts: { d1: { feature_ids: ["feature-1"] } } } } };
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(payload)));
  scheduleScenarioDeferredBundleMetadataLoad(bundle, { d3Client: { json: async () => payload }, isScenarioApplyRequestCurrent: () => true });
  appState.activeScenarioId = "beta";
  await timerCallback();
  await bundle.deferredMetadataLoadPromise;
  assert.equal(appState.scenarioDistrictGroupsData?.scenario_id === "alpha", false);
});
