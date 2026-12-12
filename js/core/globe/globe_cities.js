import { yieldToBackground } from "../background_yield.js";
import { normalizeCityLayerStyleConfig } from "../state_defaults.js";
import { stableSortCityEntries } from "../renderer/urban_city_policy.js";
import {
  compareCityRevealEntries, getCityCanonicalId, getCityEffectiveMinZoom, getCityInterpolatedMarkerBudget,
  getCityInterpolatedMarkerQuota, getCityLabelBudget, getCityLabelMinZoom, getCityMarkerDensityMultiplier,
  getCityMarkerSizePx, getCityRevealBucket, getCityRevealPhase, getCitySettlementRank,
  getCitySettlementRankWeight, getCitySortWeight, getCityTier, getCityTierWeight,
  isCityLabelEligibleForPhase, isCityScenarioTagExcludedFromReveal,
} from "../renderer/city_reveal_policy.js";
import { GLOBE_MAX_ZOOM, GLOBE_MIN_ZOOM } from "./globe_camera.js";

const phases = [];
for (let scale = GLOBE_MIN_ZOOM; scale <= GLOBE_MAX_ZOOM;) {
  const phase = getCityRevealPhase(scale);
  phases.push(phase);
  scale = phase.maxScale;
}
const fontOffsets = { metropolis: 1, large: 0, medium: -.5, small: -1, town: -1.5 };
const lastPhase = phases.at(-1).id;

export function getGlobeCityBudgets(zoom, config = {}) {
  return {
    markers: getCityInterpolatedMarkerBudget(zoom, getCityMarkerDensityMultiplier(config)),
    labels: config.showLabels === false || zoom < config.labelMinZoom ? 0
      : getCityLabelBudget(getCityRevealPhase(zoom), config, zoom),
  };
}

export function getGlobeCityQuota(city, zoom, config = {}) {
  return getCityInterpolatedMarkerQuota(city, zoom, getCityMarkerDensityMultiplier(config));
}

// The editor adapts both strokes and text to the host's fill. Cities sharing
// the same background can reuse that calculation within this one snapshot.
function getPaint(state, runtime, config, cache, entry) {
  const props = entry.feature.properties;
  const host = props.__city_host_feature_id || props.host_feature_id;
  const background = host && state.landIndex?.has(host)
    ? state.colors?.[host] || host
    : props.__city_scenario_tag || props.__city_country_code || props.country_code || props.cntr_code || "";
  const key = (entry.isCapital ? "capital:" : "city:") + background;
  if (!cache.has(key)) {
    const { tokens } = runtime.getCityMarkerRenderStyle(entry, config);
    const label = runtime.getCityLabelRenderStyle(entry, config);
    cache.set(key, {
      color: entry.isCapital ? tokens.capitalAccent : tokens.fillMid,
      stroke: entry.isCapital ? tokens.rimDark : tokens.stroke,
      fill: tokens.fillMid,
      labelColor: label.fillStyle,
      labelStroke: label.strokeStyle,
    });
  }
  return cache.get(key);
}

// Use geographic candidates before any planar viewport culling. Screen
// collisions and quotas are resolved only after rotating to the visible side.
export async function collectGlobeCities(state, { labelsRuntime } = {}, { signal } = {}) {
  signal?.throwIfAborted();
  if (!state.showCityPoints || !labelsRuntime) return [];
  const config = normalizeCityLayerStyleConfig(state.styleConfig?.cityPoints);
  if (!config.opacity) return [];
  if (!state.worldCitiesData || (config.showLabels && !state.baseCityLocalizationReady)) {
    await state.ensureBaseCityDataFn?.({ reason: "globe-preview", renderNow: false, includeLocalization: config.showLabels });
    signal?.throwIfAborted();
  }
  const policy = labelsRuntime.getUrbanCityPolicyOwner();
  const prepared = await policy.prepareEffectiveCityCollection(undefined, { signal });
  signal?.throwIfAborted();
  const collection = prepared?.collection;
  if (!collection?.features?.length) return [];
  const profiles = policy.getCityCountryProfileIndex(collection);
  const minRank = getCitySettlementRankWeight(config.minSettlementRank);
  const entries = [];
  const paintCache = new Map();
  let slice = performance.now();
  for (const feature of collection.features) {
    if (performance.now() - slice >= 6) {
      await yieldToBackground();
      signal?.throwIfAborted();
      slice = performance.now();
    }
    const cityId = getCityCanonicalId(feature);
    if (!cityId || state.cityNameOverrides?.[cityId]?.hidden) continue;
    const countryKey = policy.getCityCountryGroupKey(feature);
    const profile = profiles.get(countryKey);
    if (!profile || isCityScenarioTagExcludedFromReveal(profile.scenarioTag)) continue;
    const isCapital = !!feature.properties.__city_is_capital;
    const settlementRank = getCitySettlementRank(feature, state.activeScenarioId);
    if (!isCapital && getCitySettlementRankWeight(settlementRank) < minRank) continue;
    const coordinates = labelsRuntime.getCityGeoCoordinates(feature);
    if (!coordinates || !coordinates.every(Number.isFinite)) continue;
    const entry = {
      feature, cityId, isCapital, settlementRank, countryKey,
      countryTier: profile.countryTier, countryTierRank: profile.countryTierRank,
      countryClassRank: profile.countryClassRank, countryClassWeightBias: profile.classWeightBias,
      isPriorityCountry: profile.isPriorityCountry,
      cityTier: getCityTier(feature), cityTierWeight: getCityTierWeight(feature),
      sortWeight: getCitySortWeight(feature), population: feature.properties.__city_population,
      minZoom: getCityEffectiveMinZoom(feature),
    };
    const first = phases.find(phase => Number.isFinite(getCityRevealBucket(entry, phase.id)));
    if (!first) continue;
    const minZoom = Math.max(first.minScale, isCapital ? GLOBE_MIN_ZOOM : entry.minZoom);
    if (minZoom > GLOBE_MAX_ZOOM) continue;
    const firstLabel = config.showLabels && phases.find(phase => isCityLabelEligibleForPhase(entry, phase.id));
    // A suppressed star reverts to its ordinary marker without losing the
    // underlying settlement. This follows the two passes of the flat editor.
    const capital = labelsRuntime.getCityVisualCapitalState(entry, config);
    const visual = capital === isCapital ? entry : { ...entry, isCapital: capital };
    const labelMinZoom = firstLabel ? Math.max(minZoom, firstLabel.minScale, getCityLabelMinZoom(visual, config)) : Infinity;
    const name = labelsRuntime.getCityDisplayLabel(feature);
    entry.revealBucket = getCityRevealBucket(entry, lastPhase);
    entry.point = {
      id: cityId, coordinates, countryKey, countryTier: profile.countryTier,
      name, label: labelMinZoom <= GLOBE_MAX_ZOOM ? name : "",
      minZoom, labelMinZoom, capital, rank: settlementRank, opacity: config.opacity,
      radius: Math.max(1.5, getCityMarkerSizePx(visual, config) / 2),
      labelSize: Math.min(23, Math.max(7, config.labelSize + (capital ? 1 : fontOffsets[settlementRank]))),
      ...getPaint(state, labelsRuntime, config, paintCache, visual),
    };
    entries.push(entry);
  }
  signal?.throwIfAborted();
  const sort = stableSortCityEntries(entries, (a, b) => compareCityRevealEntries(a, b, lastPhase));
  let step = sort.next();
  while (!step.done) {
    for (let i = 0; i < 512 && !step.done; i++) step = sort.next();
    if (performance.now() - slice >= 6) {
      await yieldToBackground();
      signal?.throwIfAborted();
      slice = performance.now();
    }
  }
  return step.value.map(({ point }, index) => {
    point.priority = entries.length - index;
    return point;
  });
}
