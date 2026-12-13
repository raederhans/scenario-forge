import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCityDistrict, buildFacilityDistrict, createCityModels, districtLinks,
} from "../js/core/globe/globe_city_models.js";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { terrainProjection } from "../js/core/globe/globe_terrain.js";

const metropolis = { id: "tokyo", coordinates: [139.73, 35.67], rank: "metropolis", minZoom: 1 };
const smallCity = { id: "school-town", coordinates: metropolis.coordinates, rank: "town", minZoom: 1 };
const port = { id: "bay", coordinates: metropolis.coordinates, kind: "port" };
const landmark = { id: "tokyo-tower", coordinates: metropolis.coordinates, kind: "monument",
  shape: "lattice", heightMeters: 333, minZoom: 42 };

test("the same settlement yields reproducible districts and shorter roofs in historical scenes", () => {
  const modern = buildCityDistrict(metropolis);
  const historical = buildCityDistrict(metropolis, true);
  assert.deepEqual(modern, buildCityDistrict(metropolis));
  assert.ok(modern.length > historical.length && historical.length > buildCityDistrict(smallCity).length);
  assert.ok(modern.some(b => b.shape === "tower" && b.height > .85));
  assert.ok(historical.every(b => b.shape !== "tower" && b.height < .34));
  assert.ok(new Set(modern.map(({ x, y }) => `${x},${y}`)).size === modern.length);
});

test("ports and monuments remain distinct from the city district and follow historical model size", () => {
  const historical = buildFacilityDistrict(port, true);
  const modern = buildFacilityDistrict(port);
  assert.ok(historical.every(b => b.kind === 1 && b.height < .34));
  assert.ok(modern.filter(b => b.shape === "crane").length > historical.filter(b => b.shape === "crane").length);
  for (const shape of ["clock", "spire", "lattice", "gate", "dome", "pearl", "stepped",
    "pyramid", "mausoleum", "sails", "needle", "radio", "pavilion"]) {
    const [model] = buildFacilityDistrict({ ...landmark, shape });
    assert.equal(model.shape, shape);
    assert.equal(model.kind, 2);
    assert.ok(model.height > .99);
  }
});

function frameAt(zoom, extra = {}) {
  const camera = createGlobeCamera([139.73, 0]);
  camera.nudge(0, 35.67);
  const matrix = camera.writeMatrix(new Float32Array(9));
  const projection = terrainProjection(matrix, zoom, 60, 32, 6);
  return {
    ...projection, camera: matrix, heightScale: projection.height, sx: 1920 / (886 * .95 * zoom),
    sy: 1 / (.95 * zoom), zoom, width: 1920, height: 886, sun: [0, 1, 0],
    maskReady: true, lightBrightness: .8, nightLights: true, ...extra,
  };
}

test("current model rendering batches native and imported meshes and restores the render state", () => {
  const uploads = [], draws = [], enabled = new Set();
  const uniforms = new Map();
  let deletes = 0;
  const ignore = () => {};
  const gl = new Proxy({
    createBuffer: () => ({}), createVertexArray: () => ({}),
    getUniformLocation: (_, name) => name,
    enable: type => enabled.add(type), disable: type => enabled.delete(type),
    DEPTH_TEST: "depth", BLEND: "blend",
    uniform1i: (key, value) => uniforms.set(key, value),
    bufferSubData: (_, __, data) => uploads.push(data.length),
    deleteBuffer() { deletes++; },
    drawArraysInstanced(_, first, vertices, instances) { draws.push({ first, vertices, instances }); },
  }, { get: (target, key) => target[key] ?? ignore });
  const models = createCityModels(gl, () => ({}));
  const cities = [metropolis, smallCity];
  const landmarks = [landmark, port];
  const render = (zoom, extra) => models.draw(frameAt(zoom, extra), cities, landmarks);

  render(12);
  assert.equal(draws.length, 0);
  render(35);
  assert.ok(draws.length);
  assert.ok(draws.every(draw => draw.vertices < 1000));
  const firstBatch = draws.length;
  const moving = uploads.length;
  models.draw(frameAt(35), [...cities], [...landmarks]);
  assert.equal(draws.length, firstBatch * 2);
  assert.equal(uploads.length, moving);
  draws.length = 0;
  render(59, { year: 2026 });
  assert.ok(draws.some(draw => draw.vertices === 1305 && draw.instances === 1));
  assert.equal(uniforms.get("structureTerrainDepth"), 15);
  assert.equal(uniforms.get("structureElevation"), 14);
  assert.equal(enabled.size, 0);
  draws.length = 0;
  render(59, { historical: true, year: 1962 });
  assert.ok(draws.length);
  assert.ok(draws.every(draw => draw.vertices < 1000));
  function submitted(options) {
    draws.length = 0;
    render(300, { year: 2026, ...options });
    return draws.filter(draw => draw.vertices !== 4).reduce((n, draw) => n + draw.instances, 0);
  }
  const bare = submitted({ vegetation: false });
  assert.ok(draws.some(draw => draw.vertices === 4 && draw.instances > 0));
  assert.ok(submitted({ vegetation: true }) > bare);
  assert.equal(submitted({ vegetation: false }), bare);
  assert.equal(submitted({ vegetation: true, compact: true }), bare);
  assert.ok(models.bytes > 0);
  models.dispose();
  assert.ok(deletes > 1);
  assert.equal(models.bytes, 0);
});


test("irregular and regular districts retain a clear street edge on every parcel", () => {
  for (const [countryCode, year] of [["CN", 1936], ["FR", 2026], ["US", 2026], ["RU", 1962], ["EG", 1936]]) {
    const parts = buildCityDistrict({ ...metropolis, countryCode }, year < 1975, year);
    const c = Math.cos(parts[0].bearing), s = Math.sin(parts[0].bearing);
    const cells = [];
    for (const p of parts) {
      const u = p.x - p.cellX, v = p.y - p.cellY;
      assert.ok(Math.abs(c*u + s*v) + p.width / 2 + p.roadWidth < p.stepX / 2);
      assert.ok(Math.abs(c*v - s*u) + p.length / 2 + p.roadWidth < p.stepY / 2);
      const x = c*p.cellX + s*p.cellY, y = c*p.cellY - s*p.cellX;
      for (const other of cells) {
        assert.ok(Math.abs(other.x - x) >= .5 * (p.stepX + other.width) - 1e-8 ||
          Math.abs(other.y - y) >= .5 * (p.stepY + other.length) - 1e-8);
      }
      cells.push({ x, y, width: p.stepX, length: p.stepY });
    }
  }
});

test("short roads follow connected bends and do not reach distant towns or wrap around the globe", () => {
  const district = (id, longitude) => {
    const item = { id, coordinates: [longitude, 10], rank: "medium" };
    return { record: { item }, parts: buildCityDistrict(item, false, 2026) };
  };
  const a = district("a", 179.95), b = district("b", -179.95), c = district("c", -175);
  const links = districtLinks([a,b,c], false);
  assert.ok(links.length >= 3);
  assert.deepEqual(districtLinks([c,b,a], false), links);
  assert.deepEqual(districtLinks([a,c], false), []);
  assert.ok(links.every(link => link.record === b.record));
  const endpoint = (p, sign) => [p.x + sign * p.width / 2 * Math.cos(p.bearing), p.y + sign * p.width / 2 * Math.sin(p.bearing)];
  for (let i = 1; i < links.length; i++) {
    const end = endpoint(links[i-1].part, 1), start = endpoint(links[i].part, -1);
    assert.ok(Math.hypot(end[0]-start[0], end[1]-start[1]) < .025);
  }
});
