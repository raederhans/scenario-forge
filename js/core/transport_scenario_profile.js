const historicalScenarios = new Set(["hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919"]);

export function resolveTransportScenarioProfile(scenarioId) {
  return historicalScenarios.has(scenarioId) ? "historical" : "modern";
}

export const TRANSPORT_COLORS = { rail: "#38485A", road: "#A66330", airport: "#285985", port: "#28736F" };
export const TRANSPORT_DETAIL = { localSkeleton: 65, regionalLength: 60, regionalZoom: 6, stationZoom: 8, labelLength: 160 };
export const TRANSPORT_STROKES = { rail: [5, 3], road: [], casing: "#fff8eb", casingWidth: 0.6, casingOpacity: 0.30, railCasingWidth: 1.0, railCasingOpacity: 0.78 };
const line = (width, opacity, length, start = 0) => ({ width, opacity, length, start });
const point = (rank, radius, opacity, limit) => ({ rank, radius, opacity, limit });

export const TRANSPORT_DISPLAY = {
  modern: {
    world: {
      rail: { mainline: line(.65, .55, 23) }, road: {},
      airport: point(3, 3.2, .78, 12), port: point(3, 3, .75, 10), spacing: 72, pointLabels: 0, lineLabels: 0, density: { rail: 1500, road: 0 },
    },
    regional: {
      rail: { mainline: line(1.2, .86, 22), regional: line(.65, .45, 100, 1.65) },
      road: { motorway: line(.90, .65, 2.5, 1.65) },
      airport: point(3, 4, .82, 25), port: point(3, 3.8, .8, 20), spacing: 48, pointLabels: 10, lineLabels: 0, density: { rail: 5400, road: 3700 },
    },
    local: {
      rail: { mainline: line(1.55, .92, 30), regional: line(.90, .62, 60), secondary: line(.60, .40, 80, 8) },
      road: { motorway: line(1.35, .80, 3), trunk: line(.95, .65, 60, 4.1), primary: line(.65, .45, 80, 8) },
      airport: point(2, 4.8, .88, 45), port: point(2, 4.5, .85, 35), spacing: 32, pointLabels: 22, lineLabels: 6, density: { rail: 9200, road: 9200 },
    },
  },
  historical: {
    world: {
      rail: { mainline: line(.55, .48, 27) }, road: {}, eraLevel: 3,
      airport: point(3, 2.8, .68, 6), port: point(3, 2.8, .68, 5), spacing: 96, pointLabels: 0, lineLabels: 0, density: { rail: 1100, road: 0 },
    },
    regional: {
      rail: { mainline: line(1.2, .86, 23) }, road: {}, eraLevel: 2,
      airport: point(3, 3.4, .72, 12), port: point(3, 3.4, .72, 10), spacing: 64, pointLabels: 5, lineLabels: 0, density: { rail: 3700, road: 0 },
    },
    local: {
      rail: { mainline: line(1.55, .92, 35), regional: line(.90, .62, 100, 4.1) },
      road: { motorway: line(.65, .35, 4.5, 4.1) }, eraLevel: 1,
      airport: point(3, 4, .78, 20), port: point(3, 4, .78, 16), spacing: 44, pointLabels: 10, lineLabels: 0, density: { rail: 7400, road: 3600 },
    },
  },
};

export function transportReveal(scale, start) {
  return start ? Math.min(1, Math.max(0, (scale - start) / .3)) : 1;
}

export function resolveTransportOverviewScaleTier(scale = 1) {
  return scale >= 4.1 ? "local" : scale >= 1.65 ? "regional" : "world";
}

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
