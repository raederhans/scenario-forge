export function normalizeTransportCountryCoverageCatalog(json) {
  return Object.fromEntries(Object.entries(json ?? {}).map(([packId, record]) => [
    packId,
    {
      iso2: record.iso2.trim().toUpperCase(),
      family: record.family.trim().toLowerCase(),
      completeness: record.completeness,
      coverage_bbox: [...record.coverage_bbox],
    },
  ]));
}

export function getCompleteCoverageIsoSetForFamily(catalog, family) {
  return new Set(Object.values(catalog)
    .filter((record) => record.family === family && record.completeness === "complete")
    .map((record) => record.iso2));
}

export function isGlobalLineFeatureCoveredByCompletePack(feature, completeIsoSet) {
  const iso = feature?.properties?.country_iso;
  return Boolean(iso && completeIsoSet.has(iso));
}
