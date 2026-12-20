import unittest

import shapely
from shapely.geometry import Point, shape

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.parcel_tolima import (
    GUAMO_VP,
    IBAGUE_CODES,
    IBAGUE_VP,
    LIBANO_VP,
    PARENT,
    SCENARIOS,
    load_tolima_rules,
)
from tools.refine_world_parcels import refine


class TolimaSubdivisionTests(unittest.TestCase):
    def test_reviewed_source_coverage_and_victory_points(self):
        rule = load_tolima_rules()[0]
        west, east = rule["regions"]
        masks = [shape(region["geometry"]) for region in rule["regions"]]
        self.assertEqual(rule["maps"], list(SCENARIOS))
        self.assertEqual(set(west["units"]), IBAGUE_CODES)
        self.assertEqual(len(east["units"]), 39)
        self.assertFalse(set(west["units"]) & set(east["units"]))
        self.assertTrue(shapely.coverage_is_valid(masks))
        self.assertEqual(masks[0].geom_type, "Polygon")
        self.assertTrue(masks[0].covers(Point(IBAGUE_VP)))
        self.assertFalse(masks[1].covers(Point(IBAGUE_VP)))
        for coordinate in (LIBANO_VP, GUAMO_VP):
            self.assertTrue(masks[1].covers(Point(coordinate)))
            self.assertFalse(masks[0].covers(Point(coordinate)))

    def test_refine_preserves_parent_coverage_and_interaction_adjacency(self):
        rules = load_tolima_rules()
        parent = shapely.coverage_union_all([
            shape(region["geometry"]) for region in rules[0]["regions"]
        ])
        topology = _encode_exact_coverage([PARENT], [parent])
        political = topology["objects"]["political"]
        political["geometries"][0]["properties"].update(name="Tolima", cntr_code="CO")
        political["computed_neighbors"] = [[]]
        registry = {
            "owners": {PARENT: "COL"},
            "controllers": {PARENT: "COL"},
            "cores": {PARENT: ["COL"]},
        }

        splits, changed = refine(topology, "tno_1962", registry, rules=rules)
        west, east = f"{PARENT}__SPLIT_IBAGUE", f"{PARENT}__SPLIT_TOLIMA_REST"
        self.assertEqual(splits, {PARENT: [west, east]})
        self.assertCountEqual(changed, [west, east])
        rows = {row["properties"]["id"]: row for row in political["geometries"]}
        pieces = [_decode_geometry(topology, rows[fid]) for fid in [west, east]]
        self.assertTrue(all(piece.is_valid for piece in pieces))
        self.assertLess(parent.symmetric_difference(shapely.union_all(pieces)).area, 1e-10)
        self.assertLess(pieces[0].intersection(pieces[1]).area, 1e-10)
        self.assertTrue(pieces[0].covers(Point(IBAGUE_VP)))
        self.assertTrue(pieces[1].covers(Point(LIBANO_VP)))
        self.assertTrue(pieces[1].covers(Point(GUAMO_VP)))
        self.assertTrue(all(row["properties"]["cntr_code"] == "CO" for row in rows.values()))
        self.assertEqual(topology["objects"]["political"]["computed_neighbors"], [[1], [0]])
        self.assertEqual(refine(topology, "tno_1962", registry, rules=rules), ({}, []))


if __name__ == "__main__":
    unittest.main()
