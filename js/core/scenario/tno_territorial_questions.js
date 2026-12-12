import { state } from "../state.js";
import { callRuntimeHook } from "../state/index.js";
import { commitChange } from "../state/changes.js";
import { applyFeaturePaintState } from "../state/color_state.js";
import { normalizeHexColor } from "../color_hex_utils.js";
import { getScenarioCountryTags } from "../state/actions/scenario_activation_actions.js";
import { createBorderIdentityResolver } from "../renderer/border_identity.js";
import { getMapDataBoundary } from "../map_data_boundary.js";
import { captureHistoryState, pushHistoryEntry } from "../history_manager.js";
import { markDirty } from "../dirty_state.js";
import { flushRenderBoundary } from "../render_boundary.js";

const emptyPreview = () => ({ openingOwners: {}, owners: {}, cores: {}, changedIds: [], conflictIds: [] });

function countByTag(tags) {
  const counts = new Map();
  for (const tag of tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  return Object.fromEntries(counts);
}

export function previewTerritorialQuestion(target, question) {
  const preview = emptyPreview();
  if (target.activeScenarioId !== "tno_1962") return { ...preview, error: "scenario" };
  const { reference } = getMapDataBoundary(target);
  const { ids, from, target: recipient } = question || {};
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== "string" || !reference.hasScenarioFeature(id))) {
    return { ...preview, error: "coverage" };
  }
  const tags = getScenarioCountryTags(target.scenarioCountriesByTag);
  const fallback = createBorderIdentityResolver({
    sovereignBaseColors: target.sovereignBaseColors,
    getCountryTags: () => tags,
    getReferenceOwner: reference.getScenarioGroupCode,
    getOverrideColor: id => target.visualOverrides?.[id],
  });
  const entries = ids.map(id => {
    const live = target === state
      ? callRuntimeHook(target, "resolveBorderIdentityFn", id, target.landIndex?.get(id))
      : "";
    return { id, owner: live || fallback(id) };
  });
  preview.openingOwners = countByTag(ids.map(reference.getScenarioGroupCode));
  preview.owners = countByTag(entries.map(({ owner }) => owner));
  preview.cores = countByTag(ids.flatMap(id => target.scenarioBaselineCoresByFeatureId?.[id] || []));

  if (!recipient) return preview;
  if (!tags?.has(recipient) || !tags.has(from) || recipient === from
    || Object.keys(preview.openingOwners).some(tag => tag !== from)) return { ...preview, error: "coverage" };

  preview.conflictIds = entries.filter(({ owner }) => owner !== from && owner !== recipient).map(({ id }) => id);
  if (preview.conflictIds.length) return { ...preview, error: "conflict" };
  const baseColor = String(target.sovereignBaseColors?.[recipient] || "").trim().toLowerCase();
  const color = normalizeHexColor(baseColor);
  if (!color || color !== baseColor || [...tags].some(tag => tag !== recipient
    && normalizeHexColor(target.sovereignBaseColors?.[tag]) === color)) return { ...preview, error: "color" };
  preview.changedIds = entries.filter(({ owner }) => owner === from).map(({ id }) => id);
  return preview;
}

export function applyTerritorialQuestion(question) {
  if (state.startupReadonly || state.scenarioApplyInFlight) return { error: "busy" };
  const { changedIds, error } = previewTerritorialQuestion(state, question);
  if (error) return { error };
  if (!question.target) return { error: "read-only" };
  if (!changedIds.length) return { changed: false, count: 0 };

  const scope = { featureIds: changedIds };
  const before = captureHistoryState(scope);
  applyFeaturePaintState(state, changedIds, state.sovereignBaseColors[question.target]);
  const kind = "tno-territorial-question";
  pushHistoryEntry({ kind, before, after: captureHistoryState(scope), meta: {
    scenarioId: state.activeScenarioId,
    name: question.title?.[state.currentLanguage] || question.id,
  } });
  markDirty(kind);
  callRuntimeHook(state, "refreshColorStateFn", { renderNow: false, featureIds: changedIds, inputLabel: kind });
  commitChange({ domains: ["inspector", "countryList", "presetTree", "legend", "activeSovereign", "strategicOverlays"], reason: kind });
  flushRenderBoundary(kind);
  return { changed: true, count: changedIds.length };
}
