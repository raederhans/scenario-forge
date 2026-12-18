import { clearProjectCountrySelection } from "./project_countries.js";
import { patchLegendState } from "./state/actions/legend_actions.js";
import { coalesceQuickFillGesture } from "./history_quick_fill_gesture.js";
import { state as runtimeState } from "./state.js";
import {
  normalizeIntensityFieldsState,
  serializeIntensityFieldsState,
} from "./state/intensity_field_state.js";
import {
  createAppearanceSnapshotFromRuntimeState,
  normalizeAppearancePresetsState,
  serializeAppearancePresetsState,
} from "./state/appearance_preset_state.js";
import { applyAppearanceStylePathPatchState } from "./state/actions/appearance_actions.js";
import {
  applyAppearancePresetState,
  setAppearancePresetsState,
} from "./state/actions/appearance_preset_actions.js";
import { setIntensityFieldsState } from "./state/actions/intensity_field_actions.js";
import {
  FORCE_COLLECTION_KEYS,
  restoreStrategicOverlaySnapshotState,
  setStrategicOverlayDirtyState,
  toImmutableForceCollection,
} from "./state/actions/strategic_overlay_actions.js";
import { restoreSpecialZoneSnapshotState } from "./state/actions/special_zone_actions.js";
import { markDirty } from "./dirty_state.js";
import { flushRenderBoundary } from "./render_boundary.js";
import { callRuntimeHook } from "./state/index.js";
import { commitChange } from "./state/changes.js";
const state = runtimeState;

function uniqueKeys(values) {
  return Array.from(new Set((Array.isArray(values) ? values : []).map((value) => String(value || "").trim()).filter(Boolean)));
}

function captureEntries(source, keys) {
  const snapshot = {};
  uniqueKeys(keys).forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(source || {}, key)) {
      snapshot[key] = source[key];
    } else {
      snapshot[key] = null;
    }
  });
  return snapshot;
}

function captureStylePaths(paths) {
  const snapshot = {};
  uniqueKeys(paths).forEach((path) => {
    const segments = path.split(".").filter(Boolean);
    let cursor = runtimeState.styleConfig;
    for (const segment of segments) {
      if (!cursor || typeof cursor !== "object") {
        cursor = undefined;
        break;
      }
      cursor = cursor[segment];
    }
    snapshot[path] = cursor === undefined ? null : cursor;
  });
  return snapshot;
}

function cloneStructuredValue(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function flushHistoryRender(reason = "history-apply") {
  return flushRenderBoundary(reason);
}

function captureHistoryState({
  featureIds = [],
  waterRegionIds = [],
  specialRegionIds = [],
  ownerCodes = [],
  projectCountries = [],
  stylePaths = [],
  legend = false,
  mapTitles = false,
  legendConfig = false,
  countryNameOverrides = false,
  cityNameOverrides = false,
  capitalOverrides = false,
  politicalOverrides = false,
  countryProfileOverrides = false,
  projectCities = false,
  strategicOverlay = false,
  intensityFieldChannels = [],
  appearancePresets = false,
  appearanceState = false,
} = {}) {
  // history snapshot 只抓本次编辑真实触达的键，避免把整份 runtime state 塞进 undo 栈。
  // 这里缺省键写成 null，后面 apply 时才能表达“这次撤销后应该删除该键”。
  const snapshot = {};
  const ids = uniqueKeys(featureIds);
  const waterIds = uniqueKeys(waterRegionIds);
  const ownerKeys = uniqueKeys(ownerCodes);
  const styleKeys = uniqueKeys(stylePaths);

  if (ids.length) {
    snapshot.visualOverrides = captureEntries(runtimeState.visualOverrides || {}, ids);
  }


  if (waterIds.length) {
    snapshot.waterRegionOverrides = captureEntries(runtimeState.waterRegionOverrides || {}, waterIds);
  }

  if (projectCountries.length) snapshot.projectCountries = captureEntries(runtimeState.scenarioCountriesByTag, projectCountries);
  if (ownerKeys.length) {
    snapshot.sovereignBaseColors = captureEntries(runtimeState.sovereignBaseColors || {}, ownerKeys);
    snapshot.countryPalette = captureEntries(runtimeState.countryPalette || {}, ownerKeys);
  }

  if (styleKeys.length) {
    snapshot.styleConfig = captureStylePaths(styleKeys);
  }
  if (mapTitles) snapshot.mapTitles = cloneStructuredValue(runtimeState.exportWorkbenchUi.mapTitles);
  if (legendConfig) snapshot.legendConfig = { ...runtimeState.legendConfig };
  if (legend) {
    snapshot.legendLabels = { ...runtimeState.legendLabels };
    snapshot.legendColorOrder = [...(runtimeState.legendColorOrder || [])];
  }

  if (countryNameOverrides) snapshot.countryNameOverrides = cloneStructuredValue(runtimeState.countryNameOverrides || {});
  if (cityNameOverrides) snapshot.cityNameOverrides = cloneStructuredValue(runtimeState.cityNameOverrides || {});
  if (capitalOverrides) snapshot.capitalOverrides = cloneStructuredValue(runtimeState.capitalOverrides || {});
  if (countryProfileOverrides) snapshot.countryProfileOverrides = runtimeState.countryProfileOverrides;
  if (politicalOverrides) {
    snapshot.politicalOverrides = runtimeState.politicalOverrides;
    snapshot.politicalAlliances = runtimeState.politicalAlliances;
  }
  if (projectCities) snapshot.projectCities = cloneStructuredValue(runtimeState.projectCities || []);

  if (strategicOverlay) {
    const defaults = {
      annotationView: {}, operationalLines: [], operationGraphics: [], unitCounters: [], mapLabels: [],
      specialZoneLayers: {}, specialZoneMembershipBrushMode: "add",
    };
    // Existing annotation edits use true. Keep division and headquarters history opt-in by scope.
    const keys = strategicOverlay === true ? Object.keys(defaults) : uniqueKeys(strategicOverlay);
    keys.forEach((key) => {
      if (FORCE_COLLECTION_KEYS.includes(key)) {
        snapshot[key] = toImmutableForceCollection(runtimeState[key]);
      } else if (Object.prototype.hasOwnProperty.call(defaults, key)) {
        snapshot[key] = JSON.parse(JSON.stringify(runtimeState[key] || defaults[key]));
      }
    });
  }

  const intensityChannels = uniqueKeys(intensityFieldChannels);
  if (intensityChannels.length) {
    const fields = normalizeIntensityFieldsState(runtimeState.intensityFields);
    const selectedFields = {
      schemaVersion: 1,
      channels: {},
    };
    intensityChannels.forEach((channelId) => {
      if (fields.channels[channelId]) {
        selectedFields.channels[channelId] = fields.channels[channelId];
      }
    });
    snapshot.intensityFieldChannels = intensityChannels;
    snapshot.intensityFields = serializeIntensityFieldsState(selectedFields);
  }

  if (appearancePresets) {
    snapshot.appearancePresets = serializeAppearancePresetsState(runtimeState.appearancePresets);
  }

  if (appearanceState) {
    snapshot.appearanceState = createAppearanceSnapshotFromRuntimeState(runtimeState);
  }

  return snapshot;
}

function stableStringify(value) {
  if (!value || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function applyEntries(target, patch) {
  if (!patch || typeof patch !== "object") return;
  Object.entries(patch).forEach(([key, value]) => {
    if (value === null || value === undefined) {
      delete target[key];
    } else {
      target[key] = value;
    }
  });
}

function applyStyleSnapshot(stylePatch) {
  if (!stylePatch || typeof stylePatch !== "object" || Array.isArray(stylePatch)) {
    return applyAppearanceStylePathPatchState(runtimeState, stylePatch);
  }
  const entries = Object.entries(stylePatch);
  if (!entries.length) {
    return applyAppearanceStylePathPatchState(runtimeState, stylePatch);
  }
  let styleConfig = null;
  entries.forEach(([path, value]) => {
    styleConfig = applyAppearanceStylePathPatchState(runtimeState, { [path]: value });
  });
  return styleConfig;
}

function equalForceData(left, right) {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((entry, index) => equalForceData(entry, right[index]));
  }
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every((key) => Object.hasOwn(right, key) && equalForceData(left[key], right[key]));
}

function splitForceHistory(snapshot) {
  const rest = { ...snapshot };
  const forces = {};
  for (const key of FORCE_COLLECTION_KEYS) {
    if (!Object.hasOwn(rest, key)) continue;
    forces[key] = rest[key];
    delete rest[key];
  }
  return { forces, rest };
}

function mentionsForceHistory(snapshot) {
  return !!snapshot && FORCE_COLLECTION_KEYS.some((key) => Object.hasOwn(snapshot, key));
}

function hasHistoryDelta(before, after) {
  if (!mentionsForceHistory(before) && !mentionsForceHistory(after)) {
    return stableStringify(before) !== stableStringify(after);
  }
  const left = splitForceHistory(before);
  const right = splitForceHistory(after);
  return !equalForceData(left.forces, right.forces) || stableStringify(left.rest) !== stableStringify(right.rest);
}

function pushHistoryEntry(entry) {
  const stripReference = (snapshot) => {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return snapshot;
    const { sovereigntyByFeatureId: _retired, ...paintAndOtherDomains } = snapshot;
    for (const key of FORCE_COLLECTION_KEYS) {
      if (Array.isArray(paintAndOtherDomains[key])) {
        paintAndOtherDomains[key] = toImmutableForceCollection(paintAndOtherDomains[key]);
      }
    }
    return paintAndOtherDomains;
  };
  const hasForceChanges = mentionsForceHistory(entry?.before) || mentionsForceHistory(entry?.after);
  const nextEntry = entry && typeof entry === "object" ? {
    ...entry, before: stripReference(entry.before), after: stripReference(entry.after),
    meta: {
      ...(hasForceChanges ? { scenarioId: runtimeState.activeScenarioId } : {}),
      ...(entry.meta || {}),
      affectsSovereignty: false,
    },
  } : null;
  if (!nextEntry || !hasHistoryDelta(nextEntry.before, nextEntry.after)) {
    return false;
  }

  // 新操作一旦入栈，future 分支就要整体失效；
  // 这和常规编辑器 undo/redo 的分叉语义保持一致。
  runtimeState.historyPast = Array.isArray(runtimeState.historyPast) ? runtimeState.historyPast : [];
  runtimeState.historyFuture = [];
  const merged = coalesceQuickFillGesture(runtimeState.historyPast.at(-1), nextEntry);
  if (merged) runtimeState.historyPast.pop();
  runtimeState.historyPast.push(merged || nextEntry);

  const max = Math.max(1, Number(runtimeState.historyMax) || 200);
  if (runtimeState.historyPast.length > max) {
    runtimeState.historyPast = runtimeState.historyPast.slice(runtimeState.historyPast.length - max);
  }

  commitChange({ domains: ["history"], reason: "history-push" });
  return true;
}

// 提示里的"撤销"只撤销它对应的那一次操作：入栈时记下栈顶条目，点击时栈顶已换就不再撤销。
function getLatestHistoryEntry() {
  return Array.isArray(runtimeState.historyPast) ? runtimeState.historyPast.at(-1) || null : null;
}

function getFeatureColorHistoryIds(entry) {
  if (entry?.meta?.affectsSovereignty) return null;
  const ids = new Set();
  for (const snapshot of [entry?.before, entry?.after]) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
    for (const [key, values] of Object.entries(snapshot)) {
      if (key !== "visualOverrides") return null;
      if (!values || typeof values !== "object" || Array.isArray(values)) return null;
      for (const id of Object.keys(values)) {
        if (!id) return null;
        ids.add(id);
      }
    }
  }
  return ids.size ? Array.from(ids) : null;
}

function getWaterColorHistoryIds(entry) {
  if (entry?.meta?.affectsSovereignty) return null;
  const ids = new Set();
  for (const snapshot of [entry?.before, entry?.after]) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
    for (const [key, values] of Object.entries(snapshot)) {
      if (key !== "waterRegionOverrides") return null;
      if (!values || typeof values !== "object" || Array.isArray(values)) return null;
      Object.keys(values).forEach((id) => ids.add(id));
    }
  }
  return ids.size ? Array.from(ids) : null;
}

function canRefreshWaterColorHistoryLocally(ids) {
  return Array.isArray(ids) && ids.length > 0 && ids.every((id) => {
    const feature = runtimeState.waterRegionsById?.get(id);
    const props = feature?.properties;
    return !!feature && !String(props?.atl_render_layer || "").trim()
      && !String(props?.atl_color_rule || "").trim();
  });
}


function refreshUiAfterHistory(direction, entry) {
  // undo/redo 之后统一从这里补 UI 和 render side effects，
  // 调用方只负责准备 before/after，不要在外面各自手写半套刷新逻辑。
  const featureIds = getFeatureColorHistoryIds(entry);
  const waterRegionIds = featureIds ? null : getWaterColorHistoryIds(entry);
  const scopedWaterUi = canRefreshWaterColorHistoryLocally(waterRegionIds);
  callRuntimeHook(state, "refreshColorStateFn", {
    renderNow: false,
    ...(featureIds ? { featureIds, inputLabel: `history-${direction}` } : {}),
    ...(scopedWaterUi ? { waterRegionIds, inputLabel: `history-${direction}` } : {}),
  });
  // Feature-only visual history does not change ownership, region lists,
  // appearance controls, legend configuration, or strategic overlays, so its
  // panel refresh stays local to the color/tool/selection surfaces. The idle
  // renderer refreshes the map legend from the restored colors by itself.
  // Panels refresh after the restored map is painted (see state/changes.js).
  const domains = featureIds
    ? ["tool", "activeSovereign", "inspector"]
    : scopedWaterUi
      ? ["tool", "appearance", "waterRegionList"]
      : [
        "tool",
        "appearance",
        "activeSovereign",
        ...(!entry || entry.before?.projectCountries || entry.before?.countryNameOverrides || entry.before?.politicalOverrides || entry.before?.countryProfileOverrides || entry.before?.capitalOverrides || entry.before?.projectCities ? ["inspector"] : []),
        "countryList",
        "waterRegionList",
        "specialRegionList",
        "presetTree",
        "legend",
        "strategicOverlays",
      ];
  commitChange({ domains, reason: `history-${direction}` });
  flushHistoryRender(`history-${direction}`);
}

function applyHistorySnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return false;
  const hasAnnotationView = !!(snapshot.annotationView && typeof snapshot.annotationView === "object");
  // runtimeState 上这一批容器必须先补齐，历史快照恢复才可以安全地执行 delete / replace。

  runtimeState.visualOverrides = runtimeState.visualOverrides || {};
  runtimeState.waterRegionOverrides = runtimeState.waterRegionOverrides || {};
  runtimeState.specialRegionOverrides = runtimeState.specialRegionOverrides || {};
  runtimeState.sovereignBaseColors = runtimeState.sovereignBaseColors || {};
  runtimeState.countryPalette = runtimeState.countryPalette || {};

  applyEntries(runtimeState.visualOverrides, snapshot.visualOverrides);
  applyEntries(runtimeState.waterRegionOverrides, snapshot.waterRegionOverrides);
  if (snapshot.projectCountries) {
    runtimeState.scenarioCountriesByTag = { ...runtimeState.scenarioCountriesByTag };
    applyEntries(runtimeState.scenarioCountriesByTag, snapshot.projectCountries);
    runtimeState.sovereignBaseColors = { ...runtimeState.sovereignBaseColors };
    runtimeState.countryPalette = { ...runtimeState.countryPalette };
    for (const tag of Object.keys(snapshot.projectCountries)) {
      if (!runtimeState.scenarioCountriesByTag[tag]) clearProjectCountrySelection(runtimeState, tag);
    }
  }
  applyEntries(runtimeState.sovereignBaseColors, snapshot.sovereignBaseColors);
  applyEntries(runtimeState.countryPalette, snapshot.countryPalette);
  applyStyleSnapshot(snapshot.styleConfig);
  if (snapshot.countryNameOverrides) runtimeState.countryNameOverrides = cloneStructuredValue(snapshot.countryNameOverrides);
  if (snapshot.cityNameOverrides) runtimeState.cityNameOverrides = cloneStructuredValue(snapshot.cityNameOverrides);
  if (snapshot.capitalOverrides) runtimeState.capitalOverrides = cloneStructuredValue(snapshot.capitalOverrides);
  if (snapshot.countryProfileOverrides) runtimeState.countryProfileOverrides = snapshot.countryProfileOverrides;
  if (snapshot.politicalOverrides) {
    runtimeState.politicalOverrides = snapshot.politicalOverrides;
    runtimeState.politicalAlliances = snapshot.politicalAlliances;
  }
  if (snapshot.projectCities) runtimeState.projectCities = cloneStructuredValue(snapshot.projectCities);
  if (snapshot.mapTitles) {
    runtimeState.exportWorkbenchUi.mapTitles = cloneStructuredValue(snapshot.mapTitles);
    callRuntimeHook(state, "refreshExportMapTitlesFn");
  }
  if (snapshot.legendConfig) patchLegendState(runtimeState, { legendConfig: snapshot.legendConfig });
  if (snapshot.legendLabels) {
    patchLegendState(runtimeState, { legendLabels: snapshot.legendLabels, legendColorOrder: snapshot.legendColorOrder });
  }
  if (hasAnnotationView) {
    runtimeState.annotationView = cloneStructuredValue(snapshot.annotationView);
  }
  restoreStrategicOverlaySnapshotState(runtimeState, snapshot);
  restoreSpecialZoneSnapshotState(runtimeState, snapshot);
  if (snapshot.intensityFields && typeof snapshot.intensityFields === "object") {
    const current = normalizeIntensityFieldsState(runtimeState.intensityFields);
    const incoming = normalizeIntensityFieldsState(snapshot.intensityFields);
    const channelScope = uniqueKeys(snapshot.intensityFieldChannels || Object.keys(incoming.channels || {}));
    channelScope.forEach((channelId) => {
      const channel = incoming.channels?.[channelId];
      if (channel && current.channels[channelId]) {
        current.channels[channelId] = channel;
      }
    });
    setIntensityFieldsState(runtimeState, current);
  }
  if (snapshot.appearancePresets && typeof snapshot.appearancePresets === "object") {
    setAppearancePresetsState(
      runtimeState,
      normalizeAppearancePresetsState(snapshot.appearancePresets),
    );
  }
  if (snapshot.appearanceState && typeof snapshot.appearanceState === "object") {
    applyAppearancePresetState(runtimeState, snapshot.appearanceState);
  }
  if (hasAnnotationView) {
    for (const dirtyKey of [
      "operationalLinesDirty",
      "operationGraphicsDirty",
      "unitCountersDirty",
      "mapLabelsDirty",
    ]) {
      setStrategicOverlayDirtyState(runtimeState, dirtyKey);
    }
  }
  return true;
}

function canUndoHistory() {
  return Array.isArray(runtimeState.historyPast) && runtimeState.historyPast.length > 0;
}

function canRedoHistory() {
  return Array.isArray(runtimeState.historyFuture) && runtimeState.historyFuture.length > 0;
}

function moveHistory(source, destination, steps, direction) {
  if (!Number.isInteger(steps) || steps < 1 || steps > source.length) return false;
  const singleEntry = steps === 1 ? source.at(-1) : null;
  let applied = false;
  for (let i = 0; i < steps; i++) {
    const entry = source.pop();
    destination.push(entry);
    if (entry.meta?.scenarioId !== undefined && entry.meta.scenarioId !== runtimeState.activeScenarioId) continue;
    applied = true;
    applyHistorySnapshot(direction === "undo" ? entry.before : entry.after);
  }
  if (applied) {
    markDirty(`history-${direction}`);
    refreshUiAfterHistory(direction, singleEntry);
  }
  commitChange({ domains: ["history"], reason: `history-${direction}` });
  return true;
}

function undoHistory(steps = 1) {
  if (!canUndoHistory()) return false;
  runtimeState.historyFuture = Array.isArray(runtimeState.historyFuture) ? runtimeState.historyFuture : [];
  return moveHistory(runtimeState.historyPast, runtimeState.historyFuture, steps, "undo");
}

function redoHistory(steps = 1) {
  if (!canRedoHistory()) return false;
  runtimeState.historyPast = Array.isArray(runtimeState.historyPast) ? runtimeState.historyPast : [];
  return moveHistory(runtimeState.historyFuture, runtimeState.historyPast, steps, "redo");
}

function clearHistory() {
  runtimeState.historyPast = [];
  runtimeState.historyFuture = [];
  commitChange({ domains: ["history"], reason: "history-clear" });
}

export {
  captureHistoryState,
  clearHistory,
  canRedoHistory,
  canUndoHistory,
  getLatestHistoryEntry,
  hasHistoryDelta,
  pushHistoryEntry,
  redoHistory,
  undoHistory,
};


