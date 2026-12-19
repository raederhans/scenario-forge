import { state } from "../core/state.js";
import { subscribeChanges } from "../core/state/changes.js";
import { callRuntimeHook, on, off, STATE_BUS_EVENTS } from "../core/state/index.js";
import { getGeoFeatureDisplayLabel, getOwnershipDisplayName, t } from "../core/i18n.js";
import { getLatestHistoryEntry, undoHistory, redoHistory } from "../core/history_manager.js";
import {
  applyTerritoryEdit, canEditTerritory, getTerritoryIds, getTerritoryOwner, lookupFeature, previewTerritoryTransfer,
} from "../core/territory_edit.js";
import {
  cancelSelectionMarquee, getDevSelectionCountryOptions, refreshTerritorySelection, setTerritoryInteraction,
} from "../core/map_renderer/public.js";
import { createTerritoryPanel } from "./territory_panel.js";
import { showToast } from "./components/toast.js";

const tr = (key, params) => t(key, "ui", params);
let flatTools;

export function describeTerritory(hit) {
  if (!hit) return null;
  const { id, feature, city } = hit;
  const cityCode = city?.countryKey?.match(/^(?:tag|cc):(.+)$/)?.[1];
  const code = id ? getTerritoryOwner(id, feature) : cityCode || "";
  const region = feature && getGeoFeatureDisplayLabel(feature, id);
  const place = [...new Set([city?.name || city?.label, region].filter(Boolean))].join(" · ");
  const name = code ? getOwnershipDisplayName(code) : tr("Unassigned");
  const color = state.visualOverrides?.[id] || state.sovereignBaseColors?.[code] || state.colors?.[id];
  return { code, name, place, color, parcel: id && canEditTerritory(id, feature) ? id : "" };
}

export function worldTerritory(snapshot, code) {
  const features = [], owned = [];
  for (let i = 0; i < snapshot.landCount; i++) {
    const { feature, id, selectable } = snapshot.entries[i];
    if (!selectable) continue;
    features.push(feature);
    if (getTerritoryOwner(id, feature) === code) owned.push(feature);
  }
  return { features, owned };
}

const errorKeys = {
  busy: "Territory tools unavailable",
  country: "Choose country",
  ambiguous: "Several countries share this color. Give the destination a unique color first.",
  color: "Choose a valid country color.",
  stale: "The selection changed. Review the updated preview before confirming.",
  action: "Territory tools unavailable",
};

export function createTerritoryTools({ mount, trigger, focus, host, getSnapshot, onSelection, onMode, onChange,
  cancelArea = cancelSelectionMarquee, ownEdits = new WeakSet() }) {
  const globe = !!host;
  const { activeScenarioId, sceneGeneration, projectFileBinding } = state;
  const controller = new AbortController();
  const { signal } = controller;
  const selected = new Set();
  // Each expansion contains only newly selected IDs. Selection changes never
  // enter the project history or consume an edit undo.
  const rings = [];
  let shape = "";
  let mode = "", lastHit = null, sampling = false, busy = false, message = "", error = false;
  let transferPlan = null, previewFocus = null;
  let regions = [], regionRequest = 0, regionSources, regionId = "";
  let dossierRequest = 0;
  let language = state.currentLanguage;
  let countries = getDevSelectionCountryOptions();
  const buildPanel = initialColor => createTerritoryPanel({
    mount, countries, globe, initialColor, onAction: action,
    getCountryColor: tag => state.sovereignBaseColors?.[tag],
  });
  let panel = buildPanel(state.selectedColor || "#6684a0");
  const isCurrent = () => !signal.aborted && activeScenarioId === state.activeScenarioId
    && sceneGeneration === state.sceneGeneration;
  // Saving also replaces the file handle. Only a new document resets history.
  const unsubscribe = subscribeChanges(({ reason, dirtyReason }) => {
    if (reason === "history-clear" && projectFileBinding !== state.projectFileBinding) dispose();
    if (dirtyReason === "only-unpainted" && isCurrent() && panel.target.value) publish();
  });
  const api = {
    ids: [], preview: null, add, pick, close, escape, open, dispose, action,
    cancelPendingDossier() { dossierRequest++; },
    get mode() { return mode; }, get busy() { return busy; },
    get selectionShape() { return mode === "edit" && !sampling && !busy ? shape : ""; },
    get sampling() { return sampling; },
  };

  function ensureSources() {
    if (globe || !state.activeScenarioManifest?.detail_chunk_manifest_url) return;
    return callRuntimeHook(state, "ensureScenarioNavigationSourcesFn", { layers: ["political", "scenario_atlantropa"] });
  }

  // Load administrative groups only after a parcel is picked, never on hover.
  // A later pick or a changed project supersedes the earlier request.
  async function updateRegions() {
    const id = mode === "edit" && lastHit?.id || "";
    if (regionId === id) return;
    regionId = id;
    const request = ++regionRequest;
    regions = [];
    if (!id) return;
    try {
      regionSources ??= Promise.all([import("../core/territory_regions.js"), ensureSources()]);
      const [{ getTerritoryRegions }] = await regionSources;
      if (!isCurrent() || request !== regionRequest) return;
      regions = getTerritoryRegions(id, { entries: getSnapshot?.().entries });
      render();
    } catch (err) {
      if (!isCurrent() || request !== regionRequest) return;
      regionSources = null;
      regionId = "";
      console.warn("[territory] Region groups unavailable.", err);
      report(tr("Could not load administrative regions."), true);
    }
  }

  function render() {
    trigger.setAttribute("aria-expanded", String(!!mode));
    if (api.selectionShape) focus.dataset.selectionShape = api.selectionShape;
    else delete focus.dataset.selectionShape;
    onMode?.(mode, !!transferPlan, api.selectionShape);
    panel.render({
      mode, hit: describeTerritory(lastHit), sampling, busy, message, error,
      shape, ringSize: rings.at(-1)?.length,
      regions, selected, preview: transferPlan, focusKey: previewFocus?.key,
      canUndo: ownEdits.has(getLatestHistoryEntry()), canRedo: ownEdits.has(state.historyFuture?.at(-1)),
    });
  }

  function report(text = "", failed = false) {
    message = text;
    error = failed;
    render();
  }

  function publish() {
    api.ids = mode === "edit" ? [...selected] : [];
    const tag = panel.target.value;
    const plan = tag && api.ids.length && !sampling
      ? previewTerritoryTransfer(api.ids, { tag, entries: getSnapshot?.().entries }) : null;
    transferPlan = plan?.error ? null : plan;
    previewFocus = null;
    publishOverlay();
    void updateRegions();
    if (plan?.error) report(tr(errorKeys[plan.error]), true);
    else if (plan && !plan.changed) report(tr("No parcels changed. Check the selection and paint protection."));
    else report();
  }

  function publishOverlay() {
    // The list can focus part of the preview without changing what will be
    // transferred. Both renderers retain the full selection.
    api.preview = previewFocus ? { ...transferPlan, focus: previewFocus }
      : transferPlan?.changed ? transferPlan : null;
    onSelection(api.ids, api.preview);
  }

  function focusPreview(key = "") {
    if (key && key !== previewFocus?.key) {
      const { changes, unchanged } = transferPlan?.breakdown || {};
      const isChange = key.startsWith("owner:");
      const group = isChange
        ? changes?.find(item => "owner:" + item.owner === key)
        : unchanged?.find(item => "skip:" + item.reason === key);
      if (!group) return;
      previewFocus = { key, kind: isChange ? "change" : "unchanged", featureIds: group.featureIds };
    } else if (previewFocus) previewFocus = null;
    else return;
    publishOverlay();
    render();
  }

  function refreshAfterHistory() {
    if (!isCurrent() || busy || mode !== "edit") return render();
    regionId = "";
    if (panel.target.value) publish();
    else {
      void updateRegions();
      render();
    }
  }

  function refreshLanguage() {
    if (!isCurrent() || language === state.currentLanguage) return;
    language = state.currentLanguage;
    countries = getDevSelectionCountryOptions();
    const previous = panel;
    panel = buildPanel(previous.color.value);
    panel.target.value = previous.target.value;
    previous.root.remove();
    regionId = "";
    publish();
  }

  function cancelPreview() {
    panel.target.value = "";
    sampling = false;
    publish();
    focus.focus({ preventScroll: true });
  }

  function escape() {
    if (busy) return;
    if (sampling || panel.target.value) cancelPreview();
    else if (mode === "edit" && shape) action("point");
    else close();
  }

  function open(nextMode = "edit") {
    dossierRequest++;
    sampling = false;
    if (nextMode !== "edit") {
      shape = "";
      panel.target.value = "";
    }
    mode = nextMode;
    publish();
    focus.focus({ preventScroll: true });
  }

  function close() {
    if (!globe) return dispose();
    if (busy) return;
    mode = "";
    shape = "";
    rings.length = 0;
    dossierRequest++;
    lastHit = null;
    panel.target.value = "";
    sampling = false;
    selected.clear();
    publish();
    focus.focus({ preventScroll: true });
  }

  function dispose() {
    if (signal.aborted) return;
    cancelArea();
    delete focus.dataset.selectionShape;
    controller.abort();
    unsubscribe();
    off(STATE_BUS_EVENTS.UPDATE_HISTORY_UI, refreshAfterHistory);
    off(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI, checkScene);
    off(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST, refreshLanguage);
    panel.root.remove();
    trigger.setAttribute("aria-expanded", "false");
    if (!globe) {
      flatTools = null;
      setTerritoryInteraction(null);
      trigger.focus({ preventScroll: true });
    }
  }

  function checkScene() {
    if (!isCurrent()) dispose();
  }

  async function dossier() {
    const code = describeTerritory(lastHit)?.code;
    if (!code) return;
    const request = ++dossierRequest;
    const current = () => isCurrent() && request === dossierRequest;
    const snapshot = getSnapshot?.();
    try {
      const { openCountryDossierForCode } = await import("./country_dossier.js");
      if (!current()) return;
      await openCountryDossierForCode(code, {
        host, trigger: focus, signal, isCurrent: current,
        getTerritory: snapshot ? () => worldTerritory(snapshot, code) : undefined,
      });
    } catch (err) {
      if (!current()) return;
      console.warn("[territory] Dossier unavailable.", err);
      if (!mode) open("inspect");
      report(tr("Could not open the country dossier."), true);
    }
  }

  function add(ids, { subtract = false } = {}) {
    if (busy || sampling || !isCurrent() || (subtract && !selected.size)) return;
    if (!ids.length) {
      if (mode === "edit") report(tr("No parcel centers inside the selection."));
      return;
    }
    if (mode !== "edit") open("edit");
    const before = selected.size;
    for (const id of ids) {
      if (subtract) selected.delete(id);
      else selected.add(id);
    }
    if (before !== selected.size) rings.length = 0;
    if (!subtract || !selected.has(lastHit?.id)) {
      const id = subtract ? [...selected].at(-1) : ids.at(-1);
      const feature = id && lookupFeature(id, getSnapshot?.().entries);
      lastHit = feature ? { id, feature } : null;
    }
    publish();
  }

  function pick(hit, modifiers = {}) {
    if (!isCurrent() || busy) return;
    dossierRequest++;
    if (!hit) return;
    const { code } = describeTerritory(hit);
    if (sampling) {
      if (!code || !countries.some(country => country.tag === code)) {
        report(tr("Pick a parcel owned by the destination country."), true);
        return;
      }
      panel.target.value = code;
      sampling = false;
      publish();
      return;
    }
    lastHit = hit;
    if (modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey) open("edit");
    if (mode !== "edit") {
      if (!code && !mode) open("inspect");
      report();
      if (code) void dossier();
      return;
    }
    if (!canEditTerritory(hit.id, hit.feature)) {
      report(tr("Choose a land parcel."), true);
      return;
    }
    rings.length = 0;
    if (selected.has(hit.id)) selected.delete(hit.id);
    else selected.add(hit.id);
    publish();
  }

  async function growSelection(kind) {
    const { code, parcel } = describeTerritory(lastHit) || {};
    const connected = kind === "connected";
    if (kind === "entire" ? !code : connected ? !code || !parcel : !selected.size) return;
    const revision = state.colorRevision;
    busy = true;
    report(tr("Finding parcels…"));
    try {
      const [neighbors] = await Promise.all([
        kind === "entire" ? null : import("../core/territory_neighbors.js"), ensureSources(),
      ]);
      if (!isCurrent()) return;
      const entries = getSnapshot?.().entries;
      let ids;
      if (kind !== "expand" && revision !== state.colorRevision) return report(tr("The map changed. Try the selection again."));
      if (kind === "entire") {
        ids = getTerritoryIds(code, { entries });
        rings.length = 0;
      } else {
        ids = connected
          ? (await neighbors.getContiguousTerritoryIds(parcel, {
            entries, signal, coordinates: lastHit.coordinates,
          })).filter(id => !selected.has(id))
          : await neighbors.getAdjacentTerritoryIds(selected, { entries, signal, sameOwner: kind === "domestic" });
        if (!isCurrent()) return;
        if (entries && getSnapshot().entries !== entries) return report(tr("The map changed. Try the selection again."));
        if (!ids.length) return report(tr(connected ? "All connected parcels are already selected."
          : kind === "domestic" ? "No more adjacent parcels inside these borders." : "No more adjacent land parcels."));
        rings.push(ids);
      }
      sampling = false;
      for (const id of ids) selected.add(id);
      publish();
    } catch (err) {
      if (!isCurrent()) return;
      if (err?.name === "AbortError") return report(tr("The map changed. Try the selection again."));
      console.warn("[territory] Parcel geometry unavailable.", err);
      report(tr(kind === "entire" ? "Could not load the entire country." : "Could not load adjacent parcels."), true);
    } finally {
      busy = false;
      if (isCurrent()) render();
    }
  }

  async function commit(kind) {
    let result;
    if (kind === "undo" || kind === "redo") {
      const undo = kind === "undo";
      if (!ownEdits.has(undo ? getLatestHistoryEntry() : state.historyFuture?.at(-1))) return;
      if (!(undo ? undoHistory() : redoHistory())) return;
      result = tr(undo ? "Edit undone" : "Edit redone");
    } else {
      if (!selected.size || (kind === "transfer" && !transferPlan?.changed)) return;
      const { changed, skipped, error: problem } = applyTerritoryEdit(selected, {
        action: kind, tag: panel.target.value, preview: transferPlan,
        color: panel.color.value, entries: getSnapshot?.().entries,
      });
      if (problem) {
        publish();
        return report(tr(errorKeys[problem]), true);
      }
      if (!changed) return report(tr("No parcels changed. Check the selection and paint protection."));
      const entry = getLatestHistoryEntry();
      if (entry) ownEdits.add(entry);
      result = skipped ? tr("Changed {count} · Skipped {skipped}", { count: changed, skipped })
        : tr("Changed {count} parcels", { count: changed });
    }
    sampling = false;
    panel.target.value = "";
    transferPlan = null;
    previewFocus = null;
    api.preview = null;
    regionRequest++;
    regionId = "";
    regions = [];
    onSelection(api.ids, null);
    if (onChange) {
      busy = true;
      report(tr("Updating globe…"));
      try {
        await onChange();
      } finally {
        busy = false;
      }
    }
    if (isCurrent()) {
      void updateRegions();
      report(result);
    }
  }

  function action(key, regionKey, fromPointer = false) {
    if (!isCurrent()) return;
    if (key === "clear-preview-focus") return focusPreview();
    if (busy) return;
    cancelArea();
    if (key === "close") return close();
    if (key === "inspect" || key === "edit") return open(key);
    if (key === "dossier") return void dossier();
    // A pointer click on a panel button would leave Space targeting that
    // button (or the document if it becomes disabled) on the next drag.
    if (shape && fromPointer) focus.focus({ preventScroll: true });
    if (key === "focus-preview") return focusPreview(regionKey);
    if (key === "point" || key === "rect" || key === "lasso") {
      shape = key === "point" ? "" : key;
      sampling = false;
      publish();
      focus.focus({ preventScroll: true });
      return;
    }
    if (["entire", "expand", "domestic", "connected"].includes(key)) return void growSelection(key);
    if (key === "shrink") {
      if (!rings.length) return;
      for (const id of rings.pop()) selected.delete(id);
      sampling = false;
      return publish();
    }
    if (key === "cancel-preview") return cancelPreview();
    if (key === "region") {
      const group = regions.find(item => item.key === regionKey);
      if (!group) return;
      rings.length = 0;
      const remove = group.ids.every(id => selected.has(id));
      for (const id of group.ids) {
        if (remove) selected.delete(id);
        else selected.add(id);
      }
      sampling = false;
      return publish();
    }
    if (key === "clear") {
      rings.length = 0;
      selected.clear();
      panel.target.value = "";
      sampling = false;
      lastHit = null;
      return publish();
    }
    if (key === "sample" || key === "target") {
      sampling = key === "sample" && !sampling;
      return publish();
    }
    void commit(key).catch(err => {
      if (signal.aborted) return;
      console.error("[territory] Could not complete edit.", err);
      report(tr("Territory tools unavailable"), true);
    });
  }

  on(STATE_BUS_EVENTS.UPDATE_SCENARIO_UI, checkScene);
  on(STATE_BUS_EVENTS.UPDATE_HISTORY_UI, refreshAfterHistory);
  on(STATE_BUS_EVENTS.RENDER_COUNTRY_LIST, refreshLanguage);
  return api;
}

export function toggleFlatTerritoryTools(trigger) {
  if (flatTools) return flatTools.close();
  if (state.startupReadonly || state.bootBlocking || state.scenarioApplyInFlight) {
    showToast(tr("Territory tools unavailable"), { tone: "info" });
    return;
  }
  const focus = document.getElementById("mapContainer");
  callRuntimeHook(state, "runToolSelectionFn", "select", { dismissHint: true });
  flatTools = createTerritoryTools({
    mount: focus.closest(".map-stage"), trigger, focus, onSelection: refreshTerritorySelection,
  });
  setTerritoryInteraction(flatTools);
  const selected = state.devSelectionOrder || [];
  flatTools.open(selected.length ? "edit" : "inspect");
  if (selected.length) flatTools.add(selected);
}

// Search can only add loaded land. It never toggles an existing selection or
// uses a search result as the destination while the dropper is active.
export function addFlatTerritoryParcel(id) {
  const feature = state.landIndex?.get(id);
  if (!feature || !canEditTerritory(id, feature) || state.startupReadonly || state.bootBlocking
    || state.scenarioApplyInFlight || flatTools?.busy || flatTools?.sampling) return false;
  if (!flatTools) {
    const trigger = document.getElementById("workspaceTerritoryBtn");
    if (!trigger || trigger.disabled) return false;
    toggleFlatTerritoryTools(trigger);
  }
  if (!flatTools) return false;
  flatTools.cancelPendingDossier();
  if (!flatTools.ids.includes(id)) flatTools.add([id]);
  return flatTools.ids.includes(id);
}
