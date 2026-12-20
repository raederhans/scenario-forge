import { t } from "../i18n.js";
import { getQuickFillGroupLabel } from "../quick_fill_labels.js";
import { getMapDataBoundary } from "../map_data_boundary.js";
import { createQuickFillHierarchyResolver, normalizeQuickFillScope } from "../quick_fill_hierarchy.js";

// Owns fill target policy decisions; inputs remain live.
export function createFillTargetPolicy(runtimeState, {
  getColorAdjacency, getFeaturePaintColor, getVisibleFeatureIds,
  getAdmin1Group,
  getFeatureCountryCodeNormalized,
  getFeatureInteractionCountryCodeNormalized,
  shouldExcludePoliticalInteractionFeature,
}) {
  const hierarchy = createQuickFillHierarchyResolver(runtimeState, {
    getColorAdjacency, getFeaturePaintColor, getVisibleFeatureIds,
    getAdmin1Group, getFeatureCountryCodeNormalized,
    getFeatureInteractionCountryCodeNormalized, shouldExcludePoliticalInteractionFeature,
  });

  function getCountryFeatureIds(countryCode) {
    const ids = getMapDataBoundary(runtimeState).reference.getGeographicCountryFeatureIds(countryCode);
    // Developer geographic macros must not silently paint the loaded subset.
    if (!ids.length || ids.some((id) => !runtimeState.landIndex?.has(id))) return [];
    return ids.filter((candidateId) => {
      const candidateFeature = runtimeState.landIndex?.get(candidateId);
      return candidateFeature && !shouldExcludePoliticalInteractionFeature(candidateFeature, candidateId);
    });
  }

  function resolveInteractionTargetIds(feature, id) {
    if (shouldExcludePoliticalInteractionFeature(feature, id)) return [];
    if (runtimeState.interactionGranularity !== "country") return [id];
    // Country clicks use the same complete reference membership and hydration
    // guard as double-click Auto Fill. Never fall back to a loaded subset.
    const resolution = hierarchy.resolve(feature, id, "country");
    return resolution.status === "ready" ? resolution.targetIds : [];
  }

  function resolveParentGroupTargetIds(feature, featureId) {
    const resolution = hierarchy.resolve(feature, featureId, "parent");
    return resolution.status === "ready" ? resolution.targetIds : [];
  }

  function resolveSpecialZoneParentGroupTargetIds(featureId) {
    const id = String(featureId || "").trim();
    const feature = id ? runtimeState.landIndex?.get(id) : null;
    if (!feature) return [];
    return resolveParentGroupTargetIds(feature, id);
  }

  function isBatchFillDoubleClickBaseEligible(hit, feature) {
    if (!hit?.id || !feature) return false;
    if (runtimeState.currentTool !== "fill") return false;
    if (runtimeState.interactionGranularity !== "subdivision") return false;
    if (runtimeState.brushModeEnabled) return false;
    if (runtimeState.specialZoneEditor?.active) return false;
    return true;
  }

  function resolveQuickFillPlan(feature, featureId, scope = runtimeState.batchFillScope, seedColor, originalSeed) {
    return hierarchy.resolve(feature, featureId, scope, seedColor, originalSeed);
  }

  function unprotectedIds(ids) {
    if (!runtimeState.onlyUnpainted) return ids;
    return ids.filter(id => !Object.hasOwn(runtimeState.visualOverrides || {}, id));
  }

  function usesVisibleColorFallback(id) {
    const adjacency = getColorAdjacency(id);
    return !adjacency || !Array.isArray(adjacency.graph[adjacency.index ?? adjacency.ids.indexOf(id)]);
  }

  function getGestureScope(event) {
    if (event?.shiftKey) return "country";
    if (runtimeState.brushPanModifierActive) return "parent";
    return normalizeQuickFillScope(runtimeState.batchFillScope);
  }

  function buildDoubleClickBatchPlan(feature, featureId, requestedScope = normalizeQuickFillScope(runtimeState.batchFillScope), seedColor, originalSeed) {
    if (!isBatchFillDoubleClickBaseEligible({ id: featureId }, feature)) return null;
    let resolution = resolveQuickFillPlan(feature, featureId, requestedScope, seedColor, originalSeed);
    let fallbackToCountry = false;
    if (requestedScope === "parent" && resolution.status === "no_parent_level" && resolution.countryFallback !== false) {
      resolution = resolveQuickFillPlan(feature, featureId, "country");
      fallbackToCountry = true;
    }
    if (resolution.status !== "ready" || !resolution.targetIds.length) return null;
    const country = requestedScope === "country" || fallbackToCountry;
    const targetIds = unprotectedIds(resolution.targetIds);
    return {
      targetIds,
      ...(requestedScope === "color" ? { matchingIds: resolution.targetIds } : {}),
      ...(resolution.visibleColorFallback ? { visibleColorFallback: true } : {}),
      ...(runtimeState.onlyUnpainted ? { skippedCount: resolution.targetIds.length - targetIds.length } : {}),
      kind: country ? "fill-country-batch" : "fill-parent-group",
      dirtyReason: country ? "fill-country-batch" : "fill-parent-group",
      fallbackToCountry,
      groupLabel: requestedScope === "color"
        ? t(resolution.visibleColorFallback ? "Matching parcels in view" : "Connected parcels of the same color", "ui")
        : requestedScope.startsWith("level:") ? getQuickFillGroupLabel(
          resolution.level, resolution.label, targetIds, id => runtimeState.landIndex.get(id), runtimeState.currentLanguage,
        ) : null,
    };
  }

  function isDoubleClickBatchEligible(hit, feature, event, originalSeed) {
    if (!isBatchFillDoubleClickBaseEligible(hit, feature)) return false;
    return !!buildDoubleClickBatchPlan(feature, hit.id, getGestureScope(event), undefined, originalSeed);
  }

  return Object.freeze({ captureOriginalSeed: hierarchy.captureOriginalSeed, getGestureScope, unprotectedIds, usesVisibleColorFallback, resolveQuickFillPlan, getCountryFeatureIds, resolveInteractionTargetIds, resolveParentGroupTargetIds, resolveSpecialZoneParentGroupTargetIds, buildDoubleClickBatchPlan, isBatchFillDoubleClickBaseEligible, isDoubleClickBatchEligible });
}
