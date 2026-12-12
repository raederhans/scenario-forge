import { PHYSICAL_ATLAS_DETAIL_LAYER, PHYSICAL_ATLAS_DETAIL_MIN_ZOOM } from "../renderer/physical_atlas_lod_policy.js";
import { createPhysicalLayerRenderOwner } from "../renderer/physical_layer_render_owner.js";
import { normalizePhysicalStyleConfig, PHYSICAL_ATLAS_PALETTE } from "../state_defaults.js";

function hasFeatures(collection) {
  return Array.isArray(collection?.features) && collection.features.length > 0;
}

export function createGlobePhysicalLayer(state, helpers) {
  if (!state.showPhysical) return null;
  const style = normalizePhysicalStyleConfig(state.styleConfig?.physical);
  if (style.mode === "contours_only" || style.opacity <= 0) return null;

  const layers = state.contextLayerExternalDataByName;
  const detail = layers?.[PHYSICAL_ATLAS_DETAIL_LAYER];
  const atlas = style.atlasOpacity > 0 ? (hasFeatures(detail) ? detail : state.physicalSemanticsData) : null;
  const hillshade = style.hillshadeOpacity > 0 && style.landformIntensity > 0 ? layers?.physical_hillshade : null;
  if (!hasFeatures(atlas) && !hasFeatures(hillshade)) return null;
  const mask = helpers.getPhysicalLandMaskInfo?.();
  if (!hasFeatures(mask?.collection)) return null;

  const physicalState = {
    showPhysical: true,
    styleConfig: { physical: style },
    contextLayerExternalDataByName: { physical_hillshade: hillshade },
  };

  return (context, path, zoom = 1) => {
    const owner = createPhysicalLayerRenderOwner({
      state: physicalState,
      constants: { PHYSICAL_ATLAS_PALETTE },
      getters: { getContext: () => context, getPathCanvas: () => path },
      helpers: {
        ...helpers,
        getPhysicalLandMaskInfo: () => mask,
        normalizePhysicalStyleConfig,
        applyPhysicalLandClipMask: () => true,
        pathBoundsInScreen: () => true,
      },
    });
    context.save();
    try {
      // Project the validated land mask with the bake's own projection.
      // One clip covers the atlas and the hillshade and leaves nearby ocean clear.
      context.beginPath();
      path(mask.collection);
      context.clip();
      if (hasFeatures(atlas)) owner.drawPhysicalBasePass(zoom, { fullWorld: true, atlasCollection: atlas });
      if (hasFeatures(hillshade)) {
        // The globe can rotate away from the editor's current view. Include
        // enabled shading even when the planar view is zoomed out.
        owner.drawPhysicalHillshadeLayer(PHYSICAL_ATLAS_DETAIL_MIN_ZOOM);
      }
    } finally {
      context.restore();
    }
  };
}
