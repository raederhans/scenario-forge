import unittest
from collections import Counter

from tools.build_tno_unification import OUTPUT, SCENARIO, build, read


class TnoUnificationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.owners = read(SCENARIO / "owners.by_feature.json")["owners"]
        cls.atlas = read(OUTPUT)
        cls.regions = {row["id"]: set(row["ids"]) for row in cls.atlas["regions"]}
        cls.districts = read(SCENARIO / "district_groups.manual.json")["tags"]

    def territory(self, *tags):
        return {fid for fid, tag in self.owners.items() if tag in tags}

    def district(self, tag, key):
        return set(self.districts[tag]["districts"][key]["feature_ids"])

    def test_published_map_matches_build_and_all_ids_are_live(self):
        self.assertEqual(self.atlas, build())
        self.assertEqual(len(self.regions), len(self.atlas["regions"]))
        for row in self.atlas["regions"]:
            with self.subTest(region=row["id"]):
                self.assertTrue(row["ids"])
                self.assertEqual(len(row["ids"]), len(set(row["ids"])))
                self.assertFalse(set(row["ids"]) - self.owners.keys())
                for lang in ("zh", "en"):
                    self.assertTrue(row["name"][lang].strip())
                    self.assertTrue(row["description"][lang].strip())

    def test_russian_parcels_are_partitioned_once_and_onega_stays_optional(self):
        countries = read(SCENARIO / "countries.json")["countries"]
        tags = {t for t in set(self.owners.values())
                if countries[t].get("inspector_group_id") == "scenario_group_russia_region"}
        self.assertEqual(set(self.atlas["homeByTag"]), tags)
        parts = ("west_russia", "west_siberia", "central_siberia", "far_east", "southern_urals", "onega")
        self.assertEqual(Counter(fid for key in parts for fid in self.regions[key]), Counter(self.territory(*tags)))
        self.assertEqual(self.regions["onega"], self.territory("ONG"))
        self.assertEqual(self.regions["russia"], self.territory(*(tags - {"ONG"})))
        for tag, home in self.atlas["homeByTag"].items():
            if tag != "ONG":
                self.assertTrue(self.territory(tag) & self.regions[home], tag)

    def test_unification_stages_keep_southern_urals_separate_until_final_union(self):
        r = self.regions
        self.assertEqual(r["western_union"], r["west_russia"] | r["west_siberia"])
        self.assertEqual(r["eastern_union"], r["central_siberia"] | r["far_east"])
        self.assertEqual(r["russia"], r["western_union"] | r["eastern_union"] | r["southern_urals"])
        self.assertTrue(self.territory("ORN", "ORS", "MGN", "URL", "OUR") <= r["southern_urals"])
        self.assertTrue(r["russia"].isdisjoint(self.territory("KAZ", "RKM", "RKK", "MAN", "FIN", "JAP")))

    def test_cross_border_states_and_inland_enclaves(self):
        r = self.regions
        self.assertEqual(self.territory("VOK") & r["west_russia"], self.district("VOK", "state_869"))
        self.assertEqual(self.territory("VOK") & r["west_siberia"], self.district("VOK", "state_863"))
        self.assertEqual(self.territory("NRL") & r["far_east"], self.district("NRL", "state_890"))
        self.assertEqual(self.territory("IRK") & r["central_siberia"], self.district("IRK", "state_567"))
        self.assertTrue(self.district("BRY", "state_565") <= r["far_east"])
        self.assertTrue(self.territory("PFC") <= r["far_east"])
        self.assertTrue(self.territory("PRC") <= r["central_siberia"])
        self.assertIn("RU_RAY_50074027B23262720042196", r["central_siberia"])  # Muravlenko
        self.assertIn("RU_RAY_50074027B34679445513717", r["southern_urals"])  # Salavat
        self.assertIn("RU_RAY_50074027B5244237471572", r["southern_urals"])  # Sterlitamak
        self.assertIn("RU_RAY_50074027B61219657375498", r["west_siberia"])  # Kogalym

    def test_historical_claims_stop_at_their_opening_frontiers(self):
        r = self.regions
        for claim, tag in (("moskowien", "RKM"), ("kaukasien", "RKK"), ("kazakhstan", "KAZ")):
            self.assertEqual(r[claim], self.territory(tag))
        self.assertTrue(r["kola"].isdisjoint(r["karelia"]))
        self.assertIn("RU_RAY_50074027B59329255842991", r["kola"])  # Petsamo
        self.assertIn("ISLAND_NE_RUS_2333_7623cd0fccb3", r["kola"])  # Kildin Island
        self.assertIn("RU_RAY_50074027B13545966526097", r["karelia"])  # Vyborg
        self.assertEqual(r["kola"] | r["karelia"], self.territory("FIN") & r["ussr_1991"])
        self.assertEqual(r["urajio"], {"RU_MRG_79a4de3821cf__SPLIT_URAJIO"})
        self.assertEqual(r["urajio"], self.district("JAP", "urajio"))
        self.assertTrue(r["urajio"].isdisjoint(r["sakhalin_kurils"] | r["outer_manchuria"]))
        self.assertEqual(r["sakhalin_kurils"] | r["urajio"], self.territory("JAP") & r["ussr_1991"])
        self.assertEqual(r["amur_frontier"], self.district("MAN", "hailanpao_amur"))
        self.assertEqual(r["outer_manchuria"], r["amur_frontier"] | self.district("MAN", "lower_amur")
                         | self.district("MAN", "ussuri") | self.district("MAN", "southern_primorye"))
        self.assertTrue(r["amur_frontier"] < r["outer_manchuria"] < self.territory("MAN"))
        self.assertTrue(r["russia"] | r["onega"] < r["ussr_1991"])
        self.assertTrue(self.territory("ARM", "OE00", "OE01", "OE02", "OE03", "RKU", "TNS", "CRI",
                                      "TKM", "UZB", "KGZ", "TJK") <= r["ussr_1991"])
        self.assertIn("TJK-366", r["ussr_1991"])  # Gorno-Badakhshan, held by Afghanistan
        self.assertIn("AZE-2422", r["ussr_1991"])  # Nakhchivan, held by Iran
        self.assertFalse(self.territory("MON", "MEN", "CHI", "KOR") & r["ussr_1991"])

    def test_recovered_russian_islands_follow_geographic_source(self):
        r = self.regions
        islands = {
            "ISLAND_NE_RUS_2321_3e898cab52e1",  # Yttygran
            "ISLAND_NE_RUS_2603_71c05a966b18",  # Kolchak
            "ISLAND_NE_RUS_2616_5312d0179c91",  # Matua
        }
        self.assertTrue(islands <= r["russia"] <= r["ussr_1991"])
        self.assertIn("ISLAND_NE_RUS_2354_36c9e2d94154", r["moskowien"] & r["ussr_1991"])


if __name__ == "__main__":
    unittest.main()
