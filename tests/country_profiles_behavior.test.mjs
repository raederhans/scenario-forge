import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { COUNTRY_PROFILE_SCENARIOS, getCountryProfileImagePath, getRulingParty } from "../js/core/country_profiles.js";

const readJson = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const bilingual = (name) => !!name?.zh && !!name?.en;

test("1939 年西班牙保留剧本政体，开局执政党取手写指定的统一党", () => {
  const profile = readJson("data/country_profiles/v1/hoi4_1939.json").countries.SPR;
  assert.equal(profile.ideology, "neutrality");
  assert.match(getRulingParty(profile).name.en, /^FET y de las JONS/);
});

for (const scenarioId of COUNTRY_PROFILE_SCENARIOS) {
  const doc = readJson(`data/country_profiles/v1/${scenarioId}.json`);
  const countries = readJson(`data/scenarios/${scenarioId}/countries.json`).countries;

  test(`${scenarioId}: every country with territory has a leader and a ruling party`, () => {
    const nonPolitical = ["AQ", "ATA", "ATL", "HM"];
    for (const [tag, country] of Object.entries(countries)) {
      if (!country.feature_count || nonPolitical.includes(tag)) continue;
      const profile = doc.countries[tag];
      assert.ok(profile, tag);
      assert.ok(bilingual(profile.leader.name), tag);
      // 现代剧本里君主国、军政府、自治地区和近期换届未定的国家不列政党；列了就必须认得出执政方。
      if (scenarioId === "modern_world" && !profile.parties?.length) continue;
      assert.ok(bilingual(getRulingParty(profile)?.name), tag);
    }
  });

  test(`${scenarioId}: every reference in a profile can be displayed`, () => {
    const images = new Set();
    for (const [tag, profile] of Object.entries(doc.countries)) {
      for (const { ideology } of profile.parties || []) assert.ok(bilingual(doc.ideologies[ideology]?.name), `${tag} ${ideology}`);
      for (const id of profile.spirits || []) {
        assert.ok(bilingual(doc.spirits[id]?.name), `${tag} ${id}`);
        images.add(doc.spirits[id].image);
      }
      for (const [category, [position]] of Object.entries(profile.policies || {})) {
        assert.ok(bilingual(doc.policies[category]?.name), `${tag} ${category}`);
        assert.ok(bilingual(doc.policies[category].options[position]?.name), `${tag} ${category}`);
      }
      const people = [profile.leader, ...(profile.cabinet || []), ...(profile.military || [])];
      for (const person of people) images.add(person.portrait);
      images.add(profile.flag);
    }
    images.add("icons");
    const missing = [...images].filter((id) => id
      && !existsSync(new URL(`../${getCountryProfileImagePath(scenarioId, id)}`, import.meta.url)));
    assert.deepEqual(missing, []);
  });
}
