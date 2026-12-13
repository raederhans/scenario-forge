import { UNIT_COUNTER_PRESETS } from "../unit_counter_presets.js";

// A headquarters owns other headquarters and/or divisions. A front is a separate
// assignment, so reorganizing the chain never changes a unit's geographic anchor.
export const HQ_LEVELS = Object.freeze(["theater", "army_group", "army", "corps"]);
export const DIVISION_PRESETS = Object.freeze(UNIT_COUNTER_PRESETS.filter(
  preset => ["ground", "support"].includes(preset.category) || preset.id === "gar"
));
export const MAX_DIVISIONS = 20000;
export const MAX_HEADQUARTERS = 10000;
export const BASE_ROSTER = "no_optional_dlc";
export const EXPANDED_ROSTER = "expanded";
const presets = new Set(DIVISION_PRESETS.map(preset => preset.id));
const clean = (value, size = 160) => typeof value === "string" ? value.trim().slice(0, size) : "";
const tagOf = value => clean(value, 48).toUpperCase();
const asId = value => clean(value, 180);
const records = value => Array.isArray(value) ? value : [];

export function normalizeAnchor(value) {
  const { lon, lat } = value || {};
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
  return { lon, lat, featureId: clean(value.featureId, 256) };
}

export function sameStation(a, b) {
  return a?.lon === b?.lon && a?.lat === b?.lat && a?.featureId === b?.featureId;
}

// Match the same source province as well as the stable ID. A newer roster may
// have inserted another unit at that sequence number after a project was saved.
export function openingPositionChanges(selected, openingById, scenarioId, profile) {
  const moves = new Map();
  for (const unit of selected) {
    const origin = unit.origin;
    if (!origin || origin.scenarioId !== scenarioId || (origin.dlcProfile || BASE_ROSTER) !== profile) continue;
    const reference = openingById.get(unit.id);
    if (!reference?.anchor || reference.nationTag !== unit.nationTag
      || reference.origin?.provinceId !== origin.provinceId || reference.origin?.sourceFile !== origin.sourceFile
      || sameStation(reference.anchor, unit.anchor)) continue;
    moves.set(unit.id, reference.anchor);
  }
  return moves;
}

export function applyStationChanges(divisions, moves) {
  if (!moves.size) return {};
  let changed = false;
  const next = divisions.map(unit => {
    const anchor = moves.get(unit.id);
    if (!anchor || sameStation(unit.anchor, anchor)) return unit;
    changed = true;
    return { ...unit, anchor: { ...anchor } };
  });
  return changed ? { divisions: next } : {};
}

export function isFront(line) {
  return ["frontline", "defensive_line"].includes(line?.kind) && line.points?.length >= 2;
}

// A front can follow disconnected borders. Each section is a separate open
// path, never an artificial segment linking two coasts or exclaves.
export function frontPaths(line) {
  return line?.points ? [line.points, ...(line.additionalPaths || [])] : [];
}

// Section identifiers are local to their line. The optional metadata follows
// geometry for display, but an assignment follows the id when sections move.
export function normalizeDivisionSections(rawSections, pathCount) {
  const source = records(rawSections);
  const used = new Set();
  const taken = new Set(source.map(row => asId(row?.id)).filter(Boolean));
  return Array.from({ length: pathCount }, (_, index) => {
    const row = source[index];
    let id = asId(row?.id);
    if (!id || used.has(id)) {
      let n = index + 1;
      do { id = "section_" + n++; } while (used.has(id) || taken.has(id));
    }
    used.add(id);
    return { id, label: clean(row?.label) };
  });
}

function validSectionIds(line) {
  return new Set(normalizeDivisionSections(line.divisionSections, frontPaths(line).length).map(row => row.id));
}

export function editableFrontSection(line, editor) {
  const n = editor?.frontSection;
  return editor?.active && editor.editingFront && editor.frontId === line?.id
    && Number.isInteger(n) && n > 0 && line?.additionalPaths?.[n - 1] ? n : 0;
}

export function canAttachHq(child, parent) {
  return !!child && !!parent && child.nationTag === parent.nationTag
    && HQ_LEVELS.includes(parent.level) && HQ_LEVELS.indexOf(parent.level) < HQ_LEVELS.indexOf(child.level);
}

function normalizeOrigin(raw) {
  if (!raw || !asId(raw.scenarioId) || !Number.isSafeInteger(raw.provinceId) || raw.provinceId <= 0) return null;
  const region = raw.region;
  const sourceRegion = Number.isSafeInteger(region?.id) && region.id > 0 ? {
    id: region.id,
    ...(clean(region.en) ? { en: clean(region.en) } : {}),
    ...(clean(region.zh) ? { zh: clean(region.zh) } : {}),
  } : null;
  return {
    scenarioId: asId(raw.scenarioId),
    ...(raw.dlcProfile === EXPANDED_ROSTER ? { dlcProfile: EXPANDED_ROSTER } : {}),
    provinceId: raw.provinceId,
    ...(sourceRegion ? { region: sourceRegion } : {}),
    ...(raw.locationSource === "unresolved" && clean(raw.locationIssue, 60)
      ? { locationIssue: clean(raw.locationIssue, 60) } : {}),
    nameSource: ["pool", "explicit", "comment", "generated"].includes(raw.nameSource) ? raw.nameSource : "generated",
    ...(Number.isSafeInteger(raw.displayOrdinal) && raw.displayOrdinal > 0 ? { displayOrdinal: raw.displayOrdinal } : {}),
    locationSource: ["host", "projected", "adjusted"].includes(raw.locationSource) ? raw.locationSource : "unresolved",
    sourceFile: clean(raw.sourceFile),
  };
}

function identity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = asId(raw.id);
  const label = clean(raw.label);
  const nationTag = tagOf(raw.nationTag);
  return id && label && nationTag ? {
    id, label, nationTag,
    ...(raw.customLabel === true ? { customLabel: true } : clean(raw.labelZh) ? { labelZh: clean(raw.labelZh) } : {}),
  } : null;
}

function normalizeHq(raw) {
  const base = identity(raw);
  if (!base || !HQ_LEVELS.includes(raw.level)) return null;
  const anchor = normalizeAnchor(raw.anchor);
  return {
    ...base, level: raw.level, parentId: asId(raw.parentId), commander: clean(raw.commander),
    ...(anchor ? { anchor } : {}),
    generated: raw.generated === true,
    ...(raw.source === "roster" ? { source: "roster" } : {}),
  };
}

function normalizeDivision(raw) {
  const base = identity(raw);
  if (!base) return null;
  const origin = normalizeOrigin(raw.origin);
  return {
    ...base, presetId: presets.has(raw.presetId) ? raw.presetId : "inf",
    anchor: normalizeAnchor(raw.anchor),
    hqId: asId(raw.hqId), frontId: asId(raw.frontId),
    ...(raw.pinned === true && normalizeAnchor(raw.anchor) ? { pinned: true } : {}),
    ...(asId(raw.frontSectionId) ? { frontSectionId: asId(raw.frontSectionId) } : {}),
    ...(origin ? { origin } : {}),
  };
}

export function normalizeForces({ divisions, headquarters, operationalLines } = {}) {
  const hqs = new Map();
  for (const raw of records(headquarters)) {
    const hq = normalizeHq(raw);
    if (hq && !hqs.has(hq.id)) hqs.set(hq.id, hq);
    if (hqs.size >= MAX_HEADQUARTERS) break;
  }
  for (const hq of hqs.values()) {
    // Strictly increasing rank also rejects cycles and self-parenting.
    if (!canAttachHq(hq, hqs.get(hq.parentId))) hq.parentId = "";
  }
  const lines = new Map(records(operationalLines).filter(isFront).map(line => [line.id, validSectionIds(line)]));
  const result = new Map();
  for (const raw of records(divisions)) {
    const division = normalizeDivision(raw);
    if (!division || result.has(division.id)) continue;
    if (!lines.has(division.frontId)) division.frontId = "";
    if (!lines.get(division.frontId)?.has(division.frontSectionId)) delete division.frontSectionId;
    if (hqs.get(division.hqId)?.nationTag !== division.nationTag) division.hqId = "";
    result.set(division.id, division);
    if (result.size >= MAX_DIVISIONS) break;
  }
  return { divisions: [...result.values()], headquarters: [...hqs.values()] };
}

export function indexForces({ divisions = [], headquarters = [] }) {
  const byId = new Map(divisions.map(division => [division.id, division]));
  const hqs = new Map(headquarters.map(hq => [hq.id, hq]));
  const children = new Map();
  const direct = new Map();
  const members = new Map();
  const byFront = new Map();
  function add(map, key, value) {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }
  for (const hq of headquarters) add(children, hq.parentId, hq);
  for (const division of divisions) {
    add(direct, division.hqId, division);
    if (division.frontId) add(byFront, division.frontId, division);
    let hq = hqs.get(division.hqId);
    while (hq) {
      add(members, hq.id, division);
      const parent = hqs.get(hq.parentId);
      hq = canAttachHq(hq, parent) ? parent : null;
    }
  }
  return { byId, hqs, children, direct, members, byFront };
}

export function nextForceId(rows, prefix) {
  const ids = new Set(rows.map(entry => entry.id));
  let value = rows.length + 1;
  while (ids.has(prefix + value)) value++;
  return prefix + value;
}

export function withoutFront(divisions, id) {
  return divisions.map(division => {
    if (division.frontId !== id) return division;
    const { frontSectionId, ...rest } = division;
    return { ...rest, frontId: "" };
  });
}

export function importedRosterProfile(state) {
  const row = state.divisions.find(unit => unit.origin?.scenarioId === state.activeScenarioId);
  return row ? row.origin.dlcProfile || BASE_ROSTER : "";
}

// Merge using source identifiers. Reopening a roster fills gaps, never resets
// moves, renames or command transfers already made in the project.
export function mergeRoster(state, pack, nationTag = "") {
  if (!pack || pack.scenarioId !== state.activeScenarioId) return {};
  const profile = importedRosterProfile(state);
  if (profile && profile !== (pack.dlcProfile || BASE_ROSTER)) return {};
  const units = new Set(state.divisions.map(unit => unit.id));
  const additions = pack.divisions.filter(unit => (!nationTag || unit.nationTag === nationTag) && !units.has(unit.id));
  if (!additions.length) return {};
  const visibleTags = new Set(additions.map(unit => unit.nationTag));
  const existing = new Set(state.headquarters.map(hq => hq.id));
  const commands = (pack.headquarters || []).filter(hq => visibleTags.has(hq.nationTag) && !existing.has(hq.id));
  if (state.divisions.length + additions.length > MAX_DIVISIONS || state.headquarters.length + commands.length > MAX_HEADQUARTERS) {
    return {};
  }
  const normalized = normalizeForces({
    divisions: pack.dlcProfile === EXPANDED_ROSTER ? additions.map(unit => ({
      ...unit, origin: { ...unit.origin, dlcProfile: EXPANDED_ROSTER },
    })) : additions,
    headquarters: [...state.headquarters, ...commands],
    operationalLines: state.operationalLines,
  });
  return {
    divisions: [...state.divisions, ...normalized.divisions],
    ...(commands.length ? { headquarters: [...state.headquarters, ...normalized.headquarters.filter(hq => !existing.has(hq.id))] } : {}),
  };
}

export function editHeadquarters(state, input, id = "") {
  const old = id ? state.headquarters.find(hq => hq.id === id) : null;
  if (id && !old) return {};
  if (!old && state.headquarters.length >= MAX_HEADQUARTERS) return {};
  const hq = normalizeHq({
    ...old, ...input, id: id || nextForceId(state.headquarters, "hq_"),
    level: old?.level ?? input.level, nationTag: old?.nationTag ?? input.nationTag,
    ...(old && input.label !== undefined && old.label !== clean(input.label) ? { customLabel: true } : {}),
  });
  if (!hq) return {};
  if (hq.parentId && !canAttachHq(hq, state.headquarters.find(row => row.id === hq.parentId))) return {};
  if (old && hq.label === old.label && hq.commander === old.commander && hq.parentId === old.parentId
    && sameStation(hq.anchor, old.anchor)) return {};
  return { headquarters: old ? state.headquarters.map(row => row === old ? hq : row) : [...state.headquarters, hq] };
}

export function disbandHeadquarters(state, id) {
  const hq = state.headquarters.find(row => row.id === id);
  if (!hq) return {};
  const headquarters = state.headquarters.filter(row => row !== hq).map(row =>
    row.parentId === id ? { ...row, parentId: hq.parentId } : row);
  const patch = { headquarters };
  if (state.divisions.some(unit => unit.hqId === id)) {
    patch.divisions = state.divisions.map(unit => unit.hqId === id ? { ...unit, hqId: hq.parentId } : unit);
  }
  return patch;
}

export function createDivision(state, input) {
  if (state.divisions.length >= MAX_DIVISIONS) return {};
  const unit = normalizeDivision({ ...input, id: nextForceId(state.divisions, "div_"), frontId: "", origin: null });
  if (!unit || !unit.anchor) return {};
  if (unit.hqId && !state.headquarters.some(hq => hq.id === unit.hqId && hq.nationTag === unit.nationTag)) return {};
  return { divisions: [...state.divisions, unit] };
}

export function changeDivisions(state, ids, changes) {
  const selected = new Set(ids);
  if (!selected.size) return {};
  if (changes.remove) {
    const divisions = state.divisions.filter(unit => !selected.has(unit.id));
    return divisions.length === state.divisions.length ? {} : { divisions };
  }
  const patch = {};
  if ("anchor" in changes) {
    patch.anchor = normalizeAnchor(changes.anchor);
    if (!patch.anchor) return {};
  }
  if ("label" in changes) {
    patch.label = clean(changes.label);
    if (!patch.label || selected.size !== 1) return {};
  }
  if (presets.has(changes.presetId)) patch.presetId = changes.presetId;
  if ("pinned" in changes) patch.pinned = changes.pinned === true;
  if ("hqId" in changes) {
    patch.hqId = asId(changes.hqId);
    const hq = state.headquarters.find(row => row.id === patch.hqId);
    if (patch.hqId && (!hq || state.divisions.some(unit => selected.has(unit.id) && unit.nationTag !== hq.nationTag))) return {};
  }
  if ("frontId" in changes) {
    patch.frontId = asId(changes.frontId);
    const line = state.operationalLines.find(line => line.id === patch.frontId && isFront(line));
    if (patch.frontId && !line) return {};
    const section = asId(changes.frontSectionId);
    if (section && (!line || !validSectionIds(line).has(section))) return {};
    patch.frontSectionId = section || undefined;
  }
  let changed = false;
  const fields = Object.keys(patch);
  const divisions = state.divisions.map(unit => {
    if (!selected.has(unit.id) || !fields.some(key =>
      key === "anchor" ? !sameStation(unit.anchor, patch.anchor)
        : key === "pinned" ? !!unit.pinned !== (patch.pinned && !!(patch.anchor || unit.anchor))
          : unit[key] !== patch[key])) return unit;
    changed = true;
    const next = { ...unit, ...patch };
    if (next.label !== unit.label) {
      delete next.labelZh;
      if (unit.origin) next.customLabel = true;
    }
    if (!next.frontSectionId) delete next.frontSectionId;
    if (!next.pinned || !next.anchor) delete next.pinned;
    return next;
  });
  return changed ? { divisions } : {};
}
