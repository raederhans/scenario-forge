import { getEffectiveBorderResolver } from "../../core/effective_country_membership.js";
import { divisionDisplayName, hqDisplayName } from "../../core/divisions/names.js";
import { restoreIdentity, sourceUnit, sourceHeadquarters } from "../../core/divisions/identity.js";
import { stationKey } from "../../core/divisions/orders.js";
import { sameStation } from "../../core/divisions/model.js";
import { unitLocation, sourceRegionLabel } from "./division_roster.js";
import { element } from "./division_view.js";
import { rosterGlyph } from "./division_symbols.js";

export function compareOpening({ state, ui, t, single, hq, index, openingById, openingHqs, scenarioId, profile, types, busy }) {
  const text = (key, vars) => t(key, "ui", vars);
  const source = single?.origin;
  const record = hq ? sourceHeadquarters(hq, openingHqs) : single && sourceUnit(single, openingById, scenarioId, profile);
  ui.origin.hidden = !record && !source;
  if (ui.origin.hidden) return {};
  ui.changes.replaceChildren();
  const item = (key, before, after, changed = before !== after) => {
    const value = element("dd", changed ? "has-change" : "", changed ? (before || "—") + " → " + (after || "—") : before || "—");
    ui.changes.append(element("dt", "", text(key)), value);
  };
  if (source) {
    const how = { host: "Matched location", projected: "Projected location", adjusted: "Adjusted location", unresolved: "Unresolved location" };
    const name = { pool: "Name list", generated: "Generated name", explicit: "Source name", comment: "Script comment" };
    const regionName = sourceRegionLabel(source, state.currentLanguage);
    const region = source.region && text("Opening region {region}", { region: [regionName, "#" + source.region.id].filter(Boolean).join(" ") });
    const reason = source.locationIssue === "source_non_land_province" ? "Source province is not land"
      : source.locationIssue === "reviewed_site_has_no_parcel" ? "Opening site has no map parcel"
      : source.locationIssue === "no_land_within_adjustment_limit" ? "No land within 25 km of the opening site"
      : how[source.locationSource];
    ui.source.textContent = [source.sourceFile, region, text("Source province {id}", { id: source.provinceId }),
      text(name[source.nameSource]), text(reason)].filter(Boolean).join(" · ");
  } else {
    ui.source.textContent = text("Opening roster");
  }
  const patch = restoreIdentity(state, hq || single, record, !!hq);
  ui.restoreIdentity.hidden = !Object.keys(patch).length;
  ui.restoreIdentity.disabled = busy;
  if (!record) return patch;
  const entity = hq || single;
  const parentKey = hq ? "parentId" : "hqId";
  const style = state.divisionEditor.nameStyle;
  const parent = (map, row) => hqDisplayName(map.get(row[parentKey]), style) || text("Unassigned");
  const display = hq ? hqDisplayName : divisionDisplayName;
  item("Name", display(record, "dual"), display(entity, "dual"));
  if (hq) item("Commander", record.commander, hq.commander);
  else {
    const type = unit => types.find(([id]) => id === unit.presetId)?.[1];
    item("Division type", type(record), type(single));
  }
  item("Superior headquarters", parent(openingHqs, record), parent(index.hqs, entity));
  if (record[parentKey] && !index.hqs.has(record[parentKey])) {
    ui.source.textContent += " · " + text("Original HQ missing. Keep current command.");
  }
  const site = row => row.anchor ? unitLocation(row, state, t) : "—";
  const distinct = !sameStation(record.anchor, entity.anchor);
  const position = row => distinct && row.anchor && site(record) === site(entity)
    ? site(row) + " (" + row.anchor.lon.toFixed(3) + ", " + row.anchor.lat.toFixed(3) + ")" : site(row);
  item("Station", position(record), position(entity), distinct);
  const id = record.anchor?.featureId;
  const feature = id && state.landIndex?.get(id);
  const owner = feature && getEffectiveBorderResolver(state)(id, feature);
  if (owner && owner !== record.nationTag) {
    ui.source.textContent += " · " + text("Opening site on this map · {tag}", { tag: owner });
  }
  return patch;
}

export function renderReportDuties(container, reports, state, t, busy, selectGroup) {
  const groups = new Map();
  const text = (key, vars) => t(key, "ui", vars);
  if (reports.some(unit => unit.frontId)) {
    for (const unit of reports) {
      const key = JSON.stringify([unit.frontId, unit.frontSectionId || ""]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(unit);
    }
  }
  const rows = [];
  for (const members of groups.values()) {
    const { frontId, frontSectionId } = members[0];
    const line = state.operationalLines.find(row => row.id === frontId);
    const index = line?.divisionSections?.findIndex(row => row.id === frontSectionId) ?? -1;
    const sector = index >= 0
      ? line.divisionSections[index].label || text("Sector {number}", { number: index + 1 })
      : line && text("Whole front");
    const pinned = members.filter(row => row.pinned).length;
    const label = [line ? line.label || line.id : text("Without a front"), sector, text("{count} divisions", { count: members.length }),
      pinned && text("{count} pinned", { count: pinned })].filter(Boolean).join(" · ");
    const button = element("button", "division-station", label);
    button.type = "button";
    button.disabled = busy;
    button.title = text("Select these reports");
    button.setAttribute("aria-label", button.title + " · " + label);
    button.addEventListener("click", () => selectGroup(members, frontId, index));
    rows.push(button);
  }
  container.hidden = !rows.length;
  container.replaceChildren(...rows);
}

export function renderStationList(container, stack, state, t) {
  const grouped = new Map();
  for (const unit of stack) {
    const key = stationKey(unit);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(unit);
  }
  const selected = new Set(state.divisionEditor.selectedIds);
  const fragment = document.createDocumentFragment();
  for (const [key, members] of grouped) {
    const first = members[0];
    if (grouped.size > 1) {
      const button = element("button", "division-station", [
        first.nationTag, unitLocation(first, state, t), "×" + members.length,
      ].join(" · "));
      button.type = "button";
      button.dataset.station = key;
      button.title = t("Select this station", "ui");
      fragment.append(button);
    }
    for (const unit of members) {
      const name = divisionDisplayName(unit, state.divisionEditor.nameStyle);
      const row = element("div", "division-stack-row");
      const box = element("input", "checkbox-input");
      box.type = "checkbox";
      box.dataset.unitCheck = unit.id;
      box.checked = selected.has(unit.id);
      box.setAttribute("aria-label", name);
      const button = element("button", "division-stack-item", name);
      button.prepend(rosterGlyph(unit, t));
      button.type = "button";
      button.dataset.unitId = unit.id;
      button.setAttribute("aria-pressed", String(box.checked));
      row.append(box, button);
      fragment.append(row);
    }
  }
  container.replaceChildren(fragment);
  return grouped.size;
}
