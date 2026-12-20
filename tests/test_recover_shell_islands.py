import copy
import unittest

import shapely
from shapely.geometry import box, mapping, MultiPolygon, shape

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.recover_shell_islands import recover_shell_islands


def fixture(rows):
    topo = _encode_exact_coverage([fid for fid, _ in rows], [g for _, g in rows])
    political = topo["objects"]["political"]
    for row in political["geometries"]:
        fid = row["properties"]["id"]
        row["properties"].update(name=fid, cntr_code="RU")
        if fid.startswith("RU_ARCTIC_FB_"):
            row["properties"]["interactive"] = False
    political["computed_neighbors"] = [[] for _ in rows]
    return topo


def geometries(topology):
    return {
        row["properties"]["id"]: _decode_geometry(topology, row)
        for row in topology["objects"]["political"]["geometries"]
    }


def rights(owner, cores):
    return {"owners": owner, "controllers": None, "cores": cores}


def registry(rows):
    result = {"owners": {}, "cores": {}}
    for fid, row in rows.items():
        result["owners"][fid] = row["owners"]
        result["cores"][fid] = row["cores"]
    return result


def rule(island, target, donors, source_rights, donor_rights, *, independent=False):
    return {
        "key": "reviewed island", "name": "Island", "name_zh": "海岛",
        "source_geo_iso2": "RU", "source_area_km2": 100,
        "geometry": mapping(island),
        "scopes": {
            "test": {
                "target_id": target,
                "mode": "independent" if independent else "merge",
                "geographic_host_id": "host",
                "donor_ids": donors,
                "rights_source_id": donors[0] if independent else target,
                "expected_rights": source_rights,
                "expected_donor_rights": donor_rights,
            },
        },
    }


class RecoverShellIslandsTests(unittest.TestCase):
    def test_merge_preserves_unrelated_shell_and_original_mainland(self):
        mainland = box(0, 0, 1, 1)
        island = box(3, 0, 4, 1)
        shell_island = box(3.1, 0, 3.9, 1)
        unrelated = box(8, 0, 9, 1)
        shell = "RU_ARCTIC_FB_TEST"
        topology = fixture([("host", mainland), (shell, MultiPolygon([shell_island, unrelated]))])
        rights_map = {"host": rights("RUS", ["RUS"]), shell: rights("RUS", ["RUS"])}
        config = rule(island, "host", [shell], rights_map["host"], {shell: rights_map[shell]})
        before = copy.deepcopy(topology)
        result, report = recover_shell_islands(topology, "test", registry(rights_map), rules=[config])
        self.assertEqual(topology, before)
        actual = geometries(result)
        self.assertTrue(actual["host"].equals(mainland.union(island)))
        self.assertTrue(actual[shell].equals(unrelated))
        self.assertTrue(actual["host"].intersection(actual[shell]).is_empty)
        self.assertEqual(report["redirects"], {})
        self.assertTrue(shape(report["selectable_footprint"]).equals(island))
        self.assertTrue(shape(report["added_physical_land"]).equals(island.difference(shell_island)))
        second, repeat = recover_shell_islands(result, "test", registry(rights_map), rules=[config])
        self.assertEqual(second, result)
        self.assertEqual(repeat["changed_ids"], [])

    def test_independent_leaf_retains_its_distinct_shell_cores(self):
        island = box(3, 0, 4, 1)
        existing = box(3, 0, 3.5, 1)
        hidden = box(3.5, 0, 4, 1)
        donor = "RU_ARCTIC_FB_CORES"
        target = "ISLAND_SHELL_RU_CORES"
        topology = fixture([("host", existing), (donor, hidden)])
        map_rights = {"host": rights("YAK", ["YAK"]), donor: rights("YAK", ["SOV"])}
        config = rule(island, target, [donor], map_rights[donor], {donor: map_rights[donor]}, independent=True)
        result, report = recover_shell_islands(topology, "test", registry(map_rights), rules=[config])
        actual = geometries(result)
        self.assertTrue(actual["host"].equals(existing))
        self.assertTrue(actual[target].equals(hidden))
        self.assertNotIn(donor, actual)
        self.assertEqual(report["redirects"], {donor: target})
        self.assertEqual(report["new_features"][target]["rights_source_id"], donor)
        self.assertEqual(report["new_features"][target]["expected_rights"]["cores"], ["SOV"])
        self.assertEqual(result["objects"]["political"]["computed_neighbors"], [[1], [0]])
        rerun_rights = {"host": map_rights["host"], target: map_rights[donor]}
        second, repeat = recover_shell_islands(result, "test", registry(rerun_rights), rules=[config])
        self.assertEqual(second, result)
        self.assertEqual(repeat["new_features"], {})

    def test_partially_overlapping_historical_shell_retains_its_uneditable_remainder(self):
        island = box(3, 0, 4, 1)
        existing = box(3, 0, 3.6, 1)
        hidden = box(3.5, 0, 4, 1)
        donor = "RU_ARCTIC_FB_CORE_OVERLAP"
        target = "ISLAND_SHELL_RU_CORE_OVERLAP"
        topology = fixture([("host", existing), (donor, hidden)])
        map_rights = {"host": rights("YAK", ["YAK"]), donor: rights("YAK", ["SOV"])}
        config = rule(island, target, [donor], map_rights[donor], {donor: map_rights[donor]}, independent=True)
        result, report = recover_shell_islands(topology, "test", registry(map_rights), rules=[config])
        actual = geometries(result)
        self.assertTrue(actual["host"].equals(existing))
        self.assertTrue(actual[target].equals(hidden.difference(existing)))
        self.assertTrue(actual[donor].equals(hidden.intersection(existing)))
        rerun_rights = {**map_rights, target: map_rights[donor]}
        second, repeat = recover_shell_islands(result, "test", registry(rerun_rights), rules=[config])
        self.assertEqual(second, result)
        self.assertEqual(repeat["changed_ids"], [])
        self.assertEqual(repeat["redirects"], {})

    def test_merge_reviewed_source_island_without_a_legacy_shell(self):
        mainland = box(0, 0, 1, 1)
        island = box(3, 0, 4, 1)
        existing = box(3, 0, 3.25, 1)
        topology = fixture([("host", mainland), ("other", existing)])
        map_rights = {"host": rights("NRL", ["NRL"]), "other": rights("TOM", ["TOM"])}
        config = rule(island, "host", [], map_rights["host"], {})
        edited, report = recover_shell_islands(topology, "test", registry(map_rights), rules=[config])
        actual = geometries(edited)
        self.assertTrue(actual["host"].equals(mainland.union(island.difference(existing))))
        self.assertTrue(actual["other"].equals(existing))
        self.assertEqual(report["new_features"], {})
        self.assertEqual(report["redirects"], {})
        replay, repeat = recover_shell_islands(edited, "test", registry(map_rights), rules=[config])
        self.assertEqual(replay, edited)
        self.assertEqual(repeat["changed_ids"], [])

    def test_merge_rejects_changed_donor_rights(self):
        island = box(3, 0, 4, 1)
        donor = "RU_ARCTIC_FB_TEST"
        topology = fixture([("host", box(0, 0, 1, 1)), (donor, island)])
        good = rights("RUS", ["RUS"])
        config = rule(island, "host", [donor], good, {donor: good})
        actual = registry({"host": good, donor: rights("OTHER", ["OTHER"])})
        with self.assertRaisesRegex(ValueError, "changed shell donor rights"):
            recover_shell_islands(topology, "test", actual, rules=[config])


if __name__ == "__main__":
    unittest.main()
