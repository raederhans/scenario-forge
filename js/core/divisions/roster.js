import { resolveDataUrl } from "../data_base_url.js";
import { normalizeForces, BASE_ROSTER, EXPANDED_ROSTER } from "./model.js";

const available = new Set(["hoi4_1936", "hoi4_1939", "tno_1962"]);
const requests = new Map();

export function hasOpeningRoster(scenarioId) {
  return available.has(scenarioId);
}

export function hasExpandedRoster(scenarioId) {
  return scenarioId === "hoi4_1936" || scenarioId === "hoi4_1939";
}

export function loadOpeningRoster(scenarioId, profile = BASE_ROSTER, fetchImpl = globalThis.fetch) {
  if (!hasOpeningRoster(scenarioId) || (profile !== BASE_ROSTER &&
    (profile !== EXPANDED_ROSTER || !hasExpandedRoster(scenarioId)))) return Promise.resolve(null);
  const suffix = profile === EXPANDED_ROSTER ? ".expanded" : "";
  const url = resolveDataUrl(`data/operational_presets/divisions/${scenarioId}${suffix}.json`);
  if (!requests.has(url)) {
    const request = Promise.resolve().then(async () => {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(`Opening roster: ${response.status}`);
      const raw = await response.json();
      if (raw?.version !== 1 || raw.scenarioId !== scenarioId || raw.dlcProfile !== profile || !raw.divisions?.length) {
        throw new Error("Invalid opening roster");
      }
      const forces = normalizeForces(raw);
      if (forces.divisions.length !== raw.divisions.length || forces.headquarters.length !== raw.headquarters?.length
        || forces.divisions.some(row => row.origin?.scenarioId !== scenarioId)) {
        throw new Error("Invalid division or headquarters");
      }
      return { ...forces, scenarioId, dlcProfile: profile, bookmarkDate: raw.bookmarkDate };
    }).catch(error => {
      requests.delete(url);
      throw error;
    });
    requests.set(url, request);
  }
  return requests.get(url);
}
