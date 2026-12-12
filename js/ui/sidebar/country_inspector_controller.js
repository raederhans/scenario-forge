import { getDossierHeader } from "../country_dossier_terms.js";
import { ensureHgoIdentitySettings } from "./hgo_identity_state.js";
import { getCountryNameOverride, setCountryNameOverride } from "../../core/country_name_overrides.js";
import { isProjectCountry } from "../../core/project_countries.js";
import { recolorProjectCountry, registerColorAsProjectCountry, renameProjectCountry, unregisterProjectCountry } from "../../core/project_country_commands.js";
import { getCityOverrideId, setCityNameOverride } from "../../core/city_name_overrides.js";
import { placeProjectCapital, removeProjectCity, resetCountryCapital, setCountryCapital } from "../../core/capital_commands.js";
import { showToast } from "../components/toast.js";
import { listCountryCities, pickLargestCity } from "../../core/capital_overrides.js";
import { getAllianceOption, getIdeologyOption, getPoliticalIdentity, listAllianceOptions, listIdeologyOptions, MAX_CUSTOM_ALLIANCES, normalizeCustomAlliance } from "../../core/political_overrides.js";
import { createCustomAlliance, deleteCustomAlliance, resetCountryPolitical, setCountryAlliance, setCountryIdeology } from "../../core/political_override_commands.js";
import { cancelMapPointPick, getEffectiveCityCollection, startMapPointPick } from "../../core/map_renderer/public.js";
import { captureHistoryState, pushHistoryEntry } from "../../core/history_manager.js";
import { commitChange } from "../../core/state/changes.js";
import { callRuntimeHook, on, STATE_BUS_EVENTS } from "../../core/state/index.js";
import { getCountryLocateIds, getCountryMemberIds, getCountryOverrideIds, resetCountryOverrides } from "../../core/country_override_reset_command.js";
import { getEffectiveCountryMembership } from "../../core/effective_country_membership.js";
import { collectOwnerStats } from "../../core/legend_manager.js";
import { getOwnershipDisplayName } from "../../core/i18n.js";
import { showAppDialog } from "../components/app_dialog.js";
import { resolveDataUrl, isExternalDataUrl } from "../../core/data_base_url.js";
import {
  COUNTRY_PROFILE_SCENARIOS, getCountryProfileImagePath, getEffectivePolicies, getUnificationFlag,
  getLoadedCountryProfiles, getRulingParty, loadCountryProfiles, setDataImageSource,
} from "../../core/country_profiles.js";
import {
  redoCountryPolicyChange, resetCountryPolicyLevel, resetCountryPolicyLevels, setCountryPolicyLevel, undoCountryPolicyChange,
} from "../../core/country_profile_override_commands.js";
import { estimateCountryFigures } from "../../core/country_profile_estimates.js";
import { clearInspectorSelectionState, selectInspectorCountryState } from "../../core/state/actions/editor_input_actions.js";
import { setUiIcon } from "../components/ui_icons.js";
import { formatModernPlaceName } from "../../core/renderer/modern_place_name.js";
import { createCountryInspectorModel } from "./country_inspector_model.js";
import { focusLandFeatures } from "./region_search_controller.js";
import {
  ensureInspectorExpansionState,
  markInspectorExpansionInitializedState,
  setInspectorContinentExpandedState,
  setHgoIdentityVariantSelectionState,
} from "../../core/state/actions/scenario_presentation_actions.js";

/**
 * Owns the country inspector explorer panel:
 * - country list rendering
 * - search/grouped explorer rendering
 * - selected country detail rendering
 * - active owner / color picker interactions
 *
 * sidebar.js keeps the higher-level facade:
 * - scenario action/preset tree
 * - cross-panel orchestration
 * - runtimeState callback registration
 * - shared scenario/releasable domain helpers
 */
const HGO_VARIANT_LABEL_KEYS = Object.freeze({
  anarchism_ideology: "Anarchism ideology",
  anarchism_neutrality: "Anarchist neutrality",
  authoritarian_monarchism: "Authoritarian monarchism",
  authoritatian_monarchism: "Authoritarian monarchism",
  centrist_monarchism: "Centrist monarchism",
  centrist_republic: "Centrist republic",
  communism: "Communism",
  communist: "Communism",
  conservative_constitutionalism: "Conservative constitutionalism",
  conservative_monarchism: "Conservative monarchism",
  democracy: "Democracy",
  democratic: "Democratic",
  democratic_monarchism: "Democratic monarchism",
  fascism: "Fascism",
  left_anarchism: "Left anarchism",
  liberal_republic: "Liberal republic",
  monarchism: "Monarchism",
  monarchisn: "Monarchism",
  national_socialim: "National socialism",
  national_socialism: "National socialism",
  neutrality: "Neutrality",
  proclaimed_communism: "Proclaimed communism",
  republican_fascism: "Republican fascism",
  right_anarchism: "Right anarchism",
  socialism_ideology: "Socialism ideology",
  socialism_monarchy: "Socialist monarchy",
  socialist_ideology: "Socialism ideology",
  socialist_monarchy: "Socialist monarchy",
  stratocracy: "Stratocracy",
  stratocratic: "Stratocratic",
  stratocratic_monarchism: "Stratocratic monarchism",
  theocractic: "Theocratic",
  theocracy: "Theocracy",
  theocratic: "Theocratic",
  vanguardism: "Vanguardism",
});

const HGO_VARIANT_LABEL_SUFFIXES = Object.freeze(
  Object.keys(HGO_VARIANT_LABEL_KEYS).sort((a, b) => b.length - a.length),
);

export function createCountryInspectorController({
  runtimeState,
  focusGeoBounds,
  list,
  searchInput,
  selectedCountryActionsSection,
  countryInspectorDetail,
  countryInspectorSelected,
  getCountryLabelStatus,
  convertCountryLabelToMapLabel,
  countryInspectorColorRow,
  countryInspectorColorSwatch,
  countryInspectorColorInput,
  countryRowRefsByCode,
  getLatestCountryStatesByCode,
  setLatestCountryStatesByCode,
  getCountryInspectorColorPickerOpen,
  setCountryInspectorColorPickerOpen,
  t,
  normalizeCountryCode,
  normalizeHexColor,
  updateScenarioInspectorLayout,
  scheduleAdaptiveInspectorHeights,
  flushSidebarRender,
  createEmptyNote,
  getDynamicCountryEntries,
  createCountryInspectorState,
  getCountryChildSectionsForParent,
  buildCountryRowMetaText,
  getResolvedCountryColor,
  getDisplayCountryColor,
  applyCountryColor,
  incrementSidebarCounter,
  markDirty,
  getHgoIdentity = null,
  getHgoIdentityCoverage = null,
  getHgoIdentityStatus = null,
  getSelectedLandInspectorCountryCode = null,
  getSelectedLandColorIdentity = null,
  onHgoIdentityRetry = null,
  onHgoIdentitySettingsChange = null,
  onSelectedCountryRendered = null,
  resolveInspectorGroup,
  stepUpInspectorSelection,
  getInspectorFeatureLabel,
  hasScenarioRenamedPlaces = () => false,
  getRenamedPlacesInFeatures = () => ({ entries: [], total: 0 }),
  setShowModernPlaceNames = () => {},
}) {
  const {
    buildInspectorTopLevelCountryEntries,
    getPriorityCountryOrderMap,
    compareInspectorCountries,
    buildCountryColorTree,
    getDefaultExpandedInspectorGroupId,
    getInspectorGroupExpansionKey,
  } = createCountryInspectorModel(runtimeState, t);

  function ensureInitialInspectorExpansion(groupedEntries = []) {
    if (runtimeState.inspectorExpansionInitialized || !groupedEntries.length) return;
    ensureInspectorExpansionState(runtimeState);

    if (runtimeState.expandedInspectorContinents.size > 0) {
      markInspectorExpansionInitializedState(runtimeState);
      return;
    }

    const defaultGroupId = getDefaultExpandedInspectorGroupId(groupedEntries);
    if (defaultGroupId) {
      setInspectorContinentExpandedState(
        runtimeState,
        getInspectorGroupExpansionKey(defaultGroupId),
        true,
      );
    }
    markInspectorExpansionInitializedState(runtimeState);
  }

  const getSearchTerm = () => (searchInput?.value || "").trim().toLowerCase();

  const isCountryInspectorDetailsVisible = () => runtimeState.countryInspectorShowDetails === true;

  const setCountryInspectorDetailsVisible = (visible) => {
    runtimeState.countryInspectorShowDetails = visible === true;
  };

  const getCountryHgoIdentity = (countryState) => {
    const settings = ensureHgoIdentitySettings(runtimeState);
    if (!settings.enabled || typeof getHgoIdentity !== "function") return null;
    const countryCode = normalizeCountryCode(countryState?.code || countryState?.tag || "");
    return getHgoIdentity(countryState, {
      nameMode: settings.nameMode,
      allowSuggestedAliases: settings.showSuggestedAliases,
      preferredVariantKey: settings.variantSelections[countryCode] || "",
    });
  };

  const getCountryInspectorDisplayName = (countryState, identity = null) => {
    const override = getCountryNameOverride(runtimeState, countryState?.code);
    if (override) return override;
    const settings = ensureHgoIdentitySettings(runtimeState);
    if (settings.enabled && settings.nameMode === "hgo" && identity?.displayName) {
      return identity.displayName;
    }
    return countryState?.displayName || countryState?.name || countryState?.code || "";
  };

  const getHgoMatchLabel = (matchKind = "") => {
    const labels = {
      exact: "exact",
      reviewed_alias: "reviewed alias",
      suggested_alias: "suggested alias",
      missing: "missing",
    };
    return labels[String(matchKind || "").trim()] || "missing";
  };

  const getHgoBadgeTone = (matchKind = "") => (
    String(matchKind || "").trim() === "suggested_alias" ? "weak" : "strong"
  );

  const appendHgoBadge = (parent, text, { tone = "strong" } = {}) => {
    if (!parent || !text) return null;
    const badge = document.createElement("span");
    badge.className = `hgo-identity-badge hgo-identity-badge-${tone}`;
    badge.textContent = text;
    parent.appendChild(badge);
    return badge;
  };

  const getFlagTierUrl = (identity, preferredTier = "small", { allowPreferredFallback = true } = {}) => {
    const tier = identity?.flag?.preferredVariant?.tiers?.[preferredTier]
      || identity?.flag?.preferredVariantFlag
      || identity?.flag?.base?.[preferredTier]
      || (allowPreferredFallback ? identity?.flag?.preferredBaseFlag : null);
    return String(tier?.pngPath || tier?.png_path || "").trim();
  };

  const formatHgoVariantRawLabel = (value = "") => {
    const normalized = String(value || "").trim().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (!normalized) return "";
    return normalized.replace(/\b[a-z]/g, (char) => char.toUpperCase());
  };

  const formatHgoVariantPrefixLabel = (value = "") => {
    const normalized = String(value || "").trim().replace(/[-\s]+/g, "_").replace(/_+/g, "_");
    if (/^[a-z0-9]{2,5}$/i.test(normalized)) {
      return normalized.toUpperCase();
    }
    return formatHgoVariantRawLabel(normalized);
  };

  const formatHgoVariantLabel = (value = "") => {
    const raw = String(value || "").trim();
    const normalizedRawKey = raw.replace(/[-\s]+/g, "_").replace(/_+/g, "_");
    const normalizedKey = normalizedRawKey.toLowerCase();
    if (!normalizedKey) return "";
    const exactLabelKey = HGO_VARIANT_LABEL_KEYS[normalizedKey];
    if (exactLabelKey) return t(exactLabelKey, "ui");
    const matchedSuffix = HGO_VARIANT_LABEL_SUFFIXES.find(
      (suffix) => normalizedKey.endsWith(`_${suffix}`),
    );
    if (matchedSuffix) {
      const prefix = normalizedRawKey.slice(0, -(matchedSuffix.length + 1));
      const prefixLabel = formatHgoVariantPrefixLabel(prefix);
      const translatedSuffix = t(HGO_VARIANT_LABEL_KEYS[matchedSuffix], "ui");
      return prefixLabel ? `${prefixLabel} · ${translatedSuffix}` : translatedSuffix;
    }
    return formatHgoVariantRawLabel(raw);
  };

  const getRowMetaText = (countryState, { showDetails = false, showRelationMeta = false } = {}) => {
    if (!showDetails) return "";
    const metaBits = [
      buildCountryRowMetaText(countryState, { showRelationMeta }),
      countryState?.code ? `tag ${countryState.code}` : "",
    ].filter(Boolean);
    return metaBits.join(" · ");
  };

  const updateFlagImage = (image, identity, tag) => {
    if (!image) return;
    const flagUrl = getUnificationFlag(runtimeState, tag) || getFlagTierUrl(identity, "small");
    image.alt = "";
    image.setAttribute("aria-hidden", "true");
    image.classList.toggle("hidden", !flagUrl);
    if (flagUrl) {
      const resolvedFlagUrl = resolveDataUrl(flagUrl);
      if (isExternalDataUrl(resolvedFlagUrl, flagUrl)) image.crossOrigin = "anonymous";
      image.src = resolvedFlagUrl;
    } else {
      image.removeAttribute("src");
    }
  };

  const renderHgoIdentityControls = (countryStates = []) => {
    const host = list?.parentElement;
    if (!host) return;
    const settings = ensureHgoIdentitySettings(runtimeState);
    let controls = host.querySelector("[data-hgo-identity-controls]");
    if (!controls) {
      controls = document.createElement("div");
      controls.className = "hgo-identity-controls";
      controls.dataset.hgoIdentityControls = "true";
      host.insertBefore(controls, list);
    }
    const status = typeof getHgoIdentityStatus === "function" ? getHgoIdentityStatus() : { status: "disabled" };
    const coverage = settings.enabled && typeof getHgoIdentityCoverage === "function"
      ? getHgoIdentityCoverage(countryStates, { allowSuggestedAliases: settings.showSuggestedAliases })
      : null;
    const coverageText = !settings.enabled || coverage ? ""
      : t(status?.status === "loading" ? "HGO loading" : "HGO unavailable", "ui");

    controls.replaceChildren();

    const topRow = document.createElement("div");
    topRow.className = "hgo-identity-control-row";

    const enabledLabel = document.createElement("label");
    enabledLabel.className = "toggle-label hgo-identity-toggle";
    const enabledInput = document.createElement("input");
    enabledInput.type = "checkbox";
    enabledInput.className = "checkbox-input";
    enabledInput.checked = settings.enabled;
    enabledInput.addEventListener("change", () => {
      settings.enabled = !!enabledInput.checked;
      onHgoIdentitySettingsChange?.();
    });
    const enabledText = document.createElement("span");
    enabledText.textContent = t("HGO identity", "ui");
    enabledLabel.appendChild(enabledInput);
    enabledLabel.appendChild(enabledText);

    const summary = document.createElement("span");
    summary.className = "hgo-identity-summary";
    summary.textContent = coverageText;

    topRow.appendChild(enabledLabel);
    if (coverageText) {
      topRow.appendChild(summary);
    }
    if (status?.status === "error") {
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.className = "hgo-identity-retry-btn";
      retryButton.textContent = t("Retry", "ui");
      retryButton.addEventListener("click", () => {
        onHgoIdentityRetry?.();
      });
      topRow.appendChild(retryButton);
    }
    controls.appendChild(topRow);

    const modeRow = document.createElement("div");
    modeRow.className = "hgo-identity-mode-row segmented";
    [
      ["scenario", t("Scenario names", "ui")],
      ["hgo", t("HGO names", "ui")],
    ].forEach(([mode, label]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "hgo-identity-mode-btn";
      button.classList.toggle("is-active", settings.nameMode === mode);
      button.setAttribute("aria-pressed", String(settings.nameMode === mode));
      button.textContent = label;
      button.disabled = !settings.enabled;
      button.addEventListener("click", () => {
        settings.nameMode = mode;
        onHgoIdentitySettingsChange?.();
      });
      modeRow.appendChild(button);
    });
    controls.appendChild(modeRow);

    const detailsLabel = document.createElement("label");
    detailsLabel.className = "toggle-label country-inspector-details-toggle";
    const detailsInput = document.createElement("input");
    detailsInput.type = "checkbox";
    detailsInput.className = "checkbox-input";
    detailsInput.checked = isCountryInspectorDetailsVisible();
    detailsInput.addEventListener("change", () => {
      setCountryInspectorDetailsVisible(detailsInput.checked);
      onHgoIdentitySettingsChange?.();
    });
    const detailsText = document.createElement("span");
    detailsText.textContent = t("Show more info", "ui");
    detailsLabel.appendChild(detailsInput);
    detailsLabel.appendChild(detailsText);
    controls.appendChild(detailsLabel);

    const suggestedLabel = document.createElement("label");
    suggestedLabel.className = "toggle-label hgo-identity-suggested-toggle";
    const suggestedInput = document.createElement("input");
    suggestedInput.type = "checkbox";
    suggestedInput.className = "checkbox-input";
    suggestedInput.checked = settings.showSuggestedAliases;
    suggestedInput.disabled = !settings.enabled;
    suggestedInput.addEventListener("change", () => {
      settings.showSuggestedAliases = !!suggestedInput.checked;
      onHgoIdentitySettingsChange?.();
    });
    const suggestedText = document.createElement("span");
    suggestedText.textContent = t("Show suggested aliases", "ui");
    suggestedLabel.appendChild(suggestedInput);
    suggestedLabel.appendChild(suggestedText);
    controls.appendChild(suggestedLabel);
  };

  const resolveSelectedLandInspectorCountryState = () => {
    const selectedLandCode = typeof getSelectedLandInspectorCountryCode === "function"
      ? normalizeCountryCode(getSelectedLandInspectorCountryCode())
      : "";
    if (!selectedLandCode) return null;
    return getLatestCountryStatesByCode().get(selectedLandCode) || null;
  };

  // 卡片跟随地图上的地块选择；选择事件在悬停时也会触发，只有归属国家或未登记颜色变了才重画。
  let lastQuickTabKey = null;
  const getSelectedLandQuickTabKey = (countryState, identity) =>
    countryState ? `country:${countryState.code}` : (identity ? `identity:${identity}` : "empty");

  const refreshSelectedLandCountryQuickTab = () => {
    const countryState = resolveSelectedLandInspectorCountryState();
    const identity = !countryState && getSelectedLandColorIdentity?.();
    if (getSelectedLandQuickTabKey(countryState, identity) === lastQuickTabKey) return;
    renderSelectedLandCountryQuickTab();
  };

  const renderSelectedLandCountryQuickTab = () => {
    const host = list?.parentElement;
    if (!host) return;

    // The quick tab keeps a fixed-height slot before the list from the first
    // render, so showing or clearing it never moves the rows under the pointer.
    let tab = host.querySelector("[data-selected-land-country-quick-tab]");
    if (!tab) {
      tab = document.createElement("div");
      tab.className = "selected-land-country-quick-tab";
      tab.dataset.selectedLandCountryQuickTab = "true";
      host.insertBefore(tab, list);
    }

    const countryState = resolveSelectedLandInspectorCountryState();
    const identity = !countryState && getSelectedLandColorIdentity?.();
    lastQuickTabKey = getSelectedLandQuickTabKey(countryState, identity);
    tab.classList.toggle("is-empty", !countryState && !identity);
    tab.replaceChildren();
    if (identity) {
      const color = identity.slice(6);
      const register = document.createElement("button");
      register.type = "button";
      register.className = "sidebar-action-secondary";
      register.textContent = [t("Unregistered color {color}", "ui", { color }), t("Register as new country", "ui")].join(" · ");
      register.addEventListener("click", () => registerColorAsProjectCountry(color));
      tab.appendChild(register);
      return;
    }
    if (!countryState) {
      const hint = document.createElement("p");
      hint.className = "selected-land-country-quick-empty";
      hint.textContent = t("Click a country on the map to show it here.", "ui");
      tab.appendChild(hint);
      return;
    }

    const header = document.createElement("div");
    header.className = "selected-land-country-quick-header";
    const label = document.createElement("span");
    label.textContent = t("Selected map country", "ui");
    const code = document.createElement("span");
    code.className = "selected-land-country-quick-code";
    code.textContent = countryState.code;
    header.appendChild(label);
    header.appendChild(code);

    tab.appendChild(header);
    renderCountrySelectRow(tab, countryState, {
      childSections: [],
      hideExpandToggle: true,
      registerRowRef: false,
      rowClassName: "selected-land-country-quick-card",
      showRelationMeta: true,
    });
  };

  const registerCountryRowRef = (countryCode, ref) => {
    const normalized = normalizeCountryCode(countryCode);
    if (!normalized || !ref) return;
    const refs = countryRowRefsByCode.get(normalized) || [];
    refs.push(ref);
    countryRowRefsByCode.set(normalized, refs);
  };

  const positionCountryInspectorColorAnchor = () => {
    if (!countryInspectorColorInput || !countryInspectorColorSwatch) return;
    const rect = countryInspectorColorSwatch.getBoundingClientRect();
    countryInspectorColorInput.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
    countryInspectorColorInput.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
  };

  const closeCountryInspectorColorPicker = () => {
    if (!countryInspectorColorInput) return;
    setCountryInspectorColorPickerOpen(false);
    countryInspectorColorInput.blur();
  };

  let suppressedCodes = new Set();
  const syncAnnexationBadges = () => {
    const next = callRuntimeHook(runtimeState, "getSuppressedCountryCodesFn");
    if (suppressedCodes.size === (next?.size || 0) && [...suppressedCodes].every(code => next.has(code))) return;
    suppressedCodes = new Set(next);
    countryRowRefsByCode?.forEach((refs, code) => {
      const hidden = !suppressedCodes.has(code);
      for (const { badge } of refs) {
        if (badge && badge.hidden !== hidden) badge.hidden = hidden;
      }
    });
  };

  const syncCountryRowVisuals = (ref, countryState) => {
    if (!ref || !countryState) return;
    const isSelected = runtimeState.selectedInspectorCountryCode === countryState.code;
    ref.row?.classList.toggle("is-selected", isSelected);
    ref.wrapper?.classList.toggle("is-selected", isSelected);
    if (ref.main) {
      ref.main.setAttribute("aria-pressed", String(isSelected));
    }
    if (ref.swatch) {
      ref.swatch.style.backgroundColor = getResolvedCountryColor(countryState);
    }
    const identity = getCountryHgoIdentity(countryState);
    updateFlagImage(ref.flag, identity, countryState.code);
    if (ref.title) {
      ref.title.textContent = getCountryInspectorDisplayName(countryState, identity);
    }
    if (ref.meta) {
      ref.meta.textContent = getRowMetaText(countryState, {
        showDetails: isCountryInspectorDetailsVisible(),
        showRelationMeta: !!ref.showRelationMeta,
      });
      ref.meta.classList.toggle("hidden", !ref.meta.textContent);
    }
  };

  const ensureSelectedInspectorCountry = () => {
    const latestCountryStatesByCode = getLatestCountryStatesByCode();
    const normalized = normalizeCountryCode(runtimeState.selectedInspectorCountryCode);
    const resolved = normalized && (latestCountryStatesByCode.has(normalized) || isProjectCountry(runtimeState, normalized))
      ? normalized
      : "";

    if (!resolved) clearInspectorSelectionState(runtimeState);
    else if (runtimeState.selectedInspectorCountryCode !== resolved) selectInspectorCountryState(runtimeState, resolved);
    return resolved;
  };

  const selectInspectorCountry = (code) => {
    const normalized = normalizeCountryCode(code);
    if (!normalized) return;
    const latestCountryStatesByCode = getLatestCountryStatesByCode();
    const previousSelectedCode = normalizeCountryCode(runtimeState.selectedInspectorCountryCode);
    const countryState = latestCountryStatesByCode.get(normalized);
    let requiresListRebuild = false;
    if (countryState?.topLevelGroupId) {
      const groupKey = getInspectorGroupExpansionKey(countryState.topLevelGroupId);
      if (setInspectorContinentExpandedState(runtimeState, groupKey, true)) {
        requiresListRebuild = true;
      }
    }
    if (countryState?.releasable && countryState.parentOwnerTag && runtimeState.expandedInspectorReleaseParents instanceof Set) {
      if (!runtimeState.expandedInspectorReleaseParents.has(countryState.parentOwnerTag)) {
        runtimeState.expandedInspectorReleaseParents.add(countryState.parentOwnerTag);
        requiresListRebuild = true;
      }
    }
    selectInspectorCountryState(runtimeState, normalized);
    if (selectedCountryActionsSection) {
      selectedCountryActionsSection.open = true;
    }
    callRuntimeHook(runtimeState, "updatePaintModeUIFn");
    flushSidebarRender(`sidebar-inspector-country:${normalized}`);
    if (requiresListRebuild) {
      renderList();
      return;
    }
    refreshCountryRows({
      countryCodes: [previousSelectedCode, normalized],
      refreshInspector: true,
    });
  };

  const renderCountrySelectRow = (
    parent,
    countryState,
    {
      childStates = [],
      childSections = null,
      forceExpanded = false,
      hideExpandToggle = false,
      registerRowRef = true,
      rowClassName = "",
      showRelationMeta = false,
    } = {}
  ) => {
    const normalizedChildSections = Array.isArray(childSections)
      ? childSections
      : (Array.isArray(childStates) && childStates.length
        ? [{ id: "children", label: "", states: childStates }]
        : []);
    const childCount = normalizedChildSections.reduce(
      (sum, section) => sum + (Array.isArray(section?.states) ? section.states.length : 0),
      0
    );
    const hasChildren = childCount > 0;
    const isActiveOwner = runtimeState.activeSovereignCode === countryState.code;
    const isExpanded = hasChildren && (
      forceExpanded ||
      runtimeState.expandedInspectorReleaseParents.has(countryState.code)
    );
    let childrenToggle = null;

    const row = document.createElement("div");
    row.className = "list-row country-select-row";
    String(rowClassName || "").split(/\s+/).filter(Boolean).forEach((className) => {
      row.classList.add(className);
    });
    row.dataset.countryCode = countryState.code;
    const isSelected = runtimeState.selectedInspectorCountryCode === countryState.code;
    row.classList.toggle("is-selected", isSelected);
    row.classList.toggle("has-children", hasChildren);

    const main = document.createElement("button");
    main.type = "button";
    main.className = "country-select-main country-select-main-btn";
    main.setAttribute("aria-pressed", String(isSelected));
    main.addEventListener("click", () => {
      selectInspectorCountry(countryState.code);
    });

    const identity = getCountryHgoIdentity(countryState);
    const flag = document.createElement("img");
    flag.className = "hgo-identity-row-flag";
    flag.loading = "lazy";
    flag.decoding = "async";
    updateFlagImage(flag, identity, countryState.code);

    const title = document.createElement("div");
    title.className = "country-select-title";
    title.textContent = getCountryInspectorDisplayName(countryState, identity);

    const meta = document.createElement("div");
    meta.className = "country-select-meta";
    meta.textContent = getRowMetaText(countryState, {
      showDetails: isCountryInspectorDetailsVisible(),
      showRelationMeta,
    });
    meta.classList.toggle("hidden", !meta.textContent);

    const side = document.createElement("div");
    side.className = "country-select-side";

    let childrenMeta = null;
    if (hasChildren) {
      childrenMeta = document.createElement("div");
      childrenMeta.className = "country-children-meta";
      const metaCopy = document.createElement("span");
      metaCopy.className = "country-children-meta-copy";
      const countBadge = document.createElement("span");
      countBadge.className = "country-children-count";
      countBadge.textContent = String(childCount);
      const countLabel = document.createElement("span");
      countLabel.className = "country-children-meta-label";
      countLabel.textContent = t("Related Countries", "ui");
      metaCopy.appendChild(countBadge);
      metaCopy.appendChild(countLabel);
      childrenMeta.appendChild(metaCopy);

      if (!hideExpandToggle) {
        childrenToggle = document.createElement("button");
        childrenToggle.type = "button";
        childrenToggle.className = "country-action-btn country-children-toggle";
        setUiIcon(childrenToggle, isExpanded ? "chevron-down" : "chevron-right");
        childrenToggle.setAttribute("aria-label", `${childCount} ${t("Related Countries", "ui")}`);
        childrenToggle.setAttribute("aria-expanded", String(isExpanded));
        childrenToggle.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const previousToggleTop = childrenToggle.getBoundingClientRect().top;
          if (runtimeState.expandedInspectorReleaseParents.has(countryState.code)) {
            runtimeState.expandedInspectorReleaseParents.delete(countryState.code);
          } else {
            runtimeState.expandedInspectorReleaseParents.add(countryState.code);
          }
          renderList({
            restoreFocus: { type: "children", countryCode: countryState.code },
            anchorCountryCode: countryState.code,
            previousAnchorTop: previousToggleTop,
          });
        });
        childrenMeta.appendChild(childrenToggle);
      }
    }

    const swatch = document.createElement("span");
    swatch.className = "country-select-swatch";
    swatch.style.backgroundColor = getResolvedCountryColor(countryState);

    const identityLine = document.createElement("div");
    identityLine.className = "country-select-identity-line";
    identityLine.appendChild(flag);
    identityLine.appendChild(title);
    const badge = document.createElement("small");
    badge.className = "country-select-meta";
    badge.textContent = t("Annexed", "ui");
    badge.hidden = !suppressedCodes.has(countryState.code);
    side.appendChild(badge);
    identityLine.classList.toggle("has-hgo-flag", !flag.classList.contains("hidden"));
    main.appendChild(identityLine);
    main.appendChild(meta);
    row.appendChild(main);

    side.appendChild(swatch);
    row.appendChild(side);
    if (childrenMeta) {
      row.appendChild(childrenMeta);
    }

    if (!hasChildren) {
      if (registerRowRef) {
        registerCountryRowRef(countryState.code, {
          row,
          wrapper: null,
          main,
          flag,
          badge,
          swatch,
          title,
          meta,
          childrenToggle,
          showRelationMeta,
        });
      }
      parent.appendChild(row);
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "country-explorer-group country-select-card";
    wrapper.dataset.countryCode = countryState.code;
    wrapper.classList.toggle("is-selected", isSelected);
    wrapper.appendChild(row);

    if (isExpanded) {
      const childList = document.createElement("div");
      childList.className = "country-children";
      normalizedChildSections.forEach((section) => {
        if (section?.label) {
          const sectionLabel = document.createElement("div");
          sectionLabel.className = "inspector-mini-label";
          sectionLabel.textContent = section.label;
          childList.appendChild(sectionLabel);
        }
        (Array.isArray(section?.states) ? section.states : []).forEach((childState) => {
          renderCountrySelectRow(childList, childState, {
            showRelationMeta: false,
          });
        });
      });
      wrapper.appendChild(childList);
    }
    if (registerRowRef) {
      registerCountryRowRef(countryState.code, {
        row,
        wrapper,
        main,
        flag,
        badge,
        swatch,
        title,
        meta,
        childrenToggle,
        showRelationMeta,
      });
    }
    parent.appendChild(wrapper);
  };

  const getCountrySearchRank = (countryState, term, upperTerm) => {
    const displayName = String(countryState?.displayName || "").trim().toLowerCase();
    const name = String(countryState?.name || "").trim().toLowerCase();
    const code = String(countryState?.code || "").trim().toUpperCase();
    const subregion = String(countryState?.subregionDisplayLabel || "").trim().toLowerCase();
    const continent = String(countryState?.continentDisplayLabel || "").trim().toLowerCase();
    const identity = getCountryHgoIdentity(countryState);
    const hgoTokens = (identity?.searchTokens || [])
      .map((value) => String(value || "").trim().toLowerCase())
      .filter(Boolean);
    if (!displayName && !name && !code) return null;
    if (!(
      displayName.includes(term)
      || name.includes(term)
      || code.includes(upperTerm)
      || subregion.includes(term)
      || continent.includes(term)
      || hgoTokens.some((token) => token.includes(term))
    )) {
      return null;
    }
    if (code === upperTerm) return 0;
    if (displayName === term || name === term) return 1;
    if (hgoTokens.some((token) => token === term)) return 1;
    if (displayName.startsWith(term) || name.startsWith(term)) return 2;
    if (hgoTokens.some((token) => token.startsWith(term))) return 2;
    if (code.startsWith(upperTerm)) return 3;
    if (subregion.startsWith(term) || continent.startsWith(term)) return 4;
    return 5;
  };

  const buildInspectorSearchGroups = (countryStates, term, priorityOrderMap) => {
    const latestCountryStatesByCode = getLatestCountryStatesByCode();
    const upperTerm = String(term || "").trim().toUpperCase();
    const groupsByParentCode = new Map();

    const ensureSearchGroup = (parentState) => {
      const parentCode = normalizeCountryCode(parentState?.code);
      if (!parentCode) return null;
      if (!groupsByParentCode.has(parentCode)) {
        groupsByParentCode.set(parentCode, {
          parentState,
          parentMatched: false,
          parentSearchRank: null,
          matchedChildCodes: new Set(),
          bestRank: Number.MAX_SAFE_INTEGER,
        });
      }
      return groupsByParentCode.get(parentCode);
    };

    countryStates.forEach((countryState) => {
      const searchRank = getCountrySearchRank(countryState, term, upperTerm);
      if (searchRank === null) return;

      if (!countryState.releasable) {
        const group = ensureSearchGroup(countryState);
        if (!group) return;
        group.parentMatched = true;
        group.parentSearchRank = searchRank;
        group.bestRank = Math.min(group.bestRank, searchRank);
        return;
      }

      const parentState = (countryState.releasable || countryState.scenarioSubject) && countryState.parentOwnerTag
        ? latestCountryStatesByCode.get(countryState.parentOwnerTag)
        : null;
      if (!parentState) {
        const fallbackGroup = ensureSearchGroup(countryState);
        if (!fallbackGroup) return;
        fallbackGroup.parentMatched = true;
        fallbackGroup.parentSearchRank = searchRank;
        fallbackGroup.bestRank = Math.min(fallbackGroup.bestRank, searchRank);
        return;
      }

      const group = ensureSearchGroup(parentState);
      if (!group) return;
      group.matchedChildCodes.add(countryState.code);
      group.bestRank = Math.min(group.bestRank, searchRank);
    });

    return Array.from(groupsByParentCode.values())
      .map((group) => ({
        parentState: group.parentState,
        parentMatched: group.parentMatched,
        parentSearchRank: group.parentSearchRank,
        childSections: group.parentState?.releasable
          ? []
          : getCountryChildSectionsForParent(group.parentState.code, {
            matchedChildCodes: group.matchedChildCodes,
          }),
        bestRank: Number.isFinite(group.bestRank) ? group.bestRank : Number.MAX_SAFE_INTEGER,
      }))
      .sort((a, b) => {
        if (a.bestRank !== b.bestRank) return a.bestRank - b.bestRank;
        return compareInspectorCountries(a.parentState, b.parentState, priorityOrderMap);
      });
  };

  const renderCountrySearchResults = (countryStates, term, priorityOrderMap) => {
    const searchGroups = buildInspectorSearchGroups(countryStates, term, priorityOrderMap);
    if (!searchGroups.length) {
      list.appendChild(createEmptyNote(t("No matching countries", "ui")));
      return;
    }

    searchGroups.forEach((group) => {
      renderCountrySelectRow(list, group.parentState, {
        childSections: group.childSections,
        forceExpanded: group.childSections.some((section) => Array.isArray(section?.states) && section.states.length > 0),
        hideExpandToggle: group.childSections.some((section) => Array.isArray(section?.states) && section.states.length > 0),
        showRelationMeta: !!group.parentState?.releasable,
      });
    });
  };

  const ensureHgoIdentityDetail = () => {
    if (!countryInspectorSelected) return null;
    let detail = countryInspectorSelected.querySelector("[data-hgo-identity-detail]");
    if (!detail) {
      detail = document.createElement("div");
      detail.className = "hgo-identity-detail";
      detail.dataset.hgoIdentityDetail = "true";
      countryInspectorSelected.insertBefore(detail, countryInspectorSelected.firstElementChild);
    }
    return detail;
  };

  const getCountryProfile = (code) => {
    const scenarioId = runtimeState.activeScenarioId;
    if (!COUNTRY_PROFILE_SCENARIOS.includes(scenarioId)) return null;
    const doc = getLoadedCountryProfiles(scenarioId);
    if (!doc) {
      loadCountryProfiles(scenarioId).then((loaded) => {
        const selected = runtimeState.selectedInspectorCountryCode;
        if (loaded && runtimeState.activeScenarioId === scenarioId) {
          renderHgoIdentityDetail(getLatestCountryStatesByCode().get(selected));
        }
      });
      return null;
    }
    const profile = doc.countries[code];
    return profile ? { scenarioId, doc, profile } : null;
  };

  const getScenarioCapital = (code, cities = getEffectiveCityCollection()?.features || []) => {
    const override = runtimeState.capitalOverrides?.[code];
    return override
      ? cities.find((feature) => getCityOverrideId(feature) === override.cityId)
      : cities.find((feature) => feature.properties.__city_capital_tags?.includes(code));
  };

  const openSelectedCountryDossier = async (code, dossier, flagUrl) => {
    const { scenarioId, doc, profile } = dossier;
    const projectBinding = runtimeState.projectFileBinding;
    const { openCountryDossier } = await import("../country_dossier.js");
    const countryState = getLatestCountryStatesByCode().get(code);
    // 下载期间用户可能已换了国家或剧本。
    if (!countryState || runtimeState.activeScenarioId !== scenarioId || runtimeState.projectFileBinding !== projectBinding
      || runtimeState.selectedInspectorCountryCode !== code) return;
    const zh = runtimeState.currentLanguage === "zh";
    const capital = getScenarioCapital(code);
    const color = globalThis.d3.hcl(getDisplayCountryColor(countryState));
    // 国家色用在深色底上，过暗的颜色要提亮才看得出版图。
    color.l = Math.max(color.l, 50);
    const currentPolicies = () => getEffectivePolicies(profile, runtimeState.countryProfileOverrides, code, doc);
    const openingPolicies = getEffectivePolicies(profile, {}, code, doc);
    openCountryDossier({
      scenarioId, doc, profile, zh, flagUrl,
      name: getCountryInspectorDisplayName(countryState, getCountryHgoIdentity(countryState)),
      color: color.formatHex(),
      ...getDossierHeader(runtimeState, code, capital && cityLabel(capital)),
      reopen: () => openSelectedCountryDossier(code, dossier, flagUrl),
      // 标记按有效档位与开局档位的差异判断；导入的越界或等于开局的覆盖不算调整。
      editor: {
        getPolicies: currentPolicies,
        isAdjusted: (category) => currentPolicies()[category]?.[0] !== openingPolicies[category]?.[0],
        hasAdjustments: () => Object.entries(currentPolicies())
          .some(([category, value]) => value?.[0] !== openingPolicies[category]?.[0]),
        step: (category, delta) => {
          const position = currentPolicies()[category]?.[0];
          if (Number.isInteger(position)) setCountryPolicyLevel(code, category, position + delta);
        },
        reset: (category) => resetCountryPolicyLevel(code, category),
        resetAll: () => resetCountryPolicyLevels(code),
        undo: () => undoCountryPolicyChange(),
        redo: () => redoCountryPolicyChange(),
      },
      estimateFigures: () => estimateCountryFigures(runtimeState, { scenarioId, doc, code }),
      getTerritory: () => {
        const entries = [...(runtimeState.landIndex || [])].filter(([, feature]) => feature?.geometry);
        const owned = entries.filter(([id, feature]) =>
          callRuntimeHook(runtimeState, "resolveBorderIdentityFn", id, feature) === code).map(([, feature]) => feature);
        return { features: entries.map(([, feature]) => feature), owned };
      },
    });
  };

  const appendDossierSummary = (header, copy, { scenarioId, profile }) => {
    const party = getRulingParty(profile);
    const language = runtimeState.currentLanguage === "zh" ? "zh" : "en";
    if (party) {
      const line = document.createElement("span");
      line.className = "country-dossier-card-party";
      line.textContent = t("Opening ruling party · {name}", "ui", { name: party.name[language] });
      copy.appendChild(line);
    }
    const more = document.createElement("span");
    more.className = "country-dossier-card-more";
    more.textContent = `${t("Country details", "ui")} ›`;
    copy.appendChild(more);
    const leaderPath = getCountryProfileImagePath(scenarioId, profile.leader.portrait);
    if (leaderPath) {
      const leader = document.createElement("img");
      leader.className = "country-dossier-card-leader";
      leader.alt = "";
      setDataImageSource(leader, leaderPath);
      header.appendChild(leader);
    }
  };

  function renderHgoIdentityDetail(countryState) {
    const detail = ensureHgoIdentityDetail();
    if (!detail) return;
    const identity = countryState ? getCountryHgoIdentity(countryState) : null;
    const dossier = countryState ? getCountryProfile(countryState.code) : null;
    const hadFocus = document.activeElement?.parentElement === detail;
    detail.replaceChildren();
    if (!identity && !dossier) {
      detail.classList.add("hidden");
      return;
    }
    detail.classList.remove("hidden");

    const header = document.createElement(dossier ? "button" : "div");
    header.className = "hgo-identity-detail-header";
    const hgoFlagUrl = (dossier && getFlagTierUrl(identity, "full", { allowPreferredFallback: false }))
      || getFlagTierUrl(identity, "medium", { allowPreferredFallback: false })
      || getFlagTierUrl(identity, "full", { allowPreferredFallback: false })
      || getFlagTierUrl(identity, "small");
    const flagUrl = getUnificationFlag(runtimeState, countryState.code) || (!identity?.flag?.preferredVariantKey
      && getCountryProfileImagePath(dossier?.scenarioId, dossier?.profile.flag)) || hgoFlagUrl;
    if (flagUrl) {
      const flag = document.createElement("img");
      flag.className = "hgo-identity-detail-flag";
      setDataImageSource(flag, flagUrl);
      flag.alt = "";
      flag.setAttribute("aria-hidden", "true");
      flag.decoding = "async";
      header.appendChild(flag);
    }

    const copy = document.createElement("div");
    copy.className = "hgo-identity-detail-copy";
    const title = document.createElement("div");
    title.className = "hgo-identity-detail-title";
    title.textContent = getCountryInspectorDisplayName(countryState, identity);
    copy.appendChild(title);
    if (dossier) {
      header.type = "button";
      header.classList.add("country-dossier-card");
      header.addEventListener("click", () => openSelectedCountryDossier(countryState.code, dossier, flagUrl));
    }
    const showDetails = isCountryInspectorDetailsVisible();
    if (showDetails && identity) {
      const badges = document.createElement("div");
      badges.className = "hgo-identity-badges";
      appendHgoBadge(badges, getHgoMatchLabel(identity.matchKind), {
        tone: getHgoBadgeTone(identity.matchKind),
      });
      if (identity.targetTag && identity.targetTag !== identity.tag) {
        appendHgoBadge(badges, `${identity.tag} -> ${identity.targetTag}`, {
          tone: getHgoBadgeTone(identity.matchKind),
        });
      }
      copy.appendChild(badges);
    }
    header.appendChild(copy);
    if (dossier) appendDossierSummary(header, copy, dossier);
    detail.appendChild(header);
    if (hadFocus && dossier) header.focus({ preventScroll: true });
    if (!identity) return;

    const names = identity.hgoNames || {};
    if (showDetails && Object.keys(names).length > 0) {
      const namesList = document.createElement("div");
      namesList.className = "hgo-identity-name-list";
      Object.entries(names).forEach(([language, name]) => {
        const row = document.createElement("div");
        row.className = "hgo-identity-name-row";
        const key = document.createElement("span");
        key.className = "hgo-identity-name-lang";
        key.textContent = language;
        const value = document.createElement("span");
        value.className = "hgo-identity-name-value";
        value.textContent = name;
        row.appendChild(key);
        row.appendChild(value);
        namesList.appendChild(row);
      });
      detail.appendChild(namesList);
    }

    const variants = Array.isArray(identity.flag?.variants) ? identity.flag.variants : [];
    const hasBaseFlag = !!(identity.flag?.preferredBaseFlag || Object.keys(identity.flag?.base || {}).length > 0);
    if (!getUnificationFlag(runtimeState, countryState.code) && (hasBaseFlag || variants.length > 0)) {
      const countryCode = normalizeCountryCode(countryState?.code || identity.sourceTag || identity.tag || "");
      const selectedVariantKey = identity.flag?.preferredVariantKey || "";
      const options = [
        ...(hasBaseFlag ? [{
          key: "",
          label: t(dossier?.profile.flag ? "Scenario default" : "Base flag", "ui"),
        }] : []),
        ...variants.map((variant) => ({
          key: variant.key,
          label: formatHgoVariantLabel(variant.variantSource || variant.label || variant.key),
        })),
      ];
      const selectedOption = options.find((option) => option.key === selectedVariantKey) || options[0];
      const picker = document.createElement("div");
      picker.className = "hgo-identity-variant-picker";
      const label = document.createElement("label");
      label.className = "hgo-identity-variant-label";
      label.textContent = t("Flag option", "ui");
      const control = document.createElement("div");
      control.className = "hgo-identity-variant-control";
      const select = document.createElement("select");
      select.className = "hgo-identity-variant-select";
      options.forEach((option) => {
        const node = document.createElement("option");
        node.value = option.key;
        node.textContent = option.label || option.key || t("Base flag", "ui");
        select.appendChild(node);
      });
      select.value = selectedOption?.key || "";
      select.addEventListener("change", function handleHgoVariantChange() {
        const nextKey = String(select.value || "").trim();
        ensureHgoIdentitySettings(runtimeState);
        setHgoIdentityVariantSelectionState(runtimeState, countryCode, nextKey);
        onHgoIdentitySettingsChange?.();
      });
      control.appendChild(select);
      label.appendChild(control);
      picker.appendChild(label);
      detail.appendChild(picker);
    }

    if (showDetails && identity.paletteColor) {
      const palette = document.createElement("div");
      palette.className = "hgo-identity-palette-row";
      const swatch = document.createElement("span");
      swatch.className = "hgo-identity-palette-swatch";
      swatch.style.backgroundColor = identity.paletteColor;
      const label = document.createElement("span");
      label.textContent = `${t("HGO color", "ui")} `;
      const value = document.createElement("code");
      value.textContent = identity.paletteColor;
      label.appendChild(value);
      palette.appendChild(swatch);
      palette.appendChild(label);
      detail.appendChild(palette);
    }
  }

  const getInspectorScrollContainer = () => list?.closest?.(".editor-task-body") || list;

  const keepInspectorAnchorAtSamePosition = (nextElement, previousTop = null) => {
    if (!nextElement || previousTop == null) return;
    const scrollContainer = getInspectorScrollContainer();
    if (!scrollContainer) return;
    const nextTop = nextElement.getBoundingClientRect().top;
    scrollContainer.scrollTop += nextTop - previousTop;
  };

  const restoreInspectorFocus = (focusTarget) => {
    if (!focusTarget) return;
    let element = null;
    if (focusTarget.type === "group") {
      element = list?.querySelector(`[data-inspector-group-key="${focusTarget.groupKey}"]`);
    } else if (focusTarget.type === "children") {
      const refs = countryRowRefsByCode.get(normalizeCountryCode(focusTarget.countryCode)) || [];
      element = refs.find((ref) => ref.childrenToggle)?.childrenToggle || null;
    }
    element?.focus?.({ preventScroll: true });
  };

  const getInspectorFocusTarget = () => {
    const activeElement = globalThis.document?.activeElement;
    if (!activeElement || !list?.contains?.(activeElement)) return null;
    if (activeElement.classList?.contains("country-explorer-header")) {
      const groupKey = activeElement.dataset?.inspectorGroupKey;
      return groupKey ? { type: "group", groupKey } : null;
    }
    if (activeElement.classList?.contains("country-children-toggle")) {
      const countryCode = activeElement.closest?.(".country-select-row")?.dataset?.countryCode;
      return countryCode ? { type: "children", countryCode } : null;
    }
    return null;
  };

  const renderGroupedCountryExplorer = (countryStates) => {
    const latestCountryStatesByCode = getLatestCountryStatesByCode();
    const hasCountryGrouping =
      Array.isArray(runtimeState.countryGroupsData?.continents) &&
      runtimeState.countryGroupsData.continents.length > 0;

    if (!hasCountryGrouping) {
      countryStates.forEach((countryState) => {
        renderCountrySelectRow(list, countryState, {
          childSections: getCountryChildSectionsForParent(countryState.code),
        });
      });
      return;
    }

    const groupedEntries = buildCountryColorTree(countryStates);
    ensureInitialInspectorExpansion(groupedEntries);
    const fragment = document.createDocumentFragment();

    groupedEntries.forEach((continent) => {
      const countries = continent.countries
        .map((entry) => latestCountryStatesByCode.get(entry.code))
        .filter(Boolean);

      if (!countries.length) return;

      const groupKey = getInspectorGroupExpansionKey(continent.id);
      const isOpen = runtimeState.expandedInspectorContinents.has(groupKey);

      const group = document.createElement("div");
      group.className = "country-explorer-group";

      const header = document.createElement("button");
      header.type = "button";
      header.className = "inspector-accordion-btn country-explorer-header";
      header.dataset.inspectorGroupKey = groupKey;
      header.setAttribute("aria-expanded", String(isOpen));
      header.addEventListener("click", () => {
        const previousHeaderTop = header.getBoundingClientRect().top;
        setInspectorContinentExpandedState(runtimeState, groupKey, !isOpen);
        renderList({
          anchorGroupKey: groupKey,
          previousHeaderTop,
          restoreFocus: { type: "group", groupKey },
        });
      });

      const heading = document.createElement("div");
      heading.className = "country-explorer-heading";

      const title = document.createElement("div");
      title.className = "country-row-title";
      title.textContent = `${continent.displayLabel} (${countries.length})`;

      const chevron = document.createElement("span");
      chevron.className = "inspector-mini-label";
      setUiIcon(chevron, isOpen ? "chevron-down" : "chevron-right");

      heading.appendChild(title);
      header.appendChild(heading);
      header.appendChild(chevron);
      group.appendChild(header);

      if (isOpen) {
        const groupList = document.createElement("div");
        groupList.className = "country-explorer-list";
        countries.forEach((countryState) => {
          renderCountrySelectRow(groupList, countryState, {
            childSections: getCountryChildSectionsForParent(countryState.code),
          });
        });
        group.appendChild(groupList);
      }

      fragment.appendChild(group);
    });

    list.appendChild(fragment);
  };

  let inspectorBreadcrumb = null;
  const renderInspectorBreadcrumb = (countryState) => {
    if (!inspectorBreadcrumb) {
      inspectorBreadcrumb = document.createElement("nav");
      inspectorBreadcrumb.className = "inspector-selection-breadcrumb";
      countryInspectorSelected.insertBefore(inspectorBreadcrumb, countryInspectorSelected.firstElementChild);
    }
    inspectorBreadcrumb.replaceChildren();
    const level = runtimeState.inspectorSelectionLevel;
    inspectorBreadcrumb.hidden = !countryState || (level !== "group" && level !== "feature");
    if (inspectorBreadcrumb.hidden) return;
    inspectorBreadcrumb.setAttribute("aria-label", t("Inspector selection path"));
    const addCrumb = (label, onClick) => {
      if (inspectorBreadcrumb.children.length) {
        const separator = document.createElement("span");
        separator.textContent = "›";
        separator.setAttribute("aria-hidden", "true");
        inspectorBreadcrumb.appendChild(separator);
      }
      const crumb = document.createElement(onClick ? "button" : "span");
      crumb.textContent = label;
      if (onClick) {
        crumb.type = "button";
        crumb.addEventListener("click", onClick);
      } else {
        crumb.setAttribute("aria-current", "page");
      }
      inspectorBreadcrumb.appendChild(crumb);
    };
    addCrumb(getCountryInspectorDisplayName(countryState), () => selectInspectorCountry(countryState.code));
    const featureId = level === "feature" ? runtimeState.inspectorSelectionFeatureId : runtimeState.inspectorHighlightFeatureIds[0];
    const group = resolveInspectorGroup(countryState.code, featureId);
    if (group) addCrumb(group.label, level === "feature" ? () => stepUpInspectorSelection() : null);
    if (level === "feature") addCrumb(getInspectorFeatureLabel(featureId), null);
  };

  // 时代地名：剧本里有改名城市时，检查器给出与外观同源的"显示现代名称"开关；
  // 开启后，选中大区或地块时列出其中改名城市的今名对照。
  let modernNamesBlock = null;
  let modernNamesToggle = null;
  let modernNamesList = null;
  const renderInspectorModernPlaceNames = (countryState) => {
    const available = !!countryState && hasScenarioRenamedPlaces();
    if (!available) {
      if (modernNamesBlock) modernNamesBlock.hidden = true;
      return;
    }
    if (!modernNamesBlock) {
      modernNamesBlock = document.createElement("div");
      modernNamesBlock.className = "inspector-modern-names";
      const label = document.createElement("label");
      label.className = "toggle-label";
      modernNamesToggle = document.createElement("input");
      modernNamesToggle.type = "checkbox";
      modernNamesToggle.className = "checkbox-input";
      modernNamesToggle.id = "inspectorShowModernPlaceNames";
      modernNamesToggle.addEventListener("change", (event) => setShowModernPlaceNames(!!event.target.checked));
      const text = document.createElement("span");
      text.dataset.modernNamesLabel = "true";
      label.append(modernNamesToggle, text);
      modernNamesList = document.createElement("ul");
      modernNamesList.className = "inspector-modern-names-list";
      modernNamesBlock.append(label, modernNamesList);
      const siblings = Array.from(countryInspectorSelected.children || []);
      const anchor = siblings[siblings.indexOf(ensureHgoIdentityDetail()) + 1] || null;
      countryInspectorSelected.insertBefore(modernNamesBlock, anchor);
    }
    modernNamesBlock.hidden = false;
    modernNamesBlock.querySelector("[data-modern-names-label]").textContent = t("Show modern place names", "ui");
    const enabled = !!runtimeState.showModernPlaceNames;
    modernNamesToggle.checked = enabled;
    modernNamesList.replaceChildren();
    const level = runtimeState.inspectorSelectionLevel;
    modernNamesList.hidden = !enabled || (level !== "group" && level !== "feature");
    if (modernNamesList.hidden) return;
    const language = runtimeState.currentLanguage === "zh" ? "zh" : "en";
    const featureIds = level === "feature"
      ? [runtimeState.inspectorSelectionFeatureId]
      : (resolveInspectorGroup(countryState.code, runtimeState.inspectorHighlightFeatureIds[0])?.children || []);
    const { entries, total } = getRenamedPlacesInFeatures(featureIds);
    const addLine = (textContent, className = "") => {
      const item = document.createElement("li");
      if (className) item.className = className;
      item.textContent = textContent;
      modernNamesList.appendChild(item);
    };
    if (!entries.length) {
      addLine(t("No renamed places in this selection", "ui"), "is-empty");
      return;
    }
    entries.forEach(({ eraName, modernName }) => addLine(formatModernPlaceName(eraName, modernName, language)));
    if (total > entries.length) {
      const rest = total - entries.length;
      addLine(language === "zh" ? `另有 ${rest} 处` : `${rest} more`, "is-more");
    }
  };

  const resetButton = countryInspectorSelected?.querySelector("#resetCountryOverrides");
  const unregisterButton = countryInspectorSelected?.querySelector("#unregisterProjectCountry");
  const nameInput = countryInspectorSelected?.querySelector("#countryNameOverride");
  const statusText = countryInspectorSelected?.querySelector("#countryLabelStatus");
  const cities = countryInspectorSelected?.querySelector("#countryCities");
  const picker = cities?.querySelector("#inspectorCity");
  const cityName = cities?.querySelector("#cityNameOverride");
  const hidden = cities?.querySelector("#inspectorCityHidden");
  const capitalRow = cities?.querySelector("#inspectorCapital");
  const capitalActions = cities?.querySelector("#capitalActions");
  const capitalStatus = cities?.querySelector("#capitalStatus");
  const capitalOutside = cities?.querySelector("#capitalOutside");
  const setCapital = cities?.querySelector("#setCapital");
  const resetCapital = cities?.querySelector("#resetCapital");
  const clearCapital = cities?.querySelector("#clearCapital");
  const largestCapital = cities?.querySelector("#largestCapital");
  const deleteCity = cities?.querySelector("#deleteCapitalCity");
  const placementName = cities?.querySelector("#capitalCityName");
  const placeCapital = cities?.querySelector("#placeCapital");
  const pickHint = cities?.querySelector("#capitalPickHint");
  let placementTag = "";

  function cityLabel(feature) {
    const id = getCityOverrideId(feature);
    const p = feature.properties;
    const language = runtimeState.currentLanguage === "zh" ? "zh" : "en";
    return runtimeState.cityNameOverrides?.[id]?.[language] || p.__city_display_name_override?.[language]
      || p.__city_locale?.[language] || p[`label_${language}`] || p[`name_${language}`] || p.name || id;
  }

  function syncPlacement() {
    const picking = runtimeState.mapPointPicker?.active && runtimeState.mapPointPicker.purpose === "capital"
      && placementTag === runtimeState.selectedInspectorCountryCode;
    placeCapital.textContent = t(picking ? "Cancel" : "Place capital on map…", "ui");
    placeCapital.disabled = !picking && !placementName.value.trim();
    pickHint.hidden = !picking;
  }

  function syncCityFields() {
    const id = picker.value;
    const language = runtimeState.currentLanguage === "zh" ? "zh" : "en";
    const entry = runtimeState.cityNameOverrides?.[id];
    cityName.disabled = hidden.disabled = !id;
    const selected = picker.selectedOptions[0];
    deleteCity.hidden = selected?.dataset.source !== "project";
    cityName.placeholder = selected?.dataset.name || "";
    setCapital.disabled = !id || selected?.dataset.outside === "true";
    setCapital.title = selected?.dataset.outside === "true" ? t("Choose a city within this country", "ui") : "";
    if (cityName !== document.activeElement || cityName.dataset.id !== id || cityName.dataset.language !== language) {
      cityName.value = entry?.[language] || "";
      cityName.dataset.id = id;
      cityName.dataset.language = language;
    }
    hidden.checked = entry?.hidden === true;
  }
  function renderCities() {
    if (!cities?.open) return;
    const code = runtimeState.selectedInspectorCountryCode;
    const collection = getEffectiveCityCollection();
    const features = collection?.features || [];
    const previous = picker.value;
    const scenario = !!runtimeState.activeScenarioId;
    // 「设为首都」挪进了「编辑城市」组，不再随首都操作区一起隐藏，这里单独跟随剧本状态。
    capitalRow.hidden = capitalActions.hidden = setCapital.hidden = !scenario;
    let entries;
    let capital;
    if (scenario) {
      entries = listCountryCities(runtimeState, code, { cityCollection: collection });
      const override = runtimeState.capitalOverrides?.[code];
      capital = getScenarioCapital(code, features);
      const source = override ? (override.cityId === null ? "Explicitly no capital" : "Project setting")
        : (capital ? "Scenario default" : "Not set");
      capitalStatus.textContent = [capital && cityLabel(capital), t(source, "ui")].filter(Boolean).join(" · ");
      capitalOutside.hidden = !capital || entries.some(entry => entry.feature === capital && entry.inTerritory);
      resetCapital.disabled = !override;
      resetCapital.hidden = isProjectCountry(runtimeState, code);
      largestCapital.disabled = !entries.some(entry => entry.inTerritory);
      if (placementName.dataset.code !== code) {
        placementName.value = "";
        placementName.dataset.code = code;
      }
      syncPlacement();
    } else {
      const members = new Set(getCountryMemberIds(runtimeState, code));
      entries = features.filter(({ properties: p }) => {
        const host = p.__city_host_feature_id || p.host_feature_id;
        return host ? members.has(host) : normalizeCountryCode(p.__city_country_code || p.country_code) === code;
      }).map(feature => ({ id: getCityOverrideId(feature), feature, inTerritory: true }));
    }
    const options = entries.map(({ id, feature, inTerritory, hostless }) => {
      const name = cityLabel(feature);
      const label = inTerritory || hostless ? name : t("{name} (outside territory)", "ui", { name });
      const option = new Option(feature === capital ? `★ ${label}` : label, id);
      option.dataset.name = name;
      option.dataset.source = feature.properties.__city_source;
      option.dataset.outside = String(!inTerritory);
      return option;
    });
    picker.replaceChildren(...options);
    if (options.some(option => option.value === previous)) picker.value = previous;
    syncCityFields();
  }
  function editCity(id, field, value) {
    if (!id) return;
    const before = captureHistoryState({ cityNameOverrides: true });
    if (!setCityNameOverride(runtimeState, id, field, value)) return;
    pushHistoryEntry({ kind: "city-name", before, after: captureHistoryState({ cityNameOverrides: true }) });
    markDirty("city-name");
    flushSidebarRender("city-name");
    renderCities();
  }
  const convertButton = countryInspectorSelected?.querySelector("#convertCountryLabel");
  const territoryText = countryInspectorSelected?.querySelector("#countryTerritoryStats");
  const politicalFields = countryInspectorSelected?.querySelector("#countryPoliticalFields");
  const allianceSelect = politicalFields?.querySelector("#countryAlliance");
  const ideologySelect = politicalFields?.querySelector("#countryIdeology");
  const newAllianceFields = politicalFields?.querySelector("#newAllianceFields");
  const allianceName = politicalFields?.querySelector("#newAllianceName");
  const allianceColor = politicalFields?.querySelector("#newAllianceColor");
  const colorConflict = politicalFields?.querySelector("#allianceColorConflict");
  const createAlliance = politicalFields?.querySelector("#createCountryAlliance");
  const deleteAlliance = politicalFields?.querySelector("#deleteCountryAlliance");
  let draftCountry = "";
  let draftScenario = "";

  function updateAllianceForm() {
    const name = allianceName.value.trim();
    const color = allianceColor.value;
    colorConflict.hidden = !!normalizeCustomAlliance({ name: name || "-", color }, runtimeState.politicalAlliances);
    createAlliance.disabled = !name || !colorConflict.hidden;
  }

  function renderPoliticalFields(tag) {
    if (!politicalFields) return;
    const scenario = runtimeState.activeScenarioId;
    politicalFields.hidden = !scenario || !tag;
    if (draftCountry !== tag || draftScenario !== scenario) {
      draftCountry = "";
      allianceName.value = "";
      allianceColor.value = allianceColor.defaultValue;
    }
    if (politicalFields.hidden) return;
    const overrides = runtimeState.politicalOverrides;
    const entry = Object.hasOwn(overrides, tag) ? overrides[tag] : undefined;
    const defaults = getPoliticalIdentity({
      activeScenarioId: scenario,
      scenarioBundleCacheById: runtimeState.scenarioBundleCacheById,
      scenarioCountriesByTag: runtimeState.scenarioCountriesByTag,
      politicalOverrides: entry ? { ...overrides, [tag]: {} } : overrides,
    }, tag);
    const defaultAlliance = defaults.alliance ? getAllianceOption(runtimeState, defaults.alliance).label : t("Unaligned", "ui");
    const defaultIdeology = defaults.ideology
      ? getIdeologyOption(defaults.ideology, runtimeState.currentLanguage === "zh").label : t("Not set", "ui");
    const ideologySource = defaults.ideologySource === "inherited" ? "Inherited from parent ({value})" : "Scenario default ({value})";
    const alliances = listAllianceOptions(runtimeState);
    allianceSelect.replaceChildren(
      new Option(t("Scenario default ({value})", "ui", { value: defaultAlliance }), ""),
      new Option(t("Unaligned", "ui"), ":unaligned"),
      ...alliances.map(({ label, id }) => new Option(label, id)),
    );
    if (entry?.alliance && !alliances.some(({ id }) => id === entry.alliance)) {
      allianceSelect.appendChild(new Option(entry.alliance, entry.alliance));
    }
    const newOption = new Option(t("New alliance…", "ui"), ":new");
    newOption.disabled = Object.keys(runtimeState.politicalAlliances).length >= MAX_CUSTOM_ALLIANCES;
    allianceSelect.appendChild(newOption);
    if (newOption.disabled) draftCountry = "";
    allianceSelect.value = draftCountry ? ":new" : entry?.alliance === null ? ":unaligned" : entry?.alliance || "";
    newAllianceFields.hidden = !draftCountry;
    deleteAlliance.hidden = !alliances.some(option => option.custom && option.id === allianceSelect.value);
    if (draftCountry) updateAllianceForm();
    ideologySelect.replaceChildren(
      new Option(t(ideologySource, "ui", { value: defaultIdeology }), ""),
      ...listIdeologyOptions(runtimeState, tag).map(({ label, id }) => new Option(label, id)),
    );
    ideologySelect.value = entry?.ideology || "";
  }
  const territoryAreas = new WeakMap();
  let territoryUpdatePending = false;
  let territoryKey = [], statsByCode, gains, losses;
  function scheduleTerritoryStats() {
    if (territoryUpdatePending || !territoryText || !runtimeState.selectedInspectorCountryCode) return;
    territoryUpdatePending = true;
    requestAnimationFrame(() => {
      territoryUpdatePending = false;
      updateTerritoryStats();
      if (locateButton && runtimeState.selectedInspectorCountryCode) updateCountryLocateState(runtimeState.selectedInspectorCountryCode);
    });
  }
  function updateTerritoryStats() {
    const code = runtimeState.selectedInspectorCountryCode;
    if (!territoryText || !code) return;
    const key = [runtimeState.activeScenarioId, runtimeState.landData?.features, runtimeState.colorRevision,
      runtimeState.scenarioBaselineOwnersByFeatureId, runtimeState.scenarioCountriesByTag,
      runtimeState.sovereignBaseColors];
    if (key.some((value, i) => value !== territoryKey[i]) || !statsByCode) {
      gains = new Map();
      losses = new Map();
      const record = (table, owner, other) => {
        if (!table.has(owner)) table.set(owner, new Map());
        const counts = table.get(owner);
        counts.set(other, (counts.get(other) || 0) + 1);
      };
      const stats = collectOwnerStats(runtimeState, { mode: "country-area" }, {
        measureArea(feature) {
          const geometry = feature.geometry ?? feature;
          if (!territoryAreas.has(geometry)) {
            const area = globalThis.d3.geoArea(feature);
            territoryAreas.set(geometry, Math.min(area, 4 * Math.PI - area));
          }
          return territoryAreas.get(geometry);
        },
        onOwner(actual, origin) {
          if (origin && actual !== origin) {
            record(gains, actual, origin);
            record(losses, origin, actual);
          }
        },
      });
      statsByCode = new Map(stats.map(entry => [entry.code, entry]));
      territoryKey = key;
    }
    const stat = statsByCode.get(code);
    const gained = gains.get(code) || new Map(), lost = losses.get(code) || new Map();
    const total = counts => [...counts.values()].reduce((sum, count) => sum + count, 0);
    const partners = counts => [...counts].map(([other, count]) => `${getOwnershipDisplayName(other)} × ${count}`).join(", ");
    const chunked = runtimeState.activeScenarioManifest?.detail_chunk_manifest_url
      || runtimeState.scenarioBundleCacheById?.[runtimeState.activeScenarioId]?.chunkRegistry;
    const summary = t("{count} regions · approx. {area} km² · gained {gained} / lost {lost}", "ui", {
      count: stat?.featureCount || 0, area: Math.round((stat?.area || 0) * 6371 ** 2).toLocaleString(runtimeState.currentLanguage),
      gained: total(gained), lost: total(lost),
    });
    territoryText.textContent = [summary, chunked && t("Loaded regions only", "ui"),
      gained.size > 0 && t("From {countries}", "ui", { countries: partners(gained) }),
      lost.size > 0 && t("To {countries}", "ui", { countries: partners(lost) }),
    ].filter(Boolean).join(" · ");
  }
  function updateLabelStatus() {
    const code = runtimeState.selectedInspectorCountryCode;
    if (code && statusText) {
      const status = getCountryLabelStatus(code);
      const noReference = status === "Does not fit or is obscured in this view"
        && (runtimeState.scenarioCountriesByTag?.[code]?.releasable || isProjectCountry(runtimeState, code))
        && !getCountryMemberIds(runtimeState, code).length;
      let text = t(status, "ui");
      if (noReference) {
        text = statsByCode?.get(code)?.featureCount
          ? t("Country name not displayed. Use manual map text.", "ui")
          : t(isProjectCountry(runtimeState, code) ? "No reference territory." : "No reference territory. Release to generate a country name.", "ui");
      }
      if (statusText.textContent !== text) statusText.textContent = text;
    }
  }
  const resetCount = resetButton?.querySelector("[data-reset-count]");
  const updateResetCount = () => {
    if (!resetButton) return;
    const count = getCountryOverrideIds(runtimeState, runtimeState.selectedInspectorCountryCode).length;
    resetCount.textContent = `(${count})`;
    resetButton.disabled = count === 0;
  };

  let locateButton, territoryHint;
  const updateCountryLocateState = (code) => {
    const { memberIds } = getEffectiveCountryMembership(runtimeState, code);
    const ids = getCountryLocateIds(runtimeState, code, memberIds);
    locateButton.disabled = !ids.length;
    territoryHint.hidden = !!ids.length;
    territoryHint.textContent = ids.length ? "" : memberIds.length
      ? t("Region is not loaded yet.", "ui") : t("No current territory", "ui");
    return ids;
  };

  const renderCountryLocateButton = (code) => {
    if (!locateButton) {
      locateButton = document.createElement("button");
      locateButton.type = "button";
      locateButton.className = "sidebar-action-secondary";
      locateButton.dataset.i18n = "Locate on Map";
      locateButton.addEventListener("click", () => {
        const ids = updateCountryLocateState(runtimeState.selectedInspectorCountryCode);
        const features = ids.map(id => runtimeState.landIndex.get(id));
        if (features.length) focusLandFeatures(features, focusGeoBounds);
      });
      // 与「恢复本国原色」并排放在国名分组里；没有这一行时退回表单末尾。
      const quickActions = countryInspectorSelected.querySelector("#countryQuickActions");
      territoryHint = document.createElement("p");
      territoryHint.className = "inspector-form-hint";
      if (quickActions) {
        quickActions.prepend(locateButton);
        quickActions.after(territoryHint);
      } else {
        countryInspectorSelected.append(locateButton, territoryHint);
      }
    }
    locateButton.textContent = t("Locate on Map", "ui");
    updateCountryLocateState(code);
  };

  const renderCountryInspectorDetail = () => {
    if (!countryInspectorSelected) return;
    incrementSidebarCounter?.("inspectorRenders");

    updateScenarioInspectorLayout();

    const latestCountryStatesByCode = getLatestCountryStatesByCode();
    const selectedCode = ensureSelectedInspectorCountry();
    if (placementTag && placementTag !== selectedCode && runtimeState.mapPointPicker?.purpose === "capital") {
      cancelMapPointPick();
    }
    onSelectedCountryRendered?.(selectedCode || "");
    const countryState = selectedCode ? latestCountryStatesByCode.get(selectedCode) : null;
    renderPoliticalFields(countryState ? selectedCode : "");
    const isEmpty = !countryState;
    const project = isProjectCountry(runtimeState, selectedCode);
    if (unregisterButton) unregisterButton.hidden = !project;
    renderSelectedLandCountryQuickTab();

    if (countryInspectorDetail) {
      countryInspectorDetail.classList.toggle("hidden", isEmpty);
    }
    countryInspectorSelected.classList.toggle("hidden", isEmpty);

    if (!countryState) {
      if (countryInspectorColorRow) {
        countryInspectorColorRow.classList.add("hidden");
      }
      if (countryInspectorColorInput) {
        countryInspectorColorInput.disabled = true;
        countryInspectorColorInput.style.removeProperty("left");
        countryInspectorColorInput.style.removeProperty("top");
      }
      renderHgoIdentityDetail(null);
      renderInspectorBreadcrumb(null);
      renderInspectorModernPlaceNames(null);
      setCountryInspectorColorPickerOpen(false);
      scheduleAdaptiveInspectorHeights();
      return;
    }

    renderHgoIdentityDetail(countryState);
    if (nameInput && (nameInput !== document.activeElement || nameInput.dataset.code !== selectedCode ||
      nameInput.dataset.language !== runtimeState.currentLanguage)) {
      nameInput.dataset.code = selectedCode;
      nameInput.dataset.language = runtimeState.currentLanguage;
      if (project) nameInput.setAttribute("maxlength", "120");
      else nameInput.removeAttribute("maxlength");
      nameInput.defaultValue = getCountryInspectorDisplayName(countryState, getCountryHgoIdentity(countryState));
      nameInput.value = nameInput.defaultValue;
    }
    updateTerritoryStats();
    updateLabelStatus();
    renderInspectorBreadcrumb(countryState);
    renderInspectorModernPlaceNames(countryState);
    renderCountryLocateButton(selectedCode);
    if (cities) cities.hidden = false;
    renderCities();
    updateResetCount();

    if (countryInspectorColorRow) {
      countryInspectorColorRow.classList.toggle("hidden", !project);
    }
    if (countryInspectorColorInput) {
      countryInspectorColorInput.disabled = !project;
      if (project) {
        countryInspectorColorInput.value = getDisplayCountryColor(countryState);
        if (countryInspectorColorSwatch) countryInspectorColorSwatch.style.backgroundColor = countryInspectorColorInput.value;
      }
      countryInspectorColorInput.style.removeProperty("left");
      countryInspectorColorInput.style.removeProperty("top");
    }
    setCountryInspectorColorPickerOpen(false);
    scheduleAdaptiveInspectorHeights();
  };

  const renderList = ({
    anchorGroupKey = "",
    previousHeaderTop = null,
    restoreFocus = null,
    anchorCountryCode = "",
    previousAnchorTop = null,
  } = {}) => {
    const preservedFocusTarget = getInspectorFocusTarget();
    incrementSidebarCounter?.("fullListRenders");
    updateScenarioInspectorLayout();
    const term = getSearchTerm();
    const entries = getDynamicCountryEntries();
    const countryStates = entries.map((entry, entryIndex) => createCountryInspectorState(entry, entryIndex));
    const visibleCountryStates = countryStates.filter((countryState) => !countryState?.hiddenFromCountryList);
    const topLevelCountryStates = buildInspectorTopLevelCountryEntries(visibleCountryStates);
    const priorityOrderMap = getPriorityCountryOrderMap();
    const selectedCode = runtimeState.selectedInspectorCountryCode;
    if (isProjectCountry(runtimeState, selectedCode) && !getLatestCountryStatesByCode().has(selectedCode)) {
      setInspectorContinentExpandedState(runtimeState, getInspectorGroupExpansionKey("project_countries"), true);
    }
    setLatestCountryStatesByCode(new Map(countryStates.map((countryState) => [countryState.code, countryState])));
    countryRowRefsByCode.clear();
    syncAnnexationBadges();
    ensureSelectedInspectorCountry();
    renderHgoIdentityControls(visibleCountryStates);
    renderSelectedLandCountryQuickTab();
    list.replaceChildren();

    if (!visibleCountryStates.length) {
      list.appendChild(createEmptyNote(t("No countries available", "ui")));
      renderCountryInspectorDetail();
      scheduleAdaptiveInspectorHeights();
      return;
    }

    if (term) {
      renderCountrySearchResults(visibleCountryStates, term, priorityOrderMap);
    } else {
      renderGroupedCountryExplorer(topLevelCountryStates);
      const nextHeader = anchorGroupKey
        ? list.querySelector(`[data-inspector-group-key="${anchorGroupKey}"]`)
        : null;
      keepInspectorAnchorAtSamePosition(nextHeader, previousHeaderTop);
    }

    if (anchorCountryCode && previousAnchorTop != null) {
      const refs = countryRowRefsByCode.get(normalizeCountryCode(anchorCountryCode)) || [];
      keepInspectorAnchorAtSamePosition(
        refs.find((ref) => ref.childrenToggle)?.childrenToggle || null,
        previousAnchorTop,
      );
    }
    renderCountryInspectorDetail();
    callRuntimeHook(runtimeState, "renderPresetTreeFn");
    callRuntimeHook(runtimeState, "updateWorkspaceStatusFn");
    scheduleAdaptiveInspectorHeights();
    restoreInspectorFocus(restoreFocus || preservedFocusTarget);
  };

  const refreshCountryRows = ({
    countryCodes = [],
    refreshInspector = true,
    refreshPresetTree = false,
    forceAll = false,
  } = {}) => {
    const latestCountryStatesByCode = getLatestCountryStatesByCode();
    const normalizedCodes = Array.from(new Set(
      (Array.isArray(countryCodes) ? countryCodes : [])
        .map((code) => normalizeCountryCode(code))
        .filter(Boolean)
    ));
    const selectedCode = normalizeCountryCode(runtimeState.selectedInspectorCountryCode);
    if (selectedCode) normalizedCodes.push(selectedCode);
    const targetCodes = forceAll || !normalizedCodes.length
      ? Array.from(countryRowRefsByCode.keys())
      : Array.from(new Set(normalizedCodes));

    targetCodes.forEach((countryCode) => {
      const refs = countryRowRefsByCode.get(countryCode) || [];
      const countryState = latestCountryStatesByCode.get(countryCode);
      if (!countryState || !refs.length) return;
      refs.forEach((ref) => syncCountryRowVisuals(ref, countryState));
    });
    incrementSidebarCounter?.("rowRefreshes", targetCodes.length || 1);

    if (refreshInspector) {
      renderCountryInspectorDetail();
    }
    if (refreshPresetTree) {
      callRuntimeHook(runtimeState, "renderPresetTreeFn");
    }
    callRuntimeHook(runtimeState, "updateWorkspaceStatusFn");
    scheduleAdaptiveInspectorHeights();
  };

  const bindEvents = () => {
    if (politicalFields && !politicalFields.dataset.bound) {
      const selectedTag = () => runtimeState.selectedInspectorCountryCode;
      allianceSelect.addEventListener("change", () => {
        const tag = selectedTag();
        const value = allianceSelect.value;
        draftCountry = value === ":new" ? tag : "";
        draftScenario = runtimeState.activeScenarioId;
        if (!value) resetCountryPolitical(tag, "alliance");
        else if (!draftCountry) setCountryAlliance(tag, value === ":unaligned" ? null : value);
        renderPoliticalFields(tag);
      });
      ideologySelect.addEventListener("change", () => {
        const tag = selectedTag();
        if (ideologySelect.value) setCountryIdeology(tag, ideologySelect.value);
        else resetCountryPolitical(tag, "ideology");
        renderPoliticalFields(tag);
      });
      allianceName.addEventListener("input", updateAllianceForm);
      allianceColor.addEventListener("input", updateAllianceForm);
      createAlliance.addEventListener("click", () => {
        const id = createCustomAlliance({ name: allianceName.value, color: allianceColor.value });
        if (!id) return;
        draftCountry = "";
        setCountryAlliance(selectedTag(), id);
        renderPoliticalFields(selectedTag());
      });
      deleteAlliance.addEventListener("click", () => {
        deleteCustomAlliance(allianceSelect.value);
        renderPoliticalFields(selectedTag());
      });
      politicalFields.dataset.bound = "true";
    }
    if (unregisterButton && !unregisterButton.dataset.bound) {
      unregisterButton.addEventListener("click", () => unregisterProjectCountry(runtimeState.selectedInspectorCountryCode));
      unregisterButton.dataset.bound = "true";
    }
    if (cities && !cities.dataset.bound) {
      cities.addEventListener("toggle", renderCities);
      picker.addEventListener("change", syncCityFields);
      cityName.addEventListener("change", () => editCity(cityName.dataset.id, cityName.dataset.language, cityName.value));
      hidden.addEventListener("change", () => editCity(picker.value, "hidden", hidden.checked));
      const selectedTag = () => runtimeState.selectedInspectorCountryCode;
      setCapital.addEventListener("click", () => {
        setCountryCapital(selectedTag(), picker.value);
        renderCountryInspectorDetail();
      });
      resetCapital.addEventListener("click", () => {
        resetCountryCapital(selectedTag());
        renderCountryInspectorDetail();
      });
      clearCapital.addEventListener("click", () => {
        setCountryCapital(selectedTag(), null);
        renderCountryInspectorDetail();
      });
      largestCapital.addEventListener("click", () => {
        const id = pickLargestCity(runtimeState, selectedTag());
        if (id) setCountryCapital(selectedTag(), id);
        renderCountryInspectorDetail();
      });
      deleteCity.addEventListener("click", () => {
        removeProjectCity(picker.value);
        renderCountryInspectorDetail();
      });
      placementName.maxLength = 120;
      placementName.addEventListener("input", syncPlacement);
      placeCapital.addEventListener("click", async () => {
        if (runtimeState.mapPointPicker?.active && runtimeState.mapPointPicker.purpose === "capital") {
          cancelMapPointPick();
          return;
        }
        const tag = selectedTag();
        const scenarioId = runtimeState.activeScenarioId;
        const name = placementName.value.trim();
        placementTag = tag;
        const result = startMapPointPick({ purpose: "capital" });
        syncPlacement();
        const point = await result;
        if (!runtimeState.mapPointPicker?.active) placementTag = "";
        if (point && tag === selectedTag() && scenarioId === runtimeState.activeScenarioId) {
          const id = placeProjectCapital(tag, { ...point, name: { en: name, zh: name } });
          if (!id) {
            showToast(t("The capital must be placed inside this country's territory", "ui"), { tone: "warning" });
          } else {
            renderCountryInspectorDetail();
            picker.value = id;
            syncCityFields();
            return;
          }
        }
        renderCountryInspectorDetail();
      });
      cities.dataset.bound = "true";
    }
    if (convertButton && typeof convertCountryLabelToMapLabel === "function" && convertButton.hidden) {
      convertButton.hidden = false;
      convertButton.addEventListener("click", () => convertCountryLabelToMapLabel(runtimeState.selectedInspectorCountryCode));
    }
    if (nameInput && !nameInput.dataset.bound) {
      nameInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          nameInput.blur();
        }
      });
      nameInput.addEventListener("blur", () => {
        const { code, language } = nameInput.dataset;
        if (nameInput.value === nameInput.defaultValue) return;
        if (isProjectCountry(runtimeState, code)) {
          if (!renameProjectCountry(code, nameInput.value)) nameInput.value = nameInput.defaultValue;
          return;
        }
        const before = captureHistoryState({ countryNameOverrides: true });
        if (!setCountryNameOverride(runtimeState, code, language, nameInput.value)) {
          nameInput.value = nameInput.defaultValue;
          return;
        }
        pushHistoryEntry({ kind: "country-name", before, after: captureHistoryState({ countryNameOverrides: true }) });
        markDirty("country-name");
        flushSidebarRender("country-name");
        commitChange({ domains: ["countryList"], reason: "country-name" });
      });
      on("labels:drawn", updateLabelStatus);
      on("labels:drawn", syncAnnexationBadges);
      nameInput.dataset.bound = "true";
    }
    if (resetButton && !resetButton.dataset.bound) {
      on(STATE_BUS_EVENTS.UPDATE_HISTORY_UI, updateResetCount);
      on(STATE_BUS_EVENTS.UPDATE_HISTORY_UI, scheduleTerritoryStats);
      resetButton.addEventListener("click", async () => {
        const code = runtimeState.selectedInspectorCountryCode;
        const ids = getCountryOverrideIds(runtimeState, code);
        if (!ids.length) return;
        const title = t("Restore original country color", "ui");
        const confirmed = await showAppDialog({
          title,
          message: t("Manual colors will be cleared from {count} regions", "ui", { count: ids.length }),
          confirmLabel: title,
          tone: "warning",
        });
        if (confirmed) resetCountryOverrides(ids, code);
      });
      resetButton.dataset.bound = "true";
    }
    if (searchInput && !searchInput.dataset.bound) {
      searchInput.addEventListener("input", () => {
        renderList();
        callRuntimeHook(runtimeState, "renderPresetTreeFn");
      });
      searchInput.dataset.bound = "true";
    }

    if (countryInspectorColorSwatch && countryInspectorColorInput && !countryInspectorColorSwatch.dataset.bound) {
      countryInspectorColorSwatch.addEventListener("click", () => {
        positionCountryInspectorColorAnchor();
        countryInspectorColorInput.focus({ preventScroll: true });
        setCountryInspectorColorPickerOpen(true);
        if (typeof countryInspectorColorInput.showPicker === "function") {
          countryInspectorColorInput.showPicker();
        } else {
          countryInspectorColorInput.click();
        }
      });
      countryInspectorColorSwatch.dataset.bound = "true";
    }

    if (countryInspectorColorInput && !countryInspectorColorInput.dataset.bound) {
      countryInspectorColorInput.addEventListener("change", async (event) => {
        const latestCountryStatesByCode = getLatestCountryStatesByCode();
        const selectedCode = ensureSelectedInspectorCountry();
        if (!selectedCode) return;
        const countryState = latestCountryStatesByCode.get(selectedCode);
        if (!countryState) return;
        const nextColor = normalizeHexColor(event.target.value);
        const currentColor = getDisplayCountryColor(countryState);
        if (!nextColor || nextColor === currentColor) {
          closeCountryInspectorColorPicker();
          renderCountryInspectorDetail();
          return;
        }
        if (isProjectCountry(runtimeState, selectedCode)) {
          if (!recolorProjectCountry(selectedCode, nextColor)) {
            showToast(t("This color already belongs to another country. Use “Merge into country”.", "ui"), { tone: "warning" });
          }
          closeCountryInspectorColorPicker();
          renderCountryInspectorDetail();
          return;
        }
        await applyCountryColor(selectedCode, nextColor);
        closeCountryInspectorColorPicker();
        markDirty("inspector-country-color");
        refreshCountryRows({
          countryCodes: [selectedCode],
          refreshInspector: true,
        });
      });
      countryInspectorColorInput.addEventListener("blur", () => {
        setCountryInspectorColorPickerOpen(false);
      });
      countryInspectorColorInput.dataset.bound = "true";
    }
  };

  return {
    bindEvents,
    closeCountryInspectorColorPicker,
    ensureSelectedInspectorCountry,
    refreshCountryRows,
    refreshSelectedLandCountryQuickTab,
    renderCountryInspectorDetail,
    renderCountrySelectRow,
    renderList,
    selectInspectorCountry,
    syncCountryRowVisuals,
  };
}
