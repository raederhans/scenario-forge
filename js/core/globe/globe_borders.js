import { yieldToBackground } from "../background_yield.js";
import { pageResourceBudget } from "../runtime_resource_budget.js";
import { hidesRegionalBackdrop } from "../scenario/scenario_region.js";
import { evaluateCoastlineTopologySource } from "../renderer/border_mesh_diagnostics.js";
import { isAtlantropaCoastlineLandVisible } from "../renderer/border_mesh_queries.js";
import { buildGlobalCoastlineMesh } from "../renderer/border_mesh_source_selection.js";
import { getPackedLineMesh } from "../renderer/packed_line_mesh.js";
import { isPoliticalBorderEnabled, separatesPoliticalBorders } from "../renderer/political_border_policy.js";
import { buildRegionalMemberCoastline } from "../renderer/regional_backdrop.js";
import { createGlobeSubdivisions, readStroke } from "./globe_line_layers.js";

const COORD_SCALE = 1e7;
const DATELINE = 180 * COORD_SCALE;
const SLICE_MS = 6;

function createSliceCheck(signal) {
  let deadline = performance.now() + SLICE_MS;
  return async function checkSlice() {
    signal?.throwIfAborted();
    if (performance.now() < deadline) return;
    await yieldToBackground();
    signal?.throwIfAborted();
    deadline = performance.now() + SLICE_MS;
  };
}

function* geographicRings(geometry) {
  if (geometry?.type === "FeatureCollection") {
    for (const feature of geometry.features) yield* geographicRings(feature.geometry);
  } else if (geometry?.type === "Feature") {
    yield* geographicRings(geometry.geometry);
  } else if (geometry?.type === "GeometryCollection") {
    for (const child of geometry.geometries) yield* geographicRings(child);
  } else if (geometry?.type === "Polygon") {
    for (const [index, ring] of geometry.coordinates.entries()) yield { ring, hole: index !== 0 };
  } else if (geometry?.type === "MultiPolygon") {
    for (const coordinates of geometry.coordinates) yield* geographicRings({ type: "Polygon", coordinates });
  }
}

function longitudeKey(lon) {
  const key = Math.round(lon * COORD_SCALE);
  if (key >= -DATELINE && key < DATELINE) return key;
  return ((key + DATELINE) % (2 * DATELINE) + 2 * DATELINE) % (2 * DATELINE) - DATELINE;
}

function isProjectionClosure(ax, ay, bx, by) {
  // Project data closes antimeridian cuts and the tiny quantized polar caps.
  // Those closure edges belong to the fill. Stroking them adds visible seams.
  return (Math.abs(Math.abs(ax) - 180) < 0.001 && Math.abs(Math.abs(bx) - 180) < 0.001)
    || Math.min(ay, by) >= 89.98 || Math.max(ay, by) <= -89.98;
}

function ringSide(ring, hole) {
  let signedArea = 0;
  for (let index = 1; index < ring.length; index++) {
    const a = ring[index - 1];
    const b = ring[index];
    let dx = b[0] - a[0];
    if (dx > 180) dx -= 360;
    if (dx < -180) dx += 360;
    signedArea -= dx * (a[1] + b[1]);
  }
  return (signedArea < 0) === hole ? 1 : -1;
}

function edgeSlot(table, mask, ax, ay, bx, by) {
  let hash = Math.imul(ax ^ 0x9e3779b9, 0x85ebca6b);
  hash = Math.imul(hash ^ ay, 0xc2b2ae35);
  hash = Math.imul(hash ^ bx, 0x85ebca6b);
  hash = Math.imul(hash ^ by, 0xc2b2ae35);
  let slot = (hash ^ (hash >>> 16)) & mask;
  for (;;) {
    const offset = slot * 6;
    if ((!table[offset + 4] && !table[offset + 5])
      || (table[offset] === ax && table[offset + 1] === ay && table[offset + 2] === bx && table[offset + 3] === by)) {
      return offset;
    }
    slot = (slot + 1) & mask;
  }
}

function appendSegment(target, a, b) {
  if (!target) return;
  const previous = target.at(-1);
  if (previous?.at(-1) === a) previous.push(b);
  else target.push([a, b]);
}

async function buildSharedBorders(entries, {
  separated, countryVisible, paintVisible, checkSlice, subdivisions, resolveClassifiedBorderFeature,
}) {
  const sourceRings = [];
  const styles = [];
  let segments = 0;
  for (const { id, feature, fillColor, borderKey, stroke, borders } of entries) {
    // Land support and water shapes never introduce a political edge.
    if (stroke !== true || borders === false || (separated && !borderKey)) continue;
    if ((styles.length & 255) === 0) await checkSlice();
    const keys = separated ? resolveClassifiedBorderFeature?.(feature, id ?? feature.properties?.id) : null;
    if (keys && !keys.borderKey) continue;
    const owner = styles.push({
      borderKey: keys?.borderKey ?? borderKey, parentKey: keys?.parentKey, provinceKey: keys?.provinceKey,
      color: String(fillColor || "").trim().toLowerCase(),
    });
    for (const { ring, hole } of geographicRings(feature)) {
      if (ring.length < 4) continue;
      sourceRings.push({ ring, hole, owner });
      segments += ring.length - 1;
    }
  }
  const country = [];
  const paint = [];
  if (!segments || styles.length < 2) return { country, paint };
  if (!subdivisions && styles.every(value => value.borderKey === styles[0].borderKey
      && value.color === styles[0].color)) return { country, paint };

  // Coarse world chunks have hundreds of thousands of segments. A typed hash
  // table avoids retaining a string, coordinate arrays and a Map per segment.
  // Each key holds the topmost feature on either side in the bake's draw order.
  const slotCount = 2 ** Math.ceil(Math.log2(segments / 0.8 + 1));
  const budgetOwner = Symbol("globe-edges");
  pageResourceBudget.update(budgetOwner, { mainGeometry: slotCount * 6 * Int32Array.BYTES_PER_ELEMENT });
  try {
    const table = new Int32Array(slotCount * 6);
    let visited = 0;
    for (const { ring, hole, owner } of sourceRings) {
      const side = ringSide(ring, hole);
      let ax = longitudeKey(ring[0][0]);
      let ay = Math.round(ring[0][1] * COORD_SCALE);
      for (let index = 1; index < ring.length; index++) {
        if ((++visited & 4095) === 0) await checkSlice();
        const bx = longitudeKey(ring[index][0]);
        const by = Math.round(ring[index][1] * COORD_SCALE);
        if (ax !== bx || ay !== by) {
          const forward = ax < bx || (ax === bx && ay < by);
          const offset = forward ? edgeSlot(table, slotCount - 1, ax, ay, bx, by)
            : edgeSlot(table, slotCount - 1, bx, by, ax, ay);
          table[offset] = forward ? ax : bx;
          table[offset + 1] = forward ? ay : by;
          table[offset + 2] = forward ? bx : ax;
          table[offset + 3] = forward ? by : ay;
          table[offset + (forward === (side > 0) ? 4 : 5)] = owner;
        }
        ax = bx;
        ay = by;
      }
    }
    // Traverse the original rings a second time, only on their winning side.
    // This keeps contiguous paths and reuses the source coordinates instead
    // of allocating two points and a separate stroke for every small edge.
    for (const { ring, owner } of sourceRings) {
      const a = styles[owner - 1];
      const groups = subdivisions?.forCountry(a.borderKey);
      let ax = longitudeKey(ring[0][0]), ay = Math.round(ring[0][1] * COORD_SCALE);
      for (let index = 1; index < ring.length; index++) {
        if ((++visited & 4095) === 0) await checkSlice();
        const p = ring[index - 1], q = ring[index];
        const bx = longitudeKey(q[0]), by = Math.round(q[1] * COORD_SCALE);
        const offset = ax < bx || (ax === bx && ay < by)
          ? edgeSlot(table, slotCount - 1, ax, ay, bx, by)
          : edgeSlot(table, slotCount - 1, bx, by, ax, ay);
        ax = bx;
        ay = by;
        const other = table[offset + 4];
        if (table[offset + 5] !== owner || !other || owner === other || isProjectionClosure(p[0], p[1], q[0], q[1])) continue;
        const b = styles[other - 1];
        if (separated && a.borderKey !== b.borderKey) {
          if (countryVisible) appendSegment(country, p, q);
          continue;
        }
        if (paintVisible && a.color && b.color && a.color !== b.color) appendSegment(paint, p, q);
        if (!groups) continue;
        const parent = a.parentKey && b.parentKey && a.parentKey !== b.parentKey;
        const province = a.provinceKey && b.provinceKey && a.provinceKey !== b.provinceKey;
        if (parent) appendSegment(groups.parent, p, q);
        if (province) appendSegment(groups.province, p, q);
        if (!parent && !province) appendSegment(groups.local, p, q);
      }
    }
    return { country, paint };
  } finally {
    pageResourceBudget.release(budgetOwner);
  }
}

function* geographicLines(mesh) {
  const packed = getPackedLineMesh(mesh);
  if (packed) {
    for (const arc of packed.arcs) {
      const line = [];
      for (let index = packed.offsets[arc]; index < packed.offsets[arc + 1]; index++) {
        line.push([packed.coordinates[index * 2], packed.coordinates[index * 2 + 1]]);
      }
      yield line;
    }
  } else if (mesh?.type === "LineString") {
    yield mesh.coordinates;
  } else if (mesh?.type === "MultiLineString") {
    yield* mesh.coordinates;
  }
}

async function collectLines(meshes, checkSlice) {
  const coordinates = [];
  let visited = 0;
  for (const mesh of meshes) {
    for (const line of geographicLines(mesh)) {
      let start = 0;
      for (let index = 1; index < line.length; index++) {
        if ((++visited & 4095) === 0) await checkSlice();
        const a = line[index - 1];
        const b = line[index];
        if (!isProjectionClosure(a[0], a[1], b[0], b[1])) continue;
        if (index - start > 1) coordinates.push(line.slice(start, index));
        start = index;
      }
      if (line.length - start > 1) coordinates.push(start ? line.slice(start) : line);
    }
  }
  return coordinates;
}

function getCoastMeshes(state, coastMesh) {
  if (coastMesh && !hidesRegionalBackdrop(state.activeScenarioManifest)) return [coastMesh];
  const cached = [state.cachedCoastlinesMid, state.cachedCoastlinesLow, state.cachedCoastlines]
    .find(meshes => meshes?.length);
  if (cached) return cached;
  if (hidesRegionalBackdrop(state.activeScenarioManifest)) {
    if (!globalThis.topojson?.mesh) return [];
    const regional = buildRegionalMemberCoastline(state);
    return regional ? [regional] : [];
  }
  const primaryTopology = state.topologyPrimary || state.topology;
  const runtimeTopology = state.runtimePoliticalTopology;
  const dedicated = runtimeTopology?.objects?.scenario_coastline;
  const hasVisibleScenarioCoast = dedicated && isAtlantropaCoastlineLandVisible(state);
  const { decision } = evaluateCoastlineTopologySource({
    primaryTopology,
    runtimeTopology: dedicated && !hasVisibleScenarioCoast ? null : runtimeTopology,
    runtimeObjectNames: dedicated ? ["scenario_coastline"] : undefined,
    scenarioId: state.activeScenarioId,
    isWorldBounds: bounds => bounds?.[0]?.[0] === -180 && bounds[0][1] === -90
      && bounds[1]?.[0] === 180 && bounds[1][1] === 90,
  });
  if (decision.source === "scenario" || decision.primaryObjectName) {
    const mesh = buildGlobalCoastlineMesh({ topologyInput: decision });
    if (mesh?.coordinates?.length) return [mesh];
  }
  // Some startup paths publish the decoded physical surface before its mesh.
  const rings = Array.from(geographicRings(state.landBgData), ({ ring }) => ring);
  return rings.length ? [{ type: "MultiLineString", coordinates: rings }] : [];
}

export async function collectGlobeBorders(state, entries, {
  signal, classification, coastMesh, resolveClassifiedBorderFeature, getInternalBorderStrokeColor,
} = {}) {
  signal?.throwIfAborted();
  const checkSlice = createSliceCheck(signal);
  const collect = meshes => collectLines(meshes, checkSlice);
  const borders = [];
  const subdivisions = createGlobeSubdivisions(state, getInternalBorderStrokeColor);
  const boundary = readStroke(state.styleConfig?.empireBorders, "#4b5563", 0.9);
  const coast = readStroke(state.styleConfig?.coastlines, "#333333", 0.8);
  const hasBoundaryStroke = boundary.width > 0 && boundary.alpha > 0;
  const countryVisible = hasBoundaryStroke && isPoliticalBorderEnabled(state);
  const paintVisible = hasBoundaryStroke;
  const separated = separatesPoliticalBorders(state);
  const hasCompleteClassification = !state.activeScenarioManifest?.detail_chunk_manifest_url
    || state.scenarioPoliticalChunkData?.globalCoverage === true;
  // Outlet placement still needs the physical coast when its ink is hidden.
  const meshes = (coast.alpha && coast.width) || state.showRivers
    ? getCoastMeshes(state, hasCompleteClassification ? coastMesh : null) : [];
  const add = (coordinates, style, widthScale, opacityScale, coastline = false) => {
    if (coordinates.length) borders.push({
      geometry: { type: "MultiLineString", coordinates }, ...(coastline ? { coastline: true } : {}),
      color: style.color, width: style.width * widthScale, alpha: style.alpha * opacityScale,
    });
  };

  if (hasBoundaryStroke || subdivisions.enabled) {
    let country = [];
    let paint = [];
    if (classification && hasCompleteClassification) {
      if (subdivisions.enabled) await subdivisions.addClassified(classification, collect);
      if (countryVisible) country = await collect(classification.country || []);
      if (paintVisible) paint = await collect(classification.paint || []);
    } else if (hasBoundaryStroke || resolveClassifiedBorderFeature) {
      ({ country, paint } = await buildSharedBorders(entries, {
        separated, countryVisible, paintVisible, checkSlice, resolveClassifiedBorderFeature,
        subdivisions: subdivisions.enabled && resolveClassifiedBorderFeature ? subdivisions : null,
      }));
    }
    borders.push(...subdivisions.strokes());
    // Match the flat editor's overview style for each boundary category.
    add(paint, boundary, separated ? 0.65 : 0.95, separated ? 0.5 : 1);
    add(country, boundary, 0.6, 0.68);
  }
  if (meshes.length) add(await collect(meshes), coast, 0.8, 0.875, true);
  signal?.throwIfAborted();
  return borders;
}
