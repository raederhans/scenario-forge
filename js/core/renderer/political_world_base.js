import { yieldToBackground } from "../background_yield.js";

// A low-resolution copy of the whole political map that stays resident on the
// GPU. Views reaching past the sharp tiles and pass textures show it instead of
// the empty map surface. Pixels hold feature codes, so it always takes the
// colors of the live palette and never has to be repainted after an edit.
const PIXELS_PER_RADIAN = 512;
// Snapping to one global grid keeps the shared borders of neighbours identical,
// which per-ring simplification would not. Half a pixel at this resolution.
const GRID_PER_DEGREE = 16;
const SLICE_MS = 4;
// A still view does not need the base: it is built once loading and drawing calm down.
const QUIET_MS = 1500;
// The first codes are sea: one per depth tone, so that it has the colors of the
// real sea bed. Land without a feature comes next, then the feature codes from 1.
const OCEAN_CODE = 1;
const SEA_TONES = 256;
const CODE_OFFSET = OCEAN_CODE + SEA_TONES;

function fillRings(rings, code, { codes, width, height, originX, originY, rows }) {
  let first = height, last = -1;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      let x0 = ring[j] - originX, y0 = ring[j + 1] - originY, x1 = ring[i] - originX, y1 = ring[i + 1] - originY;
      if (y0 > y1) { [x0, x1] = [x1, x0]; [y0, y1] = [y1, y0]; }
      const top = Math.max(0, Math.ceil(y0 - 0.5)), bottom = Math.min(height, Math.ceil(y1 - 0.5));
      if (top >= bottom) continue;
      const slope = (x1 - x0) / (y1 - y0);
      for (let row = top; row < bottom; row++) rows[row].push(x0 + (row + 0.5 - y0) * slope);
      first = Math.min(first, top); last = Math.max(last, bottom - 1);
    }
  }
  for (let row = first; row <= last; row++) {
    const crossings = rows[row];
    crossings.sort((a, b) => a - b);
    for (let i = 1; i < crossings.length; i += 2) {
      const from = Math.max(0, Math.ceil(crossings[i - 1] - 0.5)), to = Math.min(width, Math.ceil(crossings[i] - 0.5));
      if (from < to) codes.fill(code, row * width + from, row * width + to);
    }
    crossings.length = 0;
  }
}

function projectRing(ring, project) {
  const points = [];
  let lastX = NaN, lastY = NaN;
  for (const position of ring) {
    const x = Math.round(position[0] * GRID_PER_DEGREE), y = Math.round(position[1] * GRID_PER_DEGREE);
    if (x === lastX && y === lastY) continue;
    lastX = x; lastY = y;
    const point = project([x / GRID_PER_DEGREE, y / GRID_PER_DEGREE]);
    points.push(point[0], point[1]);
  }
  return points;
}

/**
 * Paint entries (in draw order) into one grid of codes. `project` maps lon/lat
 * to raster pixels and must be a world projection centred on the meridian 0.
 * `readTones` returns the sea's depth tones on a longitude/latitude grid.
 */
export function* rasterizePoliticalWorldBase({ entries, project, readTones = null }) {
  const outline = [];
  for (let lat = -90; lat <= 90; lat++) outline.push(...project([180, lat]));
  for (let lat = 90; lat >= -90; lat--) outline.push(...project([-180, lat]));
  const right = Math.ceil(project([180, 0])[0]) + 1, bottom = Math.ceil(project([0, -90])[1]) + 1;
  const grid = { width: right * 2, height: bottom * 2, originX: -right, originY: -bottom };
  grid.codes = new Uint32Array(grid.width * grid.height);
  grid.rows = Array.from({ length: grid.height }, () => []);
  fillRings([outline], OCEAN_CODE, grid);
  for (const { feature, code } of entries) {
    const geometry = feature.geometry;
    const polygons = geometry?.type === "Polygon" ? [geometry.coordinates]
      : geometry?.type === "MultiPolygon" ? geometry.coordinates : [];
    for (const polygon of polygons) {
      fillRings(polygon.map(ring => projectRing(ring, project)), code + CODE_OFFSET, grid);
    }
    yield;
  }
  const { codes, width, height, originX, originY } = grid;
  if (readTones) {
    const tones = readTones();
    yield;
    for (let row = 0; row < height; row++) {
      // In this projection a parallel is one row and longitude is linear along it.
      const lat = project.invert([0, row + originY + 0.5])?.[1];
      if (!(Math.abs(lat) < 90)) continue;
      const toneRow = Math.floor((90 - lat) / 180 * tones.height) * tones.width;
      const step = tones.width / (2 * project([180, lat])[0]);
      for (let x = 0, i = row * width; x < width; x++, i++) {
        if (codes[i] !== OCEAN_CODE) continue;
        const column = Math.floor((x + originX + 0.5) * step + tones.width / 2);
        codes[i] += tones.data[toneRow + Math.max(0, Math.min(tones.width - 1, column))];
      }
      if (row % 32 === 31) yield;
    }
  }
  return { codes, width, height, originX, originY };
}

// Uploads are split so that no single task moves the whole grid. Each tile
// carries a one-pixel margin of its neighbours for seamless interpolation.
function splitIntoTiles({ codes, width, height, originX, originY }, size = 768) {
  const tiles = [];
  for (let top = 1; top < height - 1; top += size) {
    for (let left = 1; left < width - 1; left += size) {
      const coreWidth = Math.min(size, width - 1 - left), coreHeight = Math.min(size, height - 1 - top);
      const tile = { width: coreWidth + 2, height: coreHeight + 2, originX: originX + left - 1, originY: originY + top - 1,
        edgeIds: new Uint32Array(0), edgeWeights: new Float32Array(0) };
      tile.codes = new Uint32Array(tile.width * tile.height);
      for (let row = 0; row < tile.height; row++) {
        const start = (top - 1 + row) * width + left - 1;
        tile.codes.set(codes.subarray(start, start + tile.width), row * tile.width);
      }
      tile.coreRect = { minX: originX + left, minY: originY + top, maxX: originX + left + coreWidth, maxY: originY + top + coreHeight };
      tiles.push(tile);
    }
  }
  return tiles;
}

/** Order-independent identity of the painted features: colors and detail do not matter. */
function contentKeyOf({ sceneKey, entries, land }) {
  let sum = 0, mix = 0;
  for (const { id, code } of entries) {
    let hash = code;
    for (let i = 0; i < id.length; i++) hash = Math.imul(hash, 31) + id.charCodeAt(i) | 0;
    sum = sum + hash | 0; mix ^= Math.imul(hash, 0x9e3779b1);
  }
  return `${sceneKey}|${entries.length}|${sum}|${mix}|${!!land}`;
}

/**
 * getSource returns `{ sceneKey, entries, palette, paletteKey, land }` for the
 * scene on screen, or null while it is not known yet. `land` outlines the land
 * as features while the entries do not cover all of it. getGround returns the
 * plain `sea` and `land` colors and, where depth is drawn, the sea's `tones`
 * (see getToneSurface).
 */
export function createPoliticalWorldBaseOwner({
  getSource, getProjection, getGround, createGpu, onReady = () => {},
  createRasterProjection = () => globalThis.d3.geoEqualEarth().scale(PIXELS_PER_RADIAN).translate([0, 0]),
  yieldControl = yieldToBackground, now = () => performance.now(),
} = {}) {
  let base = null, job = null, disposed = false;
  let checkedEntries = null, checkedLand = false, checkedKey = "", failedKey = "", timer = null;
  const stats = { builds: 0, lastBuildMs: 0, maxSliceMs: 0, textureBytes: 0, error: "" };

  function releaseBase() {
    base?.gpu.dispose();
    base = null; stats.textureBytes = 0;
  }

  function identify(source) {
    if (source.entries !== checkedEntries || !!source.land !== checkedLand) {
      checkedEntries = source.entries; checkedLand = !!source.land;
      checkedKey = contentKeyOf(source);
    }
    return checkedKey;
  }

  function syncPalette(source) {
    const { sea, land, tones } = getGround(), colors = base.hasTones && tones?.colors;
    const key = `${source.paletteKey}|${sea}|${land}|${colors ? tones.colorKey : ""}`;
    if (base.paletteKey === key) return;
    const bytes = color => { const { r, g, b } = globalThis.d3.rgb(color); return [r, g, b, 255]; };
    const palette = new Uint8Array(source.palette.length + CODE_OFFSET * 4), seaBytes = bytes(sea);
    palette.set(source.palette, CODE_OFFSET * 4);
    for (let tone = 0; tone < SEA_TONES; tone++) {
      palette.set(colors ? colors.subarray(tone * 4, tone * 4 + 4) : seaBytes, (OCEAN_CODE + tone) * 4);
    }
    palette.set(bytes(land), CODE_OFFSET * 4);
    base.gpu.setPalette(palette, key);
    base.paletteKey = key;
  }

  async function build(source, contentKey, key, tones) {
    const controller = new AbortController(), task = { controller, key };
    job = task;
    const startedAt = now();
    let gpu = null;
    const pause = async () => { await yieldControl(); if (job !== task || disposed) controller.abort(); controller.signal.throwIfAborted(); };
    try {
      await pause();
      const readTones = tones?.key ? tones.read : null;
      const steps = rasterizePoliticalWorldBase({ entries: [...(source.land || []).map(feature => ({ feature, code: 0 })), ...source.entries], project: createRasterProjection(), readTones });
      let sliceStartedAt = now(), step;
      while (!(step = steps.next()).done) {
        if (now() - sliceStartedAt < SLICE_MS) continue;
        stats.maxSliceMs = Math.max(stats.maxSliceMs, now() - sliceStartedAt);
        await pause();
        sliceStartedAt = now();
      }
      await pause();
      const tiles = splitIntoTiles(step.value);
      gpu = createGpu();
      const prepared = await gpu.prepareFrame({ tiles, palette: new Uint8Array(4), signal: controller.signal, yieldTask: pause });
      if (!prepared) throw new Error("gpu-budget");
      prepared.commit({ palette: new Uint8Array(4), revision: "empty" });
      releaseBase();
      base = { gpu, key, contentKey, sceneKey: source.sceneKey, toneKey: readTones ? tones.key : "", hasTones: !!readTones, paletteKey: "" };
      syncPalette(source);
      gpu = null;
      stats.builds++; stats.lastBuildMs = now() - startedAt; stats.error = "";
      stats.textureBytes = base.gpu.getStats().gpuTextureBytes;
      onReady();
    } catch (error) {
      gpu?.dispose();
      if (error?.name !== "AbortError") { failedKey = key; stats.error = String(error?.message || error); }
    } finally {
      if (job === task) job = null;
    }
  }

  function rebuildIfNeeded(moving) {
    clearTimeout(timer); timer = null;
    const source = disposed ? null : getSource();
    // Features that are about to be replaced are only worth it under a moving view.
    if (!source || source.land && !moving || getProjection()?.rotate?.()[0]) return;
    // While depth data loads, the current sea stays.
    const { tones } = getGround(), toneKey = tones ? tones.key ?? base?.toneKey ?? "" : "";
    const contentKey = identify(source), key = `${contentKey}|${toneKey}`, current = base?.gpu.isAvailable() ? base.key : "";
    if (key === current || key === job?.key || key === failedKey) return;
    void build(source, contentKey, key, tones);
  }

  /** Called for every drawn frame; a moving view needs its base right away. */
  function update({ moving }) {
    if (moving) return rebuildIfNeeded(true);
    clearTimeout(timer);
    timer = setTimeout(rebuildIfNeeded, QUIET_MS, false);
  }

  /** A draw callback for this camera, or null while no base fits the scene. */
  function getLayer(transform, dpr) {
    const source = disposed || !base ? null : getSource();
    if (!source || base.sceneKey !== source.sceneKey || !base.gpu.isAvailable()) return null;
    const projection = getProjection(), [x, y] = projection.translate();
    const scale = transform.k * projection.scale() / PIXELS_PER_RADIAN * dpr;
    const matrix = { a: scale, d: scale, e: (transform.x + transform.k * x) * dpr, f: (transform.y + transform.k * y) * dpr };
    return ({ width, height, clips, viewport }) => {
      // Codes of another feature set mean other features: keep the last colors until the rebuild.
      if (identify(source) === base.contentKey) syncPalette(source);
      return base.gpu.drawLayer({ width, height, clips, viewport, transform: matrix });
    };
  }

  return Object.freeze({ update, getLayer, getStats: () => ({ ...stats, ready: !!base, pending: !!job }),
    dispose() { disposed = true; clearTimeout(timer); job?.controller.abort(); job = null; releaseBase(); checkedEntries = null; } });
}
