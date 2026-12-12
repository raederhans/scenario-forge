import unittest

import shapely
from shapely.geometry import Point, shape
from shapely.ops import unary_union

from tools.build_tno_atlantropa_geography import (
    DEFAULT_OUTPUT, LAKE_ID, PILOT, ROOT, SCENARIO, build_geography, load_json,
)
from tools.scenario_topology_decode import topology_object_to_geojson


class AtlantropaGeographyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Exercise the builder and published geometry. Compare geometrically
        # so changes in GEOS ring ordering do not affect the result.
        cls.features = load_json(DEFAULT_OUTPUT)["features"]
        cls.geom = {f["properties"]["id"]: shape(f["geometry"]) for f in cls.features}
        cls.atlas = topology_object_to_geojson(
            load_json(SCENARIO / "scenario_atlantropa.topo.json"), "scenario_atlantropa"
        )["features"]

    def test_publication_matches_current_inputs(self):
        self.assertEqual(len(self.geom), len(self.features))
        rebuilt = build_geography()["features"]
        self.assertEqual({f["properties"]["id"] for f in rebuilt}, self.geom.keys())
        for feature in rebuilt:
            key = feature["properties"]["id"]
            self.assertTrue(self.geom[key].is_valid)
            self.assertTrue(self.geom[key].equals(shape(feature["geometry"])), key)

    def test_shore_reaches_both_sides_of_mediterranean(self):
        shore = self.geom["former_shore"]
        for point in ((-4.4, 36.7), (10.3, 36.8), (12.52, 44.97), (13.77, 45.65)):
            self.assertLess(shore.distance(Point(point)), 0.06)
        self.assertGreater(shore.distance(Point(12.75, 44.76)), 0.2)

    def test_joined_channels_run_from_real_rivers_to_the_existing_lake(self):
        g = self.geom
        for feature in load_json(ROOT / "data/global_rivers.geojson")["features"]:
            name = feature["properties"]["name"]
            if name in ("Po", "Adige"):
                source = shape(feature["geometry"])
                self.assertTrue(source.touches(g[name.lower()]))
        junction = Point(g["lower_po"].coords[0])
        self.assertEqual(Point(g["po"].coords[-1]), junction)
        self.assertEqual(Point(g["adige"].coords[-1]), junction)
        self.assertEqual(Point(g["lower_po"].coords[-1]), g["lagoon_gate"])
        self.assertEqual(Point(g["lagoon_outlet"].coords[0]), g["lagoon_gate"])
        self.assertTrue(g["lagoon_outlet"].touches(g["ravenna"]))
        self.assertTrue(g["port_basin"].touches(g["po"]))
        self.assertTrue(g["port_basin"].touches(g["po_port"]))
        lake = next(shape(f["geometry"]) for f in self.atlas if f["properties"]["id"] == LAKE_ID)
        self.assertLess(g["ravenna"].symmetric_difference(lake).area, 0.000002)

    def test_rail_connections_and_land_use(self):
        patches = {
            f["properties"]["id"]: shape(f["geometry"])
            for f in load_json(SCENARIO / "urban_overlays.geojson")["features"]
        }
        railway = load_json(ROOT / "data/transport_layers/tno_era_rail/era_rail.geojson")
        lines = [shape(f["geometry"]) for f in railway["features"] if f["geometry"]["type"] == "LineString"]
        network = unary_union([line for line in lines if PILOT.intersects(line)])
        water = unary_union([
            shape(f["geometry"]) for f in self.atlas if f["properties"]["atl_render_layer"] in {"shoal", "water"}
        ])
        zones = []
        towns = []
        tracks = []
        for feature in self.features:
            props = feature["properties"]
            geometry = self.geom[props["id"]]
            if props["kind"] == "town":
                self.assertTrue(patches[props["urban_id"]].contains(geometry))
                towns.append(geometry)
            if props["kind"] == "rail":
                self.assertTrue(geometry.disjoint(water))
                tracks.append(geometry)
            if props["layer"] == "landUse":
                self.assertLess(geometry.intersection(water).area, 1e-8)
                self.assertTrue(geometry.contains(Point(props["anchor"])))
                zones.append(geometry)
        self.assertGreaterEqual(len(towns), 4)
        self.assertGreaterEqual(len(zones), 5)
        self.assertAlmostEqual(sum(z.area for z in zones), unary_union(zones).area, places=7)
        # Grow the railway from its actual branches, never treating standalone
        # line fragments near a town as a connection to the existing system.
        for _ in range(len(tracks)):
            network = shapely.union_all([network, *(t for t in tracks if network.distance(t) < 1e-6)])
        for town in towns:
            self.assertLess(network.distance(town), 1e-6)


if __name__ == "__main__":
    unittest.main()
