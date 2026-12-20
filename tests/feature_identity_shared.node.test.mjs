import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCountryCodeAlias } from "../js/core/country_code_aliases.js";

const featureIdentity = await import("../js/core/feature_identity.js");

test("country codes normalize aliases and distinguish reserved codes", () => {
  assert.equal(normalizeCountryCodeAlias("UK"), "GB");
  assert.equal(featureIdentity.normalizeFeatureCountryCode("ZZ"), "");
  assert.equal(featureIdentity.normalizeFeatureCountryCode("ZZ", { allowReserved: true }), "ZZ");
  assert.equal(featureIdentity.normalizeFeatureCountryCode("123"), "");
  assert.equal(featureIdentity.normalizeFeatureCountryCode("2RA"), "2RA");
});

test("feature identity prefers NUTS_ID over the feature id and fallback", () => {
  const feature = {
    id: "GB-001",
    properties: {
      NUTS_ID: "GB-ALT",
      iso_a2: "uk",
    },
  };

  assert.equal(featureIdentity.getFeatureId(feature, { fallback: "fallback-id" }), "GB-ALT");
  assert.equal(featureIdentity.getCountryCode(feature), "GB");
});

test("blank recovery and NUTS splits preserve country identity without changing parcel IDs", () => {
  const country = id => featureIdentity.getCountryCode({ properties: { id } });
  for (const id of ["AIA-5114", "ABW-5150", "CYM+00?", "MEX+99?"]) {
    const recovered = "BLANK_SOURCE_NE_" + id;
    assert.equal(country(recovered), country(id));
    assert.equal(featureIdentity.getFeatureId({ properties: { id: recovered } }), recovered);
  }
  assert.notEqual(country("BLANK_SOURCE_NE_ABW-5150"), country("BLANK_SOURCE_NE_AIA-5114"));
  assert.equal(country("BLANK_SOURCE_NE_ABW-other"), "");
  assert.equal(country("BLANK_SOURCE_NE_UGA-2631"), "UG");
  assert.equal(country("BLANK_SOURCE_NE_KAB+00?"), "KZ");
  assert.equal(country("BLANK_SOURCE_NE_UGA-2631__SPLIT_X"), "");
  assert.equal(country("JPN-1837"), "JP");
  assert.equal(country("VNM-1234__SPLIT_WEST"), "VN");
  assert.equal(country("UGA_TAG"), "UGA");
  assert.equal(featureIdentity.getCountryCode({ properties: { id: "UGA-2631", cntr_code: "UGA" } }), "UGA");
  assert.equal(country("UKC12"), "GB");
  assert.equal(country("DEA1A"), "DE");
  assert.equal(country("ITC11__SPLIT_EAST"), "IT");
  assert.equal(country("TRB21"), "TR");
  assert.equal(country("ITA-1234"), "ITA");
  assert.equal(country("ABC11"), "ABC");
  assert.equal(featureIdentity.getCountryCode({ properties: { id: "ITC11", cntr_code: "GB" } }), "GB");
});

test("restored islands use explicit source geography on ownerless maps", () => {
  const id = "ISLAND_NE_ATA_99_8bc682fba354";
  assert.equal(featureIdentity.getCountryCode({ properties: { id } }), "");
  assert.equal(featureIdentity.getCountryCode({ properties: { id, source_geo_iso2: "AQ" } }), "AQ");
  assert.equal(featureIdentity.getCountryCode({ properties: { id, cntr_code: "NO", source_geo_iso2: "AQ" } }), "NO");
});
