import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  getCompleteCoverageIsoSetForFamily,
  isGlobalLineFeatureCoveredByCompletePack,
  normalizeTransportCountryCoverageCatalog,
} from "../js/core/transport_country_coverage.js";
import { listTargetMainMapPacks } from "../js/core/transport_pack_resolver.js";

function load(path) {
  return JSON.parse(readFileSync(new URL(`../data/transport_layers/${path}`, import.meta.url)));
}

const catalog = normalizeTransportCountryCoverageCatalog(load("country_coverage.json"));

test("coverage matches the main map packs and their declared bounds", () => {
  const packs = listTargetMainMapPacks();
  assert.deepEqual(Object.keys(catalog).sort(), packs.map(({ packId }) => packId).sort());
  for (const { packId, family } of packs) {
    assert.equal(catalog[packId].family, family);
    assert.deepEqual(catalog[packId].coverage_bbox, load(`${packId}/manifest.json`).clip_bbox);
  }
  const complete = (family) => [...getCompleteCoverageIsoSetForFamily(catalog, family)].sort();
  assert.deepEqual(complete("rail"), ["DE", "FR", "GB", "JP", "US"]);
  assert.deepEqual(complete("road"), ["DE", "GB", "JP", "US"]);
  for (const family of ["airport", "port"]) {
    assert.deepEqual(complete(family), ["CN", "DE", "FR", "GB", "IN", "RU", "US"]);
  }
});

test("global road segments use complete country coverage only", () => {
  const complete = getCompleteCoverageIsoSetForFamily(catalog, "road");
  const roads = load("global_road/shards/e005_e010/roads.preview.topo.json").objects.roads.geometries;
  for (const [iso, expected] of [["DE", true], ["FR", false], [undefined, false]]) {
    const feature = roads.find(({ properties }) => properties.country_iso === iso);
    assert.ok(feature, String(iso));
    assert.equal(isGlobalLineFeatureCoveredByCompletePack(feature, complete), expected);
  }
});
