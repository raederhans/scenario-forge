import { normalizeHexColor } from "./color_hex_utils.js";
import { isShellFragment } from "./effective_country_membership.js";
import { getFeatureId } from "./feature_identity.js";
import { commitFeaturePaint } from "./feature_paint_commands.js";
import { getMapDataBoundary } from "./map_data_boundary.js";
import { getPoliticalGeometrySnapshot } from "./political_geometry_store.js";
import { flushRenderBoundary } from "./render_boundary.js";
import { createTerritoryOwnerResolver } from "./territory_owner.js";
import { isColorResolutionOceanFeature } from "./renderer/color_resolution_strategy.js";
import { getPoliticalAggregateIds, mayBePoliticalAggregate } from "./renderer/political_aggregate_tiers.js";
import { createRuntimePoliticalFeaturePolicy, getAtlantropaColorRule } from "./renderer/political_feature_policy.js";
import { state } from "./state.js";
import { getScenarioCountryTags } from "./state/actions/scenario_activation_actions.js";
import { commitChange } from "./state/changes.js";
import { callRuntimeHook } from "./state/index.js";

const policy = createRuntimePoliticalFeaturePolicy(state);
const { reference } = getMapDataBoundary(state);
const indexes = new WeakMap();
const invalidIds = new Set(["__proto__", "constructor", "prototype"]);
const text = value => String(value ?? "").trim();

// Reuse the globe's world geometry. Plain views can also have parcels outside
// the currently hydrated land index. Never promote a chunk just to inspect it.
function indexOf(items) {
  if (!indexes.has(items)) {
    const index = new Map();
    for (const entry of items) {
      if (!entry) continue;
      const feature = entry.feature || entry;
      const id = getFeatureId(feature);
      if (!id || index.get(id)) continue;
      // An explicit non-selectable entry is known geometry, unlike an
      // absent (possibly not yet loaded) parcel. Selectable duplicates win.
      index.set(id, entry.selectable === false ? null : feature);
    }
    indexes.set(items, index);
  }
  return indexes.get(items);
}

export function isNonSelectableEntry(id, entries) {
  return !!entries && indexOf(entries).get(id) === null;
}

export function lookupFeature(id, entries) {
  if (entries) return indexOf(entries).get(id) || null;
  const local = state.landIndex?.get(id);
  if (local) return local;
  const full = state.landDataFull || state.landData;
  const snapshot = getPoliticalGeometrySnapshot(full);
  const globalFeature = snapshot ? snapshot.getFeature(id) : full?.features && indexOf(full.features).get(id);
  if (globalFeature) return globalFeature;
  const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
  for (const layer of ["political", "scenario_atlantropa"]) {
    for (const chunk of bundle?.chunkRegistry?.byLayer?.[layer] || []) {
      if (!chunk.globalCoverage || chunk.lod !== "coarse") continue;
      const payload = bundle.chunkPayloadCacheById?.[chunk.id]?.payload
        || state.activeScenarioChunks?.payloadByChunkId?.[chunk.id]?.payload;
      const feature = payload?.features && indexOf(payload.features).get(id);
      if (feature) return feature;
    }
    const topology = state.scenarioRuntimeTopologyData || state.runtimePoliticalTopology;
    const geometries = topology?.objects?.[layer]?.geometries;
    const geometry = geometries && indexOf(geometries).get(id);
    if (geometry) return geometry;
  }
  return null;
}

function isAtlantropaSea(feature) {
  return getAtlantropaColorRule(feature) === "atlantropa_sea"
    || text(feature.properties?.atl_surface_kind).toLowerCase() === "sea";
}

// Looking up a parcel outside the hydrated land index can also find a
// regional backing polygon. Apply the same resolution rule as map picking.
function isAggregate(id, feature) {
  if (!mayBePoliticalAggregate(feature, id)) return false;
  const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
  for (const chunk of bundle?.chunkRegistry?.byLayer?.political || []) {
    if (!chunk.globalCoverage || chunk.lod !== "coarse") continue;
    const payload = bundle.chunkPayloadCacheById?.[chunk.id]?.payload
      || state.activeScenarioChunks?.payloadByChunkId?.[chunk.id]?.payload;
    if (payload?.features?.length) return getPoliticalAggregateIds(payload.features).has(id);
  }
  const source = state.landDataFull?.features
    || (state.scenarioRuntimeTopologyData || state.runtimePoliticalTopology)?.objects?.political?.geometries
    || state.landData?.features;
  return getPoliticalAggregateIds(source).has(id);
}

export function canEditTerritory(id, feature = lookupFeature(id)) {
  if (typeof id !== "string" || !id || invalidIds.has(id) || getFeatureId(feature) !== id) return false;
  const geometry = feature.geometry || feature;
  if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") return false;
  return !isShellFragment(id, feature) && !isAggregate(id, feature) && policy.isPoliticalInteractionRenderableFeature(feature, id)
    && !isColorResolutionOceanFeature(feature, id, { isAtlantropaSeaFeature: isAtlantropaSea });
}

export const getTerritoryOwner = createTerritoryOwnerResolver(state);

export function getTerritoryIds(code, { entries } = {}) {
  if (!code || code.startsWith("color:")) return [];
  const world = entries && indexOf(entries);
  const candidates = world ? world.keys() : new Set([
    ...(state.activeScenarioId ? reference.getScenarioGroupFeatureIds(code) : reference.getGeographicCountryFeatureIds(code)),
    ...Object.keys(state.visualOverrides || {}),
  ]);
  const ids = [];
  for (const id of candidates) {
    const feature = world ? world.get(id) : lookupFeature(id);
    if (feature && getTerritoryOwner(id, feature) === code && canEditTerritory(id, feature)) ids.push(id);
  }
  return ids;
}

function transferTarget(tag) {
  const countries = getScenarioCountryTags(state.scenarioCountriesByTag);
  if (!tag || !countries?.has(tag)) return { error: "country" };
  const raw = text(state.sovereignBaseColors?.[tag]).toLowerCase();
  const color = normalizeHexColor(raw);
  if (!color || color !== raw) return { error: "color" };
  for (const other of countries) {
    if (other !== tag && normalizeHexColor(state.sovereignBaseColors?.[other]) === color) return { error: "ambiguous" };
  }
  return { color };
}

// Resolve eligibility once for both the preview and the final command. A
// transfer back to the original country can include erasures as well as fills.
function planTerritoryEdit(ids, { action, tag, color = state.selectedColor, entries, includeBreakdown = false }) {
  const targets = new Set(Array.from(ids || [], text).filter(Boolean));
  const reject = error => ({ changed: 0, skipped: targets.size, featureIds: [], error });
  if (state.bootBlocking || state.startupReadonly || state.scenarioApplyInFlight) return reject("busy");
  if (action === "transfer") {
    const target = transferTarget(tag);
    if (target.error) return reject(target.error);
    color = target.color;
  } else if (action === "paint") {
    color = normalizeHexColor(color);
    if (!color) return reject("color");
  } else if (action !== "reset") return reject("action");

  const paint = [], reset = [];
  const changes = includeBreakdown ? new Map() : null;
  const unchanged = includeBreakdown ? new Map() : null;
  function record(groups, key, id) {
    if (!groups) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }
  const overrides = state.visualOverrides || {};
  for (const id of targets) {
    const feature = lookupFeature(id, entries);
    if (!canEditTerritory(id, feature)) {
      record(unchanged, "unavailable", id);
      continue;
    }
    const owner = action === "transfer" ? getTerritoryOwner(id, feature) : "";
    if (action === "transfer" && owner === tag) {
      record(unchanged, "already-owned", id);
      continue;
    }
    const edited = Object.hasOwn(overrides, id);
    if (action !== "reset" && edited && state.onlyUnpainted) {
      record(unchanged, "protected", id);
      continue;
    }
    // A return to the original country follows its future palette changes.
    let changed = false;
    if (action === "reset" || (action === "transfer" && reference.getBaseGroupCode(feature) === tag)) {
      if (edited) {
        reset.push(id);
        changed = true;
      }
    } else if (!edited || normalizeHexColor(overrides[id]) !== color) {
      paint.push(id);
      changed = true;
    }
    if (changed) record(changes, owner, id);
    else record(unchanged, "no-change", id);
  }
  const featureIds = paint.concat(reset);
  const breakdown = includeBreakdown ? {
    changes: [...changes].map(([owner, featureIds]) => ({ owner, featureIds })),
    unchanged: [...unchanged].map(([reason, featureIds]) => ({ reason, featureIds })),
  } : undefined;
  return { paint, reset, color, featureIds, skipped: targets.size - featureIds.length, breakdown };
}

export function previewTerritoryTransfer(ids, { tag, entries } = {}) {
  const plan = planTerritoryEdit(ids, { action: "transfer", tag, entries, includeBreakdown: true });
  if (plan.error) return plan;
  const { color, featureIds, skipped, breakdown } = plan;
  return { tag, color, featureIds, changed: featureIds.length, skipped, breakdown };
}

function sameIds(left, right) {
  return left?.length === right.length && right.every((id, index) => id === left[index]);
}

function sameBreakdown(before, after) {
  return ["changes", "unchanged"].every(key => {
    const left = before[key], right = after[key];
    return left?.length === right.length && right.every((group, index) => {
      const previous = left[index];
      return previous.owner === group.owner && previous.reason === group.reason && sameIds(previous.featureIds, group.featureIds);
    });
  });
}

// Revalidate when confirming. Another tool may have changed the palette or
// protected some of the parcels while the preview was open.
export function applyTerritoryEdit(ids, options = {}) {
  const { action, tag, preview } = options;
  const plan = planTerritoryEdit(ids, { ...options, includeBreakdown: action === "transfer" && !!preview?.breakdown });
  if (plan.error) return plan;
  const { paint, reset, color, featureIds, skipped } = plan;
  if (action === "transfer" && preview && (preview.tag !== tag || preview.color !== color
    || !sameIds(preview.featureIds, featureIds) || preview.skipped !== skipped
    || (preview.breakdown && !sameBreakdown(preview.breakdown, plan.breakdown)))) {
    return { changed: 0, skipped: featureIds.length + skipped, featureIds: [], error: "stale" };
  }
  const kind = action === "reset" ? "erase-feature-color" : action === "transfer" ? "scenario-country-visual-fill" : "fill-feature-color";
  const result = commitFeaturePaint([{ ids: paint, color }, { ids: reset, color: null }], {
    kind,
    refresh: featureIds => callRuntimeHook(state, "refreshColorStateFn", { featureIds, renderNow: false, inputLabel: kind }),
  });
  if (result.changed) {
    commitChange({ domains: ["inspector", "countryList", "presetTree", "legend", "activeSovereign", "strategicOverlays"], reason: kind });
    flushRenderBoundary(kind);
  }
  return { ...result, skipped: skipped + featureIds.length - result.changed };
}
