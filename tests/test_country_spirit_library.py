from __future__ import annotations

import unittest
import json

from tools.build_country_spirit_library import DATA, MANUAL_DESCRIPTIONS, SCENARIOS, valid_id


def published(scenario):
    return json.loads((DATA / f"{scenario}.spirits.json").read_text(encoding="utf-8"))


class CountrySpiritLibraryTest(unittest.TestCase):
    def test_all_scenario_libraries_follow_contract(self):
        for scenario in SCENARIOS:
            with self.subTest(scenario=scenario):
                library = published(scenario)
                self.assertEqual(set(library), {"spirits"})
                baseline = json.loads((DATA / f"{scenario}.json").read_text(encoding="utf-8"))
                self.assertTrue(baseline["spirits"].keys() <= library["spirits"].keys())
                for profile in baseline["countries"].values():
                    groups = [library["spirits"][key]["group"] for key in profile.get("spirits", [])]
                    self.assertEqual(len(groups), len(set(groups)))
                for spirit_id, spirit in library["spirits"].items():
                    self.assertTrue(valid_id(spirit_id))
                    self.assertEqual(set(spirit["name"]), {"zh", "en"})
                    self.assertEqual(set(spirit["description"]), {"zh", "en"})
                    self.assertTrue(spirit["name"]["zh"])
                    self.assertTrue(spirit["name"]["en"])
                    self.assertTrue(spirit["description"]["zh"])
                    self.assertTrue(spirit["description"]["en"])
                    self.assertNotEqual(spirit["description"]["zh"], spirit["description"]["en"])
                    self.assertIsInstance(spirit["group"], str)
                    self.assertIsInstance(spirit["stage"], int)
                    self.assertIsInstance(spirit["generic"], bool)
                    self.assertLessEqual(set(spirit) - {"name", "description", "image", "group", "stage", "generic"}, set())
                    self.assertNotIn("体现了该国在这一时期", spirit["description"]["zh"])
                    self.assertNotIn("[", spirit["description"]["zh"])
                    self.assertNotIn("[", spirit["description"]["en"])
                    self.assertNotIn("\\n", spirit["description"]["zh"])
                    self.assertNotIn("\\n", spirit["description"]["en"])
                    if "image" in spirit:
                        image_dir = "hoi4" if scenario in ("hoi4_1936", "hoi4_1939") else scenario
                        self.assertTrue((DATA / image_dir / f"{spirit['image']}.webp").is_file())
                group_stages = [(spirit["group"], spirit["stage"]) for spirit in library["spirits"].values()]
                self.assertEqual(len(group_stages), len(set(group_stages)))

    def test_generic_progressions_are_ordered_and_mutually_grouped(self):
        for scenario in SCENARIOS:
            with self.subTest(scenario=scenario):
                spirits = published(scenario)["spirits"]
                for group in ("political_order", "civil_liberties", "economic_coordination", "social_provision",
                              "labor_relations", "military_posture", "industrial_development", "national_cohesion"):
                    entries = [spirit for spirit in spirits.values() if spirit["group"] == f"generic_{group}"]
                    self.assertEqual([item["stage"] for item in entries], [0, 1, 2, 3])
                    self.assertTrue(all(item["generic"] for item in entries))

    def test_original_scenario_entries_are_present(self):
        tno = published("tno_1962")["spirits"]
        for spirit_id in ("GNG_corruption_the_finest_money_can_buy_dummy", "GNG_corruption_corrupt_dummy",
                          "GNG_corruption_passable_dummy", "GNG_corruption_asias_finest_dummy",
                          "GNG_fiscal_sound_dummy", "GNG_fiscal_caution_dummy", "GNG_fiscal_warning_dummy",
                          "GNG_fiscal_problematic_dummy", "GNG_fiscal_emergency_dummy", "USA_OFN_Buffs_1",
                          "USA_OFN_Buffs_10", "USA_the_american_depression_1", "USA_the_american_depression_5"):
            self.assertIn(spirit_id, tno)

    def test_curated_descriptions_override_source_or_fallback_text(self):
        overrides = json.loads(MANUAL_DESCRIPTIONS.read_text(encoding="utf-8"))
        for scenario in SCENARIOS:
            spirits = published(scenario)["spirits"]
            for spirit_id, descriptions in overrides.items():
                if spirit_id not in spirits:
                    continue
                for language, value in descriptions.items():
                    self.assertEqual(spirits[spirit_id]["description"][language], value)


if __name__ == "__main__":
    unittest.main()
