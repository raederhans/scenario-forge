import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import registry from "../../data/runtime_asset_registry.json" with { type: "json" };
import { configureDataBaseUrl } from "../../js/core/data_base_url.js";

const root = process.argv[2];
const read = url => fs.readFileSync(path.join(root, url));
const published = JSON.parse(read("data/runtime_asset_registry.json"));
const variants = published.topology_delivery_v2;
// Install the Pages registry before the application's static import freezes it.
registry.topology_delivery_v2 = { ...variants };
registry.gzip_json_urls = published.gzip_json_urls;
registry.assets.runtime_political_topology.url += ".gz";
const { loadDeferredDetailBundle, loadMapData } = await import("../../js/core/data_loader.js");
const detail = "data/europe_topology.na_v2.json";
const runtime = "data/europe_topology.runtime_political_v1.json";
const cdn = "https://cdn.example.test/assets/";
configureDataBaseUrl(cdn);
globalThis.location = new URL("https://test.invalid/app/?detail_source=na_v2");
const calls = [];
let mode = "";
globalThis.fetch = async address => {
  assert.ok(address.startsWith(cdn));
  const url = address.slice(cdn.length);
  calls.push(url);
  if (url === variants[runtime].url && mode === "wrongRuntime") return new Response(read(variants[detail].url));
  if (url === variants[detail].url) {
    if (mode === "404") return new Response(null, { status: 404 });
    if (mode === "corrupt") return new Response("junk");
    if (mode === "wrong") return new Response(read(variants[runtime].url));
    if (mode === "abort") throw new DOMException("cancelled", "AbortError");
  }
  const body = read(url);
  return new Response(mode === "transparent" && url.endsWith(".gz") ? gunzipSync(body) : body);
};
const d3Client = { json: async url => (await fetch(url)).json() };
const load = async (includeRuntimePolitical = false) => {
  calls.length = 0;
  const result = await loadDeferredDetailBundle({ d3Client, includeRuntimePolitical });
  assert.deepEqual(result.topologyDetail, JSON.parse(gunzipSync(read(detail + ".gz"))));
  if (includeRuntimePolitical) assert.deepEqual(result.runtimePoliticalTopology, JSON.parse(gunzipSync(read(runtime + ".gz"))));
  assert.equal(result.detailSourceUsed, "na_v2");
};
const direct = [variants[detail].url, variants[runtime].url].sort();
await load(true);
assert.deepEqual(calls.sort(), direct);
mode = "wrongRuntime";
await load(true);
assert.deepEqual(calls.sort(), [...direct, runtime + ".gz"].sort());
mode = "transparent";
await load(true);
assert.deepEqual(calls.sort(), direct);
const stream = globalThis.DecompressionStream;
globalThis.DecompressionStream = undefined;
mode = "";
await load(true);
assert.deepEqual(calls.sort(), [detail + ".gz", runtime + ".gz"].sort());
globalThis.DecompressionStream = stream;
delete registry.topology_delivery_v2[detail];
await load();
assert.deepEqual(calls, [detail + ".gz"]);
mode = "transparent";
await load();
assert.deepEqual(calls, [detail + ".gz"]);
mode = "";
registry.topology_delivery_v2[detail] = variants[detail];

// A normal scenario already owns detail and requests neither sidecar.
// An explicit single-topology debug selection still uses the registered file.
const primary = JSON.parse(gunzipSync(read(detail + ".gz")));
const startup = () => loadMapData({
  d3Client: { json: async url => url.includes("europe_topology") ? d3Client.json(url) : {} },
  includeContextLayers: false, includeCityData: false,
  startupBootArtifactsOverride: {
    topologyPrimary: primary, hasScenarioRuntimeBootstrap: true,
    locales: { ui: {}, geo: {} }, geoAliases: { alias_to_stable_key: {} },
  },
});
calls.length = 0;
assert.equal((await startup()).topologyPrimary, primary);
assert.deepEqual(calls, []);
globalThis.location.search = "?topology_variant=na_v2";
const single = await startup();
assert.deepEqual(single.topologyPrimary, primary);
assert.equal(single.topologyVariant, "na_v2");
assert.deepEqual(calls, [variants[detail].url]);
globalThis.location.search = "?detail_source=na_v2";

async function failures() {
  for (mode of ["404", "corrupt", "wrong"]) {
    await load();
    assert.deepEqual(calls, [variants[detail].url, detail + ".gz"]);
  }
  mode = "abort";
  await assert.rejects(load(), { name: "AbortError" });
  assert.deepEqual(calls, [variants[detail].url]);
  mode = "";
}
await failures();

// Use the actual classic worker, including its transferable geometry payload.
globalThis.Worker = class {
  postMessage(data) {
    const worker = vm.createContext({
      location: new URL("https://test.invalid/js/workers/startup_boot.worker.js"),
      URL, TextDecoder, TextEncoder, performance, ArrayBuffer, AbortController, crypto: globalThis.crypto,
      Response, DecompressionStream, Blob, fetch, DOMException,
      importScripts: (...urls) => {
        for (const address of urls) {
          const file = new URL(address).pathname.slice(1);
          vm.runInContext(fs.readFileSync(file, "utf8"), worker, { filename: file });
        }
      },
      postMessage: (message, transfer) => {
        if (mode === "legacy" && message.metrics) delete message.metrics.verifiedSha256;
        this.onmessage({ data: structuredClone(message, { transfer: transfer || [] }) });
      },
    });
    worker.self = worker;
    worker.importScripts(worker.location.href);
    worker.onmessage({ data });
  }
  terminate() {}
};
await load(true);
assert.deepEqual(calls.sort(), direct);
mode = "legacy";
await load();
assert.deepEqual(calls, [variants[detail].url, detail + ".gz"]);
await failures();
