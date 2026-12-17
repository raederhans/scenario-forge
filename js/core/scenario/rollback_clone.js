// Published topology arcs and decoded map coordinates are immutable across
// chunk replacement and scenario activation. Walk only the standard geometry
// paths, never feature properties, registry metadata or editable project data.
function publishedCoordinateFields(state) {
  const fields = new WeakMap();
  function geometry(value) {
    if (value?.type === "GeometryCollection" && Array.isArray(value.geometries)) {
      value.geometries.forEach(geometry);
    } else if (Array.isArray(value?.coordinates)) {
      fields.set(value, "coordinates");
    }
  }
  function layer(value) {
    if (value?.type === "Topology" && Array.isArray(value.arcs)) {
      fields.set(value, "arcs");
    } else if (value?.type === "FeatureCollection" && Array.isArray(value.features)) {
      for (const feature of value.features) geometry(feature?.geometry);
    }
  }
  for (const value of new Set([
    state.defaultRuntimePoliticalTopology, state.scenarioRuntimeTopologyData,
    state.runtimePoliticalTopology, state.topologyDetail, state.runtimePoliticalFeatureCollectionSeed,
    state.scenarioLandMaskData, state.scenarioContextLandMaskData, state.scenarioWaterRegionsData,
    state.scenarioSpecialRegionsData, state.scenarioAtlantropaData, state.scenarioReliefOverlaysData,
    state.scenarioEraRailwaysData, state.scenarioPoliticalChunkData, state.scenarioPoliticalVisibleChunkData,
    ...Object.values(state.activeScenarioChunks?.payloadByChunkId || {}).map(entry => entry?.payload),
    ...Object.values(state.activeScenarioChunks?.mergedLayerPayloads || {}),
  ])) layer(value);
  geometry(state.activeScenarioMeshPack?.meshes?.opening_owner_borders);
  return fields;
}

// One capture reuses topology/container objects. Other arrays remain value copies,
// matching cloneScenarioStateValue: indexing every coordinate in a WeakMap
// costs more than copying those small arrays and retains them until capture ends.
export function createScenarioRollbackClone(publishedMapState = null) {
  const sharedFields = publishedMapState && publishedCoordinateFields(publishedMapState);
  const copies = new WeakMap();
  function clone(value) {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(clone);
    const existing = copies.get(value);
    if (existing !== undefined) return existing;
    const copy = value instanceof Date ? new Date(value.getTime())
      : value instanceof Map ? new Map()
      : value instanceof Set ? new Set()
      : {};
    copies.set(value, copy);
    if (value instanceof Map) {
      for (const [key, entry] of value) copy.set(clone(key), clone(entry));
    } else if (value instanceof Set) {
      for (const entry of value) copy.add(clone(entry));
    } else if (!(value instanceof Date)) {
      const sharedField = sharedFields?.get(value);
      for (const key of Object.keys(value)) {
        copy[key] = key === sharedField ? value[key] : clone(value[key]);
      }
    }
    return copy;
  }
  return clone;
}
