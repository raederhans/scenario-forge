const historicalScenarios = new Set(["hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919"]);

export function resolveTransportScenarioProfile(scenarioId) {
  return historicalScenarios.has(scenarioId) ? "historical" : "modern";
}

export const TRANSPORT_SCENARIO_PROFILES = {
  modern: {
    rail: { opacity: 1, width: 1 },
    road: { opacity: 1, width: 1, labels: true },
  },
  historical: {
    facilityRank: 3,
    rail: {
      opacity: 0.75, width: 1,
      world: ["mainline"], regional: ["mainline"], local: ["mainline", "regional"],
    },
    road: {
      opacity: 0.4, width: 0.75, labels: false,
      world: [], regional: [], local: ["motorway", "trunk"],
    },
  },
};

export function activeScenarioHasEraRailways(state) {
  const scenarioId = String(state.activeScenarioId || "").trim();
  return !!(state.scenarioEraRailwaysData
    || state.scenarioBundleCacheById?.[scenarioId]?.manifest?.era_railways_url
    || state.activeScenarioManifest?.era_railways_url);
}

// 只有时代铁路真正到手才让现代铁路让位；数据缺失或还在加载时保留精简后的现代铁路，避免主图一条铁路都没有。
export function eraRailwaysReplaceModernRail(state) {
  return !!state.showEraRailways && !!state.scenarioEraRailwaysData?.features?.length;
}
