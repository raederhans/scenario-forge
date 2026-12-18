import { normalizeAtlantropaLayers } from "./scenario/tno_layers.js";
import { clamp } from "./value_normalization.js";
import { normalizeOperationLabelSize } from "./renderer/operation_graphic_geometry.js";
import { normalizeProjectCountriesPayload, serializeProjectCountries } from "./project_countries.js";
import { normalizeCountryProfileOverrides } from "./country_profiles.js";
import { normalizePoliticalOverrides, normalizePoliticalAlliances } from "./political_overrides.js";
import { normalizeCapitalOverrides, normalizeProjectCities } from "./capital_overrides.js";
import { buildDefaultFileStem } from "./file_name_policy.js";
import { normalizeHexColor } from "./color_hex_utils.js";
import { TNO_TAG_MIGRATION_VERSION } from "./country_code_aliases.js";
import { normalizePaintMode } from "./map_editing_policy.js";
import { normalizeRenderingStyleConfig } from "./renderer/display_quality_policy.js";
import { normalizeStrategicValuesStyle } from "./thematic/strategic_values_view_model.js";
import { normalizeThematicWgiStyle } from "./thematic/thematic_wgi_view_model.js";
import { normalizePopulationStyle } from "./thematic/population_spatial_view_model.js";
import { normalizeQuickFillScope } from "./quick_fill_hierarchy.js";
import { normalizeForces, normalizeDivisionSections } from "./divisions/model.js";
import { normalizePlanLinks } from "./divisions/plans.js";
// Project file manager (Phase 13)
import {
  state as runtimeState,
  normalizeAnnotationView,
  normalizeCityLayerStyleConfig,
  normalizeDayNightStyleConfig,
  normalizeLakeStyleConfig,
  normalizeMapSemanticMode,
  INTENSITY_FIELD_GRID,
  normalizeAppearancePresetsState,
  normalizeIntensityFieldsState,
  normalizeIntensityPoint,
  normalizePhysicalStyleConfig,
  normalizeReferenceImageState,
  normalizeRiversStyleConfig,
  normalizeTransportOverviewStyleConfig,
  normalizeTransportWorkbenchPointDeltas,
  normalizeUrbanStyleConfig,
  normalizeTransportWorkbenchUiState,
  normalizeExportWorkbenchUiState,
  normalizeTextureStyleConfig,
  serializeAppearancePresetsState,
  serializeIntensityFieldsState,
  updateIntensityFieldChannel,
} from "./state.js";
import { t } from "./i18n.js";
import { callRuntimeHook } from "./state/index.js";
import { migrateImportedProjectData } from "./sovereignty_manager.js";
import {
  getTransportOverviewLayerVisibilityFields as getTransportOverviewVisibilityFields,
} from "./state/appearance_preset_state.js";
import { clearDirty } from "./dirty_state.js";
import { projectEditor, routeHgoProject } from "./hgo_project_routing.js";
import { buildExportArtifactManifest } from "./export_artifact_package.js";
import { LegendManager } from "./legend_manager.js";
import {
  buildProjectPackagePayload,
  prepareProjectImportFile,
} from "./project_package_io.js";
import {
  normalizeSpecialZoneMembershipBrushModeState,
  normalizeSpecialZoneLayersState,
  resolveSpecialZoneTopologyFingerprint,
  serializeSpecialZoneLayersState,
} from "./special_zone_layers.js";
import { normalizeMapLabel } from "./state/strategic_overlay_state.js";
import { normalizeCountryLabelStyle, normalizeOpenOceanLayerVisibility } from "./state/ui_state.js";
import {
  captureUiVisibilityState,
  commitUiVisibilityState,
} from "./state/actions/ui_visibility_actions.js";

const LEGACY_BOUNDARY_VARIANT_ALIASES = {
  legacy_approx: "historical_reference",
};
const DEFAULT_ACTIVE_PALETTE_ID = "hoi4_vanilla";
const MAX_SAVED_RECENT_COLORS = 10;
const DEFAULT_OPERATION_GRAPHIC_KIND = "attack";
const DEFAULT_OPERATIONAL_LINE_KIND = "frontline";
const CLOSED_OPERATION_GRAPHIC_KINDS = new Set(["encirclement", "theater"]);
const UNIT_COUNTER_STATS_SOURCES = new Set(["preset", "random", "manual"]);

function showToast(message, options = {}) {
  callRuntimeHook(null, "showToastFn", message, options);
}

function notifyProjectImportObserver(observer, payload, phase) {
  try {
    const result = observer(payload);
    if (result && typeof result.catch === "function") {
      result.catch((error) => {
        console.error(`[project-import] ${phase} observer failed:`, error);
      });
    }
  } catch (error) {
    console.error(`[project-import] ${phase} observer failed:`, error);
  }
}

function resolveProjectImportObservers(observers = {}) {
  return {
    notifySuccess: typeof observers.onSuccess === "function" ? observers.onSuccess : () => {},
    notifyError: typeof observers.onError === "function" ? observers.onError : () => {},
  };
}

function showProjectImportFailure(error) {
  const tone = String(error?.toastTone || "error");
  const title = String(error?.toastTitle || t("Import failed", "ui"));
  const message = error?.code === "PROJECT_FEATURE_MIGRATION_REVIEW_REQUIRED"
    ? t("Some saved regions could not be matched safely. Open the project with its original map data.", "ui")
    : error?.userMessage || t("Invalid project file. Please select a valid map_project.json.", "ui");
  showToast(message, {
    title,
    tone,
    duration: 4200,
  });
}

function showProjectReadFailure(error) {
  showToast(t(error?.userMessage || "Unable to read the selected file.", "ui"), {
    title: t("Import failed", "ui"),
    tone: "error",
    duration: 4200,
  });
}

function migrateLegacyPhysicalIntensityField(intensityFields, legacyField) {
  if (!legacyField || typeof legacyField !== "object") return intensityFields;
  const legacyPoints = Array.isArray(legacyField.points) ? legacyField.points : [];
  if (!legacyPoints.length) return intensityFields;
  const normalizedFields = normalizeIntensityFieldsState(intensityFields);
  if (normalizedFields.channels.physicalAtlas?.points?.length) return normalizedFields;
  const migratedPoints = legacyPoints
    .map((point, index) => normalizeIntensityPoint({
      id: point?.id || `legacy-physical-${index + 1}`,
      lon: point?.lon,
      lat: point?.lat,
      strength: clamp(1 + (Number(point?.weight || 0) * 0.35), INTENSITY_FIELD_GRID.min, INTENSITY_FIELD_GRID.max),
      radiusDeg: clamp(Number(point?.radiusKm || 500) / 111, 0.25, 30),
      falloff: point?.falloff || "smooth",
    }, index))
    .filter(Boolean);
  if (!migratedPoints.length) return normalizedFields;
  return updateIntensityFieldChannel(normalizedFields, "physicalAtlas", (channel) => {
    channel.enabled = legacyField.enabled === undefined ? true : !!legacyField.enabled;
    channel.points = migratedPoints;
    channel.revision = Math.max(
      Math.max(0, Math.round(Number(channel.revision) || 0)),
      Math.max(0, Math.round(Number(legacyField.revision) || 0)),
    );
  });
}

function buildTransportOverviewLayerVisibility(appState) {
  const result = {};
  getTransportOverviewVisibilityFields().forEach((field) => {
    result[field] = !!appState[field];
  });
  return result;
}

function normalizeTransportOverviewLayerVisibility(layerVisibility) {
  commitUiVisibilityState(
    layerVisibility,
    Object.fromEntries(getTransportOverviewVisibilityFields().map((field) => [
      field,
      layerVisibility[field] === undefined ? false : !!layerVisibility[field],
    ])),
  );
}

function getProjectTransportOverview(config) {
  const overview = normalizeTransportOverviewStyleConfig(config);
  delete overview.activePackIdByFamily;
  return overview;
}

function normalizeProjectHexColor(value) {
  const candidate = String(value || "").trim();
  if (/^#(?:[0-9a-f]{6})$/i.test(candidate)) return candidate.toLowerCase();
  if (/^#(?:[0-9a-f]{3})$/i.test(candidate)) {
    return `#${candidate[1]}${candidate[1]}${candidate[2]}${candidate[2]}${candidate[3]}${candidate[3]}`.toLowerCase();
  }
  return "";
}

function normalizeStrategicKindToken(value, fallback) {
  const token = String(value || "").trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,48}$/.test(token) ? token : fallback;
}

function normalizeUnitCounterStatPercent(value, fallback) {
  const numeric = Number(value);
  return clamp(Number.isFinite(numeric) ? Math.round(numeric) : fallback, 0, 100);
}

function normalizeUnitCounterStatsPresetId(value) {
  const token = String(value || "").trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,48}$/.test(token) ? token : "regular";
}

function normalizeUnitCounterStatsSource(value) {
  const token = String(value || "").trim().toLowerCase();
  return UNIT_COUNTER_STATS_SOURCES.has(token) ? token : "preset";
}

function normalizeRecentColors(rawColors) {
  if (!Array.isArray(rawColors)) return [];
  const seen = new Set();
  return rawColors
    .map((value) => normalizeProjectHexColor(value))
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    })
    .slice(0, MAX_SAVED_RECENT_COLORS);
}

function normalizeInteractionGranularity(value) {
  return String(value || "").trim().toLowerCase() === "country" ? "country" : "subdivision";
}

function normalizeBatchFillScope(value) {
  return normalizeQuickFillScope(String(value || "").trim().toLowerCase());
}

function normalizeActivePaletteId(value) {
  const paletteId = String(value || "").trim();
  return paletteId || DEFAULT_ACTIVE_PALETTE_ID;
}

function normalizeBoundaryVariantSelectionMap(rawMap) {
  if (!rawMap || typeof rawMap !== "object") return {};
  return Object.fromEntries(
    Object.entries(rawMap)
      .map(([rawTag, rawVariantId]) => {
        const tag = String(rawTag || "").trim().toUpperCase();
        const variantId = String(rawVariantId || "").trim().toLowerCase();
        if (!tag) return null;
        return [tag, LEGACY_BOUNDARY_VARIANT_ALIASES[variantId] || variantId || "hoi4"];
      })
      .filter(Boolean)
  );
}

function normalizeScenarioImportAudit(
  rawAudit,
  {
    scenarioId = "",
    savedVersion = 1,
    currentVersion = 1,
    currentBaselineHash = "",
  } = {}
) {
  if (!rawAudit || typeof rawAudit !== "object") return null;
  // import audit 不是业务内容，而是“这个存档和当前 scenario baseline 是否还是同一条世界线”的对账单。
  // 字段不完整就直接丢弃，避免半旧半新的审计信息误导后续导入判断。
  const normalizedScenarioId = String(rawAudit.scenarioId || scenarioId || "").trim();
  const normalizedSavedVersion = Number(rawAudit.savedVersion || savedVersion || 1) || 1;
  const normalizedCurrentVersion = Number(rawAudit.currentVersion || currentVersion || normalizedSavedVersion || 1) || 1;
  const savedBaselineHash = String(rawAudit.savedBaselineHash || "").trim();
  const normalizedCurrentBaselineHash = String(rawAudit.currentBaselineHash || currentBaselineHash || "").trim();
  const acceptedAt = String(rawAudit.acceptedAt || "").trim();
  if (!normalizedScenarioId || !savedBaselineHash || !normalizedCurrentBaselineHash || !acceptedAt) {
    return null;
  }
  return {
    scenarioId: normalizedScenarioId,
    savedVersion: normalizedSavedVersion,
    currentVersion: normalizedCurrentVersion,
    savedBaselineHash,
    currentBaselineHash: normalizedCurrentBaselineHash,
    acceptedAt,
  };
}

function normalizeProjectCoordinatePair(value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  const lon = Number(value[0]);
  const lat = Number(value[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  return [clamp(lon, -180, 180), clamp(lat, -90, 90)];
}

function normalizeOperationGraphics(rawGraphics, { importing = false } = {}) {
  if (!Array.isArray(rawGraphics)) return [];
  return rawGraphics
    .map((entry, index) => {
      const raw = entry && typeof entry === "object" ? entry : {};
      const kind = normalizeStrategicKindToken(raw.kind, DEFAULT_OPERATION_GRAPHIC_KIND);
      const points = Array.isArray(raw.points)
        ? raw.points.map((point) => normalizeProjectCoordinatePair(point)).filter(Boolean)
        : [];
      if (points.length < (kind === "rally" ? 1 : CLOSED_OPERATION_GRAPHIC_KINDS.has(kind) ? 3 : 2)) return null;
      const labelSize = normalizeOperationLabelSize(raw.labelSize);
      const stroke = normalizeProjectHexColor(raw.stroke) || null;
      return {
        id: String(raw.id || `opg_${index + 1}`).trim() || `opg_${index + 1}`,
        kind,
        ...(raw.forcePlan ? { forcePlan: raw.forcePlan } : {}),
        label: String(raw.label || "").trim(),
        ...(labelSize !== 9 ? { labelSize } : {}),
        ...(importing || raw.flipped === true ? { flipped: raw.flipped === true } : {}),
        ...(raw.labelOnPath === true ? { labelOnPath: true } : {}),
        points,
        stylePreset: normalizeStrategicKindToken(raw.stylePreset, kind),
        stroke,
        width: clamp(Number.isFinite(Number(raw.width)) ? Number(raw.width) : 0, 0, 16),
        opacity: clamp(Number.isFinite(Number(raw.opacity)) ? Number(raw.opacity) : 1, 0, 1),
      };
    })
    .filter(Boolean);
}

function normalizeOperationalLines(rawLines, { importing = false } = {}) {
  if (!Array.isArray(rawLines)) return [];
  return rawLines
    .map((entry, index) => {
      const raw = entry && typeof entry === "object" ? entry : {};
      const kind = normalizeStrategicKindToken(raw.kind, DEFAULT_OPERATIONAL_LINE_KIND);
      const points = Array.isArray(raw.points)
        ? raw.points.map((point) => normalizeProjectCoordinatePair(point)).filter(Boolean)
        : [];
      if (points.length < 2) return null;
      const labelSize = normalizeOperationLabelSize(raw.labelSize);
      const stroke = normalizeProjectHexColor(raw.stroke) || null;
      const attachedCounterIds = Array.isArray(raw.attachedCounterIds)
        ? raw.attachedCounterIds.map((value) => String(value || "").trim()).filter(Boolean)
        : [];
      const borderTags = Array.isArray(raw.borderTags) && raw.borderTags.length === 2
        && raw.borderTags.every(tag => typeof tag === "string" && tag.length > 0 && tag.length <= 48)
        ? raw.borderTags.map(tag => tag.trim().toUpperCase()) : null;
      const paths = Array.isArray(raw.additionalPaths) ? raw.additionalPaths : [];
      const metadata = Array.isArray(raw.divisionSections)
        ? normalizeDivisionSections(raw.divisionSections, 1 + paths.length) : null;
      const additionalPaths = [];
      const divisionSections = metadata ? [metadata[0]] : [];
      paths.forEach((path, i) => {
        if (!Array.isArray(path)) return;
        const normalized = path.map(point => normalizeProjectCoordinatePair(point)).filter(Boolean);
        if (normalized.length < 2) return;
        additionalPaths.push(normalized);
        if (metadata) divisionSections.push(metadata[i + 1]);
      });
      // operational line 这里只保留可序列化的挂接关系；
      // 真正的 counter 布局恢复留给运行时按 lineId 重新连线，避免项目文件里混入 UI 临时状态。
      return {
        id: String(raw.id || `opl_${index + 1}`).trim() || `opl_${index + 1}`,
        kind,
        label: String(raw.label || "").trim(),
        ...(labelSize !== 9 ? { labelSize } : {}),
        ...(importing || raw.flipped === true ? { flipped: raw.flipped === true } : {}),
        ...(raw.labelOnPath === true ? { labelOnPath: true } : {}),
        points,
        stylePreset: normalizeStrategicKindToken(raw.stylePreset, kind),
        stroke,
        width: clamp(Number.isFinite(Number(raw.width)) ? Number(raw.width) : 0, 0, 16),
        opacity: clamp(Number.isFinite(Number(raw.opacity)) ? Number(raw.opacity) : 1, 0, 1),
        attachedCounterIds,
        ...(borderTags ? { borderTags } : {}),
        ...(additionalPaths.length ? { additionalPaths } : {}),
        ...(metadata ? { divisionSections } : {}),
      };
    })
    .filter(Boolean);
}

function normalizeUnitCounterNationSource(value) {
  const source = String(value || "").trim().toLowerCase();
  return ["display", "controller", "owner", "active", "manual"].includes(source) ? source : "display";
}

const UNIT_COUNTER_MILSTD_SIDC_PATTERN = /^[A-Z0-9*-]{10,40}$/;
const UNIT_COUNTER_MILSTD_SIDC_ALIASES = new Set([
  "INF",
  "ARMORED",
  "ARM",
  "HQ",
  "ART",
]);

function normalizeImportedUnitCounterSidc(value, renderer = "game") {
  const token = String(value || "").trim().toUpperCase();
  if (renderer !== "milstd") return token;
  if (UNIT_COUNTER_MILSTD_SIDC_ALIASES.has(token)) return token;
  return UNIT_COUNTER_MILSTD_SIDC_PATTERN.test(token) ? token : "";
}

function normalizeMapLabels(rawLabels, { migrateLegacy = false } = {}) {
  if (!Array.isArray(rawLabels)) return [];
  const labels = [];
  const ids = new Set(rawLabels.map(label => label?.id));
  const used = new Set();
  let counter = 1;
  for (const raw of rawLabels) {
    const label = normalizeMapLabel(raw, raw?.id);
    if (!label) continue;
    if (migrateLegacy && label.countryCode && label.text && !Object.hasOwn(raw, "replaceCountryName")) {
      label.replaceCountryName = true;
    }
    if (typeof label.id !== "string" || !/^map_label_[1-9]\d*$/.test(label.id) || used.has(label.id)) {
      while (ids.has(`map_label_${counter}`)) counter++;
      label.id = `map_label_${counter++}`;
    }
    used.add(label.id);
    labels.push(label);
  }
  return labels;
}

function normalizeUnitCounters(rawCounters) {
  if (!Array.isArray(rawCounters)) return [];
  return rawCounters
    .map((entry, index) => {
      const raw = entry && typeof entry === "object" ? entry : {};
      const anchorSource = raw.anchor && typeof raw.anchor === "object" ? raw.anchor : {};
      const lon = Number(anchorSource.lon);
      const lat = Number(anchorSource.lat);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      const renderer = String(raw.renderer || "game").trim().toLowerCase() === "milstd" ? "milstd" : "game";
      const size = String(raw.size || "medium").trim().toLowerCase();
      const sidc = normalizeImportedUnitCounterSidc(raw.sidc || raw.symbolCode || raw.templateId || "", renderer);
      const presetId = String(raw.presetId || raw.templateId || "").trim().toLowerCase();
      const nationTag = String(raw.nationTag || raw.countryTag || raw.ownerTag || "").trim().toUpperCase();
      const layoutAnchorSource = raw.layoutAnchor && typeof raw.layoutAnchor === "object" ? raw.layoutAnchor : {};
      const attachmentSource = raw.attachment && typeof raw.attachment === "object" ? raw.attachment : {};
      const layoutAnchorSlot = Number.isInteger(Number(layoutAnchorSource.slotIndex))
        ? Math.max(0, Math.round(Number(layoutAnchorSource.slotIndex)))
        : null;
      const attachmentLineId = String(
        attachmentSource.lineId
        || attachmentSource.operationalLineId
        || attachmentSource.targetId
        || ""
      ).trim();
      const attachmentKind = String(attachmentSource.kind || "").trim().toLowerCase() || (attachmentLineId ? "operational-line" : "");
      // 项目导入时把 anchor、layoutAnchor、attachment 分开归一：
      // anchor 解决地理落点，layoutAnchor 解决同地块排布，attachment 解决与线条的从属关系，
      // 后续 renderer/sidebar 才能按各自职责恢复这些联系。
      return {
        id: String(raw.id || `unit_${index + 1}`).trim() || `unit_${index + 1}`,
        renderer,
        sidc,
        symbolCode: sidc,
        label: String(raw.label || "").trim(),
        nationTag,
        nationSource: normalizeUnitCounterNationSource(raw.nationSource),
        presetId,
        unitType: String(raw.unitType || presetId || "").trim(),
        iconId: String(raw.iconId || "").trim().toLowerCase(),
        echelon: String(raw.echelon || "").trim(),
        subLabel: String(raw.subLabel || "").trim(),
        strengthText: String(raw.strengthText || "").trim(),
        baseFillColor: normalizeProjectHexColor(raw.baseFillColor),
        organizationPct: normalizeUnitCounterStatPercent(raw.organizationPct, 78),
        equipmentPct: normalizeUnitCounterStatPercent(raw.equipmentPct, 74),
        statsPresetId: normalizeUnitCounterStatsPresetId(raw.statsPresetId),
        statsSource: normalizeUnitCounterStatsSource(raw.statsSource),
        size: ["small", "medium", "large"].includes(size) ? size : "medium",
        facing: clamp(Number.isFinite(Number(raw.facing)) ? Number(raw.facing) : 0, -180, 180),
        zIndex: Math.round(Number.isFinite(Number(raw.zIndex)) ? Number(raw.zIndex) : index),
        anchor: {
          lon: clamp(lon, -180, 180),
          lat: clamp(lat, -90, 90),
          featureId: String(anchorSource.featureId || "").trim(),
        },
        layoutAnchor: {
          kind: String(layoutAnchorSource.kind || (attachmentLineId ? "attachment" : "feature")).trim().toLowerCase() || "feature",
          key: String(layoutAnchorSource.key || anchorSource.featureId || "").trim(),
          slotIndex: layoutAnchorSlot,
        },
        attachment: attachmentLineId
          ? {
            kind: attachmentKind,
            lineId: attachmentLineId,
          }
          : null,
      };
    })
    .filter(Boolean);
}

function convertLegacyRiverPaint(data) {
  const { pack, overrides = {} } = data.riverPaint;
  const colors = new Map(Object.entries(overrides).map(([id, value]) => [id, normalizeHexColor(value)]));
  const converted = [];
  for (const { parentId, cells } of pack?.parents || []) {
    const color = colors.get(cells[0]?.id);
    if (!color || !cells.every(cell => colors.get(cell.id) === color)) continue;
    converted.push([parentId, color]);
    for (const cell of cells) colors.delete(cell.id);
  }
  data.visualOverrides = { ...data.visualOverrides, ...Object.fromEntries(converted) };
  data.ignoredPaintEntries = colors.size;
  delete data.riverPaint;
}

class FileManager {
  // The camera, legend, layer controls and workbench settings can change
  // without a dirty edit. Share their wire representation with autosave
  // without serializing geometry, undo history or runtime-only bake caches.
  static captureProjectUiState(appState) {
    const openOceanLayerVisibility = normalizeOpenOceanLayerVisibility(appState);
    const layerVisibility = captureUiVisibilityState({
      showWaterRegions: appState.showWaterRegions === undefined ? true : !!appState.showWaterRegions,
      showOpenOceanRegions: openOceanLayerVisibility.showOpenOceanRegions,
      allowOpenOceanSelect: openOceanLayerVisibility.allowOpenOceanSelect,
      allowOpenOceanPaint: openOceanLayerVisibility.allowOpenOceanPaint,
      showScenarioSpecialRegions:
        appState.showScenarioSpecialRegions === undefined ? true : !!appState.showScenarioSpecialRegions,
      showScenarioAtlantropa:
        appState.showScenarioAtlantropa === undefined ? true : !!appState.showScenarioAtlantropa,
      showScenarioReliefOverlays:
        appState.showScenarioReliefOverlays === undefined ? true : !!appState.showScenarioReliefOverlays,
      showEraRailways:
        appState.showEraRailways === undefined ? true : !!appState.showEraRailways,
      showCityPoints: appState.showCityPoints === undefined ? true : !!appState.showCityPoints,
      showModernPlaceNames: !!appState.showModernPlaceNames,
      showStrategicResourceMarkers: !!appState.showStrategicResourceMarkers,
      strategicChoroplethMetric: String(appState.strategicChoroplethMetric || ""),
      showUrban: !!appState.showUrban,
      showPhysical: !!appState.showPhysical,
      showRivers: !!appState.showRivers,
      showTransport: appState.showTransport === undefined ? true : !!appState.showTransport,
      ...buildTransportOverviewLayerVisibility(appState),
      showSpecialZones: !!appState.showSpecialZones,
    });
    if (appState.activeScenarioId === "tno_1962") {
      layerVisibility.atlantropaLayers = normalizeAtlantropaLayers(appState.atlantropaLayers);
    }
    return {
      viewState: appState === runtimeState ? callRuntimeHook(appState, "captureProjectViewFn") ?? null : appState.viewState ?? null,
      annotationView: normalizeAnnotationView(appState.annotationView),
      legendConfig: LegendManager.normalizeConfig(appState.legendConfig),
      legendControl: LegendManager.normalizeControl(appState.legendControl),
      transportWorkbenchUi: normalizeTransportWorkbenchUiState(appState.transportWorkbenchUi),
      exportWorkbenchUi: normalizeExportWorkbenchUiState(appState.exportWorkbenchUi),
      layerVisibility,
    };
  }

  static buildProjectPayload(appState, { uiState } = {}) {
    if (!appState) return null;
    const timestamp = Date.now();
    const ui = uiState ?? FileManager.captureProjectUiState(appState);
    const operationalLines = normalizeOperationalLines(appState.operationalLines);
    const forces = normalizeForces({ divisions: appState.divisions, headquarters: appState.headquarters, operationalLines });
    // export 的职责是把当前 runtimeState 收敛成稳定 schema。
    // 这里宁可集中做一次 normalize，也不要让读取方承担多套历史字段和 UI 派生状态。
    const payload = {
      schemaVersion: 22,
      projectName: appState.projectName || "",
      viewState: ui.viewState,
      sovereignBaseColors: appState.sovereignBaseColors || {},
      visualOverrides: appState.visualOverrides || {},
      waterRegionOverrides: appState.waterRegionOverrides || {},
      specialZoneLayers: serializeSpecialZoneLayersState(appState.specialZoneLayers, {
        topologyFingerprint: resolveSpecialZoneTopologyFingerprint(appState),
      }),
      mapSemanticMode: normalizeMapSemanticMode(appState.mapSemanticMode),
      paintMode: normalizePaintMode(appState.paintMode),
      interactionGranularity: normalizeInteractionGranularity(appState.interactionGranularity),
      onlyUnpainted: appState.onlyUnpainted === true,
      batchFillScope: normalizeBatchFillScope(appState.batchFillScope),
      activeSovereignCode: appState.activeSovereignCode || "",
      activePaletteId: normalizeActivePaletteId(appState.activePaletteId),
      dynamicBordersDirty: !!appState.dynamicBordersDirty,
      dynamicBordersDirtyReason: appState.dynamicBordersDirtyReason || "",
      specialZoneMembershipBrushMode: normalizeSpecialZoneMembershipBrushModeState(appState.specialZoneMembershipBrushMode),
      specialZones: appState.specialZones || {},
      parentBordersVisible: appState.parentBordersVisible !== false,
      parentBorderEnabledByCountry: appState.parentBorderEnabledByCountry || {},
      // manualSpecialZones 只作为旧项目 schema 的占位兼容字段继续导出；
      // 真实可编辑数据已经全部收口到 specialZoneLayers，避免两套 special zone 真相源并存。
      manualSpecialZones: { type: "FeatureCollection", features: [] },
      annotationView: ui.annotationView,
      operationalLines,
      operationGraphics: normalizePlanLinks(normalizeOperationGraphics(appState.operationGraphics), { ...forces, operationalLines }),
      mapLabels: normalizeMapLabels(appState.mapLabels),
      unitCounters: normalizeUnitCounters(appState.unitCounters),
      ...forces,
      intensityFields: serializeIntensityFieldsState(appState.intensityFields),
      appearancePresets: serializeAppearancePresetsState(appState.appearancePresets),
      customPresets: appState.customPresets || {},
      referenceImageState: normalizeReferenceImageState(appState.referenceImageState),
      recentColors: normalizeRecentColors(appState.recentColors),
      legendLabels: LegendManager.normalizeLabels(appState.legendLabels),
      countryNameOverrides: appState.countryNameOverrides || {},
      cityNameOverrides: appState.cityNameOverrides || {},
      ...(appState.activeScenarioId ? { projectCountries: serializeProjectCountries(appState) } : {}),
      capitalOverrides: appState.capitalOverrides || {},
      countryProfileOverrides: appState.countryProfileOverrides || {},
      politicalOverrides: appState.politicalOverrides || {},
      politicalAlliances: appState.politicalAlliances || {},
      projectCities: appState.projectCities || [],
      legendConfig: ui.legendConfig,
      legendControl: ui.legendControl,
      layerVisibility: ui.layerVisibility,
      styleConfig: {
        rendering: normalizeRenderingStyleConfig(appState.styleConfig?.rendering),
        internalBorders: appState.styleConfig?.internalBorders || null,
        empireBorders: appState.styleConfig?.empireBorders || null,
        coastlines: appState.styleConfig?.coastlines || null,
        parentBorders: appState.styleConfig?.parentBorders || null,
        ocean: appState.styleConfig?.ocean || null,
        lakes: normalizeLakeStyleConfig(appState.styleConfig?.lakes),
        cityPoints: normalizeCityLayerStyleConfig(appState.styleConfig?.cityPoints),
        countryLabels: normalizeCountryLabelStyle(appState.styleConfig?.countryLabels),
        strategicValues: normalizeStrategicValuesStyle(appState.styleConfig?.strategicValues),
        thematic: normalizeThematicWgiStyle(appState.styleConfig?.thematic, appState.activeScenarioId),
        population: normalizePopulationStyle(appState.styleConfig?.population),
        urban: normalizeUrbanStyleConfig(appState.styleConfig?.urban),
        physical: normalizePhysicalStyleConfig(appState.styleConfig?.physical),
        transportOverview: getProjectTransportOverview(appState.styleConfig?.transportOverview),
        rivers: normalizeRiversStyleConfig(appState.styleConfig?.rivers),
        texture: normalizeTextureStyleConfig(appState.styleConfig?.texture),
        dayNight: normalizeDayNightStyleConfig(appState.styleConfig?.dayNight),
      },
      transportWorkbenchPointDeltas: normalizeTransportWorkbenchPointDeltas(appState.transportWorkbenchPointDeltas),
      transportWorkbenchUi: ui.transportWorkbenchUi,
      // workbench 当前选中的 pack 只是预览态；项目文件只持久化真正已经 Apply 到主图的 overlay 身份。
      exportWorkbenchUi: ui.exportWorkbenchUi,
      scenario: appState.activeScenarioId
        ? {
          id: appState.activeScenarioId,
          version: appState.activeScenarioManifest?.version || 1,
          ...(appState.activeScenarioId === "tno_1962" ? { tagMigrationVersion: TNO_TAG_MIGRATION_VERSION } : {}),
          baselineHash: appState.scenarioBaselineHash || "",
          importAudit: normalizeScenarioImportAudit(appState.scenarioImportAudit, {
            scenarioId: appState.activeScenarioId,
            savedVersion: appState.activeScenarioManifest?.version || 1,
            currentVersion: appState.activeScenarioManifest?.version || 1,
            currentBaselineHash: appState.scenarioBaselineHash || "",
          }),
        }
        : null,
      releasableBoundaryVariantByTag: normalizeBoundaryVariantSelectionMap(appState.releasableBoundaryVariantByTag),
      timestamp,
    };
    payload.exportHandoff = buildExportArtifactManifest({
      artifactKind: "project-json",
      generatedAt: new Date(timestamp).toISOString(),
      scenario: payload.scenario,
      project: {
        schemaVersion: payload.schemaVersion,
        timestamp: payload.timestamp,
      },
      exportUi: payload.exportWorkbenchUi,
      files: [{
        path: "map_project.json",
        role: "editable-project",
        mime: "application/json",
      }],
    });
    return payload;
  }

  static async writeBlobDownload(blob, filename, { destination = "picker", pickerTypes = [], currentHandle } = {}) {
    const usePicker = String(destination || "picker").trim().toLowerCase() === "picker"
      && typeof globalThis.showSaveFilePicker === "function" && typeof blob?.stream === "function";
    if (currentHandle || usePicker) {
      try {
        const pickerOptions = { suggestedName: filename };
        if (Array.isArray(pickerTypes) && pickerTypes.length) {
          pickerOptions.types = pickerTypes;
          pickerOptions.excludeAcceptAllOption = true;
        }
        const handle = currentHandle || await globalThis.showSaveFilePicker(pickerOptions);
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return handle;
      } catch (error) {
        if (error?.name === "AbortError") return false;
        if (currentHandle) throw error;
        throw new Error(t("Unable to save the project file. Check the destination and write permission.", "ui"), { cause: error });
      }
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
    return true;
  }

  static async buildProjectDownloadPayload(payload, { format = "json", packageContents = "recommended" } = {}, projectFileStem = "") {
    const normalizedFormat = String(format || "json").trim().toLowerCase();
    const suffix = normalizedFormat === "zip" ? ".zip" : ".json";
    const filename = buildDefaultFileStem({
      projectName: payload.projectName, projectFileStem, activeScenarioId: payload.scenario?.id,
    }, new Date(payload.timestamp ?? Date.now()), suffix) + suffix;
    if (normalizedFormat === "zip") {
      const projectPackage = await buildProjectPackagePayload(payload, {
        contentPreset: packageContents,
      });
      return {
        ...projectPackage,
        filename,
        label: "Project ZIP package downloaded.",
      };
    }
    const data = JSON.stringify(payload, null, 2);
    return {
      blob: new Blob([data], { type: "application/json" }),
      filename,
      pickerTypes: [{
        description: "Editable project JSON",
        accept: {
          "application/json": [".json"],
        },
      }],
      label: "Project file downloaded.",
    };
  }

  static async exportProject(appState, options = {}) {
    const savedRevision = Number(appState?.dirtyRevision || 0);
    const payload = FileManager.buildProjectPayload(appState);
    if (!payload) return;

    const documentBinding = appState.projectFileBinding;
    const currentHandle = options.saveAs ? null : documentBinding?.handle;
    const format = currentHandle ? (/\.zip$/i.test(currentHandle.name) ? "zip" : "json") : options.format;
    const download = await FileManager.buildProjectDownloadPayload(payload, { ...options, format }, appState.projectFileStem);
    const write = (handle, destination) => FileManager.writeBlobDownload(download.blob, download.filename, {
      destination,
      currentHandle: handle,
      pickerTypes: download.pickerTypes,
    });
    let wroteFile;
    try {
      wroteFile = await write(currentHandle, options.saveAs ? "picker" : options.destination);
    } catch (error) {
      if (!currentHandle) throw error;
      documentBinding.handle = null;
      wroteFile = await write(null, "picker");
    }
    if (!wroteFile) return false;
    const sameDocument = appState.projectFileBinding === documentBinding;
    if (wroteFile.name && sameDocument) {
      appState.projectFileBinding = { handle: wroteFile };
      appState.projectFileStem = wroteFile.name.replace(/\.[^.]*$/, "");
    }
    showToast(wroteFile.name ? t("Saved to {file}", "ui", { file: wroteFile.name }) : t(download.label, "ui"), {
      title: t("Project saved", "ui"),
      tone: "success",
    });
    // A completed write only saves the revision captured before async packaging
    // and file I/O. Exporting a detached snapshot cannot save the active project.
    if (appState === runtimeState && sameDocument && Number(runtimeState.dirtyRevision || 0) === savedRevision) {
      clearDirty("project-export");
    }
    return true;
  }

  static normalizeImportedProjectData(rawData) {
    if (!rawData || typeof rawData !== "object") {
      throw new Error("Invalid project file");
    }
    let data = migrateImportedProjectData(rawData);
    const view = data.viewState;
    data.viewState = Array.isArray(view?.center) && view.center.length === 2 && view.center.every(Number.isFinite)
      && Number.isFinite(view.k) && view.k > 0 ? { center: [...view.center], k: view.k } : null;
    data.projectName = typeof data.projectName === "string" ? data.projectName : "";
    delete data.ignoredPaintEntries;
    if (data.riverPaint) convertLegacyRiverPaint(data);

    // import 是旧 schema、缺省字段和 UI/场景派生状态重新归一化的唯一入口。
    // 回调拿到的必须已经是可直接进入运行时的稳定形态，避免把兼容判断分散到各个调用点。
    if (!data.waterRegionOverrides || typeof data.waterRegionOverrides !== "object") {
      data.waterRegionOverrides = {};
    }
    // special zone 的历史项目文件曾分散在 manualSpecialZones / specialRegionOverrides / specialZoneLayers。
    // 导入时仅恢复 canonical `specialZoneLayers`，旧字段由 normalizer 诊断并丢弃。
    data.specialZoneLayers = normalizeSpecialZoneLayersState({
      ...(data.specialZoneLayers && typeof data.specialZoneLayers === "object" ? data.specialZoneLayers : {}),
      manualSpecialZones: data.manualSpecialZones,
      specialRegionOverrides: data.specialRegionOverrides,
    }, {
      defaultSource: "project",
      topologyFingerprint: String(data.scenario?.baselineHash || "").trim(),
    });
    data.specialRegionOverrides = {};
    delete data.scenarioControllersByFeatureId;
    data.mapSemanticMode = normalizeMapSemanticMode(data.mapSemanticMode);
    data.interactionGranularity = normalizeInteractionGranularity(data.interactionGranularity);
    data.onlyUnpainted = data.onlyUnpainted === true;
    data.batchFillScope = normalizeBatchFillScope(data.batchFillScope);
    data.activePaletteId = normalizeActivePaletteId(data.activePaletteId);
    data.dynamicBordersDirty = !!data.dynamicBordersDirty;
    data.dynamicBordersDirtyReason = String(data.dynamicBordersDirtyReason || "");
    data.specialZoneMembershipBrushMode = normalizeSpecialZoneMembershipBrushModeState(data.specialZoneMembershipBrushMode);
    if (!data.customPresets || typeof data.customPresets !== "object") {
      data.customPresets = {};
    }
    data.referenceImageState = normalizeReferenceImageState(data.referenceImageState);
    data.recentColors = normalizeRecentColors(data.recentColors);
    data.legendLabels = LegendManager.normalizeLabels(data.legendLabels);
    data.countryNameOverrides ??= {};
    data.cityNameOverrides ??= {};
    data.projectCountries = normalizeProjectCountriesPayload(data.projectCountries);
    data.countryProfileOverrides = normalizeCountryProfileOverrides(data.countryProfileOverrides);
    data.politicalOverrides = normalizePoliticalOverrides(data.politicalOverrides);
    data.politicalAlliances = normalizePoliticalAlliances(data.politicalAlliances);
    data.capitalOverrides = normalizeCapitalOverrides(data.capitalOverrides);
    data.projectCities = normalizeProjectCities(data.projectCities);
    data.legendConfig = LegendManager.normalizeConfig(data.legendConfig);
    data.legendControl = LegendManager.normalizeControl(data.legendControl);
    data.parentBordersVisible = data.parentBordersVisible !== false;
    if (!data.parentBorderEnabledByCountry || typeof data.parentBorderEnabledByCountry !== "object") {
      data.parentBorderEnabledByCountry = {};
    }
    if (!data.styleConfig || typeof data.styleConfig !== "object") {
      data.styleConfig = {};
    }
    if (!data.styleConfig.internalBorders || typeof data.styleConfig.internalBorders !== "object") {
      data.styleConfig.internalBorders = null;
    }
    if (!data.styleConfig.empireBorders || typeof data.styleConfig.empireBorders !== "object") {
      data.styleConfig.empireBorders = null;
    }
    if (!data.styleConfig.coastlines || typeof data.styleConfig.coastlines !== "object") {
      data.styleConfig.coastlines = null;
    }
    if (!data.styleConfig.parentBorders || typeof data.styleConfig.parentBorders !== "object") {
      data.styleConfig.parentBorders = null;
    }
    if (!data.styleConfig.ocean || typeof data.styleConfig.ocean !== "object") {
      data.styleConfig.ocean = null;
    }
    data.styleConfig.rendering = normalizeRenderingStyleConfig(data.styleConfig.rendering);
    data.styleConfig.lakes = normalizeLakeStyleConfig(data.styleConfig.lakes);
    data.styleConfig.cityPoints = normalizeCityLayerStyleConfig(data.styleConfig.cityPoints);
    data.styleConfig.strategicValues = normalizeStrategicValuesStyle(data.styleConfig.strategicValues);
    data.styleConfig.thematic = normalizeThematicWgiStyle(data.styleConfig.thematic, data.scenario?.id);
    data.styleConfig.population = normalizePopulationStyle(data.styleConfig.population);
    data.styleConfig.urban = normalizeUrbanStyleConfig(data.styleConfig.urban);
    data.styleConfig.physical = normalizePhysicalStyleConfig(data.styleConfig.physical);
    data.intensityFields = migrateLegacyPhysicalIntensityField(
      normalizeIntensityFieldsState(data.intensityFields),
      data.physicalIntensityField,
    );
    delete data.physicalIntensityField;
    data.appearancePresets = normalizeAppearancePresetsState(data.appearancePresets);
    data.styleConfig.transportOverview = getProjectTransportOverview(data.styleConfig.transportOverview);
    data.styleConfig.rivers = normalizeRiversStyleConfig(data.styleConfig.rivers);
    if (data.styleConfig.specialZones && typeof data.styleConfig.specialZones === "object") {
      console.info("[project-import] Legacy styleConfig.specialZones ignored; specialZoneLayers is the canonical model.");
    }
    data.styleConfig.specialZones = null;
    data.styleConfig.texture = normalizeTextureStyleConfig(data.styleConfig.texture);
    data.styleConfig.dayNight = normalizeDayNightStyleConfig(data.styleConfig.dayNight);
    data.transportWorkbenchUi = normalizeTransportWorkbenchUiState(data.transportWorkbenchUi);
    data.transportWorkbenchPointDeltas = normalizeTransportWorkbenchPointDeltas(data.transportWorkbenchPointDeltas);
    // 导入后只恢复主图已应用 overlay 的 family->pack 映射；
    // 具体 collection 仍由运行时按 manifest/source gate 重新加载。
    delete data.transportCountryOverlayState;
    data.exportWorkbenchUi = normalizeExportWorkbenchUiState(data.exportWorkbenchUi);
    data.manualSpecialZones = { type: "FeatureCollection", features: [] };
    data.annotationView = normalizeAnnotationView(data.annotationView);
    data.operationalLines = normalizeOperationalLines(data.operationalLines, { importing: true });
    data.operationGraphics = normalizeOperationGraphics(data.operationGraphics, { importing: true });
    data.mapLabels = normalizeMapLabels(data.mapLabels, { migrateLegacy: true });
    data.unitCounters = normalizeUnitCounters(data.unitCounters);
    Object.assign(data, normalizeForces(data));
    data.operationGraphics = normalizePlanLinks(data.operationGraphics, data);
    delete data.divisionEditor;
    if (!data.layerVisibility || typeof data.layerVisibility !== "object") {
      data.layerVisibility = {};
    }
    // `scenario` 是项目文件和当前场景资产之间的桥。
    // 这里只保留可稳定序列化的识别信息，把运行时派生态留给后续 scenario apply 重新建立。
    if (!data.scenario || typeof data.scenario !== "object") {
      data.scenario = null;
    } else {
      data.scenario = {
        id: String(data.scenario.id || "").trim(),
        version: Number(data.scenario.version || 1) || 1,
        ...(data.scenario.id === "tno_1962"
          ? { tagMigrationVersion: data.scenario.tagMigrationVersion } : {}),
        baselineHash: String(data.scenario.baselineHash || "").trim(),
        viewMode: String(data.scenario.viewMode || "ownership").trim().toLowerCase() === "frontline"
          ? "frontline"
          : "ownership",
        importAudit: normalizeScenarioImportAudit(data.scenario.importAudit, {
          scenarioId: data.scenario.id,
          savedVersion: data.scenario.version,
          currentVersion: data.scenario.version,
          currentBaselineHash: data.scenario.baselineHash,
        }),
      };
      if (!data.scenario.id) {
        data.scenario = null;
      }
    }
    data.exportHandoff = data.exportHandoff && typeof data.exportHandoff === "object"
      ? buildExportArtifactManifest({
        artifactKind: data.exportHandoff.artifactKind || "project-json",
        generatedAt: data.exportHandoff.generatedAt || new Date().toISOString(),
        scenario: data.scenario,
        project: data.exportHandoff.project && typeof data.exportHandoff.project === "object"
          ? {
            schemaVersion: Number(data.exportHandoff.project.schemaVersion || data.schemaVersion || 21) || 21,
            timestamp: Number(data.exportHandoff.project.timestamp || data.timestamp || 0) || 0,
          }
          : {
            schemaVersion: Number(data.schemaVersion || 21) || 21,
            timestamp: Number(data.timestamp || 0) || 0,
          },
        exportUi: data.exportWorkbenchUi,
        files: Array.isArray(data.exportHandoff.files) ? data.exportHandoff.files : [],
      })
      : null;
    data.releasableBoundaryVariantByTag = normalizeBoundaryVariantSelectionMap(data.releasableBoundaryVariantByTag);
    if (!data.transportWorkbenchUi || typeof data.transportWorkbenchUi !== "object") {
      data.transportWorkbenchUi = null;
    }
    if (!data.exportWorkbenchUi || typeof data.exportWorkbenchUi !== "object") {
      data.exportWorkbenchUi = null;
    }
    const openOceanVisibility = normalizeOpenOceanLayerVisibility(data.layerVisibility);
    commitUiVisibilityState(data.layerVisibility, {
      showWaterRegions:
        data.layerVisibility.showWaterRegions === undefined ? true : !!data.layerVisibility.showWaterRegions,
      ...openOceanVisibility,
      showScenarioSpecialRegions:
        data.layerVisibility.showScenarioSpecialRegions === undefined
          ? true
          : !!data.layerVisibility.showScenarioSpecialRegions,
      showScenarioAtlantropa:
        data.layerVisibility.showScenarioAtlantropa === undefined
          ? true
          : !!data.layerVisibility.showScenarioAtlantropa,
      showScenarioReliefOverlays:
        data.layerVisibility.showScenarioReliefOverlays === undefined
          ? true
          : !!data.layerVisibility.showScenarioReliefOverlays,
      showEraRailways:
        data.layerVisibility.showEraRailways === undefined
          ? true
          : !!data.layerVisibility.showEraRailways,
      showCityPoints:
        data.layerVisibility.showCityPoints === undefined ? true : !!data.layerVisibility.showCityPoints,
      showModernPlaceNames: !!data.layerVisibility.showModernPlaceNames,
      showStrategicResourceMarkers:
        data.layerVisibility.showStrategicResourceMarkers === undefined
          ? false
          : !!data.layerVisibility.showStrategicResourceMarkers,
      strategicChoroplethMetric: String(data.layerVisibility.strategicChoroplethMetric || ""),
      showUrban: data.layerVisibility.showUrban === undefined ? true : !!data.layerVisibility.showUrban,
      showPhysical:
        data.layerVisibility.showPhysical === undefined ? true : !!data.layerVisibility.showPhysical,
      showRivers: data.layerVisibility.showRivers === undefined ? true : !!data.layerVisibility.showRivers,
      showTransport:
        data.layerVisibility.showTransport === undefined ? true : !!data.layerVisibility.showTransport,
      showSpecialZones:
        data.layerVisibility.showSpecialZones === undefined ? false : !!data.layerVisibility.showSpecialZones,
    });
    normalizeTransportOverviewLayerVisibility(data.layerVisibility);
    return data;
  }

  static async importProjectText(text, callback, observers = {}, options = {}) {
    let payload;
    try {
      payload = JSON.parse(String(text || ""));
    } catch (error) {
      console.error("Failed to import project:", error);
      showProjectImportFailure(error);
      notifyProjectImportObserver(resolveProjectImportObservers(observers).notifyError, error, "error");
      return false;
    }
    return FileManager.importProjectData(payload, callback, observers, options);
  }

  static async importProjectData(payload, callback, observers = {}, options = {}) {
    const { notifySuccess, notifyError } = resolveProjectImportObservers(observers);
    try {
      if (projectEditor(payload) !== "main") return await routeHgoProject(payload);
      const data = FileManager.normalizeImportedProjectData(payload);
      let importResult = null;
      if (typeof callback === "function") {
        // callback 负责把归一化后的项目状态真正接到运行时；
        // 只有 callback 完整成功，才把这次导入视为成功并清掉 dirty / 弹成功提示。
        importResult = await callback(data);
      }
      // Transactional funnel callbacks own the baseline at their synchronous commit.
      // Optional completion may await while the user makes a newer edit.
      const committed = importResult?.status === "committed" || importResult?.status === "committed-with-warnings";
      if (importResult?.status === "cancelled" || importResult?.status === "failed") {
        notifyProjectImportObserver(notifyError, importResult.error || importResult, "error");
        return importResult;
      }
      if (!committed) clearDirty("project-import");
      showToast(t(options.successMessage || "Project file loaded successfully.", "ui"), {
        title: t(options.successTitle || "Project imported", "ui"),
        tone: importResult?.status === "committed-with-warnings" ? "warning" : "success",
      });
      notifyProjectImportObserver(notifySuccess, data, "success");
      return importResult || true;
    } catch (error) {
      console.error("Failed to import project:", error);
      showProjectImportFailure(error);
      notifyProjectImportObserver(notifyError, error, "error");
      return false;
    }
  }

  static importProject(file, callback, observers = {}, options = {}) {
    if (!file) return false;
    const { notifyError } = resolveProjectImportObservers(observers);
    return prepareProjectImportFile(file, { materializeFile: false, signal: options.signal })
      .then(({ file: importFile, projectPayload }) => {
        if (projectPayload !== undefined) {
          return FileManager.importProjectData(projectPayload, callback, observers, options);
        }
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = async () => {
            const text = typeof reader.result === "string" ? reader.result : "";
            resolve(await FileManager.importProjectText(text, callback, observers, options));
          };
          reader.onerror = () => {
            console.error("Failed to read project file:", reader.error);
            showProjectReadFailure(reader.error);
            notifyProjectImportObserver(notifyError, reader.error, "read-error");
            resolve(false);
          };
          reader.readAsText(importFile);
        });
      })
      .catch((error) => {
        console.error("Failed to read project package:", error);
        showProjectReadFailure(error);
        notifyProjectImportObserver(notifyError, error, "read-error");
        return false;
      });
  }
}

export { FileManager };
