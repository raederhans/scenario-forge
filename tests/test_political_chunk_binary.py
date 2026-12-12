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
                original.write_bytes(json.dumps(payload).encode())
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
        runtime = ROOT / ".runtime/tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=runtime) as directory:
            app = Path(directory)
            scenario = app / "data/scenarios/tno_1962"
            chunks = scenario / "chunks"
            chunks.mkdir(parents=True)
            path = chunks / "political.coarse.r0c0.json"
            ring = [[round(2 * math.cos(i * 0.0006), 6), round(2 * math.sin(i * 0.0006), 6)]
                    for i in range(10_000)]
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
            chunk = {"layer": "political", "lod": "coarse", "global_coverage": True,
                     "url": path.relative_to(app).as_posix(), "data_format": "topojson",
                     "cache_byte_size": len(raw) + 17}
            manifest = {"chunks": [chunk]}
            manifest_path = scenario / "detail_chunks.manifest.json"
            self.assertEqual(pack_political_base_chunks(app, manifest_path, manifest, {path})["gzip_chunk_count"], 0)
            stats = pack_political_base_chunks(app, manifest_path, manifest)
            self.assertEqual(stats["gzip_chunk_count"], 1)
            packed = app / chunk["url"]
            encoded = packed.read_bytes()
            self.assertLess(len(encoded), len(gzip.compress(raw, compresslevel=6)))
            self.assertEqual(chunk["byte_size"], len(encoded))
            self.assertEqual(chunk["decoded_byte_size"], len(gzip.decompress(encoded)))
            self.assertEqual(chunk["sha256"], hashlib.sha256(encoded).hexdigest())
            self.assertEqual(chunk["cache_byte_size"], len(raw) + 17)
            self.assertEqual(pack_political_base_chunks(app, manifest_path, manifest)["gzip_chunk_count"], 0)
            subprocess.run(["node", "tests/helpers/political_chunk_binary_roundtrip.mjs", str(path), str(packed)],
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
