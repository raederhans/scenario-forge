import json
from pathlib import Path
import unittest

from shapely.geometry import Polygon, box, mapping, shape
from shapely.ops import unary_union

from tools.build_tno_atlantropa_urban import (
    DEFAULT_ATLANTROPA,
    DEFAULT_OLD_LAND,
    DEFAULT_OUTPUT,
    DEFAULT_URBAN,
    load_inputs,
    polygon_parts,
    refresh_overlays,
)

# Rounded output may move a vertex by ~6 m; allow that, nothing more.
EDGE_TOLERANCE_DEG = 2e-4


class TnoAtlantropaUrbanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.features = json.loads(Path(DEFAULT_OUTPUT).read_bytes())["features"]
        cls.layers, cls.old_land, _, _ = load_inputs(DEFAULT_ATLANTROPA, DEFAULT_OLD_LAND, DEFAULT_URBAN)
        cls.hosts = {feature_id: geometry for feature_id, _, geometry in cls.layers["land"]}

    def test_features_have_unique_ids_and_existing_atlantropa_owners(self):
        features = self.features
        self.assertGreater(len(features), 50)
        ids = [feature["properties"]["id"] for feature in features]
        self.assertEqual(len(ids), len(set(ids)))
        for feature in features:
            props = feature["properties"]
            self.assertTrue(props["id"].startswith("UA_ATL_"))
            self.assertIn(props["country_owner_id"], self.hosts)
            self.assertEqual(props["country_owner_code"], "ATL")
            self.assertEqual(props["featurecla"], "Urban area")
            self.assertGreater(props["area_sqkm"], 0)

    def test_refresh_clips_only_changed_host_and_preserves_ids(self):
        host = box(3.0, 39.8, 3.10, 39.9)
        layers = {"land": [("ATL", {}, host)], "shoal": [], "water": []}

        def patch(feature_id, geometry):
            return {"type": "Feature",
                    "properties": {"id": feature_id, "country_owner_id": "ATL", "area_sqkm": 40},
                    "geometry": mapping(geometry)}

        intact = patch("UA_ATL_intact", box(3.005, 39.805, 3.03, 39.83))
        previous = patch("UA_ATL_reviewed", box(3.04, 39.82, 3.12, 39.88))
        collection = {"type": "FeatureCollection", "features": [intact, previous]}
        revised, report = refresh_overlays(collection, layers, Polygon())
        self.assertEqual(report["changed_ids"], ["UA_ATL_reviewed"])
        self.assertEqual(revised["features"][0], intact)
        refreshed = revised["features"][1]
        self.assertEqual(refreshed["properties"]["id"], previous["properties"]["id"])
        self.assertEqual(refreshed["properties"]["country_owner_id"], "ATL")
        self.assertTrue(host.contains(shape(refreshed["geometry"])))
        self.assertGreater(refreshed["properties"]["area_sqkm"], 0)
        replay, replay_report = refresh_overlays(revised, layers, Polygon())
        self.assertEqual(replay, revised)
        self.assertEqual(replay_report["changed_ids"], [])

    def test_geometry_stays_on_new_land_of_its_host(self):
        blocked = unary_union([geometry for _, _, geometry in self.layers["shoal"] + self.layers["water"]])
        for feature in self.features:
            geometry = shape(feature["geometry"])
            self.assertTrue(geometry.is_valid, feature["properties"]["id"])
            for part in polygon_parts(geometry):
                self.assertFalse(part.exterior.is_ccw)
            host = self.hosts[feature["properties"]["country_owner_id"]]
            self.assertTrue(host.buffer(EDGE_TOLERANCE_DEG).contains(geometry), feature["properties"]["id"])
            self.assertLess(geometry.intersection(self.old_land).area, geometry.area * 0.01)
            self.assertLess(geometry.intersection(blocked).area, geometry.area * 0.01)


if __name__ == "__main__":
    unittest.main()
