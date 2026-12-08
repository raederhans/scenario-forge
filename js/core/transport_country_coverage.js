export function normalizeTransportCountryCoverageCatalog(json) {
  return Object.fromEntries(Object.entries(json ?? {}).map(([packId, record]) => [
    packId,
    {
      iso2: record.iso2.trim().toUpperCase(),
      family: record.family.trim().toLowerCase(),
      completeness: record.completeness,
      coverage_bbox: [...record.coverage_bbox],
      coverage_bboxes: record.coverage_bboxes,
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

export function selectTransportPacksInViewport(catalog, families, [west, south, east, north], margin = 0.15) {
  const width = east >= west ? east - west : east + 360 - west;
  const padding = width * margin;
  const latPadding = (north - south) * margin;
  const start = ((west - padding + 540) % 360) - 180;
  const end = start + width + 2 * padding;
  const intervals = end <= 180 ? [[start, end]] : [[start, 180], [-180, end - 360]];
  return Object.keys(catalog).filter((id) => {
    const { family, coverage_bboxes } = catalog[id];
    return families.includes(family) && coverage_bboxes.some(([left, bottom, right, top]) =>
      bottom <= north + latPadding && top >= south - latPadding
      && intervals.some(([min, max]) => left <= max && right >= min));
  });
}
