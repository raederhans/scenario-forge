import { canAttachHq, changeDivisions, editHeadquarters } from "../../core/divisions/model.js";
import { commitForces } from "../../core/divisions/actions.js";
import { hqDisplayName } from "../../core/divisions/names.js";

// Transfers are internal to one tree. Ignore URLs, dropping files and drags
// that started before a project change or an undo.
export function bindDivisionTransfer({ state, ui, t, locked, refresh }) {
  let drag, highlighted;
  const text = (key, vars) => t(key, "ui", vars);
  function clearTarget() {
    highlighted?.classList.remove("is-drop-target", "is-drop-blocked");
    highlighted = null;
  }
  function reset() {
    if (!drag) return;
    clearTarget();
    drag = null;
    ui.list.classList.remove("is-transferring");
    refresh();
  }
  function targetFor(event) {
    if (!drag || locked() || state.divisions !== drag.units || state.headquarters !== drag.hqs
      || state.divisionEditor.nationTag !== drag.nation) return null;
    const node = event.target.closest("[data-drop-hq]");
    if (!node) return null;
    const id = node.dataset.dropHq;
    const parent = drag.hqs.find(hq => hq.id === id);
    const valid = drag.hq ? drag.hq.parentId !== id && (!id || canAttachHq(drag.hq, parent))
      : (!id || parent?.nationTag === drag.nation) && drag.rows.some(unit => unit.hqId !== id);
    return { id, parent, valid, node };
  }
  ui.list.addEventListener("dragstart", event => {
    const node = event.target.closest("[data-drag-unit], [data-drag-hq]");
    if (!node || locked() || !state.divisionEditor.active || ui.commandTab.getAttribute("aria-pressed") !== "true") {
      event.preventDefault();
      return;
    }
    const { nationTag, selectedIds, nameStyle } = state.divisionEditor;
    const { dragHq, dragUnit } = node.dataset;
    const hq = state.headquarters.find(row => row.id === dragHq && row.nationTag === nationTag);
    const ids = new Set(selectedIds.includes(dragUnit) ? selectedIds : [dragUnit]);
    const rows = state.divisions.filter(row => row.nationTag === nationTag && ids.has(row.id));
    if (!hq && !rows.length) return event.preventDefault();
    const label = hq ? hqDisplayName(hq, nameStyle) : text("{count} selected", { count: rows.length });
    drag = { units: state.divisions, hqs: state.headquarters, hq, rows, nation: nationTag, label };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-division-transfer", "local");
    ui.list.classList.add("is-transferring");
  });
  ui.list.addEventListener("dragover", event => {
    if (!drag) return;
    const target = targetFor(event);
    if (!target) return clearTarget();
    event.preventDefault();
    event.dataTransfer.dropEffect = target.valid ? "move" : "none";
    if (target.node === highlighted) return;
    clearTarget();
    highlighted = target.node;
    highlighted.classList.add(target.valid ? "is-drop-target" : "is-drop-blocked");
    ui.scope.textContent = target.valid ? drag.label + " → " +
      (target.parent ? hqDisplayName(target.parent, state.divisionEditor.nameStyle) : text("Unassigned"))
      : text("Choose a different or higher command.");
  });
  ui.list.addEventListener("drop", event => {
    if (!drag) return;
    const target = targetFor(event);
    event.preventDefault();
    const move = drag;
    reset();
    if (!target?.valid) return;
    if (move.hq) {
      const patch = editHeadquarters(state, { parentId: target.id }, move.hq.id);
      commitForces("edit-headquarters", patch, { selectedHqId: move.hq.id, inspectingHq: true, selectedIds: [], stackIds: [] });
    } else {
      const ids = move.rows.map(row => row.id);
      commitForces("assign-headquarters", changeDivisions(state, ids, { hqId: target.id }),
        { selectedHqId: "", selectedIds: ids, stackIds: [] });
    }
  });
  ui.list.addEventListener("dragend", reset);
  return { reset };
}
