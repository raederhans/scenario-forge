import { frontPaths, isFront, MAX_DIVISIONS, nextForceId, normalizeDivisionSections } from "./model.js";

const token = (value, size = 180) => typeof value === "string" ? value.trim().slice(0, size) : "";

// A plan captures a roster at authoring time. The command and line are context,
// never instructions to move or implicitly enrol units after a transfer.
export function normalizePlanLinks(graphics = [], { divisions = [], headquarters = [], operationalLines = [] }) {
  if (!graphics.some(graphic => graphic.forcePlan)) return graphics;
  const units = new Map(divisions.map(row => [row.id, row.nationTag]));
  const commands = new Map(headquarters.map(row => [row.id, row.nationTag]));
  const fronts = new Map(operationalLines.filter(isFront).map(row => [row.id, row]));
  return graphics.map(graphic => {
    if (!graphic.forcePlan) return graphic;
    const { forcePlan: raw, ...rest } = graphic;
    const nationTag = token(raw.nationTag, 48).toUpperCase();
    if (!nationTag || typeof raw !== "object") return rest;
    const ids = Array.isArray(raw.unitIds) ? raw.unitIds.slice(0, MAX_DIVISIONS) : [];
    const unitIds = [...new Set(ids.filter(id => units.get(id) === nationTag))];
    const hqId = commands.get(raw.hqId) === nationTag ? raw.hqId : "";
    const frontId = fronts.has(raw.frontId) ? raw.frontId : "";
    const line = fronts.get(frontId);
    const section = raw.frontSectionId && line && normalizeDivisionSections(line.divisionSections, frontPaths(line).length)
      .find(row => row.id === raw.frontSectionId);
    return { ...rest, forcePlan: { nationTag, unitIds, hqId, frontId,
      ...(section ? { frontSectionId: section.id } : {}), note: token(raw.note, 500) } };
  });
}

export function planForSelection(state, { nationTag, selectedIds, selectedHqId, frontId }, note = "") {
  const selection = new Set(selectedIds);
  const members = state.divisions.filter(unit => unit.nationTag === nationTag && selection.has(unit.id));
  const commonSector = members[0]?.frontSectionId;
  const frontSectionId = commonSector && members.every(row => row.frontId === frontId && row.frontSectionId === commonSector)
    ? commonSector : "";
  return normalizePlanLinks([{ forcePlan: {
    nationTag, unitIds: selectedIds, hqId: selectedHqId, frontId, frontSectionId, note,
  } }], state)[0].forcePlan;
}

export function createRallyPoint(state, { label, anchor, forcePlan }) {
  if (!Number.isFinite(anchor?.lon) || !Number.isFinite(anchor?.lat) || !anchor.featureId) return {};
  const graphics = state.operationGraphics || [];
  return { operationGraphics: [...graphics, {
    id: nextForceId(graphics, "rally_"), label: token(label, 160), labelSize: 11, kind: "rally", stylePreset: "rally",
    points: [[anchor.lon, anchor.lat]], stroke: null, width: 0, opacity: 1,
    forcePlan,
  }] };
}

export function planSelection(state, graphic) {
  const plan = graphic?.forcePlan;
  if (!plan) return { planId: graphic?.id || "", planHighlightIds: [] };
  const ids = new Set(plan.unitIds);
  const selectedIds = state.divisions.filter(unit => unit.nationTag === plan.nationTag && ids.has(unit.id)).map(row => row.id);
  const line = state.operationalLines?.find(row => row.id === plan.frontId);
  const frontSection = line && plan.frontSectionId ?
    normalizeDivisionSections(line.divisionSections, frontPaths(line).length).findIndex(row => row.id === plan.frontSectionId) : 0;
  return {
    planId: graphic.id, planHighlightIds: selectedIds, nationTag: plan.nationTag,
    mapFilter: state.divisionEditor?.mapFilter ? plan.nationTag : "",
    frontId: plan.frontId, selectedHqId: selectedIds.length ? "" : plan.hqId || "",
    inspectingHq: !selectedIds.length && !!plan.hqId,
    selectedIds, stackIds: [], preview: null, editingFront: false, frontSection: Math.max(0, frontSection),
  };
}

export function unitIdsInsideTheater(graphic, units, nationTag) {
  if (graphic?.kind !== "theater" || graphic.points.length < 3) return [];
  const ring = [];
  let prevX = graphic.points[0][0];
  // Unwrap each edge across the date line so a small Pacific zone stays small.
  for (const [lon, lat] of graphic.points) {
    const x = lon + 360 * Math.round((prevX - lon) / 360);
    ring.push([x, lat]);
    prevX = x;
  }
  const center = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  return units.filter(unit => {
    if (unit.nationTag !== nationTag || !unit.anchor) return false;
    const { lon, lat } = unit.anchor;
    const x = lon + 360 * Math.round((center - lon) / 360);
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = ring[i], [c, d] = ring[j];
      if ((b > lat) !== (d > lat) && x < a + (c - a) * (lat - b) / (d - b)) inside = !inside;
    }
    return inside;
  }).map(row => row.id);
}

// Unit and HQ ids can be reused by a new roster. Keep the drawing and note
// when leaving a scenario, but don't let old references attach to new units.
export function clearPlanReferences(graphics = []) {
  const linked = ({ forcePlan }) => forcePlan && (
    forcePlan.unitIds?.length || forcePlan.hqId || forcePlan.frontId || forcePlan.frontSectionId
  );
  if (!graphics.some(linked)) return graphics;
  return graphics.map(graphic => {
    if (!linked(graphic)) return graphic;
    const { nationTag, note } = graphic.forcePlan;
    return { ...graphic, forcePlan: { nationTag, unitIds: [], hqId: "", frontId: "", note: note || "" } };
  });
}

export function detachFrontFromPlans(graphics, id) {
  if (!graphics?.some(graphic => graphic.forcePlan?.frontId === id)) return null;
  return graphics.map(graphic => {
    if (graphic.forcePlan?.frontId !== id) return graphic;
    const { frontSectionId, ...plan } = graphic.forcePlan;
    return { ...graphic, forcePlan: { ...plan, frontId: "" } };
  });
}

export function removeDanglingPlanLinks(state, patch) {
  if (!state.operationGraphics?.some(graphic => graphic.forcePlan) || patch.operationGraphics) return patch;
  const removed = ["divisions", "headquarters", "operationalLines"].some(key => patch[key] && patch[key].length < state[key].length);
  if (!removed) return patch;
  const graphics = normalizePlanLinks(state.operationGraphics, {
    divisions: patch.divisions || state.divisions, headquarters: patch.headquarters || state.headquarters,
    operationalLines: patch.operationalLines || state.operationalLines,
  });
  const changed = graphics.some((row, i) => {
    const old = state.operationGraphics[i].forcePlan;
    return old && (old.unitIds.length !== row.forcePlan.unitIds.length
      || old.hqId !== row.forcePlan.hqId || old.frontId !== row.forcePlan.frontId);
  });
  return changed ? { ...patch, operationGraphics: graphics } : patch;
}
