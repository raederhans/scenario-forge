import { getDivisionLandId } from "../../core/map_renderer/public.js";
import {
  applyStationChanges, changeDivisions, editableFrontSection, frontPaths, isFront, nextForceId, normalizeDivisionSections,
} from "../../core/divisions/model.js";
import { planFrontDeployment } from "../../core/divisions/orders.js";
import { commitForces, setDivisionEditor } from "../../core/divisions/actions.js";
import { patchStrategicOverlayEditorState } from "../../core/state/actions/strategic_overlay_actions.js";
import { hasScenarioAnnotationPresets, loadScenarioAnnotationEntries } from "../../core/scenario/scenario_annotation_packs.js";
import { createButton } from "../components/button.js";
import { syncStyledSelect } from "../components/styled_selects.js";
import { createTextInput } from "../components/text_input.js";
import { element, syncChoices } from "./division_view.js";
import { createDivisionBorderPicker } from "./division_border_picker.js";

function mountFrontControls(ui, t) {
  function button(id, text, variant = "secondary") {
    const node = createButton({ variant, label: t(text, "ui"), i18nKey: text, size: "sm" });
    node.id = `division${id}`;
    return node;
  }
  function row(...nodes) {
    const node = element("div", "division-actions");
    node.append(...nodes);
    return node;
  }
  const sectionLabel = element("label", "division-front-field", t("Responsibility sector", "ui"));
  sectionLabel.dataset.i18n = "Responsibility sector";
  sectionLabel.htmlFor = "divisionDutySection";
  const duty = element("select", "select-input");
  duty.id = "divisionDutySection";
  const dutyFields = element("div", "division-front-fields");
  dutyFields.append(sectionLabel, duty);
  ui.assign.parentElement.before(dutyFields);
  const sideFields = element("div", "division-front-fields");
  const sideLabel = element("label", "division-front-field", t("Deployment side", "ui"));
  sideLabel.dataset.i18n = "Deployment side";
  const side = element("select", "select-input");
  side.id = sideLabel.htmlFor = "divisionDeploymentSide";
  sideFields.append(sideLabel, side);
  ui.preview.parentElement.before(sideFields);
  const broad = element("details", "division-fold division-front-scopes");
  const broadLabel = element("summary", "", t("Reposition more divisions", "ui"));
  broadLabel.dataset.i18n = "Reposition more divisions";
  const allCount = element("p", "division-hint");
  const sectionCount = element("p", "division-hint");
  const previewAll = button("PreviewAll", "Preview whole front");
  const deployAll = button("DeployAll", "Reposition whole front");
  const previewSection = button("PreviewSection", "Preview sector");
  const deploySection = button("DeploySection", "Reposition sector");
  const sectorTools = element("div", "division-front-fields");
  sectorTools.append(sectionCount, row(previewSection, deploySection));
  const broadFields = element("div", "division-front-fields");
  broadFields.append(allCount, row(previewAll, deployAll), sectorTools);
  broad.append(broadLabel, broadFields);
  ui.deployHint.after(broad);
  ui.deployHint.setAttribute("aria-live", "polite");
  const breakdown = element("p", "division-hint division-front-breakdown");
  ui.deployHint.after(breakdown);

  const nameLabel = "Sector name";
  const name = createTextInput({ ariaLabel: t(nameLabel, "ui"), placeholder: t(nameLabel, "ui"), autocomplete: "off" });
  name.id = "divisionSectorName";
  name.maxLength = 160;
  name.dataset.i18nAriaLabel = name.dataset.i18nPlaceholder = nameLabel;
  const rename = button("RenameSector", "Save sector name");
  const nameFields = element("div", "division-front-fields division-front-name");
  nameFields.append(name, rename);
  ui.editSection.after(nameFields);

  const pick = button("PickBorder", "Pick sections on map");
  const finishPick = button("FinishBorder", "Save picked front", "primary");
  const undoPick = button("UndoBorder", "Undo pick");
  const cancelPick = button("CancelBorder", "Cancel");
  const pickHint = element("p", "division-hint");
  pickHint.setAttribute("aria-live", "polite");
  const pickEntry = row(pick);
  const pickStatus = element("div", "division-front-fields division-border-picking");
  pickStatus.hidden = pickEntry.hidden = true;
  pickStatus.append(pickHint, row(finishPick, undoPick, cancelPick));
  ui.trace.parentElement.after(pickEntry, pickStatus);
  return { duty, dutyFields, side, sideFields, broad, allCount, sectionCount, previewAll, deployAll, previewSection, deploySection,
    sectorTools, breakdown, name, rename, pick, pickEntry, finishPick, undoPick, cancelPick, pickHint, pickStatus };
}

export function bindDivisionFronts({ state, ui, mapRenderer, t, showToast, confirm, closeDrawers, selectMany, focus }) {
  let lines = [];
  let current;
  let borders;
  let neighborsKey = "";
  let countries;
  let loading = false;
  let readingNeighbors = false;
  let locked = false;
  let sections = [];
  let mainSections = [];
  let sectionPair = "";
  let deploymentPlan;
  const controls = mountFrontControls(ui, t);
  let dutyId = "";
  let dutySelection = "";
  let sideKey = "";
  let chosenSide = "";
  let nameKey = "";
  const labelOf = line => line.label || t("Front {number}", "ui", { number: lines.indexOf(line) + 1 });
  const active = () => state.divisionEditor;
  const members = () => state.divisions.filter(unit => unit.nationTag === active().nationTag && unit.frontId === current?.id);
  const dutySections = () => normalizeDivisionSections(current?.divisionSections, frontPaths(current).length);
  const dutyLabel = (section, index) => section.label || t("Sector {number}", "ui", { number: index + 1 });
  function ensureVisible() {
    if (state.annotationView?.showOperationalLines === false) {
      document.querySelector('[data-annotation-view="showOperationalLines"]')?.click();
    }
  }
  function choose(line) {
    ensureVisible();
    if (active().preview) setDivisionEditor({ preview: null });
    mapRenderer.selectOperationalLineById(line?.id || "");
    if (!line) setDivisionEditor({ frontId: "", editingFront: false });
  }

  function sectionChoices(paths) {
    return paths.map((points, i) => {
      const [lon, lat] = points[Math.floor(points.length / 2)];
      const km = borders?.lineLength(points);
      const position = Math.abs(lat).toFixed(1) + (lat < 0 ? "°S " : "°N ") + Math.abs(lon).toFixed(1) + (lon < 0 ? "°W" : "°E");
      const length = km == null ? "" : (km < 1 ? km.toFixed(1) : Math.round(km)) + " km · ";
      return [String(i), (i + 1) + " · " + length + position];
    });
  }
  function updateSections() {
    const tag = active().nationTag;
    const pair = tag + "/" + ui.neighbor.value;
    const previous = sectionPair === pair ? ui.borderSection.value : "";
    sectionPair = pair;
    sections = ui.neighbor.value && borders ? borders.traceBorder(state, tag, ui.neighbor.value) : [];
    const choices = sectionChoices(sections);
    // Tiny enclaves and fragments remain available individually or with the
    // complete border. Offer the long sections together for division placement.
    const minKm = 10;
    mainSections = sections.filter(path => borders.lineLength(path) >= minKm);
    const offerMain = mainSections.length > 1 && mainSections.length < sections.length;
    if (sections.length > 1) choices.unshift(["all", t("All sections ({count})", "ui", { count: sections.length })]);
    if (offerMain) choices.unshift(["main", t("Main sections ({count}, ≥{km} km)", "ui", { count: mainSections.length, km: minKm })]);
    syncChoices(ui.borderSection, choices, choices.some(([value]) => value === previous) ? previous : offerMain ? "main" : "0");
    ui.borderSection.hidden = choices.length < 2;
    ui.neighbor.hidden = !ui.neighbor.options.length;
    ui.trace.parentElement.hidden = !choices.length;
    ui.trace.disabled = locked || active().borderPicking || !choices.length;
    ui.borderHint.textContent = t(!choices.length ? "No shared land border found. Draw a front on the map."
      : choices.length > 1 ? "Choose sections, then locate them to preview the border." : "Trace the shared land border.", "ui");
  }

  async function updateNeighbors() {
    if (!ui.frontBuilder.open || !active().active) return;
    const tag = active().nationTag;
    const key = [state.activeScenarioId, tag, state.topologyRevision, state.currentLanguage, state.landData?.features?.length,
      state.scenarioDataGeneration, state.colorRevision].join("/");
    if (key === neighborsKey) return;
    neighborsKey = key;
    readingNeighbors = true;
    ui.trace.disabled = true;
    ui.neighbor.disabled = true;
    ui.borderSection.hidden = ui.trace.parentElement.hidden = true;
    sections = mainSections = [];
    ui.borderHint.textContent = t("Reading shared borders…", "ui");
    try {
      borders ||= await import("../../core/divisions/borders.js");
      if (key !== neighborsKey) return;
      if (!active().active || tag !== active().nationTag) {
        readingNeighbors = false;
        neighborsKey = "";
        return;
      }
      const options = borders.listBorderNeighbors(state, tag).map(code => [code, countries.get(code) || code]);
      syncChoices(ui.neighbor, options, options.find(([code]) => code === ui.neighbor.value)?.[0] || options[0]?.[0]);
      readingNeighbors = false;
      updateSections();
      renderPickStatus();
    } catch {
      if (key !== neighborsKey) return;
      readingNeighbors = false;
      syncChoices(ui.neighbor, [], "");
      renderPickStatus();
      ui.borderHint.textContent = t("Borders unavailable. Draw a front on the map.", "ui");
      neighborsKey = "";
    }
  }

  function chosenSections() {
    const value = ui.borderSection.value;
    if (value === "main") return mainSections;
    return value === "all" ? sections : [sections[Number(value)]].filter(Boolean);
  }
  function locateBorder() {
    const [points, ...additionalPaths] = chosenSections();
    if (points) {
      setDivisionEditor({ preview: { kind: "border", points, additionalPaths } });
      focus([points, ...additionalPaths].flat());
    }
  }

  function renderPickStatus(status = picker.status()) {
    const picking = !!status;
    controls.pickStatus.hidden = !picking;
    controls.pickEntry.hidden = picking || readingNeighbors || !ui.neighbor.options.length;
    controls.pick.disabled = locked || !borders || readingNeighbors;
    controls.finishPick.disabled = !status?.count || !!status.started;
    controls.undoPick.disabled = !status?.count && !status?.started;
    ui.neighbor.disabled = picking || locked || readingNeighbors || !ui.neighbor.options.length;
    ui.borderSection.disabled = picking || locked || readingNeighbors;
    ui.locateSection.disabled = picking || locked || readingNeighbors;
    ui.lineName.disabled = picking;
    if (!status) return;
    const key = status.started ? "Click the other end of this sector. {count} added."
      : status.count ? "{count} sectors added. Pick another start or save the front."
        : "Click one end of a sector on a shared border.";
    controls.pickHint.textContent = t(key, "ui", { count: status.count });
  }

  function createBorderFront(paths, neighbor) {
    const [points, ...additionalPaths] = paths;
    if (!points?.length) return;
    const tag = active().nationTag;
    const line = {
      id: nextForceId(state.operationalLines, "border_"), label: ui.lineName.value.trim() || tag + " · " + neighbor,
      borderTags: [tag, neighbor],
      kind: "frontline", stylePreset: "frontline", points, labelOnPath: !additionalPaths.length, labelSize: 11,
      divisionSections: normalizeDivisionSections(null, paths.length),
      ...(additionalPaths.length ? { additionalPaths } : {}),
      stroke: null, width: 0, opacity: 1, attachedCounterIds: [],
    };
    mapRenderer.addScenarioAnnotationPresets({ operationalLines: [line] }, "create-border-front");
    choose(line);
    focus(paths.flat());
    ui.frontBuilder.open = false;
    ui.lineName.value = "";
  }

  const picker = createDivisionBorderPicker({ state, onStatus: renderPickStatus, onSave: createBorderFront,
    onNeighbor(neighbor) {
      if (ui.neighbor.value === neighbor) return;
      ui.neighbor.value = neighbor;
      syncStyledSelect(ui.neighbor);
      updateSections();
    },
  });
  controls.pick.addEventListener("click", () => {
    if (locked || !borders || readingNeighbors) return;
    mapRenderer.cancelActiveStrategicInteractionModes();
    picker.start(borders, ui.neighbor.value, sections);
    closeDrawers();
  });
  controls.finishPick.addEventListener("click", picker.save);
  controls.undoPick.addEventListener("click", picker.undo);
  controls.cancelPick.addEventListener("click", picker.cancel);
  ui.neighbor.addEventListener("change", () => {
    if (active().preview) setDivisionEditor({ preview: null });
    updateSections();
  });
  ui.borderSection.addEventListener("change", () => {
    if (active().preview?.kind === "border") locateBorder();
  });
  ui.locateSection.addEventListener("click", locateBorder);
  ui.frontBuilder.addEventListener("toggle", () => {
    if (ui.frontBuilder.open) updateNeighbors();
    else {
      picker.cancel();
      if (active().preview?.kind === "border") setDivisionEditor({ preview: null });
      neighborsKey = "";
      readingNeighbors = false;
    }
  });
  ui.frontSelect.addEventListener("change", () => choose(lines.find(line => line.id === ui.frontSelect.value)));
  ui.draw.addEventListener("click", () => {
    mapRenderer.cancelActiveStrategicInteractionModes();
    ensureVisible();
    const label = ui.lineName.value.trim() || t("Front {number}", "ui", { number: lines.length + 1 });
    mapRenderer.startOperationalLineDraw({ kind: "frontline", label, stylePreset: "frontline", labelOnPath: true, labelSize: 11 });
    ui.frontBuilder.open = false;
    closeDrawers();
  });
  ui.undoPoint.addEventListener("click", () => mapRenderer.undoOperationalLineVertex());
  ui.finishLine.addEventListener("click", () => {
    if (mapRenderer.finishOperationalLineDraw()) ui.lineName.value = "";
  });
  ui.cancelLine.addEventListener("click", () => mapRenderer.cancelOperationalLineDraw());
  ui.focusFront.addEventListener("click", () => { if (current) focus(frontPaths(current).flat()); });
  ui.editSection.addEventListener("change", () => {
    const frontSection = Number(ui.editSection.value);
    const path = frontPaths(current)[frontSection];
    if (!path) return;
    patchStrategicOverlayEditorState(state, "operationalLineEditor", { selectedVertexIndex: -1 });
    setDivisionEditor({ frontSection });
    focus(path);
  });
  controls.rename.addEventListener("click", () => {
    if (!current || locked) return;
    const sections = dutySections();
    const index = editableFrontSection(current, active());
    const label = controls.name.value.trim();
    if (!sections[index] || sections[index].label === label) return;
    sections[index] = { ...sections[index], label };
    commitForces("rename-front-section", {
      operationalLines: state.operationalLines.map(line => line === current ? { ...line, divisionSections: sections } : line),
    });
  });
  ui.lineEditor.addEventListener("toggle", () => {
    if (!active().active) return;
    setDivisionEditor({ editingFront: ui.lineEditor.open && !!current, frontSection: 0 });
    if (ui.lineEditor.open && current && state.operationalLineEditor.selectedId !== current.id) choose(current);
  });
  ui.saveFront.addEventListener("click", () => {
    if (!current || !ui.renameFront.value.trim()) return;
    const label = ui.renameFront.value.trim();
    choose(current);
    mapRenderer.updateSelectedOperationalLine({ label });
  });
  ui.deleteLine.addEventListener("click", async () => {
    const line = current;
    if (!line || !(await confirm("Delete frontline", "Assigned divisions will stay at their current locations."))) return;
    if (!active().active || !state.operationalLines.includes(line)) return;
    choose(line);
    mapRenderer.deleteSelectedOperationalLine();
  });
  ui.trace.addEventListener("click", () => {
    if (!borders || !ui.neighbor.value || ui.trace.disabled) return;
    const chosen = chosenSections();
    if (!chosen.length) {
      showToast(t("No shared land border found. Draw a front on the map.", "ui"));
      return;
    }
    createBorderFront(chosen, ui.neighbor.value);
  });
  ui.presets.addEventListener("click", async () => {
    const scenarioId = state.activeScenarioId;
    const editor = active();
    if (loading) return;
    loading = true;
    ui.presets.disabled = true;
    try {
      const entries = await loadScenarioAnnotationEntries(scenarioId, "operations", state.currentLanguage);
      if (state.activeScenarioId !== scenarioId || state.scenarioApplyInFlight || editor !== active() || !editor.active) return;
      const eligible = entries.operationalLines.filter(isFront);
      const counts = mapRenderer.addScenarioAnnotationPresets({ operationalLines: eligible }, "add-scenario-defense-lines");
      const first = state.operationalLines.find(line => eligible.some(item => item.id === line.id));
      if (first) choose(first);
      showToast(t("Added {count} lines.", "ui", { count: counts.operationalLines }));
    } catch {
      if (active() === editor && editor.active) showToast(t("Could not load scenario annotations.", "ui"));
    } finally {
      loading = false;
      ui.presets.disabled = false;
    }
  });

  function assign(frontId) {
    if (locked) return;
    const ids = active().selectedIds;
    const frontSectionId = frontId ? dutyId : "";
    const patch = changeDivisions(state, ids, { frontId, frontSectionId });
    if (patch.divisions && frontSectionId && !current.divisionSections?.some(({ id }) => id === frontSectionId)) {
      const sections = dutySections();
      patch.operationalLines = state.operationalLines.map(line => line === current ? { ...line, divisionSections: sections } : line);
    }
    if (commitForces("assign-front", patch)) showToast(t(frontId
      ? "Assigned. Current positions kept." : "Detached. Positions kept.", "ui"));
  }
  ui.assign.addEventListener("click", () => { if (current) assign(current.id); });
  ui.unassign.addEventListener("click", () => assign(""));
  ui.onFront.addEventListener("click", () => selectMany(members()));

  controls.duty.addEventListener("change", () => {
    dutyId = controls.duty.value;
    setDivisionEditor({});
  });
  controls.side.addEventListener("change", () => {
    chosenSide = controls.side.value;
    setDivisionEditor({});
  });
  function scopeIds(scope, roster = members()) {
    if (scope === "all") return roster.map(unit => unit.id);
    if (scope === "section") return dutyId ? roster.filter(unit => unit.frontSectionId === dutyId).map(unit => unit.id) : [];
    const selected = new Set(active().selectedIds);
    return roster.filter(unit => selected.has(unit.id)).map(unit => unit.id);
  }
  function signature(scope, ids) {
    return JSON.stringify([scope, scope === "section" ? dutyId : "", chosenSide, ...ids]);
  }
  function matchesPreview(preview, plan, scope = plan?.scope) {
    return !!plan && preview?.kind === "deployment" && plan.line === current
      && preview.revision === state.dirtyRevision && plan.nationTag === active().nationTag
      && plan.units === state.divisions && plan.commands === state.headquarters
      && plan.signature === signature(scope, scopeIds(scope));
  }
  function planStats(plan) {
    return { count: plan.requestedCount, placed: plan.placed.length, locked: plan.lockedIds.length,
      skipped: plan.skippedIds.length, stations: plan.stationCount };
  }
  async function deploy(previewOnly, scope) {
    if (!current || locked) return;
    const previous = active().preview;
    const reviewed = matchesPreview(previous, deploymentPlan, scope);
    if (previewOnly && reviewed) {
      setDivisionEditor({ preview: null });
      return;
    }
    const ids = scopeIds(scope);
    if (!ids.length) return;
    const scopeKey = signature(scope, ids);
    if (current.borderTags && !borders) {
      const line = current, session = active(), country = session.nationTag;
      try {
        borders = await import("../../core/divisions/borders.js");
      } catch {
        showToast(t("Borders unavailable. Draw a front on the map.", "ui"));
        return;
      }
      if (current !== line || active() !== session || !session.active || session.nationTag !== country || locked
        || scopeKey !== signature(scope, scopeIds(scope))) return;
    }
    // Focusing the preview may load a different level of map detail. Apply the
    // reviewed stations exactly while the assignment and the line are unchanged.
    const plan = reviewed ? deploymentPlan.plan : planFrontDeployment(state, current.id, active().nationTag, getDivisionLandId, {
      selectedIds: ids, sectionId: scope === "section" ? dutyId : "", side: chosenSide, includes: borders?.boundaryIncludes,
    });
    if (!plan) return;
    if (previewOnly) {
      // Project coordinates in roster order even when adjacent positions were
      // allocated by command or sector. Keep the explicit per-unit lookup too.
      const byId = new Map(plan.placed.map(entry => [entry.unitId, entry.anchor]));
      const points = state.divisions.filter(row => byId.has(row.id)).map(row => {
        const { lon, lat } = byId.get(row.id);
        return [lon, lat];
      });
      deploymentPlan = { plan, scope, signature: scopeKey, line: current, units: state.divisions,
        commands: state.headquarters, nationTag: active().nationTag };
      setDivisionEditor({ preview: { kind: "deployment", points, scope, moved: plan.moves.size,
        placements: plan.placed, frontId: current.id, revision: state.dirtyRevision } });
      if (points.length) focus(points);
      return;
    }
    const patch = applyStationChanges(state.divisions, plan.moves);
    if (!patch.divisions) {
      showToast(t("No positions changed. {locked} pinned · {skipped} skipped.", "ui", planStats(plan)));
    } else if (commitForces("deploy-front", patch, { stackIds: [] })) {
      showToast(t("Repositioned {moved} · {locked} pinned · {skipped} skipped.", "ui", { ...planStats(plan), moved: plan.moves.size }));
      focus(plan.placed.map(({ anchor }) => [anchor.lon, anchor.lat]));
    }
  }
  for (const [scope, previewButton, deployButton] of [["selected", ui.preview, ui.deploy],
    ["all", controls.previewAll, controls.deployAll], ["section", controls.previewSection, controls.deploySection]]) {
    previewButton.addEventListener("click", () => deploy(true, scope));
    deployButton.addEventListener("click", () => deploy(false, scope));
  }

  function refresh({ selected, nationOptions, busy: interactionBusy }) {
    picker.validate();
    const busy = interactionBusy || !!active().borderPicking;
    locked = busy;
    countries = nationOptions;
    lines = state.operationalLines.filter(isFront);
    const frontId = active().frontId;
    const previous = current;
    current = lines.find(line => line.id === frontId);
    const descriptions = dutySections();
    const changedFront = previous?.id !== current?.id;
    const sides = current?.borderTags || [];
    const needsSide = sides.length === 2 && !sides.includes(active().nationTag);
    const nextSideKey = JSON.stringify([frontId, active().nationTag, sides]);
    if (nextSideKey !== sideKey) {
      chosenSide = "";
      sideKey = nextSideKey;
    }
    const selection = JSON.stringify(selected.map(row => [row.id, row.frontId, row.frontSectionId]));
    if (changedFront || selection !== dutySelection) {
      // A manual choice survives repaints. When a new selection already has
      // a responsibility, reflect that sector instead of a previous unit's.
      const duty = new Set(selected.filter(unit => unit.frontId === frontId).map(unit => unit.frontSectionId || ""));
      if (changedFront || duty.size) dutyId = duty.size === 1 ? [...duty][0] : "";
      dutySelection = selection;
      if (changedFront) controls.broad.open = false;
    }
    if (!descriptions.some(section => section.id === dutyId)) dutyId = "";
    const preview = active().preview;
    if (preview?.kind !== "deployment") deploymentPlan = null;
    else if (!matchesPreview(preview, deploymentPlan)) {
      setDivisionEditor({ preview: null });
      return;
    }
    const assigned = current ? members() : [];
    const selectedCount = scopeIds("selected", assigned).length;
    const sectionCount = scopeIds("section", assigned).length;
    const drawing = state.operationalLineEditor?.active;
    ui.frontSelect.hidden = ui.lineEditor.hidden = ui.frontSummary.hidden = !lines.length || drawing;
    ui.frontBuilder.hidden = drawing;
    ui.drawing.hidden = !drawing;
    if (drawing) {
      const count = state.operationalLineEditor.points.length;
      ui.drawHint.textContent = t("Click to add points. {count} placed. Double-click to finish.", "ui", { count });
      ui.undoPoint.disabled = !count;
      ui.finishLine.disabled = count < 2;
    }
    syncChoices(ui.frontSelect, [["", t("Choose a front", "ui")], ...lines.map(line => [line.id, labelOf(line)])], frontId);
    if (previous?.id !== current?.id || previous?.label !== current?.label) ui.renameFront.value = current?.label || "";
    // Selecting a division can change the front without clicking a line.
    // Keep the vertex editor on the same line as the open inspector.
    if (!drawing && current && previous?.id !== current.id && ui.lineEditor.open
      && active().editingFront && state.operationalLineEditor.selectedId !== current.id) {
      mapRenderer.selectOperationalLineById(current.id);
      return;
    }
    ui.frontSummary.textContent = current
      ? t("{country} · {count} assigned", "ui", { country: active().nationTag, count: assigned.length })
      : t("Choose a front or draw one on the map.", "ui");
    ui.lineEditor.hidden = !current || drawing;
    if (ui.lineEditor.hidden) ui.lineEditor.open = false;
    const sectionIndex = editableFrontSection(current, active());
    const currentSection = descriptions[sectionIndex];
    ui.editSection.hidden = descriptions.length < 2;
    if (!ui.editSection.hidden && ui.lineEditor.open) {
      syncChoices(ui.editSection, descriptions.map((section, index) => [String(index), dutyLabel(section, index)]), String(sectionIndex));
    }
    const nextNameKey = JSON.stringify([frontId, currentSection?.id, currentSection?.label]);
    if (nameKey !== nextNameKey) {
      nameKey = nextNameKey;
      controls.name.value = currentSection?.label || "";
    }
    controls.name.disabled = controls.rename.disabled = busy || !currentSection;
    ui.assign.parentElement.hidden = ui.onFront.parentElement.hidden = drawing || !lines.length;
    controls.dutyFields.hidden = drawing || !current;
    syncChoices(controls.duty, [["", t("Whole front", "ui")], ...descriptions.map((section, index) => [section.id, dutyLabel(section, index)])], dutyId);
    controls.duty.disabled = busy || !current;
    ui.assign.disabled = !current || !selected.some(unit => unit.frontId !== frontId || (unit.frontSectionId || "") !== dutyId) || busy;
    ui.unassign.disabled = !selected.some(row => row.frontId) || busy;
    ui.onFront.disabled = !assigned.length || busy;
    controls.sideFields.hidden = drawing || !needsSide || !assigned.length;
    if (needsSide) {
      syncChoices(controls.side, [["", t("Choose a side", "ui")], ...sides.map(tag => [tag, countries.get(tag) || tag])], chosenSide);
    }
    controls.side.disabled = busy;
    const requiresChoice = needsSide && !chosenSide;
    ui.deploy.disabled = ui.preview.disabled = !selectedCount || busy || requiresChoice;
    controls.previewAll.disabled = controls.deployAll.disabled = !assigned.length || busy || requiresChoice;
    controls.previewSection.disabled = controls.deploySection.disabled = !sectionCount || busy || requiresChoice;
    controls.broad.hidden = drawing || !assigned.length;
    controls.sectorTools.hidden = !dutyId;
    controls.allCount.textContent = t("Whole front · {count} assigned", "ui", { count: assigned.length });
    controls.sectionCount.textContent = t("{sector} · {count} assigned", "ui", {
      count: sectionCount, sector: controls.duty.selectedOptions[0]?.textContent || "",
    });
    const plan = deploymentPlan?.plan;
    const previewing = !!plan && deploymentPlan.scope === "selected";
    const previewText = previewing ? "Hide preview" : "Preview selected";
    ui.preview.dataset.i18n = previewText;
    ui.preview.textContent = t(previewText, "ui");
    ui.preview.setAttribute("aria-pressed", String(previewing));
    controls.previewAll.setAttribute("aria-pressed", String(!!plan && deploymentPlan.scope === "all"));
    controls.previewSection.setAttribute("aria-pressed", String(!!plan && deploymentPlan.scope === "section"));
    ui.deploy.dataset.i18n = "Reposition selected";
    ui.deploy.textContent = t("Reposition selected", "ui");
    for (const [key, button, label] of [["selected", ui.deploy, "Reposition selected"], ["all", controls.deployAll, "Reposition whole front"],
      ["section", controls.deploySection, "Reposition sector"]]) {
      button.textContent = t(label, "ui") + (deploymentPlan?.scope === key ? " · " + plan.moves.size : "");
      if (deploymentPlan?.scope === key && !plan.moves.size) button.disabled = true;
    }
    ui.deployHint.hidden = !assigned.length || drawing;
    ui.deployHint.textContent = plan ? t("{count} reviewed · {placed} placed · {locked} pinned · {skipped} skipped · {stations} positions", "ui", planStats(plan))
      : requiresChoice ? t("Choose a side before repositioning visiting divisions.", "ui")
        : t("{count} selected and assigned to this front", "ui", { count: selectedCount });
    controls.breakdown.hidden = drawing || !plan || descriptions.length < 2;
    controls.breakdown.textContent = plan?.sections.filter(section => section.placed || section.locked || section.skipped).map(section =>
      t("{sector} · {stations} positions · {skipped} skipped", "ui", { sector: dutyLabel(section, section.index),
        stations: section.stationCount, skipped: section.skipped })).join("\n") || "";
    ui.presets.hidden = !hasScenarioAnnotationPresets(state.activeScenarioId, "operations");
    ui.draw.disabled = busy;
    ui.presets.disabled = busy || loading;
    ui.trace.disabled = busy || !sections.length;
    ui.frontSelect.disabled = busy;
    ui.saveFront.disabled = ui.deleteLine.disabled = busy;
    renderPickStatus();
    if (previous && !lines.length && !drawing && !busy) ui.frontBuilder.open = true;
    if (ui.frontBuilder.open && !drawing) updateNeighbors();
  }
  function reset() {
    picker.cancel();
    neighborsKey = "";
    readingNeighbors = false;
    sectionPair = "";
    deploymentPlan = null;
    current = null;
    dutyId = nameKey = dutySelection = "";
    sideKey = chosenSide = "";
    sections = mainSections = [];
    ui.lineName.value = "";
    ui.lineEditor.open = false;
    ui.frontBuilder.open = !state.operationalLines.some(isFront);
  }
  return { refresh, reset, cancelPicking: picker.cancel };
}
