import { createReadonlyReferenceAssignments, getMapDataBoundary } from "./map_data_boundary.js";
import { normalizePaintMode } from "./map_editing_policy.js";
import {
  normalizeMapSemanticMode,
  normalizePhysicalStyleConfig,
  normalizeTextureMode,
  state as runtimeState,
} from "./state.js";
import { normalizeCountryCodeAlias, migrateTnoProjectTags } from "./country_code_aliases.js";
import {
  getCountryCode as getSharedFeatureCountryCode,
  getFeatureId as getSharedFeatureId,
  isFallbackParcelId,
} from "./feature_identity.js";
import { resolveDataUrl } from "./data_base_url.js";
import { resolveDataAssetUrl } from "./runtime_asset_registry.js";
import { planProjectFeatureMigration } from "./project_feature_migration.js";
import {
  collectProjectFeatureIds,
  migrateMergedFeatureProjectData,
  resolveFeatureMergeLineage,
} from "./feature_merge_migration.js";
const state = runtimeState;

const FEATURE_MIGRATION_URLS = [resolveDataAssetUrl("feature_migrations:by_hybrid_v1")];
const FEATURE_MERGE_LINEAGE_URL = resolveDataAssetUrl("feature_migrations:political_feature_merges");
let featureMigrationMapPromise = null;
let featureMergeLineagePromise = null;

function normalizeOwnerCode(rawCode) {
  return normalizeCountryCodeAlias(rawCode);
}

function normalizeFeatureOwnershipMap(entries) {
  const source =
    entries && typeof entries === "object" && !Array.isArray(entries) ? entries : {};
  const normalized = {};
  Object.entries(source).forEach(([featureId, ownerCode]) => {
    const id = String(featureId || "").trim();
    const code = normalizeOwnerCode(ownerCode);
    if (!id || !code) return;
    normalized[id] = code;
  });
  return normalized;
}

function hasFeatureOwnershipMap(entries) {
  return !!entries && typeof entries === "object" && !Array.isArray(entries);
}

function getCanonicalCountryCodeForFeature(feature) {
  return getSharedFeatureCountryCode(feature, { useIdFallback: false }) || "";
}

function isScenarioShellLikeFeature(feature, featureId = "") {
  const candidate = getFeatureId(feature) || String(featureId || "").trim();
  if (!candidate) return false;
  if (isFallbackParcelId(candidate)) return true;
  return String(feature?.properties?.name || "").toLowerCase().includes("shell fallback");
}

function isAntarcticSectorLikeFeature(feature, featureId = "") {
  const candidate = (getFeatureId(feature) || String(featureId || "").trim()).toUpperCase();
  if (!candidate) return false;
  const detailTier = String(feature?.properties?.detail_tier || "").trim().toLowerCase();
  if (detailTier !== "antarctic_sector") return false;
  const countryCode = getCanonicalCountryCodeForFeature(feature);
  return countryCode === "AQ" || candidate.startsWith("AQ_");
}

function shouldExcludeScenarioPoliticalFeature(feature, featureId = "") {
  return isScenarioShellLikeFeature(feature, featureId) || isAntarcticSectorLikeFeature(feature, featureId);
}

function getFeatureId(featureOrId) {
  return getSharedFeatureId(featureOrId, { fallback: "" });
}

function seedSovereigntyFromLandData(featureCollection) {
  const next = {};
  const features = Array.isArray(featureCollection?.features) ? featureCollection.features : [];
  features.forEach((feature) => {
    const id = getFeatureId(feature);
    const code = getCanonicalCountryCodeForFeature(feature);
    if (!id || !code || shouldExcludeScenarioPoliticalFeature(feature, id)) return;
    next[id] = code;
  });
  return next;
}

function ensureOwnerIndexMaps() {
  if (!(runtimeState.ownerToFeatureIds instanceof Map)) {
    runtimeState.ownerToFeatureIds = new Map();
  }
}

function rebuildOwnerIndex() {
  ensureOwnerIndexMaps();
  runtimeState.ownerToFeatureIds.clear();
  Object.entries(runtimeState.sovereigntyByFeatureId || {}).forEach(([id, ownerCode]) => {
    const code = normalizeOwnerCode(ownerCode);
    const feature = runtimeState.landIndex?.get(id);
    if (shouldExcludeScenarioPoliticalFeature(feature, id)) return;
    if (!id || !code) return;
    const bucket = runtimeState.ownerToFeatureIds.get(code) || new Set();
    bucket.add(id);
    runtimeState.ownerToFeatureIds.set(code, bucket);
  });
}

function ensureSovereigntyState({ force = false } = {}) {

  runtimeState.sovereignBaseColors = runtimeState.sovereignBaseColors || {};
  runtimeState.visualOverrides = runtimeState.visualOverrides || {};
  runtimeState.sovereigntyByFeatureId = runtimeState.sovereigntyByFeatureId || {};
  runtimeState.mapSemanticMode = normalizeMapSemanticMode(runtimeState.mapSemanticMode);

  if (runtimeState.sovereigntyInitialized && !force) {
    ensureOwnerIndexMaps();
    return runtimeState.sovereigntyByFeatureId;
  }

  if (runtimeState.mapSemanticMode === "blank") {
    runtimeState.sovereigntyByFeatureId = getMapDataBoundary(runtimeState).reference.getScenarioAssignments();
  } else {
    const seeded = seedSovereigntyFromLandData(runtimeState.landData);
    runtimeState.sovereigntyByFeatureId = createReadonlyReferenceAssignments({
      ...seeded,
      ...getMapDataBoundary(runtimeState).reference.getScenarioAssignments(),
    });
  }
  runtimeState.sovereigntyInitialized = true;
  rebuildOwnerIndex();
  return runtimeState.sovereigntyByFeatureId;
}

function getFeatureOwnerCode(featureOrId, { skipEnsure = true } = {}) {
  if (!skipEnsure) ensureSovereigntyState();
  // Transitional name: this is origin/reference membership, not player ownership.
  return getMapDataBoundary(runtimeState).reference.getBaseGroupCode(featureOrId);
}

// Retired command bridges. Lifecycle reference publication above is separate.
function setFeatureOwnerCode() { return false; }
function setFeatureOwnerCodes() { return 0; }
function resetFeatureOwnerCode() { return false; }
function resetFeatureOwnerCodes() { return 0; }
function resetAllFeatureOwnersToCanonical() { return false; }

// Shell fallback parcels are drawn and owned but not interactive. Outlines need
// them (includeShells), or every shell inside a country gets its own edge.
function getFeatureIdsForOwner(ownerCode, { includeShells = false } = {}) {
  const reference = getMapDataBoundary(runtimeState).reference;
  const ids = runtimeState.activeScenarioId && runtimeState.mapSemanticMode !== "blank"
    ? reference.getScenarioGroupFeatureIds(ownerCode)
    : reference.getGeographicCountryFeatureIds(ownerCode);
  const excluded = includeShells ? isAntarcticSectorLikeFeature : shouldExcludeScenarioPoliticalFeature;
  return Array.from(ids).filter(id => !excluded(runtimeState.landIndex?.get(id), id));
}

function migrateImportedProjectData(data) {
  const payload = data && typeof data === "object" ? migrateTnoProjectTags({ ...data }) : {};
  delete payload.scenarioControllersByFeatureId;
  // Legacy names are accepted only at the project input boundary. An explicit
  // canonical empty map must win over stale legacy paint.
  const isColorMap = value => !!value && typeof value === "object" && !Array.isArray(value);
  payload.sovereignBaseColors = isColorMap(payload.sovereignBaseColors)
    ? payload.sovereignBaseColors : isColorMap(payload.countryBaseColors) ? payload.countryBaseColors : {};
  payload.visualOverrides = isColorMap(payload.visualOverrides)
    ? payload.visualOverrides : isColorMap(payload.featureOverrides) ? payload.featureOverrides
      : isColorMap(payload.colors) ? payload.colors : {};
  delete payload.countryBaseColors;
  delete payload.featureOverrides;
  delete payload.colors;
  delete payload.sovereigntyByFeatureId;
  payload.paintMode = normalizePaintMode(payload.paintMode);
  payload.mapSemanticMode = normalizeMapSemanticMode(payload.mapSemanticMode);
  payload.activeSovereignCode = normalizeOwnerCode(payload.activeSovereignCode || "");
  payload.dynamicBordersDirty = !!payload.dynamicBordersDirty;
  payload.dynamicBordersDirtyReason = String(payload.dynamicBordersDirtyReason || "");
  if (!payload.styleConfig || typeof payload.styleConfig !== "object") {
    payload.styleConfig = {};
  }
  if (payload.styleConfig.textureMode && !payload.styleConfig.texture) {
    payload.styleConfig.texture = { mode: payload.styleConfig.textureMode };
  }
  if (payload.styleConfig.texture && typeof payload.styleConfig.texture === "object") {
    payload.styleConfig.texture = {
      ...payload.styleConfig.texture,
      mode: normalizeTextureMode(payload.styleConfig.texture.mode),
    };
  }
  payload.styleConfig.physical = normalizePhysicalStyleConfig(payload.styleConfig.physical);
  return payload;
}

async function loadFeatureMigrationMap({ fetchImpl = globalThis.fetch } = {}) {
  if (featureMigrationMapPromise) {
    return featureMigrationMapPromise;
  }
  featureMigrationMapPromise = (async () => {
    if (typeof fetchImpl !== "function") {
      return {};
    }
    const merged = {};
    for (const url of FEATURE_MIGRATION_URLS) {
      try {
        const response = await fetchImpl(resolveDataUrl(url), { cache: "no-store" });
        if (!response?.ok) {
          console.warn(`Unable to load feature migration asset: ${url} (${response?.status || "n/a"})`);
          continue;
        }
        const payload = await response.json();
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          continue;
        }
        Object.entries(payload).forEach(([legacyId, successorIds]) => {
          if (!legacyId || !Array.isArray(successorIds)) return;
          merged[String(legacyId).trim()] = successorIds
            .map((value) => String(value || "").trim())
            .filter(Boolean);
        });
      } catch (error) {
        console.warn(`Failed to load feature migration asset ${url}:`, error);
      }
    }
    return merged;
  })();
  return featureMigrationMapPromise;
}

async function loadFeatureMergeLineage({ fetchImpl = globalThis.fetch } = {}) {
  if (!featureMergeLineagePromise) {
    featureMergeLineagePromise = (async () => {
      if (typeof fetchImpl !== "function") return null;
      try {
        const response = await fetchImpl(resolveDataUrl(FEATURE_MERGE_LINEAGE_URL), { cache: "no-store" });
        if (!response?.ok) {
          console.warn(`Unable to load feature merge lineage: ${FEATURE_MERGE_LINEAGE_URL} (${response?.status || "n/a"})`);
          return null;
        }
        return await response.json();
      } catch (error) {
        console.warn(`Failed to load feature merge lineage ${FEATURE_MERGE_LINEAGE_URL}:`, error);
        return null;
      }
    })();
  }
  const lineage = await featureMergeLineagePromise;
  if (!Array.isArray(lineage?.plans)) {
    featureMergeLineagePromise = null;
    return null;
  }
  return lineage;
}

function scenarioLineage(lineage, scenarioId, manifest, sourceRedirects = {}) {
  const hierarchy = manifest?.hierarchy_overrides;
  return resolveFeatureMergeLineage(lineage || { plans: [{ groups: hierarchy?.feature_merges }] },
    scenarioId, hierarchy?.feature_splits, { ...sourceRedirects, ...hierarchy?.feature_redirects });
}

// A redirect from another scenario is relevant only when its old identity is
// missing here. The target's own manifest is authoritative for its retired IDs.
function targetScenarioLineage(lineage, sourceId, targetId, sourceManifest, targetManifest, validFeatureIds) {
  const sourceRedirects = sourceId === targetId ? {} : Object.fromEntries(
    Object.entries(sourceManifest?.hierarchy_overrides?.feature_redirects || {})
      .filter(([id]) => !validFeatureIds.has(id)));
  return scenarioLineage(lineage, targetId, targetManifest, sourceRedirects);
}

export function migrateScenarioPaintEntries(entries, {
  sourceScenarioId, lineageScenarioId, sourceManifest, scenarioManifest, lineage,
  validFeatureIds, migrationMap = {}, onDiscard,
}) {
  const origins = new Map();
  const originsOf = id => origins.get(id) || [id];
  const remap = (target, sources) => origins.set(target, [...new Set(sources.flatMap(originsOf))]);
  const discard = (id, candidates) => {
    for (const original of originsOf(id)) {
      if (!shouldIgnoreInvalidFeatureScopedId(original)) onDiscard?.(original, candidates);
    }
  };
  const paint = new Map(Object.entries(entries));
  if (sourceScenarioId !== lineageScenarioId) {
    const source = scenarioLineage(lineage, sourceScenarioId, sourceManifest);
    const splits = Object.entries(source.splits).sort((a, b) => b[1].length - a[1].length);
    for (const [parent, children] of splits) {
      if (!children.length || children.every(id => validFeatureIds.has(id))) continue;
      const color = paint.get(children[0]);
      if (color === undefined || !children.every(id => paint.get(id) === color)) continue;
      for (const id of children) paint.delete(id);
      paint.set(parent, color);
      remap(parent, children);
    }
    for (const [id, color] of [...paint]) {
      const leaves = source.leavesOf(id);
      if (leaves.has(id)) continue;
      paint.delete(id);
      for (const leaf of leaves) {
        if (paint.has(leaf)) continue;
        paint.set(leaf, color);
        remap(leaf, [id]);
      }
    }
  }
  const target = targetScenarioLineage(lineage, sourceScenarioId, lineageScenarioId,
    sourceManifest, scenarioManifest, validFeatureIds);
  const merged = migrateMergedFeatureProjectData({ visualOverrides: Object.fromEntries(paint) },
    target, validFeatureIds, discard, remap).data.visualOverrides;
  const mapped = new Map(Object.entries(merged).filter(([id]) => validFeatureIds.has(id)));
  for (const [id, color] of Object.entries(merged)) {
    if (validFeatureIds.has(id) || shouldIgnoreInvalidFeatureScopedId(id)) continue;
    const successors = Array.isArray(migrationMap[id]) ? migrationMap[id].filter(next => validFeatureIds.has(next)) : [];
    const available = successors.filter(next => !mapped.has(next));
    if (!available.length) discard(id, successors);
    for (const next of available) {
      mapped.set(next, color);
      remap(next, [id]);
    }
  }
  const migrated = new Set();
  for (const id of mapped.keys()) {
    for (const original of originsOf(id)) if (original !== id) migrated.add(original);
  }
  return { visualOverrides: Object.fromEntries(mapped), originsOf, migratedEntries: migrated.size };
}

function remapFeatureScopedEntries(entries, validFeatureIds, migrationMap) {
  const source = entries && typeof entries === "object" ? entries : {};
  const remapped = {};
  let droppedCount = 0;
  let migratedSourceCount = 0;
  let expandedEntryCount = 0;

  Object.entries(source).forEach(([featureId, value]) => {
    const id = String(featureId || "").trim();
    if (!id || !validFeatureIds.has(id)) return;
    remapped[id] = value;
  });

  Object.entries(source).forEach(([featureId, value]) => {
    const id = String(featureId || "").trim();
    if (!id || validFeatureIds.has(id)) return;
    const successorIds = Array.isArray(migrationMap?.[id]) ? migrationMap[id] : [];
    const validSuccessors = successorIds.filter((successorId) => validFeatureIds.has(successorId));
    if (!validSuccessors.length) {
      droppedCount += 1;
      return;
    }
    migratedSourceCount += 1;
    validSuccessors.forEach((successorId) => {
      if (successorId in remapped) return;
      remapped[successorId] = value;
      expandedEntryCount += 1;
    });
  });

  return {
    remapped,
    droppedCount,
    migratedSourceCount,
    expandedEntryCount,
  };
}

function shouldIgnoreInvalidFeatureScopedId(featureId) {
  const id = String(featureId || "").trim();
  if (!id) return true;
  const upper = id.toUpperCase();
  if (isFallbackParcelId(upper)) return true;
  if (upper.startsWith("AQ_")) return true;
  return false;
}

function partitionFeatureScopedEntries(entries, validFeatureIds) {
  const source = entries && typeof entries === "object" ? entries : {};
  const retained = {};
  let needsMigration = false;
  Object.entries(source).forEach(([featureId, value]) => {
    const id = String(featureId || "").trim();
    if (!id) return;
    if (validFeatureIds.has(id)) {
      retained[id] = value;
      return;
    }
    if (shouldIgnoreInvalidFeatureScopedId(id)) {
      return;
    }
    needsMigration = true;
  });
  return {
    retained,
    needsMigration,
  };
}

async function migrateFeatureScopedProjectDataToCurrentTopology(
  data,
  { fetchImpl = globalThis.fetch, validFeatureIds = null, landData = null, onMigration = null, onDiscard,
    scenarioManifest = null, lineageScenarioId, sourceScenarioId, sourceManifest } = {}
) {
  let payload = data && typeof data === "object" ? { ...data } : {};
  delete payload.sovereigntyByFeatureId;
  delete payload.scenarioControllersByFeatureId;
  const normalizedValidFeatureIds = (() => {
    if (validFeatureIds instanceof Set) {
      return new Set(Array.from(validFeatureIds).map((value) => String(value || "").trim()).filter(Boolean));
    }
    if (Array.isArray(validFeatureIds)) {
      return new Set(validFeatureIds.map((value) => String(value || "").trim()).filter(Boolean));
    }
    const features = Array.isArray(landData?.features) ? landData.features : [];
    if (!features.length) {
      return null;
    }
    return new Set(features.map((feature) => getFeatureId(feature)).filter(Boolean));
  })();
  const explicitMigration = planProjectFeatureMigration(payload, {
    manifest: scenarioManifest,
    validFeatureIds: normalizedValidFeatureIds,
  });
  if (explicitMigration) payload = explicitMigration.data;
  if ((sourceScenarioId !== undefined || lineageScenarioId !== undefined) && normalizedValidFeatureIds) {
    const ignored = new Set();
    const sourceId = sourceScenarioId ?? payload.scenario?.id;
    const targetId = lineageScenarioId ?? scenarioManifest?.scenario_id ?? sourceId;
    const [lineage, migrationMap] = await Promise.all([loadFeatureMergeLineage({ fetchImpl }), loadFeatureMigrationMap({ fetchImpl })]);
    const migrated = migrateScenarioPaintEntries(payload.visualOverrides || {}, {
      sourceScenarioId: sourceId, lineageScenarioId: targetId,
      sourceManifest, scenarioManifest, lineage, migrationMap, validFeatureIds: normalizedValidFeatureIds,
      onDiscard(id, candidates) { ignored.add(id); onDiscard?.(id, candidates); },
    });
    const auxiliary = migrateMergedFeatureProjectData({ ...payload, visualOverrides: {} },
      targetScenarioLineage(lineage, sourceId, targetId, sourceManifest, scenarioManifest, normalizedValidFeatureIds),
      normalizedValidFeatureIds, onDiscard);
    onMigration?.({ migratedEntries: migrated.migratedEntries + auxiliary.summary.auxiliary.migratedEntries
      + (explicitMigration?.summary.migratedEntries || 0), ignoredEntries: ignored.size + auxiliary.summary.auxiliary.droppedEntries });
    return { ...auxiliary.data, visualOverrides: migrated.visualOverrides };
  }
  if (!normalizedValidFeatureIds?.size) {
    return payload;
  }

  const sourceVisualOverrides = payload.visualOverrides || {};
  // Members of this scenario's scoped merges stay valid in the shared base topology.
  const scopedMembers = new Set(Object.values(scenarioManifest?.hierarchy_overrides?.feature_merges || {})
    .flatMap((members) => (Array.isArray(members) ? members : [])));
  Object.keys(scenarioManifest?.hierarchy_overrides?.feature_splits || {}).forEach((id) => scopedMembers.add(id));
  Object.keys(scenarioManifest?.hierarchy_overrides?.feature_redirects || {}).forEach((id) => scopedMembers.add(id));
  const mergeMigration = collectProjectFeatureIds(payload).some((id) => !normalizedValidFeatureIds.has(id) || scopedMembers.has(id))
    ? migrateMergedFeatureProjectData(payload, scenarioLineage(await loadFeatureMergeLineage({ fetchImpl }),
      String(payload.scenario?.id || scenarioManifest?.scenario_id || "").trim(), scenarioManifest),
      normalizedValidFeatureIds, onDiscard)
    : null;
  if (mergeMigration) payload = mergeMigration.data;
  const mergedVisual = mergeMigration?.summary.visualOverrides || { migratedEntries: 0, droppedEntries: 0, createdEntries: 0 };
  const mergedAuxiliary = mergeMigration?.summary.auxiliary || { migratedEntries: 0, droppedEntries: 0 };
  const nextVisualOverrides = payload.visualOverrides || {};
  const visualPartition = partitionFeatureScopedEntries(nextVisualOverrides, normalizedValidFeatureIds);
  const reportMigration = (migratedEntries = 0, migrationMap = {}) => {
    if (onDiscard) {
      for (const id of Object.keys(nextVisualOverrides)) {
        if (!shouldIgnoreInvalidFeatureScopedId(id) && !normalizedValidFeatureIds.has(id) && !(Array.isArray(migrationMap[id]) && migrationMap[id].some(target => normalizedValidFeatureIds.has(target)))) {
          onDiscard(id, []);
        }
      }
    }
    if (typeof onMigration !== "function") return;
    // Colour counts compare saved colour entries only; merged targets are not saved entries.
    const sourceCount = Object.keys(sourceVisualOverrides).length;
    const retainedCount = Object.keys(visualPartition.retained).length - mergedVisual.createdEntries;
    onMigration({
      migratedEntries: migratedEntries + mergedVisual.migratedEntries + mergedAuxiliary.migratedEntries
        + (explicitMigration?.summary.migratedEntries || 0),
      ignoredEntries: Math.max(0, sourceCount - retainedCount - migratedEntries - mergedVisual.migratedEntries)
        + mergedAuxiliary.droppedEntries,
    });
  };
  if (!visualPartition.needsMigration) {
    reportMigration();
    delete payload.scenarioControllersByFeatureId;
    payload.visualOverrides = { ...visualPartition.retained };

    return payload;
  }

  const migrationMap = await loadFeatureMigrationMap({ fetchImpl });
  if (!migrationMap || typeof migrationMap !== "object") {
    reportMigration();
    delete payload.scenarioControllersByFeatureId;
    payload.visualOverrides = { ...visualPartition.retained };

    return payload;
  }

  const visualMigration = remapFeatureScopedEntries(
    payload.visualOverrides,
    normalizedValidFeatureIds,
    migrationMap
  );

  reportMigration(visualMigration.migratedSourceCount, migrationMap);
  delete payload.scenarioControllersByFeatureId;
  payload.visualOverrides = visualMigration.remapped;


  const migratedTotal = visualMigration.migratedSourceCount;
  const droppedTotal = visualMigration.droppedCount;
  if (migratedTotal || droppedTotal) {
    console.info(
      "[Project Import] Feature migration applied.",
      {
        migratedEntries: migratedTotal,
        droppedEntries: droppedTotal,
        visualExpanded: visualMigration.expandedEntryCount,
      }
    );
  }
  return payload;
}

export {
  normalizeOwnerCode,
  normalizeFeatureOwnershipMap,
  hasFeatureOwnershipMap,
  getCanonicalCountryCodeForFeature,
  getFeatureId,
  shouldExcludeScenarioPoliticalFeature,
  seedSovereigntyFromLandData,
  ensureSovereigntyState,
  rebuildOwnerIndex,
  getFeatureOwnerCode,
  setFeatureOwnerCode,
  setFeatureOwnerCodes,
  resetFeatureOwnerCode,
  resetFeatureOwnerCodes,
  resetAllFeatureOwnersToCanonical,
  getFeatureIdsForOwner,


  migrateImportedProjectData,
  loadFeatureMigrationMap,
  loadFeatureMergeLineage,
  migrateFeatureScopedProjectDataToCurrentTopology,
};
