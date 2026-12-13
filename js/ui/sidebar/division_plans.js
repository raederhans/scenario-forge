import { commitForces, moveDivisions, setDivisionEditor } from "../../core/divisions/actions.js";
import { createRallyPoint, planForSelection, planSelection, unitIdsInsideTheater } from "../../core/divisions/plans.js";
import { hqDisplayName } from "../../core/divisions/names.js";
import { getDivisionLandId } from "../../core/map_renderer/public.js";
import { syncChoices } from "./division_view.js";

const kinds = { rally: "Rally point", theater: "Theater area", attack: "Direction arrow" };
export function bindDivisionPlans({ state, ui, mapRenderer, t, confirm, focus, closeDrawers, pickPosition, showToast }) {
  const text = (key, vars) => t(key, "ui", vars);
  const editor = () => state.divisionEditor;
  const selectedPlan = () => state.operationGraphics.find(row => row.id === editor().planId);
  const draft = () => planForSelection(state, editor(), ui.planNote.value);
  const show = () => {
    if (state.annotationView?.showOperationGraphics === false) {
      document.querySelector('[data-annotation-view="showOperationGraphics"]')?.click();
    }
  };
  let displayed = null;
  function choose(id) {
    show();
    ui.lineEditor.open = false;
    mapRenderer.selectOperationGraphicById(id);
  }
  function options(kind) {
    const base = text(kinds[kind]);
    const label = ui.planName.value.trim() || base + " " + (state.operationGraphics.filter(row => row.kind === kind).length + 1);
    return { kind, label, stylePreset: kind, labelSize: 11, forcePlan: draft() };
  }
  function begin(kind) {
    const input = options(kind);
    if (!input.forcePlan) return;
    show();
    ui.lineEditor.open = false;
    if (kind === "rally") {
      pickPosition("rally", input);
      return;
    }
    setDivisionEditor({ planDraft: input.forcePlan, editingFront: false, editingPlan: false, selectionShape: "" });
    mapRenderer.startOperationGraphicDraw(input);
    closeDrawers();
  }
  function placeRally(input, anchor) {
    const patch = createRallyPoint(state, { ...input, anchor });
    const graphic = patch.operationGraphics?.at(-1);
    if (graphic && commitForces("place-rally-point", patch, planSelection(state, graphic))) choose(graphic.id);
  }
  function update(changes, detach = false) {
    const graphic = selectedPlan();
    if (!graphic) return;
    const next = { ...graphic, ...changes };
    if (detach) delete next.forcePlan;
    const operationGraphics = state.operationGraphics.map(row => row === graphic ? next : row);
    commitForces(detach ? "detach-force-plan" : "update-force-plan", { operationGraphics }, {
      planHighlightIds: next.forcePlan?.unitIds || [], editingPlan: false,
    });
  }
  ui.planSelect.addEventListener("change", () => choose(ui.planSelect.value));
  ui.reviewPlan.addEventListener("click", () => choose(editor().planId));
  ui.locatePlan.addEventListener("click", () => { if (selectedPlan()) focus(selectedPlan().points); });
  ui.rally.addEventListener("click", () => begin("rally"));
  ui.arrow.addEventListener("click", () => begin("attack"));
  ui.theater.addEventListener("click", () => begin("theater"));
  ui.cancelPlan.addEventListener("click", () => mapRenderer.cancelOperationGraphicDraw());
  ui.finishPlan.addEventListener("click", () => mapRenderer.finishOperationGraphicDraw());
  ui.undoPlanPoint.addEventListener("click", () => mapRenderer.undoOperationGraphicVertex());
  ui.attachPlan.addEventListener("click", () => {
    const forcePlan = draft();
    if (forcePlan) update({ forcePlan, label: ui.planName.value.trim() || selectedPlan().label });
  });
  ui.savePlan.addEventListener("click", () => {
    const forcePlan = selectedPlan()?.forcePlan;
    if (forcePlan) update({ label: ui.planName.value.trim(), forcePlan: { ...forcePlan, note: ui.planNote.value.trim() } });
  });
  ui.editPlan.addEventListener("click", () => {
    const graphic = selectedPlan();
    if (!graphic) return;
    if (editor().editingPlan) return setDivisionEditor({ editingPlan: false });
    if (state.operationGraphicsEditor?.selectedId !== graphic.id) choose(graphic.id);
    setDivisionEditor({ editingPlan: true, editingFront: false, selectionShape: "" });
    closeDrawers();
  });
  ui.detachPlan.addEventListener("click", () => update({}, true));
  ui.removePlan.addEventListener("click", async () => {
    const graphic = selectedPlan();
    if (graphic?.forcePlan && await confirm("Delete plan", "Remove this graphic and its note? All divisions will stay in place.")
      && selectedPlan() === graphic && editor().active) {
      if (state.operationGraphicsEditor?.selectedId !== graphic.id) choose(graphic.id);
      mapRenderer.deleteSelectedOperationGraphic();
    }
  });
  ui.insidePlan.addEventListener("click", () => {
    const ids = unitIdsInsideTheater(selectedPlan(), state.divisions, editor().nationTag);
    setDivisionEditor({ selectedHqId: "", selectedIds: ids, stackIds: [] });
  });
  ui.moveToPlan.addEventListener("click", () => {
    const graphic = selectedPlan();
    if (graphic?.kind !== "rally") return;
    const [lon, lat] = graphic.points[0];
    const featureId = getDivisionLandId([lon, lat]);
    if (!featureId) return showToast(text("Choose a land parcel for the division."));
    moveDivisions(editor().selectedIds, editor().nationTag, { lon, lat, featureId }, { exact: true });
  });

  function refresh({ index, busy }) {
    const view = editor();
    const drawing = state.operationGraphicsEditor.active;
    const current = selectedPlan();
    const link = current?.forcePlan;
    if (view.planId && !current) {
      setDivisionEditor({ planId: "", planHighlightIds: [], editingPlan: false });
      return;
    }
    if (current !== displayed) {
      if (current && current.id !== displayed?.id && link) ui.plans.open = true;
      ui.planName.value = current?.label || "";
      ui.planNote.value = link?.note || "";
      displayed = current;
    }
    const graphics = state.operationGraphics.filter(row => !row.forcePlan || row.forcePlan.nationTag === view.nationTag);
    const choices = graphics.map(row => [row.id, (row.forcePlan ? "◆ " : "") + (row.label || row.id)]);
    syncChoices(ui.planSelect, [["", text("New deployment plan")], ...choices], current?.id || "");
    ui.planSelect.disabled = ui.planNote.disabled = ui.planName.disabled = busy;
    ui.planDrawing.hidden = !drawing;
    ui.planDetails.hidden = !current || drawing;
    const points = state.operationGraphicsEditor.points?.length || 0;
    ui.undoPlanPoint.disabled = !points;
    ui.finishPlan.disabled = points < (state.operationGraphicsEditor.kind === "theater" ? 3 : 2);
    ui.planHint.textContent = text("Click to add points. {count} placed. Double-click to finish.", { count: points });
    const count = view.selectedIds.length;
    const hasScope = !!(count || view.selectedHqId || view.frontId);
    ui.arrow.disabled = ui.theater.disabled = ui.rally.disabled = busy || !view.nationTag;
    ui.rally.parentElement.hidden = drawing;
    const front = link?.frontId && state.operationalLines.find(row => row.id === link.frontId);
    ui.planSummary.textContent = link ? [
      text("{count} linked divisions", { count: link.unitIds.length }),
      hqDisplayName(index.hqs.get(link.hqId), view.nameStyle),
      front?.label, front?.divisionSections?.find(row => row.id === link.frontSectionId)?.label, link.note,
    ].filter(Boolean).join(" · ") : text("Current selection · {count} divisions", { count });
    ui.locatePlan.disabled = ui.editPlan.disabled = busy;
    ui.editPlan.setAttribute("aria-pressed", String(view.editingPlan));
    ui.editPlan.textContent = text(view.editingPlan ? "Finish" : "Edit shape");
    ui.insidePlan.hidden = current?.kind !== "theater";
    ui.insidePlan.disabled = busy;
    ui.moveToPlan.hidden = current?.kind !== "rally";
    ui.moveToPlan.disabled = busy || !count;
    ui.moveToPlan.textContent = text("Gather {count} here", { count });
    ui.attachPlan.disabled = busy || !hasScope;
    ui.attachPlan.textContent = text(link ? "Replace link" : "Link selection");
    for (const button of [ui.savePlan, ui.reviewPlan, ui.detachPlan, ui.removePlan]) {
      button.hidden = !link;
      button.disabled = busy;
    }
  }
  ui.plans.addEventListener("toggle", () => {
    if (!ui.plans.open && editor().editingPlan) setDivisionEditor({ editingPlan: false });
  });
  return { refresh, placeRally, reset() { displayed = null; ui.plans.open = false; } };
}
