import { yieldToBackground } from "../background_yield.js";
import { createCityLightsAssetProvider } from "../renderer/city_lights_asset_provider.js";
import { createGlobePolygonPath } from "./globe_culling.js";
import { getGlobeLandmarkContext } from "./globe_landmark_policy.js";

const RAD = Math.PI / 180;
const CELL = 4, COLS = 360 / CELL, ROWS = 180 / CELL;
const EARTH_KM = 6371;
const MIN_ZOOM = 8;
const provider = createCityLightsAssetProvider();
const indices = new WeakMap();

// Walk all cells covered by a box, including either side of ±180°.
function visitCells(west, south, east, north, visit) {
  const x0 = Math.floor((west + 180) / CELL);
  const width = Math.min(COLS, Math.floor(((east < west ? east + 360 : east) + 180) / CELL) - x0 + 1);
  const y0 = Math.max(0, Math.min(ROWS - 1, Math.floor((south + 90) / CELL)));
  const y1 = Math.max(0, Math.min(ROWS - 1, Math.floor((north + 90) / CELL)));
  for (let y = y0; y <= y1; y++) for (let dx = 0; dx < width; dx++) {
    const x = ((x0 + dx) % COLS + COLS) % COLS;
    visit(y * COLS + x);
  }
}

async function buildIndex(source, d3) {
  const cells = new Map();
  const collection = await source.ensureUrbanShapeAssets();
  let deadline = performance.now() + 6;
  for (const feature of collection.features) {
    if (performance.now() >= deadline) {
      await yieldToBackground();
      deadline = performance.now() + 6;
    }
    const [[w, s], [e, n]] = d3.geoBounds(feature);
    const area = Number(feature.properties?.area_sqkm);
    if (!(area > 0) || ![w, s, e, n].every(Number.isFinite)) continue;
    const record = { feature, area, bounds: [w, s, e, n] };
    visitCells(w, s, e, n, key => {
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(record);
    });
  }
  return cells;
}

function getIndex(source, d3) {
  if (!indices.has(source)) {
    const loading = buildIndex(source, d3).catch(error => {
      indices.delete(source);
      throw error;
    });
    indices.set(source, loading);
  }
  return indices.get(source);
}

function patchExtent(view) {
  const radius = Math.asin(Math.min(.98, Math.hypot(view.width, view.height) / (2 * view.radius)));
  return radius + .004;
}

function urbanInView(cells, view, angularRadius) {
  const [lon, lat] = view.center;
  const extent = angularRadius / RAD;
  const polar = Math.abs(lat) + extent >= 90;
  const width = polar ? 180 : Math.asin(Math.sin(angularRadius) / Math.cos(lat * RAD)) / RAD;
  const west = lon - width, east = lon + width;
  const south = Math.max(-90, lat - extent), north = Math.min(90, lat + extent);
  const candidates = new Set();
  // Tiny shapes are too small to resolve from the less magnified terrain views.
  const minimum = Math.max(3, 480 / view.zoom);
  visitCells(west, south, east, north, key => {
    for (const record of cells.get(key) || []) {
      const [w, s, e, n] = record.bounds;
      if (s > north || n < south || record.area < minimum) continue;
      const shift = 360 * Math.round((lon - w) / 360);
      const right = (e < w ? e + 360 : e) + shift;
      if (polar || (right >= west && w + shift <= east)) candidates.add(record);
    }
  });
  return [...candidates].sort((a, b) => b.area - a.area).slice(0, 160);
}

function stableRandom(id) {
  let state = 2166136261;
  for (const ch of String(id)) state = Math.imul(state ^ ch.codePointAt(0), 16777619);
  return () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296);
}

function urbanBlocks({ feature, area, bounds }) {
  const [west, south, east, north] = bounds;
  const anchor = feature.properties?.anchor;
  if (!anchor?.every(Number.isFinite) || Math.abs(anchor[1]) > 75 || east < west) return [];
  const random = stableRandom(feature.properties?.id ?? anchor.join(","));
  const lonScale = Math.cos(anchor[1] * RAD);
  const size = Math.min(.009, Math.max(.0018, .00045 * Math.sqrt(area)));
  const blocks = [];
  for (let i = 0, count = Math.min(50, Math.round(8 + Math.sqrt(area))); i < count; i++) {
    const x = west + (east - west) * random(), y = south + (north - south) * random();
    const halfWidth = size * (.55 + .9 * random()) / lonScale, halfHeight = size * (.38 + .47 * random());
    blocks.push([[x - halfWidth, y - halfHeight], [x - halfWidth, y + halfHeight],
      [x + halfWidth, y + halfHeight], [x + halfWidth, y - halfHeight]]);
  }
  return blocks;
}

function modernHabitat(records, d3, zoom) {
  const textured = zoom >= 22 ? records.slice(0, 14).map(record => ({ ...record, blocks: urbanBlocks(record) })) : [];
  return (context, projection, view) => {
    const draw = createGlobePolygonPath(d3.geoPath(projection, context), view, view.width);
    context.beginPath();
    for (const { feature } of records) draw(feature);
    context.fillStyle = "rgba(116,108,96,0.30)";
    context.fill();
    context.fillStyle = "rgba(192,171,141,0.24)";
    for (const { feature, blocks } of textured) {
      if (!blocks.length) continue;
      context.save();
      context.beginPath();
      draw(feature);
      context.clip();
      context.beginPath();
      for (const block of blocks) {
        const [first, ...rest] = block.map(projection);
        context.moveTo(...first);
        for (const point of rest) context.lineTo(...point);
        context.closePath();
      }
      context.fill();
      context.restore();
    }
  };
}

const DISTRICT_KM = { metropolis: 4.7, large: 3.6, medium: 2.3, small: 1.35, town: .75 };

function periodHabitat(cities, d3, zoom) {
  const districts = [], blocks = [];
  const circle = d3.geoCircle().precision(30);
  for (const city of cities) {
    const size = DISTRICT_KM[city.rank] || 1;
    const [x, y] = city.coordinates;
    const random = stableRandom(city.id);
    const lonScale = Math.max(.23, Math.cos(y * RAD));
    const count = zoom >= 22 ? Math.min(8, Math.round(size * 2)) : 0;
    districts.push(circle.center(city.coordinates).radius(size / (EARTH_KM * RAD))());
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * random(), offset = size * (.13 + .64 * random()) / (EARTH_KM * RAD);
      const position = [x + Math.cos(angle) * offset / lonScale, y + Math.sin(angle) * offset];
      if (Math.abs(position[1]) >= 90) continue;
      blocks.push(circle.center(position).radius(size * (.09 + .16 * random()) / (EARTH_KM * RAD))());
    }
  }
  return (context, projection, view) => {
    const draw = createGlobePolygonPath(d3.geoPath(projection, context), view, view.width);
    for (const [polygons, fill] of [[districts, "rgba(126,106,81,0.25)"], [blocks, "rgba(167,143,114,0.22)"]]) {
      context.beginPath();
      for (const geometry of polygons) draw(geometry);
      context.fillStyle = fill;
      context.fill();
    }
  };
}

export function createHabitat(snapshot, { assets = provider } = {}) {
  const { modern } = getGlobeLandmarkContext({
    activeScenarioId: snapshot.scenarioId,
    activeScenarioManifest: { bookmark_date: snapshot.bookmarkDate },
  });
  return {
    async prepare(view, signal) {
      signal?.throwIfAborted();
      if (!view?.center || view.zoom < MIN_ZOOM || !(view.radius > 0)) return null;
      const d3 = globalThis.d3;
      const extent = patchExtent(view);
      try {
        if (modern) {
          const index = await getIndex(assets, d3);
          signal?.throwIfAborted();
          const records = urbanInView(index, view, extent);
          return records.length ? modernHabitat(records, d3, view.zoom) : null;
        }
        const source = await snapshot.loadSettlements?.({ signal });
        signal?.throwIfAborted();
        const cities = source?.query({ center: view.center, zoom: view.zoom, angularRadius: extent, cityLimit: 48, landmarkLimit: 0 }).cities;
        return cities?.length ? periodHabitat(cities, d3, view.zoom) : null;
      } catch (error) {
        signal?.throwIfAborted();
        console.warn("[globe] Optional built-up terrain unavailable.", error);
        return null;
      }
    },
  };
}
