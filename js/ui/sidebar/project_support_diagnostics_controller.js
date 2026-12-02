import { openLegendColorEditor } from "../toolbar/palette_country_editor.js";
import { focusLandFeatures } from "./region_search_controller.js";
import { listRecentProjects, rememberProject } from "../../core/recent_projects.js";
import { importResourceLabel } from "../../core/interaction_funnel/import_recovery_ui.js";
import { bindProjectFileDrop } from "../project_file_drop.js";
import { callRuntimeHook, registerRuntimeHook } from "../../core/state/index.js";
import { createUiIcon } from "../components/ui_icons.js";
import { getScenarioDisplayName, getScenarioRegistryEntries, getScenarioBlockerCount as getScenarioAuditBlockerCount } from "../../core/scenario/bundle_loader.js";
import { setScenarioDiagnosticsState } from "../../core/state.js";
import { captureHistoryState, pushHistoryEntry } from "../../core/history_manager.js";
import { markDirty } from "../../core/dirty_state.js";
import { filterLegendEditorEntries } from "../../core/legend_state_normalizers.js";
import {
  SPECIAL_ZONE_LAYER_DIAGNOSTIC_CODES,
  createSpecialZonePatternPreviewStyle,
} from "../../core/special_zone_layers.js";
import { prepareProjectImportFile } from "../../core/project_package_io.js";
import { prepareProjectMergeFile } from "../../core/project_merge_funnel.js";
import { buildShareLink, SHARED_PROJECT_ERRORS } from "../../core/shared_project_url.js";

export async function confirmDiscardDirtyWork(state, showAppDialog, options) {
  if (!state.isDirty) return true;
  const choice = await showAppDialog({ ...options, tone: "warning" });
  if (!options.secondaryLabel) return choice;
  if (choice === "secondary") return true;
  if (choice !== true) return false;
  const revision = state.dirtyRevision;
  return await state.runProjectSaveFn?.() === true && state.dirtyRevision === revision;
}

function showProjectMergeReport({ documentRef, state, t, showToast, mapRenderer, fileName, preview, checkImport }) {
  const dialog = documentRef.createElement("dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.className = "app-dialog";
  const element = (tag, text) => {
    const node = documentRef.createElement(tag);
    node.textContent = text;
    return node;
  };
  const title = t("Merge project paint: {name}", "ui", { name: fileName });
  dialog.setAttribute("aria-label", title);
  const checkbox = (key) => {
    const label = element("label", t(key, "ui"));
    const input = documentRef.createElement("input");
    input.type = "checkbox";
    label.prepend(input);
    dialog.appendChild(label);
    return input;
  };
  dialog.appendChild(element("h2", title));
  const overwrite = checkbox("Overwrite painted parcels");
  const keepOriginal = checkbox("Keep original colors");
  const counts = documentRef.createElement("div");
  counts.className = "app-dialog-details";
  counts.setAttribute("aria-live", "polite");
  const breakdown = documentRef.createElement("details");
  breakdown.appendChild(element("summary", t("View change details", "ui")));
  const details = documentRef.createElement("div");
  details.className = "app-dialog-details";
  breakdown.appendChild(details);
  const footer = documentRef.createElement("div");
  footer.className = "app-dialog-footer";
  const button = (key, onClick, parent = footer) => {
    const node = element("button", t(key, "ui"));
    node.type = "button";
    node.className = "btn-secondary";
    node.addEventListener("click", onClick);
    parent.appendChild(node);
    return node;
  };
  let plan;
  const copy = button("Copy unmatched parcel IDs", async () => {
    try {
      await navigator.clipboard.writeText(plan.report.unmatchedIds.join("\n"));
      showToast(t("Copied", "ui"));
    } catch {
      showToast(t("Clipboard unavailable", "ui"), { tone: "error" });
    }
  }, breakdown);
  const locate = button("Locate on Map", () => {
    const features = plan.report.unmatchedIds.map(id => state.landIndex?.get(id)).filter(feature => feature?.geometry);
    if (features.length) {
      dialog.close();
      focusLandFeatures(features, mapRenderer.focusGeoBounds);
    }
  }, breakdown);
  button("Cancel", () => dialog.close());
  const apply = button("Apply", () => update(true));
  apply.className = "btn-primary";
  dialog.append(counts, breakdown, footer);

  function update(commit = false) {
    try {
      checkImport();
      if (commit && plan.commit() !== "stale") {
        dialog.close();
        return;
      }
      plan = preview({ mode: overwrite.checked ? "overwrite" : "fill-blanks",
        colorPolicy: keepOriginal.checked ? "keep-original" : "current-base" });
      const report = plan.report;
      const count = (key, value) => t(key, "ui").replace("{count}", value);
      const actions = { matched: "Existing", registered: "Register", skipped: "Skipped" };
      // 项目国家因颜色被占用而改色，也算冲突，确认前就要看到。
      const collisions = report.colorChanges.reduce((total, change) =>
        total + (change.reason === "collision" ? change.count : 0), 0)
        + report.countryChanges.filter(({ color, nextColor }) => nextColor && nextColor !== color).length;
      counts.textContent = [
        commit && t("The map changed. Review the updated merge report.", "ui"),
        count("Will write {count} parcels", report.writtenCount),
        count("Skipped parcels: {count}", report.skippedCount),
        count("Color conflicts: {count}", collisions),
      ].filter(Boolean).join("\n");
      details.textContent = [
        count("Migrated parcels: {count}", report.migratedCount),
        count("Unmatched parcels: {count}", report.unmatchedIds.length),
        ...report.unmatchedGroups.map(({ srcTag, color, count }) => `${[srcTag, color].filter(Boolean).join(" / ")} → ${count}`),
        ...report.countryChanges.map(({ from, to, action, name, color, nextColor }) => [
          t(actions[action], "ui"), t("Project country {from} → {to}", "ui", { from, to: to || "—" }), name,
          color, nextColor && nextColor !== color ? `→ ${nextColor}` : "",
        ].filter(Boolean).join(" · ")),
        ...report.colorChanges.map(({ srcTag, currentTag, color, replacement, count }) =>
          `${[srcTag, color].filter(Boolean).join(" / ")}${currentTag ? ` (${currentTag})` : ""} → ${replacement} × ${count}`),
        ...report.addedLegendLabels.map(([color, label]) => `${t("Legend", "ui")} · ${color} → ${label}`),
        report.missingColors.length && `${count("Colors not in this scenario: {count}", report.missingColors.length)} · ${report.missingColors.join(", ")}`,
        report.invalidColors.length && count("Invalid colors: {count}", report.invalidColors.length),
      ].filter(Boolean).join("\n");
      copy.hidden = !report.unmatchedIds.length;
      locate.hidden = !report.unmatchedIds.some(id => state.landIndex?.get(id)?.geometry);
    } catch (error) {
      dialog.close();
      showToast(t(error.userMessage || "Apply failed", "ui"), { tone: "error" });
    }
  }
  overwrite.addEventListener("change", () => update());
  keepOriginal.addEventListener("change", () => update());
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  documentRef.body.appendChild(dialog);
  dialog.showModal();
  update();
}

/**
 * Owns the project support and diagnostics panels inside the sidebar:
 * - idempotent panel mounting and element lookup
 * - scenario audit panel rendering and load/hide actions
 * - legend editor rendering
 * - project import/export and debug-mode event binding
 *
 * sidebar.js keeps the higher-level facade:
 * - state callback registration
 * - startup restore and shell orchestration
 * - country/sidebar host layout and shared status flows
 */
export function createProjectSupportDiagnosticsController({
  state,
  hosts = {},
  documentRef = globalThis.document,
  helpers,
}) {
  const document = documentRef;
  const {
    t,
    createEmptyNote,
    resolveAuditNumber,
    incrementSidebarCounter,
    loadScenarioAuditPayload,
    releaseScenarioAuditPayload,
    legendManager,
    mapRenderer,
    fileManager,
    showAppDialog,
    showToast,
    importProjectThroughFunnel,
  } = helpers;

  const {
    projectManagementStack,
    legendEditorStack,
    diagnosticStack,
  } = hosts;

  let projectSection = documentRef.getElementById("projectManagement");
  if (!projectSection && projectManagementStack) {
    projectSection = documentRef.createElement("div");
    projectSection.id = "projectManagement";
    projectSection.className = "inspector-tool-card project-management-card";

    const actions = documentRef.createElement("div");
    actions.className = "project-management-actions";

    const buildProjectSelect = (id, labelText, options) => {
      const field = documentRef.createElement("label");
      field.className = "project-file-option";
      field.htmlFor = id;
      const label = documentRef.createElement("span");
      label.className = "sidebar-field-label";
      label.setAttribute("data-i18n", labelText);
      label.textContent = t(labelText, "ui");
      const select = documentRef.createElement("select");
      select.id = id;
      select.className = "select-input";
      options.forEach(([value, text]) => {
        const option = documentRef.createElement("option");
        option.value = value;
        option.setAttribute("data-i18n", text);
        option.textContent = t(text, "ui");
        select.appendChild(option);
      });
      field.append(label, select);
      return { field, select };
    };

    const projectDownloadOptions = documentRef.createElement("div");
    projectDownloadOptions.className = "project-file-options";
    const projectDownloadFormat = buildProjectSelect("projectDownloadFormat", "File type", [
      ["json", "Editable project JSON"],
      ["zip", "Project ZIP package"],
    ]);
    const projectDownloadDestination = buildProjectSelect("projectDownloadDestination", "Download to", [
      ["picker", "Save As dialog"],
      ["browser", "Browser download"],
    ]);
    const projectPackageContents = buildProjectSelect("projectPackageContents", "Package contents", [
      ["minimal", "Project only"],
      ["recommended", "Project + metadata"],
      ["diagnostic", "Project + diagnostics"],
    ]);
    projectDownloadOptions.append(
      projectDownloadFormat.field,
      projectPackageContents.field,
      projectDownloadDestination.field
    );

    const downloadBtn = documentRef.createElement("button");
    downloadBtn.id = "downloadProjectBtn";
    downloadBtn.type = "button";
    downloadBtn.className = "btn-primary btn--primary";
    downloadBtn.setAttribute("data-i18n", "Download Project");
    downloadBtn.textContent = t("Download Project", "ui");

    const uploadBtn = documentRef.createElement("button");
    uploadBtn.id = "uploadProjectBtn";
    uploadBtn.type = "button";
    uploadBtn.className = "btn-secondary";
    uploadBtn.setAttribute("data-i18n", "Load Project");
    uploadBtn.textContent = t("Load Project", "ui");
    uploadBtn.setAttribute("data-i18n-title", "No file selected");
    uploadBtn.title = t("No file selected", "ui");

    const fileInput = documentRef.createElement("input");
    fileInput.id = "projectFileInput";
    fileInput.type = "file";
    fileInput.accept = ".json,.zip,application/json,application/zip,application/x-zip-compressed";
    fileInput.className = "hidden";
    fileInput.setAttribute("aria-label", t("Load Project", "ui"));
    fileInput.setAttribute("data-i18n-aria-label", "Load Project");

    const projectSaveStatus = documentRef.createElement("p");
    projectSaveStatus.id = "projectSaveStatus";
    projectSaveStatus.className = "sidebar-tool-hint project-save-status";
    projectSaveStatus.setAttribute("role", "status");
    projectSaveStatus.setAttribute("aria-live", "polite");
    projectSaveStatus.setAttribute("aria-atomic", "true");
    projectSaveStatus.classList.add("hidden");
    projectSaveStatus.textContent = "";

    const primaryActions = documentRef.createElement("div");
    primaryActions.className = "sidebar-equal-actions";
    primaryActions.append(downloadBtn, uploadBtn);
    actions.append(primaryActions, projectDownloadOptions, fileInput);

    const more = documentRef.createElement("button");
    more.className = "btn--icon";
    more.type = "button";
    more.dataset.i18nTitle = "More file actions";
    more.dataset.i18nAriaLabel = "More file actions";
    more.title = t("More file actions", "ui");
    more.setAttribute("aria-label", more.title);
    more.appendChild(createUiIcon("ellipsis", { doc: documentRef }));
    const moreActions = documentRef.createElement("div");
    moreActions.id = "projectMoreActions";
    moreActions.hidden = true;
    more.setAttribute("aria-controls", moreActions.id);
    more.setAttribute("aria-expanded", "false");
    const moreMenu = documentRef.createElement("div");
    moreMenu.className = "project-more-menu";
    const setMoreOpen = (open) => {
      moreActions.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
    };
    more.addEventListener("click", () => setMoreOpen(moreActions.hidden));
    moreActions.addEventListener("click", () => {
      setMoreOpen(false);
      more.focus();
    });
    moreMenu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !moreActions.hidden) {
        event.stopPropagation();
        setMoreOpen(false);
        more.focus();
      }
    });
    documentRef.addEventListener("click", (event) => {
      if (!moreActions.hidden && !moreMenu.contains(event.target)) setMoreOpen(false);
    });
    moreMenu.append(more, moreActions);
    actions.appendChild(moreMenu);
    const saveAsBtn = documentRef.createElement("button");
    saveAsBtn.id = "projectSaveAsBtn";
    saveAsBtn.type = "button";
    saveAsBtn.className = "btn-secondary";
    saveAsBtn.setAttribute("data-i18n", "Save a copy…");
    saveAsBtn.textContent = t("Save a copy…", "ui");
    const mergeBtn = documentRef.createElement("button");
    mergeBtn.id = "mergeProjectBtn";
    mergeBtn.type = "button";
    mergeBtn.className = "btn-secondary";
    mergeBtn.dataset.i18n = "Merge into current map…";
    mergeBtn.textContent = t(mergeBtn.dataset.i18n, "ui");
    const mergeInput = documentRef.createElement("input");
    mergeInput.id = "mergeProjectFileInput";
    mergeInput.type = "file";
    mergeInput.accept = fileInput.accept;
    mergeInput.hidden = true;
    mergeBtn.addEventListener("click", () => mergeInput.click());
    mergeInput.addEventListener("change", async () => {
      const file = mergeInput.files?.[0];
      mergeInput.value = "";
      if (!file) return;
      const checkImport = () => {
        if (projectImportController) throw Object.assign(new Error("import-in-progress"), {
          userMessage: "Project import is already in progress.",
        });
      };
      mergeBtn.disabled = true;
      try {
        checkImport();
        const preview = await prepareProjectMergeFile(file);
        showProjectMergeReport({ documentRef, state, t, showToast, mapRenderer, fileName: file.name, preview, checkImport });
      } catch (error) {
        showToast(t(error.userMessage || "Unable to read the selected file.", "ui"), { tone: "error" });
      } finally {
        mergeBtn.disabled = false;
      }
    });
    moreActions.append(saveAsBtn, mergeBtn, mergeInput);
    actions.appendChild(projectSaveStatus);

    if (globalThis.showOpenFilePicker && globalThis.indexedDB) {
      const recent = documentRef.createElement("details");
      const title = documentRef.createElement("summary");
      title.setAttribute("data-i18n", "Recent projects");
      title.textContent = t("Recent projects", "ui");
      const list = documentRef.createElement("div");
      list.id = "recentProjectList";
      recent.append(title, list);
      actions.appendChild(recent);
    }
    projectSection.appendChild(actions);
    const shareSection = documentRef.createElement("details");
    const shareTitle = documentRef.createElement("summary");
    shareTitle.dataset.i18n = "Share link";
    shareTitle.textContent = t("Share link", "ui");
    const shareHint = documentRef.createElement("p");
    shareHint.className = "sidebar-tool-hint";
    shareHint.dataset.i18n = "The app does not upload anything. Use a public file URL that supports CORS, such as a Gist Raw URL or a raw.githubusercontent.com URL. Anyone with the link can view the file. File size limits apply.";
    shareHint.textContent = t(shareHint.dataset.i18n, "ui");
    const rawLabel = documentRef.createElement("label");
    rawLabel.htmlFor = "sharedProjectRawUrl";
    rawLabel.dataset.i18n = "Raw file URL";
    rawLabel.textContent = t("Raw file URL", "ui");
    const rawInput = documentRef.createElement("input");
    rawInput.type = "url";
    rawInput.className = "text-input";
    rawInput.id = rawLabel.htmlFor;
    const copy = documentRef.createElement("button");
    copy.type = "button";
    copy.className = "btn-secondary";
    copy.dataset.i18n = "Generate and copy link";
    copy.textContent = t(copy.dataset.i18n, "ui");
    copy.addEventListener("click", async () => {
      try {
        const link = buildShareLink(rawInput.value, state.activeScenarioId);
        await navigator.clipboard.writeText(link);
        showToast(t("Link copied.", "ui"));
      } catch (error) {
        showToast(t(SHARED_PROJECT_ERRORS[error.code] || "Clipboard unavailable", "ui"), { tone: "error" });
      }
    });
    shareSection.append(shareTitle, shareHint, rawLabel, rawInput, copy);
    projectSection.appendChild(shareSection);
    projectManagementStack.appendChild(projectSection);
  }

  let legendSection = documentRef.getElementById("legendEditor");
  if (!legendSection && legendEditorStack) {
    legendSection = documentRef.createElement("div");
    legendSection.id = "legendEditor";
    legendSection.className = "inspector-tool-card";

    const list = documentRef.createElement("div");
    list.id = "legendEditorList";
    list.className = "mt-3";

    legendSection.appendChild(list);
    legendEditorStack.appendChild(legendSection);
  }

  let scenarioAuditSection = documentRef.getElementById("scenarioAuditPanel");
  if (!scenarioAuditSection && diagnosticStack) {
    scenarioAuditSection = documentRef.createElement("div");
    scenarioAuditSection.id = "scenarioAuditPanel";
    scenarioAuditSection.className = "inspector-tool-card scenario-audit-panel";
    diagnosticStack.appendChild(scenarioAuditSection);
  }

  let debugViewSection = documentRef.getElementById("debugViewControl");
  if (!debugViewSection && diagnosticStack) {
    debugViewSection = documentRef.createElement("div");
    debugViewSection.id = "debugViewControl";
    debugViewSection.className = "inspector-tool-card sidebar-tool-card-debug";

    const title = documentRef.createElement("div");
    title.className = "section-header sidebar-tool-title";
    title.textContent = t("Debug Mode", "ui");

    const hint = documentRef.createElement("p");
    hint.className = "sidebar-tool-hint";
    hint.textContent = t("Use diagnostics to inspect geometry and artifact behavior.", "ui");

    const group = documentRef.createElement("div");
    group.className = "control-group mt-3";

    const label = documentRef.createElement("label");
    label.setAttribute("for", "debug-mode-select");
    label.textContent = t("View", "ui");

    const select = documentRef.createElement("select");
    select.id = "debug-mode-select";
    select.className = "select-input debug-select";

    [
      ["PROD", "Normal View"],
      ["GEOMETRY", "1. Geometry Check (Pink/Green)"],
      ["ARTIFACTS", "2. Artifact Hunter (Red Giants)"],
      ["ISLANDS", "3. Island Detector (Orange)"],
      ["ID_HASH", "4. ID Stability"],
    ].forEach(([value, label]) => {
      const option = documentRef.createElement("option");
      option.value = value;
      option.id = `debugOption${value}`;
      option.textContent = t(label, "ui");
      select.appendChild(option);
    });

    group.appendChild(label);
    group.appendChild(select);
    debugViewSection.appendChild(title);
    debugViewSection.appendChild(hint);
    debugViewSection.appendChild(group);
    diagnosticStack.appendChild(debugViewSection);
  }

  const downloadProjectBtn = documentRef.getElementById("downloadProjectBtn");
  const workspaceSaveBtn = documentRef.getElementById("workspaceSaveBtn");
  const workspaceSaveStatus = documentRef.getElementById("workspaceSaveStatus");
  let projectExportBusy = false;
  const uploadProjectBtn = documentRef.getElementById("uploadProjectBtn");
  const projectDownloadFormat = documentRef.getElementById("projectDownloadFormat");
  const projectName = documentRef.getElementById("projectName");
  const projectDownloadDestination = documentRef.getElementById("projectDownloadDestination");
  const projectPackageContents = documentRef.getElementById("projectPackageContents");
  const projectFileInput = documentRef.getElementById("projectFileInput");
  const projectSaveStatus = documentRef.getElementById("projectSaveStatus");
  const legendList = documentRef.getElementById("legendEditorList");
  const debugModeSelect = documentRef.getElementById("debug-mode-select");
  const getScenarioAuditSummary = (auditPayload) => (
    auditPayload?.summary && typeof auditPayload.summary === "object" ? auditPayload.summary : {}
  );
  let lastExpandedSpecialZoneDiagnosticsKey = "";

  const confirmReplaceCurrentProject = (filename) => confirmDiscardDirtyWork(state, showAppDialog, {
    title: t("Load Project", "ui"),
    message: t("You have unsaved changes. Loading a project will replace the current map.", "ui"),
    details: [filename, t("Continue only if you are ready to discard the current working state or have already exported it.", "ui")].join("\n"),
    confirmLabel: t("Discard and Load", "ui"),
    cancelLabel: t("Stay on Current Map", "ui"),
  });

  const formatProjectPackagePreviewDetails = (preview) => {
    if (!preview) return "";
    const id = preview.scenario?.id;
    const scenario = getScenarioRegistryEntries(state).find(entry => entry.scenario_id === id);
    return [
      preview.filename,
      `${t("Scenario", "ui")}: ${getScenarioDisplayName(scenario, id, t) || t("None", "ui")}`,
      preview.generatedAt ? `${t("Saved at", "ui")}: ${preview.generatedAt}` : "",
    ].filter(Boolean).join("\n");
  };

  const confirmProjectPackagePreview = async (preview) => {
    if (!preview) return true;
    return showAppDialog({
      title: t("Load Project Package", "ui"),
      message: t("This ZIP contains an editable project. Review the package summary before loading.", "ui"),
      details: formatProjectPackagePreviewDetails(preview),
      confirmLabel: t("Load Package", "ui"),
      cancelLabel: t("Cancel", "ui"),
      tone: "info",
    });
  };

  const createAuditValueRow = (label, value) => {
    const row = document.createElement("div");
    row.className = "scenario-audit-row";

    const left = document.createElement("span");
    left.className = "inspector-mini-label scenario-audit-label";
    left.textContent = label;

    const right = document.createElement("span");
    right.className = "country-row-title scenario-audit-value";
    right.textContent = String(value);

    row.appendChild(left);
    row.appendChild(right);
    return row;
  };

  const createAuditList = (items = [], renderItem) => {
    const list = document.createElement("div");
    list.className = "mt-2 flex flex-col gap-2 scenario-audit-list";
    if (!items.length) {
      list.appendChild(createEmptyNote(t("None", "ui")));
      return list;
    }
    items.forEach((item, index) => {
      const node = renderItem(item, index);
      if (node) {
        list.appendChild(node);
      }
    });
    return list;
  };

  const formatSpecialZoneRuntimeDiagnostic = (entry = {}) => {
    const code = String(entry?.code || "diagnostic");
    if (code === "topology_fingerprint_mismatch") {
      return `${code}: expected ${entry.expected || "current"} / got ${entry.actual || "empty"}`;
    }
    if (code === "invalid_feature_id") {
      return `${code}: ${entry.featureId || ""}`.trim();
    }
    if (code === "duplicate_layer_id_dropped") {
      return `${code}: ${entry.layerId || ""}`.trim();
    }
    if (code === SPECIAL_ZONE_LAYER_DIAGNOSTIC_CODES.LOAD_FAILED) {
      return `${code}: ${entry.scenarioId || state.activeScenarioId || ""}`.trim();
    }
    if (code === "legacy_special_zone_fields_dropped") {
      return t("legacy_special_zone_fields_dropped", "ui");
    }
    return code;
  };

  const renderSpecialZoneRuntimeDiagnostics = () => {
    const diagnostics = Array.isArray(state.specialZoneLayers?.diagnostics)
      ? state.specialZoneLayers.diagnostics
      : [];
    if (!diagnostics.length) return null;
    const diagnosticsKey = diagnostics
      .map((entry) => `${entry?.code || "diagnostic"}:${entry?.expected || ""}:${entry?.actual || ""}:${entry?.featureId || ""}:${entry?.layerId || ""}:${entry?.scenarioId || ""}`)
      .join("|");

    const wrapper = document.createElement("div");
    wrapper.className = "mt-4 flex flex-col gap-2 special-zone-runtime-diagnostics";

    const header = document.createElement("div");
    header.className = "section-header-block";
    header.textContent = t("Special zone diagnostics", "ui");
    wrapper.appendChild(header);

    wrapper.appendChild(createAuditList(diagnostics.slice(0, 6), (entry) => {
      const row = document.createElement("div");
      row.className = "scenario-audit-stack-row special-zone-runtime-diagnostic-row";
      row.appendChild(Object.assign(document.createElement("span"), {
        className: "inspector-mini-label scenario-audit-label",
        textContent: String(entry?.code || "diagnostic"),
      }));
      row.appendChild(Object.assign(document.createElement("span"), {
        className: "body-text scenario-audit-note",
        textContent: formatSpecialZoneRuntimeDiagnostic(entry),
      }));
      return row;
    }));

    if (diagnosticsKey && diagnosticsKey !== lastExpandedSpecialZoneDiagnosticsKey) {
      lastExpandedSpecialZoneDiagnosticsKey = diagnosticsKey;
      scenarioAuditSection?.closest?.("details")?.setAttribute?.("open", "");
    }
    return wrapper;
  };

  const getVisibleSpecialZoneLegendLayers = () => (
    legendManager.getSpecialZoneLayers(state)
  );

  let lastProjectImportSummary = null;
  let projectImportController = null;
  const formatProjectImportSummary = (summary) => {
    const scenario = summary.scenarioName || summary.scenarioId || t("None", "ui");
    const restored = t("Project imported: {scenario}. Restored {colors} color entries.", "ui")
      .replace("{scenario}", scenario)
      .replace("{colors}", String(summary.restoredColorEntries));
    const details = [restored];
    if (summary.ignoredEntries > 0) {
      details.push(t("Ignored {count} entries that are not valid for this map.", "ui")
        .replace("{count}", String(summary.ignoredEntries)));
    }
    if (summary.migratedEntries > 0) {
      details.push(t("Updated {count} entries to the current map regions.", "ui")
        .replace("{count}", String(summary.migratedEntries)));
    }
    return details.join(" ");
  };
  const completeProjectImportStatus = (summary) => {
    lastProjectImportSummary = summary || null;
    refreshProjectSaveStatus();
  };
  const failProjectImportStatus = (error) => {
    lastProjectImportSummary = null;
    const message = error?.code === "IMPORT_ABORTED"
      ? t("Project import cancelled.", "ui")
      : t("Project import failed before completion. Review the current map state.", "ui");
    refreshProjectSaveStatus(message);
    return message;
  };
  const refreshProjectSaveStatus = (message = "") => {
    if (projectName && projectName.value !== (state.projectName || "")) projectName.value = state.projectName || "";
    // 保存状态只读 dirty contract 与最近一次项目事务，避免各按钮各自拼接状态文案。
    const lastChange = String(state.lastDirtyReason || "").trim();
    if (workspaceSaveStatus) {
      const key = state.isDirty ? "Unsaved changes"
        : lastChange === "project-export" ? "Project downloaded"
        : lastChange === "project-import" ? "Project imported" : "Not saved yet";
      if (message) delete workspaceSaveStatus.dataset.i18n;
      else workspaceSaveStatus.dataset.i18n = key;
      workspaceSaveStatus.textContent = message || t(key, "ui");
    }
    if (!projectSaveStatus) return;
    const setStatusMessage = (text) => {
      projectSaveStatus.textContent = text;
      projectSaveStatus.classList.toggle("hidden", !String(text || "").trim());
    };
    if (message) {
      setStatusMessage(message);
      return;
    }
    if (state.isDirty) {
      setStatusMessage(t("Unsaved project changes.", "ui"));
      return;
    }
    if (lastChange === "project-export") {
      setStatusMessage(t("Project exported. Appearance and transport settings are saved in the selected project file.", "ui"));
      return;
    }
    if (lastChange === "project-import") {
      setStatusMessage(lastProjectImportSummary
        ? formatProjectImportSummary(lastProjectImportSummary)
        : t("Project imported. Appearance and transport settings were restored from the JSON file.", "ui"));
      return;
    }
    setStatusMessage("");
  };

  const syncProjectPackageContentAvailability = () => {
    if (!projectPackageContents) return;
    const isZip = String(projectDownloadFormat?.value || "json").trim().toLowerCase() === "zip";
    projectPackageContents.disabled = !isZip;
    projectPackageContents.setAttribute?.("aria-disabled", String(!isZip));
  };

  const appendSpecialZoneLegendRows = (layers = getVisibleSpecialZoneLegendLayers(), target = legendList) => {
    if (!layers.length) return false;
    const section = document.createElement("div");
    section.className = "legend-special-zone-section";
    const title = document.createElement("h4");
    title.className = "legend-section-title";
    title.textContent = t("Special Zone Layers", "ui");
    section.appendChild(title);
    layers.forEach((layer) => {
      const row = document.createElement("div");
      row.className = "legend-row legend-row-special-zone";
      const swatch = document.createElement("span");
      swatch.className = "legend-swatch legend-swatch-special-zone";
      const preview = createSpecialZonePatternPreviewStyle(layer.style);
      swatch.style.backgroundColor = preview.backgroundColor;
      swatch.style.backgroundImage = preview.backgroundImage;
      swatch.style.borderColor = preview.borderColor;
      const label = document.createElement("span");
      label.className = "legend-special-zone-label";
      label.textContent = layer.name;
      row.append(swatch, label);
      section.appendChild(row);
    });
    target.appendChild(section);
    return true;
  };

  const createLegendGeneratorControls = () => {
    const config = legendManager.getConfig(state);
    const shell = document.createElement("div");
    shell.className = "legend-generator-card";

    const modeLabel = document.createElement("label");
    modeLabel.className = "legend-generator-field";
    const modeText = document.createElement("span");
    modeText.textContent = t("生成模式", "ui");
    const modeSelect = document.createElement("select");
    modeSelect.className = "legend-generator-select";
    modeSelect.setAttribute("aria-label", t("生成模式", "ui"));
    modeSelect.setAttribute("data-i18n-aria-label", "生成模式");
    [
      ["weighted-random", t("加权随机", "ui")],
      ["direct-area", t("按实控面积", "ui")],
      ["realm-area", t("按宗主面积", "ui")],
      ["continent-area", t("大洲聚焦", "ui")],
    ].forEach(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = value === config.mode;
      modeSelect.appendChild(option);
    });
    modeLabel.append(modeText, modeSelect);

    const continentLabel = document.createElement("label");
    continentLabel.className = "legend-generator-field";
    const continentText = document.createElement("span");
    continentText.textContent = t("大洲", "ui");
    const continentSelect = document.createElement("select");
    continentSelect.className = "legend-generator-select";
    continentSelect.setAttribute("aria-label", t("大洲", "ui"));
    continentSelect.setAttribute("data-i18n-aria-label", "大洲");
    legendManager.getContinentOptions().forEach((entry) => {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = t(entry.label, "ui");
      option.selected = entry.id === config.continent;
      continentSelect.appendChild(option);
    });
    continentLabel.append(continentText, continentSelect);

    const modernOrderLabel = document.createElement("label");
    modernOrderLabel.className = "legend-generator-check";
    const modernOrderInput = document.createElement("input");
    modernOrderInput.type = "checkbox";
    modernOrderInput.checked = !!config.useModernMajorOrder;
    const modernOrderText = document.createElement("span");
    modernOrderText.textContent = t("面积模式优先现代大国排序", "ui");
    modernOrderLabel.append(modernOrderInput, modernOrderText);

    const actionRow = document.createElement("div");
    actionRow.className = "legend-generator-actions";
    const applyButton = document.createElement("button");
    applyButton.type = "button";
    applyButton.className = "legend-generator-apply";
    applyButton.textContent = t("生成图例", "ui");
    applyButton.addEventListener("click", () => {
      const generation = legendManager.generate(state, {
        mode: modeSelect.value,
        continent: continentSelect.value,
        useModernMajorOrder: modernOrderInput.checked,
      });
      legendManager.applyGeneratedLegend(state, generation);
      legendManager.showControl?.(state);
      markDirty("legend-generator");
      if (typeof mapRenderer.renderLegend === "function") {
        mapRenderer.renderLegend(legendManager.getUniqueColors(state), legendManager.getLabels(state));
      }
      lastLegendKey = null;
      refreshLegendEditor();
    });
    actionRow.appendChild(applyButton);

    const syncVisibility = ({ markUserChange = false } = {}) => {
      const mode = modeSelect.value;
      continentLabel.hidden = mode !== "continent-area";
      modernOrderLabel.hidden = mode === "weighted-random";
      const previousConfig = legendManager.getConfig(state);
      const nextConfig = legendManager.updateConfig(state, {
        mode,
        continent: continentSelect.value,
        useModernMajorOrder: modernOrderInput.checked,
      });
      if (markUserChange && JSON.stringify(previousConfig) !== JSON.stringify(nextConfig)) {
        markDirty("legend-generator-config");
      }
    };
    modeSelect.addEventListener("change", () => syncVisibility({ markUserChange: true }));
    continentSelect.addEventListener("change", () => syncVisibility({ markUserChange: true }));
    modernOrderInput.addEventListener("change", () => syncVisibility({ markUserChange: true }));
    syncVisibility();

    const appearance = documentRef.getElementById("legendAppearanceFields").content.cloneNode(true);
    for (const label of appearance.querySelectorAll("[data-i18n]")) label.textContent = t(label.dataset.i18n, "ui");
    for (const input of appearance.querySelectorAll("[name]")) {
      const property = input.type === "checkbox" ? "checked" : "value";
      input[property] = config[input.name];
      input.addEventListener("change", () => {
        const before = captureHistoryState({ legendConfig: true });
        legendManager.updateConfig(state, { [input.name]: input[property] });
        const after = captureHistoryState({ legendConfig: true });
        if (pushHistoryEntry({ kind: "legend-appearance", before, after })) {
          markDirty("legend-appearance");
          mapRenderer.renderLegend();
        }
      });
    }
    shell.append(appearance, modeLabel, continentLabel, modernOrderLabel, actionRow);
    return shell;
  };

  const fetchScenarioDiagnosticsReport = async (scenarioId, { preview = false } = {}) => {
    const url = preview
      ? `/api/scenario-diagnostics/${encodeURIComponent(scenarioId)}/preview-repair`
      : `/api/scenario-diagnostics/${encodeURIComponent(scenarioId)}`;
    const response = await fetch(url, {
      method: preview ? "POST" : "GET",
      headers: preview ? { "Content-Type": "application/json" } : undefined,
      body: preview ? JSON.stringify({ scenarioId }) : undefined,
      credentials: "same-origin",
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(String(payload?.message || payload?.error || "Scenario diagnostics request failed."));
    }
    return payload;
  };

  const renderScenarioDiagnosticsSummary = (diagnosticsReport, diagnosticsPreview) => {
    const wrapper = document.createElement("div");
    wrapper.className = "mt-4 flex flex-col gap-2";
    const header = document.createElement("div");
    header.className = "section-header-block";
    header.textContent = t("Scenario diagnostics", "ui");
    wrapper.appendChild(header);
    if (!diagnosticsReport || typeof diagnosticsReport !== "object") {
      wrapper.appendChild(createEmptyNote(t("No diagnostics loaded", "ui")));
      return wrapper;
    }
    wrapper.appendChild(createAuditValueRow(t("Profile", "ui"), diagnosticsReport.profile || "unknown"));
    wrapper.appendChild(createAuditValueRow(
      t("Snapshot", "ui"),
      String(diagnosticsReport.snapshot_fingerprint || "").slice(0, 12) || "missing"
    ));
    wrapper.appendChild(createAuditValueRow(
      t("Safe fixes", "ui"),
      diagnosticsPreview?.preview?.safeRepairAvailable ? t("Available", "ui") : t("None", "ui")
    ));
    wrapper.appendChild(createAuditValueRow(
      t("Risky fixes", "ui"),
      Array.isArray(diagnosticsReport.risky_fixes_required) ? diagnosticsReport.risky_fixes_required.length : 0
    ));
    wrapper.appendChild(createAuditValueRow(
      t("Forbidden", "ui"),
      Array.isArray(diagnosticsReport.forbidden_violations) ? diagnosticsReport.forbidden_violations.length : 0
    ));
    wrapper.appendChild(createAuditValueRow(
      t("Owner bucket mismatches", "ui"),
      diagnosticsReport.owner_bucket_mismatch_count ?? 0
    ));
    wrapper.appendChild(createAuditValueRow(
      t("Coverage gaps", "ui"),
      diagnosticsReport.reverse_coverage_gap_count ?? 0
    ));
    const violations = Array.isArray(diagnosticsReport.violations) ? diagnosticsReport.violations.slice(0, 8) : [];
    wrapper.appendChild(createAuditList(violations, (item) => {
      const row = document.createElement("div");
      row.className = "scenario-audit-stack-row";
      row.appendChild(Object.assign(document.createElement("span"), {
        className: "inspector-mini-label scenario-audit-label",
        textContent: String(item?.fix_class || "info"),
      }));
      row.appendChild(Object.assign(document.createElement("span"), {
        className: "body-text scenario-audit-note",
        textContent: String(item?.message || ""),
      }));
      return row;
    }));
    return wrapper;
  };

  const renderScenarioAuditSummary = (auditPayload, manifestSummary = {}) => {
    const summary = getScenarioAuditSummary(auditPayload);
    const container = document.createElement("div");
    container.className = "mt-3 flex flex-col gap-2";
    container.appendChild(createAuditValueRow(
      t("Owners", "ui"),
      resolveAuditNumber(summary.owner_count, manifestSummary.owner_count)
    ));
    container.appendChild(createAuditValueRow(
      t("Features", "ui"),
      resolveAuditNumber(summary.feature_count, manifestSummary.feature_count)
    ));
    container.appendChild(createAuditValueRow(
      t("Approximate", "ui"),
      resolveAuditNumber(
        summary.approximate_count,
        summary.quality_counts?.approx_existing_geometry,
        manifestSummary.approximate_count,
        manifestSummary.quality_counts?.approx_existing_geometry
      )
    ));
    container.appendChild(createAuditValueRow(
      t("Manual-reviewed", "ui"),
      resolveAuditNumber(
        summary.manual_reviewed_feature_count,
        summary.quality_counts?.manual_reviewed,
        manifestSummary.manual_reviewed_feature_count,
        manifestSummary.quality_counts?.manual_reviewed
      )
    ));
    container.appendChild(createAuditValueRow(
      t("Synthetic", "ui"),
      resolveAuditNumber(
        summary.synthetic_count,
        summary.synthetic_owner_feature_count,
        manifestSummary.synthetic_count,
        manifestSummary.synthetic_owner_feature_count
      )
    ));
    container.appendChild(createAuditValueRow(
      t("Blockers", "ui"),
      getScenarioAuditBlockerCount(Object.keys(summary).length ? summary : manifestSummary)
    ));
    container.appendChild(createAuditValueRow(
      t("Critical checks", "ui"),
      resolveAuditNumber(
        summary.critical_region_check_count,
        summary.manual_reviewed_region_count,
        manifestSummary.critical_region_check_count,
        manifestSummary.manual_reviewed_region_count
      )
    ));
    return container;
  };

  const renderScenarioCriticalChecks = (auditPayload) => {
    const section = document.createElement("div");
    section.className = "mt-4";

    const title = document.createElement("div");
    title.className = "section-header-block";
    title.textContent = t("Critical checks", "ui");
    section.appendChild(title);

    const criticalRegions = Array.isArray(auditPayload?.critical_regions)
      ? auditPayload.critical_regions
      : [];
    const regionChecks = auditPayload?.region_checks && typeof auditPayload.region_checks === "object"
      ? auditPayload.region_checks
      : {};

    const items = criticalRegions.length
      ? criticalRegions.map((item) => ({
        regionId: String(item?.region_id || "").trim(),
        status: String(item?.status || regionChecks?.[item?.region_id]?.status || "unknown").trim(),
        notes: String(regionChecks?.[item?.region_id]?.notes || "").trim(),
      }))
      : Object.entries(regionChecks).map(([regionId, payload]) => ({
        regionId: String(regionId || "").trim(),
        status: String(payload?.status || "unknown").trim(),
        notes: String(payload?.notes || "").trim(),
      }));

    section.appendChild(createAuditList(items, ({ regionId, status, notes }) => {
      if (notes) {
        const details = document.createElement("details");
        details.className = "inspector-preset-details scenario-audit-check-details";

        const summary = document.createElement("summary");
        summary.className = "inspector-accordion-btn scenario-audit-check-summary";
        summary.textContent = `${regionId} · ${status}`;

        const body = document.createElement("div");
        body.className = "preset-country-body scenario-audit-note";
        body.textContent = notes;

        details.appendChild(summary);
        details.appendChild(body);
        return details;
      }

      const row = document.createElement("div");
      row.className = "scenario-audit-row scenario-audit-check-row";
      row.appendChild(Object.assign(document.createElement("span"), {
        className: "body-text scenario-audit-key",
        textContent: regionId,
      }));
      row.appendChild(Object.assign(document.createElement("span"), {
        className: "inspector-mini-label scenario-audit-status",
        textContent: status,
      }));
      return row;
    }));

    return section;
  };

  const renderScenarioAuditBlockers = (auditPayload) => {
    const section = document.createElement("div");
    section.className = "mt-4 flex flex-col gap-4";

    const topologyWrapper = document.createElement("div");
    const topologyTitle = document.createElement("div");
    topologyTitle.className = "section-header-block";
    topologyTitle.textContent = t("Topology blockers", "ui");
    topologyWrapper.appendChild(topologyTitle);
    topologyWrapper.appendChild(createAuditList(
      Array.isArray(auditPayload?.topology_blockers) ? auditPayload.topology_blockers : [],
      (item) => {
        const row = document.createElement("div");
        row.className = "scenario-audit-stack-row";
        row.appendChild(Object.assign(document.createElement("span"), {
          className: "body-text scenario-audit-key",
          textContent: String(item?.blocker_id || item?.id || "unknown"),
        }));
        if (item?.notes) {
          row.appendChild(Object.assign(document.createElement("span"), {
            className: "inspector-mini-label scenario-audit-note",
            textContent: String(item.notes),
          }));
        }
        return row;
      }
    ));

    const ruleWrapper = document.createElement("div");
    const ruleTitle = document.createElement("div");
    ruleTitle.className = "section-header-block";
    ruleTitle.textContent = t("Scenario rule blockers", "ui");
    ruleWrapper.appendChild(ruleTitle);
    ruleWrapper.appendChild(createAuditList(
      Array.isArray(auditPayload?.scenario_rule_blockers) ? auditPayload.scenario_rule_blockers : [],
      (item) => {
        const row = document.createElement("div");
        row.className = "scenario-audit-stack-row";
        row.appendChild(Object.assign(document.createElement("span"), {
          className: "body-text scenario-audit-key",
          textContent: String(item?.rule_id || item?.blocker_id || "unknown"),
        }));
        if (item?.notes) {
          row.appendChild(Object.assign(document.createElement("span"), {
            className: "inspector-mini-label scenario-audit-note",
            textContent: String(item.notes),
          }));
        }
        return row;
      }
    ));

    section.appendChild(topologyWrapper);
    section.appendChild(ruleWrapper);
    return section;
  };

  const renderScenarioAuditTopologySummary = (auditPayload) => {
    const section = document.createElement("div");
    section.className = "mt-4";

    const title = document.createElement("div");
    title.className = "section-header-block";
    title.textContent = t("Topology Summary", "ui");
    section.appendChild(title);

    const belarusHybrid = auditPayload?.topology_summaries?.belarus_hybrid || {};
    const rows = [
      [t("Total features", "ui"), belarusHybrid.total_feature_count],
      [t("Border rayons kept", "ui"), belarusHybrid.border_rayons_kept],
      [t("Historical composites built", "ui"), belarusHybrid.historical_composites_built],
      [t("Interior groups built", "ui"), belarusHybrid.interior_groups_built],
    ].filter(([, value]) => Number.isFinite(Number(value)));

    if (!rows.length) {
      section.appendChild(createEmptyNote(t("None", "ui")));
      return section;
    }

    const subtitle = document.createElement("div");
    subtitle.className = "inspector-mini-label mt-2";
    subtitle.textContent = t("Belarus hybrid", "ui");
    section.appendChild(subtitle);

    const list = document.createElement("div");
    list.className = "mt-2 flex flex-col gap-2";
    rows.forEach(([label, value]) => {
      list.appendChild(createAuditValueRow(label, value));
    });
    section.appendChild(list);
    return section;
  };

  const renderScenarioAuditPanel = () => {
    if (!scenarioAuditSection) return;

    // Audit 与 diagnostics 分开记录 loadedForScenarioId，切换场景时只展示当前场景的已加载结果。
    const activeScenarioId = String(state.activeScenarioId || "").trim();
    const auditUi = state.scenarioAuditUi || {};
    const diagnosticsUi = state.scenarioDiagnosticsUi || {};
    const activeAuditLoaded =
      !!activeScenarioId &&
      auditUi.loadedForScenarioId === activeScenarioId &&
      state.scenarioAudit &&
      typeof state.scenarioAudit === "object";
    const activeDiagnosticsLoaded =
      !!activeScenarioId &&
      diagnosticsUi.loadedForScenarioId === activeScenarioId &&
      state.scenarioDiagnostics &&
      typeof state.scenarioDiagnostics === "object";
    const manifestSummary =
      state.activeScenarioManifest?.summary && typeof state.activeScenarioManifest.summary === "object"
        ? state.activeScenarioManifest.summary
        : {};

    scenarioAuditSection.replaceChildren();

    const title = document.createElement("div");
    title.className = "section-header sidebar-tool-title";
    title.textContent = t("Scenario Audit", "ui");

    const hint = document.createElement("p");
    hint.className = "sidebar-tool-hint";
    hint.textContent = t(
      "Inspect critical checks, blockers, and source quality for the active scenario.",
      "ui"
    );

    scenarioAuditSection.appendChild(title);
    scenarioAuditSection.appendChild(hint);

    const appendScenarioDiagnosticsStatus = () => {
      const specialZoneDiagnostics = renderSpecialZoneRuntimeDiagnostics();
      if (specialZoneDiagnostics) {
        scenarioAuditSection.appendChild(specialZoneDiagnostics);
      }
      if (diagnosticsUi.loading) {
        scenarioAuditSection.appendChild(createEmptyNote(t("Loading diagnostics…", "ui")));
      } else if (diagnosticsUi.errorMessage) {
        const diagnosticsError = document.createElement("div");
        diagnosticsError.className = "inspector-mini-label mt-3";
        diagnosticsError.textContent = `${t("Unable to load diagnostics", "ui")}: ${diagnosticsUi.errorMessage}`;
        scenarioAuditSection.appendChild(diagnosticsError);
      } else if (activeDiagnosticsLoaded) {
        scenarioAuditSection.appendChild(
          renderScenarioDiagnosticsSummary(state.scenarioDiagnostics, state.scenarioDiagnosticsPreview)
        );
      }
    };

    if (!activeScenarioId) {
      scenarioAuditSection.appendChild(createEmptyNote(t("No scenario active", "ui")));
      return;
    }

    const actions = document.createElement("div");
    actions.className = "mt-3 flex flex-col gap-2";

    const loadButton = document.createElement("button");
    loadButton.type = "button";
    loadButton.className = activeAuditLoaded ? "btn-secondary" : "btn-primary";
    loadButton.disabled = !!auditUi.loading;
    loadButton.textContent = t(activeAuditLoaded ? "Hide Audit Details" : "Load Audit Details", "ui");
    loadButton.addEventListener("click", async () => {
      if (activeAuditLoaded) {
        releaseScenarioAuditPayload(activeScenarioId);
        return;
      }
      try {
        await loadScenarioAuditPayload(activeScenarioId, {
          forceReload: false,
        });
      } catch (error) {
        console.error("Failed to load scenario audit:", error);
      }
    });
    actions.appendChild(loadButton);

    const diagnosticsButton = document.createElement("button");
    diagnosticsButton.type = "button";
    diagnosticsButton.className = activeDiagnosticsLoaded ? "btn-secondary" : "btn-primary";
    diagnosticsButton.disabled = !!diagnosticsUi.loading;
    diagnosticsButton.textContent = t(activeDiagnosticsLoaded ? "Hide Diagnostics" : "Load Diagnostics", "ui");
    diagnosticsButton.addEventListener("click", async () => {
      if (activeDiagnosticsLoaded) {
        setScenarioDiagnosticsState(state);
        renderScenarioAuditPanel();
        return;
      }
      setScenarioDiagnosticsState(state, {
        ui: {
          loading: true,
          errorMessage: "",
          loadedForScenarioId: activeScenarioId,
        },
      });
      renderScenarioAuditPanel();
      try {
        const report = await fetchScenarioDiagnosticsReport(activeScenarioId);
        const previewPayload = await fetchScenarioDiagnosticsReport(activeScenarioId, { preview: true });
        setScenarioDiagnosticsState(state, {
          report,
          preview: previewPayload,
          ui: {
            loading: false,
            errorMessage: "",
            loadedForScenarioId: activeScenarioId,
          },
        });
      } catch (error) {
        console.error("Failed to load scenario diagnostics:", error);
        setScenarioDiagnosticsState(state, {
          ui: {
            loading: false,
            errorMessage: String(error?.message || error || ""),
            loadedForScenarioId: activeScenarioId,
          },
        });
      }
      renderScenarioAuditPanel();
    });
    actions.appendChild(diagnosticsButton);

    if (!activeAuditLoaded) {
      if (auditUi.loading) {
        scenarioAuditSection.appendChild(createEmptyNote(t("Loading audit details…", "ui")));
      } else if (auditUi.errorMessage) {
        const errorNote = createEmptyNote(t("Unable to load audit details", "ui"));
        scenarioAuditSection.appendChild(errorNote);

        const detail = document.createElement("div");
        detail.className = "inspector-mini-label mt-2";
        detail.textContent = auditUi.errorMessage;
        scenarioAuditSection.appendChild(detail);
      }
      appendScenarioDiagnosticsStatus();
      scenarioAuditSection.appendChild(actions);
      return;
    }

    if (auditUi.loading) {
      scenarioAuditSection.appendChild(createEmptyNote(t("Loading audit details…", "ui")));
    } else if (auditUi.errorMessage) {
      const errorDetail = document.createElement("div");
      errorDetail.className = "inspector-mini-label mt-3";
      errorDetail.textContent = `${t("Unable to load audit details", "ui")}: ${auditUi.errorMessage}`;
      scenarioAuditSection.appendChild(errorDetail);
    }

    scenarioAuditSection.appendChild(renderScenarioAuditSummary(state.scenarioAudit, manifestSummary));
    scenarioAuditSection.appendChild(renderScenarioCriticalChecks(state.scenarioAudit));
    scenarioAuditSection.appendChild(renderScenarioAuditBlockers(state.scenarioAudit));
    scenarioAuditSection.appendChild(renderScenarioAuditTopologySummary(state.scenarioAudit));
    appendScenarioDiagnosticsStatus();
    scenarioAuditSection.appendChild(actions);
  };


  const LEGEND_EDITOR_PAGE_SIZE = 10;
  const legendSearch = legendList && documentRef.createElement("input");
  const legendRows = legendList && documentRef.createElement("div");
  let editorEntries = [];
  if (legendSearch) {
    legendSearch.type = "search";
    legendSearch.className = "legend-input legend-search";
    legendRows.style.display = "contents";
    legendSearch.addEventListener("input", () => {
      legendEditorPageIndex = 0;
      renderLegendRows();
    });
  }
  let legendEditorPageIndex = 0;
  let lastLegendKey = null;

  const createLegendLabelRow = ({ color, owner, countryName, index }) => {
    const row = document.createElement("div");
    row.className = "legend-row";

    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.setAttribute("aria-label", t("Edit legend color {color}", "ui", { color }));
    swatch.addEventListener("click", () => openLegendColorEditor(document, state, { color, owner }, refreshLegendEditor));
    swatch.className = "legend-swatch";
    swatch.style.backgroundColor = color;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "legend-input";
    input.placeholder = countryName || t("Category {index}", "ui").replace("{index}", String(index + 1));
    input.setAttribute("aria-label", `${t("Legend", "ui")} ${index + 1}: ${color}`);
    input.value = legendManager.getLabel(color, state);
    const saveLabel = () => {
      legendManager.setLabel(color, input.value, state);
      markDirty("legend-label");
      mapRenderer.renderLegend(legendManager.getUniqueColors(state), legendManager.getLabels(state));
    };
    input.addEventListener("input", saveLabel);

    row.appendChild(swatch);
    row.appendChild(input);
    if (countryName) {
      const fill = documentRef.createElement("button");
      fill.type = "button";
      fill.className = "legend-fill-name";
      fill.title = t("Fill country name", "ui");
      fill.setAttribute("aria-label", fill.title);
      fill.dataset.i18nTitle = "Fill country name";
      fill.dataset.i18nAriaLabel = "Fill country name";
      fill.appendChild(createUiIcon("annotations", { doc: documentRef }));
      fill.addEventListener("click", () => {
        input.value = countryName;
        saveLabel();
      });
      row.appendChild(fill);
    }
    return row;
  };

  const createLegendPagerControls = (pageIndex, pageCount) => {
    const pager = document.createElement("div");
    pager.className = "legend-editor-pager";

    const previousButton = document.createElement("button");
    previousButton.type = "button";
    previousButton.className = "legend-editor-page-btn";
    previousButton.appendChild(createUiIcon("chevron-left", { doc: document }));
    previousButton.ariaLabel = t("Previous page", "ui");
    previousButton.disabled = pageIndex <= 0;
    previousButton.addEventListener("click", () => {
      legendEditorPageIndex = Math.max(0, legendEditorPageIndex - 1);
      renderLegendRows();
    });

    const pageStatus = document.createElement("span");
    pageStatus.className = "legend-editor-page-status";
    pageStatus.textContent = `${pageIndex + 1} / ${pageCount}`;

    const nextButton = document.createElement("button");
    nextButton.type = "button";
    nextButton.className = "legend-editor-page-btn";
    nextButton.appendChild(createUiIcon("chevron-right", { doc: document }));
    nextButton.ariaLabel = t("Next page", "ui");
    nextButton.disabled = pageIndex >= pageCount - 1;
    nextButton.addEventListener("click", () => {
      legendEditorPageIndex = Math.min(pageCount - 1, legendEditorPageIndex + 1);
      renderLegendRows();
    });

    pager.append(previousButton, pageStatus, nextButton);
    return pager;
  };

  const renderLegendRows = () => {
    const query = legendSearch.value.trim().toLowerCase();
    const colors = filterLegendEditorEntries(editorEntries, legendManager.getLabels(state), query);
    const colorItems = colors.map((entry, index) => ({ ...entry, type: "color", index }));
    const specialZoneItems = getVisibleSpecialZoneLegendLayers()
      .filter(layer => layer.name.toLowerCase().includes(query))
      .map(layer => ({ type: "special-zone", layer }));
    const items = [...colorItems, ...specialZoneItems];
    const pageCount = Math.max(1, Math.ceil(items.length / LEGEND_EDITOR_PAGE_SIZE));
    legendEditorPageIndex = Math.min(Math.max(legendEditorPageIndex, 0), pageCount - 1);
    const pageStart = legendEditorPageIndex * LEGEND_EDITOR_PAGE_SIZE;
    const pageItems = items.slice(pageStart, pageStart + LEGEND_EDITOR_PAGE_SIZE);
    const visibleLegendRows = Math.min(Math.max(pageItems.length, 1), LEGEND_EDITOR_PAGE_SIZE);
    const pagerReserve = pageCount > 1 ? 38 : 0;
    legendList.dataset.pageCount = String(pageCount);
    legendList.dataset.paged = pageCount > 1 ? "true" : "false";
    legendList.style.setProperty("--legend-editor-dynamic-max-height", `${Math.min(680, 168 + (visibleLegendRows * 52) + pagerReserve)}px`);
    legendRows.replaceChildren();

    if (!items.length && !query) {
      const empty = document.createElement("div");
      empty.className = "legend-empty-state";
      empty.textContent = t("先生成或填充地图颜色，再在这里修改图例名称。", "ui");
      legendRows.appendChild(empty);
      return;
    }

    pageItems.filter((item) => item.type === "color").forEach((item) => {
      legendRows.appendChild(createLegendLabelRow(item));
    });
    const visibleSpecialZoneLayers = pageItems
      .filter((item) => item.type === "special-zone")
      .map((item) => item.layer);
    appendSpecialZoneLegendRows(visibleSpecialZoneLayers, legendRows);
    if (pageCount > 1) {
      legendRows.appendChild(createLegendPagerControls(legendEditorPageIndex, pageCount));
    }
  };

  const refreshLegendEditor = () => {
    if (!legendList) return;
    incrementSidebarCounter("legendRenders");
    editorEntries = legendManager.getEditorEntries(state);
    const key = JSON.stringify([
      editorEntries, legendManager.getLabels(state), legendManager.getConfig(state),
      legendManager.getSpecialZoneSignature(state), state.currentLanguage,
    ]);
    if (key === lastLegendKey && legendList.dataset.ready === "true") return;
    lastLegendKey = key;
    legendList.dataset.ready = "true";
    legendSearch.placeholder = t("Search legend or country name", "ui");
    legendSearch.setAttribute("aria-label", legendSearch.placeholder);
    legendList.replaceChildren(createLegendGeneratorControls(), legendSearch, legendRows);
    renderLegendRows();
  };

  const bindEvents = () => {
    refreshProjectSaveStatus();
    if (projectName && !projectName.dataset.bound) {
      projectName.addEventListener("input", () => {
        state.projectName = projectName.value;
        markDirty("project-name");
      });
      projectName.dataset.bound = "true";
    }
    syncProjectPackageContentAvailability();
    if (projectDownloadFormat?.dataset && !projectDownloadFormat.dataset.packageContentsBound) {
      projectDownloadFormat.addEventListener?.("change", syncProjectPackageContentAvailability);
      projectDownloadFormat.dataset.packageContentsBound = "true";
    }
    registerRuntimeHook(state, "showProjectMigrationDetailsFn", regions => {
      const dialog = documentRef.createElement("dialog");
      const heading = documentRef.createElement("h2");
      heading.textContent = t("Unmatched map regions", "ui");
      dialog.setAttribute("aria-label", heading.textContent);
      dialog.appendChild(heading);
      for (const { featureId, color, targetIds = [] } of regions) {
        const row = documentRef.createElement("p");
        row.textContent = [featureId, color].filter(Boolean).join(" · ");
        const features = [featureId, ...targetIds].map(id => state.landIndex?.get(id)).filter(feature => feature?.geometry);
        if (features.length) {
          const locate = documentRef.createElement("button");
          locate.type = "button";
          locate.textContent = t("Locate on Map", "ui");
          locate.addEventListener("click", () => {
            dialog.close();
            focusLandFeatures(features, mapRenderer.focusGeoBounds);
          });
          row.appendChild(locate);
        } else {
          row.append(" · ", t("Location unavailable on this map", "ui"));
        }
        dialog.appendChild(row);
      }
      const close = documentRef.createElement("button");
      close.type = "button";
      close.textContent = t("Close", "ui");
      close.addEventListener("click", () => dialog.close());
      dialog.appendChild(close);
      dialog.addEventListener("close", () => dialog.remove(), { once: true });
      documentRef.body.appendChild(dialog);
      dialog.showModal();
    });
    const recentList = documentRef.getElementById("recentProjectList");
    const saveAsBtn = documentRef.getElementById("projectSaveAsBtn");
    const showOpenError = error => {
      if (error.name === "AbortError") return;
      console.error("Project open failed", error);
      showToast(t("Unable to open the file. Check file access and try again.", "ui"), { tone: "error" });
    };
    const renderRecent = projects => {
      recentList.replaceChildren();
      for (const project of projects) {
        const button = documentRef.createElement("button");
        button.type = "button";
        button.textContent = [project.name, project.scenario, new Date(project.time).toLocaleString()].filter(Boolean).join(" · ");
        button.addEventListener("click", async () => {
          try {
            if (await project.handle.requestPermission({ mode: "readwrite" }) !== "granted") {
              showToast(t("File access was not granted.", "ui"), { tone: "warning" });
              return;
            }
            await importProjectFile(await project.handle.getFile(), project.handle);
          } catch (error) { showOpenError(error); }
        });
        recentList.appendChild(button);
      }
    };
    const recordRecent = async handle => {
      if (!recentList || !handle) return;
      try {
        renderRecent(await rememberProject({ handle, name: state.projectName || handle.name,
          scenario: state.activeScenarioManifest?.display_name || state.activeScenarioId || "", time: Date.now() }));
      } catch (error) { console.warn("Recent projects unavailable", error); }
    };
    const describeWarnings = warnings => t("Could not restore {resource}.", "ui")
      .replace("{resource}", warnings.map(item => importResourceLabel(item.resource, t)).join(", "));
    const exportProject = async (saveAs = false) => {
      if (projectExportBusy) return false;
      projectExportBusy = true;
      const buttons = [downloadProjectBtn, workspaceSaveBtn, saveAsBtn].filter(Boolean);
      const disabledStates = buttons.map((button) => button.disabled);
      buttons.forEach((button) => { button.disabled = true; button.ariaBusy = "true"; });
      refreshProjectSaveStatus(t("Exporting project file with appearance and transport settings.", "ui"));
      try {
        const exported = await fileManager.exportProject(state, {
          format: projectDownloadFormat?.value || "json",
          destination: saveAs ? "picker" : projectDownloadDestination?.value || "picker",
          ...(saveAs ? { saveAs: true } : {}),
          packageContents: projectPackageContents?.value || "recommended",
        });
        refreshProjectSaveStatus(exported === false ? t("Project export cancelled.", "ui") : "");
        if (exported === true) await recordRecent(state.projectFileBinding?.handle);
        return exported === true;
      } catch (error) {
        refreshProjectSaveStatus(String(error?.message || error || ""));
        showToast(String(error?.message || error || t("Unknown error", "ui")), { title: t("Project save failed", "ui"), tone: "error" });
        return false;
      } finally {
        projectExportBusy = false;
        buttons.forEach((button, index) => { button.disabled = disabledStates[index]; button.ariaBusy = "false"; });
      }
    };
    registerRuntimeHook(state, "runProjectSaveFn", exportProject);
    registerRuntimeHook(state, "runProjectSaveAsFn", () => exportProject(true));
    [downloadProjectBtn, workspaceSaveBtn, saveAsBtn].forEach((button) => {
      if (!button || button.dataset.bound) return;
      button.addEventListener("click", () => exportProject(button === saveAsBtn));
      button.dataset.bound = "true";
    });

    const importProjectFile = async (file, fileHandle = null) => {
      if (file && !(await confirmReplaceCurrentProject(file.name))) return;
      projectImportController?.abort();
      const importController = new AbortController();
      projectImportController = importController;
      if (!file) {
        projectImportController = null;
        refreshProjectSaveStatus();
        return;
      }
      refreshProjectSaveStatus(t("Project import started. Appearance and transport settings will be restored from the file.", "ui"));
      lastProjectImportSummary = null;
      try {
        const { file: importFile, preview, projectPayload } = await prepareProjectImportFile(file, {
          materializeFile: false,
          signal: importController.signal,
        });
        if (importController.signal.aborted) return;
        const confirmed = await confirmProjectPackagePreview(preview);
        if (importController.signal.aborted) return;
        if (!confirmed) {
          refreshProjectSaveStatus(t("Project import cancelled.", "ui"));
          return;
        }
        const outcome = await importProjectThroughFunnel(importFile, {
          projectPayload,
          fileName: file.name,
          fileHandle,
          signal: importController.signal,
          ui: {
            t,
            showAppDialog,
            showToast,
          },
          hooks: {
            refreshColorState: mapRenderer.refreshColorState,
            onProjectImportComplete: completeProjectImportStatus,
            onProjectImportError: failProjectImportStatus,
            onProjectImportRecoveryState: recovery => {
              if (projectImportController && projectImportController !== importController) return;
              if (recovery.phase === "complete") refreshProjectSaveStatus();
              else if (recovery.warnings.length) refreshProjectSaveStatus(
                describeWarnings(recovery.warnings)
              );
            },
          },
        });
        if (importController.signal.aborted) return;
        if (outcome?.status === "committed" || outcome?.status === "committed-with-warnings") await recordRecent(fileHandle);
        if (outcome?.status === "committed-with-warnings") {
          refreshProjectSaveStatus(describeWarnings(outcome.warnings));
        } else if (outcome?.status === "failed" && outcome.reason === "import-in-progress") {
          refreshProjectSaveStatus(t("Project import is already in progress.", "ui"));
        }
      } catch (error) {
        if (importController.signal.aborted) return;
        console.error("Project import failed", error);
        const message = t(error?.userMessage || "Unable to read the selected file.", "ui");
        refreshProjectSaveStatus(message);
        if (typeof showToast === "function") {
          showToast(message, {
            title: t("Project import failed", "ui"),
            tone: "error",
          });
        }
      } finally {
        if (projectImportController === importController) {
          projectImportController = null;
        }
      }
    };
    registerRuntimeHook(state, "runProjectImportFileFn", importProjectFile);
    bindProjectFileDrop(documentRef.getElementById("mapContainer"), state, t);

    if (recentList) listRecentProjects().then(renderRecent).catch(error => console.warn("Recent projects unavailable", error));
    if (uploadProjectBtn && projectFileInput && !uploadProjectBtn.dataset.bound) {
      uploadProjectBtn.addEventListener("click", async () => {
        if (!globalThis.showOpenFilePicker) return projectFileInput.click();
        try {
          const [handle] = await globalThis.showOpenFilePicker({ types: [{
            description: t("Load Project", "ui"), accept: { "application/json": [".json"], "application/zip": [".zip"] },
          }] });
          await importProjectFile(await handle.getFile(), handle);
        } catch (error) { showOpenError(error); }
      });
      uploadProjectBtn.dataset.bound = "true";
    }

    if (projectFileInput && !projectFileInput.dataset.bound) {
      projectFileInput.addEventListener("change", () => {
        const file = projectFileInput.files?.[0];
        projectFileInput.value = "";
        return callRuntimeHook(state, "runProjectImportFileFn", file);
      });
      projectFileInput.dataset.bound = "true";
    }

    if (debugModeSelect && !debugModeSelect.dataset.bound) {
      debugModeSelect.value = String(state.debugMode || "PROD").toUpperCase();
      debugModeSelect.addEventListener("change", (event) => {
        mapRenderer.setDebugMode(event.target.value);
      });
      debugModeSelect.dataset.bound = "true";
    }

  };

  return {
    bindEvents,
    refreshProjectSaveStatus,
    refreshLegendEditor,
    renderScenarioAuditPanel,
  };
}
