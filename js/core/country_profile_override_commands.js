import { getCountryPolicyOverride, getLoadedCountryLibrary, getLoadedCountryProfiles, validSpiritSelection } from "./country_profiles.js";
import { markDirty } from "./dirty_state.js";
import { captureHistoryState, pushHistoryEntry, redoHistory, undoHistory } from "./history_manager.js";
import { state } from "./state.js";
import { commitChange } from "./state/changes.js";

const scope = { countryProfileOverrides: true };

function commitOverrides(kind, tag, patch) {
  const before = captureHistoryState(scope);
  const overrides = { ...state.countryProfileOverrides };
  const entry = { ...overrides[tag], ...patch };
  if (!Object.keys(entry.policies || {}).length) delete entry.policies;
  if (entry.leaderId === "") delete entry.leaderId;
  if (entry.spirits === null) delete entry.spirits;
  if (Object.keys(entry).length) overrides[tag] = entry;
  else delete overrides[tag];
  state.countryProfileOverrides = overrides;
  pushHistoryEntry({ kind, before, after: captureHistoryState(scope), meta: { scenarioId: state.activeScenarioId } });
  markDirty(kind);
  commitChange({ domains: ["inspector"], reason: kind });
  return true;
}

export function setCountryPolicyLevel(tag, category, position) {
  const doc = getLoadedCountryProfiles(state.activeScenarioId);
  if (!doc || !Object.hasOwn(doc.countries, tag)) return false;
  const baseline = doc.countries[tag].policies;
  const optionCount = doc.policies?.[category]?.options?.length ?? 0;
  if (!baseline || !Object.hasOwn(baseline, category) || !Number.isInteger(position)
    || position < 0 || position >= optionCount) return false;
  if (position === baseline[category][0]) return resetCountryPolicyLevel(tag, category);
  if (getCountryPolicyOverride(state, tag, category) === position) return false;
  return commitOverrides("set-country-policy-level", tag, { policies: { ...state.countryProfileOverrides[tag]?.policies, [category]: position } });
}

export function resetCountryPolicyLevel(tag, category) {
  if (getCountryPolicyOverride(state, tag, category) === undefined) return false;
  const policies = { ...state.countryProfileOverrides[tag].policies };
  delete policies[category];
  return commitOverrides("reset-country-policy-level", tag, { policies });
}

export function resetCountryPolicyLevels(tag) {
  if (!Object.keys(state.countryProfileOverrides[tag]?.policies || {}).length) return false;
  return commitOverrides("reset-country-policy-levels", tag, { policies: {} });
}

export function setCountryLeader(tag, id) {
  const doc = getLoadedCountryProfiles(state.activeScenarioId);
  const library = getLoadedCountryLibrary(state.activeScenarioId);
  if (!doc?.countries?.[tag] || !library?.leadersAvailable || !Array.isArray(library.countries?.[tag])) return false;
  const current = state.countryProfileOverrides[tag]?.leaderId;
  if (id === "") {
    if (!current) return false;
    return commitOverrides("set-country-leader", tag, { leaderId: "" });
  }
  if (typeof id !== "string" || !library.countries[tag].some((leader) => leader?.id === id)) return false;
  if (doc.countries[tag].leader?.id === id) {
    if (!current) return false;
    return commitOverrides("set-country-leader", tag, { leaderId: "" });
  }
  if (current === id) return false;
  return commitOverrides("set-country-leader", tag, { leaderId: id });
}

export function setCountrySpirits(tag, ids) {
  const doc = getLoadedCountryProfiles(state.activeScenarioId);
  const library = getLoadedCountryLibrary(state.activeScenarioId);
  if (!doc?.countries?.[tag] || !library?.spiritsAvailable || !library.spirits) return false;
  if (ids === null) {
    if (!Array.isArray(state.countryProfileOverrides[tag]?.spirits)) return false;
    return commitOverrides("set-country-spirits", tag, { spirits: null });
  }
  if (!validSpiritSelection(ids, library)) return false;
  const current = state.countryProfileOverrides[tag]?.spirits;
  const same = values => values?.length === ids.length && values.every((id, index) => id === ids[index]);
  if (same(doc.countries[tag].spirits || [])) {
    if (!current) return false;
    return commitOverrides("set-country-spirits", tag, { spirits: null });
  }
  if (same(current)) return false;
  return commitOverrides("set-country-spirits", tag, { spirits: [...ids] });
}

const PROFILE_HISTORY_KINDS = new Set([
  "set-country-policy-level", "reset-country-policy-level", "reset-country-policy-levels",
  "set-country-leader", "set-country-spirits",
]);

// 档案弹层里的撤销只走档案编辑条目；栈顶是涂色、改名等其他编辑时不动，避免弹层内容与地图脱节。
export function undoCountryPolicyChange() {
  return canUndoCountryProfileChange() && undoHistory();
}

export function redoCountryPolicyChange() {
  return canRedoCountryProfileChange() && redoHistory();
}

export function canUndoCountryProfileChange() {
  return PROFILE_HISTORY_KINDS.has(state.historyPast?.at(-1)?.kind);
}

export function canRedoCountryProfileChange() {
  return PROFILE_HISTORY_KINDS.has(state.historyFuture?.at(-1)?.kind);
}
