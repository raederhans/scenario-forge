import json
import unittest

from tools.apply_scenario_politics import replace_bundle
from tools.apply_tno_regional_presets import (
    RULES_PATH,
    SCENARIO_DIR,
    _load_feature_index,
    apply_to_countries,
    resolve_presets,
)

OWN_TAGS = {"RKO": {"OE00", "OE01", "OE02", "OE03"}, "OUR": {"ORN", "URL"}}
GER_ANNEX_TARGETS = {
    "吞并东方总督辖区": {"RKO", "OE00", "OE01", "OE02", "OE03"},
    "吞并波兰总督辖区": {"RKP"},
    "吞并勃艮第国": {"BRG"},
    "吞并荷兰总督府": {"RKN"},
}


class CountryBundleTest(unittest.TestCase):
    def test_replaces_sorted_or_appended_fields_but_never_a_stale_payload(self):
        old = {"countries": {"BRG": {"tag": "BRG", "boundary_variants": [{"id": "a"}]}}}
        new = {"countries": {"BRG": {"tag": "BRG", "boundary_variants": [{"id": "b"}]}}}
        source = {"scenario": {"countries": old}, "source": {"countries_sha256": "first"}}
        for sorted_keys in (True, False):
            text = json.dumps(source, sort_keys=sorted_keys, separators=(",", ":"))
            result = json.loads(replace_bundle(text, old, new, "first", "second"))
            self.assertEqual(result["scenario"]["countries"], new)
            self.assertEqual(result["source"]["countries_sha256"], "second")
            with self.assertRaises(AssertionError):
                replace_bundle(text, new, old, "first", "second")
            with self.assertRaises(AssertionError):
                replace_bundle(text, old, new, "unrelated", "second")


class RegionalPresetResolutionTest(unittest.TestCase):
    def test_duplicate_district_name_is_not_silently_reduced_to_one_group(self):
        rules = {"countries": {"ENG": {"presets": [{"name": "Region", "districts": ["North"]}]}}}
        districts = {"ENG": {"districts": {
            "first": {"name_en": "North", "feature_ids": ["A"]},
            "second": {"name_en": "North", "feature_ids": ["B"]},
        }}}

        with self.assertRaisesRegex(ValueError, r"ENG.*Region.*North"):
            resolve_presets(rules, districts, {"A": "ENG", "B": "ENG"}, {})

    def test_explicit_retirement_removes_old_managed_preset_and_preserves_custom(self):
        countries = {"countries": {"ENG": {
            "regional_presets": [
                {"name": "Custom", "ids": ["A", "B"]},
                {"name": "Overseas", "ids": ["X"]},
                {"name": "Mainland", "ids": ["A"]},
            ],
        }}}
        rules = {"countries": {"ENG": {
            "own_preset_key": True,
            "retired_presets": ["Overseas"],
            "presets": [{"name": "Mainland", "districts": ["Mainland"]}],
        }}}
        districts = {"ENG": {"districts": {"mainland": {"name_en": "Mainland", "feature_ids": ["A", "B"]}}}}
        resolved = resolve_presets(rules, districts, {"A": "ENG", "B": "ENG", "X": "ITA"}, {})
        updated = apply_to_countries(countries, rules, resolved)

        expected = [{"name": "Custom", "ids": ["A", "B"]}, {"name": "Mainland", "ids": ["A", "B"]}]
        self.assertEqual(updated["countries"]["ENG"]["regional_presets"], expected)
        self.assertEqual(updated["countries"]["ENG"]["preset_lookup_code"], "ENG")
        self.assertEqual(len(countries["countries"]["ENG"]["regional_presets"]), 3)
        self.assertEqual(apply_to_countries(updated, rules, resolved), updated)

    def test_active_and_retired_preset_names_cannot_overlap(self):
        rules = {"countries": {"ENG": {"retired_presets": ["Current"]}}}
        with self.assertRaisesRegex(ValueError, r"ENG.*Current"):
            apply_to_countries({"countries": {"ENG": {}}}, rules, {"ENG": [{"name": "Current", "ids": ["A"]}]})


class TnoRegionalPresetsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rules = json.loads(RULES_PATH.read_text(encoding="utf-8"))
        cls.district_groups = json.loads((SCENARIO_DIR / "district_groups.manual.json").read_text(encoding="utf-8"))["tags"]
        cls.owners, cntr_codes = _load_feature_index()
        cls.resolved = resolve_presets(cls.rules, cls.district_groups, cls.owners, cntr_codes)

    def test_presets_stay_inside_the_country(self):
        for tag, presets in self.resolved.items():
            for preset in presets:
                with self.subTest(tag=tag, preset=preset["name"]):
                    permitted = OWN_TAGS.get(tag, {tag})
                    if tag == "GER" and preset["name"] in GER_ANNEX_TARGETS:
                        permitted = GER_ANNEX_TARGETS[preset["name"]]
                    outside = [i for i in preset["ids"] if self.owners.get(i) not in permitted]
                    self.assertEqual(outside, [])

    def test_england_has_no_retired_foreign_overseas_preset(self):
        current = {preset["name"]: set(preset["ids"]) for preset in self.resolved["ENG"]}
        self.assertNotIn("海外剥离·印度洋属地", current)
        self.assertEqual(current["海外剥离·英格兰本土"], {
            fid for fid, owner in self.owners.items() if owner == "ENG"
        })
        old = {"countries": {"ENG": {"regional_presets": [{"name": "海外剥离·印度洋属地", "ids": ["IO", "SC"]}]}}}
        updated = apply_to_countries(old, self.rules, {"ENG": self.resolved["ENG"]})
        self.assertEqual(updated["countries"]["ENG"]["regional_presets"], self.resolved["ENG"])

    def test_moscow_partition_schemes_cover_all_opening_territory(self):
        presets = {preset["name"]: set(preset["ids"]) for preset in self.resolved["RKM"]}
        all_rkm = {fid for fid, owner in self.owners.items() if owner == "RKM"}
        for prefix in ("军阀割据·", "两线·"):
            with self.subTest(prefix=prefix):
                groups = [ids for name, ids in presets.items() if name.startswith(prefix)]
                self.assertEqual(set().union(*groups), all_rkm)
                self.assertEqual(sum(map(len, groups)), len(all_rkm))

        districts = self.district_groups["RKM"]["districts"].values()
        arctic = set().union(*(set(group["feature_ids"]) for group in districts if group["name_en"] in {
            "White Sea and Arctic Coast", "Franz Josef Land",
        }))
        self.assertTrue(arctic)
        self.assertLessEqual(arctic, presets["军阀割据·北方"])
        self.assertLessEqual(arctic, presets["两线·东部前线区"])
        self.assertFalse(arctic & presets["历史公国·莫斯科大公国"])

    def test_german_annexation_targets_match_live_opening_governments(self):
        germany = self.resolved["GER"]
        self.assertEqual([preset["name"] for preset in germany[:4]], list(GER_ANNEX_TARGETS))
        annexations = {preset["name"]: set(preset["ids"]) for preset in germany[:4]}
        for name, tags in GER_ANNEX_TARGETS.items():
            with self.subTest(preset=name):
                self.assertEqual(annexations[name], {fid for fid, owner in self.owners.items() if owner in tags})

        countries = json.loads((SCENARIO_DIR / "countries.json").read_text(encoding="utf-8"))
        ostland = {"RKO"} | {
            tag for tag, country in countries["countries"].items() if country.get("parent_owner_tag") == "RKO"
        }
        self.assertEqual(ostland, GER_ANNEX_TARGETS["吞并东方总督辖区"])
        burgundy = countries["countries"]["BRG"]
        opening = next(variant for variant in burgundy["boundary_variants"] if variant["id"] == "tno_1962_opening")
        self.assertEqual(annexations["吞并勃艮第国"], set(opening["preset_source"]["feature_ids"]))

        updated = apply_to_countries(countries, self.rules, self.resolved)
        self.assertEqual(apply_to_countries(updated, self.rules, self.resolved), updated)
        all_presets = [preset for country in updated["countries"].values() for preset in country.get("regional_presets", [])]
        self.assertEqual({fid for preset in all_presets for fid in preset["ids"]} - self.owners.keys(), set())

    def test_fohr_is_in_all_schleswig_holstein_presets(self):
        fohr = "DE_PRIMARY_GAP_5"
        self.assertEqual(self.owners[fohr], "GER")
        current = {preset["name"]: set(preset["ids"]) for preset in self.resolved["GER"]}
        for spec in self.rules["countries"]["GER"]["presets"]:
            if "Gau Schleswig-Holstein & Hamburg" in spec.get("districts", []):
                with self.subTest(preset=spec["name"]):
                    self.assertIn(fohr, current[spec["name"]])


if __name__ == "__main__":
    unittest.main()
