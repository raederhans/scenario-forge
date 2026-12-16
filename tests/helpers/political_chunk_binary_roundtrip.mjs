import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeScenarioChunkManifest } from "../../js/core/scenario_chunk_manager.js";
import { createSwitchPrefetch } from "../../js/core/scenario/switch_prefetch.js";
import { createRequire } from "node:module";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import { loadScenarioChunkFile, loadScenarioRuntimeTopologyForBundle } from "../../js/core/scenario/bundle_loader.js";
import { terminateStartupWorker } from "../../js/core/startup_worker_client.js";

const require = createRequire(import.meta.url);
globalThis.topojson = require("../../vendor/topojson-client.min.js");
globalThis.d3 = require("../../vendor/d3.v7.min.js");
const [source, published, registryPath, appRoot] = process.argv.slice(2);
const topology = JSON.parse(fs.readFileSync(source));
const encoded = fs.readFileSync(published);
const bytes = gunzipSync(encoded);
const url = "data/chunks/" + published.split(/[\\/]/).pop() + "?v=42";
const decode = globalThis.__scenarioForgePoliticalChunkBinaryShared.decoderFor(url);
assert.deepEqual(decode(bytes), topology);
const isGrid = url.includes(".v2.pgeom.gz");
const invalid = isGrid ? /Invalid PGT2/ : /Invalid PGT1/;
assert.throws(() => decode(bytes.subarray(0, 28)), invalid);
const mismatchedUrl = isGrid ? "other.pgeom.gz" : "other.v2.pgeom.gz";
assert.throws(() => globalThis.__scenarioForgePoliticalChunkBinaryShared.decoderFor(mismatchedUrl)(bytes), /Invalid PGT/);
if (isGrid) {
  for (const mutate of [
    body => body.writeDoubleLE(NaN, 24),
    body => body.writeDoubleLE(0, 32),
    body => body.set([0xc2, 0x9a, 0x0c], 40), // grid index 100,000
    body => body.set([2, 2], 40), // repeats the same ordinate
    body => body.set([0xff, 0xff, 0xff, 0xff, 0xff], 40),
  ]) {
    const broken = Buffer.from(bytes);
    mutate(broken);
    assert.throws(() => decode(broken), invalid);
  }
}
const end = bytes.readUInt32LE(20);
const arcs = bytes.readUInt32LE(12);
for (const id of [arcs, -arcs - 1, 0.5, "0", null]) {
  for (const type of ["Polygon", "MultiPolygon"]) {
    const meta = JSON.parse(bytes.subarray(end));
    const rings = [[0], [id]];
    meta.objects.political.geometries[0] = { type, arcs: type === "Polygon" ? rings : [[[0]], rings] };
    assert.throws(() => decode(Buffer.concat([bytes.subarray(0, end), Buffer.from(JSON.stringify(meta))])), invalid);
  }
}
const damaged = Buffer.from(bytes);
damaged.writeUInt32LE(0xffffffff, 16);
assert.throws(() => decode(damaged), invalid);

const expected = globalThis.__scenarioForgeScenarioChunkFormatShared.decodeScenarioChunkPayload(topology);
assert.equal(expected.geometry_set_id, topology.geometry_set_id);
// A legacy registry and a legacy decoder both see the original PGT1 URL.
const registry = JSON.parse(fs.readFileSync(registryPath));
const [base] = registry.chunks;
const { political_topology_v2: alternate, ...legacyBase } = base;
const compatibility = gunzipSync(fs.readFileSync(path.join(appRoot, base.url)));
assert.equal(compatibility.toString("ascii", 0, 4), "PGT1");
assert.deepEqual(globalThis.__scenarioForgePoliticalChunkBinaryShared.decoderFor(legacyBase.url)(compatibility), topology);
assert.equal(normalizeScenarioChunkManifest({ chunks: [legacyBase] }).chunks[0].url, legacyBase.url);
const normalized = normalizeScenarioChunkManifest(registry).chunks[0];
const selected = alternate || base;
assert.equal(normalized.url, selected.url);
assert.equal(normalized.sha256, selected.sha256);
assert.equal(normalized.byteSize, selected.byte_size);
assert.equal(normalized.decodedByteSize, selected.decoded_byte_size);
assert.equal(normalized.cacheByteSize, base.cache_byte_size);
assert.equal(normalized.geometrySetId, base.geometry_set_id);
if (alternate) {
  for (const override of [{ geometry_set_id: "wrong" }, { base_sha256: "0".repeat(64) },
    { byte_size: 0 }, { url: "other.v2.pgeom.gz" }, { sha256: "missing" }]) {
    const stale = { ...base, political_topology_v2: { ...alternate, ...override } };
    assert.equal(normalizeScenarioChunkManifest({ chunks: [stale] }).chunks[0].url, base.url);
  }
}
const requests = [];
globalThis.fetch = async target => {
  requests.push(String(target));
  return new Response(fs.readFileSync(path.join(appRoot, target)));
};
const manifest = { scenario_id: "A", detail_chunk_manifest_url: "registry" };
const prefetch = createSwitchPrefetch({
  loadChunk: async (target, options) => target === "registry"
    ? { payload: { ...registry, scenario_id: "A" } } : loadScenarioChunkFile(target, options),
});
prefetch.start(manifest, new AbortController());
await prefetch.read(manifest, "registry", {});
assert.deepEqual((await prefetch.read(manifest, normalized.url, {})).payload, expected);
assert.deepEqual(requests, [selected.url]);
for (const requestedBundleLevel of ["full", "bootstrap"]) {
  requests.length = 0;
  const result = await loadScenarioRuntimeTopologyForBundle({
    runtimeTopologyUrl: base.url, requestedBundleLevel,
    manifest: { runtime_topology_url: base.url, runtime_topology_delivery_sha256: base.sha256,
      geometry_set_id: base.geometry_set_id, political_topology_v2: alternate },
  });
  assert.deepEqual(result.value, topology);
  assert.deepEqual(requests, [selected.url]);
}

if (alternate) {
  const codec = globalThis.__scenarioForgePoliticalChunkBinaryShared;
  try {
    globalThis.__scenarioForgePoliticalChunkBinaryShared = { decoderFor: codec.decoderFor };
    assert.equal(normalizeScenarioChunkManifest(registry).chunks[0].url, base.url);
  } finally {
    globalThis.__scenarioForgePoliticalChunkBinaryShared = codec;
  }
  const warn = console.warn;
  const warnings = [];
  requests.length = 0;
  globalThis.fetch = async target => {
    requests.push(String(target));
    return target === alternate.url ? new Response(null, { status: 404 }) : new Response(compatibility);
  };
  try {
    console.warn = (...args) => warnings.push(args);
    const result = await loadScenarioRuntimeTopologyForBundle({
      runtimeTopologyUrl: alternate.url, requestedBundleLevel: "full",
      manifest: { runtime_topology_url: base.url, runtime_topology_delivery_sha256: base.sha256,
        geometry_set_id: base.geometry_set_id, political_topology_v2: alternate },
    });
    assert.deepEqual(result.value, topology);
    assert.equal(result.url, base.url);
    assert.deepEqual(requests, [alternate.url, base.url]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][1].message, /404/);
  } finally {
    console.warn = warn;
  }
}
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
const dispatch = (data, body = encoded) => new Promise((resolve, reject) => {
  const location = new URL("http://localhost/js/workers/startup_boot.worker.js");
  const worker = vm.createContext({
    location, URL, TextDecoder, TextEncoder, performance, ArrayBuffer, AbortController,
    Response, DecompressionStream, Blob, fetch: async () => new Response(body),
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
const sourceUrl = "data/scenarios/example/runtime_topology.topo.json";
const absolute = structuredClone(topology);
absolute.arcs[0][1].push(0.12345678901234567);
const sourceBody = JSON.stringify(absolute);
const request = { type: "DECODE_RUNTIME_CHUNK", runtimeTopologyUrl: sourceUrl, chunkType: "runtime-topology" };
const legacySource = await dispatch(request, sourceBody);
assert.equal(legacySource.geometryTransport.field, "decodedCollections");
const sourceCollections = await globalThis.__scenarioForgeGeometryTransferCodecShared.unpackAsync(legacySource.geometryTransport.payload);
for (const change of [
  data => { data.objects.other = { type: "GeometryCollection", geometries: [] }; },
  data => { data.transform = { scale: [0.001, 0.001], translate: [0, 0] }; },
  data => { data.objects.political.geometries[0].arcs = [[data.arcs.length]]; },
  data => { data.arcs[0] = null; },
]) {
  const modified = structuredClone(absolute);
  change(modified);
  const legacy = await dispatch({ ...request, canExpandPoliticalTopology: true }, JSON.stringify(modified));
  assert.equal(legacy.expandPoliticalTopology, undefined);
  assert.ok(legacy.runtimePoliticalTopology);
}
let staleWorker = false;
globalThis.Worker = class {
  postMessage(message) {
    if (staleWorker) {
      this.onmessage({ data: { type: "ERROR", taskId: message.taskId, message: "Invalid PGT1 political topology." } });
      return;
    }
    dispatch(message, message.runtimeTopologyUrl.endsWith(sourceUrl) ? sourceBody : encoded).then(result => {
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
  const sourceResult = await loadScenarioRuntimeTopologyForBundle({ runtimeTopologyUrl: sourceUrl, requestedBundleLevel: "full" });
  assert.equal(sourceResult.reason, "worker-full");
  assert.equal(wire.geometryTransport.field, "runtimePoliticalTopology");
  assert.equal(wire.decodedCollections.politicalData, null);
  assert.deepEqual(sourceResult.value, absolute);
  assert.deepEqual(sourceResult.runtimePoliticalMeta, legacySource.runtimePoliticalMeta);
  assert.deepEqual(sourceResult.decodedCollections, sourceCollections);
  if (isGrid) {
    // A cached worker can predate PGT2. The current bundle should recover
    // using its own decoder and the versioned URL, without losing precision.
    staleWorker = true;
    const requests = [];
    globalThis.fetch = async target => {
      requests.push(String(target));
      return new Response(encoded);
    };
    const warnings = [];
    const warn = console.warn;
    try {
      console.warn = (...args) => warnings.push(args);
      const fallback = await loadScenarioChunkFile(url, { useWorker: true });
      assert.equal(fallback.reason, "main-thread");
      assert.deepEqual(fallback.payload, expected);
    } finally {
      console.warn = warn;
    }
    assert.equal(warnings.length, 1);
    assert.match(warnings[0][1].message, /Invalid PGT1/);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].endsWith(url));
  }
} finally {
  terminateStartupWorker();
}
