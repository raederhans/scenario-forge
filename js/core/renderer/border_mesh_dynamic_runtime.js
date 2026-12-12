import { getMapDataBoundary } from "../map_data_boundary.js";
export function buildDynamicBorderHash({
  sovereigntyRevision = 0,
  activeScenarioId = '',
  scenarioShellOverlayRevision = 0,
} = {}) {
  return [
    `rev:${Number(sovereigntyRevision) || 0}`,
    `shell:${activeScenarioId ? Number(scenarioShellOverlayRevision) || 0 : 0}`,
  ].join('|');
}

export function getDynamicBorderOwnershipContext(state = {}) {
  return {
    ownershipByFeatureId: getMapDataBoundary(state).reference.getScenarioAssignments(),
    shellOwnerByFeatureId: state.scenarioAutoShellOwnerByFeatureId,
    scenarioActive: !!state.activeScenarioId,
    viewMode: "ownership",
  };
}

export function buildOwnerBorderMesh({
  runtimeTopology,
  ownershipContext = {},
  excludeSea = false,
  shouldExcludeOwnerBorderEntity = () => false,
  resolveOwnerBorderCode = () => '',
  globalTopojson = globalThis.topojson,
} = {}) {
  const object = runtimeTopology?.objects?.political;
  if (!object || !globalTopojson) return null;
  // Adjacent arcs repeatedly visit the same entities. Ownership and eligibility
  // are stable during this synchronous mesh build, but may change on the next.
  const excluded = new Map();
  const owners = new Map();
  function isExcluded(entity) {
    if (!excluded.has(entity)) excluded.set(entity, shouldExcludeOwnerBorderEntity(entity, { excludeSea }));
    return excluded.get(entity);
  }
  function ownerOf(entity) {
    if (!owners.has(entity)) owners.set(entity, resolveOwnerBorderCode(entity, ownershipContext));
    return owners.get(entity);
  }
  return globalTopojson.mesh(runtimeTopology, object, (a, b) => {
    if (!a || !b || a === b || isExcluded(a) || isExcluded(b)) return false;
    const ownerA = ownerOf(a);
    const ownerB = ownerOf(b);
    return !!(ownerA && ownerB && ownerA !== ownerB);
  });
}

export function buildDetailAdmBorderMesh({
  topology,
  includedCountries,
  asFeatureLike = (value) => value,
  shouldExcludePoliticalInteractionFeature = () => false,
  getEntityCountryCode = () => '',
  isAdmDetailTier = () => false,
  globalTopojson = globalThis.topojson,
} = {}) {
  const object = topology?.objects?.political;
  if (!object || !globalTopojson || !includedCountries?.size) {
    return null;
  }

  return globalTopojson.mesh(topology, object, (a, b) => {
    if (!a || !b) return false;
    if (shouldExcludePoliticalInteractionFeature(asFeatureLike(a)) || shouldExcludePoliticalInteractionFeature(asFeatureLike(b))) {
      return false;
    }
    const codeA = getEntityCountryCode(a);
    const codeB = getEntityCountryCode(b);
    if (!codeA || !codeB || codeA !== codeB || !includedCountries.has(codeA)) {
      return false;
    }
    return isAdmDetailTier(a) || isAdmDetailTier(b);
  });
}

export function simplifyCoastlineMesh({
  mesh,
  epsilon = 0,
  minLength = 0,
  isUsableMesh = () => false,
  sanitizePolyline = (line) => line,
  getLatitudeAdjustedSimplifyEpsilon = () => epsilon,
  coastlineEffectiveAreaMultiplier = 0.5,
  simplifyPolylineEffectiveArea = (line) => line,
  getLineLength = () => 0,
} = {}) {
  if (!isUsableMesh(mesh)) return null;
  const simplifiedCoordinates = [];

  mesh.coordinates.forEach((line) => {
    const sanitized = sanitizePolyline(line);
    if (sanitized.length < 2) return;
    const adjustedEpsilon = getLatitudeAdjustedSimplifyEpsilon(epsilon, sanitized);
    const effectiveAreaThreshold = adjustedEpsilon * adjustedEpsilon * coastlineEffectiveAreaMultiplier;
    const simplified = simplifyPolylineEffectiveArea(sanitized, effectiveAreaThreshold);
    if (simplified.length < 2) return;
    if (getLineLength(simplified) < Math.max(0, Number(minLength) || 0)) return;
    simplifiedCoordinates.push(simplified);
  });

  if (!simplifiedCoordinates.length) return null;
  return {
    type: 'MultiLineString',
    coordinates: simplifiedCoordinates,
  };
}
