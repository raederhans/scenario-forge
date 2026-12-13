import { createUiIcon } from "../components/ui_icons.js";
import { setDivisionEditor } from "../../core/divisions/actions.js";
import { element } from "./division_view.js";

export function createDivisionDock({ state, ui, t, openBuilder }) {
  const host = document.querySelector("#bottomDock > .bottom-dock-primary");
  if (!host) return { refresh() {}, show() {} };
  const text = (key, vars) => t(key, "ui", vars);
  const root = element("div", "division-dock");
  root.id = "divisionDock";
  root.hidden = true;
  root.setAttribute("role", "group");
  const scope = element("div", "division-dock-scope");
  scope.setAttribute("role", "status");
  scope.id = "divisionDockScope";
  const actions = element("div", "division-dock-actions");
  root.append(scope, actions);
  host.prepend(root);
  const actor = element("span", "u-truncate division-context-country");
  document.getElementById("scenarioContextActiveText")?.after(actor);
  const nodes = new Map();
  const lookup = name => ui[name] || document.getElementById("division" + name[0].toUpperCase() + name.slice(1));

  function offer(key, label, target, { icon, pressed, primary, disabled = false } = {}) {
    let button = nodes.get(key);
    if (!button) {
      button = element("button", "division-dock-button");
      button.id = "divisionDock" + key[0].toUpperCase() + key.slice(1);
      button.type = "button";
      if (icon) button.append(createUiIcon(icon));
      button.addEventListener("click", () => button.action?.());
      nodes.set(key, button);
      actions.append(button);
    }
    const control = typeof target === "string" ? lookup(target) : null;
    button.action = control ? () => control.click() : target;
    button.hidden = false;
    button.disabled = disabled || !!control?.disabled || (!control && typeof target !== "function");
    button.classList.toggle("is-primary", !!primary);
    if (pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
    else button.removeAttribute("aria-pressed");
    button.title = label;
    button.setAttribute("aria-label", label);
    if (!icon) button.textContent = label;
  }
  function show(value) {
    document.body.classList.toggle("division-mode-active", value);
    root.hidden = actor.hidden = !value;
  }
  function refresh({ units, selected, hiddenCount, busy }) {
    const editor = state.divisionEditor;
    const { nationTag, frontId, selectionShape, preview } = editor;
    const count = selected.length;
    const assigned = frontId ? units.filter(row => row.frontId === frontId).length : 0;
    const onLine = frontId ? selected.filter(row => row.frontId === frontId).length : 0;
    actor.textContent = ui.country.selectedOptions[0]?.textContent?.replace(/ · \d+$/, "") || nationTag;
    root.setAttribute("aria-label", text("Division controls"));
    for (const button of nodes.values()) button.hidden = true;
    const draw = state.operationalLineEditor?.active;
    const plan = state.operationGraphicsEditor?.active;
    const picking = editor.borderPicking;
    let hint = [nationTag, text("{count} selected", { count }),
      hiddenCount ? text("{count} filtered out", { count: hiddenCount }) : "",
      frontId ? text("{onLine} here · {assigned} on front", { onLine, assigned }) : ""].filter(Boolean).join(" · ");
    if (picking || draw || plan) {
      hint = picking ? document.querySelector(".division-border-picking p")?.textContent
        : (draw ? ui.drawHint : ui.planHint).textContent;
      offer("undoPoint", text("Undo Vertex"), picking ? "undoBorder" : draw ? "undoPoint" : "undoPlanPoint");
      offer("finish", text("Finish"), picking ? "finishBorder" : draw ? "finishLine" : "finishPlan", { primary: true });
      offer("cancel", text("Cancel"), picking ? "cancelBorder" : draw ? "cancelLine" : "cancelPlan");
    } else if (state.mapPointPicker?.active) {
      hint = ui.pickHint.textContent;
      offer("cancel", text("Cancel"), "cancelPick");
    } else if (preview?.kind === "deployment") {
      const which = preview.scope === "all" ? "deployAll" : preview.scope === "section" ? "deploySection" : "deploy";
      hint = ui.deployHint.textContent;
      offer("apply", lookup(which).textContent, which, { primary: true });
      offer("cancel", text("Cancel"), () => setDivisionEditor({}));
    } else {
      for (const [key, shape, label, icon] of [["point", "", "Select", "pointer"], ["rect", "rect", "Box select", "box-select"],
        ["lasso", "lasso", "Lasso select", "lasso"]]) {
        offer(key, text(label), () => {
          setDivisionEditor({ selectionShape: selectionShape === shape ? "" : shape, editingFront: false, editingPlan: false });
          document.getElementById("mapContainer")?.focus({ preventScroll: true });
        }, { icon, pressed: shape === selectionShape, disabled: busy });
      }
      if (selectionShape) hint += " · " + text("Alt subtracts · Space pans");
      offer("move", text("Move"), "move", { disabled: !count });
      offer("pin", text(!count || selected.some(row => row.anchor && !row.pinned) ? "Pin" : "Release"), "pin", { disabled: !count });
      if (frontId) {
        offer("assign", text("Assign"), "assign", { primary: !!count && !onLine });
        offer("preview", text("Preview selected"), "preview", { primary: !!onLine });
        if (assigned) offer("previewAll", text("Preview whole front"), "previewAll");
      } else {
        offer("newFront", text("New frontline"), openBuilder);
      }
      if (count || editor.selectedHqId || editor.stackIds.length) offer("clear", text("Clear selection"), "clear", { icon: "close" });
    }
    if (scope.textContent !== hint) scope.textContent = hint;
    scope.title = hint;
  }
  show(false);
  return { refresh, show };
}
