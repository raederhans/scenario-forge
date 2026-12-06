import { resolveDataUrl } from "./data_base_url.js";
import { getSelectableCountry, isShellFragment } from "./effective_country_membership.js";
import { getMapDataBoundary } from "./map_data_boundary.js";

// 领土变动后的人口、GDP、工厂近似值。地块按权重分走开局所属国的数值，所以转手的地块
// 带走原主国的人均水平；当前值 = 开局值 − 转出份额 + 转入份额。
// 权重是剧本口径：HOI4/TNO 取游戏州人口与民用、军用工厂拆到地块，现代剧本取 2020 人口分布。
export const ESTIMATED_FIGURES = Object.freeze(["population", "gdp", "civilian_factories", "military_factories"]);
const WEIGHT_PATH = "data/country_profiles/v1/";

export function getProfileFigure(profile, key) {
  const value = key === "population" ? profile?.population : profile?.economy?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * @param {object} options
 * @param {Record<string, object>} options.profiles 剧本档案 countries 表
 * @param {string} options.code 当前国家
 * @param {Iterable<string>} options.gained 开局不属于该国、现在属于的地块
 * @param {Iterable<string>} options.lost 开局属于该国、现在不属于的地块
 * @param {(id: string) => string} options.getOpeningOwner
 * @param {(code: string) => Iterable<string>} options.getOpeningMembers
 * @param {(id: string, key: string) => number} options.getWeight 缺数据返回 0
 * @returns {{ figures: Record<string, number|null>, partial: string[], changed: boolean }}
 */
export function estimateTerritoryFigures({ profiles, code, gained, lost, getOpeningOwner, getOpeningMembers, getWeight }) {
  const totals = new Map();
  const ownerTotal = (owner, key) => {
    const cacheKey = `${owner}\u0000${key}`;
    if (!totals.has(cacheKey)) {
      let weight = 0;
      let count = 0;
      for (const id of getOpeningMembers(owner)) {
        weight += Math.max(0, getWeight(id, key) || 0);
        count += 1;
      }
      totals.set(cacheKey, { weight, count });
    }
    return totals.get(cacheKey);
  };
  // 原主国所有地块都没有权重时按地块数平分。
  const share = (owner, id, key) => {
    const total = ownerTotal(owner, key);
    if (!total.count) return null;
    return total.weight > 0 ? Math.max(0, getWeight(id, key) || 0) / total.weight : 1 / total.count;
  };
  const own = profiles[code];
  const figures = Object.fromEntries(ESTIMATED_FIGURES.map((key) => [key, getProfileFigure(own, key)]));
  const missing = new Set();
  let changed = false;
  for (const id of lost) {
    changed = true;
    for (const key of ESTIMATED_FIGURES) {
      const value = getProfileFigure(own, key);
      if (value !== null) figures[key] -= value * (share(code, id, key) ?? 0);
    }
  }
  for (const id of gained) {
    changed = true;
    const owner = getOpeningOwner(id);
    const profile = owner ? profiles[owner] : null;
    for (const key of ESTIMATED_FIGURES) {
      const value = getProfileFigure(profile, key);
      const part = value === null ? null : share(owner, id, key);
      if (part === null) {
        missing.add(key);
        continue;
      }
      figures[key] = (figures[key] ?? 0) + value * part;
    }
  }
  for (const key of ESTIMATED_FIGURES) {
    if (figures[key] !== null) figures[key] = Math.max(0, figures[key]);
  }
  const partial = ESTIMATED_FIGURES.filter((key) => figures[key] !== null
    && (missing.has(key) || (getProfileFigure(own, key) === null && changed)));
  return { figures, partial, changed };
}

// 外壳碎块、南极扇区按地图口径不算国家成员，转移清单和份额分母都排除它们。
const countsAsMember = (state, id) => {
  const feature = state.landIndex?.get(id);
  return feature?.properties?.detail_tier !== "antarctic_sector" && !isShellFragment(id, feature);
};

// 只有涂过色的地块才可能换手。
export function collectTerritoryTransfers(state, code) {
  const { reference } = getMapDataBoundary(state);
  const resolve = state.resolveBorderIdentityFn;
  const gained = [];
  const lost = [];
  if (typeof resolve !== "function") return { gained, lost };
  for (const id of Object.keys(state.visualOverrides || {})) {
    if (!countsAsMember(state, id)) continue;
    const feature = state.landIndex?.get(id);
    const opening = reference.getScenarioGroupCode(id);
    const current = getSelectableCountry(resolve(id, feature), feature);
    if (opening === current) continue;
    if (opening === code) lost.push(id);
    else if (current === code) gained.push(id);
  }
  return { gained, lost };
}

const weightRequests = new Map();

export function loadTerritoryWeights(scenarioId) {
  if (!weightRequests.has(scenarioId)) {
    weightRequests.set(scenarioId, fetch(resolveDataUrl(`${WEIGHT_PATH}${scenarioId}.weights.json`))
      .then((response) => {
        if (!response.ok) throw new Error(`Territory weights request failed: ${response.status}`);
        return response.json();
      })
      .catch((error) => {
        weightRequests.delete(scenarioId);
        console.warn("[country-profiles] Failed to load territory weights.", error);
        return null;
      }));
  }
  return weightRequests.get(scenarioId);
}

// 人口与 GDP 随人口分布；民用、军用工厂各按自己的分布，剧本没有工厂数据时退回人口。
const FACTORY_KEYS = new Set(["civilian_factories", "military_factories"]);

export function createWeightReader(weights) {
  const population = weights?.population || {};
  return (id, key) => ((FACTORY_KEYS.has(key) && weights?.[key]) || population)[id] || 0;
}

export async function estimateCountryFigures(state, { scenarioId, doc, code }) {
  const { gained, lost } = collectTerritoryTransfers(state, code);
  if (!gained.length && !lost.length) return null;
  const weights = await loadTerritoryWeights(scenarioId);
  const { reference } = getMapDataBoundary(state);
  return estimateTerritoryFigures({
    profiles: doc.countries,
    code,
    gained,
    lost,
    getOpeningOwner: (id) => reference.getScenarioGroupCode(id),
    getOpeningMembers: (owner) => [...reference.getScenarioGroupFeatureIds(owner)].filter((id) => countsAsMember(state, id)),
    getWeight: createWeightReader(weights),
  });
}
