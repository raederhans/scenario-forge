import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CITY_NOTES, getCityNote } from "../js/ui/city_notes.js";

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("scenario city notes describe visible cities with a valid stable ID and two usable translations", () => {
  const world = json("../data/world_cities.geojson");
  const baseCities = new Map(world.features.map(feature => [feature.properties.id, feature]));
  for (const [scenarioId, notes] of Object.entries(CITY_NOTES)) {
    const overrides = json(`../data/scenarios/${scenarioId}/city_overrides.json`).cities;
    const owners = json(`../data/scenarios/${scenarioId}/owners.by_feature.json`).owners;
    assert.ok(Object.keys(notes).length >= (scenarioId === "modern_world" ? 8 : 15), scenarioId);
    for (const [cityId, pair] of Object.entries(notes)) {
      const city = baseCities.get(cityId);
      const override = overrides[cityId] || {};
      assert.ok(city, `${scenarioId}/${cityId}: base city exists`);
      assert.notEqual(override.hidden, true, `${scenarioId}/${cityId}: visible settlement`);
      const host = override.host_feature_id || city.properties.host_feature_id;
      assert.ok(owners[host], `${scenarioId}/${cityId}: real scenario territory`);
      assert.equal(pair.length, 2);
      assert.match(pair[0], /\p{Script=Han}{2}/u);
      assert.match(pair[1], /[A-Za-z]{4}/);
      assert.ok(pair.every(text => text.trim().length > 30 && text.length < 400), `${scenarioId}/${cityId}: concise prose`);
      assert.equal(getCityNote({ scenarioId, cityId, language: "zh" }), pair[0]);
      assert.equal(getCityNote({ scenarioId, cityId, language: "en" }), pair[1]);
    }
  }
});

test("the same city ID receives different notes for different opening dates", () => {
  const cityId = "CITY::ne::1159151385"; // Nanking
  const note = scenarioId => getCityNote({ scenarioId, cityId, language: "zh" });
  assert.match(note("hoi4_1936"), /国民政府所在地/);
  assert.match(note("hoi4_1939"), /维新政府/);
  assert.match(note("tno_1962"), /共荣圈/);
  assert.equal(note("modern_world"), "");
  assert.equal(note("rcw_1919"), "");
  const sameNameDifferentId = { scenarioId: "hoi4_1936", cityId: "CITY::gn::5601538", language: "en" }; // Moscow, Idaho
  assert.equal(getCityNote(sameNameDifferentId), "");
});

test("unknown cities and inherited object keys have no city note", () => {
  for (const [scenarioId, cityId] of [
    ["blank_base", "CITY::ne::1159151385"],
    ["tno_1962", "custom-city"],
    ["toString", "constructor"],
    ["hoi4_1936", "__proto__"],
  ]) {
    assert.equal(getCityNote({ scenarioId, cityId, language: "zh" }), "");
  }
});

test("modern Japan transport notes use the corresponding map cities and their connections", () => {
  const note = cityId => getCityNote({ scenarioId: "modern_world", cityId, language: "zh" });
  assert.match(note("CITY::ne::1159151609"), /东海道新干线/); // Tokyo
  assert.match(note("CITY::ne::1159130231"), /濑户大桥/); // Okayama
  assert.match(note("CITY::ne::1159141097"), /关门海峡/); // Kitakyushu
  assert.match(note("CITY::ne::1159149927"), /博多站/); // Fukuoka
});
