const DEFAULT_TILE_SIZE = 512;
const DEFAULT_MAX_PIXELS = 12 * 1024 * 1024;
const RASTER_BOUNDS_PADDING = 4;
export const RASTER_BUDGET_BASE_PIXELS = 4_000_000;
export const RASTER_BUDGET_MAX_PIXELS = 3840 * 2160;

export function scaleRasterViewportBudget(base, width, height) {
  return Math.floor(base * Math.max(1, Math.min(width * height, RASTER_BUDGET_MAX_PIXELS) / RASTER_BUDGET_BASE_PIXELS));
}

const finite = (value) => Number.isFinite(value);

function validPositive(value) {
  return finite(value) && value > 0;
}

function getDensity(physicalScale) {
  const rawLevel = Math.log2(physicalScale) * 4;
  // Keep exact octave boundaries stable in the face of floating point noise.
  const nearest = Math.round(rawLevel);
  const level = Math.abs(rawLevel - nearest) <= 1e-10 ? nearest : Math.ceil(rawLevel);
  return { level, density: 2 ** (level / 4) };
}

/** Plan a complete, gap-free tile rectangle for a viewport in physical pixels. */
export function planPoliticalIdRasterView({
  transform,
  dpr,
  width,
  height,
  offsetX = 0,
  offsetY = 0,
  tileSize = DEFAULT_TILE_SIZE,
  maxPixels = scaleRasterViewportBudget(DEFAULT_MAX_PIXELS, width, height),
} = {}) {
  const x = Number(transform?.x), y = Number(transform?.y), k = Number(transform?.k);
  if (![x, y, k, dpr, width, height, offsetX, offsetY, tileSize, maxPixels].every(finite)
    || !validPositive(k) || !validPositive(dpr) || !validPositive(width) || !validPositive(height)
    || !Number.isInteger(width) || !Number.isInteger(height) || !validPositive(tileSize)
    || !Number.isInteger(tileSize) || !validPositive(maxPixels)) return null;

  const physicalScale = k * dpr;
  if (!validPositive(physicalScale) || !finite(Math.log2(physicalScale))) return null;
  let { level, density } = getDensity(physicalScale);
  const requestedLevel = level;
  if (!validPositive(density)) return null;
  for (;;) {
    const scale = physicalScale / density;
    const translateX = (x + offsetX) * dpr;
    const translateY = (y + offsetY) * dpr;
    // Include one output pixel around the visible bounds before snapping to tile
    // boundaries. The adjacent edge tiles provide the required small guard band.
    const minWorldX = (-translateX - 1) / scale;
    const minWorldY = (-translateY - 1) / scale;
    const maxWorldX = (width - translateX + 1) / scale;
    const maxWorldY = (height - translateY + 1) / scale;
    const gridX0 = Math.floor(minWorldX / tileSize);
    const gridY0 = Math.floor(minWorldY / tileSize);
    const gridX1 = Math.ceil(maxWorldX / tileSize);
    const gridY1 = Math.ceil(maxWorldY / tileSize);
    const columns = gridX1 - gridX0;
    const rows = gridY1 - gridY0;
    const rasterWidth = columns * tileSize;
    const rasterHeight = rows * tileSize;
    const pixelCount = rasterWidth * rasterHeight;
    if (![gridX0, gridY0, gridX1, gridY1, rasterWidth, rasterHeight, pixelCount].every(Number.isSafeInteger)
      || columns <= 0 || rows <= 0) return null;
    if (pixelCount > maxPixels) {
      if (width * height <= RASTER_BUDGET_MAX_PIXELS || maxPixels < 4 * tileSize * tileSize) return null;
      level -= 1;
      density = 2 ** (level / 4);
      continue;
    }

    const originX = gridX0 * tileSize;
    const originY = gridY0 * tileSize;
    const tiles = [];
    for (let gy = gridY0; gy < gridY1; gy += 1) {
      for (let gx = gridX0; gx < gridX1; gx += 1) {
        const tileOriginX = gx * tileSize;
        const tileOriginY = gy * tileSize;
        tiles.push({
          key: `${level}:${dpr}:${gx}:${gy}`,
          originX: tileOriginX,
          originY: tileOriginY,
          width: tileSize,
          height: tileSize,
          density,
          level,
        });
      }
    }
    return {
      density,
      level,
      maxPixels,
      downgraded: level < requestedLevel,
      scale,
      originX,
      originY,
      width: rasterWidth,
      height: rasterHeight,
      outputX: originX * scale + translateX,
      outputY: originY * scale + translateY,
      outputWidth: rasterWidth * scale,
      outputHeight: rasterHeight * scale,
      tiles,
    };
  }
}

function intersects(left, right) {
  return left.maxX >= right.minX && left.minX <= right.maxX
    && left.maxY >= right.minY && left.minY <= right.maxY;
}

function validBounds(bounds) {
  return !!bounds && [bounds.minX, bounds.minY, bounds.maxX, bounds.maxY].every(finite)
    && bounds.minX <= bounds.maxX && bounds.minY <= bounds.maxY;
}

function byteLengthOf(tile) {
  const arrays = [tile?.codes, tile?.edgeIds, tile?.edgeWeights];
  if (!arrays.every((array) => ArrayBuffer.isView(array) && Number.isSafeInteger(array.byteLength))) return null;
  return arrays.reduce((total, array) => total + array.byteLength, 0);
}

function planCodeCompression(codes) {
  if (!(codes instanceof Uint32Array) || codes.length < 2) return null;
  let runs = 1;
  for (let index = 1; index < codes.length; index += 1) {
    if (codes[index] !== codes[index - 1]) runs += 1;
    // Even a perfect suffix cannot make this RLE smaller than the raw array.
    if (runs * 8 >= codes.byteLength && runs > 1) return null;
  }
  return runs === 1 ? { kind: "constant", value: codes[0], bytes: 4 }
    : { kind: "rle", runs, bytes: runs * 8 };
}

function compressCodes(codes, plan) {
  if (plan.kind === "constant") return plan;
  const pairs = new Uint32Array(plan.runs * 2);
  let at = 0, start = 0;
  for (let index = 1; index <= codes.length; index += 1) {
    if (index !== codes.length && codes[index] === codes[start]) continue;
    pairs[at++] = codes[start];
    pairs[at++] = index - start;
    start = index;
  }
  return { kind: "rle", pairs, bytes: pairs.byteLength };
}

function decompressCodes(packed, length) {
  const codes = new Uint32Array(length);
  if (packed.kind === "constant") codes.fill(packed.value);
  else {
    let offset = 0;
    for (let at = 0; at < packed.pairs.length; at += 2) {
      const end = offset + packed.pairs[at + 1];
      codes.fill(packed.pairs[at], offset, end);
      offset = end;
    }
  }
  return codes;
}

/** A strict byte-bounded LRU of CPU tile payloads. */
export function createPoliticalIdRasterCache({ maxBytes = 48 * 1024 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError("maxBytes must be a non-negative safe integer.");
  }
  const baseMaxBytes = maxBytes;
  const cache = new Map();
  const payloads = new WeakMap();
  const listeners = new Set(), deferredCompression = new Set();
  let compressionTask = null;
  let compressionAttempts = 0, compressedPayloads = 0, deferredCompressions = 0;
  let cpuBytes = 0;
  let evictions = 0;
  let transientBytes = 0, peakTransientBytes = 0, peakCpuBytes = 0;

  function chargeTransient(bytes) {
    transientBytes += bytes;
    peakTransientBytes = Math.max(peakTransientBytes, transientBytes);
    peakCpuBytes = Math.max(peakCpuBytes, cpuBytes + transientBytes);
    return () => { transientBytes -= bytes; };
  }

  // Upload scratch lives for one task. It counts against later admissions, but it
  // never evicts: the tiles in the cache are the ones being uploaded, and losing
  // one mid-preparation leaves its frame unpublished until the view changes.
  function reserveTransient(bytes) {
    return chargeTransient(bytes);
  }

  function remove(key, evicted = false) {
    const entry = cache.get(key);
    if (!entry) return false;
    cache.delete(key);
    cpuBytes -= entry.bytes;
    entry.payload?.keys.delete(key);
    if (entry.payload && !entry.payload.keys.size) deferredCompression.delete(entry.payload);
    for (const listener of listeners) listener(key);
    if (evicted) evictions += 1;
    return true;
  }

  function get(key) {
    if (!cache.has(key)) return undefined;
    const entry = cache.get(key);
    cache.delete(key);
    cache.set(key, entry);
    return entry.tile;
  }

  function peek(key) {
    return cache.get(key)?.tile;
  }

  function resizePayload(payload, codeBytes) {
    for (const key of payload.keys) {
      const entry = cache.get(key);
      const bytes = payload.edgeBytes + codeBytes;
      cpuBytes += bytes - entry.bytes;
      entry.bytes = bytes;
    }
  }

  function compact(payload) {
    if (!payload?.codes || !payload.compressible) return false;
    // A failed reservation can recur on every insertion and LRU eviction.
    // Remember only the space needed to retry, never an encoding plan: a
    // caller can still hold the original typed array and change its codes.
    const available = maxBytes - Math.max(payload.rawBytes, cpuBytes + transientBytes);
    if (available < payload.retryBytes) return false;
    compressionAttempts++;
    const plan = planCodeCompression(payload.codes);
    if (!plan) { payload.compressible = false; return false; }
    if (plan.bytes > available) {
      payload.retryBytes = plan.bytes;
      return false;
    }
    const release = chargeTransient(plan.bytes);
    const packed = compressCodes(payload.codes, plan);
    payload.codes = null;
    payload.packed = packed;
    resizePayload(payload, packed.bytes);
    release();
    compressedPayloads++;
    return true;
  }

  function scheduleCompression() {
    if (compressionTask || !deferredCompression.size) return;
    const task = { idle: typeof globalThis.requestIdleCallback === "function", id: null };
    compressionTask = task;
    const run = () => {
      compressionTask = null;
      const payload = deferredCompression.values().next().value;
      deferredCompression.delete(payload);
      if (payload?.keys.size) { compact(payload); deferredCompressions++; }
      scheduleCompression();
    };
    task.id = task.idle ? globalThis.requestIdleCallback(run) : setTimeout(run, 0);
  }

  function makeRoom(additionalBytes, protectedPayload = null, materializing = false, compressionBudget = Infinity) {
    // Every alias has its own conservative byte charge. Recompute the decode
    // reservation after eviction, since removing an alias also reduces it.
    const reservation = () => additionalBytes * (materializing ? protectedPayload.keys.size : 1);
    while (cpuBytes + transientBytes + reservation() > maxBytes) {
      const visited = new Set();
      for (const entry of cache.values()) {
        if ((protectedPayload && entry.payload === protectedPayload) || visited.has(entry.payload)) continue;
        visited.add(entry.payload);
        if (entry.payload?.codes && entry.payload.compressible) {
          if (compressionBudget > 0) { compressionBudget--; compact(entry.payload); }
          else deferredCompression.add(entry.payload);
        }
        if (cpuBytes + transientBytes + reservation() <= maxBytes) return true;
      }
      // Incompressible coverage still uses the original LRU eviction policy.
      let oldest;
      for (const entry of cache) {
        if (entry[1].payload !== protectedPayload || !materializing || protectedPayload.keys.size > 1) {
          oldest = entry; break;
        }
      }
      if (!oldest) return false;
      remove(oldest[0], true);
    }
    return true;
  }

  function materialize(payload) {
    // A read hands out writable storage. Re-evaluate its compressibility on
    // the next attempt, even when the previous contents did not fit.
    payload.retryBytes = 4;
    if (payload.codes) return payload.codes;
    const packed = payload.packed;
    // A tile object held by the caller can outlive LRU residency, just as it
    // could before compression. It is no longer owned/accounted by this cache.
    if (payload.keys.size && !makeRoom(payload.codeBytes, payload, true)) {
      throw new RangeError("Political ID raster decode exceeds the CPU byte budget.");
    }
    const release = chargeTransient(payload.keys.size ? payload.codeBytes * payload.keys.size : 0);
    payload.codes = decompressCodes(packed, payload.length);
    payload.packed = null;
    resizePayload(payload, payload.codeBytes);
    release();
    return payload.codes;
  }

  function getPayload(tile, bytes) {
    const existing = payloads.get(tile);
    if (existing) return existing;
    const property = Object.getOwnPropertyDescriptor(tile, "codes");
    if (!(property?.value instanceof Uint32Array) || !property.configurable || !property.writable) return null;
    const payload = { codes: property.value, packed: null, length: property.value.length,
      codeBytes: property.value.byteLength, edgeBytes: bytes - property.value.byteLength,
      rawBytes: bytes, compressible: true, retryBytes: 4, keys: new Set() };
    // Keep the original tile object, including all WeakMap/GPU identity and
    // metadata. Existence probes and entries() do not touch this lazy property.
    Object.defineProperty(tile, "codes", { configurable: true, enumerable: property.enumerable,
      get: () => materialize(payload) });
    payloads.set(tile, payload);
    return payload;
  }

  function set(key, tile, descriptor, { compressionBudget = Infinity } = {}) {
    const normalizedKey = String(key ?? "");
    const known = tile && payloads.get(tile);
    const rawBytes = known?.rawBytes ?? byteLengthOf(tile);
    const bytes = known ? known.edgeBytes + (known.codes ? known.codeBytes : known.packed.bytes) : rawBytes;
    if (!normalizedKey || bytes === null || !descriptor
      || ![descriptor.originX, descriptor.originY, descriptor.width, descriptor.height, descriptor.density].every(finite)
      || descriptor.width <= 0 || descriptor.height <= 0 || descriptor.density <= 0) return false;
    remove(normalizedKey);
    // Oversized entries are never retained, even transiently in the LRU.
    if (rawBytes > maxBytes) return false;
    const payload = getPayload(tile, rawBytes);
    const fits = makeRoom(bytes, payload, false, compressionBudget);
    scheduleCompression();
    if (!fits) return false;
    cache.set(normalizedKey, { tile, descriptor: { ...descriptor }, bytes, payload });
    payload?.keys.add(normalizedKey);
    cpuBytes += bytes;
    for (const listener of listeners) listener(normalizedKey);
    return cache.has(normalizedKey);
  }

  function invalidate(dirtyBounds) {
    if (!Array.isArray(dirtyBounds) || dirtyBounds.length === 0) return [];
    const changes = dirtyBounds.map((change) => ({
      oldBounds: change?.oldBounds ?? null,
      newBounds: change?.newBounds ?? null,
      previousCoverageUnknown: change?.previousCoverageUnknown === true,
    }));
    const unknown = changes.some(({ oldBounds, newBounds }) =>
      (!oldBounds && !newBounds) || (oldBounds && !validBounds(oldBounds)) || (newBounds && !validBounds(newBounds)));
    const clearAll = unknown || changes.some((change) => change.previousCoverageUnknown);
    const removed = [];
    for (const [key, entry] of cache) {
      const { descriptor } = entry;
      const padding = (RASTER_BOUNDS_PADDING + (descriptor.storageRect ? 1 : 0)) / descriptor.density;
      const tileBounds = {
        minX: descriptor.originX / descriptor.density - padding,
        minY: descriptor.originY / descriptor.density - padding,
        maxX: (descriptor.originX + descriptor.width) / descriptor.density + padding,
        maxY: (descriptor.originY + descriptor.height) / descriptor.density + padding,
      };
      if (clearAll || changes.some(({ oldBounds, newBounds }) =>
        (oldBounds && intersects(tileBounds, oldBounds)) || (newBounds && intersects(tileBounds, newBounds)))) {
        removed.push(key);
      }
    }
    for (const key of removed) remove(key);
    return removed;
  }

  function clear() {
    if (compressionTask) {
      if (compressionTask.idle) globalThis.cancelIdleCallback(compressionTask.id);
      else clearTimeout(compressionTask.id);
      compressionTask = null;
    }
    deferredCompression.clear();
    const keys = [...cache.keys()];
    for (const entry of cache.values()) entry.payload?.keys.clear();
    cache.clear();
    cpuBytes = 0;
    for (const key of keys) for (const listener of listeners) listener(key);
  }

  function getStats() {
    return { cpuBytes: cpuBytes + transientBytes, tileCount: cache.size, evictions };
  }

  function entries() {
    return [...cache.entries()].map(([key, entry]) => [key, entry.tile]);
  }

  function setViewport(width, height) {
    const next = scaleRasterViewportBudget(baseMaxBytes, width, height);
    if (next === maxBytes) return;
    maxBytes = next;
    makeRoom(0);
  }

  return Object.freeze({ get maxBytes() { return maxBytes; }, setViewport, get, peek, set, invalidate, clear, getStats, entries,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    getCompressionStats: () => ({ compressionAttempts, compressedPayloads, deferredCompressions, pending: deferredCompression.size }),
    reserveTransient, getTransientStats: () => ({ transientBytes, peakTransientBytes, peakCpuBytes }) });
}
