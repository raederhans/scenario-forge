import { normalizeHexColor } from "./color_hex_utils.js";
import { createTerritoryOwnerResolver } from "./territory_owner.js";
import { getFeatureId } from "./feature_identity.js";
import { getPoliticalGeometrySnapshot } from "./political_geometry_store.js";
import { isShellFragment } from "./effective_country_membership.js";
import { getAtlantropaRenderLayer } from "./renderer/political_feature_policy.js";
import { getPoliticalAggregateIds } from "./renderer/political_aggregate_tiers.js";
import { getMapDataBoundary } from "./map_data_boundary.js";
// Semantic quick-fill membership. No rendering thresholds, DOM, or state writes.
// Hierarchy payloads are immutable snapshots; replacing a snapshot invalidates the index.
import { getEffectiveScenarioHierarchy } from "./scenario/scenario_hierarchy.js";
import { normalizeCountryCodeAlias } from "./country_code_aliases.js";
import { lookupScenarioDistrict } from "./scenario/scenario_districts.js";

const hierarchyIndexes = new WeakMap();
const originalParcelIndexes = new WeakMap();
const geographyIndexes = new WeakMap();
const blankHierarchies = new WeakMap();
const fullFeatureIndexes = new WeakMap();

function getFullFeature(collection, id) {
  const snapshot = getPoliticalGeometrySnapshot(collection);
  if (snapshot?.getFeature) return snapshot.getFeature(id);
  const features = collection?.features;
  if (!features?.length) return null;
  if (!fullFeatureIndexes.has(features)) {
    const index = new Map();
    for (const feature of features) index.set(getFeatureId(feature), feature);
    fullFeatureIndexes.set(features, index);
  }
  return fullFeatureIndexes.get(features).get(id);
}
const text = (value) => String(value ?? "").trim();
const code = (value) => normalizeCountryCodeAlias(text(value).toUpperCase());
const unique = (values) => Array.from(new Set((Array.isArray(values) ? values : []).map(text).filter(Boolean)));

export function normalizeQuickFillScope(value) {
  const scope = text(value);
  return scope === "color" || scope === "country" || /^level:[a-z][a-z0-9_]{0,39}$/.test(scope) ? scope : "parent";
}

function newLevel(label = "Parent", status = "complete") {
  return { label, status, groups: new Map(), byFeature: new Map(), conflicts: new Set(), unmapped: new Set(), blockedParents: new Set() };
}

function addGroup(level, key, members, label = key, complete = true, labelZh = "") {
  const ids = unique(members);
  if (!ids.length) return;
  level.groups.set(key, { id: key, label, labelZh, members: ids, complete });
  for (const id of ids) {
    if (level.byFeature.has(id) && level.byFeature.get(id) !== key) level.conflicts.add(id);
    else level.byFeature.set(id, key);
  }
}

// Recovered islands and districts exist only in blank_base. Attach them to
// projected parents before indexing, keeping ordinary editor groups immutable.
export function getQuickFillHierarchy(state) {
  const base = getEffectiveScenarioHierarchy(state);
  const additions = base?.quick_fill?.blank_base_groups;
  if (!additions || state.activeScenarioId !== "blank_base" || state.mapSemanticMode !== "blank") return base;
  if (!blankHierarchies.has(base)) {
    const groups = { ...base.groups };
    const labels = { ...base.labels };
    const labelsZh = { ...base.labels_zh };
    for (const [key, group] of Object.entries(additions)) {
      if (!Array.isArray(group?.feature_ids) || (!groups[key] && !group.label)) continue;
      groups[key] = [...new Set([...(groups[key] || []), ...group.feature_ids])];
      if (group.label) labels[key] = group.label;
      if (group.label_zh) labelsZh[key] = group.label_zh;
    }
    blankHierarchies.set(base, { ...base, groups, labels, labels_zh: labelsZh });
  }
  return blankHierarchies.get(base);
}

export function getQuickFillHierarchyIndex(payload) {
  if (!payload || typeof payload !== "object") return { countries: new Map(), unavailableParentIds: new Set() };
  if (hierarchyIndexes.has(payload)) return hierarchyIndexes.get(payload);
  const countries = new Map();
  const ensureCountry = (countryCode) => {
    if (!countries.has(countryCode)) countries.set(countryCode, { defaultLevel: "parent", levels: new Map(), noParent: false });
    return countries.get(countryCode);
  };
  for (const [id, members] of Object.entries(payload.groups || {})) {
    const country = ensureCountry(code(id.split("_")[0]));
    if (!country.levels.has("parent")) country.levels.set("parent", newLevel());
    addGroup(country.levels.get("parent"), id, members, payload.labels?.[id] || id, true, payload.labels_zh?.[id]);
  }
  for (const [countryCode, spec] of Object.entries(payload.quick_fill?.countries || {})) {
    const country = ensureCountry(code(countryCode));
    country.noParent = spec.parent_available === false;
    country.countryFallback = spec.country_fallback !== false;
    country.defaultLevel = text(spec.default_level) || "parent";
    for (const [levelId, raw] of Object.entries(spec.levels || {})) {
      const level = newLevel(text(raw.label) || levelId, text(raw.status) || "complete");
      level.labelZh = text(raw.label_zh);
      level.unmapped = new Set(unique(raw.unmapped_feature_ids));
      level.blockedParents = new Set(unique(raw.blocked_parent_groups));
      if (raw.alias === "parent") {
        const parent = country.levels.get("parent");
        if (parent) {
          level.groups = parent.groups;
          level.byFeature = parent.byFeature;
          level.conflicts = parent.conflicts;
        }
      } else {
        for (const [id, group] of Object.entries(raw.groups || {})) {
          if (Array.isArray(group.parent_groups)) {
            // Resolve after scenario splits and merges. An absent state must
            // never turn a whole statistical area into a partial selection.
            const parent = country.levels.get("parent");
            const parts = unique(group.parent_groups).map(key => parent?.groups.get(key));
            const members = parts.flatMap(part => part?.members || []);
            const complete = group.complete !== false && parts.every(part => part?.complete)
              && !members.some(member => parent.conflicts.has(member));
            addGroup(level, id, members, text(group.label) || id, complete, group.label_zh);
            continue;
          }
          addGroup(level, id, group.feature_ids, text(group.label) || id, group.complete !== false, group.label_zh);
        }
      }
      country.levels.set(levelId, level);
    }
  }
  const result = { countries, unavailableParentIds: new Set(payload.quick_fill?.no_parent_feature_ids || []) };
  hierarchyIndexes.set(payload, result);
  return result;
}

// A projected hierarchy identifies a parcel's geography even when a
// scenario replaces cntr_code with its historical owner (or omits it on
// the blank map). Ownership and country-fill scope are resolved separately.
export function getQuickFillGeography(state, id, fallback) {
  if (!id) return fallback;
  const hierarchy = getQuickFillHierarchy(state);
  if (!hierarchy || typeof hierarchy !== "object") return fallback;
  if (!geographyIndexes.has(hierarchy)) {
    const byFeature = new Map();
    for (const [country, { levels }] of getQuickFillHierarchyIndex(hierarchy).countries) {
      for (const level of levels.values()) {
        for (const member of level.byFeature.keys()) {
          const previous = byFeature.get(member);
          byFeature.set(member, previous === undefined || previous === country ? country : "");
        }
      }
    }
    geographyIndexes.set(hierarchy, byFeature);
  }
  const sourceCode = code(state.landIndex?.get(id)?.properties?.source_geo_iso2);
  return geographyIndexes.get(hierarchy).get(id) ?? (sourceCode || fallback);
}

// Split manifests list final leaves at every depth. The largest containing
// group is the original parcel, just as in expandScenarioFeatureIds. Reject
// overlapping, non-nested records instead of resolving by insertion order.
export function getOriginalParcel(state, id) {
  const manifest = state.activeScenarioManifest;
  if (manifest?.scenario_id && manifest.scenario_id !== state.activeScenarioId) return null;
  const splits = manifest?.hierarchy_overrides?.feature_splits;
  if (!state.activeScenarioId || !id || !splits || typeof splits !== "object") return null;
  if (!originalParcelIndexes.has(splits)) {
    const byFeature = new Map();
    const rows = Object.entries(splits).filter(([, ids]) => Array.isArray(ids) && ids.length > 1)
      .sort(([, a], [, b]) => b.length - a.length);
    for (const [parent, members] of rows) {
      if (!parent.trim() || members.some(member => typeof member !== "string" || !member.trim()
        || member.trim() !== member || member === parent) || new Set(members).size !== members.length) continue;
      const existing = byFeature.get(members[0]);
      if (existing && members.every(member => byFeature.get(member) === existing)) continue;
      const group = { id: parent, members, conflict: false };
      for (const member of members) {
        const previous = byFeature.get(member);
        if (previous) previous.conflict = group.conflict = true;
        byFeature.set(member, group);
      }
    }
    originalParcelIndexes.set(splits, byFeature);
  }
  const group = originalParcelIndexes.get(splits).get(id);
  return group && !group.conflict ? group : null;
}

export function getQuickFillLevels(payload, countryCode) {
  const country = getQuickFillHierarchyIndex(payload).countries.get(code(countryCode));
  if (!country) return [];
  return Array.from(country.levels, ([id, level]) => ({ id, label: level.label, labelZh: level.labelZh, status: level.status }))
    .filter((level) => level.id !== "parent");
}

const result = (status, extra = {}) => ({ status, targetIds: [], ...extra });

export function createQuickFillHierarchyResolver(state, {
  getColorAdjacency, getFeaturePaintColor, getVisibleFeatureIds,
  getAdmin1Group,
  getFeatureCountryCodeNormalized,
  shouldExcludePoliticalInteractionFeature,
}) {
  const reference = getMapDataBoundary(state).reference;
  const usesScenarioGroups = () => !!text(state.activeScenarioId) && state.mapSemanticMode !== "blank";
  const owner = (id) => reference.getScenarioGroupCode(id);
  const currentOwner = createTerritoryOwnerResolver(state);
  const excluded = (feature, id) => !feature || shouldExcludePoliticalInteractionFeature(feature, id);

  function captureOriginalSeed(id) {
    const ownerTag = currentOwner(id);
    return { ownerTag, unpainted: !ownerTag && state.mapSemanticMode === "blank" && !state.visualOverrides?.[id] };
  }

  // Full membership first, loaded geometry second. Never silently paint a loaded subset.
  function admitMembers(members, feature, featureId, metadata = {}, seed) {
    const scenario = usesScenarioGroups();
    // Original parcel follows transfers just like the territory panel.
    // Existing country and parent commands keep their baseline contract.
    const original = metadata.level === "original";
    const origin = original ? seed || captureOriginalSeed(featureId) : null;
    const targetOwner = original ? origin.ownerTag : owner(featureId);
    const unpainted = origin?.unpainted;
    if (original) metadata.ownerTag = targetOwner;
    if ((scenario || (original && !unpainted)) && !targetOwner) return result("missing_owner", metadata);
    const targetIds = [];
    const missingIds = [];
    for (const id of unique(members)) {
      if (scenario && !reference.hasScenarioFeature(id)) continue; // Not a member of this scenario's ID universe.
      const candidate = state.landIndex?.get(id);
      if (original) {
        if (id !== featureId && ((unpainted && state.visualOverrides?.[id]) || currentOwner(id, candidate) !== targetOwner)) continue;
      } else if (scenario && owner(id) !== targetOwner) continue;
      if (!candidate) {
        // A complete district can contain shell fillers and coarser support
        // layers that the interactive index intentionally never publishes.
        if (isShellFragment(id) || getPoliticalAggregateIds(state.landDataFull?.features).has(id)) continue;
        // Atlantropa water can be interactive on the water layer, but
        // never belongs to the renderer’s land selection. The entire
        // optional layer is absent from landDataFull while hidden.
        const full = getFullFeature(state.landDataFull, id) || getFullFeature(state.scenarioAtlantropaData, id);
        if (full && (getAtlantropaRenderLayer(full) === "water" || excluded(full, id))) continue;
        missingIds.push(id);
      } else if (!excluded(candidate, id)) targetIds.push(id);
    }
    if (missingIds.length) return result("loading", { ...metadata, missingIds });
    if (!targetIds.includes(featureId)) return result("missing_membership", metadata);
    return result("ready", { ...metadata, targetIds, singleton: targetIds.length === 1 });
  }

  function countryMembers(feature, id) {
    if (usesScenarioGroups()) {
      const tag = owner(id);
      if (!tag) return null;
      // Baseline membership includes not-yet-hydrated features. A paint edit
      // or stale mutable owner mirror cannot redefine selection scope.
      return reference.getScenarioGroupFeatureIds(tag);
    }
    const country = code(getFeatureCountryCodeNormalized(feature));
    const ids = reference.getGeographicCountryFeatureIds(country);
    return ids.length ? ids : null;
  }

  function resolveLevel(level, id, feature, metadata) {
    if (level.conflicts.has(id)) return result("conflict", metadata);
    const key = level.byFeature.get(id);
    if (!key) return result(level.unmapped.has(id) ? "unmapped" : "missing_membership", metadata);
    const group = level.groups.get(key);
    if (!group || group.members.some((member) => level.conflicts.has(member))) return result("conflict", metadata);
    const label = state.currentLanguage === "zh" && group.labelZh || group.label;
    if (!group.complete) return result("incomplete_group", { ...metadata, groupId: key, label });
    return admitMembers(group.members, feature, id, { ...metadata, groupId: key, label });
  }

  function resolveColor(id, seedColor) {
    const normalizeColor = value => normalizeHexColor(value) || value.toLowerCase();
    const color = normalizeColor(seedColor ?? getFeaturePaintColor(id));
    const matches = candidate => !excluded(state.landIndex.get(candidate), candidate)
      && normalizeColor(getFeaturePaintColor(candidate)) === color;
    const adjacency = getColorAdjacency(id);
    const start = adjacency?.index ?? adjacency?.ids.indexOf(id) ?? -1;
    if (start < 0 || !Array.isArray(adjacency.graph[start])) {
      const targetIds = [id, ...getVisibleFeatureIds().filter(candidate => candidate !== id && matches(candidate))];
      return result("ready", { targetIds, visibleColorFallback: true });
    }
    const queue = [start];
    const visited = new Set(queue);
    for (let i = 0; i < queue.length; i++) {
      for (const next of adjacency.graph[queue[i]] || []) {
        if (visited.has(next)) continue;
        visited.add(next);
        if (matches(adjacency.ids[next])) queue.push(next);
      }
    }
    return result("ready", { targetIds: queue.map(index => adjacency.ids[index]) });
  }

  function resolve(feature, id, requestedScope = state.batchFillScope, seedColor, originalSeed) {
    if (!id || !state.landIndex?.has(id)) return result("loading");
    if (excluded(feature, id)) return result("excluded");
    const scope = normalizeQuickFillScope(requestedScope);
    if (scope === "color") return resolveColor(id, seedColor);
    const countryCode = code(getFeatureCountryCodeNormalized(feature));
    const scenario = usesScenarioGroups() ? text(state.activeScenarioId) : "";
    const metadata = { scope, countryCode, ownerTag: scenario ? owner(id) : "" };
    if (scope === "country") {
      const members = countryMembers(feature, id);
      return members ? admitMembers(members, feature, id, { ...metadata, level: "country" }) : result("loading", metadata);
    }
    const original = () => {
      const parcel = getOriginalParcel(state, id);
      return parcel ? admitMembers(parcel.members, feature, id, { ...metadata, level: "original", groupId: parcel.id, label: parcel.id }, originalSeed)
        : result("missing_membership", { ...metadata, level: "original" });
    };
    if (scope === "level:original") return original();
    const districtScenario = text(state.scenarioDistrictGroupsData?.scenario_id);
    if (scenario && districtScenario && districtScenario !== scenario) return result("stale_scenario", metadata);
    if (scenario && scope === "parent") {
      const match = lookupScenarioDistrict(state, id, getQuickFillGeography(state, id, countryCode), metadata.ownerTag);
      if (match) {
        const context = { ...metadata, level: "scenario_district" };
        if (!match.district) return result(match.status, context);
        const district = match.district;
        const label = state.currentLanguage === "zh" && district.name_zh || district.name_en || district.id;
        return admitMembers(district.feature_ids, feature, id, { ...context, groupId: district.id, label });
      }
      // Preserve TNO's opt-out. Geographic levels remain an explicit user choice.
      if (scenario.toLowerCase() === "tno_1962") return result("scenario_level_unavailable", metadata);
    }
    const hierarchy = getQuickFillHierarchy(state);
    const geography = getQuickFillGeography(state, id, countryCode);
    const hierarchyIndex = getQuickFillHierarchyIndex(hierarchy);
    const country = hierarchyIndex.countries.get(geography);
    metadata.countryCode = geography;
    if ((scope === "parent" || scope === "level:parent") && hierarchyIndex.unavailableParentIds.has(id)) {
      if (scope === "parent" && getOriginalParcel(state, id)) return original();
      return result("no_parent_level", { ...metadata, countryFallback: false });
    }
    // Keep a direct district (such as divided South Jutland) ahead of a
    // wider statistical region. Both remain available as explicit choices.
    const defaultLevel = country?.levels.get("admin1")?.byFeature.has(id) ? "admin1" : country?.defaultLevel;
    const levelId = scope.startsWith("level:") ? scope.slice(6) : defaultLevel || "parent";
    // A split previously offered the tighter original footprint by default.
    // Keep that action, with the wider dated region available explicitly.
    if (scope === "parent" && levelId === "regional_series" && getOriginalParcel(state, id)) return original();
    const level = country?.levels.get(levelId);
    if (level) {
      const parentKey = country.levels.get("parent")?.byFeature.get(id);
      if (level.blockedParents.has(parentKey)) return result("incomplete_group", { ...metadata, level: levelId });
      if (levelId === "nuts2" && parentKey && level.unmapped.has(id) && !level.byFeature.has(id)) {
        return scope === "parent"
          ? resolveLevel(country.levels.get("parent"), id, feature, { ...metadata, level: "parent" })
          : result("unsupported_level", { ...metadata, level: levelId });
      }
      if (scope === "parent" && level.status === "complete" && !level.byFeature.has(id) && !level.unmapped.has(id)) {
        // Overlay parcels can retain an administrative parent outside the
        // default statistical level (e.g. Greek admin-1 and NUTS-3 layers).
        if (parentKey && levelId === "nuts2") {
          return resolveLevel(country.levels.get("parent"), id, feature, { ...metadata, level: "parent" });
        }
        if (!parentKey && getOriginalParcel(state, id)) return original();
      }
      return resolveLevel(level, id, feature, { ...metadata, level: levelId });
    }
    if (scope.startsWith("level:")) return result("unsupported_level", { ...metadata, level: levelId });
    if (country?.noParent) {
      if (getOriginalParcel(state, id)) return original();
      return result("no_parent_level", { ...metadata, countryFallback: country.countryFallback !== false });
    }
    if (hierarchy == null) return result("loading", metadata);

    // Legacy direct attributes remain supported, independently of border visibility.
    const direct = text(getAdmin1Group(feature));
    if (!direct) return getOriginalParcel(state, id) ? original() : result("missing_membership", metadata);
    const rawIds = reference.getGeographicCountryFeatureIds(countryCode);
    if (!rawIds.length) return result("loading", metadata);
    if (rawIds.some((candidate) => !state.landIndex?.has(candidate))) return result("loading", metadata);
    const members = rawIds.filter((candidate) => text(getAdmin1Group(state.landIndex.get(candidate))) === direct);
    return admitMembers(members, feature, id, { ...metadata, level: "admin1", groupId: `${countryCode}:${direct}`, label: direct });
  }

  return Object.freeze({ resolve, captureOriginalSeed });
}
