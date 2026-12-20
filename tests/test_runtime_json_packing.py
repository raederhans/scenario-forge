from __future__ import annotations

import gzip
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from tools.runtime_json_packing import compact_json_bytes, pack_published_runtime_data
from tools.political_detail_partition import partition_political_detail_features
from tools.scenario_chunk_format import feature_collection_to_topology


class RuntimeJsonPackingTests(unittest.TestCase):
    def test_runtime_packs_single_lossless_population_and_context_documents(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as tmp:
            app = Path(tmp)
            data = app / "data"
            layer = data / "thematic_layers/population/ghsl_population_2020_v1"
            (layer / "features").mkdir(parents=True)
            paths = {"overview": layer / "overview.json", "population": layer / "features/modern_world.json",
                     "rivers": data / "global_rivers.geojson", "contours": data / "global_contours.minor.topo.json"}
            urls = {k: f.relative_to(app).as_posix() for k, f in paths.items()}
            raw = b'{"value":9887.000000000000001}'
            for path in paths.values():
                path.write_bytes(raw)
            (layer / "manifest.json").write_text(json.dumps({
                "raster": {"overview_url": urls["overview"], "detail_tiles": []},
                "scenarios": {"modern_world": {"features_url": urls["population"], "geometry_version": "v"}},
            }))
            registry = {"assets": {k: {"url": url} for k, url in urls.items()}}
            (data / "runtime_asset_registry.json").write_text(json.dumps(registry))
            pack_published_runtime_data(app)
            manifest = json.loads((layer / "manifest.json").read_bytes())
            registry = json.loads((data / "runtime_asset_registry.json").read_bytes())
            self.assertEqual(manifest["raster"]["overview_url"], urls["overview"] + ".gz")
            self.assertEqual(manifest["scenarios"]["modern_world"],
                             {"features_url": urls["population"] + ".gz", "geometry_version": "v"})
            for key, path in paths.items():
                self.assertFalse(path.exists())
                self.assertEqual(gzip.decompress((app / registry["assets"][key]["url"]).read_bytes()), raw)

    def test_only_identical_inactive_layers_fold_and_detail_attributes_remain_available(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as temporary:
            app = Path(temporary)
            folder = app / "data/scenarios/sample"
            (folder / "chunks").mkdir(parents=True)
            chunks = []
            layers = {}

            def add(layer, lod, features, *, minimum=None, family=""):
                cid = f"{layer}.{lod}.{len(chunks)}"
                path = folder / "chunks" / f"{cid}.json"
                payload = {"type": "FeatureCollection", "features": features}
                if layer == "political" and lod == "coarse":
                    payload = feature_collection_to_topology(payload)
                path.write_text(json.dumps(payload), encoding="utf-8")
                zoom = {"lod": lod, "min_zoom": minimum if minimum is not None else (0 if lod == "coarse" else 99),
                        "max_zoom": 99}
                chunks.append(dict(zoom, layer=layer, id=cid, url=path.relative_to(app).as_posix(),
                                   global_coverage=lod == "coarse", lod_group_id=family))
                layers.setdefault(layer, []).append(dict(zoom, chunk_ids=[cid]))

            def feature(key, x=1, **properties):
                return {"type": "Feature", "id": key, "properties": {"id": key, **properties},
                        "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [x, 1], [0, 0]]]}}

            a, b = feature("A"), feature("B")
            add("political", "coarse", [a, b])
            add("political", "detail", [b, feature("A", aliases=["旧称"], claimants=["AA", "BB"])])
            add("scenario_atlantropa", "coarse", [a, b])
            add("scenario_atlantropa", "detail", [b, a])
            add("scenario_atlantropa", "detail", [b])
            add("changed", "coarse", [a])
            add("changed", "detail", [feature("A", 1.000000001)])
            add("incomplete", "coarse", [a, b])
            add("incomplete", "detail", [a])
            add("active", "coarse", [a])
            add("active", "detail", [a], minimum=2)
            add("family", "coarse", [a])
            add("family", "detail", [a], family="exact")
            add("context", "coarse", [a])
            add("context", "detail", [a])
            layers["context"][-1]["min_zoom"] = 1
            manifest = folder / "detail_chunks.manifest.json"
            context = folder / "context_lod.manifest.json"
            meta = folder / "runtime_meta.json"
            manifest.write_text(json.dumps({"chunks": chunks}))
            context.write_text(json.dumps({"layers": layers}))
            meta.write_text(json.dumps({"scenario_atlantropa_chunk_count": 3}))
            report = pack_published_runtime_data(app)
            self.assertEqual(report["folded_chunk_count"], 3)
            published = json.loads(manifest.read_bytes())
            remaining = {c["id"] for c in published["chunks"]}
            self.assertEqual(remaining, {c["id"] for c in chunks if c["lod"] == "coarse"
                                        or c["layer"] not in {"political", "scenario_atlantropa"}})
            self.assertEqual({p.name for p in (folder / "chunks").iterdir()},
                             {Path(c["url"]).name for c in published["chunks"]})
            delivery_layers = json.loads(context.read_bytes())["layers"]
            self.assertTrue(all(entry["chunk_ids"] for entries in delivery_layers.values() for entry in entries))
            self.assertEqual({cid for entries in delivery_layers.values() for entry in entries
                              for cid in entry["chunk_ids"]}, remaining)
            counts = json.loads(meta.read_bytes())
            self.assertEqual(counts["total_chunk_count"], len(remaining))
            self.assertEqual(counts["scenario_atlantropa_chunk_count"], 1)
            self.assertEqual(counts["political_chunk_count"], 1)
            attrs = published["detail_attributes"]
            raw = (app / attrs["url"]).read_bytes()
            self.assertEqual(len(raw), attrs["byte_size"])
            self.assertEqual(hashlib.sha256(raw).hexdigest(), attrs["sha256"])
            extra = json.loads(gzip.decompress(raw))["political"]["A"]
            self.assertEqual(extra["properties"], {"id": "A", "aliases": ["旧称"], "claimants": ["AA", "BB"]})
            self.assertNotIn("geometry", extra)
            self.assertEqual(pack_published_runtime_data(app)["folded_chunk_count"], 0)
            self.assertEqual(json.loads(manifest.read_bytes()), published)

            from unittest.mock import patch
            from tools import build_pages_dist
            index = {"scenarios": [{"scenario_id": "sample", "manifest_url": "data/scenarios/sample/manifest.json"}]}
            (folder.parent / "index.json").write_text(json.dumps(index))
            (folder / "manifest.json").write_text(json.dumps({"detail_chunk_manifest_url": manifest.relative_to(app).as_posix()}))
            with patch.object(build_pages_dist, "APP_DIST_ROOT", app):
                build_pages_dist.validate_dist_scenario_startup_urls()
                (app / attrs["url"]).unlink()
                with self.assertRaisesRegex(FileNotFoundError, "sample.detail_attributes"):
                    build_pages_dist.validate_dist_scenario_startup_urls()

    def test_population_detail_delivery_records_match_the_gzip_file(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as temporary:
            app = Path(temporary)
            layer = app / "data/thematic_layers/population/ghsl_population_2020_v1"
            (layer / "tiles").mkdir(parents=True)
            tile = layer / "tiles/r0_c0.json"
            tile.write_bytes(b'{"cells":[[7,123.45678901234567890,0.25]]}')
            original = tile.read_bytes()
            url = tile.relative_to(app).as_posix()
            key = url.removeprefix("data/")
            (layer / "manifest.json").write_text(json.dumps({"raster": {"detail_tiles": [{"url": url}]}}))
            registry = {"assets": {"population_spatial_tile:r0_c0": {"url": url}}}
            data = app / "data"
            for name, payload in {
                "manifest.json": {"outputs": {key: {}}, "runtime_asset_registry": registry},
                "runtime_asset_registry.json": registry,
                "CATALOG.json": {"entries": [{"url": url}]},
            }.items():
                (data / name).write_text(json.dumps(payload))

            pack_published_runtime_data(app)
            published = json.loads((layer / "manifest.json").read_bytes())["raster"]["detail_tiles"][0]
            encoded = (app / published["url"]).read_bytes()
            self.assertFalse(tile.exists())
            self.assertEqual(gzip.decompress(encoded), original)
            self.assertEqual(published, {"url": url + ".gz", "byte_size": len(encoded),
                                        "sha256": hashlib.sha256(encoded).hexdigest()})
            manifest = json.loads((data / "manifest.json").read_bytes())
            self.assertEqual(manifest["outputs"], {key + ".gz": {"size_bytes": len(encoded), "sha256": published["sha256"]}})
            published_registry = json.loads((data / "runtime_asset_registry.json").read_bytes())
            self.assertEqual(published_registry, manifest["runtime_asset_registry"])
            self.assertEqual(published_registry["assets"]["population_spatial_tile:r0_c0"]["url"], published["url"])
            entry = json.loads((data / "CATALOG.json").read_bytes())["entries"][0]
            self.assertEqual(entry["url"], published["url"])
            self.assertEqual(entry["hashRef"], f"data/manifest.json::outputs::{key}.gz::sha256")

    def test_default_size_override_still_rejects_non_json_python_properties(self):
        feature = {'properties': {'id': 'bad', 'unsupported': {1, 2}},
                   'geometry': {'type': 'Point', 'coordinates': [0, 0]}}
        entries = [('bad', feature, [0, 0, 0, 0])]
        with self.assertRaises(TypeError):
            partition_political_detail_features(entries, feature_compact_sizes={'bad': 1})

    def test_source_hash_uses_manifest_gzip_runtime_url_and_stored_bytes(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as temporary:
            app = Path(temporary)
            scenario = app / "data/scenarios/test"
            scenario.mkdir(parents=True)
            plain = scenario / "runtime_topology.topo.json"
            plain.write_bytes(b'{ "different": "plain topology" }')
            compressed = plain.with_name(plain.name + ".gz")
            encoded = gzip.compress(b'{"type":"Topology","objects":{},"arcs":[]}', mtime=0)
            compressed.write_bytes(encoded)
            old = "a" * 64
            manifest = {"runtime_topology_url": "data/scenarios/test/runtime_topology.topo.json.gz", "source": {"runtime_topology_sha256": old}}
            (scenario / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            bundle = scenario / "startup.bundle.en.json"
            bundle.write_text(json.dumps({"source": {"runtime_topology_sha256": old}}), encoding="utf-8")
            pack_published_runtime_data(app)
            expected = hashlib.sha256(encoded).hexdigest()
            self.assertEqual(json.loads((scenario / "manifest.json").read_bytes())["source"]["runtime_topology_sha256"], expected)
            self.assertEqual(json.loads(bundle.read_bytes())["source"]["runtime_topology_sha256"], expected)
            self.assertEqual(compressed.read_bytes(), encoded)
            plain.unlink()
            pack_published_runtime_data(app)
            self.assertEqual(json.loads(bundle.read_bytes())["source"]["runtime_topology_sha256"], expected)

    def test_scenario_support_uses_the_same_compressed_urls_and_digests_in_both_languages(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as temporary:
            app = Path(temporary)
            folder = app / "data/scenarios/demo"
            folder.mkdir(parents=True)
            detail = folder / "detail_chunks.manifest.json"
            boot = folder / "runtime_topology.bootstrap.topo.json"
            mesh = folder / "mesh_pack.json"
            detail.write_bytes(b'{"scenario_id":"demo","chunks":[]}')
            boot.write_bytes(b'{"objects":{},"arcs":[],"sample":1.234567890123456789}')
            mesh.write_bytes(b'{"meshes":{"opening_owner_borders":[[1.234567890123456789,2]]}}')
            expected = {path: path.read_bytes() for path in (detail, boot, mesh)}
            files = {"detail_chunk_manifest_url": detail, "runtime_bootstrap_topology_url": boot,
                     "startup_topology_url": boot, "mesh_pack_url": mesh}
            source = {"detail_chunk_manifest_sha256": "1" * 64, "runtime_bootstrap_topology_sha256": "2" * 64}
            manifest = {key: path.relative_to(app).as_posix() for key, path in files.items()}
            manifest["source"] = source
            (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            bundles = [folder / f"startup.bundle.{language}.json" for language in ("zh", "en")]
            for path in bundles:
                path.write_text(json.dumps({"manifest_subset": manifest, "source": source}), encoding="utf-8")
                path.with_suffix(".json.gz").write_bytes(gzip.compress(path.read_bytes()))
            result = pack_published_runtime_data(app)
            self.assertEqual(result["gzip_support_count"], 3)
            published = json.loads((folder / "manifest.json").read_bytes())
            for key, path in files.items():
                self.assertFalse(path.exists())
                self.assertEqual(published[key], manifest[key] + ".gz")
                packed = (app / published[key]).read_bytes()
                self.assertEqual(gzip.decompress(packed), expected[path])
                digest = key.removesuffix("_url") + "_sha256"
                if digest in source:
                    self.assertEqual(published["source"][digest], hashlib.sha256(packed).hexdigest())
            for path in bundles:
                nested = json.loads(gzip.decompress(path.with_suffix(".json.gz").read_bytes()))
                self.assertEqual(nested["manifest_subset"], published)
                self.assertEqual(nested["source"], published["source"])
            self.assertEqual(pack_published_runtime_data(app)["gzip_support_count"], 0)
            self.assertEqual(json.loads((folder / "manifest.json").read_bytes()), published)

    def test_packed_manifest_decodes_identically_and_retains_cache_weight(self):
        runtime = Path(__file__).resolve().parents[1] / '.runtime' / 'tmp'
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as temporary:
            app = Path(temporary) / 'app'
            scenario = app / 'data/scenarios/test'
            chunks = scenario / 'chunks'
            chunks.mkdir(parents=True)
            payload = {'type': 'FeatureCollection', 'features': [{'id': 'a', 'properties': {'name': '法国'}, 'geometry': {'type': 'Polygon', 'coordinates': [[[0.123456789123, 1], [2, 3], [0.123456789123, 1]]]}}]}
            raw = json.dumps(payload, ensure_ascii=False, indent=2).encode()
            chunk = chunks / 'political.detail.country.a.json'
            chunk.write_bytes(raw)
            orphan = chunks / 'political.detail.country.old.json'
            orphan.write_text('{}')
            manifest_path = scenario / 'detail_chunks.manifest.json'
            manifest_path.write_text(json.dumps({'chunks': [{'id': 'a', 'url': 'data/scenarios/test/chunks/' + chunk.name, 'byte_size': len(raw), 'coord_count': 3}]}))
            old_digest = 'a' * 64
            (scenario / 'manifest.json').write_text(json.dumps({'source': {'detail_chunk_manifest_sha256': old_digest}}))
            exact = app / 'data/exact.json'
            exact.write_bytes(b'{ "untouched": true }\r\n')
            sidecar_source = scenario / 'startup.bundle.en.json'
            bundle_raw = b'{"source":{"detail_chunk_manifest_sha256":"' + old_digest.encode() + b'"},"precise":1.234567890123456789e-12}'
            sidecar_source.write_bytes(bundle_raw)
            sidecar_source.with_suffix('.json.gz').write_bytes(gzip.compress(raw))
            main_manifest = app / 'data/manifest.json'
            main_manifest.write_text(json.dumps({'outputs': {'scenarios/test/detail_chunks.manifest.json': {'size_bytes': 0, 'sha256': 'old'}}}))
            result = pack_published_runtime_data(app, byte_exact_paths=['data/exact.json'])
            self.assertEqual(result['gzip_chunk_count'], 1)
            packed_meta = json.loads(manifest_path.read_bytes())['chunks'][0]
            encoded = (app / packed_meta['url']).read_bytes()
            decoded = gzip.decompress(encoded)
            self.assertEqual(decoded, compact_json_bytes(raw))
            self.assertEqual(json.loads(decoded), payload)
            self.assertEqual(packed_meta['byte_size'], len(encoded))
            self.assertEqual(packed_meta['decoded_byte_size'], len(decoded))
            self.assertEqual(packed_meta['cache_byte_size'], len(raw))
            self.assertEqual(packed_meta['sha256'], hashlib.sha256(encoded).hexdigest())
            self.assertEqual(packed_meta['coord_count'], 3)
            self.assertFalse(chunk.exists())
            self.assertFalse(orphan.exists())
            self.assertEqual(exact.read_bytes(), b'{ "untouched": true }\r\n')
            self.assertEqual(gzip.decompress(sidecar_source.with_suffix('.json.gz').read_bytes()), sidecar_source.read_bytes())
            self.assertIn(b'1.234567890123456789e-12', sidecar_source.read_bytes())
            self.assertEqual(json.loads(sidecar_source.read_bytes())['source']['detail_chunk_manifest_sha256'], hashlib.sha256(manifest_path.read_bytes()).hexdigest())
            record = json.loads(main_manifest.read_bytes())['outputs']['scenarios/test/detail_chunks.manifest.json']
            self.assertEqual(record['sha256'], hashlib.sha256(manifest_path.read_bytes()).hexdigest())
            self.assertEqual(record['size_bytes'], manifest_path.stat().st_size)
            # Repeating packing leaves published data and cache weights stable.
            pack_published_runtime_data(app, byte_exact_paths=['data/exact.json'])
            self.assertEqual((app / packed_meta['url']).read_bytes(), encoded)
            self.assertEqual(json.loads(manifest_path.read_bytes())['chunks'][0], packed_meta)


if __name__ == '__main__':
    unittest.main()
