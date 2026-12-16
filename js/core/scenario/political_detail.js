import { isRegionalScenario } from "./scenario_region.js";

export const DETAIL_POLITICAL_MIN_FEATURES = 1000;

export function usesStandalonePoliticalTopology(manifest) {
  return !!manifest?.runtime_topology_url && !manifest.detail_chunk_manifest_url
    && !manifest.runtime_meta_url && !manifest.runtime_bootstrap_topology_url && !manifest.startup_topology_url;
}

// A full scenario topology is its own political detail source. Never infer
// completeness from whichever parcels happen to be visible at the moment.
// Explicit detail variants and partial bootstraps keep their usual fallback.
export function hasCompleteScenarioDetail(manifest, topology) {
  if (!manifest?.scenario_id || !usesStandalonePoliticalTopology(manifest)
    || manifest.detail_source || isRegionalScenario(manifest)) return false;
  const search = globalThis.location?.search;
  if (search) {
    const params = new URLSearchParams(search);
    if (params.get("detail_source") || params.get("topology_variant")) return false;
  }
  const expected = Number(manifest.summary?.feature_count);
  const political = topology?.objects?.political;
  return Number.isSafeInteger(expected) && expected >= DETAIL_POLITICAL_MIN_FEATURES
    && topology?.type === "Topology" && Array.isArray(topology.arcs) && topology.arcs.length > 0
    && political?.type === "GeometryCollection" && Array.isArray(political.geometries)
    && political.geometries.length === expected;
}

export function usesScenarioPoliticalBorders(state) {
  const manifest = state.activeScenarioManifest;
  return isRegionalScenario(manifest) || (state.activeScenarioId === manifest?.scenario_id
    && hasCompleteScenarioDetail(manifest, state.scenarioRuntimeTopologyData));
}
