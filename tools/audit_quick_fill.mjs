#!/usr/bin/env node
// Audit the same resolver used by map double-clicks against published metadata.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { createQuickFillHierarchyResolver, getQuickFillHierarchy, getQuickFillHierarchyIndex } from "../js/core/quick_fill_hierarchy.js";
import { createPoliticalCollectionOwner } from "../js/core/renderer/political_collection_owner.js";
import { createRuntimePoliticalFeaturePolicy, getAtlantropaRenderLayer } from "../js/core/renderer/political_feature_policy.js";
import { getCountryCode as countryOf, getFeatureId as idOf } from "../js/core/feature_identity.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const actualPath = (relative) => {
  const requested = path.join(root, relative);
  return path.basename(requested) === "runtime_topology.topo.json" && !existsSync(requested) && existsSync(`${requested}.gz`)
    ? `${requested}.gz` : requested;
};
const read = (relative) => {
  const source = actualPath(relative);
  const bytes = readFileSync(source);
  return JSON.parse(source.endsWith(".gz") ? gunzipSync(bytes).toString("utf8") : bytes.toString("utf8"));
};
const hash = (relative) => createHash("sha256").update(readFileSync(actualPath(relative))).digest("hex");
const hierarchy = read("data/hierarchy.json");

function loadSnapshot(scenarioId) {
  const manifest = scenarioId ? read(`data/scenarios/${scenarioId}/manifest.json`) : {};
  const source = manifest.runtime_topology_url || "data/europe_topology.runtime_political_v1.json";
  const { political, scenario_atlantropa } = read(source).objects;
  const compact = ({ properties, id }) => ({ properties, id });
  const atlantropa = (scenario_atlantropa?.geometries || []).map(compact);
  const features = political.geometries.map(compact);
  return { source, features, atlantropa, manifest,
    owners: manifest.owners_url ? read(manifest.owners_url).owners : {},
    districts: manifest.district_groups_url ? read(manifest.district_groups_url) : null };
}

function auditSnapshot(scenarioId = "", showScenarioAtlantropa = true) {
  const snapshot = loadSnapshot(scenarioId);
  if (showScenarioAtlantropa) {
    snapshot.features.push(...snapshot.atlantropa.filter(feature =>
      ["land", "shoal", "relief"].includes(getAtlantropaRenderLayer(feature))));
  }
  const state = { showScenarioAtlantropa, scenarioAtlantropaData: { features: snapshot.atlantropa },
    activeScenarioId: scenarioId, hierarchyData: hierarchy, landIndex: new Map(), countryToFeatureIds: new Map(),
    scenarioBaselineOwnersByFeatureId: Object.freeze({ ...snapshot.owners }), scenarioDistrictGroupsData: snapshot.districts, activeScenarioManifest: snapshot.manifest,
    mapSemanticMode: snapshot.manifest.map_mode || "political" };
  const visibility = createRuntimePoliticalFeaturePolicy(state);
  const effectiveHierarchy = getQuickFillHierarchy(state);
  const hierarchyIndex = getQuickFillHierarchyIndex(effectiveHierarchy);
  const collection = createPoliticalCollectionOwner({ state, helpers: {
    getFeatureId: idOf, getFeatureCountryCodeNormalized: countryOf,
    isPoliticalInteractionRenderableFeature: visibility.isPoliticalInteractionRenderableFeature,
  } });
  state.landDataFull = { type: "FeatureCollection", features: snapshot.features.filter(feature =>
    !visibility.shouldExcludeRuntimeOnlyShellFallbackPoliticalFeature(feature, idOf(feature))) };
  state.landData = collection.buildInteractiveLandData(state.landDataFull);
  const fullIds = new Set();
  const rawByCountry = new Map();
  let duplicateIds = 0;
  for (const feature of snapshot.features) {
    const id = idOf(feature); const country = countryOf(feature);
    if (!id) continue;
    if (fullIds.has(id)) duplicateIds++;
    fullIds.add(id);
    rawByCountry.set(country, (rawByCountry.get(country) || 0) + 1);
  }
  for (const feature of state.landData.features) {
    const id = idOf(feature); const country = countryOf(feature);
    state.landIndex.set(id, feature);
    if (!state.countryToFeatureIds.has(country)) state.countryToFeatureIds.set(country, []);
    state.countryToFeatureIds.get(country).push(id);
  }
  const resolver = createQuickFillHierarchyResolver(state, {
    getAdmin1Group: (feature) => String(feature?.properties?.admin1_group || "").trim(),
    getFeatureCountryCodeNormalized: countryOf,
    shouldExcludePoliticalInteractionFeature: visibility.shouldExcludePoliticalInteractionFeature,
  });
  const countries = [];
  const checkedOwners = new Set();
  const readyByLevel = {};
  const countryFailures = [];
  for (const [country, rawCount] of rawByCountry) {
    const ids = state.countryToFeatureIds.get(country) || [];
    const levels = ["parent", ...Array.from(hierarchyIndex.countries.get(country)?.levels.keys() || []).filter((level) => level !== "parent").map((level) => `level:${level}`)];
    if (scenarioId && state.mapSemanticMode !== "blank") {
      for (const id of ids) {
        const tag = state.scenarioBaselineOwnersByFeatureId[id];
        if (!tag || checkedOwners.has(tag)) continue;
        checkedOwners.add(tag);
        const resolution = resolver.resolve(state.landIndex.get(id), id, "country");
        if (resolution.status !== "ready") {
          countryFailures.push({ tag, status: resolution.status, missing: resolution.missingIds?.slice(0, 5) });
        }
      }
    }
    const countsByLevel = {};
    const examples = {};
    for (const scope of levels) {
      const counts = {};
      for (const id of ids) {
        const resolution = resolver.resolve(state.landIndex.get(id), id, scope);
        if (scope === "parent" && resolution.status === "ready") {
          readyByLevel[resolution.level] = (readyByLevel[resolution.level] || 0) + 1;
        }
        counts[resolution.status] = (counts[resolution.status] || 0) + 1;
        if (resolution.status === "ready" && resolution.singleton) counts.singleton = (counts.singleton || 0) + 1;
        if (resolution.status !== "ready" && !examples[resolution.status]) {
          examples[resolution.status] = id;
          if (resolution.missingIds) examples.missing_ids = resolution.missingIds.slice(0, 5);
        }
      }
      countsByLevel[scope] = counts;
    }
    const counts = countsByLevel.parent;
    const category = !ids.length ? "no_interactive_leaves"
      : counts.ready === ids.length ? (counts.singleton === ids.length ? "singleton_parents" : "usable_parent")
        : counts.scenario_level_unavailable === ids.length ? "scenario_policy_disabled"
          : counts.no_parent_level === ids.length ? "no_parent_level" : "partial_or_broken";
    countries.push({ country, category, raw_features: rawCount, interactive_leaves: ids.length,
      excluded_helpers: rawCount - ids.length, levels: countsByLevel, examples });
  }
  const hierarchyOrphans = Object.entries(effectiveHierarchy.groups || {}).flatMap(([group, members]) => members.filter((id) => !fullIds.has(id)).map((id) => ({ group, id })));
  const totals = { interactive_leaves: 0, ready: 0, singleton: 0 };
  for (const row of countries) {
    totals.interactive_leaves += row.interactive_leaves;
    for (const [key, count] of Object.entries(row.levels.parent)) totals[key] = (totals[key] || 0) + count;
  }
  return { totals, ready_by_level: readyByLevel, owner_groups_checked: checkedOwners.size, owner_group_failures: countryFailures, scenario: scenarioId || "default", source: snapshot.source, source_sha256: hash(snapshot.source),
    duplicate_feature_ids: duplicateIds, hierarchy_orphan_count: hierarchyOrphans.length,
    hierarchy_orphan_examples: hierarchyOrphans.slice(0, 20), countries: countries.sort((a, b) => a.country.localeCompare(b.country)) };
}

const snapshots = ["", ...read("data/scenarios/index.json").public_baseline_ids].map(id => auditSnapshot(id));
const hidden = auditSnapshot("tno_1962", false);
const report = { version: 1, audit_kind: "metadata_and_resolver_not_browser_replay", hierarchy_sha256: hash("data/hierarchy.json"), snapshots, atlantropa_hidden: hidden };
const outputDir = path.join(root, ".runtime/reports/generated");
mkdirSync(outputDir, { recursive: true });
writeFileSync(path.join(outputDir, "quick-fill-support.json"), JSON.stringify(report, null, 2) + "\n");
const majors = ["CN", "FR", "DE", "US", "GB", "IN", "RU", "CA", "MX", "JP", "BR", "AU", "PL", "UA"];
const lines = ["# Quick-fill support audit", "",
  "Full metadata and resolver results with scenario splits, merges and visible Atlantropa. No browser replay.", "",
  "| Snapshot | Interactive leaves | Ready parent | Of which singleton | Missing membership | Waiting for data |",
  "|---|---:|---:|---:|---:|---:|"];
for (const { scenario, totals } of snapshots) {
  lines.push(`| ${scenario} | ${totals.interactive_leaves} | ${totals.ready} | ${totals.singleton} | ${totals.missing_membership || 0} | ${totals.loading || 0} |`);
}
lines.push("", "| Snapshot | Owners with editable parcels | Failed country fills |", "|---|---:|---:|");
for (const snapshot of [...snapshots, { ...hidden, scenario: "tno_1962 (Atlantropa hidden)" }].filter(item => item.owner_groups_checked)) {
  lines.push(`| ${snapshot.scenario} | ${snapshot.owner_groups_checked} | ${snapshot.owner_group_failures.length} |`);
}
lines.push("", "| Snapshot | Country | Interactive leaves | Ready parent | Excluded helpers | Status |", "|---|---|---:|---:|---:|---|");
for (const snapshot of snapshots) {
  for (const row of snapshot.countries.filter((row) => majors.includes(row.country))) {
    lines.push(`| ${snapshot.scenario} | ${row.country} | ${row.interactive_leaves} | ${row.levels.parent.ready || 0} | ${row.excluded_helpers} | ${row.category} |`);
  }
}
lines.push("", "## Intermediate levels", "");
for (const country of ["FR", "CN"]) {
  const row = snapshots[0].countries.find((entry) => entry.country === country);
  lines.push(`- ${country}: \`${JSON.stringify(row.levels)}\``);
}
writeFileSync(path.join(outputDir, "quick-fill-support.md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));
if ([...snapshots, hidden].some((snapshot) => snapshot.duplicate_feature_ids || snapshot.totals.loading || snapshot.owner_group_failures.length)) {
  process.exitCode = 1;
}
