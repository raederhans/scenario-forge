const MODE_KEY = "scenario-forge-political-render-mode";
const MODES = new Set(["auto", "raster", "vector", "hybrid"]);
const KEY = "scenario-forge-political-id-raster";
export const POLITICAL_ID_RASTER_STATUS_EVENT = "political-id-raster-status";
// Scenarios whose political layer defaults to the resident ID raster drawn
// directly in the GPU scene. `political_render_mode=vector` (URL or storage)
// still forces the vector path.
const DIRECT_RASTER_SCENE_SCENARIO_IDS = new Set(["tno_1962", "hoi4_1936", "hoi4_1939", "modern_world", "blank_base"]);
export const isDirectRasterSceneScenario = (scenarioId) => DIRECT_RASTER_SCENE_SCENARIO_IDS.has(scenarioId);
let previousStatus = "";

export function readPoliticalIdRasterPreference({ search = globalThis.location?.search || "", storage } = {}) {
  const parameter = new URLSearchParams(search).get("political_id_raster");
  if (parameter !== null) return parameter === "1";
  try { return (storage ?? globalThis.localStorage)?.getItem(KEY) === "1"; }
  catch { return false; }
}

// Renderer slices check the policy between steps; parse each search string once.
let parsedSearch = null;
function readSearchPolicy(search) {
  if (parsedSearch?.search !== search) {
    const params = new URLSearchParams(search);
    parsedSearch = { search, mode: params.get("political_render_mode"),
      hasLegacy: params.has("political_id_raster"), legacy: params.get("political_id_raster") };
  }
  return parsedSearch;
}

function readStoredMode(store) {
  try {
    const value = store?.getItem(MODE_KEY) ?? null;
    if (value !== null) return { value, source: "storage" };
    const legacy = store?.getItem(KEY);
    if (legacy !== null && legacy !== undefined) return { value: legacy === "1" ? "hybrid" : "vector", source: "legacy-storage" };
  } catch { /* Blocked storage leaves the default. */ }
  return { value: null, source: "default" };
}

// Each localStorage read is a synchronous lookup and the policy is consulted
// many times per frame. Both keys are written only here; other tabs announce
// their writes with a storage event.
let storedMode = null;
const forgetStoredMode = () => { storedMode = null; };
globalThis.addEventListener?.("storage", event => {
  if (event.key === null || event.key === MODE_KEY || event.key === KEY) forgetStoredMode();
});
function readDefaultStoredMode() {
  let store = null;
  try { store = globalThis.localStorage; } catch { /* Blocked storage leaves the default. */ }
  // Without storage the store is undefined, which matches no cache at all.
  if (!storedMode || storedMode.store !== store) storedMode = { store, ...readStoredMode(store) };
  return storedMode;
}

/** Direct-scene scenarios use the resident raster by default; the numeric trial remains hybrid. */
export function readPoliticalRenderPolicy({ search = globalThis.location?.search || "", storage, scenarioId = "" } = {}) {
  const params = readSearchPolicy(search);
  let value = params.mode, preferenceSource = "url";
  if (value === null && params.hasLegacy) {
    value = params.legacy === "1" ? "hybrid" : "vector";
    preferenceSource = "legacy-url";
  }
  if (value === null) ({ value, source: preferenceSource } = storage == null ? readDefaultStoredMode() : readStoredMode(storage));
  if (value === null) { value = "auto"; preferenceSource = "default"; }
  const valid = MODES.has(value), mode = valid ? value : "vector";
  const automaticRasterEnabled = isDirectRasterSceneScenario(scenarioId);
  const effectiveMode = mode === "auto" ? (automaticRasterEnabled ? "raster" : "vector") : mode;
  return Object.freeze({ mode, effectiveMode, preferenceSource, valid,
    requested: effectiveMode === "raster" || effectiveMode === "hybrid",
    persistent: effectiveMode === "raster", automaticRasterEnabled });
}

export function writePoliticalRenderMode(mode) {
  if (!MODES.has(mode)) throw new TypeError("Unknown political render mode.");
  forgetStoredMode();
  try { globalThis.localStorage?.setItem(MODE_KEY, mode); } catch { /* URL still works. */ }
  if (globalThis.location && globalThis.history) {
    const url = new URL(globalThis.location.href);
    url.searchParams.set("political_render_mode", mode);
    url.searchParams.delete("political_id_raster");
    globalThis.history.replaceState(globalThis.history.state, "", url);
  }
}

export function writePoliticalIdRasterPreference(enabled) {
  const value = enabled ? "1" : "0";
  forgetStoredMode();
  try { globalThis.localStorage?.setItem(KEY, value); globalThis.localStorage?.removeItem(MODE_KEY); } catch { /* Session URL remains usable. */ }
  if (globalThis.location && globalThis.history) {
    const url = new URL(globalThis.location.href);
    url.searchParams.set("political_id_raster", value);
    url.searchParams.delete("political_render_mode");
    globalThis.history.replaceState(globalThis.history.state, "", url);
  }
}

export function getPoliticalIdRasterEligibility({ requested, exporting, debugMode, firstVisible, scenarioId }) {
  if (!requested) return "off";
  if (!isDirectRasterSceneScenario(scenarioId)) return "unsupported-scenario";
  if (exporting) return "export";
  if (debugMode !== "PROD") return "debug-mode";
  // Read-only startup may use the raster once a frame is visible: otherwise a
  // full vector pass is drawn first and replaced by the raster seconds later.
  if (!firstVisible) return "startup";
  return "eligible";
}

export function publishPoliticalIdRasterStatus(status, getDetails = null) {
  const signature = JSON.stringify([status.requested, status.selected, status.displayState,
    status.reason, status.failed, status.sceneKey, status.mode, status.actualBackend]);
  if (signature === previousStatus) return;
  // Tile histories and texture diagnostics are useful on transitions, but
  // copying them just to discard an unchanged status costs work every frame.
  const detail = getDetails ? getDetails() : status;
  previousStatus = signature;
  globalThis.dispatchEvent?.(new CustomEvent(POLITICAL_ID_RASTER_STATUS_EVENT, { detail }));
}
