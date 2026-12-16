#!/usr/bin/env node
// Check the actual navigation shapes, including split parcels and islands.
// A land-only pick conflict is a review signal, never a reason to reassign land.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import "../js/core/scenario_chunk_format_shared.js";
import { getFeatureId } from "../js/core/feature_identity.js";
import { createGlobePicker } from "../js/core/globe/globe_picking.js";
import { findParcelAnchor, getParcelAnchor } from "../js/core/renderer/parcel_anchor.js";
import { getAtlantropaRenderLayer } from "../js/core/renderer/political_feature_policy.js";
import { state } from "../js/core/state.js";
import { canEditTerritory } from "../js/core/territory_edit.js";

const require = createRequire(import.meta.url);
globalThis.d3 = require("../vendor/d3.v7.min.js");
globalThis.topojson = require("../vendor/topojson-client.min.js");
const root = fileURLToPath(new URL("../", import.meta.url));
const { decodeScenarioChunkPayload } = globalThis.__scenarioForgeScenarioChunkFormatShared;

function read(file) {
  const bytes = readFileSync(resolve(root, file));
  return JSON.parse(file.endsWith(".gz") ? gunzipSync(bytes) : bytes);
}

function loadNavigation(scenario) {
  const manifest = read(scenario.manifest_url);
  const chunks = manifest.detail_chunk_manifest_url ? read(manifest.detail_chunk_manifest_url).chunks : [];
  const coarse = layer => chunks.find(row => row.layer === layer && row.lod === "coarse" && row.global_coverage);
  const source = coarse("political")?.url || manifest.runtime_topology_url;
  const { features } = decodeScenarioChunkPayload(read(source));
  const atlantropa = coarse("scenario_atlantropa");
  if (atlantropa) {
    const extra = decodeScenarioChunkPayload(read(atlantropa.url));
    features.push(...extra.features.filter(f => ["land", "shoal", "relief"].includes(getAtlantropaRenderLayer(f))));
  }
  state.activeScenarioId = scenario.scenario_id;
  state.activeScenarioManifest = manifest;
  state.mapSemanticMode = manifest.map_mode || "political";
  state.showScenarioAtlantropa = true;
  state.landDataFull = { type: "FeatureCollection", features };
  const entries = features.map(feature => ({ id: getFeatureId(feature), feature }))
    .filter(({ id, feature }) => canEditTerritory(id, feature));
  if (!entries.length) throw new Error(`No editable parcels in ${source}`);
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) {
    throw new Error(`Duplicate editable IDs in ${source}`);
  }
  return { source, entries };
}

function audit(scenario) {
  const { source, entries } = loadNavigation(scenario);
  const picker = createGlobePicker({ entries });
  const invalid = [], conflicts = [];
  let exteriorCentroids = 0, missedCentroids = 0;
  for (const { id, feature } of entries) {
    const old = d3.geoCentroid(feature);
    if (!d3.geoContains(feature, old)) exteriorCentroids++;
    if (picker.at(old)?.id !== id) missedCentroids++;
    const anchor = getParcelAnchor(feature);
    if (!anchor || !d3.geoContains(feature, anchor)) invalid.push(id);
    const visible = findParcelAnchor(feature, d3, point => picker.at(point)?.id === id);
    if (!visible) conflicts.push({ id, coveringId: anchor ? picker.at(anchor)?.id || null : null });
  }
  const counts = { scenario: scenario.scenario_id, parcels: entries.length,
    exteriorCentroids, exteriorAnchors: invalid.length,
    missedCentroids, landPickConflicts: conflicts.length };
  console.log(counts);
  return { ...counts, source, invalid, conflicts };
}

const registry = read("data/scenarios/index.json");
const reports = registry.public_baseline_ids.map(id => audit(registry.scenarios.find(s => s.scenario_id === id)));
const output = resolve(root, ".runtime/reports/generated");
mkdirSync(output, { recursive: true });
writeFileSync(resolve(output, "parcel-anchors.json"), JSON.stringify({ reports }, null, 2) + "\n");
if (reports.some(row => row.exteriorAnchors > 0)) process.exitCode = 1;
