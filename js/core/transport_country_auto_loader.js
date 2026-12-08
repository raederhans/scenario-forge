import { getAsset } from "./data_service.js";
import {
  resolveTransportOverviewScaleTier,
  getTransportOverviewVisibilityField,
  TRANSPORT_OVERVIEW_CAPABILITY_FAMILY_IDS,
} from "./transport_capability_registry.js";
import { normalizeTransportCountryCoverageCatalog, selectTransportPacksInViewport } from "./transport_country_coverage.js";
import { createDefaultTransportCountryOverlayState, loadTransportCountryPack } from "./transport_country_overlay.js";
import { eraRailwaysReplaceModernRail, resolveTransportScenarioProfile } from "./transport_scenario_profile.js";

const CACHE_MS = 30_000;

function getEligibleFamilies(state) {
  if (!state.firstVisibleFramePainted || !state.showTransport
    || resolveTransportOverviewScaleTier(state.zoomTransform?.k) !== "local"
    || resolveTransportScenarioProfile(state.activeScenarioId) !== "modern") return [];
  return TRANSPORT_OVERVIEW_CAPABILITY_FAMILY_IDS.filter((family) =>
    state[getTransportOverviewVisibilityField(family)] && !(family === "rail" && eraRailwaysReplaceModernRail(state)));
}

export function createTransportCountryAutoLoader(state, {
  catalog,
  loadPack = loadTransportCountryPack,
  now = Date.now,
  readyLimit = 16,
  onChange = () => {},
  onRemove = () => {},
} = {}) {
  let model = state.transportCountryOverlayState;
  let scenario = state.activeScenarioId;
  let scene = state.sceneGeneration;
  let viewKey;
  let viewport;
  let catalogRequest;
  let expiryTimer;
  const loading = new Set();

  function pruneCache() {
    clearTimeout(expiryTimer);
    const ready = Object.values(model.packsById).filter(pack => pack.status === "ready");
    ready.sort((a, b) => Number(a.inView) - Number(b.inView) || a.lastUsed - b.lastUsed);
    const time = now();
    let count = ready.length;
    for (const pack of ready) {
      const remaining = pack.lastUsed + CACHE_MS - time;
      if (count <= readyLimit && (pack.inView || remaining > 0)) {
        if (!pack.inView) expiryTimer = setTimeout(pruneCache, remaining);
        break;
      }
      if (pack.inView) {
        onRemove(pack);
        delete pack.collectionsByLayer;
        pack.status = "evicted";
      } else {
        delete model.packsById[pack.packId];
      }
      count--;
    }
  }

  async function start(pack) {
    loading.add(pack.packId);
    pack.status = "loading";
    let result;
    try {
      result = { collectionsByLayer: await loadPack(pack.packId), status: "ready" };
    } catch (error) {
      result = { status: "failed", error: error.message };
    }
    update();
    loading.delete(pack.packId);
    if (model.packsById[pack.packId] === pack) {
      Object.assign(pack, result, { lastUsed: now() });
      if (pack.status === "ready") {
        pruneCache();
        if (pack.inView) onChange();
      }
    }
    pump();
  }

  function pump() {
    if (state.renderPhase !== "idle") return;
    for (const pack of Object.values(model.packsById)) {
      if (loading.size >= 2) break;
      if (pack.status === "queued" && !loading.has(pack.packId)) void start(pack);
    }
  }

  function update() {
    let changed = false;
    if (model !== state.transportCountryOverlayState || scenario !== state.activeScenarioId || scene !== state.sceneGeneration) {
      for (const pack of Object.values(model?.packsById || {})) {
        if (pack.inView && pack.status === "ready") {
          onRemove(pack);
          changed = true;
        }
      }
      clearTimeout(expiryTimer);
      model = state.transportCountryOverlayState = createDefaultTransportCountryOverlayState();
      scenario = state.activeScenarioId;
      scene = state.sceneGeneration;
      viewKey = undefined;
    }
    const families = getEligibleFamilies(state);
    const bounds = families.length ? state.getViewportGeoBoundsFn?.({ includeEdges: true }) : null;
    const stable = state.renderPhase === "idle";
    if (bounds && stable && !catalog && !catalogRequest) {
      catalogRequest = getAsset("transport_country_coverage").then(normalizeTransportCountryCoverageCatalog)
        .then(coverage => {
          catalog = coverage;
          viewKey = undefined;
          update();
        }, error => { model.catalogError = error.message; });
    }
    const nextViewport = bounds?.join(",");
    const moved = nextViewport !== viewport;
    const nextKey = [stable, nextViewport, families].join("|");
    if (nextKey === viewKey) return;
    viewport = nextViewport;
    viewKey = nextKey;
    const ids = bounds && catalog ? selectTransportPacksInViewport(catalog, families, bounds) : [];
    const wanted = new Set(ids);
    const visible = new Set(ids.length ? selectTransportPacksInViewport(catalog, families, bounds, 0) : []);
    const time = now();
    for (const pack of Object.values(model.packsById)) {
      const target = wanted.has(pack.packId) && (stable || pack.target);
      const inView = target && visible.has(pack.packId);
      const staleRequest = pack.status === "loading" && (moved || !stable);
      if (pack.status === "ready") {
        if (!pack.inView && time - pack.lastUsed >= CACHE_MS) {
          delete model.packsById[pack.packId];
          continue;
        }
        if (pack.inView || inView) pack.lastUsed = time;
        if (inView !== pack.inView) {
          if (!inView) onRemove(pack);
          changed = true;
        }
      } else if (!target || staleRequest || pack.status === "evicted") {
        delete model.packsById[pack.packId];
        continue;
      }
      pack.target = target;
      pack.inView = inView;
    }
    if (stable) {
      for (const packId of ids) {
        model.packsById[packId] ??= {
          packId, ...catalog[packId], target: true, inView: visible.has(packId), status: "queued", lastUsed: time,
        };
      }
    }
    pruneCache();
    if (changed) onChange();
    pump();
  }

  return { update };
}
