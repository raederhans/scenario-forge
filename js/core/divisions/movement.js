import { normalizeAnchor } from "./model.js";

const radians = Math.PI / 180;
const earthRadiusKm = 6371;
const snapRadiusKm = 8;
const wrap = lon => Math.abs(lon) <= 180 ? lon : ((lon + 180) % 360 + 360) % 360 - 180;

export function snapNearby(state, nationTag, target, movingIds = [], exact = false) {
  const anchor = normalizeAnchor(target);
  if (!anchor?.featureId) return null;
  if (exact) return anchor;
  const moving = new Set(movingIds);
  const cos = Math.cos(anchor.lat * radians);
  let destination = anchor;
  let limit = Math.sin(snapRadiusKm / (2 * earthRadiusKm)) ** 2;
  for (const unit of state.divisions || []) {
    const candidate = unit.anchor;
    if (unit.nationTag !== nationTag || moving.has(unit.id) || candidate?.featureId !== anchor.featureId) continue;
    const north = Math.sin((candidate.lat - anchor.lat) * radians / 2) ** 2;
    const east = Math.sin(wrap(candidate.lon - anchor.lon) * radians / 2) ** 2;
    const distance = north + east * cos * Math.cos(candidate.lat * radians);
    if (distance < limit) {
      limit = distance;
      destination = candidate;
    }
  }
  return { ...destination };
}

// A plan is all-or-nothing. Preview and commit can share the same resolved
// positions, including the single snap applied to a translated formation.
export function planDivisionMove(state, ids, nationTag, target, { exact = false, mode = "gather", landAt, originId } = {}) {
  const invalid = () => ({ moves: new Map(), snapped: false, invalid: true });
  const wanted = new Set(ids);
  const units = (state.divisions || []).filter(unit => wanted.has(unit.id) && unit.nationTag === nationTag);
  if (!wanted.size || units.length !== wanted.size) return invalid();
  const point = normalizeAnchor(target);
  if (!point) return invalid();
  const featureId = landAt ? landAt([point.lon, point.lat]) : point.featureId;
  const anchor = snapNearby(state, nationTag, { ...point, featureId }, wanted, exact);
  if (!anchor) return invalid();
  const snapped = anchor.lon !== point.lon || anchor.lat !== point.lat;
  if (mode !== "translate") {
    return { moves: new Map(units.map(unit => [unit.id, anchor])), snapped, invalid: false };
  }

  const firstId = originId || wanted.values().next().value;
  const origin = units.find(unit => unit.id === firstId);
  if (!origin?.anchor || typeof landAt !== "function") return invalid();
  const dlon = wrap(anchor.lon - origin.anchor.lon);
  const dlat = anchor.lat - origin.anchor.lat;
  const moves = new Map();
  const destinations = new Map();
  if (!snapped) destinations.set([anchor.lon, anchor.lat].join("/"), anchor);
  for (const unit of units) {
    if (!unit.anchor) return invalid();
    const lon = unit.id === origin.id ? anchor.lon : wrap(unit.anchor.lon + dlon);
    const lat = unit.id === origin.id ? anchor.lat : unit.anchor.lat + dlat;
    if (Math.abs(lat) > 90) return invalid();
    const key = [lon, lat].join("/");
    if (!destinations.has(key)) destinations.set(key, normalizeAnchor({ lon, lat, featureId: landAt([lon, lat]) }));
    const destination = destinations.get(key);
    if (!destination?.featureId) return invalid();
    moves.set(unit.id, destination);
  }
  return { moves, snapped, invalid: false };
}
