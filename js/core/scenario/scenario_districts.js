import { normalizeCountryCodeAlias } from "../country_code_aliases.js";
import { getCountryCode as getSharedFeatureCountryCode } from "../feature_identity.js";

const normalizedPayloadCache = new WeakMap();
const groupingIndexCache = new WeakMap();

function normalizeGeoCountryCode(rawValue) {
  const normalized = normalizeCountryCodeAlias(rawValue);
  return /^[A-Z]{2,3}$/.test(normalized) ? normalized : "";
}

function resolveFeatureGeoCountryCode(feature) {
  return normalizeGeoCountryCode(getSharedFeatureCountryCode(feature));
}

function normalizeScenarioDistrictTag(rawValue) {
  const normalized = String(rawValue || "").trim().toUpperCase();
  return /^(?:[A-Z]{2,4}|[A-Z]{2}[0-9]{2})$/.test(normalized) ? normalized : "";
}

function normalizeFeatureIdList(values = []) {
  return Array.from(new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => String(value || "").trim())
      .filter(Boolean)
  )).sort((left, right) => left.localeCompare(right));
}

function normalizeDistrictRecord(rawDistrict = {}, fallbackId = "") {
  const id = String(rawDistrict?.id || rawDistrict?.district_id || fallbackId || "").trim();
  if (!id) return null;
  return {
    id,
    name_en: String(rawDistrict?.name_en || rawDistrict?.nameEn || "").trim(),
    name_zh: String(rawDistrict?.name_zh || rawDistrict?.nameZh || "").trim(),
    feature_ids: normalizeFeatureIdList(rawDistrict?.feature_ids || rawDistrict?.featureIds || []),
  };
}

function normalizeTagDistrictRecord(rawTag = {}, fallbackTag = "") {
  const tag = normalizeScenarioDistrictTag(rawTag?.tag || rawTag?.owner_tag || rawTag?.ownerTag || fallbackTag);
  if (!tag) return null;
  const districts = {};
  Object.entries(rawTag?.districts && typeof rawTag.districts === "object" ? rawTag.districts : {})
    .forEach(([districtId, rawDistrict]) => {
      const normalized = normalizeDistrictRecord(rawDistrict, districtId);
      if (!normalized) return;
      districts[normalized.id] = normalized;
    });
  return {
    tag,
    districts,
  };
}

function normalizeLegacyCountryDistrictRecord(rawCountry = {}, fallbackCode = "") {
  const countryCode = normalizeGeoCountryCode(rawCountry?.country_code || rawCountry?.countryCode || fallbackCode);
  if (!countryCode) return null;
  const districts = {};
  Object.entries(rawCountry?.districts && typeof rawCountry.districts === "object" ? rawCountry.districts : {})
    .forEach(([districtId, rawDistrict]) => {
      const normalized = normalizeDistrictRecord(rawDistrict, districtId);
      if (!normalized) return;
      districts[normalized.id] = normalized;
    });
  return {
    country_code: countryCode,
    districts,
  };
}

function createEmptyScenarioDistrictGroupsPayload(scenarioId = "") {
  return {
    version: 1,
    scenario_id: String(scenarioId || "").trim(),
    generated_at: "",
    tags: {},
    legacy_countries: {},
    has_legacy_geo_countries: false,
  };
}

function normalizeScenarioDistrictGroupsPayload(payload, scenarioId = "") {
  const cached = normalizedPayloadCache.get(payload);
  if (cached) {
    const resolvedScenarioId = String(payload.scenario_id || scenarioId || "").trim();
    if (cached.scenario_id === resolvedScenarioId) return cached;
    const normalized = { ...cached, scenario_id: resolvedScenarioId };
    normalizedPayloadCache.set(payload, normalized);
    return normalized;
  }
  const normalized = createEmptyScenarioDistrictGroupsPayload(
    payload?.scenario_id || scenarioId || ""
  );
  if (!payload || typeof payload !== "object") {
    return normalized;
  }
  normalized.version = Number(payload.version || 1) || 1;
  normalized.generated_at = String(payload.generated_at || payload.generatedAt || "").trim();
  Object.entries(payload.tags && typeof payload.tags === "object" ? payload.tags : {})
    .forEach(([tag, rawTag]) => {
      const record = normalizeTagDistrictRecord(rawTag, tag);
      if (!record) return;
      normalized.tags[record.tag] = record;
    });
  Object.entries({
    ...(payload.countries && typeof payload.countries === "object" ? payload.countries : {}),
    ...(payload.legacy_countries && typeof payload.legacy_countries === "object" ? payload.legacy_countries : {}),
  })
    .forEach(([countryCode, rawCountry]) => {
      const record = normalizeLegacyCountryDistrictRecord(rawCountry, countryCode);
      if (!record) return;
      normalized.legacy_countries[record.country_code] = record;
    });
  normalized.has_legacy_geo_countries = Object.keys(normalized.legacy_countries).length > 0;
  normalizedPayloadCache.set(payload, normalized);
  return normalized;
}

function getScenarioDistrictTagRecord(payload, tag = "") {
  const normalizedTag = normalizeScenarioDistrictTag(tag);
  if (!normalizedTag) return null;
  const normalizedPayload = normalizeScenarioDistrictGroupsPayload(payload);
  return normalizedPayload.tags[normalizedTag] || null;
}

function buildScenarioDistrictGroupByFeatureId(payload) {
  const featureToGroup = new Map();
  const normalizedPayload = normalizeScenarioDistrictGroupsPayload(payload);
  Object.values(normalizedPayload.tags || {}).forEach((tagRecord) => {
    Object.values(tagRecord?.districts || {}).forEach((district) => {
      const districtId = String(district?.id || "").trim();
      if (!districtId) return;
      normalizeFeatureIdList(district?.feature_ids || []).forEach((featureId) => {
        if (!featureToGroup.has(featureId)) {
          featureToGroup.set(featureId, districtId);
        }
      });
    });
  });
  return featureToGroup;
}

export {
  buildScenarioDistrictGroupByFeatureId,
  createEmptyScenarioDistrictGroupsPayload,
  getScenarioDistrictTagRecord,
  normalizeGeoCountryCode,
  normalizeScenarioDistrictGroupsPayload,
  normalizeScenarioDistrictTag,
  resolveFeatureGeoCountryCode,
};

function getScenarioDistrictGroupingIndex(normalized) {
  const cached = groupingIndexCache.get(normalized);
  if (cached) return cached;
  const byFeatureId = new Map();
  const legacyByCountry = new Map();
  const conflicts = new Set();
  let order = 0;
  const indexDistricts = (districts, target, tag = "") => {
    for (const [districtId, district] of Object.entries(districts)) {
      for (const id of district.feature_ids) {
        const candidates = target.get(id) || [];
        for (const candidate of candidates) {
          if (candidate.tag === tag && candidate.district !== district) {
            conflicts.add(candidate.district);
            conflicts.add(district);
          }
        }
        candidates.push({ id, tag, district, key: tag ? `${tag}::${districtId}` : districtId, order: order++ });
        target.set(id, candidates);
      }
    }
  };
  for (const [tag, record] of Object.entries(normalized.tags)) {
    indexDistricts(record.districts, byFeatureId, tag);
  }
  for (const [country, record] of Object.entries(normalized.legacy_countries)) {
    const byId = new Map();
    indexDistricts(record.districts, byId);
    legacyByCountry.set(country, byId);
  }
  const index = { byFeatureId, legacyByCountry, conflicts };
  groupingIndexCache.set(normalized, index);
  return index;
}

// Resolve against the opening assignment. An overlapping member invalidates
// the whole district, even for an unambiguous neighbour. A missing record
// permits a geographic fallback, a hole in a declared record does not.
export function lookupScenarioDistrict(state, id, countryCode, tag = state.scenarioBaselineOwnersByFeatureId?.[id]) {
  const payload = state.scenarioDistrictGroupsData;
  if (!state.activeScenarioId || state.mapSemanticMode === "blank" || !payload) return null;
  const normalized = normalizeScenarioDistrictGroupsPayload(payload);
  if (normalized.scenario_id && normalized.scenario_id !== state.activeScenarioId) return { status: "stale_scenario" };
  const owner = normalizeScenarioDistrictTag(tag);
  const legacy = !normalized.tags[owner];
  if (legacy && !normalized.legacy_countries[countryCode]) return null;
  const index = getScenarioDistrictGroupingIndex(normalized);
  const candidate = legacy ? index.legacyByCountry.get(countryCode)?.get(id)?.[0]
    : index.byFeatureId.get(id)?.find(item => item.tag === owner);
  if (!candidate) return { status: "missing_membership" };
  if (index.conflicts.has(candidate.district)) return { status: "conflict" };
  return { status: "ready", district: candidate.district };
}

// Shared normalized adapter for border presentation. Paint uses the same records,
// but does not inherit the border renderer's coverage/display acceptance thresholds.
export function getScenarioDistrictCountryGrouping(payload, countryCode, featureEntries, owners = {}) {
  if (!payload || typeof payload !== "object") return null;
  const normalized = normalizeScenarioDistrictGroupsPayload(payload);
  const country = normalizeGeoCountryCode(countryCode);
  const index = getScenarioDistrictGroupingIndex(normalized);
  const legacy = index.legacyByCountry.get(country);
  const groups = new Map();
  const conflicts = new Set();
  const matches = [];
  let declared = !!legacy;
  for (const id of new Set(featureEntries.map((entry) => entry.id))) {
    const currentOwner = String(owners[id] || "").trim().toUpperCase();
    if (Object.hasOwn(normalized.tags, currentOwner)) declared = true;
    for (const candidate of index.byFeatureId.get(id) || []) {
      if (currentOwner && currentOwner !== candidate.tag) continue;
      declared = true;
      matches.push(candidate);
    }
    if (legacy && !normalized.tags[currentOwner]) {
      matches.push(...(legacy.get(id) || []));
    }
  }
  matches.sort((left, right) => left.order - right.order);
  for (const { id, key } of matches) {
    if (groups.has(id) && groups.get(id) !== key) conflicts.add(id);
    else groups.set(id, key);
  }
  for (const id of conflicts) groups.delete(id);
  return declared ? groups : null;
}
