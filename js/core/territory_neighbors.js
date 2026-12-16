import { yieldToBackground } from "./background_yield.js";
import { getFeatureId } from "./feature_identity.js";
import { getContourCoordinatePrecision } from "./paint_contour_source.js";
import { createPaintContourWorkerClient } from "./paint_contour_worker_client.js";
import { getParcelAnchor } from "./renderer/parcel_anchor.js";
import { state } from "./state.js";
import { canEditTerritory, getTerritoryOwner } from "./territory_edit.js";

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
  const parcels = new Map(), cells = new Map(), parcelByPart = [];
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
        const part = { id, node: String(parcelByPart.length), rings, box, coordinatePrecision };
        parcelByPart.push(id);
        parts.push(part);
        eachCell(box, key => {
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(part);
        });
      }
      if (parts.length) parcels.set(id, { parts, feature });
    }
  }
  return { parcels, cells, parcelByPart, recent: [] };
}

function touches(a, b) {
  if (a.north < b.south || b.north < a.south) return false;
  const shift = Math.ceil((a.west - b.east) / 360) * 360;
  return a.east >= b.west + shift;
}

async function frontier({ parcels, cells }, selected, check, connected) {
  const parts = new Set();
  let deadline = performance.now() + 6;
  for (const id of selected) {
    for (const part of parcels.get(id)?.parts || []) {
      if (performance.now() >= deadline) {
        await yieldToBackground();
        check();
        deadline = performance.now() + 6;
      }
      eachCell(part.box, key => {
        for (const other of cells.get(key)) {
          if ((connected ? part === other : selected.has(other.id)) || !touches(part.box, other.box)) continue;
          parts.add(part);
          parts.add(other);
        }
      });
    }
  }
  const features = new Map();
  for (const part of parts) {
    // A territory can cover both shores of a strait. Traverse individual
    // polygons for connectivity, but keep whole parcels as the unit of editing.
    const { rings, coordinatePrecision } = part;
    const id = connected ? part.node : part.id;
    if (!features.has(id)) features.set(id, { id, coordinatePrecision, geometry: { type: "MultiPolygon", coordinates: [] } });
    features.get(id).geometry.coordinates.push(rings);
  }
  return [...features.values()];
}

function sameList(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

async function getGraph(index, selected, connected, check, signal) {
  // Repeating a ring after removing it is common. Cache only the compact
  // geometry pairs. Re-evaluate ownership for every query, including undo.
  const ids = [...selected];
  const hit = index.recent.findIndex(entry => entry.connected === connected && sameList(entry.ids, ids));
  if (hit !== -1) {
    const [entry] = index.recent.splice(hit, 1);
    index.recent.unshift(entry);
    return entry.graph;
  }
  const features = await frontier(index, selected, check, connected);
  check();
  if (!features.length) return null;
  // Runtime neighbor rows can include parcels touching at a single corner.
  // Only actual shared contour arcs count, including split edges and enclaves.
  const client = createPaintContourWorkerClient();
  signal?.addEventListener("abort", client.dispose, { once: true });
  try {
    const graph = await client.build(features, [], { reset: true, adjacencyOnly: true, nearSeamTolerance: 0 });
    check();
    index.recent.unshift({ ids, connected, graph });
    if (index.recent.length > 6) index.recent.pop();
    return graph;
  } finally {
    signal?.removeEventListener("abort", client.dispose);
    client.dispose();
  }
}

function pickedPart(parcel, coordinates) {
  if (parcel.parts.length === 1) return parcel.parts[0].node;
  const d3 = globalThis.d3;
  const point = coordinates || getParcelAnchor(parcel.feature);
  if (!d3?.geoContains || !point?.every(Number.isFinite)) return null;
  // If a detailed pick doesn't belong to any navigation polygon, keep the
  // seed alone. Guessing another island could select a distant mainland.
  return parcel.parts.find(({ rings }) =>
    d3.geoContains({ type: "Polygon", coordinates: rings }, point))?.node ?? null;
}

function connectedComponent(seedNode, selected, graph, parcelByPart) {
  const neighbors = new Map();
  function link(a, b) {
    if (!neighbors.has(a)) neighbors.set(a, []);
    neighbors.get(a).push(b);
  }
  const { featureIds, owners } = graph;
  for (let i = 0; i < owners.length; i += 2) {
    const a = featureIds[owners[i]], b = featureIds[owners[i + 1]];
    if (selected.has(parcelByPart[a]) && selected.has(parcelByPart[b])) { link(a, b); link(b, a); }
  }
  const reached = new Set([seedNode]);
  const parcels = new Set();
  for (const id of reached) {
    parcels.add(parcelByPart[id]);
    for (const next of neighbors.get(id) || []) reached.add(next);
  }
  return [...parcels];
}

async function queryParcels(ids, { entries, signal, sameOwner = false, coordinates }, connected) {
  const { activeScenarioId, sceneGeneration, mapSemanticMode, showScenarioAtlantropa, colorRevision } = state;
  const sources = entries ? [entries] : flatSources();
  const sizes = sources.map(source => source.length ?? source.size);
  function check() {
    signal?.throwIfAborted();
    if (activeScenarioId !== state.activeScenarioId || sceneGeneration !== state.sceneGeneration
      || mapSemanticMode !== state.mapSemanticMode || showScenarioAtlantropa !== state.showScenarioAtlantropa
      || ((sameOwner || connected) && colorRevision !== state.colorRevision)
      || (!entries && !sameList(sources, flatSources()))
      || sources.some((source, i) => (source.length ?? source.size) !== sizes[i])) {
      throw new DOMException("Territory scene changed", "AbortError");
    }
  }
  check();
  const selected = new Set(ids);
  if (!selected.size || !sources.length) return [];
  const key = sources[0];
  const signature = [activeScenarioId, sceneGeneration, mapSemanticMode, showScenarioAtlantropa, ...sources, ...sizes];
  let index = indexes.get(key);
  if (!index || !sameList(signature, index.signature)) {
    index = { signature, ...await buildIndex(sources, check) };
    check();
    indexes.set(key, index);
  }
  const owner = id => getTerritoryOwner(id, index.parcels.get(id)?.feature);
  const seed = ids[0];
  let seedNode;
  if (connected) {
    if (!index.parcels.has(seed)) return [];
    const code = owner(seed);
    if (!code) return [];
    seedNode = pickedPart(index.parcels.get(seed), coordinates);
    if (seedNode == null) return [seed];
    // Include all parts and third-party neighbors in the noding pass. A
    // disputed or multiply occupied edge must not turn into a false bridge
    // merely because one of its owners is outside the requested country.
    selected.clear();
    let deadline = performance.now() + 6;
    for (const id of index.parcels.keys()) {
      if (performance.now() >= deadline) {
        await yieldToBackground();
        check();
        deadline = performance.now() + 6;
      }
      if (owner(id) === code) selected.add(id);
    }
    if (selected.size === 1) return [seed];
  }
  const graph = await getGraph(index, selected, connected, check, signal);
  check();
  if (!graph) return connected ? [seed] : [];
  if (connected) return connectedComponent(seedNode, selected, graph, index.parcelByPart);
  const { featureIds, owners } = graph;
  const adjacent = new Set();
  for (let i = 0; i < owners.length; i += 2) {
    const a = featureIds[owners[i]], b = featureIds[owners[i + 1]];
    if (selected.has(a) === selected.has(b)) continue;
    if (sameOwner && (!owner(a) || owner(a) !== owner(b))) continue;
    adjacent.add(selected.has(a) ? b : a);
  }
  return [...adjacent];
}

export function getAdjacentTerritoryIds(ids, options = {}) {
  return queryParcels(ids, options, false);
}

export function getContiguousTerritoryIds(seed, options = {}) {
  return queryParcels([seed], options, true);
}
