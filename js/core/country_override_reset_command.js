import { isProjectCountry } from "./project_countries.js";
import { getEffectiveCountryMembership } from "./effective_country_membership.js";
import { commitFeaturePaint } from "./feature_paint_commands.js";
import { markDirty } from "./dirty_state.js";
import { captureHistoryState, pushHistoryEntry } from "./history_manager.js";
import { getMapDataBoundary } from "./map_data_boundary.js";
import { state } from "./state.js";
import { callRuntimeHook } from "./state/index.js";

export function getCountryMemberIds(source, code) {
  const { reference } = getMapDataBoundary(source);
  return source.activeScenarioId
    ? reference.getScenarioGroupFeatureIds(code)
    : reference.getGeographicCountryFeatureIds(code);
}

function projectCountryPaint(source, code, confirmed) {
  return Object.keys(source.visualOverrides || {}).filter(id => (!confirmed || confirmed.has(id))
    && callRuntimeHook(source, "resolveBorderIdentityFn", id, source.landIndex?.get(id)) === code);
}

export function getCountryOverrideIds(source, code) {
  if (isProjectCountry(source, code)) return projectCountryPaint(source, code);
  return getCountryMemberIds(source, code).filter(id => Object.hasOwn(source.visualOverrides || {}, id));
}

export function getCountryLocateIds(source, code, memberIds = getEffectiveCountryMembership(source, code).memberIds) {
  const ids = isProjectCountry(source, code) ? [...new Set(memberIds)] : memberIds;
  return ids.filter(id => source.landIndex?.get(id)?.geometry);
}

export function resetCountryOverrides(ids, code) {
  const kind = "reset-country-overrides";
  const refresh = featureIds => callRuntimeHook(state, "refreshColorStateFn", { featureIds, renderNow: true });
  if (!isProjectCountry(state, code)) {
    commitFeaturePaint([{ ids, color: null }], { kind, refresh });
    return;
  }
  const featureIds = projectCountryPaint(state, code, new Set(ids));
  if (!featureIds.length) return;
  const scope = { featureIds };
  const before = captureHistoryState(scope);
  for (const id of featureIds) delete state.visualOverrides[id];
  refresh(featureIds);
  markDirty(kind);
  pushHistoryEntry({ kind, before, after: captureHistoryState(scope), meta: { affectsSovereignty: false } });
}
