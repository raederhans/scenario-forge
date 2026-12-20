// 这份 helper 必须同时兼容：
// 1. 主线程 ESM import
// 2. startup_boot.worker.js 里的 importScripts
// 所以这里保持纯脚本语法，并把 API 挂到 globalThis。

var SCENARIO_FORGE_FEATURE_IDENTITY_SHARED = (() => {
  const FEATURE_ID_KEYS = Object.freeze(["id", "NUTS_ID"]);
  const COUNTRY_CODE_KEYS = Object.freeze([
    "cntr_code",
    "CNTR_CODE",
    "CNTR",
    "iso_a2",
    "ISO_A2",
    "iso_a2_eh",
    "ISO_A2_EH",
    "adm0_a2",
    "ADM0_A2",
    "country_code",
    "countryCode",
    // Ownerless island restoration carries geographic provenance without
    // assigning any scenario owner, controller or core.
    "source_geo_iso2",
    "__city_country_code",
  ]);
  const STABLE_KEY_KEYS = Object.freeze([
    "__city_stable_key",
    "stable_key",
    "stableKey",
    "locale_key",
    "localeKey",
    "__city_id",
    "id",
    "NUTS_ID",
    "__city_host_feature_id",
  ]);
  const RESERVED_COUNTRY_CODES = new Set(["ZZ", "XX"]);

  function getFeatureProperties(featureLike) {
    return featureLike && typeof featureLike === "object" ? (featureLike.properties || {}) : {};
  }

  function normalizeText(value) {
    return String(value ?? "").trim();
  }

  function pickFirstText(source, keys) {
    for (const key of keys) {
      const text = normalizeText(source?.[key]);
      if (text) return text;
    }
    return "";
  }

  function normalizeFeatureIdentityOptions(options = {}) {
    return options && typeof options === "object" ? options : {};
  }

  function defaultCountryCodeNormalizer(rawCode) {
    return normalizeText(rawCode).toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function isCountryCodeLike(value) {
    return /^[A-Z0-9]{2,3}$/.test(value) && /[A-Z]/.test(value);
  }

  function isDerivedCountryCodeLike(value) {
    return /^[A-Z]{2,3}$/.test(value);
  }

  // Natural Earth admin IDs in blank_base. Use published cntr_code for
  // retained parcels and source iso_a2 for restorations, never owner tags.
  const ADMIN_COUNTRIES = Object.freeze({
    AFG: "AF", ARE: "AE", ARM: "AM", AZE: "AZ", BGD: "BD", BHR: "BH", BTN: "BT",
    DZA: "DZ", EGY: "EG", GAZ: "PS", GEO: "GE", IRN: "IR", IRQ: "IQ", ISR: "IL",
    JOR: "JO", JPN: "JP", KAZ: "KZ", KGZ: "KG", KHM: "KH", KOR: "KR", KWT: "KW",
    LAO: "LA", LBN: "LB", LBY: "LY", LKA: "LK", MAR: "MA", MDA: "MD", MMR: "MM",
    MNG: "MN", MYS: "MY", NPL: "NP", OMN: "OM", PAK: "PK", PHL: "PH", PRK: "KP",
    QAT: "QA", SAU: "SA", SGP: "SG", SYR: "SY", THA: "TH", TJK: "TJ", TKM: "TM",
    TUN: "TN", TWN: "TW", UZB: "UZ", VNM: "VN", WEB: "PS", YEM: "YE",
    ABW: "AW", AIA: "AI", ASM: "AS", ATG: "AG", BHS: "BS", BMU: "BM", BRB: "BB",
    CUW: "CW", CYM: "KY", DMA: "DM", FJI: "FJ", FSM: "FM", GIB: "GI", GRD: "GD",
    GUM: "GU", KIR: "KI", KNA: "KN", LCA: "LC", MAF: "MF", MEX: "MX", MHL: "MH",
    MNP: "MP", MSR: "MS", MUS: "MU", NCL: "NC", NIU: "NU", NZL: "NZ", PLW: "PW",
    PYF: "PF", SHN: "SH", SLB: "SB", SXM: "SX", SYC: "SC", TCA: "TC", TON: "TO",
    // KAB is the Baikonur lease within Qyzylorda, Kazakhstan.
    KAB: "KZ", UGA: "UG", VCT: "VC", VGB: "VG", VIR: "VI", VUT: "VU", WLF: "WF", WSM: "WS",
  });

  function extractCountryCodeFromId(value) {
    const text = normalizeText(value).toUpperCase();
    if (!text) return "";
    // This namespace contains arbitrary Natural Earth source IDs, not a
    // country prefix. It must carry explicit source_geo_iso2 provenance.
    if (text.startsWith("ISLAND_NE_") || text.startsWith("CAPITAL_ISLAND_NE_")) return "";
    // Blank-map recovery preserves the original Natural Earth admin-1 code.
    // The recovery namespace itself cannot identify a geographic country.
    const recovered = text.startsWith("BLANK_SOURCE_NE_");
    const source = recovered ? text.slice("BLANK_SOURCE_NE_".length) : text.split("__SPLIT_", 1)[0];
    const admin = source.match(/^([A-Z]{3})(?:-\d+|\+\d{2}\?)$/)?.[1];
    if (admin) return ADMIN_COUNTRIES[admin] || admin;
    if (recovered) return "";
    // These GISCO NUTS-3 series use a letter in the third position. Keep
    // their region code out of the country key, including after a split.
    if (/^(?:UK[C-N]|IT[CF-I]|DE[A-G]|TR[A-C])[0-9][A-Z0-9](?:__|$)/.test(text)) return text.slice(0, 2);
    const prefix = text.split(/[-_]/)[0];
    if (isDerivedCountryCodeLike(prefix)) return prefix;
    const match = prefix.match(/^[A-Z]{2,3}/)?.[0] || "";
    return isDerivedCountryCodeLike(match) ? match : "";
  }

  function normalizeFeatureCountryCode(rawCode, options = {}) {
    const {
      allowReserved = false,
      normalizeAlias = defaultCountryCodeNormalizer,
    } = normalizeFeatureIdentityOptions(options);
    const code = normalizeAlias(rawCode);
    if (!isCountryCodeLike(code)) return "";
    if (!allowReserved && RESERVED_COUNTRY_CODES.has(code)) return "";
    return code;
  }

  function getFeatureId(featureOrId, options = {}) {
    const { fallback = "" } = normalizeFeatureIdentityOptions(options);
    if (typeof featureOrId === "string" || typeof featureOrId === "number") {
      return normalizeText(featureOrId) || normalizeText(fallback);
    }
    const props = getFeatureProperties(featureOrId);
    return (
      pickFirstText(props, FEATURE_ID_KEYS) ||
      normalizeText(featureOrId?.id) ||
      normalizeText(fallback)
    );
  }

  function getCountryCode(featureLike, options = {}) {
    const {
      allowReserved = false,
      fallbackCountryCode = "",
      fallbackId = "",
      normalizeAlias = defaultCountryCodeNormalizer,
      useIdFallback = true,
    } = normalizeFeatureIdentityOptions(options);
    const props = getFeatureProperties(featureLike);
    const direct = normalizeFeatureCountryCode(pickFirstText(props, COUNTRY_CODE_KEYS), {
      allowReserved,
      normalizeAlias,
    });
    if (direct) return direct;
    const fallbackCode = normalizeFeatureCountryCode(fallbackCountryCode, {
      allowReserved,
      normalizeAlias,
    });
    if (fallbackCode) return fallbackCode;
    if (!useIdFallback) return "";
    return normalizeFeatureCountryCode(
      extractCountryCodeFromId(pickFirstText(props, FEATURE_ID_KEYS)) ||
        extractCountryCodeFromId(featureLike?.id) ||
        extractCountryCodeFromId(fallbackId),
      { allowReserved, normalizeAlias }
    );
  }

  function getStableKey(featureLike, options = {}) {
    const { fallback = "", useIdFallback = true } = normalizeFeatureIdentityOptions(options);
    const props = getFeatureProperties(featureLike);
    const direct = pickFirstText(props, STABLE_KEY_KEYS);
    if (direct) return direct;
    if (useIdFallback) {
      const id = normalizeText(featureLike?.id);
      if (id) return id;
    }
    return normalizeText(fallback);
  }

  return Object.freeze({
    COUNTRY_CODE_KEYS,
    FEATURE_ID_KEYS,
    RESERVED_COUNTRY_CODES,
    STABLE_KEY_KEYS,
    defaultCountryCodeNormalizer,
    extractCountryCodeFromId,
    getCountryCode,
    getFeatureId,
    getStableKey,
    isDerivedCountryCodeLike,
    isCountryCodeLike,
    normalizeFeatureCountryCode,
    normalizeFeatureIdentityOptions,
    normalizeText,
    pickFirstText,
  });
})();

globalThis.__scenarioForgeFeatureIdentityShared = SCENARIO_FORGE_FEATURE_IDENTITY_SHARED;
