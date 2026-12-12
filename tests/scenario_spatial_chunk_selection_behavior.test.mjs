import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScenarioChunkManifest, selectScenarioChunks } from '../js/core/scenario_chunk_manager.js';

function registry() {
  return normalizeScenarioChunkManifest({ chunks: [
    { id: 'base', url: 'base.json.gz', layer: 'political', lod: 'coarse', global_coverage: true, bounds: [-180, -90, 180, 90] },
    ...[0, 1, 2, 3].map((index) => ({ id: `a.part.${index}`, url: `a.${index}.json.gz`, layer: 'political', lod: 'detail', min_zoom: 1.35, max_zoom: 99, bounds: [index * 10, 0, index * 10 + 9, 9], country_codes: ['AA'], owner_code: 'AA', byte_size: 100, decoded_byte_size: 1000, cache_byte_size: 2000, estimated_path_cost: 100, feature_count: 1 })),
  ] });
}

test('spatial selection keeps global base and only overlapping full-feature shards', () => {
  const chunks = registry();
  const result = selectScenarioChunks({ chunkRegistry: chunks, zoom: 3, viewportBbox: [11, 1, 18, 8], visibleLayers: ['political'], focusCountry: 'AA' });
  assert.deepEqual(result.requiredChunks.map((chunk) => chunk.id), ['base', 'a.part.1']);
});

test('panning reranks shards and refreshes visible feature counts and signatures together', () => {
  const group = (id, layer, bounds) => ({
    id, url: id + '.json', lod: 'detail', layer, min_zoom: 1, max_zoom: 99,
    feature_count: bounds.length, feature_bounds: bounds,
  });
  const west = [-10, 0, -2, 6], east = [2, 0, 10, 6];
  const chunkRegistry = normalizeScenarioChunkManifest({ chunks: [
    group('both', 'political', [west, east]),
    group('east', 'political', [east]),
    group('west', 'political', [west]),
    group('lake', 'water', [west]),
  ] });
  const select = viewportBbox => selectScenarioChunks({
    chunkRegistry, viewportBbox, zoom: 4, visibleLayers: ['political', 'water'],
  });
  const first = select(west);
  assert.deepEqual(first.requiredChunks.map(c => c.id), ['west', 'both', 'lake']);
  assert.equal(first.selectedVisibleFeatureCountSum, 3);
  assert.equal(first.selectedPoliticalVisibleFeatureCountSum, 2);
  assert.equal(first.visibleFeatureSubsetSignature, 'west:0|both:0|lake:0');
  const second = select(east);
  assert.deepEqual(second.requiredChunks.map(c => c.id), ['east', 'both']);
  assert.equal(second.selectedVisibleFeatureCountSum, 2);
  assert.equal(second.politicalVisibleFeatureSubsetSignature, 'east:0|both:1');
  assert.deepEqual(select(west), first);
});
