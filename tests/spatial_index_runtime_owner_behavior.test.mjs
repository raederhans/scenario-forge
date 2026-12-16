import test from "node:test";
import assert from "node:assert/strict";
import { createSpatialIndexRuntimeOwner } from "../js/core/renderer/spatial_index_runtime_owner.js";
import { createDefaultSpatialIndexState } from "../js/core/state/spatial_index_state.js";
import { collectSpatialItemsForProjectedRects } from "../js/core/renderer/spatial_query_index.js";

function bounds(seed) {
  return {
    minX: seed,
    minY: seed + 1,
    maxX: seed + 2,
    maxY: seed + 3,
    area: seed + 4,
  };
}

test("water hit testing reuses unchanged parts across scenes and drops departed geometry", async () => {
  const state = { ...createDefaultSpatialIndexState(), activeScenarioId: "1936", sceneGeneration: 1 };
  const sea = { id: "sea", geometry: { offset: 4 } };
  const oldLake = { id: "lake", geometry: { offset: 37 } };
  const newLake = { id: "lake", geometry: { offset: 57 } };
  const oldBay = { id: "bay", geometry: { offset: 88 } };
  let water = [sea, oldLake, oldBay], projection = 1;
  const projected = [];
  const owner = createSpatialIndexRuntimeOwner({
    state,
    helpers: {
      getFeatureId: feature => feature.id,
      getEffectiveWaterRegionFeatures: () => water,
      getLogicalCanvasDimensions: () => [600, 400],
      getSecondarySpatialCacheIdentity: () => projection,
      getSecondarySpatialSourceIdentity: () => [water, state.activeScenarioId, state.sceneGeneration],
      collectFeatureHitGeometries: feature => [feature.geometry],
      computeProjectedGeoBounds: part => {
        projected.push(part.offset);
        return bounds(part.offset * projection);
      },
    },
  });
  owner.buildSecondarySpatialIndexes();
  const previous = state.waterSpatialItems;
  assert.deepEqual(projected.splice(0), [4, 37, 88]);
  // A new feature wrapper and draw order should retain only the measurement.
  state.activeScenarioId = "modern";
  state.sceneGeneration++;
  water = [newLake, { ...sea, label: "renamed" }];
  const result = await owner.buildSecondarySpatialIndexesChunked();
  assert.equal(result.status, "published");
  assert.deepEqual(projected.splice(0), [57]);
  assert.deepEqual(state.waterSpatialItems.map(item => [item.featureId, item.minX, item.drawOrder]),
    [["lake", 57, 0], ["sea", 4, 1]]);
  assert.equal(state.waterSpatialItems[1].feature, water[1]);
  assert.equal(state.waterSpatialItemsById.get("sea::part:0").feature, water[1]);
  assert.equal(state.waterSpatialItemsById.has("bay::part:0"), false);
  assert.equal(previous[0].feature, sea);
  water = [...water, oldBay];
  owner.buildSecondarySpatialIndexes();
  assert.deepEqual(projected.splice(0), [88], "the older, larger scene was evicted");

  projection++;
  owner.buildSecondarySpatialIndexes();
  assert.deepEqual(projected.splice(0), [57, 4, 88]);
  assert.equal(state.waterSpatialItems[1].minX, 8);
  const committed = state.waterSpatialItems;
  const cancelled = await owner.buildSecondarySpatialIndexesChunked({
    yieldControl: async () => { state.sceneGeneration++; },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(state.waterSpatialItems, committed);
});

test("chunked primary index cancellation at its first yield preserves the existing index", async () => {
  let current = true;
  const { owner, state } = createOwnerHarness({
    landFeatures: [{ id: "late", countryCode: "AA" }],
    yieldToMain: async () => { current = false; },
  });
  const previous = new Map([["previous", { id: "previous" }]]);
  state.featureById = previous;
  assert.equal(await owner.buildIndexChunked({ isCurrent: () => current }), false);
  assert.equal(state.featureById, previous);
  assert.equal(state.featureById.has("late"), false);
});

function createOwnerHarness({
  landFeatures = [],
  riverFeatures = [],
  computeProjectedFeatureBounds = () => null,
  getProjectedFeatureBounds = (feature) => feature?.bounds || null,
  shouldSkipFeature = () => false,
  getLogicalCanvasDimensions = () => [800, 600],
  yieldToMain = async () => {},
  chunkedSpatialBuildSliceSize = 400,
} = {}) {
  const state = {
    ...createDefaultSpatialIndexState(),
    landData: { type: "FeatureCollection", features: landFeatures },
    riversData: { type: "FeatureCollection", features: riverFeatures },
    hitCanvasDirty: false,
  };
  const owner = createSpatialIndexRuntimeOwner({
    state,
    constants: { chunkedSpatialBuildSliceSize },
    getters: {
      getPathSvg: () => ({}),
    },
    helpers: {
      yieldToMain,
      getFeatureId: (feature) => String(feature?.id || ""),
      getFeatureCountryCodeNormalized: (feature) => String(feature?.countryCode || ""),
      getFeatureBorderMeshCountryCodeNormalized: (feature) => String(feature?.countryCode || ""),
      shouldExcludePoliticalInteractionFeature: (feature) => !!feature?.excludedInteraction,
      shouldExcludePoliticalVisualFeature: (feature) => !!feature?.excludedVisual,
      computeProjectedFeatureBounds,
      shouldSkipFeature,
      getLogicalCanvasDimensions,
      getProjectedFeatureBounds,
    },
  });
  return { owner, state };
}

test("incremental primary indexes and queried grid match a full rebuild after replacements, reorder, removal and exclusion", () => {
  const a = { id: "a", countryCode: "AA", bounds: bounds(10) };
  const b = { id: "b", countryCode: "BB", bounds: bounds(50) };
  const removed = { id: "gone", countryCode: "AA", bounds: bounds(80) };
  const giant = { id: "world", countryCode: "WW", bounds: { minX: -500, minY: -500, maxX: 2000, maxY: 2000, area: 6250000 } };
  const { state, owner } = createOwnerHarness({ landFeatures: [a, b, removed, giant] });
  owner.rebuildRuntimePrimaryIndex();
  owner.buildSpatialIndex({ includeSecondary: false });
  const nextFeatures = [
    { ...b, countryCode: "CC", excludedInteraction: true, bounds: bounds(180) },
    a,
    { id: "new", countryCode: "AA", excludedVisual: true, bounds: bounds(130) },
    giant,
  ];
  state.landData = { features: nextFeatures };
  owner.reconcileRuntimePrimaryIndex();
  owner.buildSpatialIndex({ includeSecondary: false, reuseExisting: true });
  const full = createOwnerHarness({ landFeatures: nextFeatures });
  full.owner.rebuildRuntimePrimaryIndex();
  full.owner.buildSpatialIndex({ includeSecondary: false });
  for (const rect of [{ minX: 0, minY: 0, maxX: 40, maxY: 40 }, { minX: 150, minY: 0, maxX: 500, maxY: 500 }]) {
    const query = (target) => collectSpatialItemsForProjectedRects({ grid: target.spatialGrid, gridMeta: target.spatialGridMeta, items: target.spatialItems, projectedRects: [rect] });
    assert.deepEqual(query(state), query(full.state));
  }
});
