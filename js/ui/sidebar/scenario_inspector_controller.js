import { resolveCatalogEntryForTag, resolvePresetFeatureIds, resolveVariantUnion, getResolvedReleasableBoundaryVariant } from "../../core/releasable_manager.js";
import { selectScenarioBoundaryVariant } from "./scenario_territory_controller.js";
import { getGroupDisplayLabel } from "../../core/country_group_provider.js";

export function renderCountryGroupButtons(container, countryState, {
  t, language, translateGeo, selectedSystemId, selectSystem,
  createInspectorActionButton, renderGroupRow, createEmptyNote,
}) {
  const available = countryState.groupSystems.filter(system => system.groups.length);
  const systems = available.length ? available : countryState.groupSystems;
  const selected = systems.find((system) => system.id === selectedSystemId) || systems[0];
  const sourceLabel = (system) => system.id === "scenario_districts"
    ? t("Scenario districts", "ui")
    : (language === "zh" ? system.labelZh || t(system.label || "Modern administrative regions", "ui")
      : system.label || t("Modern administrative regions", "ui"));
  if (selected && systems.filter((system) => system.groups.length).length <= 1) {
    const note = document.createElement("small");
    note.className = "scenario-action-hint";
    note.textContent = sourceLabel(selected);
    container.appendChild(note);
  }
  if (systems.filter((system) => system.groups.length).length > 1) {
    const toggle = document.createElement("div");
    toggle.className = "frontline-segmented-field country-group-system-toggle";
    systems.forEach((system) => {
      const button = createInspectorActionButton(sourceLabel(system), () => {
        selectSystem(system.id);
        container.replaceChildren();
        renderCountryGroupButtons(container, countryState, {
          t, language, translateGeo, selectedSystemId: system.id, selectSystem,
          createInspectorActionButton, renderGroupRow, createEmptyNote,
        });
      });
      button.className = `frontline-segmented-choice${selected.id === system.id ? " is-active" : ""}`;
      button.setAttribute("aria-pressed", String(selected.id === system.id));
      toggle.appendChild(button);
    });
    container.appendChild(toggle);
  }
  const groups = selected?.groups || [];
  groups.forEach((group) => container.appendChild(
    renderGroupRow(group, getGroupDisplayLabel(group, language, translateGeo))
  ));
  if (!groups.length) container.appendChild(createEmptyNote(t("No hierarchy groups", "ui")));
}

export function createScenarioInspectorController({
  renderUnification,
  t,
  getView,
  selectGroupSystem,
  getCountryState,
  storeVisualOpen,
  selectInspectorCountry,
  formatSubjectRelation,
  getResolvedCountryColor,
  getScenarioSubjectChildrenForParent,
  getReleasableChildrenForParent,
  appendActionSection,
  createInspectorActionButton,
  createHierarchyGroupRow,
  applyHierarchyGroupWithMode,
  render,
  createEmptyNote,
  renderRegionalPresets,
  normalizeCountryCode,
  applyScenarioReleasableCoreTerritory,
  selectedCountryActionsSection,
  scheduleAdaptiveInspectorHeights,
  setScenarioVisualAdjustmentsOpen,
  filterToVisibleFeatureIds,
  clearVisualOverridesForFeatureIds,
  showToast,
  applyVisualColorToOwnedRegions,
  clearCountryVisualOverrides,
  renderCountryColorSyncAffordance,
  // Catalog access is injectable for tests; the sidebar uses the releasable manager.
  resolveTerritoryEntry = resolveCatalogEntryForTag,
  resolveTerritoryFeatureIds = resolvePresetFeatureIds,
  getSelectedBoundaryVariant = getResolvedReleasableBoundaryVariant,
  selectBoundaryVariant = selectScenarioBoundaryVariant,
}) {
  const appendScenarioCountryCard = (container, countryState, { parentReturn = false } = {}) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = parentReturn
      ? "list-row scenario-action-card scenario-navigation-card scenario-parent-return-btn"
      : "list-row scenario-action-card";
    card.addEventListener("click", () => selectInspectorCountry(countryState.code));
    const copy = document.createElement("div");
    copy.className = "scenario-action-card-copy";
    const title = document.createElement("div");
    title.className = "country-row-title";
    title.textContent = countryState.displayName;
    const meta = document.createElement("div");
    meta.className = "country-select-meta";
    const subjectLabel = !parentReturn && countryState.scenarioSubject
      ? formatSubjectRelation(countryState) : "";
    meta.textContent = subjectLabel ? `(${countryState.code}) · ${subjectLabel}` : `(${countryState.code})`;
    copy.appendChild(title);
    copy.appendChild(meta);
    const side = document.createElement("div");
    side.className = "country-row-actions";
    const swatch = document.createElement("span");
    swatch.className = "country-select-swatch";
    swatch.style.backgroundColor = getResolvedCountryColor(countryState);
    side.appendChild(swatch);
    card.appendChild(copy);
    card.appendChild(side);
    container.appendChild(card);
  };

  const appendScenarioChildCountryRows = (container, childStates = []) => {
    const children = Array.isArray(childStates) ? childStates : [];
    children.forEach((childState) => appendScenarioCountryCard(container, childState));
  };

  const resolveParentState = (countryState) => {
    if (!countryState?.scenarioSubject) return null;
    const parentCode = normalizeCountryCode(
      countryState?.parentOwnerTag
      || (Array.isArray(countryState?.parentOwnerTags) ? countryState.parentOwnerTags[0] : "")
    );
    return parentCode ? getCountryState(parentCode) : null;
  };

  // 宗主国、附属政府、可释放国家同属「相关政府」：宗主国不再单独悬在本国城市下面。
  const renderScenarioRelatedCountryGroups = (container, countryState) => {
    const parentState = resolveParentState(countryState);
    const subjectChildren = getScenarioSubjectChildrenForParent(countryState?.code);
    const releasableChildren = getReleasableChildrenForParent(countryState?.code);
    if (!parentState && !subjectChildren.length && !releasableChildren.length) return;

    const section = appendActionSection(container, t("Related Governments", "ui"), {
      bodyClassName: "inspector-action-list-natural",
    });

    if (parentState) {
      const label = document.createElement("div");
      label.className = "inspector-mini-label";
      label.textContent = t("Overlord", "ui");
      section.appendChild(label);
      appendScenarioCountryCard(section, parentState, { parentReturn: true });
    }

    if (subjectChildren.length) {
      const label = document.createElement("div");
      label.className = "inspector-mini-label";
      label.textContent = t("Subject Governments", "ui");
      section.appendChild(label);
      appendScenarioChildCountryRows(section, subjectChildren);
    }

    if (releasableChildren.length) {
      const label = document.createElement("div");
      label.className = "inspector-mini-label";
      label.textContent = t("Releasable Countries", "ui");
      section.appendChild(label);
      appendScenarioChildCountryRows(section, releasableChildren);
    }
  };

  const createPairedActions = (parent, actions) => {
    const row = document.createElement("div");
    row.className = "inspector-form-actions";
    for (const [label, onClick] of actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sidebar-action-secondary";
      button.textContent = label;
      button.addEventListener("click", onClick);
      row.appendChild(button);
    }
    parent.appendChild(row);
    return [...row.children];
  };

  const renderScenarioVisualAdjustments = (container, countryState) => {
    const details = document.createElement("details");
    details.className = "scenario-visual-adjustments inspector-action-section";
    details.open = true;
    selectedCountryActionsSection?.classList.toggle("has-open-visual-adjustments", details.open);
    details.addEventListener("toggle", () => {
      storeVisualOpen(details.open);
      selectedCountryActionsSection?.classList.toggle("has-open-visual-adjustments", details.open);
      scheduleAdaptiveInspectorHeights();
    });

    const summary = document.createElement("summary");
    summary.className = "section-header";
    summary.textContent = t("Color", "ui");
    details.appendChild(summary);

    const body = document.createElement("div");
    body.className = "scenario-visual-adjustments-body";
    if (countryState) renderCountryColorSyncAffordance(body, countryState);

    if (!countryState) {
      body.appendChild(
        createEmptyNote(t("Select a country to inspect territories, presets, and releasables.", "ui"))
      );
      details.appendChild(body);
      container.appendChild(details);
      return;
    }

    // 「颜色」折叠区只放颜色同步与涂满/清除；层级分组、区域预设和领土是与它并列的分区。
    details.appendChild(body);
    container.appendChild(details);
    const entry = resolveTerritoryEntry(countryState.code);
    const pairedBorder = !!entry?.boundary_remainder_tag;
    const appendTerritorySection = () => {
      if (!entry) return;
      const territoryIds = resolveTerritoryFeatureIds(entry);
      const coreSection = appendActionSection(container,
        pairedBorder ? t("Boundary Variants", "ui") : t("Territory", "ui"));
      const selectedVariant = getSelectedBoundaryVariant(entry);
      if (selectedVariant) {
        const select = document.createElement("select");
        select.className = "select-input";
        select.setAttribute("aria-label", t("Boundary variant", "ui"));
        const zh = getView().language === "zh";
        const description = (variant) => (zh && variant.description_zh) || variant.description;
        select.title = description(selectedVariant);
        for (const variant of entry.boundary_variants) {
          const option = document.createElement("option");
          option.value = variant.id;
          option.textContent = (zh && variant.label_zh) || variant.label;
          option.title = description(variant);
          select.appendChild(option);
        }
        select.value = selectedVariant.id;
        select.addEventListener("change", () => selectBoundaryVariant(
          countryState.code, select.value, () => selectInspectorCountry(countryState.code)
        ));
        coreSection.appendChild(select);
        if (pairedBorder) {
          const note = document.createElement("p");
          note.className = "scenario-action-hint";
          note.textContent = description(selectedVariant);
          coreSection.appendChild(note);
        }
      }
      const companionInputs = [];
      for (const action of entry.companion_actions || []) {
        if (action.hidden_in_ui) continue;
        const label = document.createElement("label");
        label.className = "toggle-label";
        label.title = action.description || "";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.className = "checkbox-input";
        input.value = action.id;
        input.checked = !!action.auto_apply_on_core_territory;
        input.disabled = !getCountryState(action.target_owner_tag);
        const text = document.createElement("span");
        text.textContent = action.label + (input.disabled
          ? ` — ${t("Target country is not in this scenario", "ui")}` : "");
        label.appendChild(input);
        label.appendChild(text);
        coreSection.appendChild(label);
        companionInputs.push(input);
      }

      const [applyVisualBtn, clearVisualBtn] = createPairedActions(coreSection, [[
        t("Apply territory", "ui"),
        () => {
          applyScenarioReleasableCoreTerritory(countryState, {
            filterToVisibleFeatureIds,
            companionActionIds: companionInputs.filter((input) => input.checked && !input.disabled).map((input) => input.value),
          });
          setScenarioVisualAdjustmentsOpen(true);
        },
      ], [
        t("Clear Territory Visual Overrides", "ui"),
        () => {
          const requestedFeatureIds = pairedBorder ? resolveVariantUnion(entry) : resolveTerritoryFeatureIds(entry);
          const { matchedIds } = filterToVisibleFeatureIds(requestedFeatureIds);
          if (pairedBorder && matchedIds.length !== requestedFeatureIds.length) {
            showToast(t("Current map does not include this preset's detail features. Load detail topology and try again.", "ui"), {
              title: t("Preset not applied", "ui"), tone: "warning", duration: 4200,
            });
            return;
          }
          const result = clearVisualOverridesForFeatureIds(matchedIds, {
            render,
            historyKind: "scenario-core-clear-visual",
            dirtyReason: "scenario-core-clear-visual",
          });
          if (result.changed > 0) {
            showToast(
              `${t("Cleared", "ui")} ${result.changed} ${t("features", "ui")}`,
              {
                title: t("Visual overrides cleared", "ui"),
                tone: "success",
                duration: 2800,
              }
            );
          } else {
            showToast(t("No visual overrides to clear.", "ui"), {
              title: t("No changes", "ui"),
              tone: "info",
              duration: 2600,
            });
          }
          setScenarioVisualAdjustmentsOpen(true);
        },
      ]]);
      applyVisualBtn.disabled = !territoryIds.length;
      clearVisualBtn.disabled = !territoryIds.length;
      const hint = document.createElement("p");
      hint.className = "scenario-action-hint";
      hint.textContent = pairedBorder
        ? t("Apply both countries' colors in one undoable edit. Opening ownership stays unchanged.", "ui")
        : t("Paints with this country's current color; can be undone.", "ui");
      coreSection.appendChild(hint);

      if (!territoryIds.length) {
        coreSection.appendChild(createEmptyNote(t("No core territory defined", "ui")));
      }
    };

    if (countryState.releasable) {
      appendTerritorySection();
    } else {
      if (pairedBorder) appendTerritorySection();
      const countrySection = body;

      createPairedActions(countrySection, [[
        t("Paint Reference Regions With Country Color", "ui"),
        () => {
          const result = applyVisualColorToOwnedRegions(countryState);
          if (result.changed > 0) {
            showToast(
              `${t("Applied", "ui")} ${result.changed}/${result.matchedCount} ${t("features", "ui")}`,
              {
                title: t("Visual color applied", "ui"),
                tone: "success",
                duration: 2800,
              }
            );
          } else {
            showToast(t("No reference regions were recolored.", "ui"), {
              title: t("No changes", "ui"),
              tone: "info",
              duration: 2600,
            });
          }
          setScenarioVisualAdjustmentsOpen(true);
        },
      ], [
        t("Clear Reference Region Color Edits", "ui"),
        () => {
          const result = clearCountryVisualOverrides(countryState);
          if (result.changed > 0) {
            showToast(
              `${t("Cleared", "ui")} ${result.changed} ${t("features", "ui")}`,
              {
                title: t("Visual overrides cleared", "ui"),
                tone: "success",
                duration: 2800,
              }
            );
          } else {
            showToast(t("No visual overrides to clear.", "ui"), {
              title: t("No changes", "ui"),
              tone: "info",
              duration: 2600,
            });
          }
          setScenarioVisualAdjustmentsOpen(true);
        },
      ]]);

      if (countryState.hierarchyGroups.length > 0) {
        const groupSection = appendActionSection(container, t("Hierarchy Groups", "ui"));
        renderCountryGroupButtons(groupSection, countryState, {
          t,
          language: getView().language,
          translateGeo: (label) => t(label, "geo"),
          selectedSystemId: getView().inspectorGroupSystemByCode?.[countryState.code],
          selectSystem: (id) => selectGroupSystem(countryState.code, id),
          createInspectorActionButton,
          createEmptyNote,
          renderGroupRow: (group, label) => createHierarchyGroupRow(countryState.code, group, label, () => {
            applyHierarchyGroupWithMode(group, {
              mode: "visual",
              color: getView().selectedColor,
              render,
              visualHistoryKind: "scenario-hierarchy-apply-visual",
              visualDirtyReason: "scenario-hierarchy-apply-visual",
            });
            setScenarioVisualAdjustmentsOpen(true);
          }),
        });
      }

      renderRegionalPresets(container, countryState, { mode: "visual" });
      if (!pairedBorder) appendTerritorySection();
    }
  };

  const renderScenarioActionsPanel = (container, countryState) => {
    container.replaceChildren();

    if (!countryState) {
      container.appendChild(createEmptyNote(t("Select a country to inspect territories, presets, and releasables.", "ui")));
      return;
    }

    renderUnification?.(container, countryState);
    renderScenarioRelatedCountryGroups(container, countryState);
    renderScenarioVisualAdjustments(container, countryState);
  };

  return { renderScenarioActionsPanel };
}
