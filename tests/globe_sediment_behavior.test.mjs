import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { connectRiverOutlets } from "../js/core/globe/globe_river_outlets.js";
import { collectGlobeRivers } from "../js/core/globe/globe_rivers.js";
import { bindGlobeSediment, sedimentMouths } from "../js/core/globe/globe_sediment.js";

const rivers = () => collectGlobeRivers({
  showRivers: true,
  styleConfig: {},
  contextLayerExternalDataByName: {
    rivers: JSON.parse(readFileSync(new URL("../data/global_rivers.geojson", import.meta.url), "utf8")),
  },
});

const RAD = Math.PI / 180;
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const east = lon => [Math.cos(lon * RAD), 0, -Math.sin(lon * RAD)];
const latitude = point => Math.asin(point[1]) / RAD;
const longitude = point => Math.atan2(point[0], point[2]) / RAD;
const vector = (flat, i) => Array.from(flat.slice(4 * i, 4 * i + 3));

test("read all eight downstream mouths from the current global river snapshot", async () => {
  const snapshot = await rivers();
  const { sources, directions, count } = sedimentMouths(snapshot);
  assert.equal(count, 8);
  for (let i = 0; i < count; i++) {
    const p = vector(sources, i), axis = vector(directions, i);
    assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-6);
    assert.ok(Math.abs(Math.hypot(...axis) - 1) < 1e-6);
    assert.ok(Math.abs(dot(p, axis)) < 1e-6);
    assert.ok(sources[4 * i + 3] > 0);
    assert.ok(directions[4 * i + 3] > sources[4 * i + 3]);
  }
  assert.ok(Math.abs(longitude(vector(sources, 1)) - 121.9286) < 1e-4);
  assert.ok(dot(vector(directions, 1), east(121.9286)) > .75, "Yangtze flows east to the sea");
  assert.ok(Math.abs(longitude(vector(sources, 4)) - (-49.9557)) < 1e-4);
  assert.ok(dot(vector(directions, 4), east(-49.9557)) > .75, "Amazon main mouth projects offshore");
  assert.ok(vector(directions, 7)[1] > .5, "Nile flows north despite reversed source geometry");

  const reversed = { ...snapshot, lines: snapshot.lines.map(line => ({
    ...line, coordinates: [...line.coordinates].reverse(),
  })) };
  assert.deepEqual(sedimentMouths(reversed), sedimentMouths(snapshot));
});

test("a connected seaward extension supersedes the inland tip and unavailable data clears the uniforms", async () => {
  const snapshot = await rivers();
  const coast = [{
    coastline: true,
    geometry: {
      type: "MultiLineString",
      coordinates: [[[30.29703, 31.35829], [30.33303, 31.49718], [30.36904, 31.51454], [30.52607, 31.46911]]],
    },
  }];
  const before = sedimentMouths(snapshot);
  const connected = connectRiverOutlets(snapshot, coast);
  const after = sedimentMouths(connected);
  assert.ok(latitude(vector(after.sources, 6)) > latitude(vector(before.sources, 6)) + .03);
  assert.deepEqual(after.sources.slice(0, 24), before.sources.slice(0, 24));

  const program = {};
  const previous = {};
  let active = previous;
  const uniforms = new Map();
  const gl = {
    CURRENT_PROGRAM: 1,
    getParameter: () => active,
    useProgram(next) { active = next; },
    getUniformLocation(owner, name) {
      assert.equal(active, program);
      assert.equal(owner, program);
      return name;
    },
    uniform1i(name, value) { uniforms.set(name, value); },
    uniform4fv(name, value) { uniforms.set(name, value); },
  };
  assert.deepEqual(bindGlobeSediment(gl, program, connected), ["yangtzePlume", "amazonPlume"]);
  assert.equal(active, previous);
  assert.equal(uniforms.get("sedimentMouthCount"), 8);
  assert.deepEqual(uniforms.get("sedimentSources[0]"), after.sources);
  assert.deepEqual(bindGlobeSediment(gl, program, null), []);
  assert.equal(active, previous);
  assert.equal(uniforms.get("sedimentMouthCount"), 0);
  for (const source of ["custom", "regional", "atlantropa"]) {
    assert.equal(sedimentMouths({ ...connected, source }).count, 0);
  }
});
