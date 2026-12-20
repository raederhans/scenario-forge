"""Shell repair should grow a touching district, never an inland namesake."""
import unittest

import geopandas as gpd
import shapely as sh

from map_builder.processors.belarus import _restore_missing_shell_fragments


def districts(records):
    return gpd.GeoDataFrame([
        {"id": name, "admin1_group": group, "geometry": geom,
         "detail_tier": "adm2_hybrid_interior" if name.startswith("BY_INT_") else "adm2_hybrid_border"}
        for name, group, geom in records
    ], crs="EPSG:4326")


class BelarusShellTest(unittest.TestCase):
    def restore(self, rows, fragment):
        source = districts(rows)
        shell = sh.union_all([*source.geometry, fragment])
        coarse = gpd.GeoDataFrame([{"name": "Vitebsk", "geometry": shell}], crs="EPSG:4326")
        result = _restore_missing_shell_fragments(source, shell_geom=shell, coarse_shells=coarse)
        self.assertEqual(set(source.id), set(result.id))
        self.assertTrue(result.is_valid.all())
        self.assertLess(sh.union_all(result.geometry).symmetric_difference(shell).area, 1e-12)
        return dict(zip(result.id, result.geometry))

    def test_adjacent_border_district_gets_strip_even_when_oblast_lookup_disagrees(self):
        rows = [("BY_INT_VITEBSK", "Vitebsk", sh.box(28, 55, 29, 56)),
                ("BY_RAY_A", "Vitebsk", sh.box(27, 55, 28, 56)),
                ("BY_RAY_B", "Grodno", sh.box(26, 55, 27, 56))]
        tip = sh.Polygon([(26, 55), (26, 56), (25.95, 55.5)])
        for order in (rows, rows[::-1]):
            result = self.restore(order, tip)
            self.assertTrue(result["BY_RAY_B"].covers(tip))
            self.assertTrue(result["BY_INT_VITEBSK"].equals(rows[0][2]))
            self.assertEqual(result["BY_RAY_B"].geom_type, "Polygon")

    def test_longer_contact_wins_over_point_and_short_edge(self):
        rows = [("BY_INT_VITEBSK", "Vitebsk", sh.box(28, 55, 29, 56)),
                ("BY_RAY_A", "Vitebsk", sh.box(27, 55, 28, 56)),
                ("BY_RAY_B", "Vitebsk", sh.box(26, 55, 27, 56))]
        tip = sh.box(26.1, 56, 27.1, 56.1)
        result = self.restore(rows, tip)
        self.assertTrue(result["BY_RAY_B"].covers(tip))
        self.assertTrue(result["BY_RAY_A"].equals(rows[1][2]))

    def test_physical_detached_land_kept_without_a_land_bridge(self):
        rows = [("BY_INT_VITEBSK", "Vitebsk", sh.box(28, 55, 29, 56)),
                ("BY_RAY_A", "Vitebsk", sh.box(27, 55, 28, 56))]
        island = sh.box(26.85, 55, 26.89, 55.1)
        result = self.restore(rows, island)
        self.assertTrue(result["BY_RAY_A"].covers(island))
        self.assertEqual(result["BY_RAY_A"].geom_type, "MultiPolygon")
        self.assertFalse(result["BY_RAY_A"].intersects(sh.Point(26.95, 55.05)))
