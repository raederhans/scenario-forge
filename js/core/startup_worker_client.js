import { parseToggleParam } from "./data_loader/startup_url_params.js";
import { getSearchParams } from "./data_loader/startup_url_params.js";
import { resolveDataUrl } from "./data_base_url.js";
import { createWorkerTaskClient } from "./worker_task_client.js";
import { yieldToBackground } from "./background_yield.js";
import "./geometry_transfer_codec_shared.js";
import "./scenario_chunk_format_shared.js";

const STARTUP_WORKER_URL = new URL("../workers/startup_boot.worker.js", import.meta.url);
const STARTUP_WORKER_TIMEOUT_MS = 20_000;
const STARTUP_WORKER_TIMEOUTS_MS = Object.freeze({
  LOAD_BASE_STARTUP: 20_000,
  LOAD_STARTUP_BUNDLE: 45_000,
  LOAD_SCENARIO_RUNTIME_BOOTSTRAP: 30_000,
  DECODE_RUNTIME_CHUNK: 30_000,
  // Covers downloading the ~90 MB detail topology on a slow connection.
  LOAD_DETAIL_TOPOLOGY: 180_000,
});

const MESSAGE_TYPES = Object.freeze({
  LOAD_BASE_STARTUP: "LOAD_BASE_STARTUP",
  LOAD_STARTUP_BUNDLE: "LOAD_STARTUP_BUNDLE",
  LOAD_SCENARIO_RUNTIME_BOOTSTRAP: "LOAD_SCENARIO_RUNTIME_BOOTSTRAP",
  DECODE_RUNTIME_CHUNK: "DECODE_RUNTIME_CHUNK",
  LOAD_DETAIL_TOPOLOGY: "LOAD_DETAIL_TOPOLOGY",
  BASE_STARTUP_READY: "BASE_STARTUP_READY",
  STARTUP_BUNDLE_READY: "STARTUP_BUNDLE_READY",
  SCENARIO_RUNTIME_BOOTSTRAP_READY: "SCENARIO_RUNTIME_BOOTSTRAP_READY",
  RUNTIME_CHUNK_READY: "RUNTIME_CHUNK_READY",
  DETAIL_TOPOLOGY_READY: "DETAIL_TOPOLOGY_READY",
  ERROR: "ERROR",
});

let taskCounter = 0;

function checkCancellation(signal) {
  if (signal?.aborted) throw new DOMException("Worker task aborted.", "AbortError");
}

async function expandPoliticalTopology(topology, signal) {
  const political = topology?.objects?.political;
  if (topology?.type !== "Topology" || !Array.isArray(topology.arcs) || topology.transform
      || political?.type !== "GeometryCollection" || !Array.isArray(political.geometries)) {
    throw new Error("Invalid standalone political topology.");
  }
  const features = [];
  const { orientPoliticalFeatureCollection } = globalThis.__scenarioForgeScenarioChunkFormatShared;
  // TopoJSON reuses absolute arc points. Only the collection containers are
  // rebuilt, using the same winding and area rules as the classic worker.
  let sliceStart = performance.now();
  const batchSize = 32;
  for (let i = 0; i < political.geometries.length; i += batchSize) {
    checkCancellation(signal);
    const geometries = political.geometries.slice(i, i + batchSize);
    const batch = globalThis.topojson.feature(topology, { type: "GeometryCollection", geometries });
    if (batch?.type !== "FeatureCollection" || batch.features?.length !== geometries.length) {
      throw new Error("Incomplete political topology expansion.");
    }
    orientPoliticalFeatureCollection(batch, globalThis.d3.geoArea);
    features.push(...batch.features);
    if (performance.now() - sliceStart >= 6 && features.length < political.geometries.length) {
      await yieldToBackground();
      sliceStart = performance.now();
    }
  }
  checkCancellation(signal);
  return { type: "FeatureCollection", features };
}

const createStartupWorkerTaskClient = (onDelivery) => createWorkerTaskClient({
  createWorker: () => new Worker(STARTUP_WORKER_URL),
  createTaskId: (type) => `${type}:${Date.now()}:${++taskCounter}`,
  resolveTimeoutMs: resolveTaskTimeoutMs,
  resolveMessage: async (message, { signal }) => {
    // Ownership of posted buffers has passed to this thread. The parser's
    // heap can go away before the first array is rebuilt or the first yield.
    onDelivery?.();
    if (!message.geometryTransport) return message;
    const startedAt = performance.now();
    const { field, payload } = message.geometryTransport;
    const value = await globalThis.__scenarioForgeGeometryTransferCodecShared.unpackAsync(payload,
      message.expandPoliticalTopology && signal ? {
        yieldControl: async () => {
          await yieldToBackground();
          checkCancellation(signal);
        },
      } : undefined);
    return { ...message, ...(field === "message" ? value : { [field]: value }), geometryTransport: undefined,
      metrics: { ...message.metrics, geometryUnpackingMs: performance.now() - startedAt } };
  },
  createMessageError: (message) => {
    const error = new Error(message.message || `Startup worker failed during ${message.stage || "unknown"}.`);
    if (message?.name) {
      error.name = String(message.name);
    }
    return error;
  },
  createTimeoutError: (type) => new Error(`Startup worker timed out for ${type}.`),
  createRecycleError: (type) => new Error(`Startup worker recycled after timeout for ${type}.`),
  createWorkerError: (event) => (
    event?.error instanceof Error
      ? event.error
      : new Error(event?.message || "Startup worker crashed.")
  ),
});
// The same script handles boot payloads and ordinary runtime chunks. Retire
// a worker that held a boot map once its other requests are safe. Chunk-only
// workers stay warm across consecutive pan/zoom requests.
let activeRequests = 0;
let retireAfterBoot = false;
function retireIdleBootWorker() {
  if (!retireAfterBoot) return;
  retireAfterBoot = false;
  startupWorkerTaskClient.recycleWorker();
}
const startupWorkerTaskClient = createStartupWorkerTaskClient(() => {
  if (activeRequests === 1) retireIdleBootWorker();
});

export function shouldUseStartupWorker(search = null) {
  if (typeof globalThis.Worker !== "function") return false;
  const params = getSearchParams(search);
  if (parseToggleParam(params.get("dev_nocache"), false) === true) {
    return false;
  }
  return parseToggleParam(params.get("startup_worker"), true) !== false;
}

function resolveTaskTimeoutMs(type, timeoutMs = null) {
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return timeoutMs;
  }
  return STARTUP_WORKER_TIMEOUTS_MS[type] || STARTUP_WORKER_TIMEOUT_MS;
}

function resolveWorkerResourceUrl(url) {
  const normalizedUrl = String(url || "").trim();
  if (!normalizedUrl) {
    return "";
  }
  try {
    return new URL(resolveDataUrl(normalizedUrl), globalThis.location?.href || import.meta.url).toString();
  } catch (_error) {
    return normalizedUrl;
  }
}

async function dispatchTask(type, payload, { timeoutMs = null, signal = null } = {}) {
  // Count also requests waiting for ensureWorker(), before they have an id.
  activeRequests++;
  if (type !== MESSAGE_TYPES.DECODE_RUNTIME_CHUNK) retireAfterBoot = true;
  try {
    return await startupWorkerTaskClient.dispatchTask(type, payload, { timeoutMs, signal });
  } finally {
    activeRequests--;
    if (!activeRequests) retireIdleBootWorker();
  }
}

export async function loadBaseStartupViaWorker({
  topologyUrl,
  localesUrl,
  geoAliasesUrl,
  needTopologyPrimary = true,
  needLocales = true,
  needGeoAliases = true,
  cachedTopologyPrimary = null,
  timeoutMs = null,
} = {}) {
  const message = await dispatchTask(MESSAGE_TYPES.LOAD_BASE_STARTUP, {
    topologyUrl: resolveWorkerResourceUrl(topologyUrl),
    localesUrl: resolveWorkerResourceUrl(localesUrl),
    geoAliasesUrl: resolveWorkerResourceUrl(geoAliasesUrl),
    needTopologyPrimary,
    needLocales,
    needGeoAliases,
    cachedTopologyPrimary,
  }, { timeoutMs });
  return {
    topologyPrimary: message.topologyPrimary || null,
    locales: message.locales === null ? null : (message.locales || { ui: {}, geo: {} }),
    geoAliases: message.geoAliases === null ? null : (message.geoAliases || { alias_to_stable_key: {} }),
    decodedCollections: message.decodedCollections || null,
    metrics: message.metrics || null,
  };
}

export async function loadStartupBundleViaWorker({
  startupBundleUrl,
  scenarioId = "",
  language = "en",
  timeoutMs = null,
} = {}) {
  const message = await dispatchTask(MESSAGE_TYPES.LOAD_STARTUP_BUNDLE, {
    startupBundleUrl: resolveWorkerResourceUrl(startupBundleUrl),
    scenarioId,
    language,
  }, { timeoutMs });
  return {
    payload: message.payload || null,
    baseDecodedCollections: message.baseDecodedCollections || null,
    runtimeDecodedCollections: message.runtimeDecodedCollections || null,
    runtimePoliticalMeta: message.runtimePoliticalMeta || null,
    metrics: message.metrics || null,
  };
}

export async function loadScenarioRuntimeBootstrapViaWorker({
  runtimeTopologyUrl,
  timeoutMs = null,
} = {}) {
  const message = await dispatchTask(MESSAGE_TYPES.LOAD_SCENARIO_RUNTIME_BOOTSTRAP, {
    runtimeTopologyUrl: resolveWorkerResourceUrl(runtimeTopologyUrl),
  }, { timeoutMs });
  return {
    runtimePoliticalTopology: message.runtimePoliticalTopology || null,
    runtimePoliticalMeta: message.runtimePoliticalMeta || null,
    decodedCollections: message.decodedCollections || null,
    metrics: message.metrics || null,
  };
}

export async function decodeRuntimeChunkViaWorker({
  runtimeTopologyUrl,
  chunkUrl,
  chunkType = "runtime-topology",
  timeoutMs = null,
  signal = null,
} = {}) {
  const message = await dispatchTask(MESSAGE_TYPES.DECODE_RUNTIME_CHUNK, {
    runtimeTopologyUrl: resolveWorkerResourceUrl(runtimeTopologyUrl),
    chunkUrl: resolveWorkerResourceUrl(chunkUrl),
    chunkType,
    canExpandPoliticalTopology: chunkType === "runtime-topology"
      && typeof globalThis.topojson?.feature === "function" && typeof globalThis.d3?.geoArea === "function",
  }, { timeoutMs, signal });
  if (message.expandPoliticalTopology) {
    const startedAt = performance.now();
    const politicalData = await expandPoliticalTopology(message.runtimePoliticalTopology, signal);
    message.decodedCollections = { ...message.decodedCollections, politicalData };
    message.metrics = { ...message.metrics, politicalExpansionMs: performance.now() - startedAt };
  }
  return {
    runtimePoliticalTopology: message.runtimePoliticalTopology || null,
    runtimePoliticalMeta: message.runtimePoliticalMeta || null,
    decodedCollections: message.decodedCollections || null,
    chunkPayload: message.chunkPayload || null,
    metrics: message.metrics || null,
  };
}

// Parsing the detail topology holds a worker for over half a second, so it runs
// on its own instance instead of delaying chunk decodes queued on the shared
// one. The instance ends with the task, releasing the worker's copy at once.
export async function loadDetailTopologyViaWorker({ topologyUrl, timeoutMs = null } = {}) {
  const client = createStartupWorkerTaskClient(() => client.recycleWorker());
  try {
    const message = await client.dispatchTask(MESSAGE_TYPES.LOAD_DETAIL_TOPOLOGY, {
      topologyUrl: resolveWorkerResourceUrl(topologyUrl),
    }, { timeoutMs });
    return { topology: message.topology || null, metrics: message.metrics || null };
  } finally {
    client.terminate(new Error("Detail topology worker finished."));
  }
}

export function terminateStartupWorker() {
  retireAfterBoot = false;
  startupWorkerTaskClient.terminate(new Error("Startup worker terminated."));
}
