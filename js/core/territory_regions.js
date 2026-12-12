import { getGroupDisplayLabel } from "./country_group_provider.js";
import { getCountryCode } from "./feature_identity.js";
import { t } from "./i18n.js";
import { getMapDataBoundary } from "./map_data_boundary.js";
import { getQuickFillHierarchyIndex } from "./quick_fill_hierarchy.js";
import { normalizeScenarioDistrictGroupsPayload } from "./scenario/scenario_districts.js";
import { getEffectiveScenarioHierarchy } from "./scenario/scenario_hierarchy.js";
import { state } from "./state.js";
import { canEditTerritory, getTerritoryIds, getTerritoryOwner, lookupFeature } from "./territory_edit.js";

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
  const owner = getTerritoryOwner(id, feature);
  if (!owner) return [];
  const origin = reference.getFeatureOrigin(feature);
  const geo = origin.geographicCountryCode || getCountryCode(feature);
  const tag = origin.scenarioGroupCode || owner;
  const baseline = state.activeScenarioId ? reference.getScenarioGroupFeatureIds(owner)
    : reference.getGeographicCountryFeatureIds(owner);
  const regions = [];
  const eligible = (member, item) => item && getTerritoryOwner(member, item) === owner && canEditTerritory(member, item);
  function add(key, label, labelZh, members) {
    const name = getGroupDisplayLabel({ label, labelZh }, state.currentLanguage, t)?.trim();
    if (!name || placeholder.test(name)) return;
    const selected = new Set();
    for (const member of members) {
      const item = lookupFeature(member, entries);
      // Globe entries already describe the visible layers. In the editor a
      // missing baseline member can instead mean geometry is still loading.
      if (!entries && !item && reference.getScenarioGroupCode(member) === owner) return;
      if (eligible(member, item)) selected.add(member);
    }
    if (selected.size < 2 || !selected.has(id)) return;
    if (regions.some(region => region.ids.length === selected.size && region.ids.every(member => selected.has(member)))) return;
    // Usually the first few members suffice. Avoid enumerating the entire
    // globe just to tell whether this would repeat Select whole country.
    const outside = member => !selected.has(member) && eligible(member, lookupFeature(member, entries));
    const countryIds = baseline.length ? baseline : getTerritoryIds(owner, { entries });
    if (!countryIds.some(outside) && !Object.keys(state.visualOverrides || {}).some(outside)) return;
    regions.push({ key, name, ids: [...selected] });
  }

  const district = districtFor(id, tag, geo);
  if (district) add(`district:${tag}:${district.id}`, district.name_en || district.name_zh, district.name_zh, district.feature_ids);
  const hierarchy = getEffectiveScenarioHierarchy(state);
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
    add(`geographic:${geo}:${levelId}:${group.id}`, label, hierarchy.labels_zh?.[group.id], group.members);
  }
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
