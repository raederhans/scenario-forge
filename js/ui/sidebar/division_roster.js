import { getGeoFeatureDisplayLabel } from "../../core/i18n.js";
import { rosterGlyph } from "./division_symbols.js";
import { stationKey } from "../../core/divisions/orders.js";
import {
  divisionDisplayName, divisionSearchTerms, hqDisplayName, hqSearchTerms, stationLabelOverride,
} from "../../core/divisions/names.js";
import { element, HQ_LABELS } from "./division_view.js";

export function sourceRegionLabel(origin, language) {
  const region = origin?.region;
  return region?.[language === "zh" ? "zh" : "en"] || region?.en || region?.zh || "";
}

export function unitLocation(unit, state, t) {
  if (!unit.anchor) return [t("Awaiting placement", "ui"), sourceRegionLabel(unit.origin, state.currentLanguage)]
    .filter(Boolean).join(" · ");
  const { featureId, lon, lat } = unit.anchor;
  const feature = featureId && state.landIndex?.get(featureId);
  const fallback = Math.abs(lat).toFixed(2) + (lat < 0 ? "°S " : "°N ")
    + Math.abs(lon).toFixed(2) + (lon < 0 ? "°W" : "°E");
  return stationLabelOverride(unit, state.currentLanguage) || feature && getGeoFeatureDisplayLabel(feature) || fallback;
}

export function commandPath(unit, index) {
  const path = [];
  let id = unit.hqId;
  while (id && path.length < 4) {
    const hq = index.hqs.get(id);
    if (!hq) break;
    path.unshift(hq);
    id = hq.parentId;
  }
  return path;
}

export function filteredUnits(units, index, query, status, frontId, location = () => "") {
  const search = query.trim().normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const hqTerms = new Map();
  const terms = hq => {
    if (!hqTerms.has(hq.id)) hqTerms.set(hq.id, hqSearchTerms(hq));
    return hqTerms.get(hq.id);
  };
  return units.filter(unit => {
    if (status === "reserve" && unit.anchor || status === "unassigned" && unit.hqId || status === "pinned" && !unit.pinned
      || status === "noFront" && unit.frontId || status === "front" && (!frontId || unit.frontId !== frontId)) return false;
    if (!search) return true;
    const region = unit.origin?.region;
    return [...divisionSearchTerms(unit), unit.origin?.provinceId, region?.id, region?.en, region?.zh, unit.anchor?.featureId, location(unit),
      ...commandPath(unit, index).flatMap(terms)]
      .some(value => String(value || "").toLowerCase().includes(search));
  });
}

function action(className, key, value) {
  const button = element("button", className);
  button.type = "button";
  button.dataset[key] = value;
  return button;
}

export function createRosterList(ui, state, t) {
  const collapsed = new Set();
  let previous;
  function unitRow(unit, counts) {
    const row = element("div", "division-row list-row");
    const name = divisionDisplayName(unit, state.divisionEditor.nameStyle);
    row.draggable = true;
    row.dataset.dragUnit = unit.id;
    const box = element("input", "checkbox-input");
    box.type = "checkbox";
    box.dataset.unitCheck = unit.id;
    box.setAttribute("aria-label", name);
    const button = action("division-row-main", "unitId", unit.id);
    const icon = rosterGlyph(unit, t);
    const text = element("span", "division-row-copy");
    const place = unitLocation(unit, state, t);
    const count = counts.get(stationKey(unit)) || 1;
    text.append(element("strong", "", name), element("small", "",
      [place, count > 1 ? "×" + count : "", unit.frontId ? t("On front", "ui") : "",
        unit.pinned ? t("Pinned", "ui") : ""].filter(Boolean).join(" · ")));
    button.title = [divisionDisplayName(unit, "dual"), icon.title, place].join(" · ");
    button.append(icon, text);
    row.append(box, button);
    return row;
  }

  function render({ units, filtered, index, mode, nationTag }) {
    const { selectedIds, selectedHqId } = state.divisionEditor;
    const selected = new Set(selectedIds);
    const masked = filtered.length !== units.length || !!ui.search.value || ui.status.value !== "all";
    const viewKey = [state.divisions, state.headquarters, state.currentLanguage, state.divisionEditor.nameStyle, nationTag, mode,
      ui.search.value, ui.status.value, ui.status.value === "front" ? state.divisionEditor.frontId : "", state.topologyRevision];
    const changed = !previous || viewKey.some((value, i) => previous[i] !== value);
    const headcount = state.headquarters.some(hq => hq.nationTag === nationTag);
    ui.empty.hidden = !!filtered.length || mode === "tree" && headcount && !masked;
    ui.empty.textContent = t(masked ? "No matching divisions." : "Load an opening roster or place a division on the map.", "ui");
    ui.selectAll.disabled = !filtered.length;
    ui.selectAll.textContent = masked ? t("Select {count} matches", "ui", { count: filtered.length }) : t("Select all", "ui");
    ui.treeHint.hidden = mode !== "tree";
    ui.treeHint.textContent = t("Click a name to inspect. Check a box to select. Drag to change command.", "ui");
    ui.clear.disabled = !selected.size && !selectedHqId && !state.divisionEditor.stackIds.length;
    ui.rosterTab.setAttribute("aria-pressed", String(mode === "list"));
    ui.commandTab.setAttribute("aria-pressed", String(mode === "tree"));
    if (changed) {
      const counts = new Map();
      for (const unit of units) {
        const key = stationKey(unit);
        if (key) counts.set(key, (counts.get(key) || 0) + 1);
      }
      const fragment = document.createDocumentFragment();
      if (mode === "tree") {
        const matches = new Set(filtered.map(unit => unit.id));
        const renderHq = (hq, parent) => {
          if (hq.nationTag !== nationTag) return;
          const members = index.members.get(hq.id) || [];
          if (masked && !members.some(unit => matches.has(unit.id))) return;
          const node = element("div", "division-branch");
          const header = element("div", "division-hq-row");
          header.draggable = true;
          header.dataset.dragHq = header.dataset.dropHq = hq.id;
          const shown = masked ? members.filter(row => matches.has(row.id)).length : members.length;
          const label = hqDisplayName(hq, state.divisionEditor.nameStyle);
          const toggle = action("division-branch-toggle", "expand", hq.id);
          toggle.setAttribute("aria-label", label);
          const check = element("input", "checkbox-input");
          check.type = "checkbox";
          check.dataset.hqId = hq.id;
          check.disabled = !members.length;
          check.title = t("Select all {count} reports", "ui", { count: members.length });
          check.setAttribute("aria-label", label + " · " + check.title);
          const button = action("division-row-main division-hq-button", "inspectHq", hq.id);
          const text = element("span", "division-row-copy");
          text.append(element("strong", "", label),
            element("small", "", [t(HQ_LABELS[hq.level], "ui"), hq.commander, hq.generated ? t("Generated grouping", "ui") : ""]
              .filter(Boolean).join(" · ")));
          button.append(text, element("span", "division-hq-count", shown !== members.length ? shown + "/" + members.length : members.length));
          button.title = [hqDisplayName(hq, "dual"), hq.commander].filter(Boolean).join(" · ");
          header.append(toggle, check, button);
          const body = element("div", "division-children");
          for (const child of index.children.get(hq.id) || []) renderHq(child, body);
          for (const unit of index.direct.get(hq.id) || []) {
            if (matches.has(unit.id)) body.append(unitRow(unit, counts));
          }
          body.hidden = !masked && collapsed.has(hq.id);
          toggle.disabled = !body.childElementCount;
          toggle.setAttribute("aria-expanded", String(!body.hidden));
          node.append(header, body);
          parent.append(node);
        };
        for (const hq of index.children.get("") || []) renderHq(hq, fragment);
        const loose = filtered.filter(unit => !unit.hqId);
        if (loose.length || headcount) {
          const detached = element("div", "division-subhead", t("Unassigned", "ui") + " · " + loose.length);
          detached.dataset.dropHq = "";
          fragment.append(detached);
          for (const unit of loose) fragment.append(unitRow(unit, counts));
        }
      } else {
        for (const unit of filtered) fragment.append(unitRow(unit, counts));
      }
      ui.list.replaceChildren(fragment);
      previous = viewKey;
    }
    for (const box of ui.list.querySelectorAll("[data-unit-check]")) {
      box.checked = selected.has(box.dataset.unitCheck);
      box.closest(".division-row").classList.toggle("is-selected", box.checked);
    }
    for (const button of ui.list.querySelectorAll("[data-inspect-hq]")) {
      button.setAttribute("aria-pressed", String(button.dataset.inspectHq === selectedHqId));
    }
    for (const box of ui.list.querySelectorAll("[data-hq-id]")) {
      const members = index.members.get(box.dataset.hqId) || [];
      const count = members.filter(row => selected.has(row.id)).length;
      box.indeterminate = count > 0 && count < members.length;
      box.checked = count > 0 && count === members.length;
    }
  }

  ui.list.addEventListener("click", event => {
    const button = event.target.closest("[data-expand]");
    if (!button) return;
    const body = button.closest(".division-branch").lastElementChild;
    body.hidden = !body.hidden;
    button.setAttribute("aria-expanded", String(!body.hidden));
    if (body.hidden) collapsed.add(button.dataset.expand);
    else collapsed.delete(button.dataset.expand);
  });
  ui.list.addEventListener("keydown", event => {
    const current = event.target.closest(".division-row-main");
    if (!current) return;
    const row = current.parentElement;
    const toggle = row.querySelector("[data-expand]");
    if (event.key === " ") row.querySelector("input")?.click();
    else if (event.key === "ArrowLeft" && toggle?.getAttribute("aria-expanded") === "true") toggle.click();
    else if (event.key === "ArrowLeft") row.closest(".division-children")?.previousElementSibling.querySelector("[data-inspect-hq]")?.focus();
    else if (event.key === "ArrowRight" && toggle?.getAttribute("aria-expanded") === "false") toggle.click();
    else if (["ArrowUp", "ArrowDown", "ArrowRight"].includes(event.key)) {
      const list = [...ui.list.querySelectorAll(".division-row-main")].filter(button => !button.closest("[hidden]"));
      list[list.indexOf(current) + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  function reveal(id, hq = false) {
    const key = hq ? "data-inspect-hq" : "data-unit-id";
    const button = ui.list.querySelector(`[${key}="${CSS.escape(id)}"]`);
    if (!button) return;
    for (let node = button.parentElement; node && node !== ui.list; node = node.parentElement) {
      if (node.hidden && node.classList.contains("division-children")) node.previousElementSibling.querySelector("[data-expand]")?.click();
    }
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  return { render, reveal, reset() { previous = null; collapsed.clear(); } };
}
