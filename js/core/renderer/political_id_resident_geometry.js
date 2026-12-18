import { decodePackedRasterUpdates } from "./packed_geometry.js";

// One scene with an independent binary geometry budget. Required tile sources
// are pinned during admission; inactive sources leave in LRU order. Coordinates
// are never expanded to GeoJSON, and an oversized required set fails atomically.
export function createPoliticalIdResidentGeometry(maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError("Political geometry budget must be a nonnegative integer.");
  const entries = new Map();
  let namespace = null, bytes = 0;
  function clear() { namespace = null; entries.clear(); bytes = 0; }
  function sync({ geometryNamespace, updates, versions = [], requiredIds = [], deletedIds = [],
    deltaAcknowledgement = false, compactInactive = false }) {
    const sameScene = geometryNamespace === namespace;
    const versionMap = new Map(versions);
    // Stage just the changed IDs. Decode and validate every required feature
    // before mutating either residency or LRU order.
    const changes = new Map();
    for (const id of deletedIds) changes.set(id, null);
    for (const { id, feature } of decodePackedRasterUpdates(updates)) {
      changes.delete(id);
      changes.set(id, feature ? { feature, version: versionMap.get(id) } : null);
    }
    const required = new Set(requiredIds);
    let requiredBytes = 0;
    for (const id of required) {
      const entry = changes.has(id) ? changes.get(id) : sameScene && entries.get(id);
      if (!entry) throw new Error(`Political resident geometry missing: ${id}`);
      requiredBytes += entry.feature.weights.decoded;
    }
    if (requiredBytes > maxBytes) throw new RangeError("Political resident geometry exceeds worker budget.");

    if (!sameScene) clear();
    namespace = geometryNamespace;
    const removedIds = [];
    for (const [id, entry] of changes) {
      const previous = entries.get(id);
      if (previous) {
        bytes -= previous.feature.weights.decoded;
        entries.delete(id);
      }
      if (entry) {
        entries.set(id, entry);
        bytes += entry.feature.weights.decoded;
      } else if (previous) {
        removedIds.push(id);
      }
    }
    for (const id of required) {
      const entry = entries.get(id);
      entries.delete(id);
      entries.set(id, entry);
    }
    // The current tile stays pinned even when it exceeds the soft target.
    // The hard limit above is unchanged. Evict only older, inactive sources.
    const target = compactInactive ? Math.max(requiredBytes, Math.floor(maxBytes / 2)) : maxBytes;
    for (const [id, entry] of entries) {
      if (bytes <= target) break;
      if (required.has(id)) continue;
      entries.delete(id);
      bytes -= entry.feature.weights.decoded;
      removedIds.push(id);
    }
    // A new scene, legacy client or recovery after a lost acknowledgement
    // needs a complete index. Otherwise the sender already knows every upload.
    if (deltaAcknowledgement && sameScene) return { removedIds, residentGeometryBytes: bytes };
    return { resident: Array.from(entries, ([id, entry]) => [id, entry.version]), residentGeometryBytes: bytes };
  }
  function has(scene, id, version) {
    const entry = scene === namespace && entries.get(id);
    return !!entry && entry.version === version;
  }
  function get(scene, id, version) {
    const entry = scene === namespace ? entries.get(id) : null;
    if (!entry || entry.version !== version) throw new Error(`Political resident geometry missing or stale: ${id}`);
    entries.delete(id); entries.set(id, entry);
    return entry.feature;
  }
  return { sync, get, has, clear, getBytes: () => bytes };
}
