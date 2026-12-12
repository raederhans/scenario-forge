import { yieldToBackground } from "./background_yield.js";
import { getFeatureId } from "./feature_identity.js";
import { getContourCoordinatePrecision } from "./paint_contour_source.js";
import { createPaintContourWorkerClient } from "./paint_contour_worker_client.js";
import { state } from "./state.js";
import { canEditTerritory } from "./territory_edit.js";

const indexes = new WeakMap();

function flatSources() {
  const sources = [];
  const bundle = state.scenarioBundleCacheById?.[state.activeScenarioId];
  // Use the same complete navigation geometry as the globe, even if only
  // one side of a border has been promoted to a detailed editor chunk.
  for (const layer of ["political", "scenario_atlantropa"]) {
    for (const chunk of bundle?.chunkRegistry?.byLayer?.[layer] || []) {
      if (!chunk.globalCoverage || chunk.lod !== "coarse") continue;
      const payload = bundle.chunkPayloadCacheById?.[chunk.id]?.payload
        || state.activeScenarioChunks?.payloadByChunkId?.[chunk.id]?.payload;
      if (payload?.features) sources.push(payload.features);
    }
  }
  const land = state.landDataFull || state.landData;
  if (land?.features) sources.push(land.features);
  if (state.landIndex?.size) sources.push(state.landIndex);
  return sources;
}

// A box per polygon keeps faraway islands out of a mainland query. Include
// both aliases of the dateline and the contour builder's coarse rounding grid.
function polygonBox(rings) {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const point of rings?.[0] || []) {
    const x = point?.[0], y = point?.[1];
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 540 || Math.abs(y) > 90) return null;
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }
  if (west >= east || south >= north) return null;
  return { west: west - .00005, east: east + .00005, south: south - .00005, north: north + .00005 };
}

function eachCell(box, visit) {
  for (let x = Math.floor(box.west); x <= Math.floor(box.east); x++) {
    const column = ((x % 360) + 360) % 360;
    for (let y = Math.floor(box.south); y <= Math.floor(box.north); y++) visit(y * 360 + column);
  }
}

async function buildIndex(sources, check) {
  const parcels = new Map(), cells = new Map();
  let deadline = performance.now() + 6;
  for (const source of sources) {
    for (const entry of source.values()) {
      if (performance.now() >= deadline) {
        await yieldToBackground();
        check();
        deadline = performance.now() + 6;
      }
      if (!entry || entry.selectable === false || entry.borders === false || entry.oceanSurface || entry.alpha <= 0) continue;
      const feature = entry.feature || entry;
      const id = getFeatureId(feature);
      if (parcels.has(id) || !canEditTerritory(id, feature)) continue;
      const geometry = feature.geometry || feature;
      const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
      if (!polygons?.length) continue;
      const parts = [];
      const coordinatePrecision = getContourCoordinatePrecision(geometry);
      for (const rings of polygons) {
        const box = polygonBox(rings);
        if (!box) continue;
        const part = { id, rings, box, coordinatePrecision };
        parts.push(part);
        eachCell(box, key => {
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(part);
        });
      }
      parcels.set(id, parts);
    }
  }
  return { parcels, cells };
}

function touches(a, b) {
  if (a.north < b.south || b.north < a.south) return false;
  const shift = Math.ceil((a.west - b.east) / 360) * 360;
  return a.east >= b.west + shift;
}

async function frontier({ parcels, cells }, selected, check) {
  const parts = new Set();
  let deadline = performance.now() + 6;
  for (const id of selected) {
    for (const part of parcels.get(id) || []) {
      if (performance.now() >= deadline) {
        await yieldToBackground();
        check();
        deadline = performance.now() + 6;
      }
      eachCell(part.box, key => {
        for (const other of cells.get(key)) {
          if (selected.has(other.id) || !touches(part.box, other.box)) continue;
          parts.add(part);
          parts.add(other);
        }
      });
    }
  }
  const features = new Map();
  for (const { id, rings, coordinatePrecision } of parts) {
    if (!features.has(id)) features.set(id, { id, coordinatePrecision, geometry: { type: "MultiPolygon", coordinates: [] } });
    features.get(id).geometry.coordinates.push(rings);
  }
  return [...features.values()];
}

export async function getAdjacentTerritoryIds(ids, { entries, signal } = {}) {
  const { activeScenarioId, sceneGeneration, mapSemanticMode, showScenarioAtlantropa } = state;
  function check() {
    signal?.throwIfAborted();
    if (activeScenarioId !== state.activeScenarioId || sceneGeneration !== state.sceneGeneration
      || mapSemanticMode !== state.mapSemanticMode || showScenarioAtlantropa !== state.showScenarioAtlantropa) {
      throw new DOMException("Territory scene changed", "AbortError");
    }
  }
  check();
  const selected = new Set(ids);
  if (!selected.size) return [];
  const sources = entries ? [entries] : flatSources();
  if (!sources.length) return [];
  const key = sources[0];
  const signature = [activeScenarioId, sceneGeneration, mapSemanticMode, showScenarioAtlantropa, ...sources];
  let index = indexes.get(key);
  if (!index || index.signature.length !== signature.length || signature.some((value, i) => value !== index.signature[i])) {
    index = { signature, ...await buildIndex(sources, check) };
    check();
    indexes.set(key, index);
  }
  const features = await frontier(index, selected, check);
  check();
  if (!features.length) return [];
  // Runtime neighbor rows can include parcels touching at a single corner.
  // Only actual shared contour arcs count, including split edges and enclaves.
  const client = createPaintContourWorkerClient();
  signal?.addEventListener("abort", client.dispose, { once: true });
  try {
    const { featureIds, owners } = await client.build(features, [], { reset: true, nearSeamTolerance: 0 });
    check();
    const adjacent = new Set();
    for (let i = 0; i < owners.length; i += 2) {
      const a = featureIds[owners[i]], b = featureIds[owners[i + 1]];
      if (selected.has(a) !== selected.has(b)) adjacent.add(selected.has(a) ? b : a);
    }
    return [...adjacent];
  } finally {
    signal?.removeEventListener("abort", client.dispose);
    client.dispose();
  }
}
