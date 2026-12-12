"""Verify diplomatic data and its build rules without a local game install."""

import json
from pathlib import Path
import unittest

from tools.build_tno_relations import build_relations

SCENARIO = Path(__file__).resolve().parents[1] / "data" / "scenarios" / "tno_1962"


class TnoRelationsCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = json.loads((SCENARIO / "relations.json").read_text(encoding="utf-8"))
        cls.countries = json.loads((SCENARIO / "countries.json").read_text(encoding="utf-8"))["countries"]
        cls.rows = cls.catalog["byTag"]

    def test_membership_observer_and_economic_affiliation_are_independent(self):
        self.assertEqual(self.rows["BRA"]["status"], "OFN_Observer")
        self.assertEqual(self.rows["BRA"]["bloc"], "organization_of_free_nations")
        self.assertEqual(self.rows["BRA"]["sphere"], "BRA")
        self.assertEqual(self.countries["BRA"]["alliance"], "")
        self.assertEqual(self.rows["PAN"]["sphere"], "USA")
        self.assertNotIn("bloc", self.rows["PAN"])
        self.assertEqual(self.rows["SIA"]["status"], "Sphere_Coequal")
        self.assertEqual(self.rows["SIA"]["sphere"], "JAP")
        self.assertEqual(self.countries["SIA"]["parent_owner_tag"], "")

    def test_opening_relations_preserve_distinct_project_and_source_hierarchies(self):
        self.assertEqual(self.countries["SHX"]["parent_owner_tag"], "JAP")
        self.assertEqual(self.rows["SHX"]["sourceParent"], "CHI")
        self.assertEqual(self.rows["SHX"]["sourceSubjectKind"], "autonomy_china_warlord_regime")
        self.assertEqual(self.rows["SHX"]["sphere"], "JAP")
        self.assertEqual(self.rows["MOR"]["sourceSubjectKind"], "autonomy_reliant")
        self.assertEqual(self.rows["SLG"]["sourceSubjectKind"], "autonomy_military_government")
        self.assertEqual(self.rows["NIE"]["sourceTag"], "ULS")
        self.assertEqual(self.rows["NIE"]["status"], "Pakt_Observer")
        self.assertEqual(self.rows["RKU"]["sourceTag"], "UKR")
        self.assertEqual(self.rows["RKU"]["status"], "Pakt_Autonomous_Reichskommissariat")
        self.assertEqual(self.rows["RKU"]["sourceSubjectKind"], "autonomy_integrated_reichskommissariat")

    def test_only_relevant_tags_and_localized_kinds_are_published(self):
        parents = {row.get("parent_owner_tag") for row in self.countries.values() if row["feature_count"]}
        for tag, record in self.rows.items():
            with self.subTest(tag=tag):
                country = self.countries[tag]
                self.assertTrue(country["feature_count"] or tag in parents)
                if "sphere" in record:
                    self.assertIn(record["sphere"], self.countries)
                    self.assertIn(record["sphereSource"], {"explicit", "subject", "faction", "inherited"})
                    if record["sphereSource"] == "inherited":
                        self.assertEqual(record["sphereVia"], country["parent_owner_tag"])
                if "status" in record:
                    self.assertTrue(self.catalog["statuses"][record["status"]]["zh"])
                    self.assertTrue(self.catalog["statuses"][record["status"]]["en"])
                if "sourceSubjectKind" in record:
                    self.assertIn(record["sourceParent"], self.countries)
                    self.assertTrue(self.catalog["subjectKinds"][record["sourceSubjectKind"]]["zh"])
        self.assertEqual(self.rows["PCZ"], {"sphere": "USA", "sphereSource": "inherited", "sphereVia": "USA"})
        self.assertEqual(self.rows["RGC"], {"sphere": "JAP", "sphereSource": "inherited", "sphereVia": "JAP"})


class TnoRelationsBuildTests(unittest.TestCase):
    def test_opening_date_and_initializer_rule_order(self):
        histories = {
            "USA": '''
                create_faction = Organization_of_Free_Nations
                add_to_faction = BRA
                set_autonomy = { target = PRI autonomy_state = autonomy_colony }
            ''',
            "BRA": '''
                add_ideas = { OFN_Independent_Member }
                1962.1.1.1 = {
                    remove_ideas = OFN_Independent_Member
                    add_ideas = OFN_Observer
                }
                1962.7.4 = { add_ideas = OFN_Independent_Member }
            ''',
            "PRI": "",
            "SIC": "add_ideas = Sphere_Corporate_Dependency",
        }
        countries = {
            "USA": {"feature_count": 3},
            "BRA": {"feature_count": 2},
            "PUE": {"feature_count": 1},
            "PCZ": {"feature_count": 1, "parent_owner_tag": "USA", "subject_kind": "territory"},
            "RGC": {"feature_count": 1},
            "SIC": {"feature_count": 0},
        }
        identities = {
            "original_to_project": {"SIC": {"default_project_tag": "SIC", "policy": "one_to_one"}},
            "preserved_custom": {"RGC": {}},
        }
        result = build_relations(
            countries, identities, set(), histories,
            """ideas = { hidden_ideas = {
                OFN_Independent_Member = {}
                OFN_Observer = {}
                Sphere_Corporate_Dependency = {}
            } }""",
            """TNO_Spheres_init = {
                USA = { set_variable = { ECON_SPHERE_LEADER = USA } }
                for_each_scope_loop = {
                    array = USA.faction_members
                    set_variable = { ECON_SPHERE_LEADER = USA }
                }
                for_each_scope_loop = {
                    array = USA.subjects
                    set_variable = { ECON_SPHERE_LEADER = USA }
                }
                every_country = {
                    limit = { OR = { tag = BRA } }
                    set_variable = { ECON_SPHERE_LEADER = BRA }
                }
            }""",
            {"PUE": "PRI", "RGC": "SIC"},
        )["byTag"]
        self.assertEqual(result["BRA"]["status"], "OFN_Observer")
        self.assertEqual(result["BRA"]["sphere"], "BRA")
        self.assertEqual(result["BRA"]["sphereSource"], "explicit")
        self.assertEqual(result["PUE"]["sourceTag"], "PRI")
        self.assertEqual(result["PUE"]["sphereSource"], "subject")
        self.assertEqual(result["PUE"]["sourceParent"], "USA")
        self.assertEqual(result["PCZ"]["sphereSource"], "inherited")
        self.assertNotIn("RGC", result)
        self.assertNotIn("SIC", result)
