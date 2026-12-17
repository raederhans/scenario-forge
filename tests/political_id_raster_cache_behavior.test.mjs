import test from "node:test";
import assert from "node:assert/strict";
import {
  createPoliticalIdRasterCache,
  planPoliticalIdRasterView,
} from "../js/core/renderer/political_id_raster_cache.js";

const makeTile = (bytes = 4) => ({
  codes: new Uint32Array(bytes / 4),
  edgeIds: new Uint32Array(0),
  edgeWeights: new Float32Array(0),
});

test("view planner handles negative coordinates and keeps nearby zooms in a stable density level", () => {
  const first = planPoliticalIdRasterView({
    transform: { x: 93.25, y: -18.5, k: 1 }, dpr: 1.5, width: 700, height: 500,
    tileSize: 64,
  });
  const nearby = planPoliticalIdRasterView({
    transform: { x: 93.25, y: -18.5, k: 1.01 }, dpr: 1.5, width: 700, height: 500,
    tileSize: 64,
  });
  assert.ok(first);
  assert.ok(nearby);
  assert.ok(first.originX < 0);
  assert.equal(nearby.level, first.level);
  assert.equal(nearby.tiles[0].key.split(":").slice(1).join(":"), first.tiles[0].key.split(":").slice(1).join(":"));
  assert.equal(first.outputX, first.originX * first.scale + 93.25 * 1.5);
  assert.equal(first.outputY, first.originY * first.scale + (-18.5) * 1.5);
  assert.ok(first.tiles.every((tile) => tile.width === 64 && tile.height === 64));
});

test("dirty invalidation removes tiles intersecting either old or new moved bounds", () => {
  const cache = createPoliticalIdRasterCache({ maxBytes: 64 });
  const tile = makeTile(4);
  cache.set("old", tile, { originX: 0, originY: 0, width: 32, height: 32, density: 1 });
  cache.set("new", tile, { originX: 96, originY: 0, width: 32, height: 32, density: 1 });
  cache.set("other", tile, { originX: 48, originY: 48, width: 32, height: 32, density: 1 });
  const removed = cache.invalidate([{
    oldBounds: { minX: 2, minY: 2, maxX: 4, maxY: 4 },
    newBounds: { minX: 100, minY: 2, maxX: 104, maxY: 4 },
  }]);
  assert.deepEqual(new Set(removed), new Set(["old", "new"]));
  assert.ok(cache.peek("other"));
});

const descriptor = { originX: 0, originY: 0, width: 8, height: 8, density: 1 };
const filledTile = (value, length = 64) => ({ ...makeTile(length * 4), codes: new Uint32Array(length).fill(value) });

test("RLE round trips unsigned codes and preserves exact edge arrays and float bits", () => {
  const cache = createPoliticalIdRasterCache({ maxBytes: 400 });
  const values = [0, 1, 0x80000000, 0xffffffff];
  const expected = Uint32Array.from({ length: 64 }, (_, index) => values[Math.floor(index / 16)]);
  const edgeIds = Uint32Array.of(1, 0xffffffff, 7);
  const edgeWeights = new Float32Array(Uint32Array.of(0x80000000, 0x3e800000, 0x7fc01234).buffer);
  const tile = { codes: expected.slice(), edgeIds, edgeWeights };
  cache.set("rle", tile, descriptor);
  cache.set("constant", filledTile(9), descriptor);
  assert.deepEqual(cache.get("rle").codes, expected);
  assert.equal(tile.edgeIds, edgeIds);
  assert.equal(tile.edgeWeights, edgeWeights);
  assert.deepEqual(new Uint32Array(tile.edgeWeights.buffer), Uint32Array.of(0x80000000, 0x3e800000, 0x7fc01234));
});

test("repeated LRU pressure does not repeatedly scan tiles whose encoding cannot fit", () => {
  const cache = createPoliticalIdRasterCache({ maxBytes: 192 * 1024 });
  const layout = { ...descriptor, width: 34, height: 34 };
  const count = 350;
  for (let index = 0; index < count; index++) {
    const tile = filledTile(0, layout.width * layout.height);
    if (index % 3 === 0) {
      for (let j = 0; j < tile.codes.length; j += 21) tile.codes[j] = 1;
    }
    assert.equal(cache.set(String(index), tile, layout), true);
    assert.ok(cache.getStats().cpuBytes <= cache.maxBytes);
  }
  const { compressionAttempts, compressedPayloads } = cache.getCompressionStats();
  assert.ok(compressedPayloads > 0);
  assert.ok(compressionAttempts <= count * 2, "scan at most once to size and once to encode each tile");
  assert.ok(cache.getStats().evictions > 0);
  const { tileCount, evictions } = cache.getStats();
  assert.deepEqual(cache.entries().map(([key]) => key),
    Array.from({ length: tileCount }, (_, i) => String(evictions + i)));
  assert.ok(cache.getTransientStats().peakCpuBytes <= cache.maxBytes);
});

test("compression retries respect writable arrays and never encode using a stale run count", () => {
  const cache = createPoliticalIdRasterCache({ maxBytes: 516 });
  const first = filledTile(1, 62);
  for (let i = 0; i < first.codes.length; i += 2) first.codes[i] = 2;
  const target = filledTile(3);
  const held = target.codes;
  held.fill(4, 32);
  cache.set("first", first, descriptor);
  cache.set("target", target, descriptor);
  // The 16-byte RLE for target cannot fit in the 12 bytes remaining.
  cache.set("next", filledTile(5, 32), descriptor);
  assert.equal(cache.peek("first"), undefined);
  held.fill(6, 48);
  const expected = held.slice();
  cache.set("last", filledTile(7), descriptor);
  assert.equal(cache.getCompressionStats().compressedPayloads, 1);
  assert.deepEqual(cache.get("target").codes, expected);
  assert.ok(cache.getStats().cpuBytes <= cache.maxBytes);
});

test("reading an uncompressed tile allows a smaller encoding after an in-place edit", () => {
  const cache = createPoliticalIdRasterCache({ maxBytes: 284 });
  const first = filledTile(1, 4);
  first.codes[1] = 0;
  const target = filledTile(3);
  target.codes.fill(4, 32);
  cache.set("first", first, descriptor);
  cache.set("target", target, descriptor);
  cache.set("next", filledTile(5, 4), descriptor);
  cache.peek("target").codes.fill(9);
  cache.set("last", filledTile(7, 32), descriptor);
  assert.equal(cache.peek("target"), target);
  assert.deepEqual(target.codes, new Uint32Array(64).fill(9));
  assert.ok(cache.getStats().cpuBytes <= cache.maxBytes);
});

test("shared tiles charge each alias and retain the most recent one across decode pressure", () => {
  const cache = createPoliticalIdRasterCache({ maxBytes: 540 });
  const tile = filledTile(8);
  cache.set("older", tile, descriptor);
  cache.set("newer", tile, descriptor);
  const other = filledTile(3);
  for (let i = 0; i < other.codes.length; i += 2) other.codes[i] = 0;
  cache.set("other", other, descriptor);
  assert.equal(cache.getStats().cpuBytes, 2 * 4 + 256);
  assert.deepEqual(cache.get("newer").codes, new Uint32Array(64).fill(8));
  assert.ok(cache.getStats().cpuBytes <= cache.maxBytes);
  assert.equal(cache.get("newer"), tile);
  assert.equal(cache.get("older"), undefined);
  assert.ok(cache.getTransientStats().peakCpuBytes <= cache.maxBytes);
});
