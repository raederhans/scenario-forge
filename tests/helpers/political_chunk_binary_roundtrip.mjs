import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import { loadScenarioChunkFile, loadScenarioRuntimeTopologyForBundle } from "../../js/core/scenario/bundle_loader.js";
import { terminateStartupWorker } from "../../js/core/startup_worker_client.js";

const require = createRequire(import.meta.url);
globalThis.topojson = require("../../vendor/topojson-client.min.js");
globalThis.d3 = require("../../vendor/d3.v7.min.js");
const [source, published] = process.argv.slice(2);
const topology = JSON.parse(fs.readFileSync(source));
const encoded = fs.readFileSync(published);
const bytes = gunzipSync(encoded);
const url = "data/chunks/" + published.split(/[\\/]/).pop() + "?v=42";
const decode = globalThis.__scenarioForgePoliticalChunkBinaryShared.decoderFor(url);
assert.deepEqual(decode(bytes), topology);
assert.throws(() => decode(bytes.subarray(0, 28)), /Invalid PGT1/);
const damaged = Buffer.from(bytes);
damaged.writeUInt32LE(0xffffffff, 16);
assert.throws(() => decode(damaged), /Invalid PGT1/);

const expected = globalThis.__scenarioForgeScenarioChunkFormatShared.decodeScenarioChunkPayload(topology);
assert.equal(expected.geometry_set_id, topology.geometry_set_id);
for (const body of [encoded, bytes]) {
  globalThis.fetch = async () => new Response(body);
  const { payload, metrics } = await loadScenarioChunkFile(url, { useWorker: false });
  assert.deepEqual(payload, expected);
  assert.equal(metrics.compressed, body === encoded);
  assert.equal(metrics.decodedBytes, bytes.byteLength);
  const { value } = await loadScenarioRuntimeTopologyForBundle({
    runtimeTopologyUrl: url, requestedBundleLevel: body === encoded ? "bootstrap" : "full",
  });
  assert.deepEqual(value, topology);
}

// Run the actual classic worker and its importScripts dependencies in isolation.
const dispatch = data => new Promise((resolve, reject) => {
  const location = new URL("http://localhost/js/workers/startup_boot.worker.js");
  const worker = vm.createContext({
    location, URL, TextDecoder, TextEncoder, performance, ArrayBuffer, AbortController,
    Response, DecompressionStream, Blob, fetch: async () => new Response(encoded),
    importScripts: (...urls) => {
      for (const address of urls) {
        const path = new URL(address).pathname.slice(1);
        vm.runInContext(fs.readFileSync(path, "utf8"), worker, { filename: path });
      }
    },
    postMessage: (message, transfer) => message.type === "ERROR" ? reject(new Error(message.message))
      : resolve(structuredClone(message, { transfer: transfer || [] })),
  });
  worker.self = worker;
  worker.importScripts(location.href);
  worker.onmessage({ data: { taskId: "test", ...data } });
});
const reply = await dispatch({ type: "DECODE_RUNTIME_CHUNK", chunkUrl: url, chunkType: "scenario-chunk" });
assert.equal(reply.type, "RUNTIME_CHUNK_READY");
assert.equal(reply.geometryTransport.field, "chunkPayload");
const restored = await globalThis.__scenarioForgeGeometryTransferCodecShared.unpackAsync(reply.geometryTransport.payload);
assert.deepEqual(restored, expected);
let legacyFull;
for (const type of ["LOAD_SCENARIO_RUNTIME_BOOTSTRAP", "DECODE_RUNTIME_CHUNK"]) {
  const result = await dispatch({ type, runtimeTopologyUrl: url, chunkType: "runtime-topology" });
  const { field, payload } = result.geometryTransport;
  const decoded = await globalThis.__scenarioForgeGeometryTransferCodecShared.unpackAsync(payload);
  const message = field === "message" ? decoded : { ...result, [field]: decoded };
  assert.deepEqual(message.runtimePoliticalTopology, topology);
  assert.deepEqual(message.decodedCollections.politicalData.features, expected.features);
  assert.equal(message.runtimePoliticalMeta.featureIds.length, expected.features.length);
  if (type === "DECODE_RUNTIME_CHUNK") legacyFull = message;
}

// Exercise the capability handshake, real worker and real client together.
let wire;
globalThis.Worker = class {
  postMessage(message) {
    dispatch(message).then(result => {
      wire = result;
      this.onmessage({ data: result });
    }, error => this.onerror({ error }));
  }
  terminate() {}
};
try {
  const result = await loadScenarioRuntimeTopologyForBundle({ runtimeTopologyUrl: url, requestedBundleLevel: "full" });
  assert.equal(result.reason, "worker-full");
  assert.equal(wire.geometryTransport.field, "runtimePoliticalTopology");
  assert.equal(wire.geometryTransport.payload.encoding, "geo-f64-v2");
  assert.equal(wire.decodedCollections.politicalData, null);
  assert.deepEqual(result.value, topology);
  assert.deepEqual(result.runtimePoliticalMeta, legacyFull.runtimePoliticalMeta);
  assert.deepEqual(result.decodedCollections, legacyFull.decodedCollections);
  const points = new Set(result.value.arcs.flat());
  let shared = 0;
  function visit(coordinates) {
    if (typeof coordinates[0] === "number") {
      assert.ok(points.has(coordinates));
      shared++;
    } else coordinates.forEach(visit);
  }
  for (const feature of result.decodedCollections.politicalData.features) {
    if (feature.geometry) visit(feature.geometry.coordinates);
  }
  assert.ok(shared > 0);
  console.log("Political points shared with topology:", shared);
} finally {
  terminateStartupWorker();
}
