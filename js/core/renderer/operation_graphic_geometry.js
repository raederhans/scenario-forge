export const DEFAULT_OPERATION_GRAPHIC_KIND = "attack";

export const DEFAULT_OPERATIONAL_LINE_KIND = "frontline";

export const OPERATION_GRAPHIC_STYLE_PRESETS = ["attack", "retreat", "supply", "naval", "encirclement", "theater", "rally"];

export const OPERATIONAL_LINE_STYLE_PRESETS = ["frontline", "offensive_line", "spearhead_line", "defensive_line"];

export const STRATEGIC_PAPER = "#f5e8ce";
export const STRATEGIC_INK = "#293b3d";
export const STRATEGIC_BRASS = "#b48d52";

function normalizeLongitude(value) {
  return value >= -180 && value <= 180 ? value : ((value + 180) % 360 + 360) % 360 - 180;
}

function unwrapCoordinates(coordinates) {
  let previousLongitude;
  return coordinates.map((point) => {
    if (!Array.isArray(point)) return point;
    let longitude = Number(point[0]);
    if (Number.isFinite(previousLongitude) && Number.isFinite(longitude)) {
      longitude = previousLongitude + normalizeLongitude(longitude - previousLongitude);
    }
    previousLongitude = longitude;
    return [longitude, Number(point[1])];
  });
}

// Let the projection split its own geographic seam, including rotated views.
// Unsplit paths keep their original control points and existing curve shape.
export function projectOperationGraphicSegments(points, projection, d3, { closed = false, geographicEdges = false } = {}) {
  const coordinates = (Array.isArray(points) ? points : []).filter((point) =>
    Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
  if (!projection || coordinates.length < (closed ? 3 : 2)) return [];
  // Theater membership uses straight segments in unwrapped longitude and
  // latitude. Insert intermediate points so a projection does not bow them.
  const waypoints = closed && geographicEdges ? coordinates.flatMap(([lon, lat], i) => {
    const [endLon, endLat] = coordinates[(i + 1) % coordinates.length];
    const dx = normalizeLongitude(endLon - lon), dy = endLat - lat;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 2));
    return Array.from({ length: steps }, (_, j) => [normalizeLongitude(lon + dx * j / steps), lat + dy * j / steps]);
  }) : coordinates;
  const projected = waypoints.map(projection).filter((point) =>
    point && Number.isFinite(point[0]) && Number.isFinite(point[1]));
  if (!projection.stream || !d3?.geoStream) return projected.length >= 2 ? [projected] : [];
  const segments = [];
  let current;
  const sink = {
    lineStart() { current = []; },
    point(x, y) { current?.push([x, y]); },
    lineEnd() { if (current?.length > 1) segments.push(current); current = null; },
    polygonStart() {}, polygonEnd() {}, sphere() {},
  };
  d3.geoStream({ type: "LineString", coordinates: closed ? [...waypoints, waypoints[0]] : waypoints }, projection.stream(sink));
  const samePoint = (a, b) => a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  if (segments.length === 1 && projected.length === waypoints.length
    && samePoint(segments[0][0], projected[0])
    && samePoint(segments[0].at(-1), closed ? projected[0] : projected.at(-1))) return [projected];
  if (closed) {
    // A clipped ring must be rejoined along the projection boundary. Closing
    // individual LineString fragments loses the part across the starting vertex.
    // Editor rings have no winding contract; choose the local geographic region.
    const polygon = { type: "Polygon", coordinates: [[...waypoints, waypoints[0]]] };
    if (d3.geoArea?.(polygon) > 2 * Math.PI) polygon.coordinates[0].reverse();
    segments.length = 0;
    d3.geoStream(polygon, projection.stream(sink));
  }
  return segments;
}

export function createProjectedOperationGraphicPath(points, projection, d3, { closed = false, curved = true } = {}) {
  if (!d3?.line || !Array.isArray(points) || points.length < (closed ? 3 : 2)) return "";
  const segments = projectOperationGraphicSegments(points, projection, d3, { closed });
  return segments.map(d3.line().curve(operationCurve(d3, closed, curved, segments.length))).join("");
}

function operationCurve(d3, closed, curved, count) {
  return closed
    ? (curved && count === 1 ? d3.curveCatmullRomClosed.alpha(0.5) : d3.curveLinearClosed)
    : (curved ? d3.curveCatmullRom.alpha(0.5) : d3.curveLinear);
}

function sampleCurve(line, segment, tolerance) {
  const points = [];
  function add(x, y) {
    const last = points.at(-1);
    if (!last || x !== last[0] || y !== last[1]) points.push([x, y]);
  }
  line.context({
    moveTo: add, lineTo: add,
    closePath() { add(...points[0]); },
    bezierCurveTo(ax, ay, bx, by, x, y) {
      const [sx, sy] = points.at(-1);
      const bend = Math.max(Math.hypot(sx - 2 * ax + bx, sy - 2 * ay + by),
        Math.hypot(ax - 2 * bx + x, ay - 2 * by + y));
      const steps = Math.max(1, Math.ceil(Math.sqrt(bend / tolerance)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        add(u ** 3 * sx + 3 * u * t * (u * ax + t * bx) + t ** 3 * x,
          u ** 3 * sy + 3 * u * t * (u * ay + t * by) + t ** 3 * y);
      }
    },
  })(segment);
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  return { points, distances, length: distances.at(-1) };
}

function frameAt(curve, distance, d3) {
  const { points, distances } = curve;
  const i = Math.min(points.length - 2, d3.bisectRight(distances, distance) - 1);
  const [x, y] = points[i], [ex, ey] = points[i + 1];
  const length = distances[i + 1] - distances[i];
  const dx = (ex - x) / length, dy = (ey - y) / length;
  return { x: x + dx * (distance - distances[i]), y: y + dy * (distance - distances[i]), dx, dy };
}

function offset({ x, y, dx, dy }, along, across) {
  return [x + dx * along - dy * across, y + dy * along + dx * across];
}

function polygonPath(points) {
  return `M${points.join("L")}Z`;
}

function ribbonPath(curve, start, shaftLength, breadth, head, d3) {
  const neck = curve.length - head;
  const left = [], right = [];
  for (const distance of [...curve.distances.filter(d => d < neck), neck]) {
    const frame = frameAt(curve, distance, d3);
    const radius = breadth * (0.24 + 0.76 * (start + distance) / shaftLength);
    left.push(offset(frame, 0, radius));
    right.push(offset(frame, 0, -radius));
  }
  if (head) {
    const frame = frameAt(curve, neck, d3);
    const tip = curve.points.at(-1);
    const dx = tip[0] - frame.x, dy = tip[1] - frame.y;
    const span = Math.hypot(dx, dy);
    if (span) {
      const axis = { ...frame, dx: dx / span, dy: dy / span };
      left.push(offset(axis, 0, breadth * 1.6), tip, offset(axis, 0, -breadth * 1.6));
    }
  }
  return polygonPath([...left, ...right.reverse()]);
}

function toothPaths(curve, kind, size, side, closed, d3) {
  const shapes = [];
  const block = kind === "defensive_line";
  const spacing = size * (kind === "encirclement" ? 9 : 5.6);
  const count = Math.floor(curve.length / spacing);
  const halfBase = size * (block ? 1.1 : 1.6);
  const depth = side * size * (block ? 2.2 : kind === "frontline" ? 2.5 : 3);
  for (let j = 0; j < count; j++) {
    const distance = (curve.length - (count - 1) * spacing) / 2 + j * spacing;
    const frame = frameAt(curve, distance, d3);
    // Average the tangent over a full tooth. Following individual short
    // coastline segments makes adjacent teeth point into one another.
    const a = frameAt(curve, distance - halfBase, d3);
    const b = frameAt(curve, distance + halfBase, d3);
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 1.5 * halfBase) continue;
    frame.dx = (b.x - a.x) / chord;
    frame.dy = (b.y - a.y) / chord;
    const outer = block
      ? [offset(frame, -halfBase, depth), offset(frame, halfBase, depth)]
      : [offset(frame, 0, depth)];
    if (closed && !d3.polygonContains(curve.points, outer[0])) continue;
    shapes.push(polygonPath([offset(frame, -halfBase, 0), ...outer, offset(frame, halfBase, 0)]));
  }
  return shapes.join("");
}

export function createOperationLineGeometry(segments, d3, { kind, width, zoom = 1, flipped = false, closed = false, curved = true }) {
  const line = d3.line().curve(operationCurve(d3, closed, curved, segments.length));
  const path = segments.map(segment => line(segment)).join("");
  const ribbon = ["attack", "offensive_line", "spearhead_line"].includes(kind);
  const teeth = ["frontline", "defensive_line"].includes(kind) || (kind === "encirclement" && closed);
  const shapes = [];
  const details = [];
  let chevrons = "";
  if (ribbon || teeth) {
    const size = width / zoom;
    const curves = segments.map(segment => {
      const curve = sampleCurve(line, segment, 0.35 / zoom);
      if (ribbon && segment.length > 2 && curve.length < size * 8) {
        const first = segment[0], tip = segment.at(-1);
        const tail = first[0] === tip[0] && first[1] === tip[1] ? segment.at(-2) : first;
        return sampleCurve(d3.line(), [tail, tip], 0.35 / zoom);
      }
      return curve;
    }).filter(curve => curve.length > 0);
    if (ribbon && curves.length) {
      const total = curves.reduce((sum, curve) => sum + curve.length, 0);
      const breadth = Math.min(size * { attack: 2.8, offensive_line: 2.4, spearhead_line: 2 }[kind], total / 8);
      const head = Math.min(curves.at(-1).length * 0.45, breadth * (kind === "spearhead_line" ? 5 : 3));
      let start = 0;
      for (const [i, curve] of curves.entries()) {
        const headLength = i === curves.length - 1 ? head : 0;
        shapes.push(ribbonPath(curve, start, total - head, breadth, headLength, d3));
        const doublePoint = kind === "spearhead_line" && headLength >= 3 * breadth && breadth * zoom >= 2;
        const finish = curve.length - headLength * (doublePoint ? 1.25 : .75);
        if (doublePoint) {
          const neck = frameAt(curve, curve.length - headLength, d3);
          const [x, y] = curve.points.at(-1);
          const span = Math.hypot(x - neck.x, y - neck.y);
          if (span > 2 * breadth) {
            const axis = { ...neck, dx: (x - neck.x) / span, dy: (y - neck.y) / span };
            for (const fraction of [0, .26]) {
              chevrons += "M" + [offset(axis, span * fraction, -breadth * .72),
                offset(axis, span * (fraction + .18), 0), offset(axis, span * fraction, breadth * .72)].join("L");
            }
          }
        }
        const end = frameAt(curve, finish, d3);
        const centers = curve.points.filter((_, index) => curve.distances[index] < finish);
        if (centers.length) details.push(`M${centers.join("L")}L${end.x},${end.y}`);
        start += curve.length;
      }
    }
    if (teeth) {
      for (const curve of curves) {
        const side = closed ? -Math.sign(d3.polygonArea(curve.points)) : flipped ? -1 : 1;
        shapes.push(toothPaths(curve, kind, size, side, closed, d3));
      }
    }
  }
  const projectedPoints = segments.reduce((best, segment) => segment.length > best.length ? segment : best, []);
  return { path, ribbon, decoration: shapes.join(""), detail: details.join(""), chevrons, projectedPoints };
}

function terminalMark(segment, d3, { terminal, width, zoom, curved }) {
  if (!terminal || !segment) return null;
  const curve = sampleCurve(d3.line().curve(operationCurve(d3, false, curved, 1)), segment, 0.35 / zoom);
  if (!curve.length) return null;
  const tip = frameAt(curve, curve.length, d3);
  const depth = Math.min(width * 4.8 / zoom, curve.length * 0.7);
  const spread = depth * 0.42;
  const point = (back, side) => offset(tip, -depth * back, spread * side);
  if (terminal === "retreat") {
    return { d: `M${point(1, -1)}L${point(0, 0)}L${point(1, 1)}`, closed: false };
  }
  if (terminal === "supply") {
    return { d: polygonPath([point(0, 0), point(0.45, -0.8), point(1, 0), point(0.45, 0.8)]), closed: true };
  }
  return { d: polygonPath([point(0, 0), point(1, -1), point(0.7, 0), point(1, 1)]), closed: true };
}

export function rallyScale(width) {
  return Math.max(.85, Math.min(1.5, Math.sqrt((width || 2) / 2)));
}

function rallyGeometry(point, width, zoom) {
  const [x, y] = point;
  const unit = rallyScale(width) / zoom;
  const at = (dx, dy) => [x + dx * unit, y + dy * unit];
  const r = 3.4 * unit;
  const ring = `M${x - r},${y}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
  const staff = `M${at(0, -3)}L${at(0, -24)}`;
  const flag = polygonPath([at(0, -23), at(15, -23), at(11, -19), at(15, -15), at(0, -15)]);
  return { path: staff + ring, ring, flag, projectedPoints: [point], labelAnchor: at(6, -34) };
}

export function buildStrategicOperationVisual(entity, {
  kind, geometryPreset, stylePreset, zoom, d3, projectSegments, projectPoint, labelAnchor, additionalPaths = [], draft = false,
}) {
  const width = entity.width > 0 ? entity.width : stylePreset.width;
  const ink = entity.stroke || stylePreset.stroke || STRATEGIC_INK;
  const opacity = entity.opacity ?? stylePreset.opacity ?? 1;
  const closed = !!geometryPreset.closed && entity.points?.length >= 3;
  const curved = geometryPreset.curved !== false;
  const dash = stylePreset.dasharray?.split(" ").map(length => Number(length) / zoom).join(" ");
  const art = [];
  const add = (key, d, { stroke = "none", fill = "none", size = 0, dashed, alpha = 1 } = {}) => {
    if (d) art.push({ key, d, stroke, fill, width: size / zoom, dash: dashed, opacity: alpha });
  };
  const outlined = (key, d, fill, size) => {
    add(`${key}-paper`, d, { stroke: STRATEGIC_PAPER, size: size + 2.2 });
    add(key, d, { fill, stroke: STRATEGIC_INK, size });
  };
  if (kind === "rally") {
    const point = projectPoint?.(entity.points?.[0]);
    if (!point) return null;
    const flag = rallyGeometry(point, width, zoom);
    add("casing", flag.path, { stroke: STRATEGIC_PAPER, size: width + 2.5 });
    add("path", flag.path, { stroke: ink, size: width });
    add("base", flag.ring, { fill: STRATEGIC_BRASS, stroke: STRATEGIC_INK, size: 0.95 });
    outlined("flag", flag.flag, ink, Math.max(0.8, width * 0.45));
    return { ...flag, width, opacity, art, geometryPreset, stylePreset, hit: flag.path + flag.flag, selection: flag.path + flag.flag };
  }

  const options = { closed, geographicEdges: kind === "theater" };
  const paths = Array.isArray(additionalPaths) ? [entity.points, ...additionalPaths] : [entity.points];
  const segments = paths.flatMap(path => path?.length >= 2 ? projectSegments(path, options) : []);
  const visual = createOperationLineGeometry(segments, d3, { kind, width, zoom, closed, curved, flipped: entity.flipped === true });
  if (!visual.path) return null;
  const { path, ribbon, decoration } = visual;
  let selection = ribbon ? decoration : path + decoration;
  let hit = ribbon ? path + decoration : path;
  if (ribbon) {
    outlined("path", decoration, ink, 1.25);
    const detail = kind === "attack" ? "2 3" : kind === "offensive_line" ? "7 3" : "12 2 2 2";
    // The light line stays inside the ribbon, including its tapered tail.
    add("shaft-detail", visual.detail, { stroke: STRATEGIC_PAPER, alpha: .7, size: Math.min(1.1, width * .43), dashed: detail.split(" ").map(n => n / zoom).join(" ") });
    add("spearhead-chevrons", visual.chevrons, { stroke: STRATEGIC_PAPER, size: Math.min(2.2, width * .85) });
  } else {
    if (closed) add("zone-wash", path, { fill: ink, alpha: kind === "theater" ? 0.13 : 0.08 });
    add("casing", path, { stroke: STRATEGIC_PAPER, size: width + 2.8, dashed: dash });
    add("tooth-casing", decoration, { stroke: STRATEGIC_PAPER, size: 2.8 });
    add("keyline", path, { stroke: STRATEGIC_INK, size: width + 0.8, dashed: dash });
    add("path", path, { stroke: ink, size: width, dashed: dash });
    add("decoration", decoration, { fill: entity.stroke || (kind === "frontline" ? STRATEGIC_BRASS : ink), stroke: STRATEGIC_INK, size: 0.8 });
    if (!closed && (draft || !geometryPreset.closed)) {
      const terminal = terminalMark(segments.at(-1), d3, { terminal: stylePreset.terminal, width, zoom, curved });
      if (terminal) {
        add("terminal-paper", terminal.d, { stroke: STRATEGIC_PAPER, size: Math.max(1.9, width) + 2 });
        add("terminal", terminal.d, { stroke: ink, fill: terminal.closed ? ink : "none", size: Math.max(1.1, width * 0.72) });
        selection += terminal.d;
        hit += terminal.d;
      }
    }
  }
  const labelPoints = closed && entity.label
    ? projectSegments(entity.points).reduce((best, segment) => segment.length > best.length ? segment : best, [])
    : visual.projectedPoints;
  return { ...visual, width, opacity, art, geometryPreset, stylePreset, hit, selection,
    labelAnchor: labelAnchor?.(labelPoints, { closed, zoom }) };
}

export function getLineMidpointFromCoordinates(coordinates = []) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  coordinates = unwrapCoordinates(coordinates);
  const totalSegments = [];
  let totalLength = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    const previous = coordinates[index - 1];
    const current = coordinates[index];
    if (!Array.isArray(previous) || !Array.isArray(current)) continue;
    const dx = Number(current[0]) - Number(previous[0]);
    const dy = Number(current[1]) - Number(previous[1]);
    const segmentLength = Math.hypot(dx, dy);
    if (!Number.isFinite(segmentLength) || segmentLength <= 0) continue;
    totalSegments.push({ previous, current, segmentLength });
    totalLength += segmentLength;
  }
  if (!totalLength || !totalSegments.length) return null;
  let distance = totalLength / 2;
  for (const segment of totalSegments) {
    if (distance <= segment.segmentLength) {
      const ratio = distance / segment.segmentLength;
      return [
        normalizeLongitude(Number(segment.previous[0]) + (Number(segment.current[0]) - Number(segment.previous[0])) * ratio),
        Number(segment.previous[1]) + (Number(segment.current[1]) - Number(segment.previous[1])) * ratio,
      ];
    }
    distance -= segment.segmentLength;
  }
  const last = totalSegments[totalSegments.length - 1];
  return [normalizeLongitude(Number(last.current[0])), Number(last.current[1])];
}

export function getMultiLineLabelAnchor(geometry, placementMode = "midpoint") {
  const lines = Array.isArray(geometry?.coordinates) ? geometry.coordinates : [];
  let bestLine = null;
  let bestLength = -1;
  lines.forEach((line) => {
    if (!Array.isArray(line) || line.length < 2) return;
    line = unwrapCoordinates(line);
    let length = 0;
    for (let index = 1; index < line.length; index += 1) {
      const previous = line[index - 1];
      const current = line[index];
      length += Math.hypot(
        Number(current?.[0] || 0) - Number(previous?.[0] || 0),
        Number(current?.[1] || 0) - Number(previous?.[1] || 0)
      );
    }
    if (length > bestLength) {
      bestLength = length;
      bestLine = line;
    }
  });
  if (!bestLine) return null;
  if (placementMode === "centroid") {
    const sums = bestLine.reduce((acc, coord) => {
      acc[0] += Number(coord?.[0] || 0);
      acc[1] += Number(coord?.[1] || 0);
      acc[2] += 1;
      return acc;
    }, [0, 0, 0]);
    return sums[2] > 0 ? [normalizeLongitude(sums[0] / sums[2]), sums[1] / sums[2]] : null;
  }
  return getLineMidpointFromCoordinates(bestLine);
}

export function getOperationGraphicPreset(kind) {
  const presets = {
    attack: {
      stroke: "#904b41",
      width: 3,
      opacity: 0.9,
      dasharray: null,
      curved: true,
      closed: false,
    },
    retreat: {
      stroke: "#83553b",
      width: 2.5,
      opacity: 0.82,
      dasharray: "8 4",
      terminal: "retreat",
      curved: true,
      closed: false,
    },
    supply: {
      stroke: "#526852",
      width: 2.5,
      opacity: 0.8,
      dasharray: "2 4",
      terminal: "supply",
      curved: true,
      closed: false,
    },
    naval: {
      stroke: "#3c6376",
      width: 2.5,
      opacity: 0.82,
      dasharray: "12 4 2 4",
      terminal: "naval",
      curved: true,
      closed: false,
    },
    encirclement: {
      stroke: "#62536c",
      width: 2.5,
      opacity: 0.76,
      dasharray: null,
      curved: true,
      closed: true,
    },
    rally: {
      stroke: "#345e55", width: 2, opacity: 1, dasharray: null,
      curved: false, closed: false,
    },
    theater: {
      stroke: "#616654",
      width: 2.5,
      opacity: 0.74,
      dasharray: "14 4 2 4",
      curved: false,
      closed: true,
    },
  };
  return presets[kind] || presets.attack;
}

export function getOperationalLinePreset(kind) {
  const presets = {
    frontline: {
      stroke: "#3d5353",
      width: 3,
      opacity: 0.96,
      dasharray: null,
      curved: true,
      closed: false,
    },
    offensive_line: {
      stroke: "#89613d",
      width: 2.5,
      opacity: 0.94,
      dasharray: null,
      curved: true,
      closed: false,
    },
    spearhead_line: {
      stroke: "#65777a",
      width: 2,
      opacity: 0.98,
      dasharray: null,
      curved: true,
      closed: false,
    },
    defensive_line: {
      stroke: "#67604b",
      width: 2.5,
      opacity: 0.94,
      dasharray: null,
      curved: true,
      closed: false,
    },
  };
  return presets[kind] || presets.frontline;
}

export function getOperationGraphicMinPoints(kind = DEFAULT_OPERATION_GRAPHIC_KIND) {
  if (kind === "rally") return 1;
  return kind === "encirclement" || kind === "theater" ? 3 : 2;
}

export function getOperationalLineMinPoints() {
  return 2;
}

export function normalizeOperationGraphicStylePreset(value, fallback = DEFAULT_OPERATION_GRAPHIC_KIND) {
  const normalized = String(value || "").trim().toLowerCase();
  if (OPERATION_GRAPHIC_STYLE_PRESETS.includes(normalized)) {
    return normalized;
  }
  return OPERATION_GRAPHIC_STYLE_PRESETS.includes(String(fallback || "").trim().toLowerCase())
    ? String(fallback || "").trim().toLowerCase()
    : DEFAULT_OPERATION_GRAPHIC_KIND;
}

export function normalizeOperationalLineStylePreset(value, fallback = DEFAULT_OPERATIONAL_LINE_KIND) {
  const normalized = String(value || "").trim().toLowerCase();
  if (OPERATIONAL_LINE_STYLE_PRESETS.includes(normalized)) {
    return normalized;
  }
  return OPERATIONAL_LINE_STYLE_PRESETS.includes(String(fallback || "").trim().toLowerCase())
    ? String(fallback || "").trim().toLowerCase()
    : DEFAULT_OPERATIONAL_LINE_KIND;
}

export function normalizeOperationGraphicStroke(value) {
  const candidate = String(value || "").trim();
  return /^#(?:[0-9a-f]{6})$/i.test(candidate) ? candidate.toLowerCase() : "";
}

export function normalizeOperationLabelSize(value) {
  const size = typeof value === "string" && value.trim() ? Number(value) : value;
  return Number.isFinite(size) ? Math.max(4, Math.min(64, size)) : 9;
}

export function normalizeOperationGraphicWidth(value) {
  return Math.max(0, Math.min(16, Number(value) || 0));
}

export function normalizeOperationGraphicOpacity(value) {
  // null / 空串表示未设置（Number 会把它们变成 0），只有显式的有限数才保留，包括合法的 0。
  const opacity = value === null || value === "" ? NaN : Number(value);
  return Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
}

export function getOperationGraphicEditorMidpoints(points = [], { closed = false } = {}) {
  const segments = [];
  const maxIndex = closed ? points.length : points.length - 1;
  for (let index = 0; index < maxIndex; index += 1) {
    const start = points[index];
    const end = points[(index + 1) % points.length];
    if (!Array.isArray(start) || !Array.isArray(end)) continue;
    const midpoint = getLineMidpointFromCoordinates([start, end]) || [...start];
    segments.push({
      id: `opg-midpoint-${index}`,
      insertIndex: index + 1,
      coord: midpoint,
    });
  }
  return segments;
}

export function getOperationGraphicLabelAnchor(projectedPoints = [], { closed = false, zoom = 1 } = {}) {
  if (!Array.isArray(projectedPoints) || projectedPoints.length === 0) {
    return null;
  }
  if (closed) {
    const [sumX, sumY] = projectedPoints.reduce(
      (acc, point) => [acc[0] + Number(point?.[0] || 0), acc[1] + Number(point?.[1] || 0)],
      [0, 0]
    );
    return [sumX / projectedPoints.length, sumY / projectedPoints.length];
  }
  if (projectedPoints.length === 1) {
    return projectedPoints[0];
  }
  const midIndex = Math.floor((projectedPoints.length - 1) / 2);
  const start = projectedPoints[midIndex];
  const end = projectedPoints[Math.min(projectedPoints.length - 1, midIndex + 1)];
  const anchorX = (Number(start?.[0] || 0) + Number(end?.[0] || 0)) / 2;
  const anchorY = (Number(start?.[1] || 0) + Number(end?.[1] || 0)) / 2;
  const dx = Number(end?.[0] || 0) - Number(start?.[0] || 0);
  const dy = Number(end?.[1] || 0) - Number(start?.[1] || 0);
  const length = Math.hypot(dx, dy) || 1;
  return [anchorX - (dy / length) * (9 / zoom), anchorY + (dx / length) * (9 / zoom)];
}
