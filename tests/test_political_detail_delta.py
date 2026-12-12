import json
from pathlib import Path
import tempfile
import unittest

from tools.political_detail_delta import pack_political_detail_deltas
from tools.scenario_chunk_format import decode_political_chunk, feature_collection_to_topology


def feature(feature_id, width):
    ring = [[i * width / 64, 0] for i in range(65)] + [[width, 1], [0, 1], [0, 0]]
    return {"type": "Feature", "id": 42, "properties": {"id": feature_id, "name": feature_id},
            "geometry": {"type": "Polygon", "coordinates": [ring]}}


class PoliticalDetailDeltaTest(unittest.TestCase):
    def setUp(self):
        runtime = Path(__file__).resolve().parents[1] / ".runtime" / "tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(dir=runtime)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.path = self.root / "data/scenarios/tno_1962/detail_chunks.manifest.json"
        folder = self.path.parent / "chunks"
        folder.mkdir(parents=True)
        self.world = folder / "coarse.json"
        self.part = folder / "detail.json"
        self.manifest = {"chunks": [
            {"id": "world", "url": self.world.relative_to(self.root).as_posix(), "layer": "political",
             "lod": "coarse", "global_coverage": True, "data_format": "topojson"},
            {"id": "part", "url": self.part.relative_to(self.root).as_posix(), "layer": "political",
             "lod": "detail", "data_format": "geojson", "feature_count": 3},
        ]}
        self.base = feature_collection_to_topology({
            "type": "FeatureCollection", "features": [feature("A", 1), feature("B", 2)]})
        self.detail = {"type": "FeatureCollection", "bbox": [0, 0, 3, 1],
                       "features": [feature("B", 3), feature("A", 1), feature("C", 1)]}
        self.detail["features"][1]["id"] = 98
        self.detail["features"][1]["properties"]["name"] = "另一种名称"
        self.world.write_text(json.dumps(self.base), encoding="utf8")
        self.part.write_text(json.dumps(self.detail), encoding="utf8")

    def test_only_equal_geometry_with_the_same_id_becomes_a_reference(self):
        stats = pack_political_detail_deltas(self.root, self.path, self.manifest)
        self.assertEqual(stats["referenced_geometries"], 1)
        base, detail = self.manifest["chunks"]
        self.assertEqual(detail["delta_base_id"], base["id"])
        self.assertEqual(detail["data_format"], "political-detail-delta-v1")
        self.assertEqual(detail["feature_count"], 3)
        topology = json.loads(self.world.read_bytes())
        wire = json.loads(self.part.read_bytes())
        for record in [topology, detail, wire]:
            self.assertEqual(record["geometry_set_id"], base["geometry_set_id"])
        self.assertEqual((wire["version"], wire["base_id"], wire["chunk_id"]), (1, "world", "part"))
        row = wire["collection"]["features"][1]
        self.assertEqual(row["geometry"], 0)
        row["geometry"] = decode_political_chunk(topology)["features"][row["geometry"]]["geometry"]
        self.assertEqual(wire["collection"], self.detail)
        self.assertIsNone(pack_political_detail_deltas(self.root, self.path, self.manifest))

    def test_excluded_files_and_missing_dependencies_leave_wire_unchanged(self):
        for excluded in [{self.path}, {self.world}, {self.part}]:
            self.assertIsNone(pack_political_detail_deltas(self.root, self.path, self.manifest, excluded))
        self.manifest["chunks"][0]["global_coverage"] = False
        self.assertIsNone(pack_political_detail_deltas(self.root, self.path, self.manifest))
        self.assertEqual(json.loads(self.world.read_bytes()), self.base)
        self.assertEqual(json.loads(self.part.read_bytes()), self.detail)

    def test_invalid_base_and_out_of_scope_urls_are_rejected(self):
        self.base["objects"]["political"]["geometries"][1]["properties"]["id"] = "A"
        self.world.write_text(json.dumps(self.base), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "duplicate"):
            pack_political_detail_deltas(self.root, self.path, self.manifest)
        self.manifest["chunks"][0]["url"] = "data/not-a-chunk.json"
        with self.assertRaisesRegex(ValueError, "outside"):
            pack_political_detail_deltas(self.root, self.path, self.manifest)
