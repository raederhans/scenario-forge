import { normalizeCountryCodeAlias as normalizeCountryCode } from "../../core/country_code_aliases.js";
import { getLocalizedScenarioCountryName } from "../../core/scenario/scenario_country_display.js";
import { paintManualCounter } from "../../core/renderer/force_symbols.js";
import {
  DEFAULT_UNIT_COUNTER_PRESET_ID,
  getUnitCounterCatalogCategories,
  getUnitCounterIconPathById,
  getUnitCounterPresetById,
  UNIT_COUNTER_ECHELONS,
  UNIT_COUNTER_PRESETS,
} from "../../core/unit_counter_presets.js";

export function createUnitCounterPreview({
  getUnitCounterPreviewData, runtimeState, countryNames, t, getDirectGeoLabel, getScenarioCountryMeta,
  ensureCountryPaletteColor, getDynamicCountryEntries, resolveUnitCounterCombatState,
}) {
  const unitCounterPresets = Object.freeze(UNIT_COUNTER_PRESETS.map((preset) => ({
    ...preset,
    id: String(preset.id || "").trim().toUpperCase(),
    defaultEchelon: String(preset.defaultEchelon || "").trim().toUpperCase(),
    category: String(preset.category || "ground").trim().toLowerCase() || "ground",
    keywords: Array.isArray(preset.keywords) ? preset.keywords.map((entry) => String(entry || "").trim().toLowerCase()).filter(Boolean) : [],
    featured: preset.featured !== false,
  })));
  const featuredUnitCounterPresets = Object.freeze(unitCounterPresets.filter((preset) => preset.featured));
  const unitCounterCatalogCategories = Object.freeze(getUnitCounterCatalogCategories());
  const unitCounterEchelons = Object.freeze(UNIT_COUNTER_ECHELONS.map(([value, label]) => [
    String(value || "").trim().toUpperCase(),
    label,
  ]));
  const getUnitCounterPresetMeta = (presetId = "") => {
    const normalizedPresetId = String(presetId || "").trim().toUpperCase();
    return unitCounterPresets.find((preset) => preset.id === normalizedPresetId)
      || {
        ...getUnitCounterPresetById(normalizedPresetId || DEFAULT_UNIT_COUNTER_PRESET_ID),
        id: String(normalizedPresetId || DEFAULT_UNIT_COUNTER_PRESET_ID).trim().toUpperCase(),
        defaultEchelon: String(getUnitCounterPresetById(normalizedPresetId || DEFAULT_UNIT_COUNTER_PRESET_ID).defaultEchelon || "").trim().toUpperCase(),
      };
  };
  const getSidebarUnitCounterPresetOptions = (selectedPresetId = "") => {
    const normalizedSelectedId = String(selectedPresetId || "").trim().toUpperCase();
    const options = featuredUnitCounterPresets.slice();
    if (normalizedSelectedId && !options.some((preset) => preset.id === normalizedSelectedId)) {
      options.unshift(getUnitCounterPresetMeta(normalizedSelectedId));
    }
    return options;
  };
  const getFilteredUnitCounterCatalog = ({
    category = "all",
    query = "",
  } = {}) => {
    const normalizedCategory = String(category || "all").trim().toLowerCase() || "all";
    const normalizedQuery = String(query || "").trim().toLowerCase();
    return unitCounterPresets.filter((preset) => {
      if (normalizedCategory !== "all" && preset.category !== normalizedCategory) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      const haystacks = [
        preset.id,
        preset.label,
        t(preset.label, "ui"),
        preset.shortCode,
        preset.unitType,
        preset.category,
        ...(preset.keywords || []),
      ]
        .map((entry) => String(entry || "").trim().toLowerCase())
        .filter(Boolean);
      return haystacks.some((entry) => entry.includes(normalizedQuery));
    });
  };
  const inferUnitCounterPresetId = (candidate = {}) => {
    const rawPreset = String(candidate?.presetId || candidate?.unitType || "").trim().toUpperCase();
    if (rawPreset && unitCounterPresets.some((preset) => preset.id === rawPreset)) {
      return rawPreset;
    }
    const rawToken = String(candidate?.symbolCode || candidate?.sidc || candidate?.label || "").trim().toUpperCase();
    const matchedPreset = unitCounterPresets.find((preset) => {
      if (!rawToken) return false;
      return rawToken === preset.id
        || rawToken === preset.shortCode
        || rawToken.includes(preset.shortCode);
    });
    return matchedPreset?.id || unitCounterPresets[0].id;
  };
  const getUnitCounterNationMeta = (nationTag = "") => {
    const normalizedTag = normalizeCountryCode(nationTag);
    if (!normalizedTag) {
      return {
        tag: "",
        displayName: t("Auto from placement", "ui"),
        color: "rgba(71, 85, 105, 0.78)",
      };
    }
    const scenarioMeta = getScenarioCountryMeta(normalizedTag);
    const fallbackName = runtimeState.countryNames?.[normalizedTag] || countryNames[normalizedTag] || normalizedTag;
    return {
      tag: normalizedTag,
      displayName: getLocalizedScenarioCountryName(scenarioMeta || {}, fallbackName, getDirectGeoLabel) || normalizedTag,
      color: String(
        scenarioMeta?.color_hex
          || scenarioMeta?.colorHex
          || ensureCountryPaletteColor(normalizedTag)
          || "#64748b"
      ),
    };
  };
  const getUnitCounterNationOptions = () => getDynamicCountryEntries().map((entry) => {
    const meta = getUnitCounterNationMeta(entry.code);
    return {
      value: entry.code,
      label: `${entry.code} · ${meta.displayName}`,
    };
  });
  const getUnitCounterEchelonLabel = (value = "") => {
    const normalizedValue = String(value || "").trim().toUpperCase();
    return t(unitCounterEchelons.find(([code]) => code === normalizedValue)?.[1] || normalizedValue || "Auto", "ui");
  };
  const formatUnitCounterListLabel = (counter = {}) => {
    const presetMeta = getUnitCounterPresetMeta(inferUnitCounterPresetId(counter));
    const nationMeta = getUnitCounterNationMeta(counter.nationTag);
    const primaryLabel = String(counter.label || "").trim() || t(presetMeta.label, "ui");
    const rendererLabel = String(counter.renderer || "game").trim().toUpperCase();
    const detailTokens = [
      presetMeta.shortCode,
      String(counter.echelon || "").trim() ? getUnitCounterEchelonLabel(counter.echelon) : "",
      rendererLabel,
    ].filter(Boolean);
    return [`${nationMeta.tag || t("AUTO", "ui")} · ${primaryLabel}`, detailTokens.join(" · ")].filter(Boolean).join(" · ");
  };
  const buildUnitCounterPreviewStat = (kind, label) => {
    const stat = document.createElement("div");
    stat.className = `unit-counter-preview-stat is-${kind}`;
    const statLabel = document.createElement("span");
    statLabel.className = "unit-counter-preview-stat-label";
    statLabel.textContent = label;
    const track = document.createElement("span");
    track.className = "unit-counter-preview-stat-track";
    const fill = document.createElement("span");
    fill.className = "unit-counter-preview-stat-fill";
    track.appendChild(fill);
    const value = document.createElement("span");
    value.className = "unit-counter-preview-stat-value";
    stat.append(statLabel, track, value);
    return { stat, fill, value };
  };
  const ensureUnitCounterPreviewNodes = (container) => {
    if (container?._previewNodes) {
      return container._previewNodes;
    }
    container.replaceChildren();
    const card = document.createElement("div");
    card.className = "unit-counter-preview-card is-medium";

    const strip = document.createElement("div");
    strip.className = "unit-counter-preview-strip";
    card.appendChild(strip);

    const topLine = document.createElement("div");
    topLine.className = "unit-counter-preview-topline";
    const nationPill = document.createElement("span");
    nationPill.className = "unit-counter-preview-nation";
    const typePill = document.createElement("span");
    typePill.className = "unit-counter-preview-renderer";
    topLine.append(nationPill, typePill);
    card.appendChild(topLine);

    const body = document.createElement("div");
    body.className = "unit-counter-preview-body";
    const symbolShell = document.createElement("div");
    symbolShell.className = "unit-counter-preview-symbol";
    const symbol = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    symbol.setAttribute("viewBox", "-36 -22 72 44");
    symbol.setAttribute("aria-hidden", "true");
    const symbolArt = document.createElementNS(symbol.namespaceURI, "g");
    symbol.appendChild(symbolArt);
    symbolShell.appendChild(symbol);

    const content = document.createElement("div");
    content.className = "unit-counter-preview-copy";
    const title = document.createElement("div");
    title.className = "unit-counter-preview-title";
    const status = document.createElement("div");
    status.className = "unit-counter-preview-status";
    status.hidden = true;
    const meta = document.createElement("div");
    meta.className = "unit-counter-preview-meta";

    const statStack = document.createElement("div");
    statStack.className = "unit-counter-preview-stats";
    const orgStat = buildUnitCounterPreviewStat("org", t("ORG", "ui"));
    const equipmentStat = buildUnitCounterPreviewStat("equipment", t("EQP", "ui"));
    statStack.append(orgStat.stat, equipmentStat.stat);

    const footer = document.createElement("div");
    footer.className = "unit-counter-preview-footer";
    const echelonBadge = document.createElement("span");
    echelonBadge.className = "unit-counter-preview-chip";
    const strengthBadge = document.createElement("span");
    strengthBadge.className = "unit-counter-preview-chip is-alert";
    strengthBadge.hidden = true;
    footer.append(echelonBadge, strengthBadge);

    content.append(title, status, meta, statStack, footer);
    body.append(symbolShell, content);
    card.appendChild(body);
    container.appendChild(card);

    container._previewNodes = {
      card,
      nationPill,
      typePill,
      symbolShell,
      title,
      status,
      meta,
      statStack,
      orgStat,
      equipmentStat,
      footer,
      echelonBadge,
      strengthBadge,
      symbolArt,
    };
    return container._previewNodes;
  };
  const renderUnitCounterPreview = (container, {
    renderer = "game",
    size = "medium",
    nationTag = "",
    nationSource = "display",
    label = "",
    subLabel = "",
    strengthText = "",
    sidc = "",
    symbolCode = "",
    presetId = "",
    echelon = "",
    organizationPct = 78,
    equipmentPct = 74,
    baseFillColor = "",
    statusText = "",
    detailMode = false,
    compactMode = false,
  } = {}) => {
    if (!container) return;
    const presetMeta = getUnitCounterPresetMeta(presetId || inferUnitCounterPresetId({ presetId, symbolCode, sidc, label }));
    const nationMeta = getUnitCounterNationMeta(nationTag);
    const combatState = resolveUnitCounterCombatState({
      organizationPct,
      equipmentPct,
      baseFillColor,
    });
    const previewLabel = String(label || "").trim() || t(presetMeta.label, "ui");
    const previewSubLabel = String(subLabel || "").trim() || `${nationMeta.displayName} · ${getUnitCounterEchelonLabel(echelon || presetMeta.defaultEchelon)}`;
    const previewStrength = String(strengthText || "").trim();
    const previewRenderer = String(renderer || presetMeta.defaultRenderer || "game").trim().toLowerCase();
    const plate = getUnitCounterPreviewData({
      renderer: previewRenderer, size, nationTag, presetId: presetMeta.id,
      unitType: presetMeta.unitType, echelon: echelon || presetMeta.defaultEchelon,
      sidc, symbolCode, strengthText: previewStrength, ...combatState,
    });
    const nodes = ensureUnitCounterPreviewNodes(container);

    container.classList.toggle("is-detail", !!detailMode);
    container.classList.toggle("is-compact", !!compactMode);
    container.classList.toggle("is-milstd", previewRenderer === "milstd");
    container.classList.toggle("is-game", previewRenderer !== "milstd");
    container.style.setProperty("--unit-counter-accent", plate.nation.color || nationMeta.color || "#64748b");
    container.style.setProperty("--unit-counter-org-ratio", `${combatState.organizationPct}%`);
    container.style.setProperty("--unit-counter-equip-ratio", `${combatState.equipmentPct}%`);

    nodes.card.className = `unit-counter-preview-card is-${String(size || "medium").trim().toLowerCase()}${detailMode ? " is-detail" : ""}${compactMode ? " is-compact" : ""}`;
    nodes.nationPill.textContent = nationMeta.tag || t("AUTO", "ui");
    nodes.typePill.textContent = presetMeta.shortCode;
    nodes.title.textContent = previewLabel;
    nodes.meta.textContent = compactMode
      ? `${nationMeta.tag || t("AUTO", "ui")} · ${getUnitCounterEchelonLabel(echelon || presetMeta.defaultEchelon)}`
      : previewSubLabel;
    nodes.status.hidden = !statusText;
    nodes.status.textContent = statusText || "";
    nodes.statStack.hidden = !!compactMode;
    nodes.footer.hidden = !!compactMode;
    nodes.echelonBadge.textContent = getUnitCounterEchelonLabel(echelon || presetMeta.defaultEchelon).slice(0, detailMode ? 24 : 3).toUpperCase();
    nodes.strengthBadge.hidden = !previewStrength;
    nodes.strengthBadge.textContent = previewStrength || "";
    nodes.orgStat.stat.style.setProperty("--unit-counter-stat-ratio", `${combatState.organizationPct}%`);
    nodes.orgStat.value.textContent = String(combatState.organizationPct);
    nodes.equipmentStat.stat.style.setProperty("--unit-counter-stat-ratio", `${combatState.equipmentPct}%`);
    nodes.equipmentStat.value.textContent = String(combatState.equipmentPct);

    paintManualCounter(nodes.symbolArt, plate, getUnitCounterIconPathById(plate.iconId));
    nodes.symbolShell.title = t(presetMeta.label, "ui") + " · " + plate.shortCode;
  };

  return {
    unitCounterPresets,
    featuredUnitCounterPresets,
    unitCounterCatalogCategories,
    unitCounterEchelons,
    getUnitCounterPresetMeta,
    getSidebarUnitCounterPresetOptions,
    getFilteredUnitCounterCatalog,
    inferUnitCounterPresetId,
    getUnitCounterNationMeta,
    getUnitCounterNationOptions,
    getUnitCounterEchelonLabel,
    formatUnitCounterListLabel,
    renderUnitCounterPreview,
  };
}
