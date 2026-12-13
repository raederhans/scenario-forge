import { stationKey } from "./orders.js";
import { HQ_LEVELS, canAttachHq, indexForces } from "./model.js";
import { normalizeHexColor } from "../color_hex_utils.js";

function nameHalfWidth(label) {
  return 4 + Array.from(label).reduce((n, ch) => n + (/[^\x00-\xff]/.test(ch) ? 5.5 : 3.3), 0);
}

function shortName(name) {
  const chars = Array.from(name);
  return chars.length > 24 ? chars.slice(0, 23).join("") + "…" : name;
}

// Group exact stations first. A second, purely visual pass combines colliding
// screen symbols. Panning and zooming never modify a geographic stack.
export function layoutDivisionMarkers(units, project, {
  width, height, zoom = { x: 0, y: 0, k: 1 }, nationTag = "", selectedIds = [], frontId = "", showLabels = true,
  highlightIds = [], displayName = unit => unit.label, deferLabelLayout = false,
} = {}) {
  const selected = new Set(selectedIds);
  const highlighted = new Set(highlightIds);
  const stations = new Map();
  const k = Math.max(0.1, zoom.k || 1);
  const compact = k < 4;
  const dx = compact ? 44 : 54;
  const dy = compact ? 19 : 31;
  for (const unit of units) {
    if (!unit.anchor || (nationTag && unit.nationTag !== nationTag)) continue;
    const key = stationKey(unit);
    let station = stations.get(key);
    if (!station) {
      const projected = project([unit.anchor.lon, unit.anchor.lat]);
      if (!projected) continue;
      const x = projected[0] * k + (zoom.x || 0);
      const y = projected[1] * k + (zoom.y || 0);
      if (!Number.isFinite(x + y) || x < -dx || y < -dy || x > width + dx || y > height + dy) continue;
      station = { key, projected, x, y, compact, units: [], unit, selected: false, assigned: false };
      stations.set(key, station);
    }
    station.units.push(unit);
    if (selected.has(unit.id) && !station.selected) {
      station.selected = true;
      station.unit = unit;
    }
    if (highlighted.has(unit.id) || (frontId && unit.frontId === frontId)) station.assigned = true;
  }
  const markers = [];
  const cells = new Map();
  const ordered = [...stations.values()].sort((a, b) =>
    Number(b.selected) - Number(a.selected) || Number(b.assigned) - Number(a.assigned)
      || b.units.length - a.units.length);
  // At regional scales two countries on opposite sides of a border should
  // keep their own colors. A shared coordinate still opens one neutral list.
  const separateCountries = k >= 8;
  const revealSelection = selected.size === 1 && k >= 12;
  const locations = new Map();
  for (const station of ordered) {
    const coordinate = station.key.slice(station.key.indexOf("/") + 1);
    const existing = locations.get(coordinate);
    if (existing) {
      existing.units.push(...station.units);
      existing.stationCount++;
      existing.selected ||= station.selected;
      existing.assigned ||= station.assigned;
      existing.mixed = true;
    } else {
      locations.set(coordinate, { ...station, stationCount: 1, mixed: false });
    }
  }
  for (const station of locations.values()) {
    const col = Math.floor(station.x / dx), row = Math.floor(station.y / dy);
    let match = null;
    for (let i = col - 1; i <= col + 1 && !match; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        match = cells.get(i + "/" + j)?.find(other =>
          // Preserve real stacks, but let the collision pass move nearby
          // stations aside when the user has picked one unit at close range.
          !(revealSelection && (other.selected || station.selected))
          && (!separateCountries || (!other.mixed && !station.mixed && other.unit.nationTag === station.unit.nationTag))
          && Math.abs(station.x - other.x) < dx && Math.abs(station.y - other.y) < dy);
        if (match) break;
      }
    }
    if (match) {
      match.units.push(...station.units);
      match.stationCount += station.stationCount;
      match.selected ||= station.selected;
      match.assigned ||= station.assigned;
      match.mixed ||= station.mixed || match.unit.nationTag !== station.unit.nationTag;
    } else {
      markers.push(station);
      const cellKey = col + "/" + row;
      if (!cells.has(cellKey)) cells.set(cellKey, []);
      cells.get(cellKey).push(station);
    }
  }
  for (const marker of markers) {
    marker.nationTags = [...new Set(marker.units.map(unit => unit.nationTag))].sort();
    marker.singleSelected = marker.selected && selected.size === 1;
    if (showLabels && k >= 12 && (marker.units.length === 1 || marker.singleSelected)) {
      marker.labelCandidate = shortName(displayName(marker.unit));
    }
  }
  if (!deferLabelLayout && showLabels && k >= 12) {
    // At close range use the existing collision grid to label isolated units.
    // Stacks keep their count and list all names in the inspector.
    for (const marker of markers) {
      if (marker.units.length !== 1 || marker.y + 28 > height) continue;
      const label = marker.labelCandidate;
      const half = nameHalfWidth(label);
      if (marker.x < half || marker.x + half > width) continue;
      const col = Math.floor(marker.x / dx), row = Math.floor(marker.y / dy);
      const span = Math.ceil((half + 136) / dx);
      let blocked = false;
      for (let i = col - span; i <= col + span && !blocked; i++) {
        for (let j = row - 1; j <= row + 2; j++) {
          blocked = cells.get(i + "/" + j)?.some(other => {
            if (other === marker) return false;
            const x = Math.abs(other.x - marker.x), y = other.y - marker.y;
            return (x < half + 21 && y > 0 && y < 50)
              || (other.nameWidth && x < half + other.nameWidth && Math.abs(y) < 16);
          });
          if (blocked) break;
        }
      }
      if (!blocked) {
        marker.label = label;
        marker.nameWidth = half;
      }
    }
  }
  return markers.reverse();
}

export function divisionMarkerUnit(marker, selectedIds = [], additive = false) {
  if (additive || marker.stationCount !== 1 || marker.units.length < 2 || selectedIds.length !== 1) return marker.unit;
  const index = marker.units.findIndex(unit => unit.id === selectedIds[0]);
  return index < 0 ? marker.unit : marker.units[(index + 1) % marker.units.length];
}

export function divisionDragIds(marker, selectedIds = []) {
  return selectedIds.includes(marker.unit.id) ? selectedIds : [marker.unit.id];
}

function insidePolygon([x, y], points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j];
    const [bx, by] = points[i];
    if (Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) <= 1e-8
      && x >= Math.min(ax, bx) && x <= Math.max(ax, bx) && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

export function queryDivisionSelection(divisions, project, { type, points }, nationTag) {
  const polygon = type === "lasso";
  if (!nationTag || points.length < (polygon ? 3 : 2)) return [];
  const west = Math.min(...points.map(point => point[0]));
  const east = Math.max(...points.map(point => point[0]));
  const north = Math.min(...points.map(point => point[1]));
  const south = Math.max(...points.map(point => point[1]));
  return divisions.filter(unit => {
    if (!unit.anchor || unit.nationTag !== nationTag) return false;
    const position = project([unit.anchor.lon, unit.anchor.lat]);
    if (!position) return false;
    const [x, y] = position;
    return x >= west && x <= east && y >= north && y <= south && (!polygon || insidePolygon(position, points));
  }).map(unit => unit.id);
}

export function commandLevel(level, zoom) {
  if (level !== "auto") return level;
  if (zoom < 2.8) return "theater";
  if (zoom < 4.5) return "army_group";
  if (zoom < 7) return "army";
  if (zoom < 12) return "corps";
  return "division";
}

function busiestStation(units, matches = () => true) {
  const counts = new Map();
  let best;
  for (const unit of units) {
    if (!unit.anchor) continue;
    const key = stationKey(unit);
    if (!counts.has(key)) counts.set(key, matches(unit.anchor) ? { anchor: unit.anchor, count: 0 } : null);
    const station = counts.get(key);
    if (!station) continue;
    station.count++;
    if (!best || station.count > best.count) best = station;
  }
  return best?.anchor;
}

export function layoutCommandMarkers({ divisions = [], headquarters = [] }, project, {
  level = "division", zoom = { k: 1 }, showHQ = false, nationTag = "", selectedHqId = "", selectedIds = [],
  width = Infinity, height = Infinity,
} = {}) {
  const rank = commandLevel(level, zoom.k || 1);
  if (rank === "division" && !showHQ && !selectedHqId) return { markers: [], links: [], represented: new Set() };
  const { hqs, children, direct, members } = indexForces({ divisions, headquarters });
  const visible = row => !nationTag || row.nationTag === nationTag;
  const groups = new Map();
  const represented = new Set();
  const selected = new Set(selectedIds);
  if (HQ_LEVELS.includes(rank)) for (const unit of divisions) {
    if (!unit.anchor || !visible(unit)) continue;
    let hq = hqs.get(unit.hqId);
    while (hq && hq.level !== rank) {
      const parent = hqs.get(hq.parentId);
      hq = canAttachHq(hq, parent) ? parent : null;
    }
    if (hq && hq.nationTag === unit.nationTag) {
      const key = JSON.stringify([hq.id, unit.frontId || "", unit.frontSectionId || ""]);
      if (!groups.has(key)) groups.set(key, { hq, units: [] });
      groups.get(key).units.push(unit);
    }
  }
  const markers = [];
  const projectAnchor = anchor => anchor && project([anchor.lon, anchor.lat]);
  const k = zoom.k || 1;
  function onScreen(anchor) {
    const projected = projectAnchor(anchor);
    if (!projected) return false;
    const x = projected[0] * k + (zoom.x || 0);
    const y = projected[1] * k + (zoom.y || 0);
    return x >= -40 && x <= width + 40 && y >= -40 && y <= height + 40;
  }
  function add(hq, role, anchor, units, id = hq.id) {
    const projected = projectAnchor(anchor);
    if (!projected) return;
    markers.push({ key: `${role}/${id}`, hq, role, count: units.length, projected,
      ...(role === "aggregate" ? { frontId: units[0].frontId, frontSectionId: units[0].frontSectionId,
        memberIds: units.map(unit => unit.id) } : {}),
      selected: hq.id === selectedHqId || (role === "aggregate" && units.some(unit => selected.has(unit.id))) });
  }
  for (const [id, { hq, units }] of groups) {
    const anchor = busiestStation(units, onScreen);
    if (!anchor) continue;
    add(hq, "aggregate", anchor, units, id);
    for (const unit of units) represented.add(unit.id);
  }
  if (showHQ) for (const hq of headquarters) {
    if (hq.anchor && visible(hq)) add(hq, "placed-hq", hq.anchor, members.get(hq.id) || []);
  }
  const hq = hqs.get(selectedHqId);
  const links = [];
  if (hq && visible(hq)) {
    const from = projectAnchor(onScreen(hq.anchor) ? hq.anchor : busiestStation(members.get(hq.id) || [], onScreen));
    if (from) {
      const endpoints = (children.get(hq.id) || []).map(child => child.anchor || busiestStation(members.get(child.id) || []));
      endpoints.push(...(direct.get(hq.id) || []).map(unit => unit.anchor));
      const seen = new Set();
      for (const anchor of endpoints) {
        const to = projectAnchor(anchor);
        if (!to || (from[0] === to[0] && from[1] === to[1]) || seen.has(String(to))) continue;
        seen.add(String(to));
        links.push({ from, to });
      }
    }
  }
  return { markers, links, represented };
}

const badgeSizes = {
  division: [46, 28],
  cluster: [48, 24],
  compactDivision: [32, 20],
  compactCluster: [40, 20],
  headquarters: [54, 28],
};
const cellSize = 64;
const searchRadii = [18, 29, 38, 48, 60, 72, 84];
const offsets = [[0, 0]];
for (const radius of searchRadii) {
  const diagonal = Math.round(radius / Math.SQRT2);
  offsets.push([0, -radius], [0, radius], [radius, 0], [-radius, 0],
    [diagonal, -diagonal], [-diagonal, -diagonal], [diagonal, diagonal], [-diagonal, diagonal]);
}
const placedHqOffsets = [[25, -20], ...offsets];

export function forceSymbolSize(row) {
  if (!row.units) return badgeSizes.headquarters;
  if (row.stationCount > 1) return row.compact ? badgeSizes.compactCluster : badgeSizes.cluster;
  return row.compact ? badgeSizes.compactDivision : badgeSizes.division;
}

function badgeBox(row, x, y) {
  const [width, height] = forceSymbolSize(row);
  const back = row.stationCount === 1 && row.units?.length > 1 ? 2 : 0;
  const pad = row.selected || row.assigned ? 4 : 2;
  return { x: x + back, y: y - back, w: width / 2 + back + pad, h: height / 2 + back + pad };
}

function overlap(a, b) {
  return Math.abs(a.x - b.x) < a.w + b.w && Math.abs(a.y - b.y) < a.h + b.h;
}

function cellsFor({ x, y, w, h }) {
  const cells = [];
  for (let i = Math.floor((x - w) / cellSize); i <= Math.floor((x + w) / cellSize); i++) {
    for (let j = Math.floor((y - h) / cellSize); j <= Math.floor((y + h) / cellSize); j++) cells.push(i + "/" + j);
  }
  return cells;
}

function symbolGrid() {
  const cells = new Map();
  function replace(box, keep) {
    for (const cell of cellsFor(box)) {
      if (keep) {
        if (!cells.has(cell)) cells.set(cell, new Set());
        cells.get(cell).add(box);
      } else {
        cells.get(cell)?.delete(box);
      }
    }
  }
  function fits(box, ignored) {
    return cellsFor(box).every(cell => {
      for (const other of cells.get(cell) || []) {
        if (other !== ignored && overlap(box, other)) return false;
      }
      return true;
    });
  }
  function nearby(box) {
    return new Set(cellsFor(box).flatMap(cell => [...(cells.get(cell) || [])]));
  }
  return { fits, nearby, replace };
}

function withinViewport(box, width, height) {
  return box.x >= box.w && box.x + box.w <= width && box.y >= box.h && box.y + box.h <= height;
}

function placement(row, grid, { width, height, reserved }, ignored) {
  const base = badgeBox(row, 0, 0);
  const tried = new Set();
  // Prefer the nearest visible edge for a station behind a floating map
  // control. A bottom dock can cover more than the usual 84px search radius.
  const cover = reserved.find(rect => overlap(badgeBox(row, row.anchorX, row.anchorY), rect));
  let startX = row.anchorX, startY = row.anchorY;
  if (cover) {
    const edge = [
      [row.anchorX, cover.y - cover.h - base.h - base.y - 1],
      [row.anchorX, cover.y + cover.h + base.h - base.y + 1],
      [cover.x - cover.w - base.w - base.x - 1, row.anchorY],
      [cover.x + cover.w + base.w - base.x + 1, row.anchorY],
    ].filter(([x, y]) => withinViewport(badgeBox(row, x, y), width, height))
      .sort(([x, y], [a, b]) => Math.hypot(x-row.anchorX, y-row.anchorY) - Math.hypot(a-row.anchorX, b-row.anchorY))[0];
    if (edge) [startX, startY] = edge;
  }
  for (const [dx, dy] of row.role === "placed-hq" ? placedHqOffsets : offsets) {
    const x = Math.max(base.w - base.x, Math.min(width - base.w - base.x, startX + dx));
    const y = Math.max(base.h - base.y, Math.min(height - base.h - base.y, startY + dy));
    if (Math.hypot(x - startX, y - startY) > searchRadii.at(-1) + 2) continue;
    const key = x + "/" + y;
    if (tried.has(key)) continue;
    tried.add(key);
    const box = badgeBox(row, x, y);
    if (withinViewport(box, width, height) && grid.fits(box, ignored)) return { x, y, box };
  }
  return null;
}

function sameBadgeCategory(a, b) {
  return a.units ? !!b.units : !b.units && a.role === b.role;
}

function mergeBadge(target, row) {
  if (!target.units) return { ...target };
  const nationTags = [...new Set([...target.nationTags, ...row.nationTags])].sort();
  return {
    ...target,
    units: [...target.units, ...row.units],
    stationCount: target.stationCount + row.stationCount,
    nationTags,
    mixed: nationTags.length > 1,
    selected: target.selected || row.selected,
    assigned: target.assigned || row.assigned,
  };
}

// Body positions, names, and command tabs reserve the same screen-space grid.
// Rendering offsets belong to the visual mark. Selection and movement still use the original station.
export function layoutForceSymbols(markers, commands = [], { width = Infinity, height = Infinity, zoom = {}, reserved = [] } = {}) {
  const { x = 0, y = 0, k = 1 } = zoom;
  const prepare = marker => {
    const anchorX = marker.projected[0] * k + x;
    const anchorY = marker.projected[1] * k + y;
    const [markerWidth, markerHeight] = forceSymbolSize(marker);
    return { ...marker, anchorX, anchorY, markerWidth, markerHeight, screenX: anchorX, screenY: anchorY,
      offsetX: 0, offsetY: 0, visible: false,
      nationTags: marker.nationTags || (marker.units ? [...new Set(marker.units.map(unit => unit.nationTag))].sort()
        : [marker.hq.nationTag]) };
  };
  const divisions = markers.map(prepare);
  const headquarters = (Array.isArray(commands) ? commands : commands.markers).map(prepare);
  const ordered = [...divisions, ...headquarters].sort((a, b) =>
    Number(!!b.selected) - Number(!!a.selected) || Number(!!b.assigned) - Number(!!a.assigned)
    || Number(!!b.units) - Number(!!a.units) || Number(b.role === "placed-hq") - Number(a.role === "placed-hq")
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const grid = symbolGrid();
  const viewport = { width, height, reserved };
  for (const box of reserved) grid.replace(box, true);
  const bodies = new Map();
  const unavailable = [];
  for (const row of ordered) {
    if (!Number.isFinite(row.anchorX + row.anchorY) || row.anchorX < -row.markerWidth / 2
      || row.anchorX > width + row.markerWidth / 2 || row.anchorY < -row.markerHeight / 2
      || row.anchorY > height + row.markerHeight / 2) continue;
    const spot = placement(row, grid, viewport);
    if (!spot) {
      unavailable.push(row);
      continue;
    }
    row.visible = true;
    row.screenX = spot.x;
    row.screenY = spot.y;
    row.offsetX = spot.x - row.anchorX;
    row.offsetY = spot.y - row.anchorY;
    spot.box.owner = row;
    grid.replace(spot.box, true);
    bodies.set(row, spot.box);
  }

  for (const row of unavailable) {
    const range = 84;
    const candidates = [...grid.nearby({ x: row.anchorX, y: row.anchorY, w: range, h: range })]
      .filter(box => box.owner && sameBadgeCategory(row, box.owner))
      .map(box => ({ box, sameNation: row.nationTags.length === 1 && box.owner.nationTags.length === 1
        && row.nationTags[0] === box.owner.nationTags[0],
        distance: Math.hypot(row.anchorX - box.owner.screenX, row.anchorY - box.owner.screenY) }))
      .filter(item => item.distance <= range).sort((a, b) => Number(b.sameNation) - Number(a.sameNation) || a.distance - b.distance);
    for (const { box } of candidates) {
      const target = box.owner;
      const merged = mergeBadge(target, row);
      const current = badgeBox(merged, target.screenX, target.screenY);
      const spot = withinViewport(current, width, height) && grid.fits(current, box)
        ? { x: target.screenX, y: target.screenY, box: current }
        : placement(merged, grid, viewport, box);
      if (!spot || Math.hypot(row.anchorX - spot.x, row.anchorY - spot.y) > range) continue;
      const [markerWidth, markerHeight] = forceSymbolSize(merged);
      Object.assign(target, merged, {
        markerWidth, markerHeight, screenX: spot.x, screenY: spot.y,
        offsetX: spot.x - target.anchorX, offsetY: spot.y - target.anchorY,
        overflow: [...(target.overflow || []), row],
      });
      row.foldedInto = target.key;
      grid.replace(box, false);
      spot.box.owner = target;
      grid.replace(spot.box, true);
      bodies.set(target, spot.box);
      break;
    }
  }

  const labelObstacles = [...reserved, ...bodies.values()].map(({ x, y, w, h }) => ({ x, y, w, h }));
  for (const row of ordered) {
    if (!row.units || !row.visible) continue;
    const unitName = row.labelCandidate || row.label;
    const label = k >= 18 && row.units.length === 1 ? unitName : "";
    const caption = k >= 12 && (row.singleSelected || row.caption) ? shortName(row.caption || unitName || "") : "";
    row.label = "";
    row.caption = "";
    row.nameWidth = 0;
    const text = label || caption;
    if (!text) continue;
    const w = nameHalfWidth(text);
    const x = Math.max(w, Math.min(width - w, row.screenX));
    if (Math.abs(x - row.screenX) > 20) continue;
    for (const offset of [27, -20, 38]) {
      const box = { x, y: row.screenY + offset - 4, w, h: 7 };
      if (!withinViewport(box, width, height) || !grid.fits(box)) continue;
      row.labelOffsetX = x - row.screenX;
      row.labelOffsetY = offset;
      row.nameWidth = w;
      if (label) row.label = text;
      else row.caption = text;
      grid.replace(box, true);
      labelObstacles.push(box);
      break;
    }
  }
  return { markers: divisions, commands: headquarters, labelObstacles };
}

// Work in screen pixels. Reuse the marker layout instead of measuring each SVG
// node during zoom. Keep a nearby gap for the front title without moving a unit.
export function divisionLabelObstacles(markers) {
  const boxes = [];
  for (const marker of markers) {
    const { x, y } = marker;
    const small = marker.compact || marker.stationCount > 1;
    boxes.push({ x, y: y - (small ? 0 : 4), w: marker.markerWidth ? marker.markerWidth / 2 + 4 : small ? 16 : 22, h: small ? 12 : 19 });
    const w = marker.nameWidth || (marker.caption && nameHalfWidth(marker.caption) * 1.1);
    if (w) boxes.push({ x, y: y + 21, w, h: 10 });
  }
  return boxes;
}

export function frontLabelOffset({ x, y, width, height }, obstacles, viewport) {
  const w = width / 2 + 3, h = height / 2 + 3;
  const nearby = obstacles.filter(box => Math.abs(x - box.x) < w + box.w + 72
    && Math.abs(y - box.y) < h + box.h + 72);
  const clear = (cx, cy) => !nearby.some(box => Math.abs(cx - box.x) < w + box.w
    && Math.abs(cy - box.y) < h + box.h);
  if ((x < -w || y < -h || x > viewport.width + w || y > viewport.height + h)
    || (withinViewport({ x, y, w, h }, viewport.width, viewport.height) && clear(x, y))) return [0, 0];
  for (const r of [16, 28, 40, 56, 72]) {
    const d = Math.round(r * 0.707);
    for (const [dx, dy] of [[0, -r], [0, r], [-r, 0], [r, 0], [-d, -d], [d, -d], [-d, d], [d, d]]) {
      const cx = x + dx, cy = y + dy;
      if (cx >= w && cx + w <= viewport.width && cy >= h && cy + h <= viewport.height && clear(cx, cy)) {
        return [dx, dy];
      }
    }
  }
  // A distant label could identify the wrong front. The inspector keeps its name.
  return null;
}

// A displaced caption may be above other layers. Clip the leader in screen
// space to keep it off previously printed numbers, flags, and titles.
export function labelGuide({ x, y }, dx, dy, boxes) {
  if (!dx && !dy) return "";
  const gaps = [];
  for (const box of boxes) {
    const ax = box.x - x, ay = box.y - y;
    if (Math.abs(ax) > box.w + Math.abs(dx) || Math.abs(ay) > box.h + Math.abs(dy)) continue;
    const u = dx ? ax / dx : 0, v = dy ? ay / dy : 0;
    const w = dx ? box.w / Math.abs(dx) : Infinity, h = dy ? box.h / Math.abs(dy) : Infinity;
    const start = Math.max(0, u - w, v - h), end = Math.min(1, u + w, v + h);
    if (end > start) gaps.push([start, end]);
  }
  const at = t => [dx * (t - 1), dy * (t - 1)];
  let path = "", cursor = 0;
  for (const [start, end] of gaps.sort((a, b) => a[0] - b[0])) {
    if (start > cursor) path += "M" + at(cursor) + "L" + at(start);
    cursor = Math.max(cursor, end);
  }
  if (cursor < 1) path += "M" + at(cursor) + "L0,0";
  return path;
}

export function divisionColor(state, tag) {
  return normalizeHexColor(state.sovereignBaseColors?.[tag])
    || normalizeHexColor(state.scenarioCountriesByTag?.[tag]?.color_hex)
    || normalizeHexColor(state.resolvedDefaultCountryPalette?.[tag])
    || normalizeHexColor(state.countryPalette?.[tag])
    || "#728796";
}
