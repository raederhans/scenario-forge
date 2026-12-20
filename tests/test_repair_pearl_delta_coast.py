"""Behavioral checks for the surveyed Pearl River Delta coastal correction."""
from __future__ import annotations

import copy
import unittest

import shapely
from shapely.geometry import Point, box, mapping

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.repair_pearl_delta_coast import (
    HK_FALLBACK, MACAO, MACAO_MISREGISTERED, SHENZHEN, ZHUHAI,
    load_pearl_delta_rules, repair_pearl_delta_coast, source_domains,
)


HK_A = "HK_ADM1_HKG-5153"
HK_B = "HK_ADM1_HKG-5154"


def fixture(rows):
    topo = _encode_exact_coverage(list(rows), list(rows.values()))
    for item in topo["objects"]["political"]["geometries"]:
        item["properties"]["name"] = item["properties"]["id"]
    topo["objects"]["political"]["computed_neighbors"] = [[] for _ in rows]
    return topo


def feature(fid, role, geom, **props):
    return {"type": "Feature", "properties": {"id": fid, "role": role, **props}, "geometry": mapping(geom)}


def geometry(topology):
    return {row["properties"]["id"]: _decode_geometry(topology, row)
            for row in topology["objects"]["political"]["geometries"]}


class RepairPearlDeltaTests(unittest.TestCase):

    def test_restores_admin_faces_keeps_fallback_and_returns_misregistered_mainland(self):
        first, second, macao = box(0, 0, 2, 2), box(2, 0, 4, 2), box(6, 0, 7, 1)
        old_macao, old_chinese = box(8, 0, 9, 1), box(8, 1, 10, 2)
        other = box(20, 20, 21, 21)
        mainland = box(0, 2, 4, 3)
        old_fallback = box(0, 0, 4, 2.5)
        anonymous = macao.union(box(6, -1, 7, 0))
        land = shapely.union_all([first, second, macao, old_macao, old_chinese, mainland])
        rules = {"features": [feature(HK_A, "administrative_land", first),
                              feature(HK_B, "administrative_land", second),
                              feature(MACAO, "administrative_land", macao),
                              feature("physical", "physical_land_reference", land)]}
        topo = fixture({
            HK_A: box(0, 0, 1.5, 2), HK_B: second,
            HK_FALLBACK: old_fallback, MACAO: old_macao,
            MACAO_MISREGISTERED: anonymous, ZHUHAI: old_chinese,
            SHENZHEN: box(0, 2.5, 4, 3), "unrelated": other,
        })
        registry = {"owners": {HK_A: "HK", HK_B: "HK", HK_FALLBACK: "CN",
                               MACAO: "MO", MACAO_MISREGISTERED: "CN",
                               SHENZHEN: "CN", ZHUHAI: "CN"}}
        before = copy.deepcopy(topo)
        result, report = repair_pearl_delta_coast(topo, "modern_world", registry, rules=rules)
        actual = geometry(result)
        self.assertEqual(topo, before)
        self.assertTrue(actual[HK_A].equals(first))
        self.assertTrue(actual[HK_B].equals(second))
        self.assertTrue(actual[HK_FALLBACK].equals(first.union(second)))
        self.assertTrue(actual[MACAO].equals(macao))
        self.assertTrue(actual[ZHUHAI].equals(old_chinese.union(old_macao)))
        self.assertTrue(actual[SHENZHEN].equals(mainland))
        self.assertTrue(actual["unrelated"].equals(other))
        self.assertEqual(report["redirects"], {MACAO_MISREGISTERED: MACAO})
        self.assertEqual(report["rights_preserved"][MACAO]["owners"], "MO")
        self.assertNotIn(MACAO_MISREGISTERED, actual)
        replay, replay_report = repair_pearl_delta_coast(result, "modern_world", registry, rules=rules)
        self.assertEqual(replay, result)
        self.assertEqual(replay_report["changed_ids"], [])
        self.assertEqual(replay_report["redirects"], {})

    def test_does_not_retire_a_distinct_live_island(self):
        first, macao, mainland = box(0, 0, 2, 2), box(6, 0, 7, 1), box(8, 0, 10, 2)
        island = box(6, -2, 7, -1)
        land = shapely.union_all([first, macao, mainland, island])
        rules = {"features": [feature(HK_A, "administrative_land", first),
                              feature(MACAO, "administrative_land", macao),
                              feature("physical", "physical_land_reference", land)]}
        topo = fixture({HK_A: first, HK_FALLBACK: first, MACAO: macao,
                        MACAO_MISREGISTERED: macao.union(island),
                        ZHUHAI: mainland, SHENZHEN: box(0, 2, 1, 3)})
        with self.assertRaisesRegex(ValueError, "another physical land component"):
            repair_pearl_delta_coast(topo, "modern_world", rules=rules)

    def test_frozen_source_has_eighteen_hk_districts_and_one_macao_parcel(self):
        admin, _, physical = source_domains(load_pearl_delta_rules())
        self.assertEqual(len([fid for fid in admin if fid.startswith("HK_ADM1_HKG-")]), 18)
        self.assertIn(MACAO, admin)
        for geom in admin.values():
            self.assertLessEqual(geom.difference(physical).area, 1e-11)
        hk = [geom for fid, geom in admin.items() if fid.startswith("HK_ADM1_HKG-")]
        self.assertTrue(shapely.coverage_is_valid(hk))
        self.assertTrue(admin[HK_B].covers(Point(114.17109072836105, 22.274587651474373)))
        self.assertTrue(admin[MACAO].covers(Point(113.54611, 22.20056)))


if __name__ == "__main__":
    unittest.main()
