import assert from "node:assert/strict";
import test from "node:test";
import { collectGlobeTransport, ensureGlobeTransport } from "../js/core/globe/globe_transport.js";

const collection = (...features) => ({ type: "FeatureCollection", features });
const line = (y, properties, length = 15) => ({
  type: "Feature", properties,
  geometry: { type: "LineString", coordinates: [[0, y], [length, y]] },
});
const point = (x, properties) => ({
  type: "Feature", properties, geometry: { type: "Point", coordinates: [x, 2] },
});
const state = () => ({ showTransport: true, activeScenarioId: "modern_world", styleConfig: { transportOverview: {} } });
const at = (strokes, zoom) => strokes.filter(s => s.minZoom <= zoom && zoom < s.maxZoom);
const ys = (strokes, zoom) => at(strokes, zoom).filter(s => s.color !== "#fff8eb")
  .flatMap(s => s.geometry.coordinates.map(c => c[0][1])).sort((a, b) => a - b);

test("transport only loads visible preview layers, joining the editor's caches and tolerating failed requests", async () => {
  const calls = [];
  const map = { ...state(), showTransport: false, showAirports: true, showPorts: true,
    showRoad: true, showRail: true, showEraRailways: true,
    scenarioEraRailwaysData: collection(line(0, { kind: "railway", level: 3 })),
    contextLayerExternalDataByName: { ports: collection() },
    ensureContextLayerDataFn(keys, options) { calls.push([keys, options.renderNow]); },
  };
  await ensureGlobeTransport(map);
  assert.deepEqual(await collectGlobeTransport(map), { strokes: [], points: [] });
  assert.deepEqual(calls, []);
  map.showTransport = true;
  await ensureGlobeTransport(map);
  assert.deepEqual(calls, [[["airports", "roads"], false]]);
  map.scenarioEraRailwaysData = collection();
  map.showAirports = map.showRoad = false;
  await ensureGlobeTransport(map);
  assert.deepEqual(calls[1], [["railways"], false]);
  map.ensureContextLayerDataFn = async () => { throw new Error("offline"); };
  await assert.doesNotReject(ensureGlobeTransport(map));
});

test("era rail keeps hub connectors and the configured rail style, suppressing modern lines until disabled", async () => {
  const map = { ...state(), activeScenarioId: "hoi4_1936", showRail: true, showEraRailways: true,
    railwaysData: collection(line(8, { class: "mainline" })),
    scenarioEraRailwaysData: collection(
      line(1, { kind: "railway", level: 3 }),
      line(2, { kind: "railway", level: 2 }),
      line(3, { kind: "railway", level: 1 }),
      line(4, { kind: "railway", level: 5 }),
      { ...line(0, { kind: "railway", level: 1 }), geometry: { type: "LineString", coordinates: [[0, 1], [0, 4]] } },
      point(0, { kind: "supply_node" }),
    ),
  };
  map.styleConfig.transportOverview.rail = { primaryColor: "#123456", opacity: 0.2 };
  const before = structuredClone(map);
  const { strokes, points } = await collectGlobeTransport(map);
  assert.deepEqual(map, before);
  assert.deepEqual(ys(strokes, 1), [1, 1, 4]);
  assert.deepEqual(ys(strokes, 2), [1, 1, 2, 4]);
  assert.deepEqual(ys(strokes, 5), [1, 1, 2, 3, 4]);
  assert.ok(at(strokes, 1).every(s => s.color === "#123456" && s.alpha < .2 && s.dash.length === 2));
  assert.ok(at(strokes, 2).some(s => s.color === "#fff8eb"));
  assert.equal(points.length, 1);
  assert.equal(points[0].kind, "rail");
  assert.equal(points[0].minZoom, 1.65);
  map.showEraRailways = false;
  const modern = await collectGlobeTransport(map);
  assert.deepEqual(ys(modern.strokes, 1), [8]);
  assert.equal(modern.points.length, 0);
});

test("modern roads obey corridor lengths, activity, scale and complete country pack replacement", async () => {
  const map = { ...state(), showRoad: true, roadsData: collection(
    line(1, { class: "motorway", country_iso: "JP" }),
    line(2, { class: "motorway", status: "inactive" }),
    line(3, { class: "trunk" }),
    line(4, { class: "motorway" }, .001),
    { ...line(5, { class: "motorway" }, .001), corridor: { radians: 0.1 } },
  ), transportCountryOverlayState: { packsById: {
    jp: { family: "road", iso2: "JP", completeness: "complete", status: "ready", inView: true,
      collectionsByLayer: { roads: collection(line(7, { road_class: "motorway" })) } },
  } } };
  const { strokes } = await collectGlobeTransport(map);
  assert.deepEqual(ys(strokes, 1), []);
  assert.deepEqual(ys(strokes, 2), [1, 5]);
  assert.deepEqual(ys(strokes, 5), [3, 5, 7]);
  map.styleConfig.transportOverview.road = { opacity: 0 };
  assert.deepEqual((await collectGlobeTransport(map)).strokes, []);
});

test("facilities apply the scenario's rank and naming policies and suppress replaced or disabled markers", async () => {
  const map = { ...state(), showAirports: true, showPorts: true,
    airportsData: collection(point(1, { importance_rank: 3, iata: "AAA" }), point(2, { importance_rank: 2, iata: "BBB" })),
    portsData: collection(point(5, { importance_rank: 3, name: "New Port", city: "Seattle" })),
    transportCountryOverlayState: { packsById: {
      local: { family: "airport", status: "ready", inView: true, collectionsByLayer: {
        airports: collection(point(3, { importance_rank: 3, iata: "AAA" })),
      } },
    } },
  };
  const { points } = await collectGlobeTransport(map);
  assert.equal(points.length, 3);
  assert.deepEqual(points.find(p => p.label === "AAA").coordinates, [3, 2]);
  assert.equal(points.find(p => p.label === "BBB").minZoom, 4.1);
  map.activeScenarioId = "tno_1962";
  const historical = (await collectGlobeTransport(map)).points;
  assert.equal(historical.length, 2);
  assert.equal(historical.find(p => p.kind === "airport").label, "");
  assert.equal(historical.find(p => p.kind === "port").label, "Seattle");
  map.showPorts = false;
  map.styleConfig.transportOverview.airport = { opacity: 0 };
  assert.deepEqual((await collectGlobeTransport(map)).points, []);
});

test("regional maps with hidden backdrops and aborted snapshots do not demand global networks", async () => {
  const map = { ...state(), showRail: true, activeScenarioManifest: { region: { bounds: [0, 0, 10, 10], backdrop: "none" } },
    railwaysData: collection(line(1, { class: "mainline" })) };
  assert.deepEqual(await collectGlobeTransport(map), { points: [], strokes: [] });
  const signal = AbortSignal.abort();
  await assert.rejects(ensureGlobeTransport(map, { signal }), { name: "AbortError" });
  await assert.rejects(collectGlobeTransport(map, {}, { signal }), { name: "AbortError" });
});
