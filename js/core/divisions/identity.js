import { BASE_ROSTER, canAttachHq } from "./model.js";

export function sourceUnit(unit, openingById, scenarioId, profile) {
  const origin = unit?.origin;
  if (origin?.scenarioId !== scenarioId || (origin?.dlcProfile || BASE_ROSTER) !== profile) return null;
  const record = openingById.get(unit.id);
  return record && record.nationTag === unit.nationTag && record.origin?.provinceId === origin?.provinceId
    && record.origin?.sourceFile === origin?.sourceFile ? record : null;
}

export function sourceHeadquarters(hq, openingHqs) {
  const record = hq?.source === "roster" && openingHqs.get(hq.id);
  return record && record.level === hq.level && record.nationTag === hq.nationTag ? record : null;
}

// Restoring a roster entry never recreates a deleted parent, moves a unit,
// or rewrites user-authored front assignments and notes.
export function restoreIdentity(state, row, source, isHq = false) {
  if (!source || !row || row.id !== source.id || row.nationTag !== source.nationTag) return {};
  const collection = isHq ? "headquarters" : "divisions";
  const key = isHq ? "parentId" : "hqId";
  const parent = state.headquarters.find(hq => hq.id === source[key]);
  const canRestore = !source[key] || (parent?.nationTag === row.nationTag && (!isHq || canAttachHq(row, parent)));
  const type = isHq ? "commander" : "presetId";
  const next = { ...row, label: source.label, [type]: source[type] || (isHq ? "" : "inf") };
  if (canRestore) next[key] = source[key] || "";
  delete next.customLabel;
  if (source.labelZh) next.labelZh = source.labelZh;
  else delete next.labelZh;
  if (!isHq && source.origin) next.origin = { ...source.origin, ...(row.origin?.dlcProfile ? { dlcProfile: row.origin.dlcProfile } : {}) };
  if (![key, type, "label", "labelZh", "customLabel"].some(field => next[field] !== row[field])) return {};
  if (!state[collection].includes(row)) return {};
  return { [collection]: state[collection].map(entry => entry === row ? next : entry) };
}
