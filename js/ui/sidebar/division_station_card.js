import { divisionScreenPoint } from "../../core/map_renderer/public.js";
import { stationKey } from "../../core/divisions/orders.js";
import { createUiIcon } from "../components/ui_icons.js";
import { element } from "./division_view.js";
import { renderStationList } from "./division_inspection.js";

export function createStationCard({ ui, state, t, isNarrow }) {
  const map = document.getElementById("mapContainer");
  const root = element("section", "division-panel division-station-card");
  const list = element("div", "division-stack-list");
  const title = element("strong", "division-heading");
  title.id = "divisionStationTitle";
  root.id = "divisionStationCard";
  root.setAttribute("aria-labelledby", title.id);
  const close = element("button", "division-card-close");
  close.type = "button";
  close.append(createUiIcon("close"));
  const header = element("div", "division-card-header");
  header.append(title, close);
  const actions = element("div", "division-actions");
  const all = element("button", "btn-secondary");
  const move = element("button", "btn-primary");
  all.type = move.type = "button";
  actions.append(all, move);
  root.append(header, list, actions);
  root.hidden = true;
  map?.append(root);
  let key = "";
  function dismiss() {
    key = "";
    root.hidden = true;
  }
  function refresh(index, busy) {
    const view = state.divisionEditor;
    const open = view.openStationId && index.byId.get(view.openStationId);
    if (!view.active || isNarrow() || busy || view.selectionShape || view.preview || !view.selectedIds.length) return dismiss();
    if (open) key = stationKey(open);
    if (!key) return;
    const stack = view.stackIds.map(id => index.byId.get(id)).filter(row => row && stationKey(row) === key);
    const point = divisionScreenPoint(stack[0]?.anchor);
    if (!point || stack.length < 2) return dismiss();
    const [x, y] = point;
    root.hidden = false;
    title.textContent = t("Stack · {count} divisions", "ui", { count: stack.length });
    close.setAttribute("aria-label", t("Close", "ui"));
    all.textContent = t("Select stack", "ui");
    move.textContent = t("Move {count} divisions", "ui", { count: view.selectedIds.length });
    const scroll = list.scrollTop;
    renderStationList(list, stack, state, t);
    list.scrollTop = scroll;
    const dx = x + 36 + root.offsetWidth > map.clientWidth - 10 ? -36 - root.offsetWidth : 36;
    root.style.left = Math.max(8, x + dx) + "px";
    root.style.top = Math.max(8, Math.min(map.clientHeight - root.offsetHeight - 12, y - 36)) + "px";
  }
  all.addEventListener("click", () => ui.selectStack.click());
  move.addEventListener("click", () => { dismiss(); ui.move.click(); });
  close.addEventListener("click", dismiss);
  for (const name of ["pointerdown", "mousedown", "wheel", "dblclick", "click"]) {
    root.addEventListener(name, event => event.stopPropagation());
  }
  document.addEventListener("pointerdown", event => {
    if (key && !root.contains(event.target)) dismiss();
  }, true);
  document.addEventListener("keydown", event => {
    if (key && event.key === "Escape") {
      dismiss();
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  map?.addEventListener("wheel", dismiss, { passive: true });
  window.addEventListener("resize", dismiss);
  return { list, refresh, dismiss };
}
