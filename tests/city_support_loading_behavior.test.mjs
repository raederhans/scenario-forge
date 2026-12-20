import test from "node:test";
import assert from "node:assert/strict";
import { buildCityLocalizationPatchSteps, mergeCityLocalizationData } from "../js/core/data_loader.js";
import { prepareLocalizationCandidate, prepareFullLocalizationData } from "../js/core/state/content_state.js";
import { createStartupDataPipelineOwner } from "../js/bootstrap/startup_data_pipeline.js";

test("prepared city aliases follow synchronous merge precedence", async () => {
  const aliases = { " Final ": "earlier" };
  const cityAliases = { alias_to_stable_key: aliases, geo: { CITY: { en: "Alias English" } },
    locales: { geo: { CITY: { zh: "覆盖中文" } } }, cities: [{ stable_key: "CITY", name_en: "Final English", aliases: ["Final"] }] };
  const locales = { ui: { retained: "UI" }, geo: { OLD: { en: "Old" }, CITY: { fr: "French" } } };
  const geoAliases = { alias_to_stable_key: { existing: "OLD" } };
  const expected = mergeCityLocalizationData({ locales, geoAliases, cityAliases });
  const patch = await prepareLocalizationCandidate(buildCityLocalizationPatchSteps({ cityAliases }));
  const candidate = await prepareFullLocalizationData({
    uiLocales: locales.ui, geoLocales: locales.geo, aliasToStableKey: geoAliases.alias_to_stable_key, cityPatch: patch,
  });
  assert.deepEqual(candidate.baseGeoLocales, expected.locales.geo);
  assert.deepEqual(candidate.baseGeoAliasToStableKey, expected.geoAliases.alias_to_stable_key);
  assert.equal(candidate.baseGeoAliasToStableKey.Final, "CITY");
  assert.deepEqual(candidate.baseGeoLocales.CITY, expected.cityLocalizationPatch.geo.CITY);
});

test("base map city and full localization hydration publish one immutable alias snapshot", async t => {
  const originalAliases = { Old: "OLD" };
  const cityAliases = { alias_to_stable_key: { Harbor: "id::CITY" } };
  const fullAliases = { Full: "FULL" };
  const cityCollection = { type: "FeatureCollection", features: [{
    type: "Feature", id: "CITY", properties: { name: "Harbor" },
    geometry: { type: "Point", coordinates: [2, 3] },
  }] };
  const previousD3 = globalThis.d3;
  globalThis.d3 = { json: async url => {
    if (url.endsWith("world_cities.geojson")) return cityCollection;
    if (url.endsWith("city_aliases.json")) return cityAliases;
    assert.fail(`Unexpected city resource ${url}`);
  } };
  t.after(() => { if (previousD3) globalThis.d3 = previousD3; else delete globalThis.d3; });
  t.mock.method(globalThis, "fetch", async url => {
    if (url.endsWith("locales.json")) return Response.json({ ui: {}, geo: { FULL: { en: "Full name" } } });
    if (url.endsWith("geo_aliases.json")) return Response.json({ alias_to_stable_key: fullAliases });
    assert.fail(`Unexpected localization resource ${url}`);
  });
  const state = {
    activeScenarioId: "", locales: { ui: {}, geo: { OLD: { en: "Old name" } } },
    baseGeoLocales: { OLD: { en: "Old name" } },
    baseGeoAliasToStableKey: originalAliases, geoAliasToStableKey: originalAliases,
    baseLocalizationLevel: "startup", baseLocalizationDataState: "partial",
  };
  const owner = createStartupDataPipelineOwner({ state, helpers: { yieldToMain: async () => {} } });
  await owner.ensureBaseCityDataReady({ renderNow: false });
  const citySnapshot = state.baseGeoAliasToStableKey;
  assert.equal(state.geoAliasToStableKey, citySnapshot);
  assert.equal(Object.isFrozen(citySnapshot), true);
  assert.equal(citySnapshot.Old, "OLD");
  assert.equal(citySnapshot.Harbor, "id::CITY");
  assert.equal(state.locales.geo["id::CITY"].en, "Harbor");
  assert.notEqual(state.locales.geo, state.baseGeoLocales);
  assert.deepEqual(originalAliases, { Old: "OLD" });
  assert.throws(() => { citySnapshot.Old = "changed"; }, TypeError);

  await owner.ensureFullLocalizationDataReady({ renderNow: false });
  assert.equal(state.baseLocalizationDataState, "loaded");
  assert.equal(state.geoAliasToStableKey, state.baseGeoAliasToStableKey);
  assert.notEqual(state.geoAliasToStableKey, citySnapshot);
  assert.equal(Object.isFrozen(state.geoAliasToStableKey), true);
  assert.equal(state.geoAliasToStableKey.Full, "FULL");
  assert.equal(state.geoAliasToStableKey.Harbor, "id::CITY");
  assert.equal(state.locales.geo.FULL.en, "Full name");
  assert.equal(citySnapshot.Full, undefined);
  assert.deepEqual(fullAliases, { Full: "FULL" });
});
