import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  COUNTRY_PROFILE_SCENARIOS, getCountryProfileImagePath, getEffectiveLeader, getEffectiveSpiritIds, getRulingParty,
  getLoadedCountryLibrary, loadCountryLibrary, normalizeCountryProfileOverrides,
} from "../js/core/country_profiles.js";

const readJson = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const bilingual = (name) => !!name?.zh && !!name?.en;

test("国家资料库分开并行加载，失败资源单独重试，成功内容缓存", async (t) => {
  let leaderCalls = 0;
  let spiritCalls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("modern_world.leaders.json")) {
      leaderCalls++;
      return { ok: true, json: async () => ({ countries: { AA: [{ id: "a", name: { en: "A" } }] }, openingBios: { AA: { en: "bio" } } }) };
    }
    spiritCalls++;
    if (spiritCalls === 1) return { ok: false, status: 503 };
    return { ok: true, json: async () => ({ spirits: { one: { name: { en: "One" } } } }) };
  });
  const first = await loadCountryLibrary("modern_world");
  assert.equal(first.leadersAvailable, true);
  assert.equal(first.spiritsAvailable, false);
  assert.deepEqual(getLoadedCountryLibrary("modern_world"), first);
  const second = await loadCountryLibrary("modern_world");
  assert.equal(second.leadersAvailable, true);
  assert.equal(second.spiritsAvailable, true);
  assert.deepEqual(second.openingBios.AA, { en: "bio" });
  assert.equal(leaderCalls, 1);
  assert.equal(spiritCalls, 2);
  assert.equal(await loadCountryLibrary("modern_world"), second);
  assert.equal(leaderCalls, 1);
  assert.equal(spiritCalls, 2);
});

test("资料库包装无效时重新请求该资源", async (t) => {
  let leaderCalls = 0;
  let spiritCalls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("hoi4_1936.leaders.json")) {
      leaderCalls++;
      return { ok: true, json: async () => leaderCalls === 1 ? { people: {} } : { countries: {} } };
    }
    spiritCalls++;
    return { ok: true, json: async () => ({ spirits: {} }) };
  });
  assert.equal((await loadCountryLibrary("hoi4_1936")).leadersAvailable, false);
  assert.equal((await loadCountryLibrary("hoi4_1936")).leadersAvailable, true);
  assert.equal(leaderCalls, 2);
  assert.equal(spiritCalls, 1);
});

test("人物和精神覆盖只接受有效资料库编号，失效项回退到剧本开局", () => {
  const baseline = { leader: { id: "base", name: { en: "Base" } }, spirits: ["open"] };
  const library = {
    countries: { AA: [{ id: "other", name: { en: "Other" } }] },
    openingBios: { AA: { en: "Opening biography" } }, spirits: { open: {}, extra: {} },
  };
  assert.equal(getEffectiveLeader(baseline, { AA: { leaderId: "other" } }, "AA", library).id, "other");
  assert.deepEqual(getEffectiveLeader(baseline, {}, "AA", library).bio, { en: "Opening biography" });
  assert.equal(getEffectiveLeader(baseline, { AA: { leaderId: "missing" } }, "AA", library).id, "base");
  assert.deepEqual(getEffectiveSpiritIds(baseline, { AA: { spirits: ["extra"] } }, "AA", library), ["extra"]);
  assert.deepEqual(getEffectiveSpiritIds(baseline, { AA: { spirits: ["missing"] } }, "AA", library), ["open"]);
  assert.deepEqual(getEffectiveSpiritIds(baseline, { AA: { spirits: ["a", "b"] } }, "AA",
    { spirits: { a: { group: "one" }, b: { group: "one" } } }), ["open"]);
  assert.deepEqual(getEffectiveSpiritIds(baseline, {}, "AA", null), ["open"]);
  assert.deepEqual(getEffectiveSpiritIds(baseline, { AA: { spirits: [] } }, "AA", { spirits: {} }), ["open"]);
  assert.deepEqual(normalizeCountryProfileOverrides({ AA: { leaderId: "../secret", spirits: ["good", "../secret", 2] } }),
    { AA: { spirits: ["good"] } });
  assert.deepEqual(normalizeCountryProfileOverrides({ AA: { spirits: ["../secret", 2] } }), {});
  assert.deepEqual(normalizeCountryProfileOverrides({ AA: { spirits: [] } }), { AA: { spirits: [] } });
});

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
