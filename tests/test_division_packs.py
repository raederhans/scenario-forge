"""Opening rosters must be usable without a local game installation."""
from collections import Counter, defaultdict
import unittest

from tools.build_division_rosters import (
    BASE_PROFILE, EXPANDED_PROFILE, LEVELS, ROOT, TARGET, build_pack, read_json,
)


class DivisionPackTests(unittest.TestCase):
    def test_bookmark_contents_and_land_references(self):
        # The two profiles are alternate starts for the same scenario.
        expected = {
            "hoi4_1936": (1068, 80, 25, {"GER": 30, "SOV": 138, "CHI": 57, "BRM": 2, "SCF": 0}),
            "hoi4_1936.expanded": (1207, 89, 25, {"CHI": 85, "SCF": 35, "SIC": 0, "XIC": 17, "NXM": 5}),
            "hoi4_1939": (1506, 76, 20, {"GER": 122, "SOV": 242, "BOM": 1, "SWI": 21}),
            "hoi4_1939.expanded": (1544, 79, 20, {"BOM": 1, "SWI": 43, "COG": 4}),
            "tno_1962": (1700, 165, 7, {"GER": 110, "QMA": 10, "RKO": 11, "AOI": 9, "GUL": 3,
                                       "IRQ": 4, "ARE": 0, "KUW": 0}),
        }
        for name, (total, nations, reserve, country_counts) in expected.items():
            with self.subTest(name=name):
                pack = read_json(TARGET / f"{name}.json")
                scenario, _, suffix = name.partition(".")
                folder = ROOT / "data/scenarios" / scenario
                self.assertEqual(pack["scenarioId"], scenario)
                self.assertEqual(pack["bookmarkDate"], read_json(folder / "manifest.json")["bookmark_date"])
                self.assertEqual(pack["dlcProfile"], EXPANDED_PROFILE if suffix else BASE_PROFILE)
                owners = read_json(folder / "owners.by_feature.json")["owners"]
                units = pack["divisions"]
                self.assertEqual(len(units), total)
                self.assertEqual(len({unit["id"] for unit in units}), total)
                counts = Counter(unit["nationTag"] for unit in units)
                self.assertEqual(len(counts), nations)
                self.assertEqual({tag: counts[tag] for tag in country_counts}, country_counts)
                self.assertEqual(sum(unit["anchor"] is None for unit in units), reserve)
                commands = {hq["id"]: hq for hq in pack["headquarters"]}
                self.assertEqual(len(commands), len(pack["headquarters"]))
                for hq in commands.values():
                    self.assertEqual(hq["source"], "roster")
                    if hq["parentId"]:
                        parent = commands[hq["parentId"]]
                        self.assertEqual(parent["nationTag"], hq["nationTag"])
                        self.assertLess(LEVELS.index(parent["level"]), LEVELS.index(hq["level"]))
                names = defaultdict(list)
                for row in units:
                    self.assertTrue(row["label"].strip())
                    names[row["nationTag"], row["label"].strip().casefold()].append(row)
                    self.assertFalse(row["frontId"])
                    if row["hqId"]:
                        self.assertEqual(commands[row["hqId"]]["nationTag"], row["nationTag"])
                    origin = row["origin"]
                    self.assertEqual(origin["scenarioId"], scenario)
                    self.assertGreater(origin["provinceId"], 0)
                    self.assertTrue(origin["sourceFile"])
                    if origin.get("locationIssue") != "source_non_land_province":
                        self.assertGreater(origin["region"]["id"], 0)
                        self.assertTrue(origin["region"]["en"].strip())
                        if scenario.startswith("hoi4_"):
                            self.assertTrue(origin["region"]["zh"].strip())
                    self.assertIn(origin["nameSource"], ("explicit", "comment", "pool", "generated"))
                    anchor = row["anchor"]
                    if not anchor:
                        self.assertEqual(origin["locationSource"], "unresolved")
                        self.assertTrue(origin["locationIssue"])
                        continue
                    self.assertNotIn("locationIssue", origin)
                    self.assertIn(origin["locationSource"], ("host", "projected", "adjusted"))
                    self.assertLessEqual(abs(anchor["lon"]), 180)
                    self.assertLessEqual(abs(anchor["lat"]), 90)
                    self.assertIn(anchor["featureId"], owners)
                for group in names.values():
                    if len(group) == 1:
                        self.assertNotIn("displayOrdinal", group[0]["origin"])
                    else:
                        ordered = sorted(group, key=lambda row: row["id"])
                        self.assertEqual([row["origin"]["displayOrdinal"] for row in ordered],
                                         list(range(1, len(group) + 1)))

    def test_source_commands_share_only_the_same_parent_path(self):
        row = dict(id="1", label="A", nationTag="AAA", presetId="inf", provinceId=4, sourceFile="example",
                   nameSource="explicit", locationSource="unresolved",
                   commandPath=[dict(level="army", label="1"), dict(level="corps", label="Reserve")])
        other = dict(row, id="3", commandPath=[dict(level="army", label="2"), row["commandPath"][1]])
        pack = build_pack("test", "1936.1.1", [row, dict(row, id="2"), other])
        self.assertEqual(len(pack["headquarters"]), 4)
        a, b, c = pack["divisions"]
        self.assertEqual(a["hqId"], b["hqId"])
        self.assertNotEqual(a["hqId"], c["hqId"])
        self.assertIsNone(a["anchor"])
        with self.assertRaisesRegex(ValueError, "Duplicate division"):
            build_pack("test", "1936.1.1", [row, row])
        with self.assertRaisesRegex(ValueError, "Invalid command path"):
            build_pack("test", "1936.1.1", [dict(row, commandPath=row["commandPath"][::-1])])

    def test_duplicate_numbers_are_independent_of_import_order_and_keep_the_source_label(self):
        fixture = dict(label="VI Corps", nationTag="AAA", presetId="inf", provinceId=4, sourceFile="example",
                       nameSource="comment", locationSource="unresolved")
        rows = [dict(fixture, id="aa-0008"), dict(fixture, id="aa-0002"),
                dict(fixture, id="bb-0002", nationTag="BBB")]

        def labels_by_id(roster):
            return {unit["id"]: (unit["label"], unit["origin"].get("displayOrdinal"), unit["origin"]["nameSource"])
                    for unit in build_pack("test", "1936.1.1", roster)["divisions"]}

        self.assertEqual(labels_by_id(rows), labels_by_id(reversed(rows)))
        self.assertEqual(labels_by_id(rows), {
            "aa-0008": ("VI Corps", 2, "comment"),
            "aa-0002": ("VI Corps", 1, "comment"),
            "bb-0002": ("VI Corps", None, "comment"),
        })
