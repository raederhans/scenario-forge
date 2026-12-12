import { getCountryPolicyOverride, getLoadedCountryProfiles } from "./country_profiles.js";
import { markDirty } from "./dirty_state.js";
import { captureHistoryState, pushHistoryEntry, redoHistory, undoHistory } from "./history_manager.js";
import { state } from "./state.js";
import { commitChange } from "./state/changes.js";

const scope = { countryProfileOverrides: true };

function commitPolicies(kind, tag, policies) {
  const before = captureHistoryState(scope);
  const overrides = { ...state.countryProfileOverrides };
  if (Object.keys(policies).length || overrides[tag]?.unificationFlag) overrides[tag] = { ...overrides[tag], policies };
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
  return commitPolicies("set-country-policy-level", tag, { ...state.countryProfileOverrides[tag]?.policies, [category]: position });
}

export function resetCountryPolicyLevel(tag, category) {
  if (getCountryPolicyOverride(state, tag, category) === undefined) return false;
  const policies = { ...state.countryProfileOverrides[tag].policies };
  delete policies[category];
  return commitPolicies("reset-country-policy-level", tag, policies);
}

export function resetCountryPolicyLevels(tag) {
  if (!Object.keys(state.countryProfileOverrides[tag]?.policies || {}).length) return false;
  return commitPolicies("reset-country-policy-levels", tag, {});
}

const POLICY_HISTORY_KINDS = new Set(["set-country-policy-level", "reset-country-policy-level", "reset-country-policy-levels"]);

// 档案弹层里的撤销只走档位条目；栈顶是涂色、改名等其他编辑时不动，避免弹层内容与地图脱节。
export function undoCountryPolicyChange() {
  return POLICY_HISTORY_KINDS.has(state.historyPast?.at(-1)?.kind) && undoHistory();
}

export function redoCountryPolicyChange() {
  return POLICY_HISTORY_KINDS.has(state.historyFuture?.at(-1)?.kind) && redoHistory();
}
