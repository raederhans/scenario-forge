import { yieldToBackground } from "../background_yield.js";
import { getRegionalLayerFilter } from "../renderer/regional_layer_filter.js";
import {
  getCityCanonicalId, getCityEffectiveMinZoom, getCitySettlementRank, getCitySettlementRankWeight, getCitySortWeight,
  isCityScenarioTagExcludedFromReveal,
} from "../renderer/city_reveal_policy.js";
import { getTransportFacilityEntryStableSortKey } from "../renderer/transport_facility_display_policy.js";
import { getTransportOverviewPointImportanceRank } from "../transport_overview_visibility_policy.js";
import { GLOBE_LANDMARK_CATALOG } from "./globe_landmark_catalog.js";
import { getGlobeEraRailScope, getGlobeLandmarkContext, isGlobeLandmarkAllowed } from "./globe_landmark_policy.js";

const RAD = Math.PI / 180;
const CELL = 2;
const COLS = 360 / CELL;
const ROWS = 180 / CELL;
const MIN_ZOOM_BY_RANK = { metropolis: 2.5, large: 4, medium: 8, small: 14, town: 24 };
const FACILITIES = [["port", "ports"], ["airport", "airports"]];
const REASON = "globe-terrain-settlements";
const wrap = x => ((x % COLS) + COLS) % COLS;
const column = longitude => Math.floor((longitude + 180) / CELL);
const row = latitude => Math.min(ROWS - 1, Math.floor((latitude + 90) / CELL));

function pointCoordinates(coordinates) {
  const [lon, lat] = Array.isArray(coordinates) ? coordinates : [];
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
  return [((lon + 180) % 360 + 360) % 360 - 180, lat];
}

function unitVector([lon, lat]) {
  const y = lat * RAD, x = lon * RAD;
  const cosLat = Math.cos(y);
  return [cosLat * Math.cos(x), cosLat * Math.sin(x), Math.sin(y)];
}

function createPointIndex() {
  const cells = new Map();
  function add(entry) {
    const [x, y] = entry.coordinates;
    const key = row(y) * COLS + wrap(column(x));
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push({ entry, xyz: unitVector(entry.coordinates) });
  }

  function visit(center, radius, visitPoint) {
    const [x, y] = center;
    const degrees = radius / RAD;
    const isPolar = degrees + Math.abs(y) >= 90;
    const halfWidth = isPolar ? 180 : Math.asin(Math.sin(radius) / Math.cos(y * RAD)) / RAD;
    const west = isPolar ? 0 : column(x - halfWidth);
    const east = isPolar ? COLS - 1 : Math.min(west + COLS - 1, column(x + halfWidth));
    const south = row(Math.max(-90, y - degrees)), north = row(Math.min(90, y + degrees));
    const [a, b, c] = unitVector(center);
    const cutoff = Math.cos(radius) - 1e-12;
    for (let j = south; j <= north; j++) {
      for (let i = west; i <= east; i++) {
        for (const { entry, xyz } of cells.get(j * COLS + wrap(i)) || []) {
          const dot = a * xyz[0] + b * xyz[1] + c * xyz[2];
          if (dot >= cutoff) visitPoint(entry, dot);
        }
      }
    }
  }

  function query(center, radius, zoom, limit) {
    if (!limit) return [];
    const candidates = [];
    visit(center, radius, (entry) => { if (entry.minZoom <= zoom) candidates.push(entry); });
    candidates.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
    return candidates.length > limit ? candidates.slice(0, limit) : candidates;
  }
  return { add, query, visit };
}

function cityLimitAt(zoom) {
  return zoom >= 24 ? 44 : zoom >= 14 ? 32 : zoom >= 8 ? 20 : 12;
}

function landmarkLimitAt(zoom) {
  return zoom >= 24 ? 12 : zoom >= 14 ? 8 : 0;
}

function limitCount(requested, fallback, max) {
  return Math.max(0, Math.min(max, Number.isFinite(requested) ? Math.floor(requested) : fallback));
}

function makeQuery(cityIndex, landmarkIndex, isCurrent) {
  return function query({ center, zoom, angularRadius = .06, cityLimit, landmarkLimit } = {}) {
    const point = pointCoordinates(center);
    if (!isCurrent() || !point || !Number.isFinite(zoom) || !(angularRadius > 0)) return { cities: [], landmarks: [] };
    const radius = Math.min(angularRadius, Math.PI);
    return {
      cities: cityIndex.query(point, radius, zoom, limitCount(cityLimit, cityLimitAt(zoom), 96)),
      landmarks: landmarkIndex.query(point, radius, zoom, limitCount(landmarkLimit, landmarkLimitAt(zoom), 24)),
    };
  };
}

function globalLayer(state, key) {
  return state[key + "Data"] ?? state.contextLayerExternalDataByName?.[key];
}

async function ensureSources(state, context, labelsRuntime, { signal, isCurrent }) {
  const options = { reason: REASON, renderNow: false, signal, isCurrent };
  const manifest = state.activeScenarioManifest;
  const jobs = [];
  const enqueue = load => jobs.push(Promise.resolve().then(() => isCurrent() && load()));
  if (labelsRuntime && !state.worldCitiesData) {
    enqueue(() => state.ensureBaseCityDataFn?.({ ...options, includeLocalization: false }));
  }
  const missing = context.modern ? FACILITIES.filter(([, key]) => !globalLayer(state, key)?.features).map(([, key]) => key) : [];
  if (missing.length) enqueue(() => state.ensureContextLayerDataFn?.(missing, options));

  const scenarioLayers = [];
  if (labelsRuntime && manifest?.city_overrides_url && !state.scenarioCityOverridesData) scenarioLayers.push("cities");
  if (!state.scenarioEraRailwaysData && getGlobeEraRailScope(manifest, context)) scenarioLayers.push("erarailways");
  if (scenarioLayers.length) {
    enqueue(async () => {
      const { ensureActiveScenarioOptionalLayerLoaded } = await import("../scenario/scenario_resources.js");
      if (!isCurrent()) return;
      await Promise.allSettled(scenarioLayers.map(key => ensureActiveScenarioOptionalLayerLoaded(key, {
        renderNow: false, isScenarioApplyRequestCurrent: isCurrent,
      })));
    });
  }
  const results = await Promise.allSettled(jobs);
  signal?.throwIfAborted();
  if (isCurrent()) for (const result of results) {
    if (result.status === "rejected") console.warn("[globe] Optional terrain settlements unavailable.", result.reason);
  }
}

async function addCities(index, state, labelsRuntime, options, checkSlice) {
  if (!labelsRuntime) return;
  const policy = labelsRuntime.getUrbanCityPolicyOwner();
  // Alias bookkeeping yields once per entry in the shared iterator. Use the
  // clock budget here so the large catalog does not spend thousands of host
  // tasks waiting between batches of very cheap alias writes.
  const preparation = { ...options, workBatch: 65_536, sliceBudgetMs: 5 };
  let prepared = await policy.prepareEffectiveCityCollection(undefined, preparation);
  // A background promotion can replace the city source during preparation.
  if (!prepared && options.isCurrent()) prepared = await policy.prepareEffectiveCityCollection(undefined, preparation);
  const seen = new Set();
  for (const feature of prepared?.collection?.features || []) {
    const pause = checkSlice();
    if (pause) await pause;
    const id = getCityCanonicalId(feature);
    if (!id || seen.has(id) || state.cityNameOverrides?.[id]?.hidden
        || isCityScenarioTagExcludedFromReveal(policy.getCityScenarioTag(feature))) continue;
    const coordinates = pointCoordinates(labelsRuntime.getCityGeoCoordinates(feature));
    const name = labelsRuntime.getCityDisplayLabel(feature);
    if (!coordinates || !name) continue;
    const capital = !!feature.properties?.__city_is_capital;
    const rank = getCitySettlementRank(feature, state.activeScenarioId);
    const minZoom = capital ? 1 : Math.max(MIN_ZOOM_BY_RANK[rank], getCityEffectiveMinZoom(feature));
    const population = feature.properties?.__city_population ?? feature.properties?.population;
    seen.add(id);
    const priority = (capital ? 1e13 : 0) + getCitySettlementRankWeight(rank) * 1e12 + getCitySortWeight(feature);
    const countryCode = String(feature.properties?.country_code || feature.properties?.__city_country_code || "").trim().toUpperCase();
    index.add({ id, coordinates, name, rank, capital, population, countryCode, minZoom, priority });
  }
}

function nameOf(record, language) {
  const { names, name, name_zh, name_en } = record;
  const label = names?.[language] || (language === "zh" ? name_zh : name_en) || name || name_en || name_zh;
  return typeof label === "string" ? label.trim() : "";
}

function landmarkCollector(state, context, publish) {
  const language = state.currentLanguage?.startsWith("zh") ? "zh" : "en";
  const region = getRegionalLayerFilter(state);
  const seen = new Set();
  return (record) => {
    if (!record?.id || seen.has(record.id) || !isGlobeLandmarkAllowed(record, context)) return;
    const coordinates = pointCoordinates(record.coordinates);
    const name = nameOf(record, language);
    if (!coordinates || !name || !includesLandmark(region, coordinates, record.kind)) return;
    const priority = Number.isFinite(record.priority) ? record.priority : 1;
    const featureZoom = Number.isFinite(record.minZoom) ? record.minZoom : (priority >= 3 ? 14 : 22);
    const minZoom = Math.max(record.kind === "monument" ? 32 : 14, featureZoom);
    seen.add(record.id);
    publish({ ...record, coordinates, name, priority, minZoom });
  };
}

// Keep the jump menu in sync with the scene without loading cities, ports
// or railways when the viewer first opens.
export function globeMonuments(state) {
  const monuments = [];
  const add = landmarkCollector(state, getGlobeLandmarkContext(state), record => monuments.push(record));
  addMonuments(state, add);
  return monuments;
}

function addMonuments(state, add) {
  const authored = state.activeScenarioManifest?.terrain_landmarks;
  for (const record of Array.isArray(authored) ? authored : []) {
    add({ priority: 5, ...record, kind: "monument" });
  }
  for (const record of GLOBE_LANDMARK_CATALOG) add({ kind: "monument", priority: 5, ...record });
}

async function addLandmarks(index, cities, state, context, checkSlice) {
  const add = landmarkCollector(state, context, record => index.add(record));
  const language = state.currentLanguage?.startsWith("zh") ? "zh" : "en";
  addMonuments(state, add);
  if (context.modern) {
    for (const [kind, key] of FACILITIES) {
      for (const feature of globalLayer(state, key)?.features || []) {
        const pause = checkSlice();
        if (pause) await pause;
        if (feature.geometry?.type !== "Point") continue;
        const props = feature.properties || {};
        const coordinates = feature.geometry.coordinates;
        const id = kind + ":" + getTransportFacilityEntryStableSortKey(feature, props, coordinates);
        add({
          id, coordinates, kind, name: nameOf(props, language) || props.iata || props.icao,
          priority: getTransportOverviewPointImportanceRank(feature),
          source: props.source || key, modernReference: true,
        });
      }
    }
  }
  const eraScope = getGlobeEraRailScope(state.activeScenarioManifest, context);
  if (!eraScope) return;
  for (const feature of state.scenarioEraRailwaysData?.features || []) {
    const pause = checkSlice();
    if (pause) await pause;
    if (feature.properties?.kind !== "supply_node" || feature.geometry?.type !== "Point") continue;
    const coordinates = pointCoordinates(feature.geometry.coordinates);
    if (!coordinates) continue;
    // The authored railway layer names no station buildings. Use the nearest
    // settlement within 8 km to describe the geographic node when possible.
    let nearest, best = -Infinity;
    cities.visit(coordinates, 8 / 6371, (city, dot) => {
      if (dot > best || (dot === best && city.id < nearest.id)) {
        nearest = city;
        best = dot;
      }
    });
    const generic = language === "zh" ? "铁路节点" : "Rail junction";
    const name = nameOf(feature.properties, language)
      || (nearest ? (language === "zh" ? nearest.name + generic : nearest.name + " rail junction") : generic);
    add({
      id: "rail:" + (feature.properties?.id || coordinates.join(",")),
      coordinates, kind: "rail", name, priority: nearest?.capital || nearest?.rank === "metropolis" ? 3 : 2,
      ...eraScope,
    });
  }
}

function includesLandmark(region, point, kind) {
  if (!region) return true;
  if (kind !== "port") return !!region.hostAt(point);
  // A catalog port can be anchored just seaward of its parcel.
  const [west, south, east, north] = region.region.bounds;
  const [lon, lat] = point;
  return lat >= south && lat <= north && (west <= east ? lon >= west && lon <= east : lon >= west || lon <= east);
}

export async function loadGlobeSettlements(state, { labelsRuntime } = {}, { signal } = {}) {
  signal?.throwIfAborted();
  const { activeScenarioId, sceneGeneration, activeScenarioManifest } = state;
  const isCurrent = () => !signal?.aborted && state.activeScenarioId === activeScenarioId
    && state.sceneGeneration === sceneGeneration
    && state.activeScenarioManifest?.bookmark_date === activeScenarioManifest?.bookmark_date;
  const context = getGlobeLandmarkContext(state);
  const cityIndex = createPointIndex();
  const landmarkIndex = createPointIndex();
  const query = makeQuery(cityIndex, landmarkIndex, isCurrent);
  await ensureSources(state, context, labelsRuntime, { signal, isCurrent });
  if (!isCurrent()) return { query };

  let deadline = performance.now() + 5;
  function checkSlice() {
    if (!isCurrent()) throw signal?.reason ?? new DOMException("Terrain settlement source changed.", "AbortError");
    if (performance.now() < deadline) return null;
    return yieldToBackground().then(() => {
      if (!isCurrent()) throw signal?.reason ?? new DOMException("Terrain settlement source changed.", "AbortError");
      deadline = performance.now() + 5;
    });
  }
  await addCities(cityIndex, state, labelsRuntime, { signal, isCurrent }, checkSlice);
  await addLandmarks(landmarkIndex, cityIndex, state, context, checkSlice);
  signal?.throwIfAborted();
  return { query };
}
