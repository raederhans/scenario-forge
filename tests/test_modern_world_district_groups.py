import json
import unittest
from pathlib import Path

from map_builder.scenario_context import load_scenario_context, load_scenario_mutations_payload
from map_builder.scenario_district_groups_service import build_district_groups_payload_in_context
from map_builder.quick_fill_supplements import projected_parent_groups
from tools.build_modern_world_district_groups import build_tags


ROOT = Path(__file__).resolve().parents[1]
SCENARIO = ROOT / "data/scenarios/modern_world"


def read(path):
    return json.loads(path.read_bytes())


class ModernWorldDistrictGroupsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        manifest = read(SCENARIO / "manifest.json")
        cls.tags = read(ROOT / manifest["district_groups_url"])["tags"]
        cls.members = {
            tag: {key: set(d["feature_ids"]) for key, d in record["districts"].items()}
            for tag, record in cls.tags.items()
        }
        cls.owners = read(SCENARIO / "owners.by_feature.json")["owners"]
        cls.hierarchy = read(ROOT / "data/hierarchy.json")
        cls.spec = read(ROOT / "tools/district_specs/modern_world.json")
        overrides = manifest["hierarchy_overrides"]
        cls.targets = {i: merged for merged, ids in overrides["feature_merges"].items() for i in ids}
        cls.splits = overrides["feature_splits"]
        scope = cls.hierarchy.get("quick_fill", {}).get("scope_groups", {}).get("modern_world", {})
        cls.geographic_groups = projected_parent_groups(cls.hierarchy, overrides, scope)

    def projected_members(self, ids, owner):
        projected = {self.targets.get(i, i) for i in ids}
        return {i for parent in projected for i in self.splits.get(parent, [parent]) if self.owners.get(i) == owner}

    def original_groups(self, tag):
        return {
            key: members for key, ids in self.hierarchy["groups"].items()
            if key.startswith(tag + "_") and (members := self.projected_members(ids, tag))
        }

    def test_scope_ownership_and_unique_interactive_members(self):
        self.assertEqual(set(self.tags), {"DE", "FR", "RU", "UA"})
        seen = set()
        for tag, record in self.tags.items():
            for key, district in record["districts"].items():
                with self.subTest(tag=tag, district=key):
                    ids = district["feature_ids"]
                    self.assertTrue(ids)
                    self.assertEqual(len(ids), len(set(ids)))
                    self.assertFalse(seen.intersection(ids))
                    self.assertEqual({self.owners[i] for i in ids}, {tag})
                    self.assertFalse(any("_FB_" in i for i in ids))
                    seen.update(ids)

    def test_french_regions_match_departments(self):
        expected = {
            "Alsace": "67 68", "Lorraine": "54 55 57 88", "Champagne_Ardenne": "08 10 51 52",
            "Nord_Pas_de_Calais": "59 62", "Picardie": "02 60 80", "Bourgogne": "21 58 71 89",
            "Franche_Comte": "25 39 70 90", "Aquitaine": "24 33 40 47 64", "Limousin": "19 23 87",
            "Poitou_Charentes": "16 17 79 86", "Languedoc_Roussillon": "11 30 34 48 66",
            "Midi_Pyrenees": "09 12 31 32 46 65 81 82", "Auvergne": "03 15 43 63",
            "Rhone_Alpes": "01 07 26 38 42 69 73 74",
        }
        departments = self.hierarchy["quick_fill"]["countries"]["FR"]["levels"]["department"]["groups"]
        groups = self.members["FR"]
        original = self.original_groups("FR")
        for region, codes in expected.items():
            ids = []
            for code in codes.split():
                department = departments["FR_DEPT_" + code]
                ids.extend(department["feature_ids"])
                original.pop(department["parent_group"], None)
            self.assertEqual(groups["FR_" + region], self.projected_members(ids, "FR"), region)
        self.assertEqual({k: groups[k] for k in original}, original)
        self.assertEqual(len(groups), 20)
        self.assertEqual(len(set.union(*groups.values())), 285)

    def test_german_nuts2_and_retained_states(self):
        groups = self.members["DE"]
        original = self.original_groups("DE")
        self.assertIn("DE26C", original["DE_Bayern"])
        self.assertNotIn("DE26C", original["DE_Baden_W_rttemberg"])
        # The restored island of Foehr is part of Schleswig-Holstein.
        self.assertIn("DE_PRIMARY_GAP_5", self.geographic_groups["DE_Schleswig_Holstein"])
        original["DE_Schleswig_Holstein"].add("DE_PRIMARY_GAP_5")
        for state, codes in {
            "Bayern": "DE21 DE22 DE23 DE24 DE25 DE26 DE27",
            "Baden_W_rttemberg": "DE11 DE12 DE13 DE14",
            "Nordrhein_Westfalen": "DEA1 DEA2 DEA3 DEA4 DEA5",
            "Niedersachsen": "DE91 DE92 DE93 DE94",
            "Sachsen": "DED2 DED4 DED5",
            "Rheinland_Pfalz": "DEB1 DEB2 DEB3",
        }.items():
            members = original.pop("DE_" + state)
            self.assertEqual(set.union(*(groups[code] for code in codes.split())), members, state)
            for code in codes.split():
                self.assertTrue(all(i.startswith((code, "DE_MRG_")) for i in groups[code]), code)
        self.assertEqual({k: groups[k] for k in original}, original)
        self.assertIn("DE26C", groups["DE26"])
        for feature, review in self.spec["de_cross_nuts2"].items():
            areas = review["area_km2"]
            largest = max(areas, key=areas.get)
            self.assertIn(feature, groups["DE_Hessen" if largest.startswith("DE7") else largest])

    def test_russian_and_ukrainian_districts(self):
        ru, ua = self.members["RU"], self.members["UA"]
        original = {
            key: members for key, ids in self.geographic_groups.items()
            if key.startswith("RU_") and (members := {i for i in ids if self.owners.get(i) == "RU"})
        }
        self.assertEqual(len(original), 74)
        self.assertEqual({k: ru[k] for k in original}, original)
        self.assertIn("RU_MRG_15896b05bf16__SPLIT_ALTAI_KRAI", ru["RU_Altai_Krai"])
        self.assertTrue({
            "RU_MRG_15896b05bf16__SPLIT_ALTAI_REPUBLIC",
            "RU_MRG_15896b05bf16__SPLIT_ALTAI_REPUBLIC_WEST",
        } <= ru["RU_Altai_Republic"])
        self.assertIn("RU_RAY_50074027B2401368915177", ru["RU_Chukotka_Autonomous_Okrug"])
        occupied = {"RU_Crimea", "RU_Sevastopol", "RU_Donetsk", "RU_Luhansk", "RU_Zaporizhzhia", "RU_Kherson"}
        self.assertEqual(ru.keys() - original.keys(), occupied)
        reviewed = []
        for key in occupied:
            ids = self.spec["occupied_districts"][key]["feature_ids"]
            reviewed.extend(ids)
            expected = {i for i in ids if not i.startswith("UA_SHELL_FB_")}
            if key == "RU_Kherson":
                expected.add("ISLAND_NE_UKR_4827_24a8cef92603")
            self.assertEqual(ru[key], expected)
        self.assertCountEqual(reviewed, [i for i, tag in self.owners.items() if i.startswith("UA_") and tag == "RU"])
        self.assertEqual(len(reviewed), 170)
        self.assertEqual(sum(len(ru[k]) for k in occupied), 68)
        self.assertIn("UA_RAY_74538382B84040377374615", ru["RU_Crimea"])
        self.assertEqual(ru["RU_Sevastopol"], {
            "UA_RAY_74538382B18343308961646", "UA_RAY_74538382B30799636343123",
            "UA_RAY_74538382B3276437105714", "UA_RAY_74538382B52948461958272",
        })
        self.assertIn("UA_PRIMARY_GAP_1", ru["RU_Kherson"])
        self.assertEqual(ua, self.original_groups("UA"))
        self.assertEqual(len(ua), 23)
        for key, size in [("UA_Kherson", 5), ("UA_Donetsk", 3), ("UA_Zaporizhzhia", 3)]:
            self.assertEqual(len(ua[key]), size)
        self.assertNotIn("UA_Luhansk", ua)

    def test_spec_and_editing_source_reproduce_published_groups(self):
        context = load_scenario_context("modern_world")
        mutations = load_scenario_mutations_payload(context)
        self.assertEqual(build_tags(), mutations["district_groups"])
        self.assertEqual(build_district_groups_payload_in_context(context, mutations)["tags"], self.tags)
