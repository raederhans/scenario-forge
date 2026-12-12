import { yieldToBackground } from "../background_yield.js";
import { getCountryNameOverride } from "../country_name_overrides.js";
import { getMapDataBoundary } from "../map_data_boundary.js";
import { replacesCountryLabel } from "../state/strategic_overlay_state.js";
import { getParentMergedParents } from "../renderer/parent_merged_presentation.js";
import { isCountryLabelFeatureEligible } from "../renderer/country_label_source.js";
import { getCountryLabelPolygons } from "../renderer/country_label_geometry.js";
import { buildCountryLabelCandidates } from "../renderer/country_label_layout.js";
import { DARK_LABEL_COLORS, displayText } from "../renderer/country_label_text_style.js";

// The source publishes new immutable geometries when membership changes.
// Rotating or renaming an unchanged territory should never rebuild its anchor.
const anchors = new WeakMap();

function interiorPoint(polygon, d3) {
  const center = d3.geoCentroid(polygon);
  if (!center.every(Number.isFinite)) return null;
  if (d3.geoContains(polygon, center)) return center;

  // Concave countries and countries surrounding a lake can have a centroid
  // outside their borders. Generate the editor's placement candidates on a
  // local map so neither the date line nor the editor's crop splits a ring.
  const local = d3.geoAzimuthalEqualArea().rotate([-center[0], -center[1]]).translate([0, 0]);
  const rings = polygon.coordinates.map(ring => ring.map(point => local(point)));
  for (const { points } of buildCountryLabelCandidates(rings, { maxGridSize: 24, maxCandidates: 8 })) {
    const a = points[0], b = points.at(-1);
    const point = local.invert([(a.x + b.x) / 2, (a.y + b.y) / 2]);
    if (point?.every(Number.isFinite) && d3.geoContains(polygon, point)) return point;
  }
  return null;
}

function getAnchor(geometry, d3) {
  if (!geometry) return null;
  if (anchors.has(geometry)) return anchors.get(geometry);
  let area = 0, mainland;
  for (const coordinates of getCountryLabelPolygons(geometry)) {
    const polygon = { type: "Polygon", coordinates };
    const size = d3.geoArea(polygon);
    if (size > area && size <= 2 * Math.PI) {
      area = size;
      mainland = polygon;
    }
  }
  // Do not average far-flung colonies or island chains into open water.
  const coordinates = mainland && interiorPoint(mainland, d3);
  const anchor = coordinates ? { area, coordinates } : null;
  anchors.set(geometry, anchor);
  return anchor;
}

// If the shared geometry worker is unavailable, use the already baked global
// feature set. Never borrow the editor's current viewport or its label positions.
function fallbackCountries(state, entries, parents) {
  const reference = getMapDataBoundary(state).reference;
  const groups = new Map();
  for (const { feature, id, borderKey, borders } of entries) {
    if (!feature || borders === false || !isCountryLabelFeatureEligible(feature)) continue;
    let code = state.activeScenarioId ? reference.getScenarioGroupCode(id) : reference.getBaseGroupCode(feature);
    if (!code) continue;
    if (state.visualOverrides?.[id] && state.scenarioCountriesByTag?.[borderKey]) code = borderKey;
    code = parents.get(code) || code;
    if (!groups.has(code)) groups.set(code, { countryCode: code, geometry: { type: "MultiPolygon", coordinates: [] } });
    const group = groups.get(code);
    for (const part of getCountryLabelPolygons(feature.geometry)) group.geometry.coordinates.push(part);
  }
  return groups.values();
}

export async function collectGlobeCountryLabels(state, helpers, entries = [], { signal } = {}) {
  signal?.throwIfAborted();
  const style = state.styleConfig?.countryLabels || {};
  if (style.enabled === false || style.opacity === 0 || state.mapSemanticMode === "blank"
    || state.activeScenarioId === "blank_base") return [];
  const d3 = helpers.d3 || globalThis.d3;
  if (!d3?.geoContains) return [];
  const source = await helpers.getGlobeCountrySource?.();
  signal?.throwIfAborted();
  if (source?.status === "disabled") return [];
  const parents = getParentMergedParents(state.scenarioCountriesByTag);
  const countries = source?.status === "ready" && !source.membershipStale
    ? source.countries : fallbackCountries(state, entries, parents);
  const suppressed = new Set(helpers.getSuppressedCodes?.());
  const nameOf = (code, name) => getCountryNameOverride(state, code) || helpers.getCountryName?.(code)
    || name || state.countryNames?.[code] || code;
  if (state.annotationView?.showMapLabels !== false) {
    for (const label of state.mapLabels || []) {
      const code = label.countryCode;
      if (code && replacesCountryLabel(label, nameOf(code))) suppressed.add(parents.get(code) || code);
    }
  }
  const language = state.currentLanguage || "en";
  const labels = [];
  let start = performance.now();
  for (const { countryCode, name, geometry } of countries) {
    if (performance.now() - start >= 6) {
      await yieldToBackground();
      signal?.throwIfAborted();
      start = performance.now();
    }
    if (suppressed.has(countryCode)) continue;
    const anchor = getAnchor(geometry, d3);
    if (!anchor) continue;
    const title = nameOf(countryCode, name);
    const colors = helpers.getCountryLabelColors?.(countryCode) || DARK_LABEL_COLORS;
    labels.push({
      id: "country:" + countryCode, countryCode,
      coordinates: [...anchor.coordinates], area: anchor.area, priority: anchor.area,
      minZoom: Math.max(1, Math.min(5, .09 / Math.sqrt(anchor.area))),
      label: style.uppercase === false ? title : displayText(title, language),
      color: colors.fill, haloColor: colors.stroke,
      sizeScale: style.sizeScale ?? 1, opacity: style.opacity ?? 1,
    });
  }
  return labels.sort((a, b) => b.priority - a.priority || a.countryCode.localeCompare(b.countryCode));
}
