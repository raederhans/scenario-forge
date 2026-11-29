export const DEFAULT_OPERATION_GRAPHIC_KIND = "attack";

export const DEFAULT_OPERATIONAL_LINE_KIND = "frontline";

export const OPERATION_GRAPHIC_STYLE_PRESETS = ["attack", "retreat", "supply", "naval", "encirclement", "theater"];

export const OPERATIONAL_LINE_STYLE_PRESETS = ["frontline", "offensive_line", "spearhead_line", "defensive_line"];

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
export function projectOperationGraphicSegments(points, projection, d3, { closed = false } = {}) {
  const coordinates = (Array.isArray(points) ? points : []).filter((point) =>
    Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
  if (!projection || coordinates.length < (closed ? 3 : 2)) return [];
  const projected = coordinates.map(projection).filter((point) =>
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
  d3.geoStream({ type: "LineString", coordinates: closed ? [...coordinates, coordinates[0]] : coordinates }, projection.stream(sink));
  const samePoint = (a, b) => a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  if (segments.length === 1 && projected.length === coordinates.length
    && samePoint(segments[0][0], projected[0])
    && samePoint(segments[0].at(-1), closed ? projected[0] : projected.at(-1))) return [projected];
  if (closed) {
    // A clipped ring must be rejoined along the projection boundary. Closing
    // individual LineString fragments loses the part across the starting vertex.
    // Editor rings have no winding contract; choose the local geographic region.
    const polygon = { type: "Polygon", coordinates: [[...coordinates, coordinates[0]]] };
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
    const frame = frameAt(curve, (curve.length - (count - 1) * spacing) / 2 + j * spacing, d3);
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
        shapes.push(ribbonPath(curve, start, total - head, breadth, i === curves.length - 1 ? head : 0, d3));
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
  return { path, ribbon, decoration: shapes.join(""), projectedPoints };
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
      stroke: "#7f1d1d",
      width: 3,
      opacity: 0.9,
      dasharray: null,
      markerEnd: null,
      curved: true,
      closed: false,
    },
    retreat: {
      stroke: "#9a3412",
      width: 2.5,
      opacity: 0.82,
      dasharray: "7 5",
      markerEnd: "url(#strategic-arrow-retreat)",
      curved: true,
      closed: false,
    },
    supply: {
      stroke: "#475569",
      width: 2.5,
      opacity: 0.8,
      dasharray: "4 4",
      markerEnd: "url(#strategic-arrow-supply)",
      curved: true,
      closed: false,
    },
    naval: {
      stroke: "#1e3a8a",
      width: 2.5,
      opacity: 0.82,
      dasharray: "8 5",
      markerEnd: "url(#strategic-arrow-naval)",
      curved: true,
      closed: false,
    },
    encirclement: {
      stroke: "#4c1d95",
      width: 2.5,
      opacity: 0.76,
      dasharray: null,
      markerEnd: null,
      curved: true,
      closed: true,
    },
    theater: {
      stroke: "#7c2d12",
      width: 2.5,
      opacity: 0.74,
      dasharray: "10 5",
      markerEnd: null,
      curved: true,
      closed: true,
    },
  };
  return presets[kind] || presets.attack;
}

export function getOperationalLinePreset(kind) {
  const presets = {
    frontline: {
      stroke: "#1f2937",
      width: 3,
      opacity: 0.96,
      dasharray: null,
      markerEnd: null,
      curved: true,
      closed: false,
    },
    offensive_line: {
      stroke: "#7f1d1d",
      width: 2.5,
      opacity: 0.94,
      dasharray: null,
      markerEnd: null,
      curved: true,
      closed: false,
    },
    spearhead_line: {
      stroke: "#991b1b",
      width: 2,
      opacity: 0.98,
      dasharray: null,
      markerEnd: null,
      curved: true,
      closed: false,
    },
    defensive_line: {
      stroke: "#593b28",
      width: 2.5,
      opacity: 0.94,
      dasharray: null,
      markerEnd: null,
      curved: true,
      closed: false,
    },
  };
  return presets[kind] || presets.frontline;
}

export function getOperationGraphicMinPoints(kind = DEFAULT_OPERATION_GRAPHIC_KIND) {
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
