"""Exercise the identity catalog without requiring an installed game."""

import json
import unittest
from xml.etree import ElementTree

from tools.build_tno_unification_identities import (
    ROOT,
    SCENARIO,
    build_catalog,
    capital_choices,
)


def load(name):
    return json.loads((SCENARIO / name).read_text(encoding="utf-8"))


class UnificationIdentitiesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = load("unification_identities.json")
        cls.routes = cls.catalog["byTag"]
        cls.overrides = load("city_overrides.json")
        cls.owners = load("owners.by_feature.json")["owners"]
        cls.countries = load("countries.json")["countries"]

    def test_names_rebuild_independently_of_workshop(self):
        names = {
            route["cosmeticTag"]: route["name"]["en"]
            for entries in self.routes.values() for route in entries
        }
        self.assertEqual(build_catalog(names), self.catalog)

    def test_distinct_routes_and_stages(self):
        seen = set()
        for tag, routes in self.routes.items():
            self.assertIn(tag, self.countries)
            self.assertIn("regional", [row["stage"] for row in routes])
            for row in routes:
                with self.subTest(tag=tag, identity=row["id"]):
                    self.assertNotIn(row["id"], seen)
                    seen.add(row["id"])
                    self.assertIn(row["stage"], {"regional", "superregional", "national"})
                    for text in (row["name"], row["route"]):
                        self.assertTrue(text["zh"].strip() and text["en"].strip())
        for tag in ("WRS", "SAM", "VYT", "KOM", "OMS", "TOM", "IRK", "MAG"):
            self.assertEqual(
                {r["stage"] for r in self.routes[tag]}, {"regional", "superregional", "national"}
            )
        self.assertEqual(
            [r["name"]["zh"] for r in self.routes["RUR"]],
            ["中西伯利亚大公国", "西伯利亚王国", "罗斯王国"],
        )
        self.assertEqual(
            {r["name"]["en"] for r in self.routes["TOM"] if r["stage"] == "national"},
            {"Commonwealth of Russia", "Republic of Russia"},
        )
        self.assertEqual({row["stage"] for row in self.routes["ORN"]}, {"regional"})

    def test_capitals_are_real_scenario_cities_and_start_at_home(self):
        for tag, routes in self.routes.items():
            for route in routes:
                options = route["capitals"]
                self.assertEqual(options[0]["cityId"], self.overrides["capitals_by_tag"][tag])
                self.assertEqual(self.owners[options[0]["featureId"]], tag)
                self.assertGreater(len(options), 1)
                self.assertEqual(len(set(city["cityId"] for city in options)), len(options))
                for city in options:
                    target = self.overrides["cities"][city["cityId"]]
                    self.assertFalse(target.get("hidden"))
                    self.assertIn(city["featureId"], self.owners)
                    self.assertEqual(target["host_feature_id"], city["featureId"])
                    self.assertTrue(city["name"]["zh"] and city["name"]["en"])
        zhukov = next(r for r in self.routes["WRS"] if r["cosmeticTag"] == "WRS_USSR_zhukov")
        self.assertEqual(
            [option["cityId"] for option in zhukov["capitals"]],
            [self.overrides["capitals_by_tag"][tag] for tag in ("WRS", "KOM", "VYT")],
        )

    def test_capital_on_foreign_land_is_rejected_during_build(self):
        feature = self.routes["WRS"][0]["capitals"][0]["featureId"]
        with self.assertRaises(ValueError):
            capital_choices("WRS", self.overrides, {}, {**self.owners, feature: "RKM"})

    def test_flags_are_local_standalone_vector_images(self):
        flags = {row["flag"] for entries in self.routes.values() for row in entries}
        for url in flags:
            path = (ROOT / url).resolve()
            self.assertEqual(path.parent, (SCENARIO / "unification_flags").resolve())
            svg = ElementTree.parse(path).getroot()
            self.assertEqual(svg.tag, "{http://www.w3.org/2000/svg}svg")
            self.assertTrue(svg.get("viewBox"))
            self.assertGreater(len(svg), 0)
            for element in svg.iter():
                self.assertIn(element.tag.split("}")[-1], {"svg", "rect", "path", "circle"})
                self.assertFalse(any(k.endswith("href") for k in element.attrib))


if __name__ == "__main__":
    unittest.main()
