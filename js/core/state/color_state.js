import { normalizeHexColor } from "../color_hex_utils.js";
// Color/palette state defaults.
// 这里收口渲染颜色、palette 选择、preset 编辑和 inspector 展开状态，
// 让 color 相关默认值只维护一份真源。

import {
  PALETTE_THEMES,
  defaultCountryPalette,
} from "../state_defaults.js";

export function createDefaultColorState() {
  return {
    // Resolved colors used by canvas render/legend.
    colors: {},
    // Country-level base colors (applies when no subdivision override exists).
    sovereignBaseColors: {},
    // Subdivision-level explicit color overrides keyed by feature ID.
    visualOverrides: {},
    waterRegionOverrides: {},
    specialRegionOverrides: {},
    sovereigntyByFeatureId: {},
    sovereigntyInitialized: false,
    sovereigntyRevision: 0,
    mapSemanticMode: "political",
    dynamicBordersEnabled: true,
    dynamicBordersDirty: false,
    dynamicBordersDirtyReason: "",
    pendingDynamicBorderTimerId: null,
    ownerToFeatureIds: new Map(),
    runtimeFeatureIndexById: new Map(),
    runtimeFeatureIds: [],
    runtimeNeighborGraph: [],
    runtimeCanonicalCountryByFeatureId: {},
    runtimePoliticalMetaSeed: null,
    paintMode: "visual",
    activeSovereignCode: "",
    sovereignContrastWarnings: [],
    interactionGranularity: "subdivision",
    onlyUnpainted: false,
    batchFillScope: "parent",
    paletteRegistry: null,
    activePaletteId: "hoi4_vanilla",
    activePaletteMeta: null,
    activePalettePack: null,
    activePaletteMap: null,
    activePaletteOceanMeta: null,
    palettePackCacheById: {},
    paletteMapCacheById: {},
    paletteLoadErrorById: {},
    fixedPaletteColorsByIso2: {},
    resolvedDefaultCountryPalette: { ...defaultCountryPalette },
    paletteLibraryOpen: true,
    paletteLibrarySearch: "",
    // 色板库分组是可保存 UI 状态；default 保留历史平铺顺序，
    // region 消费 import 阶段写入的地区 metadata。
    paletteLibraryGroupingMode: "default",
    paletteLibraryEntries: [],
    paletteQuickSwatches: [],
    currentPaletteTheme: "HOI4 Vanilla",
    colorMode: "political",
    selectedColor: PALETTE_THEMES["HOI4 Vanilla"][0],
    legendLabels: {},
    countryNameOverrides: {},
    cityNameOverrides: {},
    capitalOverrides: {},
    countryProfileOverrides: {},
    politicalOverrides: {},
    politicalAlliances: {},
    projectCities: [],
    legendConfig: {
      mode: "direct-area",
      continent: "all",
      useModernMajorOrder: false,
      maxItems: 15,
    },
    selectedInspectorCountryCode: "",
    inspectorExpansionInitialized: false,
    inspectorHighlightCountryCode: "",
    currentTool: "select",
    brushModeEnabled: false,
    brushPanModifierActive: false,
  };
}

export function createDefaultColorPresetState() {
  return {
    customPresets: {},
    presetsState: {},
    expandedInspectorContinents: new Set(),
    expandedInspectorReleaseParents: new Set(),
  };
}

function ensurePaletteCacheRecord(target, key) {
  if (!target[key] || typeof target[key] !== "object" || Array.isArray(target[key])) {
    target[key] = {};
  }
  return target[key];
}

function replaceObjectContents(target, nextValues) {
  Object.keys(target || {}).forEach((key) => {
    delete target[key];
  });
  Object.entries(nextValues || {}).forEach(([key, value]) => {
    target[key] = value;
  });
}

// Startup boot loads one initial palette pack/map pair; this helper keeps the
// palette root writes in the color-state owner without changing runtime flow.
export function hydrateStartupPaletteState(
  target,
  {
    paletteRegistry,
    activePaletteMeta,
    activePalettePack,
    activePaletteMap,
  } = {},
) {
  if (!target || typeof target !== "object") {
    return "";
  }
  target.paletteRegistry = paletteRegistry || null;
  target.activePaletteMeta = activePaletteMeta || null;
  target.activePalettePack = activePalettePack || null;
  target.activePaletteMap = activePaletteMap || null;
  target.activePaletteId = String(
    activePaletteMeta?.palette_id
    || paletteRegistry?.default_palette_id
    || target.activePaletteId
    || "hoi4_vanilla"
  ).trim();
  target.currentPaletteTheme = String(
    activePaletteMeta?.display_name
    || target.currentPaletteTheme
    || "HOI4 Vanilla"
  ).trim() || "HOI4 Vanilla";
  const palettePackCacheById = ensurePaletteCacheRecord(target, "palettePackCacheById");
  const paletteMapCacheById = ensurePaletteCacheRecord(target, "paletteMapCacheById");
  ensurePaletteCacheRecord(target, "paletteLoadErrorById");
  if (target.activePaletteId && activePalettePack) {
    palettePackCacheById[target.activePaletteId] = activePalettePack;
  }
  if (target.activePaletteId && activePaletteMap) {
    paletteMapCacheById[target.activePaletteId] = activePaletteMap;
  }
  return target.activePaletteId;
}

export function applyResolvedDefaultCountryPaletteState(
  target,
  nextPalette = {},
  {
    overwriteCountryPalette = false,
    defaultPaletteTarget = null,
  } = {},
) {
  if (!target || typeof target !== "object") {
    return {};
  }
  target.resolvedDefaultCountryPalette = nextPalette && typeof nextPalette === "object"
    ? nextPalette
    : {};
  if (defaultPaletteTarget && typeof defaultPaletteTarget === "object") {
    replaceObjectContents(defaultPaletteTarget, target.resolvedDefaultCountryPalette);
  }
  if (overwriteCountryPalette) {
    replaceObjectContents(target.countryPalette, target.resolvedDefaultCountryPalette);
  }
  return target.resolvedDefaultCountryPalette;
}

export function setPaletteLibraryEntriesState(target, entries = []) {
  if (!target || typeof target !== "object") {
    return [];
  }
  target.paletteLibraryEntries = Array.isArray(entries) ? entries : [];
  return target.paletteLibraryEntries;
}

export function setPaletteQuickSwatchesState(target, swatches = [], maxCount = 24) {
  if (!target || typeof target !== "object") {
    return [];
  }
  target.paletteQuickSwatches = Array.isArray(swatches)
    ? swatches.slice(0, maxCount)
    : [];
  return target.paletteQuickSwatches;
}

export function applyActivePaletteRuntimeState(
  target,
  {
    fixedPaletteColorsByIso2 = {},
    activePaletteOceanMeta = null,
  } = {},
) {
  if (!target || typeof target !== "object") {
    return null;
  }
  target.fixedPaletteColorsByIso2 =
    fixedPaletteColorsByIso2 && typeof fixedPaletteColorsByIso2 === "object"
      ? fixedPaletteColorsByIso2
      : {};
  target.activePaletteOceanMeta = activePaletteOceanMeta || null;
  return target.fixedPaletteColorsByIso2;
}

export function commitActivePaletteSourceState(
  target,
  {
    activePaletteId,
    activePaletteMeta = null,
    activePalettePack = null,
    activePaletteMap = null,
    currentPaletteTheme,
  } = {},
) {
  if (!target || typeof target !== "object") {
    return "";
  }
  target.activePaletteId = String(activePaletteId || "").trim();
  target.activePaletteMeta = activePaletteMeta || null;
  target.activePalettePack = activePalettePack || null;
  target.activePaletteMap = activePaletteMap || null;
  target.currentPaletteTheme = String(
    currentPaletteTheme || target.currentPaletteTheme || target.activePaletteId || "HOI4 Vanilla"
  );
  return target.activePaletteId;
}

export function restoreActivePaletteSourceState(target, snapshot = {}) {
  if (!target || typeof target !== "object") {
    return "";
  }
  target.activePaletteId = snapshot.activePaletteId;
  target.activePaletteMeta = snapshot.activePaletteMeta;
  target.activePalettePack = snapshot.activePalettePack;
  target.activePaletteMap = snapshot.activePaletteMap;
  target.currentPaletteTheme = snapshot.currentPaletteTheme;
  target.activePaletteOceanMeta = snapshot.activePaletteOceanMeta;
  return target.activePaletteId;
}

export function setPaletteLoadErrorState(target, paletteId, errorMessage = "") {
  if (!target || typeof target !== "object") {
    return "";
  }
  const targetId = String(paletteId || "").trim();
  if (!targetId) {
    return "";
  }
  const loadErrorById = ensurePaletteCacheRecord(target, "paletteLoadErrorById");
  loadErrorById[targetId] = String(errorMessage || "");
  return loadErrorById[targetId];
}

export function replaceResolvedColorsState(target, nextColors = {}) {
  if (!target || typeof target !== "object") {
    return {};
  }
  target.colors = nextColors && typeof nextColors === "object"
    ? nextColors
    : {};
  return target.colors;
}

export function setResolvedColorForFeature(target, featureId, color) {
  if (!target || typeof target !== "object") {
    return false;
  }
  const normalizedFeatureId = String(featureId || "").trim();
  if (!normalizedFeatureId) {
    return false;
  }
  if (!target.colors || typeof target.colors !== "object" || Array.isArray(target.colors)) {
    target.colors = {};
  }
  if (color) {
    target.colors[normalizedFeatureId] = color;
    return true;
  }
  delete target.colors[normalizedFeatureId];
  return false;
}

export function bumpColorRevision(target) {
  if (!target || typeof target !== "object") {
    return 0;
  }
  target.colorRevision = Number(target.colorRevision || 0) + 1;
  return target.colorRevision;
}

export function sanitizeRegionOverrideColors(
  target,
  { sanitizeColorMap = (value) => value } = {},
) {
  if (!target || typeof target !== "object") {
    return {
      waterRegionOverrides: {},
      specialRegionOverrides: {},
    };
  }
  target.waterRegionOverrides = sanitizeColorMap(target.waterRegionOverrides);
  target.specialRegionOverrides = {};
  return {
    waterRegionOverrides: target.waterRegionOverrides,
    specialRegionOverrides: target.specialRegionOverrides,
  };
}

export function normalizeColorStateForRender(
  target,
  {
    sanitizeColorMap = (value) => value,
    sanitizeCountryColorMap = (value) => value,
  } = {},
) {
  if (!target || typeof target !== "object") {
    return null;
  }
  target.sovereignBaseColors = sanitizeCountryColorMap(target.sovereignBaseColors);
  target.visualOverrides = sanitizeColorMap(target.visualOverrides);
  sanitizeRegionOverrideColors(target, { sanitizeColorMap });
  target.colors = sanitizeColorMap(target.colors);
  return target;
}

function validatePaintTarget(target) {
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Paint state requires a state object");
  }
}

function validatePaintId(id) {
  if (id === "__proto__" || id === "constructor" || id === "prototype") {
    throw new TypeError("Invalid paint feature ID");
  }
}

function paintColor(value) {
  const color = normalizeHexColor(value);
  if (!color) throw new TypeError("Paint color must be a hexadecimal RGB color");
  return color;
}

function ensurePaintOverrides(target) {
  if (!target.visualOverrides || typeof target.visualOverrides !== "object" || Array.isArray(target.visualOverrides)) {
    target.visualOverrides = {};
  }
  return target.visualOverrides;
}

function setOverride(overrides, id, color) {
  if (color === null) delete overrides[id];
  else overrides[id] = color;
}

/** Apply one visual edit batch. Effects/history belong to the caller. */
export function applyFeaturePaintState(target, featureIds, value, { remove = false } = {}) {
  validatePaintTarget(target);
  if (!Array.isArray(featureIds)) throw new TypeError("Paint targets must be an array");
  const ids = new Set();
  for (const value of featureIds) {
    const id = String(value ?? "").trim();
    validatePaintId(id);
    if (id) ids.add(id);
  }
  if (!ids.size) return [];
  const color = remove ? null : paintColor(value);
  const overrides = ensurePaintOverrides(target);
  for (const id of ids) setOverride(overrides, id, color);
  return [...ids];
}

// Resolve overlapping batches before validating their final colors. Keep one
// index across the transaction, including mixed paint/erase operations.
export function applyFeaturePaintBatchesState(target, batches, { includeUnchangedId = null } = {}) {
  validatePaintTarget(target);
  const paints = new Map();
  for (const { ids, color } of batches) {
    for (const value of ids) {
      const id = String(value || "").trim();
      if (!id) continue;
      validatePaintId(id);
      paints.set(id, color);
    }
  }
  const before = {}, after = {}, featureIds = [];
  if (!paints.size) return { featureIds, changed: 0, before, after };

  const colors = new Map([[null, null]]);
  for (const value of paints.values()) {
    if (!colors.has(value)) colors.set(value, paintColor(value));
  }
  // All validation must finish before writing even the first parcel.
  const overrides = ensurePaintOverrides(target);
  let changed = 0;
  for (const [id, value] of paints) {
    featureIds.push(id);
    const color = colors.get(value);
    const old = Object.hasOwn(overrides, id) ? overrides[id] : null;
    if (old !== color) {
      changed++;
      setOverride(overrides, id, color);
    } else {
      if (color === null && Object.hasOwn(overrides, id)) delete overrides[id];
      if (id !== includeUnchangedId) continue;
    }
    before[id] = old;
    after[id] = color;
  }
  return { featureIds, changed, before, after };
}
