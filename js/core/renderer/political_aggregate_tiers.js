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

// Different sources also cover the same island or port under unrelated
// codes. Retain the backing layer when a partial bundle lacks *any* of the
// replacement polygons. Do not hide neighbouring Zhuhai for Macao or treat
// outlying islands as part of the Taiwan main-island coverage.
const alternateCoverages = [
  {
    backing: [
      "14733597733322", "16822718993810", "20799087712877", "26406952133326", "33335326571793",
      "34485301798783", "48164327857967", "48545263880555", "49621178916950", "5478772681433",
      "61074449125496", "65862674662541", "68411434909480", "68988219011029", "74677024847014",
      "81990157756951", "82922987483495", "85927339818688", "87279583116216", "90651431132420",
    ].map(suffix => `CN_CITY_17275852B${suffix}`),
    detail: [1156, 1158, 1160, 1161, 1162, 1163, 1164, 1165, 1166, 1167, 1168, 1169,
      1170, 1171, 1172, 1173, 1174, 1176, 1177].map(n => `TWN-${n}`),
  },
  {
    backing: ["CN_CITY_17275852B66204891178522"],
    detail: Array.from({ length: 18 }, (_, n) => `HK_ADM1_HKG-${5153 + n}`),
  },
  // These are separate from the mainland detail sets above. A partial
  // bundle can contain either island even before its mainland is present.
  { backing: ["CN_CITY_17275852B81539652141986"], detail: ["TWN-3415"] },
  { backing: ["FI200"], detail: ["AX"] },
];
const alternateBackingIds = new Set(alternateCoverages.flatMap(({ backing }) => backing));
const alternateIds = new Set(alternateCoverages.flatMap(({ backing, detail }) => [...backing, ...detail]));

export function mayBePoliticalAggregate(feature, id) {
  return alternateBackingIds.has(id) || (Boolean(feature?.properties?.detail_tier)
    && !!INTERACTIVE_AGGREGATE_TIER_FILTERS[getCountryCode(feature)]?.has(getDetailTier(feature).toLowerCase()));
}

// Collect while iterating an existing source, including sliced preparation.
// An aggregate remains editable if it is the only available resolution.
export function createAggregateTierFilter({
  tiers = INTERACTIVE_AGGREGATE_TIER_FILTERS, countryOf = getCountryCode,
  tierOf = getDetailTier, idOf = getFeatureId,
} = {}) {
  const details = new Set();
  const candidates = [];
  const present = new Set();
  function add(feature) {
    const id = idOf(feature);
    if (alternateIds.has(id)) present.add(id);
    const code = countryOf(feature);
    const blocked = tiers[code];
    if (!blocked?.size) return;
    if (blocked.has(tierOf(feature).toLowerCase())) {
      if (id && !standaloneIds.has(id)) candidates.push([code, id]);
    } else if (feature.properties?.__source === "detail") {
      details.add(code);
    }
  }
  function finish() {
    const ids = new Set();
    for (const [code, id] of candidates) if (details.has(code)) ids.add(id);
    for (const { detail, backing } of alternateCoverages) {
      if (detail.every(id => present.has(id))) {
        for (const id of backing) if (present.has(id)) ids.add(id);
      }
    }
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
