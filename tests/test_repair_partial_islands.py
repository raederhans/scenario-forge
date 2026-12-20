"""Behavioral regression tests for explicitly reviewed partial maritime islands."""
from __future__ import annotations

import copy
import unittest

import shapely as sh
from shapely.geometry import MultiPolygon, box, mapping, shape

from map_builder.regional_geometry import _encode_exact_coverage, _decode_geometry, _offset_arcs
from tools.repair_partial_islands import load_partial_island_rules, repair_partial_islands, mask_only_island_footprint, resolvable_on_mask_grid, apply_mask_only_island_masks


def fixture(rows):
    topology = _encode_exact_coverage(list(rows), list(rows.values()))
    for row in topology["objects"]["political"]["geometries"]:
        row["properties"].update(name=row["properties"]["id"], cntr_code="CA")
    topology["objects"]["political"]["computed_neighbors"] = [[] for _ in rows]
    return topology


def rule(island, host, expected_rights):
    return {"type": "Feature", "properties": {
        "source_island_key": "independent source", "source_geo_iso2": "CA",
        "source_admin1_id": "CA-001", "source_anchor": list(island.representative_point().coords[0]),
        "scopes": {"modern_world": {"host_feature_id": host, "expected_rights": expected_rights}},
    }, "geometry": mapping(island)}


def rows(topology):
    return {row["properties"]["id"]: row for row in topology["objects"]["political"]["geometries"]}


class RepairPartialIslandsTests(unittest.TestCase):
    rights = {"owners": "CA", "controllers": None, "cores": ["CA"]}
    registry = {"owners": {"host": "CA"}, "cores": {"host": ["CA"]}}

    def test_restore_same_host_without_moving_mainland_or_adding_id(self):
        island = box(3, 0, 4, 1)
        original_island = box(3, 0, 3.25, 1)
        mainland = box(0, 0, 1, 1)
        unrelated = box(6, 0, 7, 1)
        topo = fixture({"host": MultiPolygon([mainland, original_island]), "unrelated": unrelated})
        before = copy.deepcopy(topo)
        config = rule(island, "host", self.rights)
        result, report = repair_partial_islands(topo, "modern_world", self.registry, rules=[config])
        self.assertEqual(topo, before)
        self.assertEqual(list(rows(result)), ["host", "unrelated"])
        self.assertEqual(rows(result)["unrelated"], rows(before)["unrelated"])
        self.assertEqual(rows(result)["host"]["properties"], rows(before)["host"]["properties"])
        self.assertTrue(_decode_geometry(result, rows(result)["host"]).equals(mainland.union(island)))
        self.assertEqual(report["changed_ids"], ["host"])
        self.assertTrue(shape(report["selectable_footprint"]).equals(island))
        replay, repeat = repair_partial_islands(result, "modern_world", self.registry, rules=[config])
        self.assertEqual(replay, result)
        self.assertEqual(repeat["changed_ids"], [])
        self.assertTrue(shape(repeat["selectable_footprint"]).is_empty)

    def test_other_active_or_hidden_island_geometry_is_preserved(self):
        island = box(3, 0, 4, 1)
        topo = fixture({"host": box(3, 0, 3.25, 1), "other": box(3.75, 0, 4, 1)})
        rows(topo)["other"]["properties"]["interactive"] = False
        result, report = repair_partial_islands(topo, "modern_world", self.registry,
                                                rules=[rule(island, "host", self.rights)])
        self.assertEqual(result, topo)
        self.assertEqual(report["changed_ids"], [])
        self.assertEqual(report["skipped"][0]["blocking_ids"], ["other"])

    def test_changed_opening_rights_prevent_the_restore(self):
        island = box(3, 0, 4, 1)
        topo = fixture({"host": box(3, 0, 3.25, 1)})
        registry = {"owners": {"host": "OTHER"}, "cores": self.registry["cores"]}
        result, report = repair_partial_islands(topo, "modern_world", registry,
                                                rules=[rule(island, "host", self.rights)])
        self.assertEqual(result, topo)
        self.assertEqual(report["skipped"][0]["reason"], "reviewed_host_rights_changed")

    def test_one_real_discontinuous_date_line_island_is_restored_on_both_sides(self):
        east, west = box(179.5, 50, 180, 51), box(-180, 50, -179.75, 51)
        island = MultiPolygon([east, west])
        topo = fixture({"host": MultiPolygon([box(179.5, 50, 179.75, 51), box(-180, 50, -179.9, 51)]),
                        "unrelated": box(0, 50, 1, 51)})
        result, report = repair_partial_islands(topo, "modern_world", self.registry,
                                                rules=[rule(island, "host", self.rights)])
        self.assertTrue(_decode_geometry(result, rows(result)["host"]).equals(island))
        self.assertEqual(rows(result)["unrelated"], rows(topo)["unrelated"])
        self.assertEqual(report["changed_ids"], ["host"])

    def test_mask_only_intersection_uses_live_source_and_selectable_host_and_replays(self):
        source = box(3, 0, 4, 1)
        host = box(3, 0, 3.75, 1)
        broad_sea = box(2, -1, 5, 2)
        lake = box(3, 0.25, 3.25, 0.5)
        topology = fixture({"host": host, "unrelated": box(7, 0, 8, 1)})
        encoded = _encode_exact_coverage(["sea", "lake"], [broad_sea, lake])
        offset = len(topology["arcs"])
        topology["arcs"].extend(encoded["arcs"])
        water_rows = encoded["objects"]["political"]["geometries"]
        for item, water_type in zip(water_rows, ["sea", "lake"]):
            item["properties"]["water_type"] = water_type
            item["arcs"] = _offset_arcs(item["arcs"], offset)
        topology["objects"]["water_regions"] = {"type": "GeometryCollection", "geometries": water_rows}
        config = {"type": "Feature", "properties": {
            "source_island_key": "source", "scopes": {"full": {
                "host_feature_id": "host", "water_ids": ["sea", "lake"],
            }},
        }, "geometry": mapping(source)}
        footprint, report = mask_only_island_footprint(
            topology, "full", selectable_ids={"host"}, rules=[config],
        )
        self.assertTrue(footprint.equals(host.difference(lake)))
        self.assertEqual(report["changed_water_ids"], ["sea"])
        repaired, _, settled = apply_mask_only_island_masks(topology, "full", selectable_ids={"host"}, rules=[config])
        self.assertTrue(settled["converged"])
        self.assertEqual(len(settled["passes"]), 1)
        self.assertEqual(repaired["objects"]["political"], topology["objects"]["political"])
        self.assertTrue(_decode_geometry(repaired, repaired["objects"]["water_regions"]["geometries"][1]).equals(lake))
        # The mask-only planner must not continue requesting the same edit.
        again, repeat = mask_only_island_footprint(
            repaired, "full", selectable_ids={"host"}, rules=[config],
        )
        self.assertTrue(again.is_empty)
        self.assertEqual(repeat["changed_water_ids"], [])
        ignored, rejected = mask_only_island_footprint(
            topology, "full", selectable_ids=set(), rules=[config],
        )
        self.assertTrue(ignored.is_empty)
        self.assertEqual(rejected["skipped"][0]["reason"], "host_no_longer_selectable")

    def test_quantized_mask_residual_uses_grid_width_not_area(self):
        transform = {"scale": [0.01, 0.01], "translate": [0, 0]}
        self.assertFalse(resolvable_on_mask_grid(box(0, 0, 100, .01), transform))
        self.assertTrue(resolvable_on_mask_grid(box(0, 0, .1, .1), transform))
        self.assertTrue(resolvable_on_mask_grid(box(0, 0, 100, .01), None))

    def test_published_source_candidates_are_unique_nonoverlapping_physical_islands(self):
        found = load_partial_island_rules()
        keys = [f["properties"]["source_island_key"] for f in found]
        self.assertEqual(len(keys), len(set(keys)))
        geometry = [shape(f["geometry"]) for f in found]
        tree = sh.STRtree(geometry)
        for i, geom in enumerate(geometry):
            self.assertTrue(geom.is_valid)
            self.assertGreaterEqual(found[i]["properties"]["source_area_km2"], 50)
            for j in tree.query(geom, predicate="intersects"):
                if i < j:
                    self.assertLessEqual(geom.intersection(geometry[j]).area, 1e-11)


if __name__ == "__main__":
    unittest.main()
