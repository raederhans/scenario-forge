import { resolveDataUrl } from "../data_base_url.js";
import { resolveDataAssetUrl } from "../runtime_asset_registry.js";

const requests = new Map();
const documents = new Map();

function loadResource(file, valid) {
  if (!requests.has(file)) {
    const request = fetch(resolveDataUrl(resolveDataAssetUrl(file))).then(async response => {
      if (!response.ok) throw new Error(file + " HTTP " + response.status);
      const doc = await response.json();
      if (!valid(doc)) throw new Error("Invalid TNO resource: " + file);
      documents.set(file, doc);
      return doc;
    }).catch(error => {
      requests.delete(file);
      throw error;
    });
    requests.set(file, request);
  }
  return requests.get(file);
}

const geography = "tno_1962:atlantropa_geography";
export const geographyKeys = ["oldCoast", "hydrology", "settlements", "landUse", "engineering"];

export function normalizeAtlantropaLayers(raw) {
  return Object.fromEntries(geographyKeys.filter(key => raw?.[key] === true).map(key => [key, true]));
}

export function hasAtlantropaLayers(state) {
  return state.activeScenarioId === "tno_1962" && state.showScenarioAtlantropa !== false
    && geographyKeys.some(key => state.atlantropaLayers?.[key] === true);
}

export function loadAtlantropaGeography() {
  return loadResource(geography, doc => doc?.type === "FeatureCollection" && doc.features?.length);
}

export function getAtlantropaGeography(state) {
  return hasAtlantropaLayers(state) ? documents.get(geography) : null;
}

const relationsKey = "tno_1962:relations";
export const getTnoRelations = () => documents.get(relationsKey);
export const loadTnoRelations = () => loadResource(relationsKey, doc => doc?.version === 1 && doc.byTag && doc.statuses);
export const loadTnoInstitutions = () => loadResource("tno_1962:country_institutions", doc => doc?.version === 1 && doc.byTag);
export const loadTnoQuestions = () => loadResource("tno_1962:territorial_questions", doc => doc?.version === 1 && Array.isArray(doc.questions));

export async function loadUnification() {
  const [territories, identities] = await Promise.all([
    loadResource("tno_1962:unification", doc => doc?.version === 1 && doc.regions?.length && doc.homeByTag),
    loadResource("tno_1962:unification_identities", doc => doc?.version === 1 && doc.byTag),
  ]);
  return { territories, identities };
}
