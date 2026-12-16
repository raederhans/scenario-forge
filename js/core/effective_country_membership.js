import { normalizeCountryCodeAlias } from "./country_code_aliases.js";
import { getCountryCode, getFeatureId, isFallbackParcelId } from "./feature_identity.js";
import { getMapDataBoundary } from "./map_data_boundary.js";
import { createBorderIdentityResolver } from "./renderer/border_identity.js";
import { getObjectIdentityToken } from "./renderer/object_identity.js";
import { getScenarioCountryTags } from "./state/actions/scenario_activation_actions.js";

export function getSelectableCountry(identity, feature) {
  if (identity?.startsWith("color:")) return identity;
  return normalizeCountryCodeAlias(identity) || normalizeCountryCodeAlias(getCountryCode(feature));
}

export function getEffectiveCountryMembershipRevision(state) {
  return [
    state.activeScenarioId, state.mapSemanticMode, state.colorRevision, state.scenarioShellOverlayRevision,
    getObjectIdentityToken(state.visualOverrides), getObjectIdentityToken(state.sovereignBaseColors),
    getObjectIdentityToken(state.scenarioCountriesByTag), getObjectIdentityToken(state.scenarioBaselineOwnersByFeatureId),
    getObjectIdentityToken(state.countryToFeatureIds), getObjectIdentityToken(state.landDataFull?.features),
    getObjectIdentityToken(state.landData?.features),
  ];
}

// 外壳碎块画轮廓但不算国家成员，地块统计与领土估算共用这条判定。
export function isShellFragment(id, feature) {
  const props = feature?.properties;
  return isFallbackParcelId(id) || /shell fallback/i.test(props?.name)
    || props?.scenario_helper_kind === "shell_fallback";
}

const geometryIndexes = new WeakMap();
function getGeometryIndex(state) {
  const features = state.landDataFull?.features || state.landData?.features;
  if (features && geometryIndexes.has(features)) return geometryIndexes.get(features);
  const byId = features ? new Map(features.map(feature => [getFeatureId(feature), feature])) : state.landIndex;
  const shells = [];
  for (const [id, feature] of byId || []) {
    if (isShellFragment(id, feature)) shells.push(id);
  }
  const index = { byId, shells };
  if (features) geometryIndexes.set(features, index);
  return index;
}

export function getEffectiveBorderResolver(state, resolveBorderIdentity = state.resolveBorderIdentityFn) {
  if (resolveBorderIdentity) return resolveBorderIdentity;
  const { reference } = getMapDataBoundary(state);
  const tags = getScenarioCountryTags(state.scenarioCountriesByTag);
  return createBorderIdentityResolver({
    sovereignBaseColors: state.sovereignBaseColors,
    getCountryTags: () => tags,
    getReferenceOwner: (id, feature) => reference.getBaseGroupCode(feature || id),
    getOverrideColor: id => state.visualOverrides?.[id],
  });
}

export function getEffectiveCountryMembership(state, code, { resolveBorderIdentity = state.resolveBorderIdentityFn } = {}) {
  const { reference } = getMapDataBoundary(state);
  resolveBorderIdentity = getEffectiveBorderResolver(state, resolveBorderIdentity);
  const { byId, shells } = getGeometryIndex(state);
  const candidates = new Set(state.activeScenarioId && state.mapSemanticMode !== "blank"
    ? reference.getScenarioGroupFeatureIds(code) : reference.getGeographicCountryFeatureIds(code));
  for (const id of Object.keys(state.visualOverrides || {})) {
    if (reference.hasScenarioFeature(id) || state.landIndex?.has(id) || byId?.has(id)
      || state.runtimeFeatureIndexById?.has(id)) candidates.add(id);
  }
  for (const id of shells) candidates.add(id);

  const memberIds = [], outlineIds = [];
  for (const id of candidates) {
    const feature = byId?.get(id) || state.landIndex?.get(id);
    if (feature?.properties?.detail_tier === "antarctic_sector"
      || getSelectableCountry(resolveBorderIdentity(id, feature), feature) !== code) continue;
    outlineIds.push(id);
    if (!isShellFragment(id, feature)) memberIds.push(id);
  }
  return { memberIds, outlineIds };
}
