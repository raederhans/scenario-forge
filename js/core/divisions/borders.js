import { normalizeCountryCodeAlias } from "../country_code_aliases.js";
import { getFeatureId, isFallbackParcelId } from "../feature_identity.js";
import { getEffectiveBorderResolver } from "../effective_country_membership.js";
import { buildPaintContourGraph } from "../renderer/paint_contour_graph.js";
import { createContourWaterQuery, packContourWaterMask } from "../renderer/paint_contour_water_mask.js";
import { isScenarioWaterLikeFeature } from "../scenario/scenario_runtime_queries.js";
import { closestPointOnBorderPath } from "./front_border_geometry.js";

// Index the shared vertices to roughly metre precision, keeping +180 and -180
// as separate endpoints so a chain cannot jump across the world.
const PRECISION = 1e5;
const ROW_WIDTH = 360 * PRECISION + 1;
const CELL_SIZE = 4;
const EDGE_CELL_SIZE = 0.25;
const MIN_LENGTH_KM = 0.25;
const MAX_LINE_POINTS = 128;
const MAX_CACHED_COUNTRIES = 3;
const MAX_CACHED_PAIRS = 4;
const MAX_SEAM_FEATURES = 280;
const NEAR_SEAM_TOLERANCE = 0.03;
const FEDERAL_SUBJECTS = new Set(["union_republic", "autonomous_republic"]);
const byState = new WeakMap();
const decodedTopologies = new WeakMap();
const maskPartsBySource = new WeakMap();

function boundaryLineage(state, ownerTag) {
  const tags = [ownerTag];
  let tag = ownerTag;
  while (tag) {
    const subject = state?.scenarioCountriesByTag?.[tag];
    if (!FEDERAL_SUBJECTS.has(subject?.subject_kind)) break;
    const parent = normalizeCountryCodeAlias(subject.parent_owner_tag);
    if (!parent) break;
    if (tags.includes(parent)) return [ownerTag];
    tags.push(parent);
    tag = parent;
  }
  return tags;
}

export function boundaryIncludes(state, nationTag, ownerTag) {
  const nation = normalizeCountryCodeAlias(nationTag);
  const owner = normalizeCountryCodeAlias(ownerTag);
  return !!(nation && owner && boundaryLineage(state, owner).includes(nation));
}

function basePoliticalFeatures(state) {
  const scenarioId = state.activeScenarioId;
  const runtime = state.activeScenarioChunks;
  if (scenarioId && runtime?.scenarioId === scenarioId) {
    const registry = state.scenarioBundleCacheById?.[scenarioId]?.chunkRegistry?.byLayer?.political || [];
    for (const chunk of registry) {
      const payload = runtime.payloadByChunkId?.[chunk.id]?.payload;
      // The complete base keeps the same subdivision on both sides of an edge,
      // even when the active viewport overlays one side with a different LOD.
      if (chunk.globalCoverage && chunk.lod === "coarse" && payload?.features?.length) {
        return payload.features;
      }
    }
  }
  const sceneScenarioId = state.sceneSnapshot?.sceneScenarioId;
  if (scenarioId && sceneScenarioId && sceneScenarioId !== scenarioId) return null;
  if (state.scenarioPoliticalChunkData?.globalCoverage && state.scenarioPoliticalChunkData.features?.length) {
    return state.scenarioPoliticalChunkData.features;
  }
  const land = state.landData?.features?.length ? state.landData : state.landDataFull;
  if (land?.features?.length) return land.features;

  const topology = [state.runtimePoliticalTopology, state.scenarioRuntimeTopologyData, state.topologyPrimary, state.topology]
    .find(candidate => candidate?.objects?.political);
  const object = topology?.objects?.political;
  if (!object || typeof globalThis.topojson?.feature !== "function") return null;
  if (!decodedTopologies.has(topology)) {
    const result = globalThis.topojson.feature(topology, object);
    decodedTopologies.set(topology, result.type === "Feature" ? [result] : result.features);
  }
  return decodedTopologies.get(topology);
}

function isEligibleLand(feature, id) {
  const properties = feature.properties || {};
  return properties.interactive !== false
    && properties.scenario_helper_kind !== "shell_fallback"
    && properties.detail_tier !== "antarctic_sector"
    && !isFallbackParcelId(id)
    && properties.atl_surface_kind !== "sea"
    && properties.atl_color_rule !== "atlantropa_sea"
    && !isScenarioWaterLikeFeature(feature, id);
}

function pointKey(point) {
  const [lon, lat] = point || [];
  if (!Number.isFinite(lon) || !Number.isFinite(lat)
    || Math.abs(lon) > 180.000001 || Math.abs(lat) > 90.000001) return -1;
  return Math.round((180 + lon) * PRECISION) + Math.round((90 + lat) * PRECISION) * ROW_WIDTH;
}

function shortLongitudeDelta(delta) {
  return delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta;
}

function measureRing(points, hole) {
  if (!Array.isArray(points) || points.length < 4) return null;
  let west = 180, east = -180, south = 90, north = -90, area = 0;
  let prior = points.at(-1);
  for (const point of points) {
    const [lon, lat] = point || [];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    area += shortLongitudeDelta(lon - prior[0]) * (lat + prior[1]);
    prior = point;
  }
  if (!area) return null;
  return { points, side: hole === (area > 0) ? 1 : -1, west, east, south, north };
}

function groupRings(state, features) {
  const groups = new Map();
  const resolveOwner = getEffectiveBorderResolver(state);
  for (const feature of features || []) {
    const id = getFeatureId(feature);
    if (!id || !isEligibleLand(feature, id)) continue;
    const owner = resolveOwner(id, feature);
    if (!owner) continue;
    const geometry = feature.geometry;
    const polygons = geometry?.type === "Polygon" ? [geometry.coordinates]
      : geometry?.type === "MultiPolygon" ? geometry.coordinates : [];
    if (!groups.has(owner)) groups.set(owner, []);
    const rings = groups.get(owner);
    for (const polygon of polygons || []) {
      (polygon || []).forEach((ring, i) => {
        const measured = measureRing(ring, i > 0);
        if (measured) rings.push({ ...measured, id, feature });
      });
    }
  }
  return groups;
}

function visitRingEdges({ points, side }, visit) {
  let a = points.at(-1), keyA = pointKey(a);
  for (const b of points) {
    const keyB = pointKey(b);
    if (keyA >= 0 && keyB >= 0 && keyA !== keyB && Math.abs(b[0] - a[0]) <= 180) {
      if (keyA < keyB) visit(keyA, keyB, a, b, side > 0 ? 1 : 2);
      else visit(keyB, keyA, b, a, side > 0 ? 2 : 1);
    }
    a = b;
    keyA = keyB;
  }
}

function visitCells({ west, south, east, north }, visitor) {
  for (let y = Math.floor(south / CELL_SIZE); y <= Math.floor(north / CELL_SIZE); y++) {
    for (let x = Math.floor(west / CELL_SIZE); x <= Math.floor(east / CELL_SIZE); x++) {
      if (visitor(x + y * 128)) return true;
    }
  }
  return false;
}

function visitEdgeCells(a, b, visitor) {
  const west = Math.floor(Math.min(a[0], b[0]) / EDGE_CELL_SIZE);
  const east = Math.floor(Math.max(a[0], b[0]) / EDGE_CELL_SIZE);
  const south = Math.floor(Math.min(a[1], b[1]) / EDGE_CELL_SIZE);
  const north = Math.floor(Math.max(a[1], b[1]) / EDGE_CELL_SIZE);
  if ((east - west + 1) * (north - south + 1) > 1024) return;
  for (let y = south; y <= north; y++) {
    for (let x = west; x <= east; x++) visitor(x + y * 2048);
  }
}

// Some tiles split the same straight boundary at different vertices. Split
// the shared span by exact collinearity without bridging a geographic gap.
function overlapOnEdge(edge, a, b, side) {
  const dx = edge.b[0] - edge.a[0], dy = edge.b[1] - edge.a[1];
  const x1 = a[0] - edge.a[0], y1 = a[1] - edge.a[1];
  const x2 = b[0] - edge.a[0], y2 = b[1] - edge.a[1];
  const norm = dx * dx + dy * dy;
  const tolerance = 1e-8 * Math.sqrt(norm);
  if (Math.abs(dx * y1 - dy * x1) > tolerance || Math.abs(dx * y2 - dy * x2) > tolerance) return null;
  const t1 = (dx * x1 + dy * y1) / norm, t2 = (dx * x2 + dy * y2) / norm;
  const foreignSide = t1 <= t2 ? side : 3 - side;
  if (foreignSide === edge.side) return null;
  const from = Math.max(0, Math.min(t1, t2)), to = Math.min(1, Math.max(t1, t2));
  return from < to ? [from, to] : null;
}

function addContact(edge, owner, from, to) {
  (edge.contacts ||= []).push({ owner, from, to });
}

function visitContacts(edge, visitor) {
  if (!edge.contacts) return;
  if (edge.contacts.length === 1) {
    const { owner, from, to } = edge.contacts[0];
    visitor(owner, from, to);
    return;
  }
  const events = edge.contacts.flatMap(({ owner, from, to }) => [
    { owner, at: from, delta: 1 }, { owner, at: to, delta: -1 },
  ]).sort((a, b) => a.at - b.at);
  const coverage = new Map();
  let previous = 0;
  for (const { owner, at, delta } of events) {
    if (at > previous && coverage.size === 1) visitor(coverage.keys().next().value, previous, at);
    const count = (coverage.get(owner) || 0) + delta;
    if (count) coverage.set(owner, count);
    else coverage.delete(owner);
    previous = at;
  }
}

function edgePoint(edge, t) {
  if (t === 0) return edge.a;
  if (t === 1) return edge.b;
  return [edge.a[0] + (edge.b[0] - edge.a[0]) * t, edge.a[1] + (edge.b[1] - edge.a[1]) * t];
}

function traceChains(edges) {
  const atPoint = new Map();
  for (const edge of edges) {
    for (const key of [edge.keyA, edge.keyB]) {
      if (!atPoint.has(key)) atPoint.set(key, []);
      atPoint.get(key).push(edge);
    }
  }
  const visited = new Set();
  const lines = [];
  function walk(first, start) {
    let edge = first;
    let key = start;
    const points = [key === edge.keyA ? edge.a : edge.b];
    while (edge && !visited.has(edge)) {
      visited.add(edge);
      const forward = key === edge.keyA;
      points.push(forward ? edge.b : edge.a);
      key = forward ? edge.keyB : edge.keyA;
      const exits = atPoint.get(key);
      edge = exits.length === 2 ? exits.find(candidate => !visited.has(candidate)) : null;
    }
    const length = lineLength(points);
    if (length >= MIN_LENGTH_KM) lines.push({ length, points });
  }
  for (const [key, incident] of atPoint) {
    if (incident.length === 2) continue;
    for (const edge of incident) if (!visited.has(edge)) walk(edge, key);
  }
  for (const edge of edges) if (!visited.has(edge)) walk(edge, edge.keyA);
  return lines.sort((a, b) => b.length - a.length);
}

export function lineLength(points) {
  let degrees = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    degrees += Math.hypot((b[0] - a[0]) * Math.cos((a[1] + b[1]) * Math.PI / 360), b[1] - a[1]);
  }
  return degrees * 111.195;
}

function findBorders(state, groups, nationTag) {
  const selected = new Set([...groups.keys()].filter(owner => boundaryIncludes(state, nationTag, owner)));
  if (!selected.size) return new Map();
  const byStart = new Map(), cells = new Set();
  for (const owner of selected) {
    for (const ring of groups.get(owner)) {
      visitCells(ring, key => { cells.add(key); });
      visitRingEdges(ring, (keyA, keyB, a, b, side) => {
        if (!byStart.has(keyA)) byStart.set(keyA, new Map());
        const bucket = byStart.get(keyA);
        const edge = bucket.get(keyB);
        if (edge) edge.side |= side;
        else bucket.set(keyB, { keyA, keyB, a, b, side });
      });
    }
  }
  const edgeCells = new Map();
  for (const bucket of byStart.values()) {
    for (const edge of bucket.values()) {
      if (edge.side === 3) continue;
      visitEdgeCells(edge.a, edge.b, key => {
        if (!edgeCells.has(key)) edgeCells.set(key, []);
        edgeCells.get(key).push(edge);
      });
    }
  }
  let visitId = 0;
  for (const [owner, rings] of groups) {
    if (selected.has(owner)) continue;
    for (const ring of rings) {
      if (!visitCells(ring, key => cells.has(key))) continue;
      visitRingEdges(ring, (keyA, keyB, a, b, side) => {
        const edge = byStart.get(keyA)?.get(keyB);
        if (edge) {
          const overlap = edge.side === 3 ? null : overlapOnEdge(edge, a, b, side);
          if (overlap) {
            addContact(edge, owner, overlap[0], overlap[1]);
            return;
          }
        }
        visitId++;
        visitEdgeCells(a, b, key => {
          for (const candidate of edgeCells.get(key) || []) {
            if (candidate.visitId === visitId) continue;
            candidate.visitId = visitId;
            const overlap = overlapOnEdge(candidate, a, b, side);
            if (overlap) addContact(candidate, owner, overlap[0], overlap[1]);
          }
        });
      });
    }
  }
  const byNeighbor = new Map();
  for (const bucket of byStart.values()) {
    for (const edge of bucket.values()) {
      visitContacts(edge, (owner, from, to) => {
        const a = edgePoint(edge, from), b = edgePoint(edge, to);
        const keyA = pointKey(a), keyB = pointKey(b);
        if (keyA === keyB) return;
        if (!byNeighbor.has(owner)) byNeighbor.set(owner, []);
        byNeighbor.get(owner).push({ a, b, keyA, keyB });
      });
    }
  }
  const outlines = new Map();
  const aggregated = new Map(byNeighbor);
  for (const [neighbor, edges] of byNeighbor) {
    const lineage = boundaryLineage(state, neighbor);
    for (const parent of lineage.slice(1)) {
      if (parent !== nationTag) {
        if (!aggregated.has(parent)) aggregated.set(parent, []);
        else if (aggregated.get(parent) === byNeighbor.get(parent)) {
          aggregated.set(parent, [...aggregated.get(parent)]);
        }
        // Keep the source member's individual boundary available too.
        const combined = aggregated.get(parent);
        for (const edge of edges) combined.push(edge);
      }
    }
  }
  for (const [neighbor, edges] of aggregated) {
    const lines = traceChains(edges);
    if (lines.length) outlines.set(neighbor, lines);
  }
  return outlines;
}

function getBorderCache(state) {
  if (!state) return null;
  const features = basePoliticalFeatures(state);
  if (!features?.length) return null;
  const identity = [features, state.activeScenarioId, state.scenarioBaselineOwnersByFeatureId,
    state.mapSemanticMode, state.runtimeCanonicalCountryByFeatureId, state.scenarioCountriesByTag,
    state.resolveBorderIdentityFn, state.visualOverrides, state.sovereignBaseColors, state.colorRevision];
  let cache = byState.get(state);
  if (!cache || identity.some((value, index) => value !== cache.identity[index])) {
    cache = { identity, groups: groupRings(state, features), countries: new Map(), pairs: new Map() };
    byState.set(state, cache);
  }
  return cache;
}

function readBorders(state, nationTag, cache = null) {
  if (!nationTag) return new Map();
  cache ||= getBorderCache(state);
  if (!cache) return new Map();
  const result = cache.countries.get(nationTag) || findBorders(state, cache.groups, nationTag);
  cache.countries.delete(nationTag);
  cache.countries.set(nationTag, result);
  if (cache.countries.size > MAX_CACHED_COUNTRIES) cache.countries.delete(cache.countries.keys().next().value);
  return result;
}

function nearbyRings(a, b) {
  return a.west <= b.east + NEAR_SEAM_TOLERANCE && b.west <= a.east + NEAR_SEAM_TOLERANCE
    && a.south <= b.north + NEAR_SEAM_TOLERANCE && b.south <= a.north + NEAR_SEAM_TOLERANCE;
}

function borderMaskInputs(state) {
  const land = state.showScenarioAtlantropa === false ? state.landBgData
    : state.scenarioLandMaskData || state.scenarioContextLandMaskData || state.landBgData;
  return [land, state.waterRegionsData, state.scenarioWaterRegionsData];
}

function maskParts(source, corridor) {
  if (!source || typeof source !== "object") return [];
  if (!maskPartsBySource.has(source)) {
    const parts = [];
    function visit(node, properties) {
      if (node?.type === "FeatureCollection") node.features.forEach(item => visit(item));
      else if (node?.type === "Feature") visit(node.geometry, node.properties);
      else if (node?.type === "GeometryCollection") node.geometries.forEach(item => visit(item, properties));
      else if (node?.type === "MultiPolygon") {
        node.coordinates.forEach(coordinates => visit({ type: "Polygon", coordinates }, properties));
      } else if (node?.type === "Polygon") {
        const bounds = measureRing(node.coordinates?.[0], false);
        if (bounds) parts.push({ bounds, feature: { type: "Feature", geometry: node, properties } });
      }
    }
    visit(source);
    maskPartsBySource.set(source, parts);
  }
  return maskPartsBySource.get(source).filter(({ bounds }) => nearbyRings(bounds, corridor))
    .map(({ feature }) => feature);
}

function collectSeamInputs(state, groups, left, right) {
  const a = [], b = [], others = [];
  for (const [owner, rings] of groups) {
    if (boundaryIncludes(state, left, owner)) a.push(...rings);
    else if (boundaryIncludes(state, right, owner)) b.push(...rings);
    else others.push(rings);
  }
  const cells = new Map(), byId = new Map(), sideById = new Map(), corridor = [];
  for (const ring of b) {
    visitCells(ring, key => {
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(ring);
    });
  }
  for (const ring of a) {
    // Each accepted pair contributes to a narrow, local candidate region.
    const padded = {
      west: ring.west - NEAR_SEAM_TOLERANCE, south: ring.south - NEAR_SEAM_TOLERANCE,
      east: ring.east + NEAR_SEAM_TOLERANCE, north: ring.north + NEAR_SEAM_TOLERANCE,
    };
    const matches = new Set();
    visitCells(padded, key => {
      for (const entry of cells.get(key) || []) {
        if (nearbyRings(ring, entry)) matches.add(entry);
      }
    });
    if (!matches.size) continue;
    byId.set(ring.id, ring.feature);
    sideById.set(ring.id, left);
    for (const entry of matches) {
      byId.set(entry.id, entry.feature);
      sideById.set(entry.id, right);
      corridor.push({
        west: Math.max(ring.west, entry.west), south: Math.max(ring.south, entry.south),
        east: Math.min(ring.east, entry.east), north: Math.min(ring.north, entry.north),
      });
    }
    if (byId.size > MAX_SEAM_FEATURES) return null;
  }
  if (!corridor.length) return null;
  const corridorCells = new Map();
  const scope = { west: 180, east: -180, south: 90, north: -90 };
  for (const zone of corridor) {
    const padded = {
      west: Math.min(zone.west, zone.east) - NEAR_SEAM_TOLERANCE,
      east: Math.max(zone.west, zone.east) + NEAR_SEAM_TOLERANCE,
      south: Math.min(zone.south, zone.north) - NEAR_SEAM_TOLERANCE,
      north: Math.max(zone.south, zone.north) + NEAR_SEAM_TOLERANCE,
    };
    scope.west = Math.min(scope.west, padded.west); scope.east = Math.max(scope.east, padded.east);
    scope.south = Math.min(scope.south, padded.south); scope.north = Math.max(scope.north, padded.north);
    visitCells(padded, key => {
      if (!corridorCells.has(key)) corridorCells.set(key, []);
      corridorCells.get(key).push(zone);
    });
  }
  const blockers = new Map();
  for (const rings of others) {
    for (const ring of rings) {
      if (blockers.has(ring.id) || !nearbyRings(ring, scope)) continue;
      if (visitCells(ring, key => corridorCells.get(key)?.some(zone => nearbyRings(ring, zone)))) {
        blockers.set(ring.id, ring.feature.geometry);
      }
      if (blockers.size + byId.size > MAX_SEAM_FEATURES) return null;
    }
  }
  // Stable geometry order keeps the repair independent of query direction.
  const features = [...byId].sort(([x], [y]) => x.localeCompare(y))
    .map(([id, feature]) => ({ id, geometry: feature.geometry }));
  return { features, sideById, blockers: [...blockers.values()], scope };
}

function edgeIdentity(a, b) {
  const keyA = pointKey(a), keyB = pointKey(b);
  return keyA < keyB ? `${keyA}:${keyB}` : `${keyB}:${keyA}`;
}

function repairSeam(state, cache, left, right, exact, masks) {
  const [land, baseWater, scenarioWater] = masks;
  if (!land || !exact.length) return exact;
  const inputs = collectSeamInputs(state, cache.groups, left, right);
  if (!inputs) return exact;
  const { features, sideById, blockers, scope } = inputs;
  const localLand = maskParts(land, scope);
  if (!localLand.length) return exact;
  const waterMask = packContourWaterMask({
    land: localLand,
    water: [maskParts(baseWater, scope), maskParts(scenarioWater, scope), blockers],
  });
  const dry = createContourWaterQuery(waterMask);
  const inlandAt = (x, y) => dry.interior(x, y) && dry(x, y);
  const graph = buildPaintContourGraph(features, { waterMask, nearSeamTolerance: NEAR_SEAM_TOLERANCE });
  if (!graph.diagnostics.nearSeamSegments) return exact;
  const knownEdges = new Map();
  for (const line of exact) {
    const { points } = line;
    for (let i = 1; i < points.length; i++) knownEdges.set(edgeIdentity(points[i - 1], points[i]), line);
  }
  const edges = new Map();
  for (let arc = 0; arc < graph.owners.length / 2; arc++) {
    const ownerA = sideById.get(graph.featureIds[graph.owners[arc * 2]]);
    const ownerB = sideById.get(graph.featureIds[graph.owners[arc * 2 + 1]]);
    if (!ownerA || !ownerB || ownerA === ownerB) continue;
    let a = null;
    for (let i = graph.offsets[arc]; i < graph.offsets[arc + 1]; i++) {
      const b = [graph.coordinates[i * 2], graph.coordinates[i * 2 + 1]];
      if (a && Math.abs(a[0] - b[0]) <= 180) {
        const id = edgeIdentity(a, b);
        const keyA = pointKey(a), keyB = pointKey(b);
        // Newly recovered pieces must be in a witnessed inland cell and clear
        // of named water and other countries. Existing exact shared edges
        // remain eligible at the shoreline.
        if (keyA !== keyB && (knownEdges.has(id) || (
          inlandAt(a[0], a[1]) && inlandAt(b[0], b[1])
          && inlandAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
        ))) edges.set(id, { a, b, keyA, keyB });
      }
      a = b;
    }
  }
  const replacement = [], matched = new Set();
  for (const line of traceChains([...edges.values()])) {
    const confirms = new Set();
    const { points } = line;
    for (let i = 1; i < points.length; i++) {
      const source = knownEdges.get(edgeIdentity(points[i - 1], points[i]));
      if (source) confirms.add(source);
    }
    // A near match must extend at least one actual contact in this locality.
    // Keep unrelated exact portions and wider, separate land components.
    if (!confirms.size || [...confirms].some(source => (
      matched.has(source) || source.length + MIN_LENGTH_KM >= line.length
    ))) continue;
    replacement.push(line);
    for (const source of confirms) matched.add(source);
  }
  return [...replacement, ...exact.filter(line => !matched.has(line))];
}

function tracedPair(state, nationTag, neighborTag) {
  const left = normalizeCountryCodeAlias(nationTag), right = normalizeCountryCodeAlias(neighborTag);
  if (!left || !right || left === right) return [];
  const cache = getBorderCache(state);
  if (!cache) return [];
  const masks = borderMaskInputs(state);
  const key = [left, right].sort().join(":");
  let pair = cache.pairs.get(key);
  if (!pair || masks.some((mask, index) => mask !== pair.masks[index])) {
    const raw = readBorders(state, left, cache).get(right) || [];
    const repaired = repairSeam(state, cache, left, right, raw, masks);
    const lines = repaired.flatMap(({ points }) => editableLine(points))
      .map(points => ({ points, length: lineLength(points) }))
      .sort((a, b) => b.length - a.length).map(({ points }) => points);
    pair = { masks, lines };
  }
  cache.pairs.delete(key);
  cache.pairs.set(key, pair);
  if (cache.pairs.size > MAX_CACHED_PAIRS) cache.pairs.delete(cache.pairs.keys().next().value);
  return pair.lines.map(line => line.map(point => [...point]));
}

// Simplify with a local latitude scale so a small northern zigzag is treated by
// its geographic size. Endpoints and the input line's direction stay intact.
function simplify(points, tolerance) {
  const keep = new Uint8Array(points.length);
  const runs = [[0, points.length - 1]];
  keep[0] = keep[points.length - 1] = 1;
  while (runs.length) {
    const [start, end] = runs.pop();
    const a = points[start], b = points[end];
    const scale = Math.max(0.01, Math.cos((a[1] + b[1]) * Math.PI / 360));
    const dx = (b[0] - a[0]) * scale, dy = b[1] - a[1];
    const norm = dx * dx + dy * dy;
    const preserveIntermediate = Math.abs(b[0] - a[0]) > 180;
    let pivot = preserveIntermediate ? Math.floor((start + end) / 2) : -1;
    let max = tolerance * tolerance;
    for (let i = start + 1; i < end; i++) {
      const x = (points[i][0] - a[0]) * scale, y = points[i][1] - a[1];
      const t = norm ? Math.max(0, Math.min(1, (x * dx + y * dy) / norm)) : 0;
      const square = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (square > max) { max = square; pivot = i; }
    }
    if (pivot < 0) continue;
    keep[pivot] = 1;
    runs.push([start, pivot], [pivot, end]);
  }
  return points.filter((_, i) => keep[i]);
}

function editableLine(points) {
  let tolerance = 0.005;
  let result = simplify(points, tolerance);
  for (let attempt = 0; attempt < 16 && result.length > MAX_LINE_POINTS; attempt++) {
    tolerance *= 1.5;
    result = simplify(points, tolerance);
  }
  if (pointKey(points[0]) === pointKey(points.at(-1)) && result.length < 4) {
    result = [points[0], points[Math.floor(points.length / 3)], points[Math.floor(points.length * 2 / 3)], points.at(-1)];
  }
  const rounded = result.map(([lon, lat]) => [Math.max(-180, Math.min(180, lon)), Math.max(-90, Math.min(90, lat))]);
  const pieces = [];
  for (let i = 0; i < rounded.length - 1; i += MAX_LINE_POINTS - 1) {
    pieces.push(rounded.slice(i, i + MAX_LINE_POINTS));
  }
  return pieces;
}

function visibleNeighbors(state, borders) {
  return [...borders.keys()].filter(neighbor => (
    !neighbor.startsWith("color:") && !boundaryLineage(state, neighbor).slice(1).some(parent => borders.has(parent))
  ));
}

export function listBorderNeighbors(state, nationTag) {
  return visibleNeighbors(state, readBorders(state, normalizeCountryCodeAlias(nationTag))).sort();
}

export function closestBorderNeighbor(state, nationTag, point, radiusKm) {
  const borders = readBorders(state, normalizeCountryCodeAlias(nationTag));
  let closest = null;
  for (const neighborTag of visibleNeighbors(state, borders)) {
    for (const { points } of borders.get(neighborTag)) {
      const hit = closestPointOnBorderPath(points, point, closest?.distanceKm ?? radiusKm);
      if (hit) closest = { neighborTag, ...hit };
    }
  }
  return closest;
}

export function traceBorder(state, nationTag, neighborTag) {
  return tracedPair(state, nationTag, neighborTag);
}
