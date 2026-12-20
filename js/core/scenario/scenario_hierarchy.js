import { resolveFeatureRedirect } from "../feature_merge_migration.js";

// Hierarchy and manifest payloads are immutable snapshots. Cache by both inputs,
// so switching or rolling back a manifest never changes the global hierarchy.
const effectiveHierarchies = new WeakMap();
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const countryOf = (groupId) => groupId.split("_")[0];

function mergeHierarchy(base, override) {
  if (!Array.isArray(override.country_codes) || !override.country_codes.length
    || !override.country_codes.every((code) => typeof code === "string" && /^[A-Z]{2}$/.test(code))
    || !isRecord(override.groups) || !isRecord(override.labels)) return base;
  const countries = new Set(override.country_codes);
  const entries = Object.entries(override.groups);
  const seen = new Set();
  if (!entries.length || !entries.every(([id, children]) => {
    if (!countries.has(countryOf(id)) || !id.includes("_") || !Array.isArray(children) || !children.length) return false;
    return children.every((child) => {
      if (typeof child !== "string" || !child.trim() || child !== child.trim() || seen.has(child)) return false;
      seen.add(child);
      return true;
    });
  }) || [...countries].some((country) => !entries.some(([id]) => countryOf(id) === country))
    || !Object.entries(override.labels).every(([id, label]) =>
      Object.hasOwn(override.groups, id) && typeof label === "string" && !!label.trim())) return base;

  const keep = (entries) => entries.filter(([id]) => !countries.has(countryOf(id)));
  return {
    ...base,
    groups: Object.fromEntries([...keep(Object.entries(base.groups || {})), ...entries]),
    labels: Object.fromEntries([...keep(Object.entries(base.labels || {})), ...Object.entries(override.labels)]),
  };
}

// Member ID -> merged ID of a scenario's feature merges, or null when the record is invalid.
const mergeTargets = new WeakMap();
function featureMergeTargets(merges) {
  if (!isRecord(merges)) return null;
  if (mergeTargets.has(merges)) return mergeTargets.get(merges);
  let target = new Map();
  for (const [mergedId, members] of Object.entries(merges)) {
    if (!mergedId || !Array.isArray(members) || members.length < 2
      || !members.every((member) => typeof member === "string" && member && !target.has(member))) {
      target = null;
      break;
    }
    members.forEach((member) => target.set(member, mergedId));
  }
  mergeTargets.set(merges, target);
  return target;
}

// Shared feature-ID lists (historical display presets, the vanilla releasable
// catalog) keep the members of scenario-scoped merges. A merged feature joins a
// list only when the list names all of its members; a list that names only some
// drops them and reports the merged ID in `partial`, so a list never grows.
export function projectScenarioFeatureIds(ids, override) {
  const list = (Array.isArray(ids) ? ids : []).map(id => resolveFeatureRedirect(id, override?.feature_redirects));
  const target = featureMergeTargets(override?.feature_merges);
  const present = new Set(list);
  const projected = new Set();
  const partial = new Map();
  for (const id of list) {
    const mergedId = target?.get(id);
    if (!mergedId) {
      projected.add(id);
    } else if (override.feature_merges[mergedId].every((member) => present.has(member))) {
      projected.add(mergedId);
    } else if (!partial.has(mergedId)) {
      partial.set(mergedId, override.feature_merges[mergedId].filter((member) => !present.has(member)));
    }
  }
  return { ids: [...new Set([...projected].flatMap((id) => override?.feature_splits?.[id] || [id]))],
    partial: [...partial].map(([mergedId, missing]) => ({ mergedId, missing })) };
}

// The inverse for set arithmetic in member IDs: merged IDs of the projected
// hierarchy become their members again.
export function expandScenarioFeatureIds(ids, override) {
  const merges = featureMergeTargets(override?.feature_merges) ? override.feature_merges : {};
  const list = (Array.isArray(ids) ? ids : []).map(id => resolveFeatureRedirect(id, override?.feature_redirects));
  const present = new Set(list);
  // A re-split child is listed by its own parent and by the outermost parent; the
  // outermost one lists the most leaves and wins when all of them are present.
  const parents = new Map();
  Object.entries(override?.feature_splits || {})
    .filter(([, children]) => children.every((child) => present.has(child)))
    .sort(([, a], [, b]) => a.length - b.length)
    .forEach(([parent, children]) => children.forEach((child) => parents.set(child, parent)));
  return [...new Set(list.flatMap((id) => {
    const parent = parents.get(id) || id;
    return Object.hasOwn(merges, parent) ? merges[parent] : [parent];
  }))];
}

// Scenario-scoped political feature merges ({mergedId: memberIds}) replace their
// members in every group and quick-fill level. The shared hierarchy keeps the
// members for scenarios where they stay separate.
function projectFeatureMerges(base, merges, splits, redirects) {
  const target = featureMergeTargets(merges);
  if (!target && !splits && !isRecord(redirects)) return base;
  const projectId = id => {
    const merged = target?.get(id) ?? id;
    return splits?.[merged] || [merged];
  };
  // A final ID already recorded in another group is stronger evidence than
  // a retired alias. Resolve it within the same hierarchy level only.
  const sources = isRecord(redirects) ? Object.keys(redirects) : [];
  const hasRedirects = sources.length > 0;
  const redirectedMembers = new Set(sources.flatMap(id => projectId(resolveFeatureRedirect(id, redirects))));
  const retainedMembers = lists => {
    if (!hasRedirects) return null;
    const retained = new Set();
    for (const ids of lists) {
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (resolveFeatureRedirect(id, redirects) !== id) continue;
        const merged = target?.get(id) ?? id;
        if (splits?.[merged]) {
          for (const child of splits[merged]) if (redirectedMembers.has(child)) retained.add(child);
        } else if (redirectedMembers.has(merged)) retained.add(merged);
      }
    }
    return retained;
  };
  const project = (ids, retained) => Array.isArray(ids) ? [...new Set(ids.flatMap(id => {
    if (!hasRedirects) return projectId(id);
    const redirected = resolveFeatureRedirect(id, redirects);
    const members = projectId(redirected);
    return redirected === id ? members : members.filter(member => !retained.has(member));
  }))] : ids;
  const mapValues = (record, fn) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fn(value)]));
  const projectLevel = (level) => {
    if (!isRecord(level)) return level;
    const groups = isRecord(level.groups) ? level.groups : {};
    const retained = retainedMembers(Object.values(groups).map(group => group?.feature_ids));
    return {
      ...level,
      ...(Array.isArray(level.unmapped_feature_ids) ? { unmapped_feature_ids: project(level.unmapped_feature_ids, retained) } : {}),
      ...(isRecord(level.groups) ? { groups: mapValues(groups, group =>
        isRecord(group) ? { ...group, feature_ids: project(group.feature_ids, retained) } : group) } : {}),
    };
  };
  const countries = base.quick_fill?.countries;
  const groups = base.groups || {};
  const retained = retainedMembers(Object.values(groups));
  return {
    ...base,
    groups: mapValues(groups, ids => project(ids, retained)),
    ...(isRecord(countries) ? { quick_fill: { ...base.quick_fill, countries: mapValues(countries, (spec) =>
      isRecord(spec?.levels) ? { ...spec, levels: mapValues(spec.levels, projectLevel) } : spec) } } : {}),
  };
}

function applyOverride(base, override) {
  // A country snapshot that is absent or invalid leaves the projected hierarchy as is.
  return projectFeatureMerges(mergeHierarchy(base, override), override.feature_merges, override.feature_splits, override.feature_redirects);
}

// Reviewed supplements refer to final, present parcel IDs in each scope.
// Apply them only after the scenario's feature merge/split projection.
const supplementedHierarchies = new WeakMap();
function applyScopeGroups(base, scope) {
  const supplement = base?.quick_fill?.scope_groups?.[scope];
  if (!isRecord(supplement)) return base;
  let cached = supplementedHierarchies.get(base);
  if (!cached) supplementedHierarchies.set(base, cached = new Map());
  if (cached.has(scope)) return cached.get(scope);
  const removals = new Set(supplement.remove_ids || []);
  const filter = (ids) => Array.isArray(ids) && ids.some(id => removals.has(id))
    ? ids.filter(id => !removals.has(id)) : ids;
  const groups = Object.fromEntries(Object.entries(base.groups || {}).map(([key, ids]) => [key, filter(ids)]));
  const labels = { ...base.labels };
  const labelsZh = { ...base.labels_zh };
  const countries = {};
  const augmentedCountries = new Set();
  for (const [key, record] of Object.entries(supplement.groups || {})) {
    groups[key] = [...new Set([...(groups[key] || []), ...record.feature_ids])];
    if (record.label) labels[key] = record.label;
    if (record.label_zh) labelsZh[key] = record.label_zh;
    augmentedCountries.add(countryOf(key));
  }
  for (const [code, spec] of Object.entries(base.quick_fill.countries || {})) {
    const levels = {};
    for (const [levelId, level] of Object.entries(spec.levels || {})) {
      levels[levelId] = { ...level };
      if (level.unmapped_feature_ids) levels[levelId].unmapped_feature_ids = filter(level.unmapped_feature_ids);
      if (level.groups) levels[levelId].groups = Object.fromEntries(Object.entries(level.groups)
        .map(([id, group]) => [id, { ...group, ...(group.feature_ids ? { feature_ids: filter(group.feature_ids) } : {}) }]));
    }
    countries[code] = { ...spec, levels };
  }
  for (const [code, levelRecords] of Object.entries(supplement.levels || {})) {
    const country = countries[code] ||= { default_level: Object.keys(levelRecords)[0], levels: {} };
    country.default_level ||= Object.keys(levelRecords)[0];
    for (const [levelId, additions] of Object.entries(levelRecords)) {
      const level = country.levels[levelId] ||= { label: levelId, groups: {} };
      if (additions.label) level.label = additions.label;
      if (additions.label_zh) level.label_zh = additions.label_zh;
      if (additions.alias) level.alias = additions.alias;
      level.groups ||= {};
      for (const [key, record] of Object.entries(additions.groups || {})) {
        const old = level.groups[key] || {};
        level.groups[key] = { ...old, ...record,
          feature_ids: [...new Set([...(old.feature_ids || []), ...record.feature_ids])] };
      }
    }
    augmentedCountries.add(code);
  }
  for (const code of augmentedCountries) {
    if (countries[code]?.parent_available === false) countries[code].parent_available = true;
  }
  for (const code of supplement.no_parent_codes || []) {
    countries[code] = { ...countries[code], parent_available: false, country_fallback: false,
      reason: "no_reviewed_upper_geographic_region", levels: {} };
  }
  const result = { ...base, groups, labels, labels_zh: labelsZh,
    quick_fill: { ...base.quick_fill, countries, no_parent_feature_ids: supplement.no_parent_feature_ids || [] } };
  cached.set(scope, result);
  return result;
}

export function getEffectiveScenarioHierarchy(runtimeState) {
  const base = runtimeState?.hierarchyData;
  const override = runtimeState?.activeScenarioManifest?.hierarchy_overrides;
  return applyScopeGroups(getEffectiveScenarioHierarchyFromInputs(base, override), runtimeState?.activeScenarioId || "base");
}

export function getEffectiveScenarioHierarchyFromInputs(base, override) {
  if (!isRecord(base) || !isRecord(override)) return base;
  let byOverride = effectiveHierarchies.get(base);
  if (!byOverride) {
    byOverride = new WeakMap();
    effectiveHierarchies.set(base, byOverride);
  }
  if (!byOverride.has(override)) byOverride.set(override, applyOverride(base, override));
  return byOverride.get(override);
}

// A scenario country often holds only part of its geographic country (RKM is a
// corner of RU). Its inspector lists only groups it owns parcels in, each cut
// down to those parcels, so a group action never paints a neighbour's land.
export function clipHierarchyGroupsToOwner(groups, ownerCode, getOwnerCode) {
  const list = Array.isArray(groups) ? groups : [];
  const target = String(ownerCode || "").trim();
  if (!target || typeof getOwnerCode !== "function") return list;
  return list
    .map((group) => ({
      ...group,
      children: (Array.isArray(group?.children) ? group.children : []).filter((id) => getOwnerCode(id) === target),
    }))
    .filter((group) => group.children.length > 0);
}
