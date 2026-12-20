import { resolveFeatureRedirect } from "../feature_merge_migration.js";
import { state as runtimeState } from "../state.js";
import {
  buildCityLocalizationPatch,
  normalizeCityText,
} from "../data_loader.js";
import { applyScenarioChunkCityExternalEffectState } from "../state/actions/scenario_presentation_actions.js";
import { copyLocalizationEntries, prepareLocalizationCandidate, isCityRevisionFromLocalizationPublication, freezeAliasRegistrySnapshot, isImmutableAliasRegistrySnapshot } from "../state/content_state.js";
const state = runtimeState;

function getScenarioOverrideLocaleEntry(overrideEntry) {
  const displayName = overrideEntry?.display_name && typeof overrideEntry.display_name === "object"
    ? overrideEntry.display_name
    : {};
  const en = normalizeCityText(displayName.en || overrideEntry?.name_en || overrideEntry?.name || "");
  const zh = normalizeCityText(displayName.zh || overrideEntry?.name_zh || "");
  if (!en && !zh) return null;
  const localeEntry = {};
  if (en) {
    localeEntry.en = en;
  }
  if (zh) {
    localeEntry.zh = zh;
  }
  return Object.keys(localeEntry).length ? localeEntry : null;
}

function* buildScenarioOverrideSourceCityIndex(overrideEntries, target) {
  const matches = new Map();
  for (const entry of overrideEntries) {
    const cityId = normalizeCityText(entry?.city_id);
    const stableKey = normalizeCityText(entry?.stable_key);
    if (cityId) matches.set(cityId, null);
    if (stableKey) matches.set(stableKey, null);
  }
  let remaining = matches.size;
  const features = Array.isArray(target.worldCitiesData?.features) ? target.worldCitiesData.features : [];
  for (let index = 0; index < features.length && remaining > 0; index += 1) {
    yield;
    const feature = features[index];
    const props = feature?.properties || {};
    const cityId = normalizeCityText(props.__city_id || props.id || feature?.id);
    const stableKey = normalizeCityText(props.__city_stable_key || props.stable_key);
    if (matches.has(cityId) && !matches.get(cityId)) {
      matches.set(cityId, { feature, index });
      remaining -= 1;
    }
    if (matches.has(stableKey) && !matches.get(stableKey)) {
      matches.set(stableKey, { feature, index });
      remaining -= 1;
    }
  }
  return matches;
}

function getScenarioOverrideSourceCityFeature(overrideEntry, sourceCityIndex) {
  const byId = sourceCityIndex.get(normalizeCityText(overrideEntry?.city_id));
  const byAlias = sourceCityIndex.get(normalizeCityText(overrideEntry?.stable_key));
  // Either key can match first in source order, including an alias before an ID.
  if (byId && (!byAlias || byId.index <= byAlias.index)) return byId.feature;
  return byAlias?.feature || null;
}

function getFeaturePointCoordinates(feature) {
  const geometry = feature?.geometry;
  if (!geometry) return null;
  if (geometry.type === "Point" && Array.isArray(geometry.coordinates) && geometry.coordinates.length >= 2) {
    return geometry.coordinates;
  }
  if (geometry.type === "MultiPoint" && Array.isArray(geometry.coordinates) && geometry.coordinates[0]?.length >= 2) {
    return geometry.coordinates[0];
  }
  return null;
}

function getAngularDistanceDegrees(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length < 2 || right.length < 2) {
    return Number.POSITIVE_INFINITY;
  }
  const avgLatRad = (((Number(left[1]) || 0) + ((Number(right[1]) || 0))) * 0.5) * (Math.PI / 180);
  const dx = ((Number(left[0]) || 0) - (Number(right[0]) || 0)) * Math.cos(avgLatRad);
  const dy = (Number(left[1]) || 0) - (Number(right[1]) || 0);
  return Math.hypot(dx, dy);
}

function* resolveScenarioGeoFeatureIdForCityFeature(cityFeature, target, centroidCache) {
  const props = cityFeature?.properties || {};
  // This supplemental polygon layer contains Russian cities only. A global
  // capital must never acquire a Russian host through a spatial fallback.
  const countryCode = normalizeCityText(props.__city_country_code || props.country_code).toUpperCase();
  if (countryCode !== "RU") return "";
  const point = getFeaturePointCoordinates(cityFeature);
  const overrideFeatures = Array.isArray(target.ruCityOverrides?.features) ? target.ruCityOverrides.features : [];
  if (!point || !overrideFeatures.length) return "";

  const geoContains = globalThis.d3?.geoContains;
  const geoCentroid = globalThis.d3?.geoCentroid;
  let nearestId = "";
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const feature of overrideFeatures) {
    yield;
    const featureId = normalizeCityText(feature?.properties?.id || feature?.id);
    if (!featureId || !feature?.geometry) continue;
    try {
      if (typeof geoCentroid !== "function") continue;
      let centroid = centroidCache.get(feature);
      if (!centroidCache.has(feature)) {
        centroid = geoCentroid(feature);
        centroidCache.set(feature, centroid);
      }
      const distance = getAngularDistanceDegrees(point, centroid);
      // Reversed spherical rings can contain almost the entire world. Require
      // the same local proximity used by the fallback before trusting contains.
      if (distance <= 1.5 && typeof geoContains === "function" && geoContains(feature, point)) {
        return featureId;
      }
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestId = featureId;
      }
    } catch (_error) {
      // Ignore centroid failures for malformed features.
    }
  }

  return nearestDistance <= 1.5 ? nearestId : "";
}

function* prepareScenarioCityNameSyncPatch({ baseGeoLocales = {}, scenarioGeoPatch = {} } = {}, target = runtimeState) {
  const geo = {};
  const conflicts = [];
  let preservedExplicitPatchCount = 0;
  const overrideEntries = Object.values(target.scenarioCityOverridesData?.cities || {});
  let sourceCityIndex;
  const centroidCache = new Map();
  const hostNames = new Map();

  for (const overrideEntry of overrideEntries) {
    yield;
    if (overrideEntry?.hidden) continue;
    const localeEntry = getScenarioOverrideLocaleEntry(overrideEntry);
    if (!localeEntry?.en && !localeEntry?.zh) continue;
    sourceCityIndex ||= yield* buildScenarioOverrideSourceCityIndex(overrideEntries, target);
    const sourceFeature = getScenarioOverrideSourceCityFeature(overrideEntry, sourceCityIndex);
    if (!sourceFeature) continue;

    const sourceProps = sourceFeature?.properties || {};
    // A reviewed host replaces the base polygon. Otherwise the city may
    // have a separate local Russian overlay as well as its gazetteer host.
    const reviewed = normalizeCityText(overrideEntry.host_feature_id);
    const targets = reviewed ? [reviewed] : new Set([
      normalizeCityText(sourceProps.__city_host_feature_id || sourceProps.host_feature_id),
      yield* resolveScenarioGeoFeatureIdForCityFeature(sourceFeature, target, centroidCache),
    ]);
    for (const targetId of targets) {
      if (!targetId) continue;
      const explicitPatchEntry = scenarioGeoPatch[targetId] || scenarioGeoPatch[`id::${targetId}`];
      if (explicitPatchEntry) {
        if (normalizeCityText(explicitPatchEntry.en) !== localeEntry.en
          || normalizeCityText(explicitPatchEntry.zh) !== localeEntry.zh) {
          preservedExplicitPatchCount += 1;
        }
        continue;
      }
      // Distinct settlements in a single district must not rename it in load order.
      const previous = hostNames.get(targetId);
      if (previous === null) continue;
      if (previous && (previous.en !== localeEntry.en || previous.zh !== localeEntry.zh)) {
        hostNames.set(targetId, null);
      } else {
        hostNames.set(targetId, localeEntry);
      }
    }
  }

  for (const [targetId, localeEntry] of hostNames) {
    yield;
    if (!localeEntry) continue;
    const existingEntry = baseGeoLocales[targetId] || baseGeoLocales[`id::${targetId}`] || null;
    const nextEntry = { ...existingEntry, ...localeEntry };
    if (normalizeCityText(existingEntry?.en) === normalizeCityText(nextEntry.en)
      && normalizeCityText(existingEntry?.zh) === normalizeCityText(nextEntry.zh)) continue;
    geo[targetId] = nextEntry;
    conflicts.push({ targetId, previous: existingEntry, next: nextEntry });
  }

  return { geo, conflicts, preservedExplicitPatchCount };
}

function finishLocalizationIterator(iterator) {
  let step;
  do { step = iterator.next(); } while (!step.done);
  return step.value;
}

function* buildScenarioGeoLocalization(target, { baseGeoLocales = target.baseGeoLocales, baseAliasMap = target.baseGeoAliasToStableKey } = {}) {
  baseGeoLocales = baseGeoLocales && typeof baseGeoLocales === "object" ? baseGeoLocales : {};
  baseAliasMap = baseAliasMap && typeof baseAliasMap === "object" ? baseAliasMap : {};
  const scenarioGeoPatch = target.scenarioGeoLocalePatchData?.geo
    && typeof target.scenarioGeoLocalePatchData.geo === "object"
    ? target.scenarioGeoLocalePatchData.geo : {};
  const overrideEntries = Object.values(target.scenarioCityOverridesData?.cities || {});
  const patch = buildCityLocalizationPatch({
    cityCollection: target.scenarioCityOverridesData?.featureCollection || null,
    cityAliases: { cities: overrideEntries },
  });
  const synchronizedNamePatch = yield* prepareScenarioCityNameSyncPatch({ baseGeoLocales, scenarioGeoPatch }, target);
  const geo = {};
  for (const source of [baseGeoLocales, patch.geo, synchronizedNamePatch.geo, scenarioGeoPatch]) {
    yield* copyLocalizationEntries(geo, source);
  }
  const aliasToStableKey = getConfirmedScenarioAliases(target, baseAliasMap)
    || (yield* prepareScenarioAliases(baseAliasMap, patch.aliasToStableKey, target.activeScenarioManifest?.hierarchy_overrides));
  return { geo, aliasToStableKey, synchronizedNamePatch };
}

// Scenario-scoped merges keep member aliases in the shared table. Build
// only their actual differences first so an unchanged immutable registry
// can be reused directly and no partial projection can touch the base.
function* prepareScenarioAliases(baseAliasMap, cityAliases, overrides) {
  const merged = new Map();
  const featureMerges = overrides?.feature_merges;
  if (featureMerges && typeof featureMerges === "object") {
    Object.entries(featureMerges).forEach(([mergedId, members]) => {
      if (Array.isArray(members)) members.forEach((member) => merged.set(`id::${member}`, `id::${mergedId}`));
    });
  }
  for (const source of Object.keys(overrides?.feature_redirects || {})) {
    const target = resolveFeatureRedirect(source, overrides.feature_redirects);
    if (target !== source) merged.set(`id::${source}`, `id::${target}`);
  }
  const changes = Object.create(null);
  if (merged.size) {
    const keys = Object.keys(baseAliasMap);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const stableKey = baseAliasMap[key];
      if (merged.has(stableKey) && merged.get(stableKey) !== stableKey) changes[key] = merged.get(stableKey);
      if ((index + 1) % 512 === 0) yield;
    }
  }
  // City aliases are the final source, including cases where they restore
  // the original base value and cancel an earlier merge projection.
  const keys = Object.keys(cityAliases || {});
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index];
    const value = cityAliases[key];
    if (Object.hasOwn(baseAliasMap, key) && baseAliasMap[key] === value) delete changes[key];
    else changes[key] = value;
    if ((index + 1) % 512 === 0) yield;
  }
  const immutableBase = isImmutableAliasRegistrySnapshot(baseAliasMap);
  if (immutableBase && Object.keys(changes).length === 0) return baseAliasMap;
  const aliasToStableKey = {};
  yield* copyLocalizationEntries(aliasToStableKey, baseAliasMap);
  yield* copyLocalizationEntries(aliasToStableKey, changes);
  // Unowned callers can still supply a mutable fixture or private table:
  // preserve that API's ordinary independent dictionary semantics.
  return immutableBase ? freezeAliasRegistrySnapshot(aliasToStableKey) : aliasToStableKey;
}

// The caller retains the live localization while this private snapshot is built.
// It must validate its scenario identity immediately before publishing.
export function prepareScenarioLocalizationState(target, base, options) {
  return prepareLocalizationCandidate(buildScenarioGeoLocalization(target, base), options);
}

function applyScenarioGeoLocalization(candidate) {
  if (!runtimeState.locales || typeof runtimeState.locales !== "object") {
    runtimeState.locales = { ui: {}, geo: {} };
  }
  runtimeState.locales.geo = candidate.geo;
  runtimeState.geoAliasToStableKey = candidate.aliasToStableKey;
  const { synchronizedNamePatch } = candidate;
  if (synchronizedNamePatch.conflicts.length > 0) {
    const preservedSuffix = synchronizedNamePatch.preservedExplicitPatchCount > 0
      ? ` Preserved ${synchronizedNamePatch.preservedExplicitPatchCount} explicit scenario patch override${synchronizedNamePatch.preservedExplicitPatchCount === 1 ? "" : "s"}.`
      : "";
    console.info(
      `[scenario] Synchronized ${synchronizedNamePatch.conflicts.length} geo locale entr${synchronizedNamePatch.conflicts.length === 1 ? "y" : "ies"} from scenario city overrides.${preservedSuffix}`
    );
  }
}

function getLocalizationInputIdentity(target) {
  return [
    target.activeScenarioId, target.activeScenarioManifest?.hierarchy_overrides,
    target.baseGeoLocales, target.baseGeoAliasToStableKey,
    target.worldCitiesData, target.ruCityOverrides,
    target.scenarioCityOverridesData, target.scenarioCityOverridesData?.cities,
    target.scenarioCityOverridesData?.featureCollection,
    target.scenarioGeoLocalePatchData, target.scenarioGeoLocalePatchData?.geo,
    globalThis.d3?.geoContains, globalThis.d3?.geoCentroid,
  ];
}

let confirmedLocalization = null;

function getScenarioAliasInputs(target, baseAliasMap = target.baseGeoAliasToStableKey) {
  return [
    target.activeScenarioId, target.activeScenarioManifest?.hierarchy_overrides, baseAliasMap,
    target.scenarioCityOverridesData, target.scenarioCityOverridesData?.cities,
    target.scenarioCityOverridesData?.featureCollection,
  ];
}

function getConfirmedScenarioAliases(target, baseAliasMap) {
  const confirmed = confirmedLocalization;
  const aliases = confirmed?.candidate.aliasToStableKey;
  return aliases && isImmutableAliasRegistrySnapshot(aliases) && isImmutableAliasRegistrySnapshot(baseAliasMap)
    && runtimeState.geoAliasToStableKey === aliases
    && getScenarioAliasInputs(target, baseAliasMap).every((input, index) => input === confirmed.aliasInputs[index])
    ? aliases : null;
}


function getConfirmedLocalization(inputs) {
  const confirmed = confirmedLocalization;
  return confirmed
    && inputs.every((input, index) => input === confirmed.inputs[index])
    && runtimeState.locales === confirmed.locales
    && runtimeState.locales?.geo === confirmed.candidate.geo
    && runtimeState.geoAliasToStableKey === confirmed.candidate.aliasToStableKey
    && runtimeState.cityLayerRevision === confirmed.cityLayerRevision
    ? confirmed.candidate : null;
}

function commitScenarioLocalization(cityOverridesPayload, geoLocalePatchPayload, candidate) {
  applyScenarioChunkCityExternalEffectState(runtimeState, cityOverridesPayload);
  runtimeState.scenarioGeoLocalePatchData = geoLocalePatchPayload || null;
  applyScenarioGeoLocalization(candidate);
  confirmedLocalization = {
    inputs: getLocalizationInputIdentity(runtimeState), candidate,
    aliasInputs: getScenarioAliasInputs(runtimeState), locales: runtimeState.locales, cityLayerRevision: runtimeState.cityLayerRevision,
  };
}

function createLocalizationTarget(cityOverridesPayload, geoLocalePatchPayload) {
  return {
    activeScenarioId: runtimeState.activeScenarioId,
    activeScenarioManifest: runtimeState.activeScenarioManifest,
    baseGeoLocales: runtimeState.baseGeoLocales,
    baseGeoAliasToStableKey: runtimeState.baseGeoAliasToStableKey,
    worldCitiesData: runtimeState.worldCitiesData,
    ruCityOverrides: runtimeState.ruCityOverrides,
    scenarioCityOverridesData: (cityOverridesPayload === undefined
      ? runtimeState.scenarioCityOverridesData : cityOverridesPayload) || null,
    scenarioGeoLocalePatchData: geoLocalePatchPayload || null,
  };
}

export function syncScenarioLocalizationState({
  cityOverridesPayload,
  geoLocalePatchPayload = runtimeState.scenarioGeoLocalePatchData,
} = {}) {
  const target = createLocalizationTarget(cityOverridesPayload, geoLocalePatchPayload);
  const candidate = getConfirmedLocalization(getLocalizationInputIdentity(target))
    || finishLocalizationIterator(buildScenarioGeoLocalization(target));
  commitScenarioLocalization(cityOverridesPayload, geoLocalePatchPayload, candidate);
}

// Only async resource owners use this entry point. Preparation never publishes
// partial city effects or dictionaries, and synchronous consumers stay synchronous.
export async function syncScenarioLocalizationStateAsync({
  cityOverridesPayload,
  geoLocalePatchPayload = runtimeState.scenarioGeoLocalePatchData,
} = {}, options = {}) {
  const originalCityPayload = runtimeState.scenarioCityOverridesData;
  let expectedCityRevision = runtimeState.cityLayerRevision;
  const originalScenarioId = runtimeState.activeScenarioId;
  const incomingCities = cityOverridesPayload?.cities;
  const incomingFeatures = cityOverridesPayload?.featureCollection;
  const ownerIsCurrent = () => {
    if (!(options.isCurrent?.() ?? true)
      || runtimeState.activeScenarioId !== originalScenarioId
      || runtimeState.scenarioCityOverridesData !== originalCityPayload
      || cityOverridesPayload?.cities !== incomingCities
      || cityOverridesPayload?.featureCollection !== incomingFeatures) return false;
    if (runtimeState.cityLayerRevision !== expectedCityRevision) {
      if (!isCityRevisionFromLocalizationPublication(runtimeState, expectedCityRevision)) return false;
      expectedCityRevision = runtimeState.cityLayerRevision;
    }
    return true;
  };
  // Parallel base/full-localization hydration can replace the merge inputs.
  // Rebuild against those inputs, but never overwrite a newer city edit.
  while (ownerIsCurrent()) {
    const target = createLocalizationTarget(cityOverridesPayload, geoLocalePatchPayload);
    const inputs = getLocalizationInputIdentity(target);
    const before = {
      ...createLocalizationTarget(),
      scenarioCityOverridesData: runtimeState.scenarioCityOverridesData,
      scenarioGeoLocalePatchData: runtimeState.scenarioGeoLocalePatchData,
      locales: runtimeState.locales,
      geoAliasToStableKey: runtimeState.geoAliasToStableKey,
      cityLayerRevision: runtimeState.cityLayerRevision,
    };
    const previousGeo = runtimeState.locales?.geo;
    const isCurrent = () => ownerIsCurrent()
      && Object.keys(before).every((key) => runtimeState[key] === before[key])
      && runtimeState.locales?.geo === previousGeo
      && getLocalizationInputIdentity(target).every((input, index) => input === inputs[index]);
    const candidate = getConfirmedLocalization(inputs)
      || await prepareScenarioLocalizationState(target, undefined, { ...options, isCurrent });
    if (!candidate || !isCurrent()) {
      // The optional city load follows the latest locale patch while retaining
      // an explicitly supplied patch if the caller owns that replacement.
      if (geoLocalePatchPayload === before.scenarioGeoLocalePatchData) {
        geoLocalePatchPayload = runtimeState.scenarioGeoLocalePatchData;
      }
      continue;
    }
    commitScenarioLocalization(cityOverridesPayload, geoLocalePatchPayload, candidate);
    return true;
  }
  return false;
}

