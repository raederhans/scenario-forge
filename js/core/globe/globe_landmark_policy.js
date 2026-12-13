const MODERN_SCENARIOS = new Set(["", "blank_base", "modern_world"]);
const BUILTIN_RAIL_SOURCES = {
  "data/transport_layers/hoi4_era_rail/era_rail.geojson": { hoi4_1936: 1936, hoi4_1939: 1939 },
  "data/transport_layers/tno_era_rail/era_rail.geojson": { tno_1962: 1962 },
};

function validYear(value) {
  return Number.isInteger(value) && value >= 1 && value <= 9999;
}

export function getGlobeLandmarkContext(state) {
  const manifest = state.activeScenarioManifest;
  const scenarioId = String(state.activeScenarioId || manifest?.scenario_id || "").trim();
  const date = String(manifest?.bookmark_date || "");
  const match = /^(\d{4})(?:[.\-/]|$)/.exec(date);
  const year = match ? Number(match[1]) : null;
  const modern = MODERN_SCENARIOS.has(scenarioId) && (validYear(year) ? year >= 2000 : !date && !scenarioId);
  return { scenarioId, year, modern };
}

export function isGlobeLandmarkAllowed(record, { scenarioId, year, modern }) {
  if (typeof record?.source !== "string" || !record.source.trim()) return false;
  const { scenarioIds, validFromYear, validThroughYear, modernReference } = record;
  const scoped = Array.isArray(scenarioIds) && scenarioIds.includes(scenarioId);
  if (scenarioIds !== undefined && !scoped) return false;
  if (!modern && (!scoped || modernReference)) return false;
  if (validFromYear == null && validThroughYear == null) return modern && modernReference === true;
  if (!validYear(year) || !validYear(validFromYear) || year < validFromYear) return false;
  return validThroughYear == null || (validYear(validThroughYear) && year <= validThroughYear);
}

export function getGlobeEraRailScope(manifest, context) {
  const source = manifest?.era_railways_url;
  if (!source) return null;
  const builtIn = Object.hasOwn(BUILTIN_RAIL_SOURCES, source) && BUILTIN_RAIL_SOURCES[source];
  const builtInYear = builtIn && builtIn[context.scenarioId];
  if (builtIn && !validYear(builtInYear)) return null;
  const scope = builtIn
    ? { scenarioIds: [context.scenarioId], validFromYear: builtInYear, validThroughYear: builtInYear }
    : manifest.terrain_era_rail_scope;
  if (!scope) return null;
  const record = { ...scope, source };
  return isGlobeLandmarkAllowed(record, context) ? record : null;
}


// Globe-scale silhouettes are deliberately taller than the real buildings.
// Projection, geometry and label clearance share the same visual scale.
export function monumentHeightKm(site) {
  const metres = Number.isFinite(site.heightMeters) && site.heightMeters > 0 ? site.heightMeters : 100;
  return Math.min(4.1, 1.08 + Math.sqrt(metres) * .14);
}
