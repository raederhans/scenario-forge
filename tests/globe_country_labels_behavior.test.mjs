import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { collectGlobeCountryLabels } from "../js/core/globe/globe_country_labels.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const ring = (west, east, south = -5, north = 5) => [
  [west, south], [west, north], [east, north], [east, south], [west, south],
];
const country = (countryCode, name, ...parts) => ({
  countryCode, name, geometry: { type: "MultiPolygon", coordinates: parts },
});
const helper = (...countries) => ({
  d3, getGlobeCountrySource: async () => ({ status: "ready", countries }),
  getCountryLabelColors: () => ({ fill: "#eefcee", stroke: "#234234" }),
});
const world = () => ({
  activeScenarioId: "world", currentLanguage: "en",
  scenarioCountriesByTag: { AAA: {}, BBB: {}, SUB: { presentation: "parent_merged", parent_owner_tag: "AAA" } },
  styleConfig: { countryLabels: { enabled: true, sizeScale: 1.2, opacity: .73 } },
});

test("country anchors use the main land mass, not the planar crop or an average of colonies", async () => {
  const state = world();
  const island = country("BBB", "Small Isle", [ring(101, 103, 12, 14)]);
  const mainland = country("AAA", "Main Land", [ring(-72, -71)], [ring(160, -170)]);
  const helpers = helper(island, mainland);
  const labels = await collectGlobeCountryLabels(state, helpers, []);
  assert.deepEqual(labels.map(label => label.label), ["MAIN LAND", "SMALL ISLE"]);
  assert.ok(Math.abs(labels[0].coordinates[0]) > 160);
  assert.ok(d3.geoContains(mainland.geometry, labels[0].coordinates));
  assert.equal(labels[0].sizeScale, 1.2);
  assert.equal(labels[0].opacity, .73);
  assert.equal(labels[0].color, "#eefcee");
  assert.equal(labels[0].haloColor, "#234234");
  assert.ok(labels[0].minZoom < labels[1].minZoom);
  state.zoomTransform = { x: -3000, y: 5100, k: 11 };
  state.countryNameOverrides = { AAA: { en: "New Title", zh: "新国名" } };
  state.currentLanguage = "zh";
  const renamed = await collectGlobeCountryLabels(state, helpers);
  assert.equal(renamed[0].label, "新国名");
  assert.deepEqual(renamed[0].coordinates, labels[0].coordinates);
  state.currentLanguage = "en";
  state.styleConfig.countryLabels.uppercase = false;
  assert.equal((await collectGlobeCountryLabels(state, helpers))[0].label, "New Title");
});

test("a country surrounding a lake gets a land anchor even when its centroid is underwater", async () => {
  const shape = country("AAA", "Inland", [ring(-10, 10, -10, 10), ring(-6, 6, -6, 6).reverse()]);
  assert.equal(d3.geoContains(shape.geometry, d3.geoCentroid(shape.geometry)), false);
  const [label] = await collectGlobeCountryLabels(world(), helper(shape));
  assert.ok(d3.geoContains(shape.geometry, label.coordinates));
});

test("annexation and merged-parent manual replacements follow flat label suppression", async () => {
  const state = world();
  const helpers = helper(country("AAA", "Parent", [ring(0, 10)]), country("BBB", "Hidden", [ring(31, 38)]));
  helpers.getSuppressedCodes = () => new Set(["BBB"]);
  state.mapLabels = [{ countryCode: "SUB", text: "", lon: 0, lat: 0 }];
  assert.deepEqual(await collectGlobeCountryLabels(state, helpers), []);
  state.annotationView = { showMapLabels: false };
  assert.deepEqual((await collectGlobeCountryLabels(state, helpers)).map(l => l.countryCode), ["AAA"]);
  state.annotationView.showMapLabels = true;
  state.mapLabels[0].replaceCountryName = false;
  assert.equal((await collectGlobeCountryLabels(state, helpers)).length, 1);
});

test("a pending world falls back to baked land with reference membership, edits, and helper exclusions", async () => {
  const state = world();
  state.scenarioBaselineOwnersByFeatureId = { original: "AAA", subject: "SUB", shell: "BBB", sea: "BBB" };
  state.visualOverrides = { original: "#00aa22" };
  const entry = (id, borderKey, x, properties = {}) => ({
    id, borderKey, feature: { type: "Feature", id, properties,
      geometry: { type: "Polygon", coordinates: [ring(x, x + 2)] } },
  });
  const entries = [entry("original", "BBB", 50), entry("subject", "SUB", 10),
    entry("shell", "BBB", -90, { name: "Shell fallback" }),
    entry("sea", "BBB", 20, { water_type: "sea" }), entry("unclaimed", "CCC", -40)];
  const labels = await collectGlobeCountryLabels(state,
    { d3, getGlobeCountrySource: () => ({ status: "pending" }), getCountryName: code => "name " + code }, entries);
  assert.equal(labels.length, 2);
  assert.ok(labels.some(l => l.label === "NAME BBB" && Math.abs(l.coordinates[0] - 51) < 1e-6));
  assert.ok(labels.some(l => l.label === "NAME AAA" && Math.abs(l.coordinates[0] - 11) < 1e-6));
});

test("disabled and blank maps avoid loading, cancellation prevents publishing stale names", async () => {
  const state = world();
  const helpers = { d3, getGlobeCountrySource: () => assert.fail("unnecessary label preparation") };
  state.styleConfig.countryLabels.enabled = false;
  assert.deepEqual(await collectGlobeCountryLabels(state, helpers), []);
  state.styleConfig.countryLabels.enabled = true;
  state.mapSemanticMode = "blank";
  assert.deepEqual(await collectGlobeCountryLabels(state, helpers), []);
  const controller = new AbortController();
  helpers.getGlobeCountrySource = async () => { controller.abort(); return { status: "ready", countries: [] }; };
  await assert.rejects(collectGlobeCountryLabels(world(), helpers, [], { signal: controller.signal }), { name: "AbortError" });
});
