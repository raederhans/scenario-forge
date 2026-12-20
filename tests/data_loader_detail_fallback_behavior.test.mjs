import test from "node:test";
import assert from "node:assert/strict";

import { createRequire } from "node:module";
import { loadDeferredDetailBundle, loadMapData } from "../js/core/data_loader.js";

test("direct primary loads share the absolute coordinates with the context layer and preserve custom sources", async () => {
  const primary = {
    type: "Topology", transform: { scale: [.5, .25], translate: [-20, -10] },
    objects: { water_regions: { type: "GeometryCollection", geometries: [
      { type: "LineString", arcs: [0] },
    ] } },
    arcs: [[[4, 8], [2, 4], [2, -4]]],
  };
  const previous = { topojson: globalThis.topojson, fetch: globalThis.fetch };
  const client = createRequire(import.meta.url)("../vendor/topojson-client.min.js");
  globalThis.topojson = client;
  globalThis.fetch = undefined;
  try {
    const result = await loadMapData({
      d3Client: { json: async (url) => url.includes("europe_topology") ? primary : {} },
      includeContextLayers: false, includeCityData: false,
      startupBootArtifactsOverride: {
        hasScenarioRuntimeBootstrap: true, locales: { ui: {}, geo: {} }, geoAliases: { alias_to_stable_key: {} },
      },
    });
    const topology = result.topologyPrimary;
    const water = client.feature(topology, topology.objects.water_regions);
    assert.deepEqual(water, client.feature(primary, primary.objects.water_regions));
    assert.equal(water.features[0].geometry.coordinates[1], topology.arcs[0][1]);
    assert.deepEqual(topology.arcs[0][1], [-17, -7]);
    assert.deepEqual(primary.arcs[0][1], [2, 4]);
    assert.equal(result.topology, topology);
  } finally {
    Object.assign(globalThis, previous);
  }
});

const sources = {
  na_v2: "data/europe_topology.na_v2.json",
  na_v1: "data/europe_topology.na_v1.json",
  legacy_bak: "data/europe_topology.json.bak",
  highres: "data/europe_topology.highres.json",
};

async function withFakeLoader(detailByUrl, check) {
  const previousFetch = globalThis.fetch;
  const previousWarn = console.warn;
  const calls = [];
  globalThis.fetch = undefined;
  console.warn = () => {};
  try {
    const d3Client = {
      json: async (url) => {
        calls.push(url);
        return detailByUrl[url] ?? null;
      },
    };
    await check(d3Client, calls);
  } finally {
    globalThis.fetch = previousFetch;
    console.warn = previousWarn;
  }
}

test("deferred detail skips a malformed candidate and accepts the next political topology", async () => {
  const valid = {
    type: "Topology",
    objects: {
      political: { type: "GeometryCollection", geometries: [{ id: "feature-1", type: "Polygon", arcs: [[0]] }] },
      optional: { type: "GeometryCollection", geometries: [] },
    },
    arcs: [[[0, 0], [1, 0]]],
  };
  await withFakeLoader({ [sources.na_v2]: {}, [sources.na_v1]: valid }, async (d3Client, calls) => {
    const result = await loadDeferredDetailBundle({
      d3Client,
      detailSourceKey: "na_v2",
      runtimePoliticalUrl: "runtime-political",
    });
    assert.equal(result.topologyDetail, valid);
    assert.equal(result.topologyBundleMode, "composite");
    assert.equal(result.detailSourceUsed, "na_v1");
    assert.equal(result.runtimePoliticalRequested, true);
    assert.ok(calls.includes("runtime-political"));
    assert.deepEqual(calls.filter((url) => url !== "runtime-political"), [sources.na_v2, sources.na_v1]);
  });
});

test("deferred detail remains single-topology when every candidate lacks political geometry", async () => {
  const invalid = { type: "Topology", objects: { political: { type: "GeometryCollection", geometries: [] } } };
  await withFakeLoader(Object.fromEntries(Object.values(sources).map((url) => [url, invalid])), async (d3Client, calls) => {
    const result = await loadDeferredDetailBundle({
      d3Client,
      detailSourceKey: "na_v2",
      runtimePoliticalUrl: "runtime-political",
    });
    assert.equal(result.topologyDetail, null);
    assert.equal(result.topologyBundleMode, "single");
    assert.deepEqual(calls.filter((url) => url !== "runtime-political"), Object.values(sources));
  });
});

test("scenario staging loads the global fallback only if the selected detail lacks coverage", async () => {
  const detail = { type: "Topology", objects: { political: { type: "GeometryCollection", geometries: [{}] } } };
  const fallback = { ...detail, source: "fallback" };
  for (const sufficient of [true, false]) {
    await withFakeLoader({ [sources.na_v2]: detail, runtime: fallback }, async (d3Client, calls) => {
      const result = await loadDeferredDetailBundle({
        d3Client, runtimePoliticalUrl: "runtime",
        canUseDetailAlone: candidate => candidate === detail && sufficient,
      });
      assert.deepEqual(calls, sufficient ? [sources.na_v2] : [sources.na_v2, "runtime"]);
      assert.equal(result.runtimePoliticalRequested, !sufficient);
      assert.equal(result.runtimePoliticalTopology, sufficient ? null : fallback);
    });
  }
});
