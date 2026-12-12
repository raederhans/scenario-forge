import assert from "node:assert/strict";
import test from "node:test";
import { createWorkerTaskClient } from "../js/core/worker_task_client.js";

test("worker task client cancels one task without recycling its shared worker", async () => {
  const postedMessages = [];
  const controller = new AbortController();
  const worker = { postMessage: (message) => postedMessages.push(message), terminate() {} };
  const client = createWorkerTaskClient({
    createWorker: () => worker,
    createTaskId: (type, sequence) => `${type}:${sequence}`,
  });

  await client.ensureWorker();
  const abortedTask = client.dispatchTask("LOAD_A", {}, { signal: controller.signal });
  const successfulTask = client.dispatchTask("LOAD_B", {});
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(postedMessages.map((message) => message.taskId), ["LOAD_A:1", "LOAD_B:2"]);
  controller.abort();

  await assert.rejects(abortedTask, (error) => error?.name === "AbortError");
  assert.deepEqual(postedMessages.at(-1), { type: "CANCEL_TASK", taskId: "LOAD_A:1" });

  worker.onmessage({ data: { type: "READY", taskId: "LOAD_A:1", value: "late" } });
  assert.equal(client.getPendingTaskCount(), 1);
  worker.onmessage({ data: { type: "READY", taskId: "LOAD_B:2", value: "kept" } });
  assert.equal((await successfulTask).value, "kept");
  assert.equal(client.getPendingTaskCount(), 0);
});

test("startup worker client restores transferred geometry", async () => {
  const originalWorker = globalThis.Worker;
  const postedMessages = [];
  let startupWorkerClient = null;

  class FakeWorker {
    constructor() {
      FakeWorker.instance = this;
    }

    postMessage(message) {
      postedMessages.push(message);
    }

    terminate() {}
  }

  try {
    globalThis.Worker = FakeWorker;
    startupWorkerClient = await import("../js/core/startup_worker_client.js");
    const geometryResult = startupWorkerClient.decodeRuntimeChunkViaWorker({ chunkUrl: "/geometry.json", chunkType: "political" });
    await new Promise((resolve) => setImmediate(resolve));
    const original = { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [-0, 2, 3] } }] };
    const packed = globalThis.__scenarioForgeGeometryTransferCodecShared.pack(original, { minCoordinateCount: 0 });
    FakeWorker.instance.onmessage({ data: { type: "RUNTIME_CHUNK_READY", taskId: postedMessages[0].taskId,
      geometryTransport: { field: "chunkPayload", payload: structuredClone(packed.payload, { transfer: packed.transferables }) } } });
    assert.deepEqual((await geometryResult).chunkPayload, original);
  } finally {
    startupWorkerClient?.terminateStartupWorker();
    globalThis.Worker = originalWorker;
  }
});

test("standalone topology expansion rejects cancelled and incomplete collections without recycling the worker", async (t) => {
  const { decodeRuntimeChunkViaWorker, terminateStartupWorker } = await import("../js/core/startup_worker_client.js");
  const { Worker, topojson, d3 } = globalThis;
  t.after(() => {
    terminateStartupWorker();
    Object.assign(globalThis, { Worker, topojson, d3 });
  });
  const controller = new AbortController();
  const geometries = Array.from({ length: 200 }, (_, id) => ({ type: "Polygon", id, arcs: [[0]] }));
  const topology = { type: "Topology", arcs: [[[0, 0], [1, 0], [0, 1], [0, 0]]],
    objects: { political: { type: "GeometryCollection", geometries } } };
  let instances = 0, processed = 0, incomplete = false;
  globalThis.Worker = class {
    constructor() { instances++; }
    postMessage({ taskId }) {
      this.onmessage({ data: { type: "RUNTIME_CHUNK_READY", taskId,
        expandPoliticalTopology: true, runtimePoliticalTopology: topology } });
    }
    terminate() {}
  };
  globalThis.d3 = { geoArea: () => 0.5 };
  globalThis.topojson = { feature(value, collection) {
    processed += collection.geometries.length;
    if (!controller.signal.aborted) controller.abort();
    return { type: "FeatureCollection", features: incomplete ? [] : collection.geometries.map(({ id }) => ({
      type: "Feature", id, geometry: { type: "Polygon", coordinates: value.arcs },
    })) };
  } };
  const runtimeTopologyUrl = "data/scenarios/modern_world/runtime_topology.topo.pgeom.gz";
  await assert.rejects(decodeRuntimeChunkViaWorker({ runtimeTopologyUrl, signal: controller.signal }), { name: "AbortError" });
  assert.ok(processed > 0 && processed < geometries.length);
  incomplete = true;
  await assert.rejects(decodeRuntimeChunkViaWorker({ runtimeTopologyUrl }), /Incomplete political topology/);
  incomplete = false;
  const result = await decodeRuntimeChunkViaWorker({ runtimeTopologyUrl });
  assert.deepEqual(result.decodedCollections.politicalData.features.map(f => f.id), geometries.map(g => g.id));
  assert.ok(result.decodedCollections.politicalData.features.every(f => f.sphericalArea === 0.5));
  assert.equal(instances, 1);
});
