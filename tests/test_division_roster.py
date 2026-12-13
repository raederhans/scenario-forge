from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent
import unittest

from tools.division_roster import read_roster


class DivisionRosterTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / "history/countries").mkdir(parents=True)
        (self.root / "history/units").mkdir()

    def write_script(self, filename, source):
        path = self.root / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(dedent(source), encoding="utf-8-sig")

    def write_one_division(self, name, label, province="11"):
        self.write_script(f"history/units/{name}.txt", f"""
            division_template = {{ name = "Infantry" regiments = {{ infantry = {{ x = 0 y = 0 }} }} }}
            units = {{ division = {{ name = "{label}" location = {province} division_template = "Infantry" }} }}
        """)

    def test_selects_dated_replacements_and_keeps_explicit_loads(self):
        self.write_script("history/countries/GER - Fixture.txt", """
            1940.1.1 = { set_oob = "future" }
            IF = {
                limit = { has_dlc = "Optional One" }
                set_oob = "dlc"
                ELSE_IF = {
                    limit = { OR = { has_dlc = "Optional Two" has_dlc = "Optional Three" } }
                    set_oob = "dlc"
                }
                ELSE = { set_oob = "early" }
            }
            1939.1.1 = {
                if = { limit = { has_dlc = "Optional Three" } set_oob = "dlc" }
                else_if = { limit = { NOT = { has_dlc = "Optional Three" } } set_oob = "late" }
                load_oob = "extra"
            }
            1939.8.14.13 = { set_oob = "too_late" }
        """)
        for name in ["early", "late", "extra", "dlc", "future", "too_late"]:
            self.write_one_division(name, name)
        countries = {"GER": {"feature_count": 1}}
        first, first_audit = read_roster(self.root, "hoi4_1936", countries, "1936.1.1.12")
        self.assertEqual([row["label"] for row in first], ["early"])
        self.assertEqual(first_audit["sourceFilesByNation"], {"GER": ["early"]})
        later, audit = read_roster(self.root, "hoi4_1939", countries, "1939.8.14.12")
        self.assertEqual([row["label"] for row in later], ["extra", "late"])
        self.assertEqual(audit["sourceFilesByNation"], {"GER": ["late", "extra"]})
        self.assertEqual(audit["dlcProfile"], "no_optional_dlc")
        self.assertEqual(audit["unresolvedScripts"], [])

    def test_protectorate_loads_the_1939_source_under_its_map_tag(self):
        self.write_script("history/countries/RKH - Fixture.txt", '1939.1.1 = { load_oob = "RKH_1939" }')
        self.write_one_division("RKH_1939", "Fixture", "11542")
        countries = {"BOM": {"feature_count": 75}}
        rows, audit = read_roster(self.root, "hoi4_1939", countries, "1939.8.14.12")
        self.assertEqual([(r["nationTag"], r["provinceId"]) for r in rows], [("BOM", 11542)])
        self.assertEqual(audit["countryTagAliases"], {"BOM": "RKH"})
        earlier, _ = read_roster(self.root, "hoi4_1936", countries, "1936.1.1.12")
        self.assertEqual(earlier, [])

    def test_names_use_explicit_ordered_pool_and_generated_values(self):
        self.write_script("history/countries/POL - Fixture.txt", "oob = POL_1936")
        self.write_script("history/units/POL_1936.txt", """
            division_template = {
                name = "Infantry"
                division_names_group = POL_Inf_01
                regiments = { infantry = { x = 0 y = 0 } infantry = { x = 0 y = 1 } }
            }
            division_template = {
                name = "Tank"
                regiments = { medium_armor = { x = 0 y = 0 } }
            }
            units = {
                division = { name = "Żelazna #1" location = "412" division_template = "Infantry" }
                division = {
                    division_name = { is_name_ordered = yes name_order = 4 }
                    location = 412
                    division_template = "Infantry"
                }
                division = {
                    division_name = { is_name_ordered = yes name_order = 42 }
                    location = 900
                    division_template = "Infantry"
                }
                division = { location = 900 division_template = "Tank" }
                division = { name = "No position" location = "invalid" division_template = "Tank" }
                fleet = { location = 412 }
                air_wings = { 412 = { air_wing = { name = "Air group" } } }
            }
        """)
        self.write_script("common/units/names_divisions/POL_fixture.txt", """
            POL_Inf_01 = {
                fallback_name = "%d. Piechoty"
                ordered = {
                    4 = { "%s Dywizja" "POL_description" }
                    42 = { "%NONEXISTENT Unresolved token" }
                }
            }
        """)
        countries = {"POL": {}}
        rows, audit = read_roster(self.root, "hoi4_1936", countries, "1936.1.1.12")
        self.assertEqual([row["label"] for row in rows], ["Żelazna #1", "IV Dywizja", "42. Piechoty", "4. Tank"])
        self.assertEqual([row["provinceId"] for row in rows], [412, 412, 900, 900])
        self.assertEqual([row["presetId"] for row in rows], ["inf", "inf", "inf", "arm"])
        self.assertEqual([row["nameSource"] for row in rows], ["explicit", "pool", "generated", "generated"])
        self.assertEqual(audit["nameSources"], {"explicit": 1, "pool": 1, "generated": 2})
        self.assertEqual(audit["invalidLocations"], [{"nationTag": "POL", "sourceFile": "POL_1936", "sourceOrdinal": 5}])
        self.assertEqual(audit["provinceCount"], 2)
        self.assertEqual(len(set(row["id"] for row in rows)), 4)
        for row in rows:
            self.assertRegex(row["id"], r"^hoi4_1936-pol-[A-Za-z0-9_-]+$")
        self.assertEqual(read_roster(self.root, "hoi4_1936", countries, "1936.1.1.12"), (rows, audit))

    def test_default_startup_rule_and_project_country_aliases(self):
        self.write_script("history/countries/UKR - Fixture.txt", "oob = UKR_1962")
        self.write_script("history/countries/ENG - Fixture.txt", "capital = 10")
        self.write_script("history/countries/FRA - Fixture.txt", "oob = missing")
        self.write_script("common/game_rules/fictional.txt", """
            content_status = {
                name = "FIXTURE_STATUS"
                default = { name = "NEW" }
                option = { name = "OLD" }
            }
        """)
        self.write_script("common/on_actions/fictional.txt", """
            on_actions = {
                on_startup = {
                    effect = {
                        if = {
                            limit = { has_game_rule = { rule = FIXTURE_STATUS option = OLD } }
                            ENG = { load_oob = ENG_OLD }
                        }
                        else = { ENG = { load_oob = ENG_NEW } }
                    }
                }
                on_other_event = { effect = { ENG = { load_oob = ENG_EVENTS } } }
            }
        """)
        for name in ["UKR_1962", "ENG_OLD", "ENG_NEW", "ENG_EVENTS"]:
            self.write_one_division(name, name)
        countries = {"RKU": {"feature_count": 2}, "UKR": {"feature_count": 0}, "ENG": {}, "FRA": {}, "FAK": {}}
        rows, audit = read_roster(self.root, "tno_1962", countries, "1962.1.1.1")
        self.assertEqual([(row["nationTag"], row["sourceFile"]) for row in rows],
                         [("ENG", "ENG_NEW"), ("RKU", "UKR_1962")])
        self.assertEqual(audit["startupOobByNation"], {"ENG": ["ENG_NEW"]})
        self.assertEqual(audit["countryTagAliases"]["RKU"], "UKR")
        self.assertEqual(audit["skipped"]["inactive"], ["UKR"])
        self.assertEqual(audit["skipped"]["noCountryHistory"], ["FAK", "FRA"])

    def test_unknown_condition_is_audited_without_guessing_the_branch(self):
        self.write_script("history/countries/GER - Fixture.txt", """
            oob = base
            if = { limit = { dynamic_game_flag = yes } set_oob = branch }
            else = { set_oob = fallback }
            load_oob = missing
        """)
        for name in ["base", "branch", "fallback"]:
            self.write_one_division(name, name)
        rows, audit = read_roster(self.root, "hoi4_1936", {"GER": {}}, "1936.1.1.12")
        self.assertEqual([row["label"] for row in rows], ["base"])
        self.assertEqual(audit["unresolvedScripts"], [{
            "sourceFile": "GER - Fixture", "gameTag": "GER", "reason": "unresolved_oob_condition",
        }])
        self.assertEqual(audit["skipped"]["missingOobFile"], [{"nationTag": "GER", "sourceFile": "missing"}])

    def test_german_command_headings_reset_after_corp_reserve_and_new_theatre(self):
        self.write_script("history/countries/GER - Fixture.txt", "oob = GER_1939")
        self.write_script("history/units/GER_1939.txt", """
            division_template = { name = "Infantry" }
            units = {
                ####### Oberkommando des Heeres #######
                ##### Heeresgruppe C (CO: Commander) #####
                ### 1. Armee (CO: A. Muster) ###
                # IV. Armeekorps (CO: B. Muster) #
                division = { name = "First division" division_template = "Infantry" location = 1 }
                # Grenzschutz-Abschnitts-Kommando Saarpfalz
                division = { name = "Border position" division_template = "Infantry" location = 2 }
                ### Heeresgruppe C Reserves ###
                division = { name = "Reserve" division_template = "Infantry" location = 3 }
                ##### Heeresgruppe Süd (CO: Commander) #####
                division = { name = "New group" division_template = "Infantry" location = 4 }
                ####### Another Branch #######
                division = { name = "Unverified branch" division_template = "Infantry" location = 5 }
            }
        """)
        rows, audit = read_roster(self.root, "hoi4_1939", {"GER": {}}, "1939.8.14.12")
        self.assertEqual(rows[0]["commandPath"], [
            {"level": "theater", "label": "Oberkommando des Heeres"},
            {"level": "army_group", "label": "Heeresgruppe C"},
            {"level": "army", "label": "1. Armee", "commander": "A. Muster"},
            {"level": "corps", "label": "IV. Armeekorps", "commander": "B. Muster"},
        ])
        self.assertEqual([node["level"] for node in rows[1]["commandPath"]], ["theater", "army_group", "army"])
        self.assertEqual([node["level"] for node in rows[2]["commandPath"]], ["theater", "army_group"])
        self.assertEqual(rows[3]["commandPath"][-1]["label"], "Heeresgruppe Süd")
        self.assertNotIn("commandPath", rows[4])
        self.assertEqual(audit["commandPathByNation"], {"GER": 4})
        self.assertEqual(audit["ambiguousCommanders"], {
            "GER_1939": [{"level": "army_group", "name": "commander"}],
        })

    def test_soviet_district_and_direct_subordination_reset_lower_commands(self):
        self.write_script("history/countries/SOV - Fixture.txt", "oob = SOV_1936")
        self.write_script("history/units/SOV_1936.txt", """
            units = {
                ##### Zapadnye TVD (Western Theatre) #####
                #### Moskva Voennyii Okrug (Moscow Military District) -- Moscow ####
                ### Moskva Gruppa Armiya (Moscow Army Group) -- Moscow ###
                # 2ya Strelkoviy Korpus
                division = { name = "Rifle division" location = 20 }
                # Subordinate to AG
                division = { name = "Army command division" location = 21 }
                # Subordinate to VO
                division = { name = "District division" location = 22 }
                # Directly subordinate to TVD
                division = { name = "Theatre division" location = 23 }
                #Cossack divs from Restore Cossack Units focus
                division = { name = "Unverified assignment" location = 24 }
            }
        """)
        rows, _ = read_roster(self.root, "hoi4_1936", {"SOV": {}}, "1936.1.1.12")
        self.assertEqual([len(row.get("commandPath", [])) for row in rows], [4, 3, 2, 1, 0])
        self.assertEqual([row["commandPath"][-1]["label"] for row in rows[:-1]],
                         ["2ya Strelkoviy Korpus", "Moskva Gruppa Armiya", "Moskva Voennyii Okrug", "Zapadnye TVD"])
        self.assertEqual(Counter(node["level"] for node in rows[0]["commandPath"]),
                         Counter(["theater", "army_group", "army", "corps"]))

    def test_opening_ordered_pool_uses_numeric_key_then_confirmed_name_note(self):
        self.write_script("history/countries/JAP - Fixture.txt", "oob = JAP_1939")
        self.write_script("history/units/JAP_1939.txt", """
            division_template = { name = "Infantry" division_names_group = JAP_Inf }
            units = {
                division = { # "Pool name takes precedence"
                    division_name = { is_name_ordered = yes name_order = 9 }
                    division_template = "Infantry"
                    location = 10
                }
                division = { # "Konoe Shidan"
                    division_name = { is_name_ordered = yes name_order = 601 }
                    division_template = "Infantry"
                    location = 11
                }
                division = {
                    #name = "Separate line name"
                    division_name = { is_name_ordered = yes name_order = 602 }
                    division_template = "Infantry"
                    location = 11
                }
                division = {
                    # Not a name annotation
                    division_name = { is_name_ordered = yes name_order = 603 }
                    division_template = "Infantry"
                    location = 11
                }
            }
        """)
        self.write_script("common/units/names_divisions/JAP_fixture.txt", """
            JAP_Inf = {
                ordered = { 9 = { "%d from pool" } 1 = { "First entry" } }
            }
        """)
        rows, audit = read_roster(self.root, "hoi4_1939", {"JAP": {}}, "1939.8.14.12")
        self.assertEqual([row["label"] for row in rows],
                         ["9 from pool", "Konoe Shidan", "Separate line name", "603. Infantry"])
        self.assertEqual([row["nameSource"] for row in rows], ["pool", "comment", "comment", "generated"])
        self.assertEqual(audit["annotatedNamesByNation"], {"JAP": 2})

    def test_shared_oob_is_applied_once_to_each_declared_country(self):
        self.write_script("history/countries/IRQ - Fixture.txt", "oob = IRQ_1962")
        self.write_script("history/countries/KUW - Fixture.txt", "oob = IRQ_1962")
        self.write_script("history/countries/UAE - Fixture.txt", "oob = IRQ_1962")
        self.write_one_division("IRQ_1962", "Infantry Division")
        rows, audit = read_roster(self.root, "tno_1962", {"ARE": {}, "IRQ": {}, "KUW": {}}, "1962.1.1.1")
        self.assertEqual([(row["nationTag"], row["provinceId"]) for row in rows],
                         [("ARE", 11), ("IRQ", 11), ("KUW", 11)])
        self.assertEqual(audit["sharedOobByFile"], {"IRQ_1962": ["ARE", "IRQ", "KUW"]})
        self.assertEqual(len({row["id"] for row in rows}), 3)

    def test_opening_state_owners_apply_dated_and_conditional_transfers(self):
        self.write_script("history/states/1-Sichuan.txt", """
            state = {
                id = 1
                history = {
                    owner = CHI
                    1936.1.1 = {
                        if = {
                            limit = { has_dlc = "No Compromise, No Surrender" }
                            transfer_state_to = SIC
                        }
                    }
                    1938.10.25 = { owner = CHI }
                }
            }
        """)
        self.write_script("history/states/2-Hebei.txt", """
            state = {
                id = 2
                history = {
                    owner = CHI
                    1936.1.1 = {
                        if = {
                            limit = { has_dlc = "No Compromise, No Surrender" }
                            HBC = { transfer_state = PREV }
                        }
                    }
                    1939.8.14.13 = { owner = CHI }
                }
            }
        """)
        for tag in ["CHI", "SIC", "HBC"]:
            self.write_script(f"history/countries/{tag} - Fixture.txt", f"oob = {tag}_1936")
            self.write_one_division(f"{tag}_1936", f"{tag} Infantry")
        countries = {"CHI": {}, "SIC": {}, "HBC": {}}
        normal, audit = read_roster(self.root, "hoi4_1936", countries, "1936.1.1.12")
        self.assertEqual([unit["nationTag"] for unit in normal], ["CHI"])
        self.assertEqual(audit["sourceOwnership"]["stateCounts"], {"CHI": 2})
        self.assertEqual(audit["skipped"]["differentCountryIdentity"], ["SIC"])
        expanded, audit = read_roster(self.root, "hoi4_1936", countries, "1936.1.1.12", dlc_profile="expanded")
        self.assertEqual([unit["nationTag"] for unit in expanded], ["HBC", "SCF"])
        self.assertEqual(audit["sourceOwnership"]["stateCounts"], {"HBC": 1, "SIC": 1})
        self.assertEqual(audit["countryTagAliases"], {"SCF": "SIC"})
        later, audit = read_roster(self.root, "hoi4_1939", countries, "1939.8.14.12", dlc_profile="expanded")
        self.assertEqual([unit["nationTag"] for unit in later], ["CHI", "HBC"])
        self.assertEqual(audit["sourceOwnership"]["stateCounts"], {"CHI": 1, "HBC": 1})

    def test_inactive_startup_branch_cannot_promote_nested_else(self):
        self.write_script("history/states/1-Original.txt", "state = { id = 1 history = { owner = CHI } }")
        self.write_script("history/states/2-Startup.txt", "state = { id = 2 history = { owner = CHI } }")
        self.write_script("common/game_rules/default.txt", """
            rule = { name = "AREA" default = { name = "unchanged" } option = { name = "decolonized" } }
        """)
        self.write_script("common/on_actions/fixture.txt", """
            on_actions = {
                on_startup = {
                    effect = {
                        if = {
                            limit = { has_game_rule = { rule = "AREA" option = "decolonized" } }
                            if = {
                                limit = { NOT = { has_dlc = "No Compromise, No Surrender" } }
                                1 = { transfer_state_to = GXC }
                            }
                            else = { GDC = { transfer_state = 1 } }
                        }
                        if = {
                            limit = { has_game_rule = { rule = "AREA" option = "unchanged" } }
                            2 = { transfer_state_to = SHX }
                        }
                    }
                }
            }
        """)
        for tag in ["CHI", "GDC", "GXC", "SHX"]:
            self.write_script(f"history/countries/{tag} - Fixture.txt", f"oob = {tag}_1936")
            self.write_one_division(f"{tag}_1936", f"{tag} Infantry")
        rows, audit = read_roster(self.root, "hoi4_1936", {"CHI": {}, "YUE": {}, "GXC": {}, "SHX": {}}, "1936.1.1.12")
        self.assertEqual([unit["nationTag"] for unit in rows], ["CHI", "SHX"])
        self.assertEqual(audit["sourceOwnership"]["stateCounts"], {"CHI": 1, "SHX": 1})

    def test_bookmark_and_startup_can_explicitly_activate_landless_oob(self):
        self.write_script("history/states/9-Protectorate.txt", "state = { id = 9 history = { owner = GER } }")
        self.write_script("history/countries/GER - Fixture.txt", """
            1939.1.1 = { activate_decision = GER_reichsprotektorat_bohemia_moravia }
        """)
        self.write_script("history/countries/RKH - Fixture.txt", 'oob = "RKH_1939"')
        self.write_script("common/on_actions/fixture.txt", """
            on_actions = { on_startup ={ effect = { IND = { load_oob = IND_1939 } } } }
        """)
        self.write_one_division("RKH_1939", "Protectorate Infantry")
        self.write_one_division("IND_1939", "Detached Infantry")
        countries = {"GER": {}, "BOM": {}}
        rows, audit = read_roster(self.root, "hoi4_1939", countries, "1939.8.14.12")
        self.assertEqual([unit["nationTag"] for unit in rows], ["BOM", "IND"])
        self.assertEqual(audit["sourceOwnership"]["withoutStates"], {
            "IND": "explicit_startup_oob", "RKH": "bookmark:GER - Fixture",
        })
        rows, _ = read_roster(self.root, "hoi4_1939", countries, "1938.1.1.12")
        self.assertEqual([unit["nationTag"] for unit in rows], ["IND"])

    def test_tno_source_owners_distinguish_real_containers_from_shared_placeholders(self):
        project = {"ARE": {}, "KUW": {}, "IRQ": {}, "QMA": {},
                   "AOI": {"feature_count": 0}, "RKO": {"feature_count": 0}}
        for i, tag in enumerate(["GUL", "IRQ", "QIN", "IEA", "OST"], 1):
            self.write_script(f"history/states/{i}.txt", f"state = {{ id = {i} history = {{ owner = {tag} }} }}")
        for tag in ["GUL", "IRQ", "QIN", "IEA", "OST", "UAE", "KUW"]:
            file = "IRQ_1962" if tag in {"UAE", "KUW"} else f"{tag}_1962"
            self.write_script(f"history/countries/{tag} - Fixture.txt", f"oob = {file}")
            self.write_one_division(file, f"{file} Infantry")
        rows, audit = read_roster(self.root, "tno_1962", project, "1962.1.1.1")
        self.assertEqual([unit["nationTag"] for unit in rows], ["AOI", "GUL", "IRQ", "QMA", "RKO"])
        self.assertEqual(audit["sourceOnlyCountries"], ["GUL"])
        self.assertEqual(audit["sharedOobByFile"], {})
        self.assertEqual({i["gameTag"] for i in audit["skipped"]["inactiveAtSource"]}, {"UAE", "KUW"})
        self.assertEqual(read_roster(self.root, "tno_1962", project, "1962.1.1.1", dlc_profile="expanded"),
                         (rows, audit))

    def test_expanded_roster_uses_integrated_and_optional_conditions_with_variant_commands(self):
        self.write_script("history/countries/GER - Fixture.txt", """
            IF = {
                limit = {
                    has_dlc = "Waking the Tiger"
                    has_dlc = "Together for Victory"
                    has_dlc = "Death or Dishonor"
                    has_dlc = "Man the Guns"
                    NOT = { has_dlc = "Unlisted DLC" }
                }
                if = {
                    limit = {
                        has_dlc = "No Step Back"
                        has_dlc = "No Compromise, No Surrender"
                        has_dlc = "Gotterdammerung"
                        has_dlc = "La Resistance"
                        has_dlc = "By Blood Alone"
                        has_dlc = "Peace For Our Time"
                        has_dlc = "Arms Against Tyranny"
                    }
                    set_oob = "GER_1936_nsb"
                }
                else = { set_oob = "GER_1936" }
            }
        """)
        for filename, label in [("GER_1936", "Base Infantry"), ("GER_1936_nsb", "Expanded Infantry")]:
            self.write_script(f"history/units/{filename}.txt", f"""
                units = {{
                    ##### Oberkommando des Heeres #####
                    ### 1. Armee ###
                    # II. Armeekorps
                    division = {{ name = "{label}" location = 11 }}
                }}
            """)
        normal, baseline = read_roster(self.root, "hoi4_1936", {"GER": {}}, "1936.1.1.12")
        expanded, extension = read_roster(self.root, "hoi4_1936", {"GER": {}}, "1936.1.1.12", dlc_profile="expanded")
        self.assertEqual([normal[0]["label"], expanded[0]["label"]], ["Base Infantry", "Expanded Infantry"])
        self.assertEqual(expanded[0]["commandPath"], normal[0]["commandPath"])
        self.assertEqual(baseline["sourceOwnership"], {"mode": "country_history_only"})
        self.assertEqual(baseline["baseGameDlc"], extension["baseGameDlc"])
        self.assertEqual(len(set(extension["enabledDlc"]) - set(baseline["enabledDlc"])), 7)

    def test_swiss_scripted_militia_template_resolves_without_fabricating_a_pool(self):
        self.write_script("history/countries/SWI - Fixture.txt", """
            oob = SWI_1939_BBA
        """)
        self.write_script("history/units/SWI_1939_BBA.txt", """
            units = {
                ###### Schweizer Armee ######
                division = { division_template = "Swiss Citizen Militia" location = 10 }
            }
        """)
        self.write_script("common/scripted_effects/SWI_scripted_effects.txt", """
            SWI_upgrade_template_and_divisions = {
                else_if = {
                    limit = { NOT = { has_variable = SWI_militia_template_level } }
                    division_template = { name = "Swiss Citizen Militia" regiments = { militia = { x = 0 } } }
                }
            }
        """)
        rows, audit = read_roster(self.root, "hoi4_1939", {"SWI": {}}, "1939.8.14.12", dlc_profile="expanded")
        self.assertEqual([(row["label"], row["presetId"], row["nameSource"]) for row in rows],
                         [("1. Swiss Citizen Militia", "militia", "generated")])
        self.assertEqual(audit["unidentifiedTemplates"], [])

    def test_repeated_generated_names_remain_identical_until_display_numbering(self):
        self.write_script("history/countries/AZH - Fixture.txt", "oob = AZH_1962")
        self.write_script("history/units/AZH_1962.txt", """
            division_template = { name = "Infantry" }
            units = {
                division = {
                    division_name = { is_name_ordered = yes name_order = 3 }
                    division_template = "Infantry"
                    location = 11
                }
                division = {
                    division_name = { is_name_ordered = yes name_order = 3 }
                    division_template = "Infantry"
                    location = 11
                }
            }
        """)
        rows, _ = read_roster(self.root, "tno_1962", {"AZH": {}}, "1962.1.1.1")
        self.assertEqual([row["label"] for row in rows], ["3. Infantry", "3. Infantry"])
        self.assertEqual([row["nameSource"] for row in rows], ["generated", "generated"])

    def test_french_national_reserves_and_british_new_command_reset_parent_theatre(self):
        self.write_script("history/countries/FRA - Fixture.txt", "oob = FRA_1939")
        self.write_script("history/units/FRA_1939.txt", """
            units = {
                ######### Grand Quartier Général ########
                ####### Théatre d'Opérations du Nord-Est (CO: Georges) #######
                ##### Groupe d'Armées 1 (CO: Bilotte) #####
                ### 1re Armée (CO: Blanchard) ###
                # IVe Corps d'Armée (CO: Boris) #
                #division = { location = 900 }
                division = { name = "Field Infantry" location = 11 }
                ##### GQC Reserves #####
                division = { name = "National reserve" location = 12 }
                ### 7e Armée (CO: Giraud) ###
                division = { name = "Assigned reserve" location = 13 }
            }
        """)
        self.write_script("history/countries/ENG - Fixture.txt", "oob = ENG_1939")
        self.write_script("history/units/ENG_1939.txt", """
            units = {
                ####### MIDDLE EAST & AFRICA THEATRE #######
                ##### Middle East Command (CO: Wavell) #####
                ### British Troops in Egypt (CO: Wilson) ###
                division = { name = "Cairo garrison" location = 21 }
                ### Ceylon Command ### # Following geographic command
                division = { name = "Ceylon garrison" location = 22 }
            }
        """)
        rows, _ = read_roster(self.root, "hoi4_1939", {"FRA": {}, "ENG": {}}, "1939.8.14.12")
        paths = {row["label"]: [entry["label"] for entry in row["commandPath"]] for row in rows}
        self.assertEqual(paths, {
            "Field Infantry": ["Théatre d'Opérations du Nord-Est", "Groupe d'Armées 1",
                               "1re Armée", "IVe Corps d'Armée"],
            "National reserve": ["Grand Quartier Général"],
            "Assigned reserve": ["Grand Quartier Général", "7e Armée"],
            "Cairo garrison": ["MIDDLE EAST & AFRICA THEATRE", "Middle East Command", "British Troops in Egypt"],
            "Ceylon garrison": ["Ceylon Command"],
        })

    def test_tno_chinese_area_armies_and_wuhan_are_independent(self):
        self.write_script("history/countries/CHI - Fixture.txt", "oob = CHI_1962")
        self.write_script("history/units/CHI_1962.txt", """
            units = {
                ## 1st Area Army 第一方面軍
                division = { name = "First area Infantry" location = 11 }
                ## 10th Area Army 第十方面軍 （原獨立第十軍）
                division = { name = "Tenth area Infantry" location = 12 }
                ## Wuhan High Command （武漢行營）
                division = { name = "Wuhan Infantry" location = 13 }
                ## Police Army 警衛軍
                division = { name = "Police Infantry" location = 14 }
            }
        """)
        rows, _ = read_roster(self.root, "tno_1962", {"CHI": {}}, "1962.1.1.1")
        self.assertEqual([row["commandPath"] for row in rows], [
            [{"level": "army_group", "label": "1st Area Army 第一方面軍"}],
            [{"level": "army_group", "label": "10th Area Army 第十方面軍"}],
            [{"level": "army", "label": "Wuhan High Command 武漢行營"}],
            [{"level": "army", "label": "Police Army 警衛軍"}],
        ])

    def test_tno_turkish_army_replaces_only_the_subordinate_corp_branch(self):
        self.write_script("history/countries/TUR - Fixture.txt", "oob = TUR_1962")
        self.write_script("history/units/TUR_1962.txt", """
            units = {
                ##### Türk Kara Kuvvetleri #####
                ### Birinci Ordusu (İstanbul) ###
                ## İkinci Kolordusu (Çanakkale) ##
                division = { name = "First corps Infantry" location = 11 }
                ### İkinci Ordusu (Malatya) ###
                division = { name = "Army reserve" location = 12 }
                ## Dördüncü Kolordusu (Ankara) ##
                division = { name = "Second corps Infantry" location = 13 }
            }
        """)
        rows, _ = read_roster(self.root, "tno_1962", {"TUR": {}}, "1962.1.1.1")
        self.assertEqual([[entry["label"] for entry in row["commandPath"]] for row in rows], [
            ["Türk Kara Kuvvetleri", "Birinci Ordusu", "İkinci Kolordusu"],
            ["Türk Kara Kuvvetleri", "İkinci Ordusu"],
            ["Türk Kara Kuvvetleri", "İkinci Ordusu", "Dördüncü Kolordusu"],
        ])
