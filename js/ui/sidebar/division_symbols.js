import { getUnitCounterPresetById } from "../../core/unit_counter_presets.js";
import { createFieldGlyph, forceSymbolModel, paintForceSymbol } from "../../core/renderer/force_symbols.js";

export function rosterGlyph(unit, t) {
  const type = getUnitCounterPresetById(unit.presetId);
  const badge = document.createElement("span");
  badge.className = "division-type-tag";
  badge.title = t(type.label, "ui") + " · " + type.shortCode;
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", t(type.label, "ui"));
  badge.append(createFieldGlyph(type.iconId));
  return badge;
}

function symbolSample() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "-30 -19 60 37");
  svg.setAttribute("class", "division-symbol-sample");
  svg.setAttribute("aria-hidden", "true");
  return svg;
}

// This compact key uses the same SVG as the map, including the current country
// binding. The synthetic examples stay in the key and never enter a project.
export function createSymbolKey() {
  const key = document.createElement("dl");
  key.className = "division-symbol-key";
  for (const label of ["Unit number or branch code", "Three divisions at one station", "Four divisions at two stations",
    "Two countries · five divisions", "Headquarters site", "Command summary"]) {
    const entry = document.createElement("dt");
    entry.append(symbolSample());
    const description = document.createElement("dd");
    description.dataset.i18n = label;
    key.append(entry, description);
  }
  return key;
}

export function updateSymbolKey(key, state, t) {
  const unit = { nationTag: state.divisionEditor.nationTag || "A", presetId: "inf", label: "12." };
  const hq = { nationTag: unit.nationTag, level: "corps" };
  const other = { ...unit, nationTag: unit.nationTag === "B" ? "A" : "B" };
  const rows = [
    { unit, units: [{ ...unit, pinned: true }], stationCount: 1 },
    { unit, units: [unit, unit, unit], stationCount: 1 },
    { unit, units: [unit, unit, unit, unit], stationCount: 2 },
    { unit, units: [unit, unit, other, other, other], stationCount: 3, nationTags: [unit.nationTag, other.nationTag] },
    { hq, count: 4, role: "placed-hq" },
    { hq, count: 4, role: "aggregate" },
  ];
  key.querySelectorAll("svg").forEach((svg, i) => paintForceSymbol(svg, forceSymbolModel(rows[i], state)));
  key.querySelectorAll("dd").forEach(node => { node.textContent = t(node.dataset.i18n, "ui"); });
}

export function showInspectorSymbol(host, state, unit, hq, count) {
  const row = hq ? { hq, count, role: hq.anchor ? "placed-hq" : "aggregate" }
    : unit && { unit, units: [unit], stationCount: 1 };
  host.hidden = !row;
  if (!row) return;
  if (!host.firstChild) host.append(symbolSample());
  paintForceSymbol(host.firstChild, forceSymbolModel(row, state));
}
