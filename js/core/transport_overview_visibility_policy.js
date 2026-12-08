import {
  getTransportOverviewLineClassScopeRank,
  resolveTransportOverviewLineStrategy,
  resolveTransportOverviewPointStrategy,
} from "./transport_capability_registry.js";

const TRANSPORT_LINE_CLASS_BY_FAMILY = Object.freeze({
  rail: Object.freeze(["mainline", "regional", "secondary"]),
  road: Object.freeze(["motorway", "trunk", "primary", "secondary"]),
});

const lineClassCache = { rail: new WeakMap(), road: new WeakMap() };

export function getDrawnTransportPacks(state, family) {
  return Object.values(state.transportCountryOverlayState?.packsById || {})
    .filter(pack => pack.family === family && isTransportPackDrawn(pack));
}

export function isTransportPackDrawn(pack) {
  return pack?.status === "ready" && pack.inView;
}

export function getTransportPointMatchKeys(family, properties, coordinates) {
  const fields = family === "airport" ? ["iata", "icao", "unlocode"] : ["unlocode"];
  const keys = [];
  for (const field of fields) {
    const code = String(properties?.[field] || "").trim().toUpperCase();
    if (code) keys.push(`${field}:${code}`);
  }
  const name = properties?.name?.trim().toLowerCase();
  if (name && coordinates) keys.push(`name:${name}:${coordinates[0]},${coordinates[1]}`);
  return keys;
}

function normalizeFamilyId(familyId) {
  return String(familyId || "").trim().toLowerCase();
}

export function getTransportOverviewPointImportanceRank(feature) {
  return Math.max(1, Math.round(Number(feature?.properties?.importance_rank || 1)));
}

export function getTransportOverviewLabelZoomConfig(familyId, labelDensity) {
  const base = familyId === "airport"
    ? { nationalLabelScale: 2.0, regionalLabelScale: 5.0 }
    : { nationalLabelScale: 2.2, regionalLabelScale: 5.4 };
  switch (String(labelDensity || "").trim().toLowerCase()) {
    case "sparse":
      return {
        nationalLabelScale: base.nationalLabelScale + 0.7,
        regionalLabelScale: base.regionalLabelScale + 1.1,
      };
    case "dense":
      return {
        nationalLabelScale: Math.max(0.75, base.nationalLabelScale - 0.35),
        regionalLabelScale: Math.max(1.4, base.regionalLabelScale - 0.9),
      };
    default:
      return base;
  }
}

export function shouldIncludeTransportOverviewPointFeature(feature, strategy = {}) {
  if (strategy.requiredRank != null) return Number(feature?.properties?.importance_rank) === strategy.requiredRank;
  return getTransportOverviewPointImportanceRank(feature) >= Math.max(1, Math.round(Number(strategy.thresholdRank || 1)));
}

export function resolveTransportLineClassFromProperties(familyId, properties) {
  if (!properties || ("status" in properties && properties.status !== "active")) return "";
  if (familyId === "road") {
    const roadClass = String(properties.road_class || "").replace(/_link$/, "");
    return TRANSPORT_LINE_CLASS_BY_FAMILY.road.includes(roadClass) ? roadClass : "";
  }
  if (familyId !== "rail") return "";
  if ("line_class" in properties) {
    if (properties.line_class === "high_speed") return "mainline";
    if (properties.line_class === "trunk") return "regional";
    return "secondary";
  }
  if ("network_class" in properties) return properties.strategic_network === "S" ? "mainline" : "regional";
  if ("railway" in properties) return properties.railway === "rail" ? "regional" : "secondary";
  if ("rail_category" in properties) {
    return /(?:^|,)\s*110[0124]\s*(?:,|$)/.test(properties.rail_category) ? "regional" : "secondary";
  }
  return "regional";
}

export function getTransportOverviewLineFeatureClass(familyId, feature) {
  const family = normalizeFamilyId(familyId);
  const properties = feature?.properties;
  if (!properties || (family !== "rail" && family !== "road")) return "";
  if ("status" in properties && properties.status !== "active") return "";
  if (properties.class) {
    const lineClass = String(properties.class).trim().toLowerCase();
    if (TRANSPORT_LINE_CLASS_BY_FAMILY[family].includes(lineClass)) return lineClass;
  }
  const cache = lineClassCache[family];
  const cached = cache.get(properties);
  if (cached !== undefined) return cached;
  const inferred = resolveTransportLineClassFromProperties(family, properties);
  cache.set(properties, inferred);
  return inferred;
}

export function getTransportOverviewLineRevealRank(familyId, feature, lineClass = "") {
  const normalizedFamilyId = normalizeFamilyId(familyId);
  const properties = feature?.properties || {};
  if (normalizedFamilyId === "road") {
    const defaultRevealRank = lineClass === "motorway" ? 1 : lineClass === "trunk" ? 2 : 3;
    return Math.max(1, Math.round(Number(properties.reveal_rank || defaultRevealRank)));
  }
  return Math.max(1, Math.round(Number(properties.reveal_rank || (lineClass === "mainline" ? 1 : 2))));
}

export function getIncludedTransportOverviewLineClass(familyId, feature, strategy = {}) {
  const normalizedFamilyId = normalizeFamilyId(familyId);
  const lineClass = getTransportOverviewLineFeatureClass(normalizedFamilyId, feature);
  if (!lineClass || (strategy.allowedClasses && !strategy.allowedClasses.includes(lineClass))) return "";
  const revealRank = getTransportOverviewLineRevealRank(normalizedFamilyId, feature, lineClass);
  if (revealRank > Math.max(1, Math.round(Number(strategy.maximumRevealRank || 1)))) return "";
  if (getTransportOverviewLineClassScopeRank(normalizedFamilyId, lineClass) > Math.max(1, Math.round(Number(strategy.minimumScopeRank || 1)))) return "";
  return lineClass;
}

export function shouldIncludeTransportOverviewLineFeature(familyId, feature, strategy = {}) {
  return !!getIncludedTransportOverviewLineClass(familyId, feature, strategy);
}

export function getTransportOverviewFilteredFeatureCount({
  familyId,
  collection,
  familyConfig,
  effectiveScope,
  profile,
  zoomScale,
  visualMode,
}) {
  const features = Array.isArray(collection?.features) ? collection.features : null;
  if (!features) return null;
  const normalizedFamilyId = normalizeFamilyId(familyId);
  const scale = Number(zoomScale || 1);
  if (normalizedFamilyId === "rail" || normalizedFamilyId === "road") {
    const strategy = resolveTransportOverviewLineStrategy(
      normalizedFamilyId,
      { ...familyConfig, ...effectiveScope },
      { scale, visualMode, profile },
    );
    return features.filter((feature) => shouldIncludeTransportOverviewLineFeature(normalizedFamilyId, feature, strategy)).length;
  }
  const strategy = resolveTransportOverviewPointStrategy(
    normalizedFamilyId,
    { ...familyConfig, ...effectiveScope },
    { scale, visualMode, profile },
  );
  return features.filter((feature) => shouldIncludeTransportOverviewPointFeature(feature, strategy)).length;
}
