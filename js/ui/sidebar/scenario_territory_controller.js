import { state } from "../../core/state.js";
import {
  resolveCatalogEntryForTag, resolvePresetFeatureIds, resolveVariantUnion,
  resolveCompanionActionFeatureIds, setReleasableBoundaryVariant,
} from "../../core/releasable_manager.js";
import { applyVisualPaintBatches } from "./visual_paint_batch.js";

export function selectScenarioBoundaryVariant(tag, variantId, redraw) {
  const result = setReleasableBoundaryVariant(tag, variantId);
  redraw();
  return result;
}

export function createScenarioTerritoryController({
  t, getCountryState, getResolvedCountryColor, showToast, render, renderList,
}) {
  function rejectApplication(result) {
    if (result.reason === "no-visible-features") {
      showToast(t("Current map does not include this preset's detail features. Load detail topology and try again.", "ui"), {
        title: t("Preset not applied", "ui"), tone: "warning", duration: 4200,
      });
    } else {
      showToast(t("Core territory was not applied.", "ui"), {
        title: t("Apply failed", "ui"), tone: "warning", duration: 3200,
      });
    }
    renderList();
    return false;
  }

  function applyScenarioReleasableCoreTerritory(countryState, {
    companionActionIds,
    filterToVisibleFeatureIds,
  } = {}) {
    const entry = resolveCatalogEntryForTag(countryState.code);
    if (!entry) return false;
    const color = getResolvedCountryColor(getCountryState(countryState.code) || countryState);
    const ids = resolvePresetFeatureIds(entry);
    const { matchedIds } = filterToVisibleFeatureIds(ids);
    if (!matchedIds.length) return rejectApplication({ reason: "no-visible-features" });
    const selectedIds = new Set(ids);
    const union = resolveVariantUnion(entry);
    const remainder = union.filter((id) => !selectedIds.has(id));
    const batches = [];
    if (entry.boundary_remainder_tag) {
      // Both sides of a historical border must change together. Clearing
      // Burgundy alone would reveal its larger opening footprint again.
      const partner = getCountryState(entry.boundary_remainder_tag);
      if (!partner) return rejectApplication({ reason: "missing-country" });
      if (filterToVisibleFeatureIds(union).matchedIds.length !== union.length) {
        return rejectApplication({ reason: "no-visible-features" });
      }
      batches.push({ ids: remainder, color: getResolvedCountryColor(partner) });
    } else {
      const clearIds = remainder.filter((id) => state.visualOverrides?.[id]?.toLowerCase() === color.toLowerCase());
      batches.push({ ids: clearIds, color: null });
    }
    batches.push({ ids: matchedIds, color });
    let companionCount = 0;
    for (const action of entry.companion_actions || []) {
      if (action.hidden_in_ui) continue;
      const selected = companionActionIds === undefined
        ? action.auto_apply_on_core_territory : companionActionIds.includes(action.id);
      const target = getCountryState(action.target_owner_tag);
      if (!selected || !target) continue;
      batches.push({ ids: resolveCompanionActionFeatureIds(action, entry), color: getResolvedCountryColor(target) });
      companionCount += 1;
    }
    const result = applyVisualPaintBatches(batches, {
      filterToVisibleFeatureIds, render, matchedCount: matchedIds.length,
      historyKind: "scenario-core-apply-visual", dirtyReason: "scenario-core-apply-visual",
    });
    if (!result.applied || !result.matchedCount) return rejectApplication(result);
    const message = [t("Painted {count} parcels", "ui", { count: result.changed })];
    if (companionCount) message.push(t("Also painted {n} related territories", "ui", { n: companionCount, count: companionCount }));
    showToast(message.join(" · "), {
      title: t("Territory applied", "ui"), tone: "success", duration: 2800,
    });
    renderList();
    return result.applied;
  }

  return { applyScenarioReleasableCoreTerritory };
}
