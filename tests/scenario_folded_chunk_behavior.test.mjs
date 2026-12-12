import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeScenarioChunkManifest, selectScenarioChunks, selectScenarioFocusPrewarmChunks,
} from "../js/core/scenario_chunk_manager.js";
import { scenarioSupportsChunkedRuntime, scenarioBundleHasChunkedData } from "../js/core/scenario/bundle_loader.js";

const base = {
  layer: "political", id: "world", url: "world.json", lod: "coarse", min_zoom: 0, max_zoom: 99,
  global_coverage: true, country_codes: ["AA"], bounds: [-180, -90, 180, 90],
};
const folded = {
  ...base, id: "old", url: "old.json", lod: "detail", global_coverage: false, min_zoom: 99,
};

test("inactive detail shards never enter focus prewarm, including the legacy no-zoom path", () => {
  const active = { ...folded, min_zoom: 3, id: "current", url: "current.json" };
  const { chunks } = normalizeScenarioChunkManifest({ chunks: [base, folded, active] });
  for (const options of [{}, { zoom: 2 }, { zoom: 6, requireDetail: true }]) {
    const selection = selectScenarioFocusPrewarmChunks({ chunks, focusCountry: "AA", ...options });
    assert.deepEqual(selection.map(c => c.id), ["current"]);
  }
});

test("global coverage alone remains a chunked scenario for display and export", () => {
  const attrs = { url: "detail_attributes.json.gz", encoding: "gzip" };
  const published = normalizeScenarioChunkManifest({ chunks: [base], detail_attributes: attrs });
  assert.deepEqual(published.detailAttributes, attrs);
  const source = normalizeScenarioChunkManifest({ chunks: [base, folded] });
  const bundle = {
    manifest: { scenario_id: "sample", detail_chunk_manifest_url: "detail_chunks.manifest.json" },
    chunkRegistry: published,
  };
  assert.equal(scenarioSupportsChunkedRuntime(bundle), true);
  assert.equal(scenarioBundleHasChunkedData(bundle), true);
  for (const zoom of [1, 4, 32]) {
    for (const requireDetail of [false, true]) {
      const select = chunkRegistry => selectScenarioChunks({
        chunkRegistry, visibleLayers: ["political"], focusCountry: "AA", zoom, requireDetail,
      });
      assert.deepEqual(select(published), select(source));
      assert.deepEqual(select(published).requiredChunks.map(c => c.id), ["world"]);
    }
  }
});
