import {
  HQ_LEVELS, indexForces, isFront, MAX_HEADQUARTERS, normalizeAnchor, applyStationChanges,
  frontPaths, normalizeDivisionSections, sameStation,
} from "./model.js";
import { getEffectiveBorderResolver } from "../effective_country_membership.js";

const DEG = Math.PI / 180;
const wrap = delta => ((delta + 540) % 360) - 180;

// Split along the wider axis until each leaf fits a corps. Numbered groups
// are suggestions for the editor, never a claim about the historical chain.
function partition(rows, capacity) {
  if (rows.length <= capacity) return [rows];
  const geographic = rows.filter(row => row.anchor);
  const lng = geographic.map(row => row.anchor.lon);
  const lat = geographic.map(row => row.anchor.lat);
  const axis = Math.max(...lng) - Math.min(...lng) > Math.max(...lat) - Math.min(...lat) ? "lon" : "lat";
  const ordered = [...rows].sort((a, b) => (a.anchor?.[axis] ?? 999) - (b.anchor?.[axis] ?? 999)
    || a.id.localeCompare(b.id));
  const cut = Math.floor(Math.ceil(rows.length / capacity) / 2) * capacity;
  return [...partition(ordered.slice(0, cut), capacity), ...partition(ordered.slice(cut), capacity)];
}

export function organizeUnassigned(state, nationTag, labelFor) {
  const candidates = state.divisions.filter(row => row.nationTag === nationTag && !row.hqId);
  if (!candidates.length) return {};
  const taken = new Set(state.headquarters.map(hq => hq.id));
  const labels = new Set(state.headquarters.filter(hq => hq.nationTag === nationTag).map(hq => hq.label));
  const headquarters = [...state.headquarters];
  const parents = new Map();
  let serial = 0;
  const numbers = new Map();
  function organize(rows, rank, parentId) {
    const level = HQ_LEVELS[rank];
    let id;
    do { id = "group_" + (++serial); } while (taken.has(id));
    taken.add(id);
    let n = numbers.get(level) || 0;
    let label;
    do { label = labelFor(level, ++n); } while (labels.has(label) && n < MAX_HEADQUARTERS);
    labels.add(label);
    numbers.set(level, n);
    headquarters.push({ id, parentId, label, level, nationTag, commander: "", generated: true });
    if (level === "corps") {
      for (const row of rows) parents.set(row.id, id);
    } else {
      for (const group of partition(rows, 5 ** (HQ_LEVELS.length - rank - 1))) {
        organize(group, rank + 1, id);
      }
    }
  }
  organize(candidates, 0, "");
  if (headquarters.length > MAX_HEADQUARTERS) return {};
  return { headquarters, divisions: state.divisions.map(row =>
    parents.has(row.id) ? { ...row, hqId: parents.get(row.id) } : row) };
}

function measurePath(points) {
  let total = 0;
  const segments = [];
  if (!Array.isArray(points)) return { segments, length: total };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    const dx = wrap(b[0] - a[0]), dy = b[1] - a[1];
    const length = Math.hypot(dx * Math.cos((a[1] + b[1]) * DEG / 2), dy);
    if (!Number.isFinite(length) || length <= 0) continue;
    segments.push({ a, dx, dy, length, start: total });
    total += length;
  }
  return { segments, length: total };
}

function stationAt(lon, lat, dx, dy, landAt, acceptSide) {
  if (!acceptSide) {
    const featureId = landAt([lon, lat]);
    return featureId ? { lon, lat, featureId } : null;
  }
  // A political edge belongs to two polygons. Test both normals in geographic
  // space and use the requested side, including when the path is reversed.
  const scale = Math.max(0.04, Math.cos(lat * DEG));
  const norm = Math.hypot(dx * scale, dy);
  for (const offset of [0.045, -0.045, 0.12, -0.12, 0.012, -0.012, 0]) {
    const x = wrap(lon - offset * dy / (norm * scale)), y = lat + offset * dx * scale / norm;
    if (Math.abs(y) > 90) continue;
    const featureId = landAt([x, y]);
    if (featureId && acceptSide(featureId)) return { lon: x, lat: y, featureId };
  }
  return null;
}

function probePath({ segments, length }, samples, landAt, acceptSide) {
  if (!segments.length) return { candidates: [], availableLength: 0 };
  const land = [];
  function at(segment, fraction) {
    const { a, dx, dy } = segment;
    return stationAt(wrap(a[0] + dx * fraction), a[1] + dy * fraction, dx, dy, landAt, acceptSide);
  }
  let j = 0;
  for (let i = 0; i < samples; i++) {
    const distance = length * (i + 0.5) / samples;
    while (j + 1 < segments.length && segments[j + 1].start <= distance) j++;
    const segment = segments[j];
    const candidate = at(segment, (distance - segment.start) / segment.length);
    if (candidate) land.push(candidate);
  }
  if (land.length) return { candidates: land, availableLength: length * land.length / samples };
  // When the uniform scan misses all land, try the midpoint of each drawn edge.
  // This also covers short pieces connected to an otherwise unusable sector.
  let availableLength = 0;
  for (const segment of segments) {
    const candidate = at(segment, 0.5);
    if (candidate) {
      land.push(candidate);
      availableLength += segment.length;
    }
  }
  return { candidates: land, availableLength };
}

function probeSections(paths, count, landAt, acceptSide) {
  const measured = paths.map(measurePath);
  const total = measured.reduce((sum, x) => sum + x.length, 0);
  const budget = Math.min(2048, Math.max(32, count * 3, Math.ceil(total * 6)));
  // Allocate a minimum to each continuous section so a tiny disconnected
  // sector is always checked, even beside a long border.
  return measured.map(path => probePath(path, Math.max(3, Math.round(budget * path.length / total) || 0), landAt, acceptSide));
}

function allocateByLength(sections, count) {
  const usable = sections.filter(section => section.availableLength > 0);
  const total = usable.reduce((sum, section) => sum + section.availableLength, 0);
  if (!total) return [];
  let i = 0;
  let end = usable[0].availableLength;
  return Array.from({ length: count }, (_, index) => {
    const distance = (index + 0.5) * total / count;
    while (i + 1 < usable.length && end <= distance) end += usable[++i].availableLength;
    return usable[i];
  });
}

function spacedStations(candidates, count) {
  return Array.from({ length: count }, (_, i) => candidates[Math.floor((i + 0.5) * candidates.length / count)]);
}

export function frontSlots(points, count, landAt, acceptSide = null, additionalPaths = []) {
  if (!Array.isArray(points) || count < 1 || !Number.isInteger(count)) return [];
  const sections = probeSections([points, ...additionalPaths], count, landAt, acceptSide);
  const assigned = allocateByLength(sections, count);
  const counts = new Map();
  for (const section of assigned) counts.set(section, (counts.get(section) || 0) + 1);
  return sections.flatMap(section => spacedStations(section.candidates, counts.get(section) || 0));
}

function orderByCommand(members, headquarters, nationTag) {
  const { children } = indexForces({ headquarters });
  const commandOrder = new Map();
  function visit(parentId) {
    for (const hq of children.get(parentId) || []) {
      if (hq.nationTag !== nationTag || commandOrder.has(hq.id)) continue;
      commandOrder.set(hq.id, commandOrder.size);
      visit(hq.id);
    }
  }
  visit("");
  return [...members].sort((a, b) => (commandOrder.get(a.hqId) ?? Infinity) - (commandOrder.get(b.hqId) ?? Infinity));
}

export function planFrontDeployment(state, frontId, nationTag, landAt, {
  selectedIds = null,
  sectionId = "",
  side = "",
  includes = (_state, tag, owner) => tag === owner,
} = {}) {
  const line = state.operationalLines.find(row => row.id === frontId);
  if (!isFront(line)) return null;
  const border = line.borderTags?.length === 2 ? line.borderTags : null;
  const deploymentSide = border?.includes(nationTag) ? nationTag : side;
  if (border && !border.includes(deploymentSide)) return null;
  const selected = selectedIds == null ? null : new Set(selectedIds);
  const scoped = state.divisions.filter(unit => unit.frontId === frontId && unit.nationTag === nationTag
    && (!sectionId || unit.frontSectionId === sectionId) && (!selected || selected.has(unit.id)));
  const movable = scoped.filter(unit => unit.pinned !== true);
  const lockedUnits = scoped.filter(unit => unit.pinned === true);
  const paths = frontPaths(line);
  const descriptions = normalizeDivisionSections(line.divisionSections, paths.length);
  const needed = new Set(movable.map(unit => unit.frontSectionId || ""));
  const indices = descriptions.map((info, i) => !movable.length || (sectionId && sectionId !== info.id)
    || (!needed.has("") && !needed.has(info.id)) ? -1 : i).filter(i => i >= 0);
  const resolveOwner = border ? getEffectiveBorderResolver(state) : null;
  const sameSide = resolveOwner ? id => includes(state, deploymentSide, resolveOwner(id, state.landIndex?.get(id))) : null;
  const checked = probeSections(indices.map(i => paths[i]), movable.length, landAt, sameSide);
  const probesByIndex = new Map(indices.map((index, i) => [index, checked[i]]));
  const sections = descriptions.map((info, index) => ({
    ...info, index, ...probesByIndex.get(index), units: [],
    locked: 0, skipped: 0, placed: 0, stationCount: 0,
  }));
  const byId = new Map(sections.map(section => [section.id, section]));
  for (const unit of lockedUnits) {
    const section = byId.get(unit.frontSectionId);
    if (section) section.locked++;
  }
  const ordered = orderByCommand(movable, state.headquarters, nationTag);
  const unassignedSections = allocateByLength(sections, ordered.filter(unit => !unit.frontSectionId).length);
  let freeIndex = 0;
  const skippedIds = [];
  for (const unit of ordered) {
    const section = unit.frontSectionId ? byId.get(unit.frontSectionId) : unassignedSections[freeIndex++];
    if (section?.candidates?.length) section.units.push(unit);
    else {
      skippedIds.push(unit.id);
      if (section) section.skipped++;
    }
  }
  const moves = new Map();
  const placed = [];
  for (const section of sections) {
    const positions = spacedStations(section.candidates || [], section.units.length);
    const keys = new Set();
    for (let i = 0; i < positions.length; i++) {
      const unit = section.units[i], anchor = positions[i];
      keys.add(stationKey({ nationTag, anchor }));
      placed.push({ unitId: unit.id, sectionId: section.id, anchor });
      if (!sameStation(unit.anchor, anchor)) moves.set(unit.id, anchor);
    }
    section.placed = positions.length;
    section.stationCount = keys.size;
  }
  const stationCount = new Set(placed.map(({ anchor }) => stationKey({ nationTag, anchor }))).size;
  return {
    placed, moves, skippedIds, lockedIds: lockedUnits.map(unit => unit.id),
    requestedCount: scoped.length, stationCount,
    sections: sections.map(({ units, candidates, ...section }) => ({
      ...section, available: candidates?.length ?? null,
    })),
  };
}

export function deployFront(state, frontId, nationTag, landAt, includes) {
  const plan = planFrontDeployment(state, frontId, nationTag, landAt, { includes });
  if (!plan?.placed.length) return {};
  const result = applyStationChanges(state.divisions, plan.moves);
  return result.divisions ? result : { divisions: state.divisions };
}

// A geographic stack shares a station. Zoom-dependent display clusters must
// never become persistent positions or move all their members by accident.
export function stationKey(unit) {
  if (!unit.anchor) return "";
  return [unit.nationTag, unit.anchor.lon.toFixed(5), unit.anchor.lat.toFixed(5)].join("/");
}

export function snapStation(divisions, nationTag, point, movingIds = []) {
  const anchor = normalizeAnchor(point);
  if (!anchor?.featureId) return null;
  const moving = new Set(movingIds);
  let closest;
  let distance = Infinity;
  for (const unit of divisions) {
    if (unit.nationTag !== nationTag || moving.has(unit.id) || unit.anchor?.featureId !== anchor.featureId) continue;
    const d = Math.hypot(wrap(unit.anchor.lon - anchor.lon) * Math.cos(anchor.lat * DEG), unit.anchor.lat - anchor.lat);
    if (d < distance) { closest = unit.anchor; distance = d; }
  }
  return closest ? { ...closest } : anchor;
}
