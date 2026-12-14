import { state as runtimeState } from "../core/state.js";
import { clearHistory } from "../core/history_manager.js";
import { confirmDiscardDirtyWork } from "./sidebar/project_support_diagnostics_controller.js";
import { showAppDialog } from "./components/app_dialog.js";
import { applyGlobalScenarioOpeningView } from "../core/scenario/presentation_opening_view.js";
import { callRuntimeHook, registerOwnedRuntimeHook } from "../core/state/index.js";
import {
  clearActiveScenarioCommand,
  applyScenarioByIdCommand,
  resetScenarioToBaselineCommand,
} from "../core/scenario_dispatcher.js";
import {
  formatScenarioStatusText,
  getScenarioDisplayName,
  getScenarioRegistryEntries,
  normalizeScenarioId,
} from "../core/scenario_manager.js";
import {
  formatScenarioFatalRecoveryMessage,
  getScenarioFatalRecoveryState,
} from "../core/scenario/scenario_recovery.js";
import { startEditorTiming } from "../core/perf/editor_feedback.js";
import { showScenarioSwitchCover, waitForScenarioFrame } from "./scenario_switch_cover.js";
import { loadScenarioRegistry, prepareScenarioSwitch } from "../core/scenario/scenario_resources.js";
import { t } from "./i18n.js";
import { bindSelectKeyboard, focusSelectedSelectOption } from "./styled_selects.js";
import { showToast } from "./components/toast.js";
import { createScenarioIntroCard } from "./scenario_intro_card.js";
const state = runtimeState;
let disposeActiveScenarioControls = null;

function clearPreviousProject() {
  state.projectFileBinding = { handle: null };
  state.projectFileStem = "";
  clearHistory();
}

export function initScenarioControls({ applyScenario = applyScenarioByIdCommand } = {}) {
  disposeActiveScenarioControls?.();
  const events = new AbortController();
  const eventOptions = { signal: events.signal };
  let releaseHook = () => {};
  let prefetchTimer;
  let switching = false;
  const dispose = () => {
    clearTimeout(prefetchTimer);
    prepareScenarioSwitch("");
    events.abort();
    releaseHook();
    introCard?.dispose();
    if (disposeActiveScenarioControls === dispose) disposeActiveScenarioControls = null;
  };
  disposeActiveScenarioControls = dispose;
  const scenarioSelect = document.getElementById("scenarioSelect");
  if (scenarioSelect) scenarioSelect.hidden = true;
  const scenarioSelectButton = document.getElementById("scenarioSelectButton");
  const scenarioSelectButtonText = document.getElementById("scenarioSelectButtonText");
  const scenarioSelectMenu = document.getElementById("scenarioSelectMenu");
  const scenarioIntroButton = document.getElementById("scenarioIntroButton");
  const mapStage = document.getElementById("mapContainer")?.parentElement;
  const introCard = mapStage ? createScenarioIntroCard(mapStage) : null;
  let introScenarioId = "";
  const applyScenarioBtn = document.getElementById("applyScenarioBtn");
  const resetScenarioBtn = document.getElementById("resetScenarioBtn");
  const clearScenarioBtn = document.getElementById("clearScenarioBtn");
  const blankFeatureLabelsToggleRow = document.getElementById("blankFeatureLabelsToggleRow");
  const toggleBlankFeatureLabels = document.getElementById("toggleBlankFeatureLabels");
  const scenarioStatus = document.getElementById("scenarioStatus");
  const hgoEditorLink = document.getElementById("hgoEditorLink");
  hgoEditorLink?.parentElement.append(hgoEditorLink);
  let pendingScenarioId = "";

  const closeScenarioSelectMenu = ({ restoreFocus = false } = {}) => {
    if (!scenarioSelectMenu || !scenarioSelectButton) return;
    scenarioSelectMenu.classList.add("hidden");
    scenarioSelectButton.setAttribute("aria-expanded", "false");
    if (restoreFocus) scenarioSelectButton.focus();
  };

  const syncScenarioSelectSurface = ({ optionPayloads, currentValue, disabled }) => {
    if (!scenarioSelectButton || !scenarioSelectButtonText || !scenarioSelectMenu) return;
    const normalizedValue = normalizeScenarioId(currentValue);
    const selectedOption = scenarioSelect?.selectedOptions?.[0] || null;
    scenarioSelectButtonText.textContent = selectedOption?.textContent || t("None", "ui");
    scenarioSelectButton.disabled = !!disabled;
    scenarioSelectButton.title = scenarioSelect?.title || "";
    scenarioSelectMenu.replaceChildren();

    optionPayloads.forEach(({ value, label, tagline }) => {
      const optionButton = document.createElement("button");
      optionButton.type = "button";
      optionButton.className = "scenario-select-option";
      optionButton.setAttribute("role", "option");
      optionButton.setAttribute("aria-selected", normalizeScenarioId(value) === normalizedValue ? "true" : "false");
      optionButton.classList.toggle("is-selected", normalizeScenarioId(value) === normalizedValue);
      optionButton.dataset.value = value;
      optionButton.textContent = label;
      if (tagline) {
        const subtitle = document.createElement("span");
        subtitle.className = "scenario-select-tagline";
        subtitle.textContent = t(tagline, "ui");
        optionButton.appendChild(subtitle);
      }
      optionButton.addEventListener("click", () => {
        if (events.signal.aborted || !scenarioSelect || scenarioSelect.disabled) return;
        scenarioSelect.value = value;
        scenarioSelect.dispatchEvent(new Event("change", { bubbles: true }));
        closeScenarioSelectMenu();
        scenarioSelectButton.focus();
      });
      scenarioSelectMenu.appendChild(optionButton);
    });
  };

  const renderScenarioControls = () => {
    if (events.signal.aborted) return;
    const entries = getScenarioRegistryEntries();
    const activeEntry = entries.find((entry) => normalizeScenarioId(entry.scenario_id) === normalizeScenarioId(runtimeState.activeScenarioId));
    if (scenarioIntroButton) {
      scenarioIntroButton.disabled = !activeEntry?.presentation;
      scenarioIntroButton.title = t("Scenario introduction", "ui");
      scenarioIntroButton.setAttribute("aria-label", t("Scenario introduction", "ui"));
    }
    if (introCard?.visible) {
      if (introScenarioId !== normalizeScenarioId(runtimeState.activeScenarioId) || !activeEntry?.presentation) introCard.hide();
      else introCard.show(activeEntry.presentation);
    }
    const isApplyInFlight = !!runtimeState.scenarioApplyInFlight;
    const isBootBlocking = runtimeState.bootBlocking !== false || runtimeState.startupReadonly;
    const fatalState = getScenarioFatalRecoveryState();
    const isFatalLocked = !!fatalState;
    const fatalMessage = formatScenarioFatalRecoveryMessage(fatalState);
    if (scenarioSelect) {
      const optionPayloads = [
        { value: "", label: t("None", "ui") },
        ...entries.map((entry) => ({
          value: normalizeScenarioId(entry.scenario_id),
          label: getScenarioDisplayName(entry, entry.scenario_id),
          tagline: entry.presentation?.tagline,
        })),
      ];
      const activeValue = normalizeScenarioId(runtimeState.activeScenarioId);
      const hasPendingOption = !!pendingScenarioId
        && optionPayloads.some(({ value }) => value === pendingScenarioId);
      const currentValue = (hasPendingOption ? pendingScenarioId : "") || activeValue;
      scenarioSelect.replaceChildren();
      optionPayloads.forEach(({ value, label }) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        scenarioSelect.appendChild(option);
      });
      scenarioSelect.value = currentValue || "";
      scenarioSelect.disabled = isApplyInFlight || isBootBlocking || isFatalLocked;
      scenarioSelect.title = isFatalLocked ? fatalMessage : "";
      pendingScenarioId = normalizeScenarioId(scenarioSelect.value);
      syncScenarioSelectSurface({
        optionPayloads,
        currentValue: scenarioSelect.value,
        disabled: scenarioSelect.disabled,
      });
    }

    if (scenarioStatus) {
      scenarioStatus.textContent = formatScenarioStatusText();
    }
    if (resetScenarioBtn) {
      resetScenarioBtn.textContent = t("Reset", "ui");
      resetScenarioBtn.disabled = !runtimeState.activeScenarioId || isApplyInFlight || isBootBlocking || isFatalLocked;
      resetScenarioBtn.classList.toggle("hidden", !runtimeState.activeScenarioId);
      resetScenarioBtn.title = isFatalLocked ? fatalMessage : "";
    }
    if (clearScenarioBtn) {
      clearScenarioBtn.textContent = t("Exit Scenario", "ui");
      const hasScenarioSurface = !!runtimeState.activeScenarioId;
      clearScenarioBtn.disabled = !hasScenarioSurface || isApplyInFlight || isBootBlocking || isFatalLocked;
      clearScenarioBtn.classList.toggle("hidden", !hasScenarioSurface);
      clearScenarioBtn.title = isFatalLocked ? fatalMessage : "";
    }
    if (applyScenarioBtn) {
      const selectedScenarioId = pendingScenarioId || normalizeScenarioId(scenarioSelect?.value);
      const isSelectedScenarioActive = !!selectedScenarioId
        && selectedScenarioId === normalizeScenarioId(runtimeState.activeScenarioId);
      applyScenarioBtn.textContent = t("Apply", "ui");
      applyScenarioBtn.disabled = !selectedScenarioId || isSelectedScenarioActive || isApplyInFlight || isBootBlocking || isFatalLocked;
      applyScenarioBtn.classList.toggle("hidden", isSelectedScenarioActive);
      applyScenarioBtn.title = isFatalLocked ? fatalMessage : "";
    }
    if (blankFeatureLabelsToggleRow) {
      const isBlankScenarioActive = normalizeScenarioId(runtimeState.activeScenarioId) === "blank_base";
      blankFeatureLabelsToggleRow.classList.toggle("hidden", !isBlankScenarioActive);
    }
    if (toggleBlankFeatureLabels) {
      toggleBlankFeatureLabels.checked = !!runtimeState.showBlankFeatureLabels;
      toggleBlankFeatureLabels.disabled = normalizeScenarioId(runtimeState.activeScenarioId) !== "blank_base";
    }
  };

  releaseHook = registerOwnedRuntimeHook(state, "updateScenarioUIFn", renderScenarioControls);

  const showActiveIntroduction = () => {
    const entry = getScenarioRegistryEntries().find((entry) => normalizeScenarioId(entry.scenario_id) === normalizeScenarioId(runtimeState.activeScenarioId));
    if (!entry?.presentation) return;
    introScenarioId = normalizeScenarioId(runtimeState.activeScenarioId);
    introCard?.show(entry.presentation);
  };
  scenarioIntroButton?.addEventListener("click", showActiveIntroduction, eventOptions);

  if (scenarioSelect) {
    scenarioSelect.addEventListener("change", () => {
      clearTimeout(prefetchTimer);
      prepareScenarioSwitch("");
      const choice = normalizeScenarioId(scenarioSelect.value);
      if (choice) prefetchTimer = setTimeout(() => prepareScenarioSwitch(choice), 150);
      pendingScenarioId = normalizeScenarioId(scenarioSelect.value);
      renderScenarioControls();
    }, eventOptions);
  }

  const getScenarioOptions = () => Array.from(scenarioSelectMenu.querySelectorAll(".scenario-select-option"))
    .filter((option) => !option.hidden && !option.disabled);
  const openScenarioSelectMenu = () => {
    if (!scenarioSelectMenu || scenarioSelectButton.disabled) return;
    scenarioSelectMenu.classList.remove("hidden");
    scenarioSelectButton.setAttribute("aria-expanded", "true");
    focusSelectedSelectOption(getScenarioOptions());
  };

  if (scenarioSelectButton) {
    scenarioSelectButton.addEventListener("click", () => {
      if (!scenarioSelectMenu || scenarioSelectButton.disabled) return;
      if (scenarioSelectMenu.classList.contains("hidden")) openScenarioSelectMenu();
      else closeScenarioSelectMenu();
    }, eventOptions);
  }

  if (scenarioSelectButton && scenarioSelectMenu) {
    bindSelectKeyboard({
      button: scenarioSelectButton,
      menu: scenarioSelectMenu,
      getOptions: getScenarioOptions,
      open: openScenarioSelectMenu,
      close: closeScenarioSelectMenu,
    }, eventOptions);
    scenarioSelectMenu.addEventListener("keydown", (event) => {
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.stopPropagation();
      }
    }, eventOptions);
  }

  if (scenarioSelectMenu) {
    document.addEventListener("click", (event) => {
      if (!scenarioSelectMenu || !scenarioSelectButton) return;
      if (scenarioSelectMenu.contains(event.target) || scenarioSelectButton.contains(event.target)) return;
      closeScenarioSelectMenu();
    }, eventOptions);
  }

  const confirmScenarioAction = async (actionLabel) => {
    const confirmed = await confirmDiscardDirtyWork(state, showAppDialog, {
      title: t(actionLabel, "ui"),
      message: t("Continuing will discard unsaved changes to the current map.", "ui"),
      confirmLabel: t("Save first", "ui"),
      secondaryLabel: t("Discard and continue", "ui"),
      cancelLabel: t("Cancel", "ui"),
    });
    return confirmed && !events.signal.aborted;
  };

  if (applyScenarioBtn) {
    applyScenarioBtn.addEventListener("click", async () => {
      const scenarioId = pendingScenarioId || normalizeScenarioId(scenarioSelect?.value);
      if (!scenarioId || switching) return;
      switching = true;
      let closeCover;
      try {
        if (state.isDirty && !(await confirmScenarioAction("Apply Scenario"))) return;
        if (events.signal.aborted) return;
        clearTimeout(prefetchTimer);
        const details = { scenarioId, from: state.activeScenarioId,
          cached: state.scenarioBundleCacheById?.[scenarioId]?.bundleLevel === "full" };
        const applied = startEditorTiming("switch-apply", details);
        const visible = startEditorTiming("switch-visible", details);
        closeCover = showScenarioSwitchCover(scenarioSelect?.selectedOptions?.[0]?.textContent || scenarioId, events.signal);
        const operation = applyScenario(scenarioId, {
          deferInitialDraw: !!closeCover,
          renderMode: "request",
          markDirtyReason: "scenario-apply",
          showToastOnComplete: true,
        });
        const requestId = state.latestScenarioApplyRequestId;
        await operation;
        if (events.signal.aborted || state.latestScenarioApplyRequestId !== requestId
          || normalizeScenarioId(state.activeScenarioId) !== scenarioId) return;
        applied();
        clearPreviousProject();
        applyGlobalScenarioOpeningView(runtimeState.activeScenarioManifest, { animate: false });
        if (closeCover) {
          const status = await waitForScenarioFrame(state, scenarioId, requestId, events.signal);
          if (status === "superseded") return;
          visible({ status }, true);
          if (status === "timeout") throw new Error("Scenario presentation timed out: " + scenarioId);
          closeCover();
          closeCover = null;
        }
        pendingScenarioId = normalizeScenarioId(runtimeState.activeScenarioId);
        renderScenarioControls();
        if (!events.signal.aborted && pendingScenarioId === scenarioId) showActiveIntroduction();
      } catch (error) {
        if (events.signal.aborted) return;
        console.error("Failed to apply scenario:", error);
        showToast(t("Unable to apply scenario.", "ui"), {
          title: t("Scenario failed", "ui"),
          tone: "error",
          duration: 5200,
        });
      } finally {
        closeCover?.();
        switching = false;
        clearTimeout(prefetchTimer);
        if (!events.signal.aborted) prepareScenarioSwitch("");
      }
    }, eventOptions);
  }

  if (resetScenarioBtn) {
    resetScenarioBtn.addEventListener("click", async () => {
      if (!runtimeState.activeScenarioId || runtimeState.scenarioApplyInFlight) return;
      if (state.isDirty && !(await confirmScenarioAction("Reset Changes To Baseline"))) return;
      const changed = resetScenarioToBaselineCommand({
        renderMode: "request",
        markDirtyReason: "scenario-reset",
        showToastOnComplete: true,
      });
      if (changed) {
        clearPreviousProject();
        pendingScenarioId = normalizeScenarioId(runtimeState.activeScenarioId);
        renderScenarioControls();
      }
    }, eventOptions);
  }

  if (clearScenarioBtn) {
    clearScenarioBtn.addEventListener("click", async () => {
      try {
        if (!runtimeState.activeScenarioId || runtimeState.scenarioApplyInFlight) return;
        if (state.isDirty && !(await confirmScenarioAction("Exit Scenario"))) return;
        clearActiveScenarioCommand({
          renderMode: "request",
          markDirtyReason: "scenario-clear",
          showToastOnComplete: true,
        });
        clearPreviousProject();
        pendingScenarioId = normalizeScenarioId(runtimeState.activeScenarioId);
        renderScenarioControls();
      } catch (error) {
        if (events.signal.aborted) return;
        console.error("Failed to exit scenario:", error);
        showToast(t("Unable to exit scenario.", "ui"), {
          title: t("Scenario failed", "ui"),
          tone: "error",
          duration: 5200,
        });
      }
    }, eventOptions);
  }

  if (toggleBlankFeatureLabels) {
    toggleBlankFeatureLabels.addEventListener("change", () => {
      runtimeState.showBlankFeatureLabels = !!toggleBlankFeatureLabels.checked;
      callRuntimeHook(state, "renderNowFn", "blank-feature-labels-toggle");
      renderScenarioControls();
    }, eventOptions);
  }

  loadScenarioRegistry()
    .then(() => {
      renderScenarioControls();
    })
    .catch((error) => {
      if (events.signal.aborted) return;
      console.warn("Unable to load scenario registry:", error);
      renderScenarioControls();
    });
  return dispose;
}
