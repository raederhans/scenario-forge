from __future__ import annotations
import copy
import json
from pathlib import Path
import unittest
from map_builder.quick_fill_regional_series import build_regional_series
from map_builder.quick_fill_macroregions import add_macroregions
from map_builder.quick_fill_regions import build_region_levels
from map_builder.quick_fill_hierarchy import (
    build_quick_fill_metadata,
    is_recovered_source,
    load_feature_merge_members,
    resolve_fr_department,
)

ROOT = Path(__file__).resolve().parents[1]

class QuickFillBuildContractTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.hierarchy = json.loads((ROOT / "data/hierarchy.json").read_text(encoding="utf-8"))
        cls.crosswalk = json.loads((ROOT / "data/quick_fill/china_prefecture_crosswalk.v1.json").read_text(encoding="utf-8"))
        topology = json.loads((ROOT / "data/europe_topology.runtime_political_v1.json").read_text(encoding="utf-8"))
        cls.all_properties = [g.get("properties", {}) for g in topology["objects"]["political"]["geometries"]]
        cls.properties = [row for row in cls.all_properties if not is_recovered_source(row)]
        cls.merged_members = load_feature_merge_members(ROOT / "data")

    def test_merged_france_features_resolve_only_within_one_department(self):
        merged = {"FR_MRG_same": ["FR_ARR_62001", "FR_ARR_62002"], "FR_MRG_split": ["FR_ARR_59001", "FR_ARR_62001"]}
        self.assertEqual(resolve_fr_department("FR_MRG_same", merged), "62")
        self.assertIsNone(resolve_fr_department("FR_MRG_split", merged))
        self.assertIsNone(resolve_fr_department("FR_MRG_same"))
        with self.assertRaisesRegex(ValueError, "Unsupported France arrondissement ID"):
            build_quick_fill_metadata({"groups": {"FR_A": ["FR_MRG_split"]}}, [], None, merged)

    def test_uk_merges_use_only_a_unanimous_source_region(self):
        rows = [{"id": key, "cntr_code": "GB"} for key in ("same", "different", "unknown", "UKC12")]
        metadata = build_quick_fill_metadata({}, rows, merged_members={
            "same": ["UKC11", "UKC13"], "different": ["UKC11", "UKD12"], "unknown": ["UKC11", "invalid"],
        })
        regions = metadata["countries"]["GB"]["levels"]["region"]["groups"]
        self.assertEqual(regions["GB_REGION_UKC"]["feature_ids"], ["same", "UKC12"])

    def test_statistical_regions_partition_the_source_and_reject_unknown_replacements(self):
        rows = [{"id": key, "cntr_code": "IT"} for key in ("ITC11", "ITC12", "ITC21")]
        regions = build_quick_fill_metadata({}, rows)["countries"]["IT"]["levels"]["nuts2"]["groups"]
        self.assertEqual(regions["IT_NUTS2_ITC1"]["feature_ids"], ["ITC11", "ITC12"])
        self.assertEqual(regions["IT_NUTS2_ITC2"]["feature_ids"], ["ITC21"])
        rows.append({"id": "IT_MRG_other", "cntr_code": "IT"})
        self.assertNotIn("IT", build_quick_fill_metadata({}, rows)["countries"])

    def test_natural_earth_series_cover_real_members_and_reject_partial_merges(self):
        for country in ("AZ", "LK", "TH", "NP", "PH"):
            groups = self.hierarchy["quick_fill"]["countries"][country]["levels"]["ne_region"]["groups"]
            members = [feature for group in groups.values() for feature in group["feature_ids"]]
            self.assertEqual(len(members), len(set(members)))
            self.assertEqual(set(members), {row["id"] for row in self.properties if row["cntr_code"] == country})
            self.assertTrue(all(group["label"] and group["label_zh"] for group in groups.values()))
        keys = {("TH", "a"): "Central", ("TH", "b"): "Southern"}
        rows = {"TH": [{"id": "m"}]}
        for members in [["a", "b"], ["a", "missing"]]:
            with self.assertRaisesRegex(ValueError, "Missing or cross-region"):
                build_region_levels(rows, keys, {"m": members})

    def test_macroregions_partition_existing_parents_without_replacing_the_default(self):
        countries = self.hierarchy["quick_fill"]["countries"]
        parents = self.hierarchy["groups"]
        for country, default, level, count in (
            ("US", "state", "census_division", 9), ("US", "state", "census_region", 4),
            ("JP", "prefecture", "geographic_region", 8), ("BR", "state", "major_region", 5),
            ("CA", "province", "sgc_region", 6),
        ):
            self.assertEqual(countries[country]["default_level"], default)
            groups = countries[country]["levels"][level]["groups"]
            self.assertEqual(len(groups), count)
            self.assertCountEqual([key for group in groups.values() for key in group["parent_groups"]],
                                  [key for key in parents if key.startswith(country + "_")])
        divisions = countries["US"]["levels"]["census_division"]["groups"]
        self.assertIn("US_District_of_Columbia", divisions["US_census_division_South_Atlantic"]["parent_groups"])
        with self.assertRaisesRegex(ValueError, "inconsistent US"):
            add_macroregions({"US": {"levels": {}}}, {"US_Alaska": ["a"]})

    def test_dated_regions_partition_each_source_and_reject_stale_or_duplicate_ids(self):
        countries = self.hierarchy["quick_fill"]["countries"]
        for country, counts in {"VN": (63, 6), "AF": (34, 8), "KR": (17, 7),
                                "LA": (17, 3), "MN": (22, 7), "KH": (24, 4)}.items():
            rows = [row for row in self.properties if row["cntr_code"] == country]
            level = countries[country]["levels"]["regional_series"]
            groups = level["groups"]
            members = [fid for group in groups.values() for fid in group["feature_ids"]]
            self.assertEqual((len(rows), len(groups)), counts)
            self.assertCountEqual(members, [row["id"] for row in rows])
            self.assertEqual(len(set(members)), len(members))
            for group in groups.values():
                self.assertIn(level["label"], group["label"])
                self.assertIn(level["label_zh"], group["label_zh"])
            for changed in [rows[1:], rows + [rows[0]], rows + [{"id": country + "_PRIMARY_GAP_1"}]]:
                with self.assertRaisesRegex(ValueError, "regional memberships"):
                    build_regional_series({country: changed})

    def test_blank_groups_reference_only_restored_parcels_and_verified_indian_states(self):
        from map_builder.json_source import read_json_source
        from map_builder.processors.arctic_recovery import decoded_structure
        from map_builder.regional_geometry import _absolute_topology
        from shapely.geometry import shape
        import geopandas as gpd

        blank = _absolute_topology(read_json_source(ROOT / "data/scenarios/blank_base/runtime_topology.topo.json"))
        rows = {g["properties"]["id"]: g for g in blank["objects"]["political"]["geometries"]
                if g["properties"].get("detail_tier") == "source_recovery"}
        additions = self.hierarchy["quick_fill"]["blank_base_groups"]
        members = [fid for record in additions.values() for fid in record["feature_ids"]]
        self.assertEqual(len(members), 18)
        self.assertEqual(len(set(members)), 18)
        self.assertTrue(set(members) <= rows.keys())
        self.assertTrue(set(members).isdisjoint(row["id"] for row in self.properties))
        # A recovery can now occur in the shared layer too, but it must
        # retain its recovery identity rather than enter the original inventory.
        restored_shared = {row["id"] for row in self.all_properties if is_recovered_source(row)}
        self.assertTrue(set(members) & {row["id"] for row in self.all_properties} <= restored_shared)
        states = gpd.read_file(ROOT / "data/ne_10m_admin_1_states_provinces.shp", where="iso_a2 = 'IN'")
        for state in ("Assam", "Karnataka"):
            fid, = additions["IN_" + state]["feature_ids"]
            parcel = shape(decoded_structure(blank, rows[fid]))
            parent, = states[states.name == state].geometry
            self.assertGreater(parent.intersection(parcel).area / parcel.area, 0.98)

    def test_china_unresolved_provinces_are_not_published_as_complete(self):
        level = self.hierarchy["quick_fill"]["countries"]["CN"]["levels"]["prefecture"]
        self.assertEqual(level["status"], "partial")
        # 352 unresolved leaves before merges after retiring the mislocated Macao ID.
        # Merged unresolved leaves collapse to one ID.
        china_merges = [members for merged, members in self.merged_members.items() if merged.startswith("CN_")]
        unresolved = {row["feature_id"] for row in self.crosswalk["unresolved"]}
        self.assertEqual(len(level["unmapped_feature_ids"]), 352 - sum(len(members) - 1 for merged, members in
                                                                        self.merged_members.items() if merged in unresolved))
        self.assertEqual(set(level["unmapped_feature_ids"]), unresolved)
        self.assertTrue(china_merges)
        self.assertEqual(len(level["blocked_parent_groups"]), 26)
        self.assertEqual(len(level["groups"]), 12)
        leaves = []
        for group in level["groups"].values():
            self.assertTrue(self.crosswalk["provinces"][group["province_id"]]["release_enabled"])
            self.assertNotIn(group["province_id"], level["blocked_parent_groups"])
            self.assertTrue(group["complete"])
            leaves.extend(group["feature_ids"])
        self.assertEqual(len(leaves), 97)
        self.assertEqual(len(leaves), len(set(leaves)))
        self.assertFalse(set(leaves) & set(level["unmapped_feature_ids"]))

    def test_china_stale_identity_or_parent_mapping_fails_closed(self):
        changed = copy.deepcopy(self.properties)
        next(row for row in changed if row.get("cntr_code") == "CN")["name"] += "_changed"
        with self.assertRaisesRegex(ValueError, "IDs/names changed"):
            build_quick_fill_metadata(self.hierarchy, changed, self.crosswalk, self.merged_members)
        hierarchy = copy.deepcopy(self.hierarchy)
        key = next(key for key in hierarchy["groups"] if key.startswith("CN_"))
        hierarchy["groups"][key].pop()
        with self.assertRaisesRegex(ValueError, "parent membership changed"):
            build_quick_fill_metadata(hierarchy, self.properties, self.crosswalk, self.merged_members)

if __name__ == "__main__": unittest.main()
