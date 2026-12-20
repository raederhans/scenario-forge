import copy
import json
from pathlib import Path
import unittest

import shapely
from shapely.geometry import box, shape, Polygon

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage, _offset_arcs
from tools.restore_parcel_islands import island_components, restore_islands, source_feature, source_inventory
from tools.reconcile_parcel_island_masks import reconcile_island_masks


def fixture_topology(rows):
    topology = _encode_exact_coverage([fid for fid, _ in rows], [geom for _, geom in rows])
    political = topology["objects"]["political"]
    for item in political["geometries"]:
        item["properties"].update(name=item["properties"]["id"], cntr_code="CA")
    political["computed_neighbors"] = [[] for _ in rows]
    return topology


def add_mask(topology, name, polygons, props=None):
    encoded = _encode_exact_coverage([str(i) for i in range(len(polygons))], polygons)
    offset = len(topology["arcs"])
    topology["arcs"].extend(encoded["arcs"])
    rows = encoded["objects"]["political"]["geometries"]
    for i, row in enumerate(rows):
        row["arcs"] = _offset_arcs(row["arcs"], offset)
        if props:
            row["properties"] = props[i]
    topology["objects"][name] = {"type": "GeometryCollection", "geometries": rows}


def candidates(*features):
    return {"type": "FeatureCollection", "features": list(features)}


class RestoreIslandsTests(unittest.TestCase):
    def test_append_preserves_existing_and_updates_neighbors(self):
        old_land = box(0, 0, 2, 2)
        topology = fixture_topology([("old", old_land)])
        before = copy.deepcopy(topology)
        a = source_feature("a", box(4, 0, 5, 1), "CA", "Island A", {"base"}, "test", source_id="x")
        b = source_feature("b", box(5, 0, 6, 1), "CA", "Island B", {"base"}, "test", source_id="y")
        bad = source_feature("occupied", box(1, 1, 2, 2), "CA", "Occupied", {"base"}, "test", source_id="z")
        result, report = restore_islands(topology, "base", inventory=candidates(a, b, bad))
        self.assertEqual(report["added_ids"], ["a", "b"])
        self.assertEqual([f["id"] for f in report["skipped"]], ["occupied"])
        self.assertEqual(topology, before)
        rows = result["objects"]["political"]["geometries"]
        self.assertEqual(rows[0], before["objects"]["political"]["geometries"][0])
        self.assertTrue(_decode_geometry(result, rows[0]).equals(old_land))
        self.assertEqual(result["objects"]["political"]["computed_neighbors"], [[], [2], [1]])
        second, again = restore_islands(result, "base", inventory=candidates(a, b, bad))
        self.assertEqual(again["changed_ids"], [])
        self.assertEqual(second, result)

    def test_blank_extends_existing_island_and_retains_geography(self):
        old = fixture_topology([("BLANK_SOURCE_NE_X", box(0, 0, 1, 1))])
        del old["objects"]["political"]["geometries"][0]["properties"]["cntr_code"]
        source = "blank_map_and_natural_earth_10m_admin1"
        extension = source_feature("BLANK_SOURCE_NE_X", box(0, 0, 2, 1), "KI",
                                   "Existing island", {"blank_base"}, source, source_id="X")
        new = source_feature("ISLAND_NE_OTHER", box(4, 0, 5, 1), "KI",
                             "New island", {"blank_base"}, source, source_id="Y")
        result, report = restore_islands(old, "blank_base", inventory=candidates(extension, new))
        self.assertEqual(report["added_ids"], ["ISLAND_NE_OTHER"])
        self.assertEqual(report["changed_ids"], ["BLANK_SOURCE_NE_X", "ISLAND_NE_OTHER"])
        rows = result["objects"]["political"]["geometries"]
        self.assertTrue(_decode_geometry(result, rows[0]).equals(box(0, 0, 2, 1)))
        self.assertNotIn("cntr_code", rows[1]["properties"])
        self.assertEqual(rows[1]["properties"]["source_geo_iso2"], "KI")

    def test_legacy_makira_restoration_finishes_on_first_pass(self):
        fixture = Path(__file__).parent / "fixtures/parcel_island_makira_legacy.geojson"
        feature = json.loads(fixture.read_text(encoding="utf-8"))
        fid = feature["properties"]["id"]
        source = next(item for item in source_inventory()["features"] if item["properties"]["id"] == fid)
        old = fixture_topology([(fid, shape(feature["geometry"]))])
        inventory = candidates(source)
        first, report = restore_islands(old, "blank_base", inventory=inventory)
        self.assertEqual(report["changed_ids"], [fid])
        actual = _decode_geometry(first, first["objects"]["political"]["geometries"][0])
        self.assertTrue(shape(source["geometry"]).difference(actual).is_empty)
        second, report = restore_islands(first, "blank_base", inventory=inventory)
        self.assertEqual(report["changed_ids"], [])
        self.assertEqual(first, second)

    def test_reviewed_tendra_island_keeps_the_existing_cross_bookmark_id(self):
        feature = next(
            row for row in source_inventory()["features"]
            if row["properties"]["id"] == "UA_PRIMARY_GAP_1"
        )
        topo = fixture_topology([("unrelated", box(0, 0, 1, 1))])
        for scope in ("hoi4_1936", "hoi4_1939"):
            recovered, report = restore_islands(topo, scope, inventory=candidates(feature))
            self.assertEqual(report["added_ids"], ["UA_PRIMARY_GAP_1"])
            self.assertEqual(report["restored"][0]["host_feature_id"], "UA_RAY_74538382B87705908812983")
            self.assertTrue(_decode_geometry(recovered, recovered["objects"]["political"]["geometries"][-1]).equals(shape(feature["geometry"])))
            replay, report = restore_islands(recovered, scope, inventory=candidates(feature))
            self.assertEqual(report["changed_ids"], [])
            self.assertEqual(replay, recovered)
        for scope in ("modern_world", "blank_base", "tno_1962"):
            unchanged, report = restore_islands(topo, scope, inventory=candidates(feature))
            self.assertEqual(report["changed_ids"], [])
            self.assertEqual(unchanged, topo)

    def test_reviewed_chukotka_island_uses_historical_inheritance_host(self):
        fid = "ISLAND_NE_RUS_2321_6323d9d673d2"
        feature = next(f for f in source_inventory()["features"] if f["properties"]["id"] == fid)
        topo = fixture_topology([("unrelated", box(0, 0, 1, 1))])
        for scope in ("hoi4_1936", "hoi4_1939"):
            _, report = restore_islands(topo, scope, inventory=candidates(feature))
            self.assertEqual(report["added_ids"], [fid])
            self.assertEqual(report["restored"][0]["host_feature_id"], "RU_RAY_50074027B76144209526439")
        _, modern = restore_islands(topo, "modern_world", inventory=candidates(feature))
        self.assertEqual(modern["added_ids"], [fid])
        self.assertEqual(modern["restored"][0]["host_feature_id"], "RU_ARCTIC_FB_002")

    def test_date_line_components_keep_both_sides_of_the_same_island(self):
        east = box(179, -17, 180, -16.5)
        west = box(-180, -17, -179.8, -16.5)
        result = island_components(shapely.union_all([east, west, box(150, 0, 151, 1)]))
        self.assertEqual(len(result), 2)
        self.assertTrue(any(geom.equals(shapely.union_all([east, west])) for geom in result))

    def test_reviewed_inventory_has_unique_valid_nonoverlapping_footprints(self):
        data = source_inventory()
        features = data["features"]
        ids = [feature["properties"]["id"] for feature in features]
        self.assertEqual(len(ids), len(set(ids)))
        geom = [shape(feature["geometry"]) for feature in features]
        tree = shapely.STRtree(geom)
        for i, rv in enumerate(geom):
            self.assertTrue(rv.is_valid and rv.area > 0, ids[i])
            for j in tree.query(rv, predicate="intersects"):
                if i < j:
                    self.assertLessEqual(rv.intersection(geom[j]).area, 1e-11, (ids[i], ids[j]))
            properties = features[i]["properties"]
            if properties["source"] == "natural_earth_10m_admin1_and_land":
                for scope in {"hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919"} & set(properties["scopes"]):
                    self.assertTrue(properties["host_evidence"][scope]["feature_id"])


class IslandMaskTests(unittest.TestCase):
    def make_masks(self):
        original_land = box(2, 2, 4, 4)
        outer = box(0, 0, 10, 10)
        sea = outer.difference(original_land)
        topology = fixture_topology([("old", original_land)])
        add_mask(topology, "land", [original_land])
        add_mask(topology, "ocean", [sea])
        properties = {"id": "ocean", "water_type": "ocean"}
        add_mask(topology, "water_regions", [sea], [properties])
        external = {"type": "FeatureCollection", "features": [
            {"type": "Feature", "properties": properties,
             "geometry": shapely.geometry.mapping(sea)}
        ]}
        return topology, original_land, outer, external

    def test_mask_updates_cover_land_and_remove_water_without_global_rebuild(self):
        topo, land, outer, external = self.make_masks()
        footprint = shapely.union_all([box(3, 3, 5, 5), box(7, 7, 8, 8)])
        edited, water, report = reconcile_island_masks(topo, footprint, external_water=external)
        expect_land = land.union(footprint)
        expect_water = outer.difference(expect_land)
        for name, expected in (("land", expect_land), ("ocean", expect_water), ("water_regions", expect_water)):
            actual = shapely.union_all([_decode_geometry(edited, row) for row in edited["objects"][name]["geometries"]])
            self.assertTrue(actual.equals(expected), name)
        self.assertEqual(report["water_regions"]["changed_water_ids"], ["ocean"])
        self.assertTrue(shape(water["features"][0]["geometry"]).equals(expect_water))
        self.assertTrue(_decode_geometry(edited, edited["objects"]["political"]["geometries"][0]).equals(land))

    def test_quantized_primary_retains_grid_and_unrelated_political_geometry(self):
        topology, original_land, outer, _ = self.make_masks()
        for i, arc in enumerate(topology["arcs"]):
            previous = (0, 0)
            encoded = []
            for coord in arc:
                point = tuple(map(round, coord))
                encoded.append([point[0] - previous[0], point[1] - previous[1]])
                previous = point
            topology["arcs"][i] = encoded
        topology["transform"] = {"scale": [1, 1], "translate": [0, 0]}
        edited, _, _ = reconcile_island_masks(topology, box(7, 7, 8, 8))
        self.assertEqual(edited["transform"], topology["transform"])
        from map_builder.regional_geometry import _absolute_topology
        absolute = _absolute_topology(edited)
        self.assertTrue(_decode_geometry(absolute, absolute["objects"]["political"]["geometries"][0]).equals(original_land))
        ocean = _decode_geometry(absolute, absolute["objects"]["ocean"]["geometries"][0])
        self.assertTrue(ocean.equals(outer.difference(original_land.union(box(7, 7, 8, 8)))))


if __name__ == "__main__":
    unittest.main()
