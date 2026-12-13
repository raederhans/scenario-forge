import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { normalizeCityFeature } from "../js/core/data_loader/city_normalization.js";
import { collectGlobeCities } from "../js/core/globe/globe_cities.js";
import { getGlobeEraRailScope, getGlobeLandmarkContext, isGlobeLandmarkAllowed } from "../js/core/globe/globe_landmark_policy.js";
import { loadGlobeSettlements } from "../js/core/globe/globe_settlements.js";
import { createLabelsRuntime } from "../js/core/map_renderer/labels_runtime.js";

const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const collection = (...features) => ({ type: "FeatureCollection", features });
const point = (coordinates, properties) => ({ type: "Feature", geometry: { type: "Point", coordinates }, properties });
const city = (id, coordinates, properties = {}) => normalizeCityFeature(point(coordinates, {
  id, name_zh: id, name_en: id, host_feature_id: "city-host", base_tier: "major", ...properties,
}), 0);

function labels(state) {
  return createLabelsRuntime({
    runtimeState: state,
    rendererSurfaceHost: { getProjection() { assert.fail("terrain candidates must be geographic"); } },
    normalizeLongitude: n => n,
    clamp: (n, a, b) => Math.max(a, Math.min(n, b)),
    getResolvedFeatureColor: () => "#bbb",
  });
}

function map(scenarioId, date, extra = {}) {
  return {
    activeScenarioId: scenarioId,
    activeScenarioManifest: { bookmark_date: date },
    currentLanguage: "zh",
    showCityPoints: false,
    showTransport: false,
    showAirports: false,
    showPorts: false,
    showEraRailways: false,
    ...extra,
  };
}

test("terrain loads existing geographic catalogs independently of flat and sphere visibility", async () => {
  const state = map("modern_world", "2026.1.1.12", {
    cityNameOverrides: { hidden: { hidden: true }, capital: { zh: "新都" } },
    scenarioCityOverridesData: { capitals_by_tag: { CITY: "capital" } },
    scenarioCountriesByTag: { CITY: { feature_count: 2 } },
    sovereigntyByFeatureId: { "city-host": "CITY" },
    styleConfig: { cityPoints: { opacity: 0, minSettlementRank: "metropolis" } },
  });
  const requested = [];
  state.ensureBaseCityDataFn = async options => {
    requested.push(["cities", options.renderNow]);
    state.worldCitiesData = collection(
      city("capital", [140, 35], { settlement_rank: "small", iso_a2: "JP" }),
      city("little", [139.9, 35], { settlement_rank: "town" }),
      city("medium", [140.1, 35], { settlement_rank: "medium" }),
      city("hidden", [140, 35.1], { settlement_rank: "metropolis" }),
    );
  };
  state.ensureContextLayerDataFn = async (keys, options) => {
    requested.push([keys, options.renderNow]);
    state.portsData = collection(point([140, 35], { name: "Harbour", importance_rank: 3 }));
    state.airportsData = collection(point([140.1, 35], { name: "Airport", importance_rank: 2 }));
  };
  const labelsRuntime = labels(state);
  assert.deepEqual(await collectGlobeCities(state, { labelsRuntime }), []);
  assert.deepEqual(requested, []);
  const { query } = await loadGlobeSettlements(state, { labelsRuntime });
  assert.deepEqual(requested, [["cities", false], [["ports", "airports"], false]]);
  const view = { center: [140, 35], angularRadius: .04 };
  assert.equal(query({ ...view, zoom: 14 }).cities[0].countryCode, "JP");
  assert.deepEqual(query({ ...view, zoom: 7.99 }).cities.map(c => c.name), ["新都"]);
  assert.deepEqual(query({ ...view, zoom: 14 }).cities.map(c => [c.id, c.rank]), [["capital", "small"], ["medium", "medium"]]);
  assert.deepEqual(query({ ...view, zoom: 24 }).cities.map(c => c.id), ["capital", "medium", "little"]);
  assert.deepEqual(query({ ...view, zoom: 14 }).landmarks.map(p => p.kind), ["port"]);
  assert.deepEqual(query({ ...view, zoom: 24, cityLimit: 1 }).cities.map(p => p.id), ["capital"]);
  assert.deepEqual(query({ ...view, zoom: 24, landmarkLimit: 1 }).landmarks.map(p => p.kind), ["port"]);
  assert.deepEqual(query({ ...view, zoom: 24 }).landmarks.map(p => p.kind), ["port", "airport"]);
  assert.equal(state.showCityPoints, false);
  assert.equal(state.showTransport, false);
  assert.equal(state.showAirports, false);
  assert.equal(state.showPorts, false);
});

test("angular search follows the date line and includes points near the poles", async () => {
  const state = map("modern_world", "2026.1.1.12", {
    worldCitiesData: collection(
      city("wrapped", [-179, 0]), city("near", [179, 2]),
      city("outside", [176, 7]), city("at-pole", [-137, 89.2]),
    ),
  });
  const { query } = await loadGlobeSettlements(state, { labelsRuntime: labels(state) });
  assert.deepEqual(query({ center: [179, 0], angularRadius: .04, zoom: 14 }).cities.map(p => p.id), ["near", "wrapped"]);
  assert.deepEqual(query({ center: [30, 89], angularRadius: .04, zoom: 14 }).cities.map(p => p.id), ["at-pole"]);
  assert.deepEqual(query({ center: [179, 0], angularRadius: .04, zoom: 14, cityLimit: 0 }).cities, []);
  state.sceneGeneration = 2;
  assert.deepEqual(query({ center: [179, 0], angularRadius: .04, zoom: 14 }), { cities: [], landmarks: [] });
});

test("landmark visibility requires a source, bookmark year and an explicit historical scenario match", () => {
  const period = getGlobeLandmarkContext(map("tno_1962", "1962.1.1.12"));
  assert.deepEqual(period, { scenarioId: "tno_1962", year: 1962, modern: false });
  const historical = { source: "period survey", scenarioIds: ["tno_1962"], validFromYear: 1920, validThroughYear: 1963 };
  assert.ok(isGlobeLandmarkAllowed(historical, period));
  for (const record of [
    { ...historical, source: "" },
    { ...historical, scenarioIds: ["hoi4_1939"] },
    { ...historical, scenarioIds: undefined },
    { ...historical, validFromYear: 1963 },
    { ...historical, validThroughYear: 1961 },
    { ...historical, validFromYear: undefined },
    { ...historical, modernReference: true },
  ]) assert.equal(isGlobeLandmarkAllowed(record, period), false);
  const unknownPeriod = getGlobeLandmarkContext(map("tno_1962", ""));
  assert.equal(isGlobeLandmarkAllowed(historical, unknownPeriod), false);
  assert.equal(isGlobeLandmarkAllowed({ source: "undated port catalog", modernReference: true }, period), false);
  const rail = read("data/scenarios/tno_1962/manifest.json");
  assert.ok(getGlobeEraRailScope(rail, period));
  assert.equal(getGlobeEraRailScope(rail, { ...period, year: 1936 }), null);
  assert.equal(getGlobeEraRailScope(rail, { ...period, scenarioId: "hoi4_1939" }), null);
});

test("the built-in monuments reveal only at close zoom with the right year and scenario", async () => {
  async function query(scenario) {
    return (await loadGlobeSettlements(map(scenario, "", {
      activeScenarioManifest: read("data/scenarios/" + scenario + "/manifest.json"),
      scenarioEraRailwaysData: collection(),
    }))).query;
  }
  const [modern, prewar, tno] = await Promise.all([query("modern_world"), query("hoi4_1936"), query("tno_1962")]);
  const shanghai = { center: [121.49, 31.24], angularRadius: .04 };
  assert.deepEqual(modern({ ...shanghai, zoom: 31.99 }).landmarks, []);
  assert.deepEqual(prewar({ ...shanghai, zoom: 32 }).landmarks.map(p => [p.name, p.shape]), [["江海关钟楼", "clock"]]);
  assert.deepEqual(tno({ ...shanghai, zoom: 32 }).landmarks.map(p => p.id), ["shanghai-customs-house"]);
  assert.deepEqual(modern({ ...shanghai, zoom: 32 }).landmarks.map(p => [p.name, p.shape]), [
    ["东方明珠", "pearl"], ["江海关钟楼", "clock"],
  ]);
  const moscow = { center: [37.62, 55.75], angularRadius: .04, zoom: 32 };
  assert.equal(prewar(moscow).landmarks[0].name, "克里姆林宫救世主塔");
  assert.deepEqual(tno(moscow).landmarks, []);
  const expected = [
    [[139.77, 35.68], "东京站丸之内站舍", "dome"],
    [[31.13, 29.98], "胡夫金字塔", "pyramid"],
    [[78.04, 27.17], "泰姬陵", "mausoleum"],
    [[151.21, -33.86], "悉尼歌剧院", "sails"],
    [[55.27, 25.20], "哈利法塔", "needle"],
    [[126.98, 37.56], "崇礼门", "pavilion"],
    [[2.3, 48.8], "埃菲尔铁塔", "lattice"],
    [[-.12, 51.5], "大本钟", "clock"],
    [[13.38, 52.51], "勃兰登堡门", "gate"],
    [[-73.99, 40.75], "帝国大厦", "stepped"],
  ];
  for (const [center, name, shape] of expected) {
    const [landmark] = modern({ center, zoom: 32, angularRadius: .03 }).landmarks;
    assert.equal(landmark.name, name);
    assert.equal(landmark.shape, shape);
    assert.ok(landmark.heightMeters > 0);
    assert.equal(landmark.kind, "monument");
  }
});

test("TNO uses its authored rail nodes and cities without injecting a current global port", async () => {
  const manifest = read("data/scenarios/tno_1962/manifest.json");
  const state = map("tno_1962", "", {
    activeScenarioManifest: manifest,
    worldCitiesData: collection(city("tokyo", [139.76, 35.68])),
    scenarioCityOverridesData: { cities: { tokyo: { city_id: "tokyo", display_name: { zh: "帝都", en: "Imperial Capital" } } } },
    scenarioEraRailwaysData: read(manifest.era_railways_url),
    portsData: collection(point([139.7, 35.5], { name: "Present-day port", importance_rank: 3 })),
    ensureContextLayerDataFn: async () => assert.fail("historical scenes should never fetch modern facilities"),
  });
  const { query } = await loadGlobeSettlements(state, { labelsRuntime: labels(state) });
  const result = query({ center: [139.77, 35.68], zoom: 32, angularRadius: .06 });
  assert.ok(result.cities.some(p => p.name === "帝都"));
  assert.ok(result.landmarks.some(p => p.shape === "dome"));
  const rail = result.landmarks.filter(p => p.kind === "rail");
  assert.ok(rail.length > 0);
  for (const p of rail) {
    assert.equal(p.source, manifest.era_railways_url);
    assert.deepEqual(p.scenarioIds, ["tno_1962"]);
    assert.equal(p.validThroughYear, 1962);
  }
  assert.equal(result.landmarks.some(p => p.kind === "port"), false);
});

test("a terrain load cancelled while waiting for city data cannot publish candidates", async () => {
  const controller = new AbortController();
  const state = map("modern_world", "2026.1.1.12", {
    ensureBaseCityDataFn: async () => { controller.abort(); },
  });
  await assert.rejects(loadGlobeSettlements(state, { labelsRuntime: labels(state) }, { signal: controller.signal }), {
    name: "AbortError",
  });
});
