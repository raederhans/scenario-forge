import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createPoliticalWorldBaseOwner, rasterizePoliticalWorldBase } from "../js/core/renderer/political_world_base.js";

const vendor = vm.createContext({});
vm.runInContext(fs.readFileSync(new URL("../vendor/d3.v7.min.js", import.meta.url), "utf8"), vendor);
globalThis.d3 = vendor.d3;

const projection = (scale = 40) => vendor.d3.geoEqualEarth().scale(scale).translate([0, 0]);
const box = (west, south, east, north) => ({ geometry: { type: "Polygon",
  coordinates: [[[west, south], [west, north], [east, north], [east, south], [west, south]]] } });
const run = steps => { let step; do { step = steps.next(); } while (!step.done); return step.value; };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

test("neighbours leave no sea between them and the sea keeps its depth", () => {
  const project = projection();
  // The two borders differ by less than one grid step, as separately simplified features do.
  const grid = run(rasterizePoliticalWorldBase({ project,
    entries: [{ code: 1, feature: box(-30, -20, 0.01, 20) }, { code: 2, feature: box(-0.01, -20, 30, 20) }],
    readTones: () => ({ width: 36, height: 18, data: new Uint8Array(36 * 18).map((_, i) => i % 36 < 18 ? 7 : 9) }) }));
  const at = (lon, lat) => {
    const [x, y] = project([lon, lat]);
    return grid.codes[Math.floor(y - grid.originY) * grid.width + Math.floor(x - grid.originX)];
  };
  assert.notEqual(at(-15, 0), at(15, 0));
  for (let lon = -25; lon <= 25; lon += 0.5) assert.ok([at(-15, 0), at(15, 0)].includes(at(lon, 0)));
  assert.equal(at(-100, 40), 8);
  assert.equal(at(100, 0), 10);
  assert.equal(grid.codes[0], 0, "outside the world stays empty");
});

function harness() {
  const gpus = [];
  const source = { sceneKey: "a:1", paletteKey: "1", palette: Uint8Array.from([0, 0, 0, 0, 200, 0, 0, 255, 0, 200, 0, 255]),
    entries: [{ id: "a", code: 1, feature: box(-30, -20, 0, 20) }, { id: "b", code: 2, feature: box(0, -20, 30, 20) }] };
  const state = { source, ground: { sea: "#102030", land: "#405060", tones: null } };
  const owner = createPoliticalWorldBaseOwner({
    getSource: () => state.source, getGround: () => state.ground, getProjection: () => projection(),
    createRasterProjection: () => projection(), yieldControl: () => Promise.resolve(), now: () => 0,
    createGpu() {
      const gpu = { draws: [], disposed: false, palette: null,
        prepareFrame: async ({ tiles }) => { gpu.codes = new Set(tiles.flatMap(tile => [...tile.codes])); return { commit() {} }; },
        isAvailable: () => !gpu.disposed, getStats: () => ({ gpuTextureBytes: 4 }),
        setPalette(palette) { gpu.palette = palette; }, drawLayer(options) { gpu.draws.push(options); return true; },
        dispose() { gpu.disposed = true; } };
      gpus.push(gpu);
      return gpu;
    },
  });
  // The colors that the grid's land and sea pixels currently resolve to.
  const colors = () => {
    owner.getLayer({ x: 0, y: 0, k: 1 }, 1)({ width: 10, height: 10 });
    const { codes, palette } = gpus.at(-1);
    return new Set([...codes].filter(Boolean).map(code => palette.subarray(code * 4, code * 4 + 4).join()));
  };
  return { owner, state, gpus, colors };
}

test("edits recolor the resident base and only other features rebuild it", async () => {
  const h = harness();
  assert.equal(h.owner.getLayer({ x: 0, y: 0, k: 1 }, 1), null);
  h.owner.update({ moving: true }); await settle();
  assert.deepEqual(h.colors(), new Set(["16,32,48,255", "200,0,0,255", "0,200,0,255"]));

  const palette = h.state.source.palette.slice();
  palette.set([0, 0, 250, 255], 4);
  h.state.source = { ...h.state.source, entries: [...h.state.source.entries].reverse(), palette, paletteKey: "2" };
  h.owner.update({ moving: true }); await settle();
  assert.deepEqual(h.colors(), new Set(["16,32,48,255", "0,0,250,255", "0,200,0,255"]));
  assert.equal(h.gpus.length, 1);

  // A rebuilt source may hand the same codes to other features.
  h.state.source = { ...h.state.source, paletteKey: "3", palette: Uint8Array.from([0, 0, 0, 0, 9, 9, 9, 255]),
    entries: [{ id: "b", code: 1, feature: box(0, -20, 30, 20) }] };
  assert.deepEqual(h.colors(), new Set(["16,32,48,255", "0,0,250,255", "0,200,0,255"]));
  h.owner.update({ moving: true }); await settle();
  assert.deepEqual(h.colors(), new Set(["16,32,48,255", "9,9,9,255"]));
  assert.ok(h.gpus[0].disposed);

  h.state.source = { ...h.state.source, sceneKey: "b:2" };
  assert.equal(h.owner.getLayer({ x: 0, y: 0, k: 1 }, 1), null, "another scenario never borrows this base");
  h.owner.dispose();
  assert.ok(h.gpus[1].disposed);
});

test("the sea takes its depth colors once the depth data has loaded", async () => {
  const h = harness();
  h.state.ground = { ...h.state.ground, sea: "#102030", tones: { key: null } };
  h.owner.update({ moving: true }); await settle();
  assert.ok(h.colors().has("16,32,48,255"));

  const tones = { key: "1", colorKey: "x", colors: new Uint8Array(1024).fill(90),
    read: () => ({ width: 4, height: 2, data: new Uint8Array(8).fill(3) }) };
  h.state.ground = { ...h.state.ground, sea: "#102030", tones };
  h.owner.update({ moving: true }); await settle();
  assert.ok(h.colors().has("90,90,90,90"));

  h.state.ground = { ...h.state.ground, sea: "#102030", tones: { ...tones, colorKey: "y", colors: new Uint8Array(1024).fill(60) } };
  h.owner.update({ moving: true }); await settle();
  assert.ok(h.colors().has("60,60,60,60"));
  assert.equal(h.gpus.length, 2);
  h.owner.dispose();
});

test("land without its features yet is plain land, not sea", async () => {
  const h = harness();
  h.state.source = { ...h.state.source, entries: h.state.source.entries.slice(0, 1), land: [box(-30, -20, 30, 20)] };
  h.owner.update({ moving: true }); await settle();
  assert.deepEqual(h.colors(), new Set(["16,32,48,255", "200,0,0,255", "64,80,96,255"]));
  h.owner.dispose();
});
