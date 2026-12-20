import gzip
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools import build_pages_dist
from tools.political_chunk_binary import encode_political_topology, pack_political_base_chunks
from tools.runtime_json_packing import pack_published_runtime_data


ROOT = Path(__file__).resolve().parents[1]


class PoliticalChunkBinaryTests(unittest.TestCase):
    def test_shared_topologies_keep_lossless_gzip_json_and_verify_optional_delivery(self):
        runtime = ROOT / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as directory:
            app = Path(directory)
            data = app / "data"
            data.mkdir()
            (data / "runtime_asset_registry.json").write_text('{"assets":{}}')
            (data / "manifest.json").write_text('{"outputs":{}}')
            ring = [[-180 + i * (360 / 99_999), -89.9825 + i * (173.5821 / 99_999)]
                    for i in range(1200)]
            for key in ("na_v2", "runtime_political_v1"):
                geometry = {"type": "Polygon", "arcs": [[0]], "properties": {"id": key}}
                objects = {"political": {"type": "GeometryCollection", "geometries": [geometry],
                                         "computed_neighbors": [[]]}}
                if key == "na_v2":
                    objects["rivers"] = {"type": "LineString", "arcs": [-1], "properties": {"name": "River"}}
                topology = {"type": "Topology", "objects": objects, "arcs": [ring],
                            "political_precision_feature_ids": [key], "bbox": [-180, -90, 180, 90]}
                (data / f"europe_topology.{key}.json").write_text(json.dumps(topology))
            packed = pack_published_runtime_data(app)["shared_topologies"]
            self.assertEqual(len(packed), 2)
            for url, variant in packed.items():
                self.assertFalse((app / url).exists())
                self.assertEqual(hashlib.sha256(gzip.decompress((app / (url + ".gz")).read_bytes())).hexdigest(),
                                 variant["base_sha256"])
                self.assertFalse((app / url).with_suffix(".pgeom.gz").exists())
            with patch.object(build_pages_dist, "APP_DIST_ROOT", app):
                self.assertEqual(build_pages_dist.validate_shared_topology_delivery(),
                                 {"app/" + item["url"] for item in packed.values()})
                subprocess.run(["node", "tests/helpers/shared_topology_delivery.mjs", str(app)],
                               cwd=ROOT, check=True)
                (app / variant["url"]).write_bytes(b"broken")
                with self.assertRaisesRegex(ValueError, "size or encoding mismatch"):
                    build_pages_dist.validate_shared_topology_delivery()

    def test_standalone_manifests_publish_only_their_own_smaller_binary_and_refresh_hash(self):
        runtime = ROOT / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as directory:
            app = Path(directory)
            payload = {"type": "Topology", "objects": {"political": {"type": "GeometryCollection", "geometries": [
                {"id": "a", "type": "Polygon", "arcs": [[0]]}]}},
                "arcs": [[[i / 1_000_000, (i % 5) / 10] for i in range(1_000)] + [[0, 0]]],
                "political_precision_feature_ids": ["a"]}
            originals = {}
            for scenario in ("modern_world", "blank_base", "rcw_1919", "other"):
                folder = app / "data/scenarios" / scenario
                folder.mkdir(parents=True)
                original = folder / "runtime_topology.topo.json"
                local = dict(payload)
                if scenario == "modern_world":
                    local["arcs"] = [[[-180 + (i * 79 % 1000) * (360 / 99_999), i % 7] for i in range(10_000)] + [[-180, 0]]]
                original.write_bytes(json.dumps(local).encode())
                originals[scenario] = original
                (folder / "manifest.json").write_bytes(json.dumps({
                    "runtime_topology_url": original.relative_to(app).as_posix(),
                    "source": {"runtime_topology_sha256": "0" * 64, "canonical_runtime_topology_sha256": "1" * 64},
                }).encode())
            packed = pack_published_runtime_data(app)["standalone_political_topologies"]
            self.assertEqual(set(packed), {"modern_world", "blank_base", "rcw_1919"})
            self.assertTrue(originals["other"].exists())
            for scenario in packed:
                original = originals[scenario]
                self.assertFalse(original.exists())
                manifest = json.loads((original.parent / "manifest.json").read_bytes())
                target = app / manifest["runtime_topology_url"]
                self.assertEqual(target, original.with_suffix(".pgeom.gz"))
                self.assertEqual("political_topology_v2" in manifest, scenario == "modern_world")
                self.assertEqual(hashlib.sha256(target.read_bytes()).hexdigest(), manifest["runtime_topology_delivery_sha256"])
                self.assertEqual(manifest["source"]["runtime_topology_sha256"], "0" * 64)
                self.assertEqual(manifest["source"]["canonical_runtime_topology_sha256"], "1" * 64)
            self.assertFalse(pack_published_runtime_data(app)["standalone_political_topologies"])
            entries = [{"scenario_id": key, "manifest_url": f"data/scenarios/{key}/manifest.json"} for key in packed]
            (app / "data/scenarios/index.json").write_bytes(json.dumps({"scenarios": entries}).encode())
            with patch.object(build_pages_dist, "APP_DIST_ROOT", app):
                build_pages_dist.validate_dist_scenario_startup_urls()
                target.write_bytes(target.read_bytes()[:-1])
                with self.assertRaisesRegex(ValueError, "digest mismatch"):
                    build_pages_dist.validate_dist_scenario_startup_urls()

    def test_publish_and_decode_both_loaders_with_protected_coordinates(self):
        ring = [[round(2 * math.cos(i * 0.0006), 6), round(2 * math.sin(i * 0.0006), 6)]
                for i in range(10_000)]
        self._roundtrip(ring, 1)

    def test_grid_predictions_require_bit_exact_matches_and_keep_literal_outliers(self):
        ring = [[-180 + i * (360 / 99_999), -89.9825 + i * (173.5821 / 99_999)]
                for i in range(10_000)]
        ring[5][0] = math.nextafter(ring[5][0], math.inf)
        ring[6][0] = -179.9999999
        ring[7][0] = 179.9999999  # decimal delta exceeds a uint32 token
        self._roundtrip(ring, 2)

    def _roundtrip(self, ring, version):
        runtime = ROOT / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as directory:
            app = Path(directory)
            scenario = app / "data/scenarios/tno_1962"
            chunks = scenario / "chunks"
            chunks.mkdir(parents=True)
            path = chunks / "political.coarse.r0c0.json"
            ring[10][1] = 0.012000000000000009
            ring[11][1] = 0.012000000000000011
            ring.append(ring[0])
            topology = {
                "type": "Topology", "geometry_set_id": "example-base", "arcs": [ring[:5001], ring[5000:]],
                "objects": {"political": {"type": "GeometryCollection", "geometries": [
                    {"type": "Polygon", "properties": {"id": "ABC", "name": "山河"}, "arcs": [[-2, -1]]}
                ]}},
            }
            raw = json.dumps(topology, ensure_ascii=False, separators=(",", ":")).encode()
            path.write_bytes(raw)
            chunk = {"id": "base", "geometry_set_id": "example-base", "layer": "political", "lod": "coarse", "global_coverage": True,
                     "url": path.relative_to(app).as_posix(), "data_format": "topojson",
                     "cache_byte_size": len(raw) + 17}
            manifest = {"chunks": [chunk]}
            manifest_path = scenario / "detail_chunks.manifest.json"
            self.assertEqual(pack_political_base_chunks(app, manifest_path, manifest, {path})["gzip_chunk_count"], 0)
            stats = pack_political_base_chunks(app, manifest_path, manifest)
            self.assertEqual(stats["gzip_chunk_count"], 1)
            self.assertEqual(chunk["data_format"], "political-topology-v1")
            self.assertEqual(app / chunk["url"], path.with_suffix(".pgeom.gz"))
            self.assertEqual(gzip.decompress((app / chunk["url"]).read_bytes()), encode_political_topology(topology))
            self.assertEqual(chunk["cache_byte_size"], len(raw) + 17)
            self.assertEqual("political_topology_v2" in chunk, version == 2)
            with patch.object(build_pages_dist, "APP_DIST_ROOT", app):
                build_pages_dist._validate_political_topology_options(chunk)
                if version == 2:
                    variant = chunk["political_topology_v2"]
                    for key, value in (("geometry_set_id", "stale"), ("base_sha256", "0" * 64),
                                       ("decoded_byte_size", 1), ("url", "other.v2.pgeom.gz")):
                        with self.assertRaises(ValueError):
                            build_pages_dist._validate_political_topology_options(
                                dict(chunk, political_topology_v2={**variant, key: value}))
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            chunk = chunk.get("political_topology_v2", chunk)
            packed = app / chunk["url"]
            self.assertEqual(chunk["data_format"], f"political-topology-v{version}")
            encoded = packed.read_bytes()
            self.assertEqual(gzip.decompress(encoded)[:4], f"PGT{version}".encode())
            with patch.object(build_pages_dist, "APP_DIST_ROOT", app):
                build_pages_dist._validate_political_topology_delivery(chunk["url"], chunk["sha256"], chunk=chunk)
                wrong = dict(chunk, data_format=f"political-topology-v{3 - version}")
                with self.assertRaisesRegex(ValueError, "format"):
                    build_pages_dist._validate_political_topology_delivery(chunk["url"], chunk["sha256"], chunk=wrong)
                wrong_header = gzip.compress(f"PGT{3 - version}".encode() + gzip.decompress(encoded)[4:])
                packed.write_bytes(wrong_header)
                with self.assertRaisesRegex(ValueError, "header"):
                    build_pages_dist._validate_political_topology_delivery(
                        chunk["url"], hashlib.sha256(wrong_header).hexdigest(), chunk=dict(chunk, byte_size=len(wrong_header))
                    )
                packed.write_bytes(encoded)
            self.assertLess(len(encoded), len(gzip.compress(raw, compresslevel=6)))
            self.assertEqual(chunk["byte_size"], len(encoded))
            self.assertEqual(chunk["decoded_byte_size"], len(gzip.decompress(encoded)))
            self.assertEqual(chunk["sha256"], hashlib.sha256(encoded).hexdigest())
            self.assertEqual(pack_political_base_chunks(app, manifest_path, manifest)["gzip_chunk_count"], 0)
            subprocess.run(["node", "tests/helpers/political_chunk_binary_roundtrip.mjs", str(path), str(packed), str(manifest_path), str(app)],
                           cwd=ROOT, check=True, timeout=30)

    def test_ineligible_shapes_keep_the_json_representation(self):
        for point in [[0, -0.0], [1, 2, 3], [True, 0], [None, 0]]:
            self.assertIsNone(encode_political_topology({"type": "Topology", "arcs": [[[0, 1], point]]}))
        self.assertIsNone(encode_political_topology({"type": "Topology", "transform": {}, "arcs": [[[1, 0], [2, 1]]]}))

    def test_path_cannot_escape_its_scenario(self):
        app = ROOT / ".runtime/tmp"
        manifest = {"chunks": [{"layer": "political", "lod": "coarse", "global_coverage": True,
                                "data_format": "topojson", "url": "data/scenarios/other/chunks/chunk.json"}]}
        with self.assertRaisesRegex(ValueError, "escapes"):
            pack_political_base_chunks(app, app / "data/scenarios/tno_1962/detail_chunks.manifest.json", manifest)
