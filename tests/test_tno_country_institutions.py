"""Verify that opening institutions and their map locators stay aligned."""

import math
import unittest

from tools.build_tno_country_institutions import OUTPUT_NAME, SCENARIO, build_institutions, load


class CountryInstitutionsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = load(SCENARIO / OUTPUT_NAME)
        cls.entries = cls.doc["byTag"]
        cls.countries = load(SCENARIO / "countries.json")["countries"]
        cls.owners = load(SCENARIO / "owners.by_feature.json")["owners"]
        cls.cores = load(SCENARIO / "cores.by_feature.json")["cores"]

    def assert_bilingual(self, text):
        self.assertTrue(text["zh"].strip())
        self.assertTrue(text["en"].strip())

    def test_catalog_rebuilds_using_project_assets(self):
        self.assertEqual(self.doc, build_institutions())

    def test_each_institution_has_localized_content_and_known_map_targets(self):
        self.assertEqual(self.doc["version"], 1)
        self.assertEqual(self.doc["sourceVersion"], "1.10.0c")
        self.assertEqual(
            set(self.entries), {"JAP", "CHI", "GNG", "MAN", "IBR", "CAN", "BRA", "SAF", "GER", "USA"}
        )
        for code, entry in self.entries.items():
            with self.subTest(code=code):
                self.assertGreater(self.countries[code]["feature_count"], 0)
                self.assert_bilingual(entry["title"])
                self.assertGreaterEqual(len(entry["sections"]), 2)
                labels = set()
                mapped = []
                for section in entry["sections"]:
                    self.assert_bilingual(section["label"])
                    self.assert_bilingual(section["summary"])
                    self.assertNotIn(section["label"]["en"], labels)
                    labels.add(section["label"]["en"])
                    self.assertTrue(section["source"])
                    self.assertTrue(section["rows"])
                    for row in section["rows"]:
                        self.assert_bilingual(row["label"])
                        self.assert_bilingual(row["value"])
                        if "tag" in row:
                            mapped.append(row["tag"])
                            self.assertGreater(self.countries[row["tag"]]["feature_count"], 0)
                        if "ids" in row:
                            ids = row["ids"]
                            mapped.extend(ids)
                            self.assertTrue(ids)
                            self.assertEqual(len(set(ids)), len(ids))
                            self.assertTrue(set(ids).issubset(self.owners))
                            west, south, east, north = row["bounds"]
                            self.assertTrue(all(math.isfinite(x) for x in row["bounds"]))
                            self.assertTrue(-180 <= west < east <= 180)
                            self.assertTrue(-90 <= south < north <= 90)
                self.assertTrue(mapped)

    def test_japanese_and_guangdong_opening_seats_match_their_initializers(self):
        def opening_seats(tag):
            return {
                row["label"]["en"]: int(row["value"]["en"].split()[0])
                for row in self.entries[tag]["sections"][0]["rows"]
            }

        diet = opening_seats("JAP")
        self.assertEqual(sum(diet.values()), 465)
        self.assertEqual(diet["Conservatives · Ino Hiroya"], 146)
        self.assertEqual(diet["Independents · Miki Takeo"], 116)
        legco = opening_seats("GNG")
        self.assertEqual(sum(legco.values()), 100)
        self.assertEqual(
            legco, {
                "Civil Administration · Suzuki bloc": 30,
                "Yasuda": 25,
                "Matsushita": 20,
                "Fujitsu": 15,
                "Sony": 10,
                "Cheung Kong": 0,
                "Hitachi": 0,
            },
        )

    def test_guangdong_demographics_have_distinct_urban_map_locations(self):
        urban = self.entries["GNG"]["sections"][1]
        rows = {row["label"]["zh"]: row for row in urban["rows"]}
        for label, proportions, center in (
            ("广州", "30% · 24% · 46%", (113.25, 23.11667)),
            ("香港", "29% · 23% · 48%", (114.17, 22.30)),
            # GeoNames Macau city anchor from world_cities.geojson is
            # inside the corrected Macao administrative land coverage.
            ("澳门", "33% · 26% · 41%", (113.54611, 22.20056)),
        ):
            row = rows[label]
            self.assertEqual(row["value"]["en"], proportions)
            self.assertEqual({self.owners[key] for key in row["ids"]}, {"GNG"})
            west, south, east, north = row["bounds"]
            self.assertLessEqual(west, center[0])
            self.assertLessEqual(center[0], east)
            self.assertLessEqual(south, center[1])
            self.assertLessEqual(center[1], north)
        self.assertEqual(rows["澳门"]["ids"], ["MO_ADMIN0_PASSTHROUGH"])
        self.assertTrue(all(key.startswith("HK_") for key in rows["香港"]["ids"]))

    def test_opening_administration_is_kept_distinct_from_map_coring(self):
        regions = self.entries["CHI"]["sections"][1]
        self.assertEqual({row["tag"] for row in regions["rows"]}, {"SHX", "GXC", "GUZ", "YUN", "MEN", "GMA"})
        gansu = next(row for row in regions["rows"] if row["tag"] == "GMA")
        self.assertEqual(gansu["value"]["en"], "Military government in the mod · GAN")
        self.assertTrue(all(self.countries[row["tag"]]["parent_owner_tag"] == "JAP" for row in regions["rows"]))
        kwantung = self.entries["MAN"]["sections"][1]["rows"][1]
        self.assertEqual(len(kwantung["ids"]), 2)
        for feature in kwantung["ids"]:
            self.assertEqual(self.owners[feature], "JAP")
            self.assertIn("MAN", self.cores[feature])
        peninsular = self.entries["IBR"]["sections"][1]
        self.assertEqual(len(peninsular["rows"][0]["ids"]), 23)
        protectorates = self.entries["SAF"]["sections"][1]
        self.assertEqual({row["tag"] for row in protectorates["rows"]}, {"BTS", "LTH", "SWZ"})


if __name__ == "__main__":
    unittest.main()
