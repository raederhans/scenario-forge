import { isExternalDataUrl, resolveDataUrl } from "./data_base_url.js";

const BASE_PATH = "data/country_profiles/v1/";
// 剧本 → 图片目录。
const IMAGE_FOLDERS = Object.freeze({ tno_1962: "tno_1962", hoi4_1936: "hoi4", hoi4_1939: "hoi4" });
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
