import { isExternalDataUrl, resolveDataUrl } from "./data_base_url.js";

const BASE_PATH = "data/country_profiles/v1/";
// 剧本 → 图片目录。
const IMAGE_FOLDERS = Object.freeze({
  tno_1962: "tno_1962", hoi4_1936: "hoi4", hoi4_1939: "hoi4", modern_world: "modern_world",
});
export const COUNTRY_PROFILE_SCENARIOS = Object.freeze(Object.keys(IMAGE_FOLDERS));

const requests = new Map();
const documents = new Map();

async function fetchProfiles(scenarioId) {
  const response = await fetch(resolveDataUrl(`${BASE_PATH}${scenarioId}.json`));
  if (!response.ok) throw new Error(`Country profiles request failed: ${response.status}`);
  return response.json();
}

// 档案正文只在选中国家后才下载；失败后下次再试，不影响检查器。
export function loadCountryProfiles(scenarioId) {
  if (!COUNTRY_PROFILE_SCENARIOS.includes(scenarioId)) return Promise.resolve(null);
  if (!requests.has(scenarioId)) {
    requests.set(scenarioId, fetchProfiles(scenarioId).then((doc) => {
      documents.set(scenarioId, doc);
      return doc;
    }).catch((error) => {
      requests.delete(scenarioId);
      console.warn("[country-profiles] Failed to load profiles.", error);
      return null;
    }));
  }
  return requests.get(scenarioId);
}

export function getLoadedCountryProfiles(scenarioId) {
  return documents.get(scenarioId) || null;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isProfileKey(key) {
  return typeof key === "string" && /^[A-Za-z0-9_-]+$/.test(key)
    && key !== "__proto__" && key !== "constructor" && key !== "prototype";
}

export function isUnificationFlag(path) {
  return typeof path === "string" && /^data\/scenarios\/tno_1962\/unification_flags\/[a-zA-Z0-9_-]+\.svg$/.test(path);
}

export function getUnificationFlag(state, tag) {
  const path = state.countryProfileOverrides?.[tag]?.unificationFlag;
  return state.activeScenarioId === "tno_1962" && isUnificationFlag(path) ? path : "";
}

export function normalizeCountryProfileOverrides(raw) {
  const result = {};
  if (!isRecord(raw)) return result;
  for (const [tag, entry] of Object.entries(raw)) {
    if (!isProfileKey(tag) || !isRecord(entry)) continue;
    const policies = {};
    for (const [category, position] of Object.entries(isRecord(entry.policies) ? entry.policies : {})) {
      if (isProfileKey(category) && Number.isInteger(position) && position >= 0) policies[category] = position;
    }
    const flag = isUnificationFlag(entry.unificationFlag) ? entry.unificationFlag : "";
    if (Object.keys(policies).length || flag) {
      result[tag] = flag ? { policies, unificationFlag: flag } : { policies };
    }
  }
  return result;
}

function countryPolicyOverrides(overrides, tag) {
  return overrides && Object.hasOwn(overrides, tag) ? overrides[tag].policies : undefined;
}

export function getCountryPolicyOverride(state, tag, category) {
  const policies = countryPolicyOverrides(state.countryProfileOverrides, tag);
  return policies && Object.hasOwn(policies, category) ? policies[category] : undefined;
}

export function getEffectivePolicies(profile, overrides, tag, doc) {
  const policies = { ...profile?.policies };
  const positions = countryPolicyOverrides(overrides, tag);
  for (const [category, levels] of Object.entries(policies)) {
    const position = positions?.[category];
    policies[category] = [...levels];
    if (Number.isInteger(position) && position >= 0 && (!doc || position < doc.policies?.[category]?.options?.length)) {
      policies[category][0] = position;
    }
  }
  return policies;
}

export function getCountryProfileImagePath(scenarioId, imageId) {
  return imageId ? `${BASE_PATH}${IMAGE_FOLDERS[scenarioId]}/${imageId}.webp` : "";
}

export function setDataImageSource(image, path) {
  const resolved = resolveDataUrl(path);
  if (isExternalDataUrl(resolved, path)) image.crossOrigin = "anonymous";
  image.src = resolved;
}

export function getRulingParty(profile) {
  const parties = profile?.parties || [];
  return parties.find((party) => party.ruling === true) || parties.find((party) => party.ideology === profile.ideology) || null;
}
