import unittest

import shapely
from shapely.geometry import Point, shape

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.parcel_cartagena import (
    CARTAGENA_CODES,
    CARTAGENA_VP,
    PARENT,
    REMAINDER_CITIES,
    SCENARIOS,
    TURBANA_ANCHOR,
    load_cartagena_rules,
)
from tools.refine_world_parcels import refine


class CartagenaSubdivisionTests(unittest.TestCase):
    def test_reviewed_municipal_regions_and_cities(self):
        rule = load_cartagena_rules()[0]
        coastal, rest = rule["regions"]
        self.assertEqual(rule["maps"], list(SCENARIOS))
        self.assertEqual(set(coastal["units"]), CARTAGENA_CODES)
        self.assertEqual(len(rest["units"]), 44)
        self.assertNotIn("13836", coastal["units"])
        self.assertIn("13836", rest["units"])  # Turbaco, uncertain source province
        self.assertFalse(set(coastal["units"]) & set(rest["units"]))
        masks = [shape(region["geometry"]) for region in rule["regions"]]
        self.assertTrue(shapely.coverage_is_valid(masks))
        main = max(shapely.get_parts(masks[0]), key=lambda part: part.area)
        for coordinate in (CARTAGENA_VP, TURBANA_ANCHOR):
            self.assertTrue(main.covers(Point(coordinate)))
            self.assertFalse(masks[1].covers(Point(coordinate)))
        for coordinate in REMAINDER_CITIES.values():
            self.assertTrue(masks[1].covers(Point(coordinate)))
            self.assertFalse(masks[0].covers(Point(coordinate)))

    def test_refine_preserves_parent_coast_and_connectivity(self):
        rules = load_cartagena_rules()
        full_source = shapely.coverage_union_all([
            shape(region["geometry"]) for region in rules[0]["regions"]
        ])
        # Simulate the old scenario coast which omits the source offshore
        # components. A split must never introduce those source islands.
        parent = max(shapely.get_parts(full_source), key=lambda part: part.area)
        topology = _encode_exact_coverage([PARENT], [parent])
        political = topology["objects"]["political"]
        political["geometries"][0]["properties"].update(name="Bolívar", cntr_code="CO")
        political["computed_neighbors"] = [[]]
        registry = {
            "owners": {PARENT: "COL"},
            "controllers": {PARENT: "COL"},
            "cores": {PARENT: ["COL"]},
        }

        splits, changed = refine(topology, "tno_1962", registry, rules=rules)
        coastal = f"{PARENT}__SPLIT_CARTAGENA"
        rest = f"{PARENT}__SPLIT_BOLIVAR_REST"
        self.assertEqual(splits, {PARENT: [coastal, rest]})
        self.assertCountEqual(changed, [coastal, rest])
        rows = {row["properties"]["id"]: row for row in political["geometries"]}
        pieces = [_decode_geometry(topology, rows[fid]) for fid in (coastal, rest)]
        self.assertTrue(all(piece.is_valid and piece.geom_type == "Polygon" for piece in pieces))
        self.assertLess(parent.symmetric_difference(shapely.union_all(pieces)).area, 1e-10)
        self.assertLess(pieces[0].intersection(pieces[1]).area, 1e-10)
        self.assertTrue(pieces[0].covers(Point(CARTAGENA_VP)))
        self.assertTrue(pieces[0].covers(Point(TURBANA_ANCHOR)))
        for coordinate in REMAINDER_CITIES.values():
            self.assertTrue(pieces[1].covers(Point(coordinate)))
        self.assertTrue(all(row["properties"]["cntr_code"] == "CO" for row in rows.values()))
        self.assertEqual(political["computed_neighbors"], [[1], [0]])
        self.assertEqual(refine(topology, "tno_1962", registry, rules=rules), ({}, []))


if __name__ == "__main__":
    unittest.main()
