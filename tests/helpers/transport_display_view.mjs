import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadContextLayerPack } from "../../js/core/data_loader/context_pack_loader.js";
import { createTransportOverviewRenderOwner } from "../../js/core/renderer/transport_overview_render_owner.js";
import { attachTransportCorridors } from "../../js/core/transport_corridors.js";

const require = createRequire(import.meta.url);
export const d3 = require("../../vendor/d3.v7.min.js");
const topojson = require("../../vendor/topojson-client.min.js");

export async function loadTransportViewData() {
  globalThis.topojson = topojson;
  globalThis.d3 = d3;
  const data = {};
  for (const key of ["roads", "railways", "airports", "ports"]) {
    data[key + "Data"] = await loadContextLayerPack(key, { json: path => JSON.parse(readFileSync(path)) });
  }
  return data;
}

class CanvasPath {
  moveTo() {} lineTo() {} closePath() {} arc() {}
}

export function transportView(data) {
  const state = { ...data, width: 1440, height: 900, dpr: 2, showTransport: true, showRoad: true,
    showRail: true, showAirports: true, showPorts: true, styleConfig: {} };
  const projection = d3.geoEqualEarth().scale(252.7127846).precision(.1).translate([0,0]);
  const ctx = new Proxy({ canvas: { width: 2880, height: 1800 } }, {
    get: (target, key) => target[key] ?? (() => {}),
  });
  const raw = d3.geoPath(projection, ctx);
  const path = feature => { raw.context().feature = feature; raw(feature); };
  path.context = (...args) => args.length ? raw.context(...args) : raw.context();
  path.bounds = raw.bounds;
  path.measure = raw.measure;
  const paths = new Set(), points = [], labels = [], metrics = {};
  ctx.fillText = label => labels.push(label);
  ctx.stroke = p => { if (p?.feature) paths.add(p.feature); };
  const owner = createTransportOverviewRenderOwner({ state, helpers: {
    getProjection: () => projection, getPathCanvas: () => path, getPath2D: () => CanvasPath,
    getContext: () => ctx, nowMs: performance.now.bind(performance),
    getLineMidpointFromCoordinates: coords => coords[Math.floor(coords.length / 2)], getMultiLineLabelAnchor: () => null,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)), mixCanvasColors: c => c,
    getFeatureCollectionFeatureCount: c => c?.features?.length || 0,
    buildFacilityEntryKey: () => "", buildFacilityTooltipText: () => "", getActiveFacilityHighlightEntry: () => null,
    getFacilityHoverRadiusPx: () => 4, clearFacilityHoverEntries: () => {},
    setVisibleFacilityHoverEntries: (family, entries) => points.push(...entries),
    collectContextMetric: (name, ms, metric) => { metrics[name] = metric; },
  } });
  function setView(center, k, historical = false) {
    state.activeScenarioId = historical ? "rcw_1919" : "modern_world";
    const [cx, cy] = projection(center);
    const x = 720 - cx*k, y = 450 - cy*k;
    state.zoomTransform = { k, x, y };
    ctx.getTransform = () => ({ a: 2*k, d: 2*k, e: 2*x, f: 2*y, b: 0, c: 0,
      inverse: () => ({ a: .5/k, d: .5/k, e: -x/k, f: -y/k, b: 0, c: 0 }) });
    owner.resetLabelCandidates();
    points.length = 0;
    labels.length = 0;
  }
  function drawLines(family) {
    paths.clear();
    owner[family === "rail" ? "drawRailwaysLayer" : "drawRoadsLayer"](state.zoomTransform.k);
    return paths;
  }
  function density(features) {
    const { k, x, y } = state.zoomTransform;
    const screen = d3.geoEqualEarth().scale(252.7127846*k).precision(.1*k).translate([x,y]).clipExtent([[0,0],[1440,900]]);
    return d3.geoPath(screen).measure({type:"FeatureCollection",features:[...features]}) / 1296;
  }
  return { state, owner, points, labels, metrics, setView, drawLines, density };
}

if (process.argv.includes("--first-frame")) {
  const read = path => JSON.parse(readFileSync(path));
  const data = {}, shards = [];
  for (const [family,key] of [["road","roads"],["rail","railways"]]) {
    const features = [];
    const catalog = read("data/transport_layers/global_"+family+"/catalog.json");
    for (const entry of catalog.entries) {
      const manifest = read(entry.manifest_path);
      const topology = read(manifest.paths.preview[key]);
      const object = topology.objects[key];
      const collection = topojson.feature(topology,object);
      shards.push({collection,object});
      features.push(...collection.features);
    }
    data[key+"Data"] = {type:"FeatureCollection",features};
  }
  for (const family of ["airport","port"]) {
    data[family+"sData"] = read("data/transport_layers/global_"+family+"/"+family+"s.geojson");
  }
  const view = transportView(data);
  view.setView([120,31],6);
  const start = performance.now();
  for (const {collection,object} of shards) attachTransportCorridors(collection,object);
  const lookup = performance.now();
  view.drawLines("road");
  view.drawLines("rail");
  const end = performance.now();
  console.log({ lookupMs:lookup-start, drawMs:end-lookup, totalMs:end-start });
}

