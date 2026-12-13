import { state } from "../state.js";
import { callRuntimeHook } from "../state/index.js";
import { commitChange } from "../state/changes.js";
import { applyFeaturePaintState } from "../state/color_state.js";
import { setCountryNameOverride } from "../country_name_overrides.js";
import { isUnificationFlag } from "../country_profiles.js";
import { captureHistoryState, hasHistoryDelta, pushHistoryEntry } from "../history_manager.js";
import { markDirty } from "../dirty_state.js";
import { flushRenderBoundary } from "../render_boundary.js";

export function unificationCapitals(target, tag, route, region) {
  const added = new Set(region?.ids);
  return (route?.capitals || []).filter(({ featureId }) => {
    if (added.has(featureId)) return true;
    const owner = callRuntimeHook(target, "resolveBorderIdentityFn", featureId, target.landIndex?.get(featureId));
    return (owner || target.scenarioBaselineOwnersByFeatureId?.[featureId]) === tag;
  });
}

// Do not trim to visible chunks. Painting is a project edit and may span the entire map.
export function planUnification(target, catalog, { tag, regionId, routeId, cityId, rename, flag }) {
  if (target.activeScenarioId !== "tno_1962" || !Object.hasOwn(catalog.territories.homeByTag, tag)
    || !target.scenarioCountriesByTag?.[tag]) return { error: "country" };
  const region = catalog.territories.regions.find(item => item.id === regionId);
  const route = catalog.identities.byTag[tag]?.find(item => item.id === routeId);
  if ((regionId && !region) || (routeId && !route)) return { error: "selection" };
  const color = target.sovereignBaseColors?.[tag]?.toLowerCase();
  if (region && (!/^#[0-9a-f]{6}$/.test(color) || Object.keys(target.scenarioCountriesByTag)
    .some(key => key !== tag && target.sovereignBaseColors[key]?.toLowerCase() === color))) return { error: "color" };
  const ids = region?.ids || [];
  if (region && (!ids.length || ids.some(id => !Object.hasOwn(target.scenarioBaselineOwnersByFeatureId, id)))) {
    return { error: "coverage" };
  }
  if (cityId && !unificationCapitals(target, tag, route, region).some(city => city.cityId === cityId)) {
    return { error: "capital" };
  }
  if (flag && route && !isUnificationFlag(route.flag)) return { error: "flag" };
  return { tag, ids, color, name: rename && route?.name, flag: flag && route?.flag, cityId };
}

function updateFlag(target, tag, path) {
  const overrides = { ...target.countryProfileOverrides };
  const entry = { policies: {}, ...overrides[tag] };
  if (path) entry.unificationFlag = path;
  else delete entry.unificationFlag;
  if (entry.unificationFlag || Object.keys(entry.policies).length || entry.leaderId || Array.isArray(entry.spirits)) overrides[tag] = entry;
  else delete overrides[tag];
  target.countryProfileOverrides = overrides;
}

export function applyUnification(catalog, selection) {
  if (state.startupReadonly || state.scenarioApplyInFlight) return { error: "busy" };
  const plan = planUnification(state, catalog, selection);
  if (plan.error) return plan;
  const { tag, ids, color, name, flag, cityId } = plan;
  const reset = selection.resetIdentity === true;
  const scope = {
    featureIds: ids, countryNameOverrides: !!name || reset, countryProfileOverrides: !!flag || reset,
    capitalOverrides: !!cityId || reset, cityNameOverrides: !!cityId,
  };
  const before = captureHistoryState(scope);
  if (ids.length) applyFeaturePaintState(state, ids, color);
  if (name || reset) {
    for (const language of ["zh", "en"]) setCountryNameOverride(state, tag, language, reset ? "" : name[language]);
  }
  if (flag || reset) updateFlag(state, tag, reset ? "" : flag);
  if (reset) {
    state.capitalOverrides = { ...state.capitalOverrides };
    delete state.capitalOverrides[tag];
  } else if (cityId) {
    // Host membership was checked against the proposed map, even if the city layer is unloaded.
    state.capitalOverrides = { ...state.capitalOverrides, [tag]: { cityId } };
    if (state.cityNameOverrides?.[cityId]?.hidden) {
      const { hidden, ...rest } = state.cityNameOverrides[cityId];
      state.cityNameOverrides = { ...state.cityNameOverrides, [cityId]: rest };
    }
  }
  const after = captureHistoryState(scope);
  if (!hasHistoryDelta(before, after)) return { changed: false };
  const kind = "tno-unification";
  pushHistoryEntry({ kind, before, after, meta: { scenarioId: state.activeScenarioId, name: name?.[state.currentLanguage] || tag } });
  markDirty(kind);
  if (ids.length) callRuntimeHook(state, "refreshColorStateFn", { renderNow: false, featureIds: ids, inputLabel: kind });
  commitChange({ domains: ["inspector", "countryList", "presetTree", "legend", "activeSovereign", "strategicOverlays"], reason: kind });
  flushRenderBoundary(kind);
  return { changed: true, count: ids.length };
}
