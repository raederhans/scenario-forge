import assert from "node:assert/strict";
import test from "node:test";
import { state as appState } from "../js/core/state.js";
import { captureScenarioApplyRollbackSnapshot, restoreScenarioApplyRollbackSnapshot } from "../js/core/scenario/scenario_rollback.js";
import { createScenarioBundleRuntimeController } from "../js/core/scenario/bundle_runtime.js";

test("texture pressure trims the oldest inactive bundle only after the switch, then allows normal capacity", () => {
  const cache = { first: {}, recent: {}, current: {} };
  const state = { activeScenarioId: "current", scenarioBundleCacheById: cache, scenarioApplyInFlight: true };
  let pressure = true;
  const controller = createScenarioBundleRuntimeController({
    state, normalizeScenarioId: id => id, underMemoryPressure: () => pressure,
  });
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["first", "recent", "current"]);
  pressure = false;
  state.scenarioApplyInFlight = false;
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["recent", "current"]);
  cache.next = {};
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["recent", "current", "next"]);
  pressure = true;
  cache.recent.chunkPayloadPromisesById = { p: Promise.resolve() };
  cache.next.optionalLayerPromises = { cities: Promise.resolve() };
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["recent", "current", "next"]);
  delete cache.recent.chunkPayloadPromisesById;
  controller.trimScenarioBundleCaches();
  assert.deepEqual(Object.keys(cache), ["current", "next"]);
});

test("actual rollback capture isolates topology coordinates from active state", () => {
  const topology = { arcs: [[1, 2]] };

  const fixture = {
    scenarioRuntimeTopologyData: topology, runtimePoliticalTopology: topology,
    defaultRuntimePoliticalTopology: topology,
    activeScenarioChunks: { payloadByChunkId: { a: { payload: topology } } },
    styleConfig: { ...appState.styleConfig, ocean: { color: "blue" } },
  };
  const savedState = Object.getOwnPropertyDescriptors(appState);
  try {
    Object.assign(appState, fixture);
    const first = captureScenarioApplyRollbackSnapshot();

    first.runtimePoliticalTopology.arcs[0][0] = 99;
    const next = captureScenarioApplyRollbackSnapshot();

    assert.deepEqual(next.runtimePoliticalTopology.arcs, [[1, 2]]);
    assert.notEqual(first.styleConfigOcean, appState.styleConfig.ocean);
  } finally {
    for (const key of Object.keys(appState)) {
      if (!Object.hasOwn(savedState, key)) delete appState[key];
    }
    Object.defineProperties(appState, savedState);
  }
});

test("switch rollback borrows only published coordinates and isolates editable data on both sides", t => {
  const previous = captureScenarioApplyRollbackSnapshot();
  t.after(() => restoreScenarioApplyRollbackSnapshot(previous));
  const arcs = [[[1, 2], [3, 4]]];
  const topology = { type: "Topology", arcs, objects: { land: { type: "Polygon", arcs: [[0]] } } };
  const geometry = { type: "Polygon", coordinates: [[[1, 2], [3, 4], [5, 6], [1, 2]]] };
  const properties = { name: "A", marker: { type: "Point", coordinates: [3, 5] } };
  const collection = { type: "FeatureCollection", features: [{ type: "Feature", geometry, properties }] };
  const mesh = { type: "MultiLineString", coordinates: [[[5, 6], [7, 8]]] };
  const chunks = {
    ...appState.activeScenarioChunks, scenarioId: "before", loadedChunkIds: ["land"],
    payloadByChunkId: { land: { layerKey: "political", payload: collection } },
    mergedLayerPayloads: { political: collection },
  };
  Object.assign(appState, {
    activeScenarioId: "before", runtimePoliticalTopology: topology, scenarioRuntimeTopologyData: topology,
    scenarioPoliticalChunkData: collection, activeScenarioChunks: chunks,
    activeScenarioMeshPack: { meshes: { opening_owner_borders: mesh } },
    operationGraphics: [{ id: "edit", geometry: { type: "LineString", coordinates: [[7, 8], [9, 10]] } }],
  });

  const options = { shareMapCoordinates: true };
  const saved = captureScenarioApplyRollbackSnapshot(options);
  const detached = captureScenarioApplyRollbackSnapshot();
  assert.notEqual(detached.runtimePoliticalTopology.arcs, arcs);
  assert.notEqual(detached.scenarioPoliticalChunkData.features[0].geometry.coordinates, geometry.coordinates);
  assert.notEqual(detached.activeScenarioMeshPack.meshes.opening_owner_borders.coordinates, mesh.coordinates);
  assert.equal(saved.runtimePoliticalTopology.arcs, arcs);
  assert.equal(saved.activeScenarioMeshPack.meshes.opening_owner_borders.coordinates, mesh.coordinates);
  assert.notEqual(saved.scenarioPoliticalChunkData.features[0].geometry, geometry);
  assert.equal(saved.scenarioPoliticalChunkData.features[0].geometry.coordinates, geometry.coordinates);

  topology.objects.land.arcs[0][0] = 9;
  properties.marker.coordinates[0] = 99;
  chunks.loadedChunkIds.length = 0;
  delete chunks.payloadByChunkId.land;
  appState.operationGraphics[0].geometry.coordinates[0][0] = 88;
  appState.activeScenarioId = "after";
  appState.runtimePoliticalTopology = null;
  appState.scenarioPoliticalChunkData = null;
  assert.ok(restoreScenarioApplyRollbackSnapshot(saved, options));
  assert.equal(appState.activeScenarioId, "before");
  assert.equal(appState.runtimePoliticalTopology.arcs, arcs);
  assert.equal(appState.runtimePoliticalTopology.objects.land.arcs[0][0], 0);
  assert.deepEqual(appState.activeScenarioChunks.loadedChunkIds, ["land"]);
  assert.equal(appState.activeScenarioChunks.payloadByChunkId.land.payload, appState.scenarioPoliticalChunkData);
  assert.equal(appState.activeScenarioChunks.mergedLayerPayloads.political, appState.scenarioPoliticalChunkData);
  const restored = appState.scenarioPoliticalChunkData.features[0];
  assert.equal(restored.geometry.coordinates, geometry.coordinates);
  assert.deepEqual(restored.properties.marker.coordinates, [3, 5]);
  assert.equal(appState.operationGraphics[0].geometry.coordinates[0][0], 7);
  restored.properties.name = "B";
  assert.equal(saved.scenarioPoliticalChunkData.features[0].properties.name, "A");
});
