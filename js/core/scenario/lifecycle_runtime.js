import { baseCityNameOverrides } from "../capital_overrides.js";
import { isRegionalScenario } from "./scenario_region.js";
import { serializeProjectCountries, unregisterProjectCountryState } from "../project_countries.js";
import { callRuntimeHook } from "../state/index.js";
import { normalizePaintMode } from "../map_editing_policy.js";
import { normalizeQuickFillScope } from "../quick_fill_hierarchy.js";
import {
  createDefaultScenarioDataHealth,
  createDefaultScenarioHydrationHealthGate,
} from "../state/scenario_runtime_state.js";
import { setScenarioChunkRuntimeHooksState } from "../state/actions/scenario_chunk_runtime_actions.js";
import { setScenarioPoliticalChunkPayloadState } from "../state/actions/scenario_chunk_promotion_actions.js";
import { resetDivisionDeploymentState } from "../state/actions/strategic_overlay_actions.js";
import {
  restoreScenarioDataHealthState,
  restoreScenarioHydrationHealthGateState,
} from "../state/actions/scenario_health_actions.js";

function createScenarioLifecycleRuntime({
  state = null,
  runtimeState: explicitRuntimeState = null,
  countryNames,
  defaultCountryPalette,
  createDefaultScenarioReleasableIndex,
  ensureSovereigntyState,
  getScenarioDefaultCountryCode,
  getScenarioMapSemanticMode,
  markDirty,

  normalizeScenarioId,
  releaseScenarioAuditPayload,
  resetScenarioChunkRuntimeState,
  restoreScenarioDisplaySettingsAfterExit,
  restoreScenarioOceanFillAfterExit,
  runPostScenarioClearEffects,
  runPostScenarioResetEffects,
  scenarioDetailMinRatioStrict,
  setScenarioAuditUiState,
  syncResolvedDefaultCountryPalette,
  applyBlankScenarioPresentationDefaults,
} = {}) {
  const runtimeState = explicitRuntimeState || state;

  function syncScenarioInspectorSelection(countryCode = "") {
    const normalized = String(countryCode || "").trim().toUpperCase();
    runtimeState.selectedInspectorCountryCode = normalized;
    runtimeState.inspectorHighlightCountryCode = normalized;
    // 上一个剧本的显式地块 ID 不属于新剧本，留着会压住国家高亮。
    runtimeState.inspectorHighlightFeatureIds = [];
    runtimeState.inspectorHighlightGroupMode = false;
    runtimeState.inspectorHighlightLabel = "";
    runtimeState.inspectorExpansionInitialized = false;
    if (runtimeState.expandedInspectorContinents instanceof Set) {
      runtimeState.expandedInspectorContinents.clear();
    }
    if (runtimeState.expandedInspectorReleaseParents instanceof Set) {
      runtimeState.expandedInspectorReleaseParents.clear();
    }
  }

  function disableScenarioParentBorders() {
    if (!runtimeState.activeScenarioId && runtimeState.scenarioParentBorderEnabledBeforeActivate === null) {
      runtimeState.scenarioParentBorderEnabledBeforeActivate = {
        ...(runtimeState.parentBorderEnabledByCountry || {}),
      };
    }
    const next = {};
    Object.keys(runtimeState.parentBorderEnabledByCountry || {}).forEach((countryCode) => {
      next[countryCode] = false;
    });
    runtimeState.parentBorderEnabledByCountry = next;
    callRuntimeHook(runtimeState, "updateParentBorderCountryListFn");
  }

  function restoreParentBordersAfterScenario() {
    if (runtimeState.scenarioParentBorderEnabledBeforeActivate && typeof runtimeState.scenarioParentBorderEnabledBeforeActivate === "object") {
      runtimeState.parentBorderEnabledByCountry = {
        ...runtimeState.scenarioParentBorderEnabledBeforeActivate,
      };
    }
    runtimeState.scenarioParentBorderEnabledBeforeActivate = null;
    callRuntimeHook(runtimeState, "updateParentBorderCountryListFn");
  }

  function applyScenarioPaintMode() {
    if (!runtimeState.scenarioPaintModeBeforeActivate) {
      runtimeState.scenarioPaintModeBeforeActivate = {
        paintMode: normalizePaintMode(runtimeState.paintMode),
        interactionGranularity: String(runtimeState.interactionGranularity || "subdivision") === "country"
          ? "country"
          : "subdivision",
        batchFillScope: normalizeQuickFillScope(runtimeState.batchFillScope),
        politicalEditingExpanded: false,
      };
    }
    runtimeState.paintMode = "visual";
    runtimeState.interactionGranularity = "subdivision";
    if (runtimeState.ui && typeof runtimeState.ui === "object") {
      runtimeState.ui.politicalEditingExpanded = false;
      runtimeState.ui.scenarioVisualAdjustmentsOpen = false;
    }
    callRuntimeHook(runtimeState, "updatePaintModeUIFn");
  }

  function restorePaintModeAfterScenario() {
    const previous = runtimeState.scenarioPaintModeBeforeActivate;
    if (previous && typeof previous === "object") {
      runtimeState.paintMode = normalizePaintMode(previous.paintMode);
      runtimeState.interactionGranularity = previous.interactionGranularity === "country"
        ? "country"
        : "subdivision";
      runtimeState.batchFillScope = normalizeQuickFillScope(previous.batchFillScope);
      if (runtimeState.ui && typeof runtimeState.ui === "object") {
        runtimeState.ui.politicalEditingExpanded = false;
        runtimeState.ui.scenarioVisualAdjustmentsOpen = false;
      }
    }
    runtimeState.scenarioPaintModeBeforeActivate = null;
    callRuntimeHook(runtimeState, "updatePaintModeUIFn");
  }

  function resetToScenarioBaseline(
    {
      renderNow = true,
      markDirtyReason = "scenario-reset",
      showToastOnComplete = false,
      showToast = null,
      t = null,
    } = {}
  ) {
    if (!runtimeState.activeScenarioId || !runtimeState.scenarioBaselineOwnersByFeatureId) {
      return false;
    }
    // reset 只回到当前 scenario baseline，保留 inspector 展开上下文，方便用户继续核对同一批区域。
    const previousSelectedInspectorCountryCode = String(runtimeState.selectedInspectorCountryCode || "").trim().toUpperCase();
    const previousExpandedInspectorContinents = runtimeState.expandedInspectorContinents instanceof Set
      ? new Set(runtimeState.expandedInspectorContinents)
      : new Set();
    const previousExpandedInspectorReleaseParents = runtimeState.expandedInspectorReleaseParents instanceof Set
      ? new Set(runtimeState.expandedInspectorReleaseParents)
      : new Set();
    const previousInspectorExpansionInitialized = !!runtimeState.inspectorExpansionInitialized;
    runtimeState.sovereigntyByFeatureId = { ...(runtimeState.scenarioBaselineOwnersByFeatureId || {}) };
    runtimeState.scenarioAutoShellOwnerByFeatureId = {};
    runtimeState.mapSemanticMode = getScenarioMapSemanticMode(runtimeState.activeScenarioManifest, runtimeState.mapSemanticMode);
    if (runtimeState.mapSemanticMode === "blank") {
      applyBlankScenarioPresentationDefaults();
    }
    runtimeState.scenarioShellOverlayRevision = (Number(runtimeState.scenarioShellOverlayRevision) || 0) + 1;
    runtimeState.sovereigntyInitialized = false;
    ensureSovereigntyState({ force: true });
    runtimeState.parentBordersVisible = false;
    runtimeState.visualOverrides = {};
    runtimeState.capitalOverrides = {};
    runtimeState.atlantropaLayers = {};
    runtimeState.countryProfileOverrides = {};
    runtimeState.politicalOverrides = {};
    runtimeState.politicalAlliances = {};
    runtimeState.projectCities = [];
    resetDivisionDeploymentState(runtimeState);
    runtimeState.cityNameOverrides = baseCityNameOverrides(runtimeState.cityNameOverrides);
    for (const { tag } of serializeProjectCountries(runtimeState)) unregisterProjectCountryState(runtimeState, tag);
    runtimeState.sovereignBaseColors = { ...(runtimeState.scenarioFixedOwnerColors || {}) };

    runtimeState.activeSovereignCode = runtimeState.mapSemanticMode === "blank"
      ? ""
      : (
        getScenarioDefaultCountryCode(
          runtimeState.activeScenarioManifest,
          runtimeState.scenarioCountriesByTag
        ) || String(runtimeState.activeSovereignCode || "").trim().toUpperCase()
      );
    if (runtimeState.ui && typeof runtimeState.ui === "object") {
      runtimeState.ui.scenarioVisualAdjustmentsOpen = false;
    }
    const restoredInspectorCode =
      previousSelectedInspectorCountryCode && runtimeState.scenarioCountriesByTag?.[previousSelectedInspectorCountryCode]
        ? previousSelectedInspectorCountryCode
        : "";
    runtimeState.selectedInspectorCountryCode = restoredInspectorCode;
    runtimeState.inspectorHighlightCountryCode = restoredInspectorCode;
    runtimeState.inspectorHighlightFeatureIds = [];
    runtimeState.inspectorHighlightGroupMode = false;
    runtimeState.inspectorHighlightLabel = "";
    runtimeState.expandedInspectorContinents = previousExpandedInspectorContinents;
    runtimeState.expandedInspectorReleaseParents = previousExpandedInspectorReleaseParents;
    runtimeState.inspectorExpansionInitialized =
      previousInspectorExpansionInitialized || previousExpandedInspectorContinents.size > 0;
    setScenarioAuditUiState({
      loading: false,
      errorMessage: "",
    });
    runtimeState.scenarioBorderMode = "scenario_owner_only";
    disableScenarioParentBorders();
    runPostScenarioResetEffects({
      scenarioId: runtimeState.activeScenarioId,
      renderNow,
    });
    if (markDirtyReason) {
      markDirty(markDirtyReason);
    }
    if (showToastOnComplete && typeof showToast === "function" && typeof t === "function") {
      showToast(t("Scenario reset to baseline.", "ui"), {
        title: t("Scenario reset", "ui"),
        tone: "success",
      });
    }
    return true;
  }

  function clearActiveScenario(
    {
      renderNow = true,
      markDirtyReason = "scenario-clear",
      showToastOnComplete = false,
      showToast = null,
      t = null,
    } = {}
  ) {
    const previousScenarioId = normalizeScenarioId(runtimeState.activeScenarioId);
    const clearingRegionalScenario = isRegionalScenario(runtimeState.activeScenarioManifest);
    const hasBaselineRuntimeTopology = !!runtimeState.defaultRuntimePoliticalTopology?.objects?.political;
    const hasBaselineDetailTopology = !!runtimeState.topologyDetail?.objects?.political;
    // Only a chunked scenario completes the promotion without the detail topology.
    const skippedDetailTopology = !!runtimeState.detailPromotionCompleted && !hasBaselineDetailTopology;
    if (runtimeState.runtimeChunkLoadState?.refreshTimerId) {
      globalThis.clearTimeout(runtimeState.runtimeChunkLoadState.refreshTimerId);
    }
    releaseScenarioAuditPayload(previousScenarioId, { syncUi: false });
    runtimeState.activeScenarioId = "";
    runtimeState.scenarioBorderMode = "canonical";
    runtimeState.activeScenarioManifest = null;
    runtimeState.activeScenarioMeshPack = null;
    runtimeState.scenarioCountriesByTag = {};
    runtimeState.scenarioFixedOwnerColors = {};
    runtimeState.scenarioGeneratedColorTags = [];
    runtimeState.scenarioRuntimeTopologyData = null;
    runtimeState.scenarioRuntimeTopologyVersionTag = "";
    setScenarioPoliticalChunkPayloadState(runtimeState, { payload: null });
    runtimeState.scenarioLandMaskData = null;
    runtimeState.scenarioContextLandMaskData = null;
    runtimeState.scenarioLandMaskVersionTag = "";
    runtimeState.scenarioContextLandMaskVersionTag = "";
    runtimeState.mapSemanticMode = "blank";
    runtimeState.runtimePoliticalTopology = runtimeState.defaultRuntimePoliticalTopology || null;
    if (clearingRegionalScenario) runtimeState.runtimePoliticalFeatureCollectionSeed = null;
    // 清空 scenario 后回到 startup baseline；coarse topology 可见时仍允许 detail promotion 延后完成。
    runtimeState.topologyBundleMode = hasBaselineDetailTopology ? "composite" : "single";
    runtimeState.detailDeferred = (hasBaselineRuntimeTopology || skippedDetailTopology) && !hasBaselineDetailTopology;
    runtimeState.detailPromotionInFlight = false;
    runtimeState.detailPromotionCompleted = hasBaselineDetailTopology;
    resetScenarioChunkRuntimeState({ scenarioId: "" });
    setScenarioChunkRuntimeHooksState(runtimeState);
    runtimeState.scenarioWaterRegionsData = null;
    runtimeState.scenarioAtlantropaData = null;
    runtimeState.scenarioWaterOverlayVersionTag = "";
    runtimeState.scenarioSpecialRegionsData = null;
    runtimeState.scenarioReliefOverlaysData = null;
    runtimeState.scenarioEraRailwaysData = null;
    runtimeState.scenarioDistrictGroupsData = null;
    runtimeState.scenarioDistrictGroupByFeatureId = new Map();
    runtimeState.scenarioReliefOverlayRevision = (Number(runtimeState.scenarioReliefOverlayRevision) || 0) + 1;
    runtimeState.scenarioEraRailwaysRevision = (Number(runtimeState.scenarioEraRailwaysRevision) || 0) + 1;
    applyBlankScenarioPresentationDefaults();
    runtimeState.scenarioReleasableIndex = createDefaultScenarioReleasableIndex();
    runtimeState.releasableCatalog = runtimeState.defaultReleasableCatalog || null;
    runtimeState.scenarioImportAudit = null;
    runtimeState.scenarioBaselineHash = "";
    runtimeState.scenarioBaselineOwnersByFeatureId = {};
    runtimeState.scenarioAutoShellOwnerByFeatureId = {};
    runtimeState.scenarioBaselineCoresByFeatureId = {};
    runtimeState.scenarioShellOverlayRevision = (Number(runtimeState.scenarioShellOverlayRevision) || 0) + 1;
    restoreScenarioHydrationHealthGateState(
      runtimeState,
      createDefaultScenarioHydrationHealthGate(),
    );
    restoreScenarioDataHealthState(
      runtimeState,
      createDefaultScenarioDataHealth(scenarioDetailMinRatioStrict),
    );
    runtimeState.countryNames = { ...countryNames };
    runtimeState.selectedWaterRegionId = "";
    runtimeState.selectedSpecialRegionId = "";
    runtimeState.hoveredWaterRegionId = null;
    runtimeState.hoveredSpecialRegionId = null;
    runtimeState.sovereigntyByFeatureId = {};
    runtimeState.sovereigntyInitialized = false;
    runtimeState.visualOverrides = {};
    runtimeState.capitalOverrides = {};
    runtimeState.atlantropaLayers = {};
    runtimeState.countryProfileOverrides = {};
    runtimeState.politicalOverrides = {};
    runtimeState.politicalAlliances = {};
    runtimeState.projectCities = [];
    resetDivisionDeploymentState(runtimeState);
    runtimeState.cityNameOverrides = baseCityNameOverrides(runtimeState.cityNameOverrides);
    const defaults = syncResolvedDefaultCountryPalette({ overwriteCountryPalette: false });
    runtimeState.sovereignBaseColors = { ...(defaults || runtimeState.resolvedDefaultCountryPalette || defaultCountryPalette) };

    runtimeState.activeSovereignCode = "";
    syncScenarioInspectorSelection("");
    restoreParentBordersAfterScenario();
    restorePaintModeAfterScenario();
    restoreScenarioOceanFillAfterExit();
    restoreScenarioDisplaySettingsAfterExit();
    // clear 是完整退出事务，最后才跑 post-clear effects，避免 UI 在中间态读取到半清空状态。
    runPostScenarioClearEffects({ renderNow });
    if (markDirtyReason) {
      markDirty(markDirtyReason);
    }
    if (showToastOnComplete && typeof showToast === "function" && typeof t === "function") {
      showToast(t("Scenario cleared.", "ui"), {
        title: t("Scenario cleared", "ui"),
        tone: "success",
      });
    }
    // Chunked scenarios never load the default detail topology; the base map does need it.
    if (runtimeState.detailDeferred) void callRuntimeHook(runtimeState, "ensureDetailTopologyFn");
  }

  return {
    applyScenarioPaintMode,
    clearActiveScenario,
    disableScenarioParentBorders,
    resetToScenarioBaseline,
    syncScenarioInspectorSelection,
  };
}

export {
  createScenarioLifecycleRuntime,
};
