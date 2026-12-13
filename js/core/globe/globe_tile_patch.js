const COLS = 18, ROWS = 9;
const wrap = x => (x % COLS + COLS) % COLS;

// Choose a new window at the nearest tile intersection (10° minimum margin).
// Keep the old one out to 8° so a small camera oscillation cannot swap it back.
function covers(window, x, y) {
  if (!window) return false;
  const dx = wrap(x - window.left);
  return dx >= .4 && dx <= 1.6 && (window.top === 0 || y >= window.top + .4)
    && (window.top === ROWS - 2 || y <= window.top + 1.6);
}

// Shared 2×2 window for single-channel grids on the 20° geographic lattice.
export function createGlobeTilePatch(gl, onChange, { tile, unit, minZoom, tileUrl, rasterize, resize }) {
  const size = 2 * tile;
  const supported = gl.getParameter(gl.MAX_TEXTURE_SIZE) >= size;
  // Keep only compressed sources for adjacent windows. Decoded bitmaps are
  // transient and never live for the lifetime of the terrain view.
  const cache = new Map();
  let current, pending, disposed = false;

  async function decode(x, y, signal) {
    if (rasterize) return rasterize(wrap(x), y, tile, signal);
    const key = y + "-" + wrap(x) + ".webp";
    let blob = cache.get(key);
    if (!blob) {
      const response = await fetch(tileUrl(key), { signal });
      if (!response.ok) return null;
      blob = await response.blob();
    }
    if (signal.aborted) return null;
    const bitmap = await createImageBitmap(blob, {
      colorSpaceConversion: "none", premultiplyAlpha: "none",
      ...(resize && { resizeWidth: tile, resizeHeight: tile, resizeQuality: "high" }),
    });
    if (signal.aborted || bitmap.width !== tile || bitmap.height !== tile) {
      bitmap.close();
      return null;
    }
    cache.delete(key);
    cache.set(key, blob);
    if (cache.size > 8) cache.delete(cache.keys().next().value);
    return bitmap;
  }

  function upload(job, images) {
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    const next = gl.createTexture();
    if (!next) return false;
    try {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, next);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(size)), gl.R8, size, size);
      images.forEach((bitmap, i) => {
        const x = (i % 2) * tile, y = (i >> 1) * tile;
        if (rasterize) gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, tile, tile, gl.RED, gl.UNSIGNED_BYTE, bitmap);
        else gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RED, gl.UNSIGNED_BYTE, bitmap);
      });
      gl.generateMipmap(gl.TEXTURE_2D);
      if (gl.getError() !== gl.NO_ERROR) return false;
      if (current) gl.deleteTexture(current.texture);
      const { left, top } = job;
      current = { left, top, texture: next, rect: [left / COLS, top / ROWS, 2 / COLS, 2 / ROWS] };
      return true;
    } finally {
      if (current?.texture !== next) {
        gl.bindTexture(gl.TEXTURE_2D, current?.texture ?? null);
        gl.deleteTexture(next);
      }
      gl.activeTexture(active);
    }
  }

  async function load(job) {
    const { left, top, controller } = job;
    const tiles = await Promise.allSettled([0, 1, 2, 3].map(i =>
      decode(left + i % 2, top + (i >> 1), controller.signal)));
    const images = tiles.map(tile => tile.value);
    let published = false;
    try {
      if (job !== pending || gl.isContextLost()) return;
      if (images.every(Boolean)) published = upload(job, images);
    } catch {
      // Keep the previous patch or global map if allocation fails.
    } finally {
      for (const bitmap of images) bitmap?.close?.();
    }
    if (published) {
      pending = null;
      onChange();
    } else {
      // A failed tile should not be requested on every frame of an orbit.
      job.retryAfter = performance.now() + 10_000;
    }
  }

  function cancel() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.controller.abort();
    pending = null;
  }

  function release() {
    cancel();
    if (!current) return;
    gl.deleteTexture(current.texture);
    current = null;
    if (!disposed) onChange();
  }

  function update(lon, lat, zoom) {
    if (disposed || !supported || gl.isContextLost()) return;
    if (!(zoom >= minZoom) || !Number.isFinite(lon) || !Number.isFinite(lat)) return release();
    const x = (lon + 180) / 20, y = (90 - lat) / 20;
    if (!current?.stale && covers(current, x, y)) return cancel();
    if (covers(pending, x, y) && (!pending.retryAfter || performance.now() < pending.retryAfter)) return;
    cancel();
    const job = pending = {
      left: wrap(Math.round(x) - 1), top: Math.max(0, Math.min(ROWS - 2, Math.round(y) - 1)),
      controller: new AbortController(),
    };
    job.timer = setTimeout(() => load(job), 140);
  }

  return {
    update,
    invalidate() {
      cancel();
      if (current) current.stale = true;
    },
    get bytes() { return current ? Math.ceil(size * size * 4 / 3) : 0; },
    get rect() { return current?.rect ?? null; },
    dispose() {
      disposed = true;
      release();
      cache.clear();
    },
  };
}
