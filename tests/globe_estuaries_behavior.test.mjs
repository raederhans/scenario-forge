import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { appendEstuaries } from "../js/core/globe/globe_estuaries.js";

const endpoint = ([lon, lat]) => lon + "," + lat;

function reachableMouths(lines, start) {
  const connected = new Set([endpoint(start)]);
  let previous;
  do {
    previous = connected.size;
    for (const line of lines) {
      const a = endpoint(line.coordinates[0]), b = endpoint(line.coordinates.at(-1));
      if (connected.has(a) || connected.has(b)) {
        connected.add(a);
        connected.add(b);
      }
    }
  } while (connected.size > previous);
  return connected;
}

test("the built-in lower courses branch around islands and connect to the source trunks", () => {
  const path = new URL("../data/global_rivers.geojson", import.meta.url);
  const collection = JSON.parse(readFileSync(path, "utf8"));
  for (const name of ["Yangtze", "Amazon"]) {
    const lines = collection.features
      .filter(f => f.properties.name_en === name && f.properties.featurecla === "River")
      .flatMap(f => f.geometry.coordinates.map(coordinates => ({
        ...f.properties, coordinates, classKind: "river", minZoom: 1,
      })));
    const source = { source: "global", lines: Object.freeze(lines) };
    const result = appendEstuaries(source);
    const channels = result.lines.filter(line => line.estuary);
    const start = channels[0].coordinates[0];
    assert.ok(lines.some(line => endpoint(line.coordinates.at(-1)) === endpoint(start)));
    const reachable = reachableMouths(channels, start);
    for (const { coordinates, halfWidthsKm } of channels) {
      assert.ok(reachable.has(endpoint(coordinates[0])));
      assert.ok(reachable.has(endpoint(coordinates.at(-1))));
      assert.equal(halfWidthsKm.length, coordinates.length);
      assert.ok(halfWidthsKm.every(w => w > 0 && Number.isFinite(w)));
    }
    // Cross sections through Chongming Island and the islands east of Macapá.
    const cut = name === "Yangtze" ? 121.65 : -50.42;
    const crossings = [];
    for (const line of channels) {
      for (let i = 1; i < line.coordinates.length; i++) {
        const [x, y] = line.coordinates[i - 1], [a, b] = line.coordinates[i];
        if ((x < cut) === (a < cut)) continue;
        assert.equal(line.cartographic, false);
        crossings.push(y + (b - y) * (cut - x) / (a - x));
      }
    }
    assert.ok(crossings.length >= 2);
    assert.ok(Math.max(...crossings) - Math.min(...crossings) > .2);
    assert.equal(appendEstuaries(result), result);
  }
});

test("a quantized, reversed mouth connects exactly without leaking into regional or custom layers", () => {
  const anchor = [119.62196, 32.19165];
  const line = { id: "1146", classKind: "river", coordinates: [anchor, [119.5, 32.2]] };
  const source = { source: "global", lines: [line] };
  const result = appendEstuaries(source);
  assert.deepEqual(result.lines[1].coordinates[0], anchor);
  assert.ok(result.lines[1].cartographic);
  assert.equal(appendEstuaries(result), result);
  assert.equal(appendEstuaries(null), null);
  for (const type of ["regional", "custom", "atlantropa"]) {
    const other = { ...source, source: type };
    assert.equal(appendEstuaries(other), other);
  }
  for (const patch of [{ id: "x" }, { classKind: "canal" }, { coordinates: [[118, 32], [119, 32]] }]) {
    const other = { ...source, lines: [{ ...line, ...patch }] };
    assert.equal(appendEstuaries(other), other);
  }
});
