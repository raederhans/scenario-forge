import { attachTransportCorridors } from "./transport_corridors.js";
import { getTransportAsset } from "./data_service.js";
import { resolveTransportManifestUrl } from "./runtime_asset_registry.js";
import {
  MAIN_MAP_CONSUMER_KEYS_BY_FAMILY,
  createTransportPackSourceGateReport,
  getTargetMainMapPackMeta,
} from "./transport_pack_resolver.js";

export function createDefaultTransportCountryOverlayState() {
  return { packsById: {} };
}

function decodeTopologyCollection(payload, objectName, topojsonClient = globalThis.topojson) {
  const object = payload?.objects?.[objectName];
  if (!object || !topojsonClient || typeof topojsonClient.feature !== "function") {
    throw new Error(`Transport country overlay topology is missing object ${objectName}.`);
  }
  const collection = topojsonClient.feature(payload, object);
  if (!Array.isArray(collection?.features)) {
    throw new Error(`Transport country overlay topology object ${objectName} did not decode to a FeatureCollection.`);
  }
  return attachTransportCorridors(collection, object);
}

async function loadLayerCollection({ manifest, key, topojsonClient }) {
  const path = manifest.paths.preview[key];
  const payload = await getTransportAsset(path, {
    cachePolicy: "no-cache",
    label: `transport-country-overlay:${key}:preview`,
  });
  if (key === "roads" || key === "railways") {
    return decodeTopologyCollection(payload, key, topojsonClient);
  }
  if (!Array.isArray(payload?.features)) {
    throw new Error(`Transport country overlay ${key} payload is not a FeatureCollection.`);
  }
  if (key === "rail_stations_major") {
    for (const index of manifest.preview_artifacts?.rail_stations_major?.interchange_indices || []) {
      payload.features[index].isInterchange = true;
    }
  }
  return {
    type: "FeatureCollection",
    features: payload.features,
  };
}

export async function loadTransportCountryPack(packId, {
  topojsonClient = globalThis.topojson,
} = {}) {
  const meta = getTargetMainMapPackMeta(packId);
  if (!meta) {
    throw new Error(`Unknown transport country overlay pack: ${packId}`);
  }
  const manifestUrl = resolveTransportManifestUrl(meta.packId);
  const manifest = await getTransportAsset(manifestUrl, {
    cachePolicy: "no-cache",
    label: `transport-country-overlay-manifest:${meta.packId}`,
  });
  const gateReport = createTransportPackSourceGateReport(meta.packId, manifest);
  if (!gateReport.passed) {
    throw new Error(`Transport country overlay pack ${meta.packId} failed source gate: ${gateReport.reasons.join(", ")}`);
  }
  const collectionsByLayer = {};
  for (const key of MAIN_MAP_CONSUMER_KEYS_BY_FAMILY[meta.family]) {
    collectionsByLayer[key] = await loadLayerCollection({ manifest, key, topojsonClient });
  }
  return collectionsByLayer;
}
