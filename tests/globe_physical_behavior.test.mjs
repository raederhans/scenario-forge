import assert from "node:assert/strict";
import test from "node:test";
import { createGlobePhysicalLayer } from "../js/core/globe/globe_physical.js";

const collection = (...features) => ({ type: "FeatureCollection", features });
const feature = (id, properties = {}) => ({
  type: "Feature", id, properties,
  geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]] },
});

function fixture() {
  const mask = collection(feature("land"));
  const state = {
    showPhysical: true,
    styleConfig: { physical: {
      mode: "atlas_only", opacity: 0.5, atlasOpacity: 0.4, atlasIntensity: 1,
      hillshadeOpacity: 0.2, atlasClassVisibility: { desert_bare: false },
    } },
    physicalSemanticsData: collection(feature("overview", { atlasClass: "forest_temperate", layer: "semantic_overlay" })),
    contextLayerExternalDataByName: {
      physical_semantics_detail: collection(
        feature("forest", { atlasClass: "forest_temperate", layer: "semantic_overlay" }),
        feature("desert", { atlasClass: "desert_bare", layer: "semantic_overlay" }),
        feature("mountains", { atlasClass: "mountain_high_relief", layer: "relief_base" }),
      ),
      physical_hillshade: collection(feature("shade", { shade: -0.5 })),
    },
  };
  const helpers = {
    getPhysicalLandMaskInfo: () => ({ collection: mask }),
    getPhysicalAtlasClass: (entry) => entry.properties.atlasClass,
    getPhysicalAtlasLayer: (entry) => entry.properties.layer,
    getAtlasFeatureAlphaMultiplier: (atlasClass) => atlasClass === "forest_temperate" ? 0.5 : 1,
    getPhysicalPresetRenderProfile: () => ({
      reliefOpacityMultiplier: 1, reliefOverlayOpacityRatio: 0.5,
      reliefOverlayOpacityCap: 0.05, semanticOpacityMultiplier: 1, semanticBlendMode: "source-over",
    }),
    getPhysicalReliefOverlayBlendMode: () => "soft-light",
  };
  return { mask, state, helpers };
}

function recorder() {
  const clips = [];
  const fills = [];
  const stack = [];
  let pathObject;
  const path = (object) => { pathObject = object; };
  const context = {
    mask: null,
    save() { stack.push(this.mask); },
    restore() { this.mask = stack.pop(); },
    beginPath() { pathObject = null; },
    clip() {
      this.mask = pathObject;
      clips.push(pathObject);
    },
    fill() {
      fills.push({
        id: pathObject.id, mask: this.mask,
        alpha: this.globalAlpha, color: this.fillStyle, blend: this.globalCompositeOperation,
      });
    },
  };
  return { context, path, clips, fills, stack };
}

test("globe prefers the global detail atlas and clips enabled physical paint to land", () => {
  const { mask, state, helpers } = fixture();
  const { context, path, clips, fills, stack } = recorder();
  const before = structuredClone(state);
  createGlobePhysicalLayer(state, helpers)(context, path, 1);
  assert.deepEqual(clips, [mask]);
  assert.deepEqual(fills, [
    { id: "forest", mask, alpha: 0.1, color: "#4e7240", blend: "source-over" },
    { id: "mountains", mask, alpha: 0.05, color: "#6f4430", blend: "soft-light" },
    { id: "shade", mask, alpha: 0.05, color: "#26313a", blend: "source-over" },
  ]);
  assert.equal(context.mask, null);
  assert.equal(stack.length, 0);
  assert.deepEqual(state, before);
});

test("globe uses the available overview atlas and keeps disabled hillshade out of the bake", () => {
  const { state, helpers } = fixture();
  const { context, path, fills } = recorder();
  state.contextLayerExternalDataByName.physical_semantics_detail = collection();
  state.styleConfig.physical.hillshadeOpacity = 0;
  const draw = createGlobePhysicalLayer(state, helpers);
  // A later UI state change cannot change an already captured bake.
  state.showPhysical = false;
  state.styleConfig.physical.atlasOpacity = 0;
  draw(context, path, 5);
  assert.deepEqual(fills.map(({ id }) => id), ["overview"]);
});

test("globe skips physical paint without land or when the physical fills are disabled", () => {
  const { state, helpers } = fixture();
  assert.equal(createGlobePhysicalLayer(state, { getPhysicalLandMaskInfo: () => ({ collection: collection() }) }), null);
  state.showPhysical = false;
  assert.equal(createGlobePhysicalLayer(state, helpers), null);
  state.showPhysical = true;
  state.styleConfig.physical.mode = "contours_only";
  assert.equal(createGlobePhysicalLayer(state, helpers), null);
  state.styleConfig.physical.mode = "atlas_only";
  state.styleConfig.physical.opacity = 0;
  assert.equal(createGlobePhysicalLayer(state, helpers), null);
});
