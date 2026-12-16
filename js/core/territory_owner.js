import { getMapDataBoundary } from "./map_data_boundary.js";
import { createBorderIdentityResolver } from "./renderer/border_identity.js";
import { getScenarioCountryTags } from "./state/actions/scenario_activation_actions.js";

const invalidIds = new Set(["__proto__", "constructor", "prototype"]);

export function createTerritoryOwnerResolver(state) {
  const { reference } = getMapDataBoundary(state);
  // The live renderer owns the colour-to-country index. The same resolver is
  // usable before a renderer is attached, including project-level commands.
  let previousCountries, tags;
  const fallbackOwner = createBorderIdentityResolver({
    sovereignBaseColors: () => state.sovereignBaseColors,
    getCountryTags() {
      if (state.scenarioCountriesByTag !== previousCountries) {
        previousCountries = state.scenarioCountriesByTag;
        tags = getScenarioCountryTags(previousCountries);
      }
      return tags;
    },
    getRevision: () => state.colorRevision,
    getReferenceOwner: (id, feature) => reference.getBaseGroupCode(feature || id),
    getOverrideColor: id => state.visualOverrides?.[id],
  });

  return function getTerritoryOwner(id, feature = state.landIndex?.get(id)) {
    if (!id || invalidIds.has(id)) return "";
    const owner = (state.resolveBorderIdentityFn || fallbackOwner)(id, feature);
    return owner && !owner.startsWith("color:") ? owner : "";
  };
}
