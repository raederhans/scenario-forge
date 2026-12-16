import { getCountryCode, getFeatureId } from "../feature_identity.js";

export const INTERACTIVE_AGGREGATE_TIER_FILTERS = {
  GB: new Set(["nuts1_basic"]),
  GR: new Set(["adm1_basic"]),
};

export function getDetailTier(entity) {
  return String(entity?.properties?.detail_tier ?? "").trim();
}

// Mount Athos has no counterpart in the fine Greek coverage. It should
// neither disappear nor count as evidence that the fine layer is loaded.
const standaloneIds = new Set(["GR_ADM1_GRC-2992"]);

// Collect while iterating an existing source, including sliced preparation.
// An aggregate remains editable if it is the only available resolution.
export function createAggregateTierFilter({
  tiers = INTERACTIVE_AGGREGATE_TIER_FILTERS, countryOf = getCountryCode,
  tierOf = getDetailTier, idOf = getFeatureId,
} = {}) {
  const details = new Set();
  const candidates = [];
  function add(feature) {
    const code = countryOf(feature);
    const blocked = tiers[code];
    if (!blocked?.size) return;
    if (blocked.has(tierOf(feature).toLowerCase())) {
      const id = idOf(feature);
      if (id && !standaloneIds.has(id)) candidates.push([code, id]);
    } else if (feature.properties?.__source === "detail") {
      details.add(code);
    }
  }
  function finish() {
    const ids = new Set();
    for (const [code, id] of candidates) if (details.has(code)) ids.add(id);
    return ids;
  }
  return { add, finish };
}

const bySource = new WeakMap();
const defaultEligible = feature => feature?.properties?.interactive !== false
  && feature?.properties?.scenario_helper_kind !== "shell_fallback";

// Callers publish new arrays for new geometry. Use the complete navigation
// source here, not the currently visible subset of a zoomed-in country.
export function getPoliticalAggregateIds(features) {
  if (!features?.length) return new Set();
  const cached = bySource.get(features);
  if (cached?.length === features.length) return cached.ids;
  const filter = createAggregateTierFilter();
  for (const feature of features) {
    if (defaultEligible(feature)) filter.add(feature);
  }
  const ids = filter.finish();
  bySource.set(features, { ids, length: features.length });
  return ids;
}
