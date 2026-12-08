import { TRANSPORT_STROKES } from "../transport_scenario_profile.js";
export function getTransportLineLabelGridSize(labelDensity) {
  switch (String(labelDensity || "").trim().toLowerCase()) {
    case "dense":
      return 112;
    case "sparse":
      return 176;
    default:
      return 144;
  }
}

export function resolveTransportOverviewLineDash(dashPx, k) {
  if (!Array.isArray(dashPx) || !dashPx.length) return [];
  const safeZoom = Math.max(0.0001, Number(k || 1));
  return dashPx
    .map((value) => Math.max(0, Number(value) || 0) / safeZoom)
    .filter((value) => value > 0);
}

export function buildTransportOverviewLineStrokeSpecs({ family, lineClass, hubConnector, width, opacity, color }, { strategy, k }) {
  const inner = { strokeStyle: color, lineWidth: width / k, opacity,
    dash: resolveTransportOverviewLineDash(TRANSPORT_STROKES[family], k) };
  const railCasing = family === "rail" && strategy.scaleTier !== "world" && (lineClass === "mainline" || hubConnector);
  const roadCasing = family === "road" && lineClass === "motorway" && strategy.profile === "modern" && strategy.scaleTier === "local";
  if (!railCasing && !roadCasing) return [inner];
  const extraWidth = railCasing ? TRANSPORT_STROKES.railCasingWidth : TRANSPORT_STROKES.casingWidth;
  const casingOpacity = railCasing ? TRANSPORT_STROKES.railCasingOpacity : TRANSPORT_STROKES.casingOpacity;
  return [{ strokeStyle: TRANSPORT_STROKES.casing, lineWidth: (width + extraWidth) / k,
    opacity: Math.min(casingOpacity, opacity), dash: inner.dash }, inner];
}

export function projectTransportLineGeometry(geometry, projectPoint) {
  if (typeof projectPoint !== "function" || !geometry || typeof geometry !== "object") return [];
  const rawLines = geometry.type === "LineString"
    ? [geometry.coordinates || []]
    : geometry.type === "MultiLineString"
      ? (geometry.coordinates || [])
      : [];
  return rawLines
    .map((line) => (Array.isArray(line) ? line : [])
      .map((coord) => projectPoint(coord))
      .filter((point) => Array.isArray(point) && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1])))
    .filter((line) => line.length >= 2);
}

export function measureProjectedLineSetLength(lines) {
  let total = 0;
  (Array.isArray(lines) ? lines : []).forEach((line) => {
    for (let index = 1; index < line.length; index += 1) {
      const previous = line[index - 1];
      const current = line[index];
      total += Math.hypot(
        Number(current?.[0] || 0) - Number(previous?.[0] || 0),
        Number(current?.[1] || 0) - Number(previous?.[1] || 0),
      );
    }
  });
  return total;
}

export function getTransportLineFeatureLabelAnchor(
  feature,
  {
    getLineMidpointFromCoordinates,
    getMultiLineLabelAnchor,
  } = {},
) {
  const geometry = feature?.geometry;
  if (!geometry || typeof geometry !== "object") return null;
  if (geometry.type === "LineString") {
    return typeof getLineMidpointFromCoordinates === "function"
      ? getLineMidpointFromCoordinates(Array.isArray(geometry.coordinates) ? geometry.coordinates : [])
      : null;
  }
  return typeof getMultiLineLabelAnchor === "function"
    ? getMultiLineLabelAnchor(geometry, "midpoint")
    : null;
}

export function getTransportOverviewRailLabelText(properties = {}, mode = "name") {
  const name = String(properties.name || "").trim();
  const normalized = String(mode || "").trim().toLowerCase();
  if (normalized === "ref") return name;
  return name;
}

export function getTransportOverviewRoadLabelText(properties = {}, mode = "ref") {
  const ref = String(properties.ref || properties.route_ref || "").trim();
  const name = String(properties.name || properties.road_name || "").trim();
  const normalized = String(mode || "").trim().toLowerCase();
  if (normalized === "name") return name || ref;
  if (normalized === "both") return ref && name ? `${ref} · ${name}` : (ref || name);
  return ref || name;
}

export function getRoadLabelClassPriority(roadClass) {
  switch (String(roadClass || "").trim().toLowerCase()) {
    case "motorway":
      return 4;
    case "trunk":
      return 3;
    case "primary":
      return 2;
    default:
      return 1;
  }
}

export function getRoadLabelClassFromPriority(priority) {
  if (priority >= 4) return "motorway";
  if (priority >= 3) return "trunk";
  if (priority >= 2) return "primary";
  return "secondary";
}

export function resolveTransportRoadLabelClassAndPriority(properties = {}) {
  const explicitRoadClass = String(properties.class || properties.road_class || properties.highway || "").trim().toLowerCase();
  if (explicitRoadClass) {
    return {
      roadClass: explicitRoadClass,
      priority: getRoadLabelClassPriority(explicitRoadClass),
    };
  }
  const rawPriority = Number(properties.priority ?? properties.label_priority ?? properties.rank);
  const priority = Number.isFinite(rawPriority)
    ? Math.max(1, Math.min(4, Math.round(rawPriority)))
    : 1;
  return {
    roadClass: getRoadLabelClassFromPriority(priority),
    priority,
  };
}
