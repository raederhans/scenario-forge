import { getGroupDisplayLabel } from "./country_group_provider.js";
import { getPoliticalAggregateIds } from "./renderer/political_aggregate_tiers.js";
import { isShellFragment } from "./effective_country_membership.js";
import { getCountryCode } from "./feature_identity.js";
import { t } from "./i18n.js";
import { getQuickFillGroupLabel } from "./quick_fill_labels.js";
import { getMapDataBoundary } from "./map_data_boundary.js";
import { getOriginalParcel, getQuickFillGeography, getQuickFillHierarchy, getQuickFillHierarchyIndex } from "./quick_fill_hierarchy.js";
import { normalizeScenarioDistrictGroupsPayload } from "./scenario/scenario_districts.js";
import { state } from "./state.js";
import { canEditTerritory, getTerritoryIds, getTerritoryOwner, isNonSelectableEntry, lookupFeature } from "./territory_edit.js";

const { reference } = getMapDataBoundary(state);
const placeholder = /^(?:unknown|unassigned|unmapped|other|none|null|n\/a|[-?]+|未分配|未归属|未知|其他|未命名)$/i;

function districtFor(id, tag, geo) {
  if (!state.activeScenarioId || state.mapSemanticMode === "blank" || !state.scenarioDistrictGroupsData) return null;
  const payload = normalizeScenarioDistrictGroupsPayload(state.scenarioDistrictGroupsData);
  if (payload.scenario_id && payload.scenario_id !== state.activeScenarioId) return null;
  const record = payload.tags[tag] || payload.legacy_countries[geo];
  if (!record) return null;
  const districts = Object.values(record.districts);
  const district = districts.find(item => item.feature_ids.includes(id));
  if (!district) return null;
  const members = new Set(district.feature_ids);
  if (districts.some(other => other !== district && other.feature_ids.some(member => members.has(member)))) return null;
  return district;
}

// A district follows its original scenario geometry after a transfer, but the
// selection must stop at today's border. Never infer a group from the viewport.
export function getTerritoryRegions(id, { entries } = {}) {
  const feature = lookupFeature(id, entries);
  if (!canEditTerritory(id, feature)) return [];
  const aggregates = getPoliticalAggregateIds(state.landDataFull?.features);
  if (aggregates.has(id)) return [];
  const owner = getTerritoryOwner(id, feature);
  // A blank canvas has no original owner. Only group unpainted members
  // together; two arbitrary override colours do not constitute a country.
  const unpainted = !owner && state.mapSemanticMode === "blank" && !state.visualOverrides?.[id];
  if (!owner && !unpainted) return [];
  const origin = reference.getFeatureOrigin(feature);
  const geo = getQuickFillGeography(state, id, origin.geographicCountryCode || getCountryCode(feature));
  const tag = origin.scenarioGroupCode || owner;
  const baseline = state.activeScenarioId ? reference.getScenarioGroupFeatureIds(owner)
    : reference.getGeographicCountryFeatureIds(owner);
  const regions = [];
  const eligible = (member, item) => item && (!unpainted || !state.visualOverrides?.[member])
    && getTerritoryOwner(member, item) === owner && canEditTerritory(member, item);
  function add(key, label, labelZh, members, level) {
    const name = getGroupDisplayLabel({ label, labelZh }, state.currentLanguage, t)?.trim();
    if (!name || placeholder.test(name)) return;
    const selected = new Set();
    for (const member of members) {
      if (aggregates.has(member) || isShellFragment(member)) continue;
      const item = lookupFeature(member, entries);
      if (!item) {
        if (isNonSelectableEntry(member, entries)) continue;
        const full = entries && lookupFeature(member);
        if (full && !canEditTerritory(member, full)) continue;
        // A missing same-owner parcel must not silently shorten a selection.
        if (state.activeScenarioId && state.mapSemanticMode !== "blank" && !reference.hasScenarioFeature(member)) continue;
        if (unpainted && state.visualOverrides?.[member]) continue;
        if (getTerritoryOwner(member, full || undefined) === owner) return;
        continue;
      }
      if (eligible(member, item)) selected.add(member);
    }
    if (selected.size < 2 || !selected.has(id)) return;
    if (regions.some(region => region.ids.length === selected.size && region.ids.every(member => selected.has(member)))) return;
    // Usually the first few members suffice. Avoid enumerating the entire
    // globe just to tell whether this would repeat Select whole country.
    const outside = member => !selected.has(member) && eligible(member, lookupFeature(member, entries));
    const countryIds = baseline.length ? baseline : getTerritoryIds(owner, { entries });
    if (!unpainted && !countryIds.some(outside) && !Object.keys(state.visualOverrides || {}).some(outside)) return;
    const ids = [...selected];
    regions.push({ key, name: getQuickFillGroupLabel(level, name, ids, member => lookupFeature(member, entries), state.currentLanguage), ids });
  }

  const district = districtFor(id, tag, geo);
  if (district) add(`district:${tag}:${district.id}`, district.name_en || district.name_zh, district.name_zh, district.feature_ids);
  const hierarchy = getQuickFillHierarchy(state);
  const country = getQuickFillHierarchyIndex(hierarchy).countries.get(geo);
  const parent = country?.levels.get("parent");
  const parentId = parent?.byFeature.get(id);
  for (const [levelId, level] of country?.levels || []) {
    // A named alias for parent has exactly the same membership and conflicts.
    if (level !== parent && level.groups === parent?.groups) continue;
    if (level === parent && country.noParent) continue;
    if (level.blockedParents.has(parentId) || level.unmapped.has(id)) continue;
    const group = level.groups.get(level.byFeature.get(id));
    if (!group?.complete || group.members.some(member => level.conflicts.has(member))) continue;
    const label = group.label === group.id ? group.id.replace(geo + "_", "").replaceAll("_", " ") : group.label;
    add(`geographic:${geo}:${levelId}:${group.id}`, label, group.labelZh, group.members, levelId);
  }
  const original = getOriginalParcel(state, id);
  if (original) add(`original:${original.id}`, t("Original parcel", "ui"), "", original.members);
  const admin = String(feature.properties?.admin1_group || "").trim();
  if (geo && admin && !placeholder.test(admin) && !parentId && !country?.noParent) {
    const candidates = baseline.length ? [...baseline, ...Object.keys(state.visualOverrides || {})]
      : getTerritoryIds(owner, { entries });
    const members = candidates.filter(member => {
      const item = lookupFeature(member, entries);
      return item && String(item.properties?.admin1_group || "").trim() === admin && getCountryCode(item) === geo;
    }).sort();
    add(`admin1:${geo}:${admin}`, admin, "", members);
  }
  return regions.sort((a, b) => Number(b.key.startsWith("district:")) - Number(a.key.startsWith("district:"))
    || a.ids.length - b.ids.length);
}
