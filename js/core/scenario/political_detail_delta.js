import { getFeatureId } from "../feature_identity.js";

export function resolvePoliticalDeltaBase(bundle, chunk) {
  const base = bundle.chunkRegistry?.byLayer?.political?.find((item) => item.id === chunk.deltaBaseId);
  if (chunk.layer !== "political" || chunk.lod !== "detail" || chunk.dataFormat !== "political-detail-delta-v1"
      || !base || base.id === chunk.id || base.lod !== "coarse" || !base.globalCoverage || base.deltaBaseId
      || !chunk.geometrySetId || chunk.geometrySetId !== base.geometrySetId) {
    throw new Error(`Invalid political geometry dependency for ${chunk.id}.`);
  }
  return base;
}

export function decodePoliticalDetailDelta(data, chunk, base) {
  if (!chunk.deltaBaseId) {
    if (data?.type === "PoliticalDetailDelta" || chunk.dataFormat === "political-detail-delta-v1"
        || (chunk.geometrySetId && (data?.geometry_set_id !== chunk.geometrySetId || !Array.isArray(data.features)))) {
      throw new Error(`Political geometry version mismatch for ${chunk.id}.`);
    }
    return data;
  }
  const collection = data?.collection;
  if (data?.type !== "PoliticalDetailDelta" || data.version !== 1 || data.chunk_id !== chunk.id
      || data.base_id !== chunk.deltaBaseId || data.geometry_set_id !== chunk.geometrySetId
      || base?.geometry_set_id !== chunk.geometrySetId || !Array.isArray(base?.features)
      || collection?.type !== "FeatureCollection" || !Array.isArray(collection.features)
      || (chunk.featureCount > 0 && chunk.featureCount !== collection.features.length)) {
    throw new Error(`Political detail delta version or base mismatch for ${chunk.id}.`);
  }
  const features = collection.features.map((feature) => {
    const geometry = feature.geometry;
    if (geometry === null || ((geometry?.type === "Polygon" || geometry?.type === "MultiPolygon")
        && Array.isArray(geometry.coordinates))) {
      return feature;
    }
    const source = Number.isSafeInteger(geometry) && geometry >= 0 ? base.features[geometry] : null;
    const id = getFeatureId(feature);
    if (!id || !Array.isArray(source?.geometry?.coordinates) || getFeatureId(source) !== id) {
      throw new Error(`Invalid political geometry reference in ${chunk.id}.`);
    }
    // Contour precision belongs to the geometry object, not its immutable
    // coordinates. Keep the two wrappers independent across LOD transitions.
    const restored = { ...feature, geometry: { ...source.geometry } };
    if (!Object.hasOwn(restored, "sphericalArea") && Number.isFinite(source.sphericalArea)) {
      Object.defineProperty(restored, "sphericalArea", { value: source.sphericalArea, configurable: true, writable: true });
    }
    return restored;
  });
  return { ...collection, features };
}
