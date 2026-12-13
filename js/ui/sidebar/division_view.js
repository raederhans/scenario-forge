import { createButton } from "../components/button.js";
import { createTextInput } from "../components/text_input.js";
import { createUiIcon } from "../components/ui_icons.js";
import { syncStyledSelect } from "../components/styled_selects.js";
import { createSymbolKey } from "./division_symbols.js";
import { paintStrategicSample } from "./strategic_overlay/symbol_preview.js";

export const HQ_LABELS = { theater: "Theater HQ", army_group: "Army group", army: "Army", corps: "Corps" };

export function syncChoices(select, choices, value) {
  const fingerprint = JSON.stringify(choices);
  const changed = select._optionsKey !== fingerprint;
  if (changed) {
    select.replaceChildren(...choices.map(([id, label]) => new Option(label, id)));
    select._optionsKey = fingerprint;
  }
  if (changed || select.value !== value) {
    select.value = value || "";
    syncStyledSelect(select);
  }
}

export function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function createDivisionView(left, right, t) {
  const ui = {};
  function save(key, node) {
    ui[key] = node;
    node.id = "division" + key[0].toUpperCase() + key.slice(1);
    return node;
  }
  function copy(tag, key, className = "") {
    const node = element(tag, className, t(key, "ui"));
    node.dataset.i18n = key;
    return node;
  }
  function button(key, label, variant = "secondary", className = "") {
    return save(key, createButton({ variant, className, label: t(label, "ui"), i18nKey: label, size: "sm" }));
  }
  function drawingButton(key, label, kind) {
    const node = save(key, createButton({ variant: "secondary", size: "sm", className: "division-drawing-button" }));
    node.append(copy("span", label, "ui-label"));
    paintStrategicSample(node, { kind });
    return node;
  }
  function input(key, label, type = "text") {
    const text = t(label, "ui");
    const node = createTextInput({ type, ariaLabel: text, placeholder: text, autocomplete: "off" });
    node.dataset.i18nAriaLabel = label;
    node.dataset.i18nPlaceholder = label;
    node.maxLength = 160;
    return save(key, node);
  }
  function select(key, label) {
    const node = element("select", "select-input");
    node.setAttribute("aria-label", t(label, "ui"));
    node.dataset.i18nAriaLabel = label;
    return save(key, node);
  }
  function row(...children) {
    const node = element("div", "division-actions");
    node.append(...children);
    return node;
  }
  function toggle(key, label) {
    const node = element("label", "division-toggle");
    const box = save(key, element("input", "checkbox-input"));
    box.type = "checkbox";
    node.append(box, copy("span", label));
    return node;
  }
  function block(key, ...children) {
    const node = save(key, element("div", "division-section"));
    node.append(...children);
    return node;
  }
  function fold(key, label, ...children) {
    const node = save(key, element("details", "division-fold"));
    const summary = copy("summary", label);
    const body = element("div", "division-fields");
    body.append(...children);
    node.append(summary, body);
    return node;
  }
  const hint = label => copy("p", label, "division-hint");
  const readout = (key, className = "division-hint") => save(key, element("p", className));
  const title = key => copy("h3", key, "division-heading");
  const tabs = element("div", "segmented division-tabs");
  tabs.append(button("rosterTab", "Division list", ""), button("commandTab", "Command chain", ""));
  const head = row(save("color", element("span", "division-swatch")), select("country", "Country"));
  head.classList.add("division-country");
  const view = row(toggle("visible", "Show divisions"), toggle("filter", "Only this country"));
  ui.visible.dataset.annotationView = "showDivisions";
  const open = fold("opening", "Opening roster",
    select("profile", "Opening roster rules"),
    readout("openingSummary", "division-opening-title"),
    readout("profileHint"),
    row(button("loadCountry", "Load country", "primary"), button("loadAll", "Load all")),
    button("retry", "Retry")
  );
  open.open = true;
  const legend = button("legend", "Counter key");
  const legendContent = block("legendContent", save("symbolKey", createSymbolKey()),
    hint("A pin means at least one division holds its station."),
    hint("Gold corners mark the selection. Jade edges mark the current front or plan."));
  legendContent.hidden = true;
  legend.setAttribute("aria-controls", legendContent.id);
  legend.setAttribute("aria-expanded", "false");
  const display = fold("display", "Symbols and movement",
    select("mapLevel", "Map command level"), select("names", "Name display"),
    toggle("showHQ", "Headquarters sites"),
    legend, legendContent,
    select("moveMode", "Move selection"),
    toggle("exact", "Exact placement"), hint("Hold Alt while dragging to ignore nearby stations."));
  const counts = readout("counts", "division-counts");
  counts.setAttribute("aria-live", "polite");
  const tools = row(button("selectAll", "Select all"), button("clear", "Clear selection"));
  const list = save("list", element("div", "division-list"));
  list.setAttribute("aria-label", t("Division list", "ui"));
  list.dataset.i18nAriaLabel = "Division list";
  const reserve = select("status", "Filter divisions");
  const sticky = block("filters", head, input("search", "Search units or headquarters", "search"),
    readout("scope", "division-scope"));
  ui.scope.setAttribute("aria-live", "polite");
  left.append(sticky, view, open, counts, button("inspectSelection", "Division controls", "secondary", "division-inspect-btn"),
    display, tabs, reserve, tools, readout("treeHint"), readout("empty"), list);

  const pending = block("pending", readout("pickHint"), button("cancelPick", "Cancel"));
  pending.setAttribute("role", "status");
  const stack = block("stack", readout("stackTitle", "division-heading"),
    save("stackList", element("div", "division-stack-list")), button("selectStack", "Select stack"));
  const identity = element("div", "division-identity");
  const detail = element("div", "division-identity-detail");
  detail.append(readout("selectionName", "division-selection-title"), readout("location"));
  identity.append(save("insignia", element("div", "division-insignia")), detail);
  const selection = block("selection", button("back", "Back to previous selection"),
    identity,
    save("chain", element("div", "division-chain")), readout("assigned"),
    save("reportDuties", element("div", "division-report-duties")),
    row(button("selectReports", "Select all reports"), button("matchReports", "Select matching reports")),
    row(button("locate", "Locate"), button("move", "Move", "primary"), button("deselect", "Clear selection")),
    row(button("pin", "Pin positions"), button("reveal", "Reveal in list")),
    stack,
    button("restorePositions", "Restore opening positions"),
    fold("editUnit", "Edit division", input("unitName", "Division name"), select("unitType", "Division type"),
      button("saveUnit", "Save changes")),
    fold("origin", "Compare with opening roster", readout("source"), save("changes", element("dl", "division-comparison")),
      button("restoreIdentity", "Restore opening details")));
  ui.locate.replaceChildren(createUiIcon("target"), element("span", "ui-label", ui.locate.textContent));
  const placement = fold("placement", "Place division",
    input("newName", "Division name"), select("newType", "Division type"), select("newParent", "Superior headquarters"),
    row(button("place", "Place on map", "primary")), hint("Click land to place a unit. Nearby units can share a station."));
  const chain = block("command", title("Command chain"),
    readout("hqSummary"), row(button("placeHq", "Place HQ"), button("clearHq", "Clear HQ site")),
    select("parent", "Superior headquarters"),
    row(button("transfer", "Change command"), button("inspect", "Inspect HQ")),
    fold("hqForm", "New headquarters", select("level", "Command level"), input("hqName", "Headquarters name"),
      input("commander", "Commander"), select("hqParent", "Superior headquarters"),
      row(button("saveHq", "Save headquarters", "primary"), button("cancelHq", "Cancel")),
      button("disband", "Disband headquarters", "danger")),
    row(button("newHq", "New headquarters"), button("editHq", "Edit headquarters")),
    button("organize", "Organize by location"), readout("organizeHint"));
  const drawing = block("drawing", readout("drawHint"),
    row(button("undoPoint", "Undo Vertex"), button("finishLine", "Finish", "primary"), button("cancelLine", "Cancel")));
  const front = block("front", title("Frontlines"),
    select("frontSelect", "Frontline"), readout("frontSummary"),
    row(button("assign", "Assign to front", "primary"), button("unassign", "Detach from front")),
    row(button("onFront", "Select assigned"), button("preview", "Preview positions"), button("deploy", "Deploy along front")),
    readout("deployHint"), drawing,
    fold("frontBuilder", "New frontline", input("lineName", "Frontline name"),
      row(drawingButton("draw", "Draw on map", "frontline"), button("presets", "Preset lines")),
      select("neighbor", "Neighboring country"), select("borderSection", "Border section"),
      row(button("trace", "Trace shared border"), button("locateSection", "Locate")), readout("borderHint")),
    fold("lineEditor", "Edit frontline", select("editSection", "Border section"), input("renameFront", "Frontline name"), row(button("saveFront", "Save changes"),
      button("focusFront", "Locate")), hint("Drag a vertex on the map, then deploy again to update positions."),
      button("deleteLine", "Delete frontline", "danger")));
  const plan = fold("plans", "Deployment plans",
    select("planSelect", "Plan or map graphic"), readout("planSummary"),
    input("planName", "Plan name"), input("planNote", "Phase note"),
    row(drawingButton("rally", "Rally point", "rally"), drawingButton("theater", "Theater area", "theater"),
      drawingButton("arrow", "Direction arrow", "attack")),
    block("planDrawing", readout("planHint"),
      row(button("undoPlanPoint", "Undo Vertex"), button("finishPlan", "Finish", "primary"), button("cancelPlan", "Cancel"))),
    block("planDetails",
      row(button("reviewPlan", "Select linked divisions"), button("locatePlan", "Locate")),
      row(button("insidePlan", "Select in area"), button("moveToPlan", "Gather selection here")),
      row(button("savePlan", "Save changes"), button("attachPlan", "Link selection")),
      row(button("editPlan", "Edit shape"), button("detachPlan", "Unlink graphic"), button("removePlan", "Delete", "danger"))),
    hint("Links record the selected divisions. Drawing a plan leaves stations unchanged."));
  ui.planNote.maxLength = 500;
  const start = readout("start", "division-start");
  const remove = button("remove", "Remove divisions", "danger");
  const note = hint("Opening locations are reconstructed from source provinces. Generated commands are editable suggestions.");
  note.dataset.pageNote = "";
  right.append(pending, start, selection, placement, plan, front, chain, remove, note);
  return ui;
}
