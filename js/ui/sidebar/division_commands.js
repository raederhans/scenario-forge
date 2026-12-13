import { canAttachHq, changeDivisions, disbandHeadquarters, editHeadquarters, HQ_LEVELS } from "../../core/divisions/model.js";
import { organizeUnassigned } from "../../core/divisions/orders.js";
import { hqDisplayName } from "../../core/divisions/names.js";
import { commitForces, setDivisionEditor } from "../../core/divisions/actions.js";
import { HQ_LABELS, syncChoices } from "./division_view.js";

export function bindDivisionCommands({ state, ui, t, confirm, showToast, selectHq, setMode }) {
  let editing = "";
  let formTarget = null;
  const targetKey = () => {
    const { nationTag, selectedHqId, selectedIds } = state.divisionEditor;
    return JSON.stringify([nationTag, selectedHqId, selectedIds]);
  };
  const matchesForm = () => formTarget && formTarget.key === targetKey()
    && (!editing || state.headquarters.includes(formTarget.hq));
  let commands = [];
  let parentKey = "";
  let locked = false;
  let suggestion = null;
  const nameFor = (level, number) => t({
    theater: "Theater {number}", army_group: "Army Group {number}", army: "Army {number}", corps: "Corps {number}",
  }[level], "ui", { number });
  const options = hqs => [["", t("Unassigned", "ui")], ...hqs.map(hq => [
    hq.id, hqDisplayName(hq, state.divisionEditor.nameStyle) + " · " + t(HQ_LABELS[hq.level], "ui"),
  ])];

  function syncParents(value) {
    const child = { nationTag: state.divisionEditor.nationTag, level: ui.level.value };
    const parents = commands.filter(hq => canAttachHq(child, hq));
    syncChoices(ui.hqParent, options(parents), parents.some(hq => hq.id === value) ? value : "");
    ui.hqParent.disabled = !parents.length;
  }
  function reset() {
    editing = "";
    formTarget = null;
    ui.hqForm.open = false;
    ui.hqForm.hidden = true;
    parentKey = "";
  }
  function showEditor(hq = null) {
    const parent = commands.find(row => row.id === state.divisionEditor.selectedHqId);
    editing = hq?.id || "";
    formTarget = { key: targetKey(), hq };
    const nextLevel = parent ? HQ_LEVELS[HQ_LEVELS.indexOf(parent.level) + 1] : "";
    syncChoices(ui.level, HQ_LEVELS.map(level => [level, t(HQ_LABELS[level], "ui")]), hq?.level || nextLevel || "corps");
    ui.level.disabled = !!hq;
    ui.hqName.value = hq?.label || "";
    ui.commander.value = hq?.commander || "";
    syncParents(hq ? hq.parentId : parent?.id);
    const heading = ui.hqForm.querySelector("summary");
    heading.dataset.i18n = hq ? "Edit headquarters" : "New headquarters";
    heading.textContent = t(heading.dataset.i18n, "ui");
    ui.disband.hidden = !hq;
    ui.hqForm.hidden = false;
    ui.hqForm.open = true;
    ui.hqName.focus();
  }
  ui.level.addEventListener("change", () => syncParents(ui.hqParent.value || state.divisionEditor.selectedHqId));
  ui.newHq.addEventListener("click", () => showEditor());
  ui.editHq.addEventListener("click", () => {
    const hq = commands.find(hq => hq.id === state.divisionEditor.selectedHqId);
    if (hq) showEditor(hq);
  });
  ui.cancelHq.addEventListener("click", reset);
  ui.hqForm.addEventListener("toggle", () => { if (!ui.hqForm.open) reset(); });
  ui.saveHq.addEventListener("click", () => {
    if (!matchesForm()) return reset();
    const nationTag = state.divisionEditor.nationTag;
    const level = ui.level.value;
    const label = ui.hqName.value.trim() || nameFor(level, commands.filter(row => row.level === level).length + 1);
    const patch = editHeadquarters(state, {
      nationTag, level, label, commander: ui.commander.value, parentId: ui.hqParent.value,
    }, editing);
    const id = editing || patch.headquarters?.at(-1)?.id;
    const selected = state.divisionEditor.selectedIds;
    const useSelection = !editing && selected.length && !state.divisionEditor.selectedHqId;
    if (useSelection && id) {
      Object.assign(patch, changeDivisions({ divisions: state.divisions, headquarters: patch.headquarters }, selected, { hqId: id }));
    }
    if (commitForces("edit-headquarters", patch)) {
      setMode("tree");
      selectHq(id, true);
    }
    reset();
  });
  ui.disband.addEventListener("click", async () => {
    const hq = commands.find(row => row.id === editing);
    if (!hq || !(await confirm("Disband headquarters", "Subordinates will report to its parent or become unassigned."))) return;
    if (!matchesForm() || formTarget.hq !== hq || !state.divisionEditor.active) return;
    commitForces("disband-headquarters", disbandHeadquarters(state, hq.id), { selectedHqId: "", stackIds: [] });
    reset();
  });
  ui.parent.addEventListener("change", () => {
    ui.inspect.disabled = !ui.parent.value;
    const hq = commands.find(row => row.id === state.divisionEditor.selectedHqId);
    ui.transfer.disabled = locked || (hq ? hq.parentId === ui.parent.value : !state.divisionEditor.selectedIds.length);
  });
  ui.inspect.addEventListener("click", () => {
    if (ui.parent.value) { setMode("tree"); selectHq(ui.parent.value); }
  });
  ui.transfer.addEventListener("click", () => {
    const hqId = state.divisionEditor.selectedHqId;
    if (hqId) {
      commitForces("edit-headquarters", editHeadquarters(state, { parentId: ui.parent.value }, hqId));
      return;
    }
    const ids = state.divisionEditor.selectedIds;
    const patch = changeDivisions(state, ids, { hqId: ui.parent.value });
    if (commitForces("assign-headquarters", patch, { selectedHqId: "" })) {
      showToast(t("Command updated for {count} divisions.", "ui", { count: ids.length }));
    }
  });
  ui.organize.addEventListener("click", () => {
    const nation = state.divisionEditor.nationTag;
    const patch = suggestion?.nation === nation && suggestion.units === state.divisions && suggestion.hqs === state.headquarters
      ? suggestion.patch : organizeUnassigned(state, nation, nameFor);
    if (commitForces("organize-divisions", patch)) {
      setMode("tree");
      setDivisionEditor({ selectedHqId: "", selectedIds: [], stackIds: [] });
    }
  });

  function refresh({ selected, index, units, nationTag, busy }) {
    locked = busy;
    commands = state.headquarters.filter(hq => hq.nationTag === nationTag);
    if (formTarget && !matchesForm()) reset();
    const hq = index.hqs.get(state.divisionEditor.selectedHqId);
    const unassigned = units.filter(unit => !unit.hqId).length;
    const direct = hq && ((index.direct.get(hq.id)?.length || 0) + (index.children.get(hq.id)?.length || 0));
    ui.hqSummary.textContent = hq ? [
      t(HQ_LABELS[hq.level], "ui"), hq.commander,
      t("{count} direct reports", "ui", { count: direct }),
      hq.generated ? t("Generated grouping", "ui") : hq.source === "roster" ? t("Opening roster", "ui") : "",
    ].filter(Boolean).join(" · ") : t("{count} headquarters · {loose} unassigned", "ui", { count: commands.length, loose: unassigned });
    ui.editHq.hidden = !hq;
    ui.editHq.disabled = ui.saveHq.disabled = ui.disband.disabled = busy;
    ui.newHq.disabled = busy || !nationTag;
    ui.organize.hidden = ui.organizeHint.hidden = !unassigned;
    ui.organize.disabled = busy;
    if (unassigned && (!suggestion || suggestion.nation !== nationTag || suggestion.units !== state.divisions ||
      suggestion.hqs !== state.headquarters || suggestion.language !== state.currentLanguage)) {
      const patch = organizeUnassigned(state, nationTag, nameFor);
      suggestion = { nation: nationTag, units: state.divisions, hqs: state.headquarters, language: state.currentLanguage, patch };
    }
    if (unassigned) {
      const created = suggestion.patch.headquarters?.slice(state.headquarters.length) || [];
      const breakdown = HQ_LEVELS.map(level => t(HQ_LABELS[level], "ui") + " ×" + created.filter(hq => hq.level === level).length);
      ui.organizeHint.textContent = t("Suggestion for {count} unassigned divisions", "ui", { count: unassigned })
        + " · " + breakdown.join(" · ");
      ui.organize.disabled = busy || !created.length;
    }
    ui.placeHq.hidden = !hq;
    ui.clearHq.hidden = !hq?.anchor;
    ui.placeHq.textContent = t(hq?.anchor ? "Move headquarters" : "Place HQ", "ui");
    ui.placeHq.disabled = ui.clearHq.disabled = busy;
    const labels = options(commands);
    const parents = hq ? commands.filter(row => canAttachHq(hq, row)) : commands;
    const common = hq ? hq.parentId : selected.length && selected.every(unit => unit.hqId === selected[0].hqId) ? selected[0].hqId : "";
    const key = [nationTag, state.divisionEditor.selectedIds.join("/"), common, state.divisionEditor.selectedHqId].join("|");
    const chosen = parentKey !== key ? common : ui.parent.value;
    parentKey = key;
    syncChoices(ui.parent, hq ? options(parents) : labels, parents.some(row => row.id === chosen) ? chosen : "");
    syncChoices(ui.newParent, labels, ui.newParent.value);
    syncChoices(ui.level, HQ_LEVELS.map(level => [level, t(HQ_LABELS[level], "ui")]), ui.level.value || "corps");
    if (ui.hqForm.open) syncParents(ui.hqParent.value);
    ui.parent.hidden = ui.transfer.parentElement.hidden = !parents.length || (!hq && !selected.length);
    ui.transfer.disabled = busy || (hq ? hq.parentId === ui.parent.value : !selected.some(unit => unit.hqId !== ui.parent.value));
    const transferLabel = hq ? "Reassign HQ" : "Change command";
    ui.transfer.dataset.i18n = transferLabel;
    ui.transfer.textContent = t(transferLabel, "ui");
    ui.inspect.disabled = !ui.parent.value;
    ui.newParent.hidden = !commands.length;
    const createLabel = selected.length && !hq ? "Form HQ with selection" : "New headquarters";
    ui.newHq.dataset.i18n = createLabel;
    ui.newHq.textContent = t(createLabel, "ui");
  }
  reset();
  return { refresh, reset };
}
