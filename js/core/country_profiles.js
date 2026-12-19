import { isExternalDataUrl, resolveDataUrl } from "./data_base_url.js";
import { resolveDataAssetUrl } from "./runtime_asset_registry.js";

const BASE_PATH = "data/country_profiles/v1/";
// 剧本 → 图片目录。
const IMAGE_FOLDERS = Object.freeze({
  tno_1962: "tno_1962", hoi4_1936: "hoi4", hoi4_1939: "hoi4", modern_world: "modern_world",
});
export const COUNTRY_PROFILE_SCENARIOS = Object.freeze(Object.keys(IMAGE_FOLDERS));

const requests = new Map();
const documents = new Map();
const countryLibraryRequests = new Map();
const countryLibraryDocuments = new Map();
let briefingRequest;

// A front or an army may have a map location but no cabinet or head of state.
// Keep these read-only records independent of the editable country libraries.
export function hasOpeningBriefing(state, code) {
  return state.activeScenarioId === "rcw_1919" && state.scenarioCountriesByTag?.[code]?.feature_count > 0;
}

export function loadCountryBriefings(scenarioId) {
  if (scenarioId !== "rcw_1919") return Promise.resolve(null);
  if (!briefingRequest) {
    const url = resolveDataAssetUrl("country_briefings_rcw_1919");
    briefingRequest = fetch(resolveDataUrl(url)).then(async (response) => {
      if (!response.ok) throw new Error(`Country briefings request failed: ${response.status}`);
      const doc = await response.json();
      if (doc?.scenarioId !== scenarioId || doc.asOf !== "1919-10-15" || !isRecord(doc.countries)) {
        throw new Error("Invalid opening briefings.");
      }
      return doc;
    }).catch((error) => {
      briefingRequest = null;
      console.warn("[country-profiles] Failed to load opening briefings.", error);
      return null;
    });
  }
  return briefingRequest;
}

function fetchCountryLibraryPart(scenarioId, part) {
  const key = `${scenarioId}:${part}`;
  if (!countryLibraryRequests.has(key)) {
    const promise = fetch(resolveDataUrl(`${BASE_PATH}${scenarioId}.${part}.json`))
      .then((response) => {
        if (!response.ok) throw new Error(`Country ${part} request failed: ${response.status}`);
        return response.json();
      })
      .then((doc) => {
        const field = part === "leaders" ? "countries" : "spirits";
        if (!isRecord(doc?.[field])) throw new Error(`Invalid country ${part} library.`);
        return doc;
      })
      .catch((error) => {
        countryLibraryRequests.delete(key);
        console.warn(`[country-profiles] Failed to load ${part} library.`, error);
        return null;
      });
    countryLibraryRequests.set(key, promise);
  }
  return countryLibraryRequests.get(key);
}

// 资料库分成两份并行加载，分别缓存和重试。单份缺失时仍返回另一份已加载内容。
export function loadCountryLibrary(scenarioId) {
  if (!COUNTRY_PROFILE_SCENARIOS.includes(scenarioId)) return Promise.resolve(null);
  const cached = countryLibraryDocuments.get(scenarioId);
  if (cached?.leadersAvailable && cached?.spiritsAvailable) return Promise.resolve(cached);
  const pending = countryLibraryRequests.get(`${scenarioId}:combined`);
  if (pending) return pending;
  const promise = Promise.all([
    fetchCountryLibraryPart(scenarioId, "leaders"),
    fetchCountryLibraryPart(scenarioId, "spirits"),
  ]).then(([leaderDoc, spiritDoc]) => {
    const library = {
      countries: isRecord(leaderDoc?.countries) ? leaderDoc.countries : {},
      legacyLeaders: isRecord(leaderDoc?.legacyLeaders) ? leaderDoc.legacyLeaders : {},
      openingBios: isRecord(leaderDoc?.openingBios) ? leaderDoc.openingBios : {},
      stories: isRecord(leaderDoc?.stories) ? leaderDoc.stories : {},
      spirits: isRecord(spiritDoc?.spirits) ? spiritDoc.spirits : {},
      leadersAvailable: !!leaderDoc,
      spiritsAvailable: !!spiritDoc,
    };
    countryLibraryDocuments.set(scenarioId, library);
    return library;
  }).finally(() => {
    countryLibraryRequests.delete(`${scenarioId}:combined`);
  });
  countryLibraryRequests.set(`${scenarioId}:combined`, promise);
  return promise;
}

export function getLoadedCountryLibrary(scenarioId) {
  return countryLibraryDocuments.get(scenarioId) || null;
}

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
    const leaderId = isLibraryId(entry.leaderId) ? entry.leaderId : "";
    let normalizedSpirits = null;
    if (Array.isArray(entry.spirits)) {
      if (entry.spirits.length === 0) normalizedSpirits = [];
      else {
        const validIds = [...new Set(entry.spirits.filter(isLibraryId))];
        if (validIds.length) normalizedSpirits = validIds;
      }
    }
    if (Object.keys(policies).length || flag || leaderId || normalizedSpirits !== null) {
      result[tag] = {};
      if (Object.keys(policies).length) result[tag].policies = policies;
      if (flag) result[tag].unificationFlag = flag;
      if (leaderId) result[tag].leaderId = leaderId;
      if (normalizedSpirits !== null) result[tag].spirits = normalizedSpirits;
    }
  }
  return result;
}

function isLibraryId(value) {
  return isProfileKey(value) && value.length <= 160;
}

export function getEffectiveLeader(profile, overrides, tag, library) {
  const openingBio = library?.openingBios?.[tag];
  const openingLeader = profile?.leader || null;
  const id = overrides?.[tag]?.leaderId;
  if (isLibraryId(id)) {
    const leader = library?.countries?.[tag]?.find?.((item) => item?.id === id)
      || library?.legacyLeaders?.[tag]?.find?.((item) => item?.id === id);
    if (leader) return leader;
  }
  return openingLeader && openingBio && !openingLeader.bio ? { ...openingLeader, bio: openingBio } : openingLeader;
}

export function validSpiritSelection(ids, library) {
  if (!Array.isArray(ids) || !library?.spirits) return false;
  const seen = new Set();
  for (const id of ids) {
    if (!isLibraryId(id) || !Object.hasOwn(library.spirits, id)) return false;
    const key = library.spirits[id].group || id;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export function getEffectiveSpiritIds(profile, overrides, tag, library) {
  const stored = overrides?.[tag]?.spirits;
  const baseline = Array.isArray(profile?.spirits) ? profile.spirits : [];
  if (library?.spiritsAvailable === false || !validSpiritSelection(stored, library)
    || (!stored.length && !Object.keys(library.spirits).length)) return [...baseline];
  return [...stored];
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
