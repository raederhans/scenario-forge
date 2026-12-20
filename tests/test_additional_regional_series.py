import json
from pathlib import Path
import unittest

from map_builder.quick_fill_regional_series import build_regional_series
from map_builder.quick_fill_hierarchy import is_recovered_source


class RegionalSurveyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        data = Path(__file__).resolve().parents[1] / "data"
        topology = json.loads((data / "europe_topology.runtime_political_v1.json").read_bytes())
        cls.rows = {cc: [] for cc in ("DZ", "EG", "TN", "BT", "IQ", "JO", "CV", "GW", "GT", "SV", "UZ", "KG", "LY")}
        for feature in topology["objects"]["political"]["geometries"]:
            props = feature["properties"]
            if props.get("cntr_code") in cls.rows and not is_recovered_source(props):
                cls.rows[props["cntr_code"]].append(props)
        cls.built = build_regional_series(cls.rows)

    def test_each_published_parcel_has_exactly_one_survey_group(self):
        sizes = {
            "DZ": [2, 3, 3, 4, 5, 6, 7, 8, 10], "EG": [4, 5, 8, 9],
            "TN": [3, 3, 3, 3, 3, 4, 4], "BT": [4, 5, 5, 6],
            "IQ": [1, 3, 3, 5, 6], "JO": [4, 4, 4],
            "CV": [8, 14], "GW": [1, 2, 3, 3],
            "GT": [1, 1, 2, 2, 3, 3, 4, 6], "SV": [3, 3, 4, 4],
            "UZ": [2, 2, 2, 2, 3, 3], "KG": [3, 5], "LY": [6, 7, 9],
        }
        for country, expected in sizes.items():
            with self.subTest(country=country):
                spec = self.built[country]
                groups = spec["levels"][spec["default_level"]]["groups"].values()
                self.assertEqual(sorted(len(g["feature_ids"]) for g in groups), expected)
                self.assertCountEqual([fid for g in groups for fid in g["feature_ids"]],
                                      [p["id"] for p in self.rows[country]])

    def test_aliases_use_the_source_vintage_not_modern_name_matching(self):
        for country, alias, region in [
            ("EG", "Qina", "Upper Egypt"), ("TN", "Manubah", "Greater Tunis"),
            ("IQ", "At-Ta'mim", "North"), ("BT", "Geylegphug", "Central Eastern"),
            ("DZ", "Tamanghasset", "Deep South"), ("JO", "Jarash", "North"),
            ("CV", "Brava", "Sotavento"), ("CV", "Boa Vista", "Barlavento"),
            ("GW", "Bolama", "South"), ("GW", "Bissau", "Bissau"),
            ("GT", "Baja Verapaz", "North"), ("GT", "Quiché", "Northwest"),
            ("SV", "La Libertad", "Central I including metropolitan area"),
            ("SV", "Usulután", "Eastern"), ("UZ", "Khorezm", "Lower Amu Darya"),
            ("UZ", "Navoi", "Zarafshan"), ("KG", "Naryn", "North"),
            ("KG", "Batken", "South"), ("LY", "Ghadamis", "West Tripolitania"),
            ("LY", "Mizdah", "West Tripolitania"), ("LY", "Al Qubbah", "East Cyrenaica"),
            ("LY", "Wadi al Hayaa", "South Fezzan"),
        ]:
            with self.subTest(country=country):
                fid, = [p["id"] for p in self.rows[country] if p["name"] == alias]
                groups = self.built[country]["levels"]["regional_series"]["groups"]
                group, = [g for g in groups.values() if fid in g["feature_ids"]]
                self.assertEqual(group["label"].split(" · ")[0], region)

    def test_el_salvador_group_preserves_whole_departments_with_merged_metropolitan_area(self):
        level = self.built["SV"]["levels"]["regional_series"]
        group = level["groups"]["SV_region_Central_I_including_metropolitan_area"]
        self.assertIn("metro area merged", level["label"])
        self.assertCountEqual(group["feature_ids"], [
            "SV_ADM1_SLV-1357", "SV_ADM1_SLV-1346", "SV_ADM1_SLV-1349", "SV_ADM1_SLV-1345",
        ])

    def test_downstream_boundary_changes_require_crosswalk_review(self):
        for country, rows in self.rows.items():
            with self.subTest(country=country), self.assertRaisesRegex(ValueError, "regional memberships"):
                build_regional_series({country: [*rows[1:], {"id": "replacement"}]})
