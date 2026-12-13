import { getAtlantropaGeography, loadAtlantropaGeography } from "../scenario/tno_layers.js";

const VIEWS = new Map([
  ["ravenna", "ravenna"],
  ["congo_lake", "congo"],
  ["ne_lake_1159125055", "kariba"],
  ["ne_lake_1159125095", "nasser"],
  ["lake_baikal", "baikal"],
]);

const ROUNDING = new Map([["ravenna", .018], ["congo", .22], ["kariba", .025], ["nasser", .018], ["baikal", .035]]);
const rounded = new WeakMap();

export function associateGlobeLagoons(water, lagoons, getId) {
  const aliases = new Map(lagoons.map(lake => [lake.properties.surface_id, lake]));
  const ids = new Set(water.map(getId));
  return water.map(feature => {
    const lagoon = aliases.get(getId(feature));
    return [feature, lagoon];
  }).concat(lagoons.filter(lagoon => !ids.has(lagoon.properties.surface_id) && !ids.has(getId(lagoon)))
    .map(feature => [feature, feature]));
}

function roundRing(ring, limit, anchor) {
  if (ring.length < 5) return ring;
  // A wrapped edge must keep precisely the same split on both sides.
  if (ring.some((point, i) => i && Math.abs(point[0] - ring[i - 1][0]) >= 180)) return ring;
  const n = ring.length - 1, result = [];
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n], b = ring[i], c = ring[(i + 1) % n];
    if (anchor && Math.hypot(anchor[0] - b[0], anchor[1] - b[1]) < .000002) {
      result.push(b);
      continue;
    }
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const e = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const cut = Math.min(limit, .23 * d, .23 * e);
    if (cut < .0008) {
      result.push(b);
      continue;
    }
    const x = b[0] + (a[0] - b[0]) * cut / d, y = b[1] + (a[1] - b[1]) * cut / d;
    const u = b[0] + (c[0] - b[0]) * cut / e, v = b[1] + (c[1] - b[1]) * cut / e;
    if (Math.abs((x - b[0]) * (v - b[1]) - (y - b[1]) * (u - b[0])) < cut * cut * .05) {
      result.push(b);
      continue;
    }
    result.push([x, y], [
      (x + u) * .25 + b[0] * .5, (y + v) * .25 + b[1] * .5,
    ], [u, v]);
  }
  result.push(result[0]);
  return result;
}

function roundGeometry(geometry, limit, anchor) {
  if (geometry.type === "Polygon") {
    return { ...geometry, coordinates: [roundRing(geometry.coordinates[0], limit, anchor), ...geometry.coordinates.slice(1)] };
  }
  if (geometry.type === "MultiPolygon") {
    return { ...geometry, coordinates: geometry.coordinates.map(([outer, ...holes]) => [roundRing(outer, limit, anchor), ...holes]) };
  }
  if (geometry.type === "GeometryCollection") return {
    ...geometry, geometries: geometry.geometries.map(part => roundGeometry(part, limit, anchor)),
  };
  return geometry;
}

export function detailedLakeFeature(feature, lakeView, zoom, anchor) {
  const limit = ROUNDING.get(lakeView);
  if (!limit || zoom < 8) return feature;
  if (!rounded.has(feature)) rounded.set(feature, { ...feature, geometry: roundGeometry(feature.geometry, limit, anchor) });
  return rounded.get(feature);
}

export async function loadGlobeLagoons(state, signal) {
  if (state.activeScenarioId !== "tno_1962" || state.showScenarioAtlantropa === false) return [];
  try {
    const data = getAtlantropaGeography(state) || await loadAtlantropaGeography();
    signal?.throwIfAborted();
    const canal = data.features.find(feature => feature.properties?.id === "lagoon_outlet");
    const outlet = canal?.geometry?.type === "LineString" ? canal.geometry.coordinates.at(-1) : undefined;
    // The engineering layer creates actual basins. The optional hydrology
    // overlay controls labels and waterways in the editor.
    return data.features.filter(feature => feature.properties?.layer === "hydrology"
      && feature.properties.kind === "lake"
      && ["Polygon", "MultiPolygon"].includes(feature.geometry?.type))
      .map(feature => ({
        ...feature,
        properties: { ...feature.properties, water_type: "lake", render_as_base_geography: true,
          ...(feature.properties.id === "ravenna" ? { shoreAnchor: outlet } : {}) },
      }));
  } catch (error) {
    signal?.throwIfAborted();
    console.warn("[globe] Optional Atlantropa lagoons unavailable.", error);
    return [];
  }
}

export function lakeViewIds(entries) {
  const views = new Set();
  for (const entry of entries) {
    if (!entry.inlandWater) continue;
    const view = entry.lakeView;
    if (view) views.add(view);
  }
  return [...views];
}

export const lakeViewId = id => VIEWS.get(id);
