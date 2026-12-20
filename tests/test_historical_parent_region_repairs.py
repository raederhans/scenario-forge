import unittest

from map_builder.json_source import read_json_source

from tools.repair_historical_parent_regions import (
    RULE_PATH,
    append_rcw_geographic_parents,
    apply_tno_parent_repairs,
    prepare_rcw_spec,
    project_tno_specs,
    project_tno_mutations,
)


def district(gid, members, name=None):
    return {
        "district_id": gid,
        "name_en": name or gid,
        "name_zh": name or gid,
        "feature_ids": members,
    }


def payload(**tags):
    return {"tags": {
        tag: {"tag": tag, "districts": groups}
        for tag, groups in tags.items()
    }}


class HistoricalParentRepairTests(unittest.TestCase):
    def test_move_split_descendants_and_inherit_reviewed_parent(self):
        original = payload(
            AAA={"old": district("old", ["split-west", "other"])},
            BBB={"old": district("old", ["split-east"])},
        )
        owners = {
            "split-west": "AAA", "split-east": "BBB",
            "other": "AAA", "new-island": "AAA",
        }
        rules = {"moves": [{
            "feature_id": "parent",
            "owner": "AAA", "from_group": "old", "to_group": "reviewed",
            "name_en": "Reviewed coastal region", "name_zh": "沿海地区",
        }]}
        splits = {"parent": ["split-west", "split-east"]}
        restored = {
            "restored": [{"id": "new-island", "host_feature_id": "parent", "batch": "highres"}]
        }
        result, affected, report = apply_tno_parent_repairs(
            original, owners, rules=rules, splits=splits, restoration_report=restored,
        )
        aaa = result["tags"]["AAA"]["districts"]
        self.assertEqual(aaa["old"]["feature_ids"], ["other"])
        self.assertEqual(aaa["reviewed"]["feature_ids"], ["new-island", "split-west"])
        self.assertEqual(result["tags"]["BBB"], original["tags"]["BBB"])
        self.assertEqual(report["skipped"][0]["reason"], "owner_changed")
        self.assertEqual(report["inherited_islands"][0]["group"], "reviewed")
        self.assertEqual(original["tags"]["AAA"]["districts"]["old"]["feature_ids"],
                         ["split-west", "other"])
        spec = {"tags": {"AAA": {"districts": [
            {"id": "old", "match": [{"cntr": ["AA"]}]},
            {"id": "untouched", "match": [{"cntr": ["BB"]}]},
        ]}}}
        updated = project_tno_specs(spec, result, affected)
        assignments = {
            rule["id"]: rule["match"] for rule in updated["tags"]["AAA"]["districts"]
        }
        self.assertEqual(assignments["reviewed"], [{"id": ["new-island", "split-west"]}])
        self.assertEqual(assignments["old"], [{"id": ["other"]}])
        self.assertEqual(assignments["untouched"], [{"cntr": ["BB"]}])

    def test_source_mutations_align_only_order_differences_or_reviewed_changes(self):
        original = {"district_groups": payload(
            AAA={"a": district("a", ["z", "a"])},
            BBB={"b": district("b", ["before"])},
            CCC={"c": district("c", ["z", "a"], "Old label")},
            DDD={"d": district("d", ["before"])},
        )["tags"]}
        actual = payload(
            AAA={"a": district("a", ["a", "z"])},
            BBB={"b": district("b", ["after"])},
            CCC={"c": district("c", ["a", "z"], "New label")},
            DDD={"d": district("d", ["after"])},
        )
        projected, order_synced = project_tno_mutations(original, actual, {"BBB": {"b"}})
        self.assertEqual(order_synced, ["AAA"])
        self.assertEqual(projected["district_groups"]["AAA"], actual["tags"]["AAA"])
        self.assertEqual(projected["district_groups"]["BBB"], actual["tags"]["BBB"])
        self.assertEqual(projected["district_groups"]["CCC"], original["district_groups"]["CCC"])
        self.assertEqual(projected["district_groups"]["DDD"], original["district_groups"]["DDD"])
        self.assertEqual(original["district_groups"]["AAA"]["districts"]["a"]["feature_ids"], ["z", "a"])

    def test_remote_island_singletons_use_the_final_topology_bilingual_names(self):
        first, second = "ISLAND_NE_ATA_99_FIRST", "ISLAND_NE_ATA_99_SECOND"
        g1, g2 = "island_island_ne_ata_99_first", "island_island_ne_ata_99_second"
        owners = {first: "AQ", second: "AQ", "mainland": "AQ"}
        names = {
            first: {"en": "Nolan Island", "zh": "诺兰岛"},
            second: {"en": "Antarctica · Island (70.04°S, 72.62°E)",
                     "zh": "南极洲岛屿 (70.04°S, 72.62°E)"},
        }
        main = district("mainland", ["mainland"], "Antarctica")
        source = payload(AQ={"mainland": main})
        restored = {"restored": [
            {"id": fid, "name": "Antarctica · Island", "country_code": "AQ", "batch": "highres"}
            for fid in (first, second)
        ]}
        clean, affected, _ = apply_tno_parent_repairs(
            source, owners, rules={"moves": []}, names_by_id=names, restoration_report=restored,
        )
        self.assertEqual(affected["AQ"], {g1, g2})
        groups = clean["tags"]["AQ"]["districts"]
        self.assertEqual(groups[g1]["name_en"], names[first]["en"])
        self.assertEqual(groups[g1]["name_zh"], names[first]["zh"])
        self.assertEqual(groups[g2]["name_en"], names[second]["en"])
        self.assertEqual(groups[g2]["name_zh"], names[second]["zh"])
        self.assertEqual(groups[g1]["feature_ids"], [first])
        self.assertEqual(groups[g2]["feature_ids"], [second])
        legacy = payload(AQ={"mainland": main,
                            g1: district(g1, [first], "Antarctica · Island"),
                            g2: district(g2, [second], "Antarctica · Island")})
        corrected, _, _ = apply_tno_parent_repairs(legacy, owners, rules={"moves": []}, names_by_id=names)
        self.assertEqual(corrected, clean)
        replay, changed, _ = apply_tno_parent_repairs(corrected, owners, rules={"moves": []}, names_by_id=names)
        self.assertEqual(replay, corrected)
        self.assertEqual(changed, {})

    def test_reviewed_islands_reuse_source_historical_districts_on_batch_and_clean_replay(self):
        island_ids = ["CN_PRIMARY_GAP_10", "CN_PRIMARY_GAP_11", "DE_PRIMARY_GAP_5", "ISLAND_NE_THA_382_bb0caa7447f1"]
        source = read_json_source(RULE_PATH)["tno_1962"]
        rules = {"moves": [r for r in source["moves"] if r["feature_id"] in island_ids]}
        self.assertEqual(len(rules["moves"]), 4)
        a, b, föhr, lanta = island_ids
        owners = {a: "GNG", b: "GNG", föhr: "GER", lanta: "SIA", "mo": "GNG", "de": "GER", "th": "SIA", "surat": "SIA"}
        existing = payload(
            GNG={"maoming": district("maoming", ["mo"], "Maoming"), "state_1017": district("state_1017", [a, b], "Maoming")},
            GER={"schleswig_holstein": district("schleswig_holstein", ["de"], "Gau Schleswig-Holstein & Hamburg"),
                 "state_58": district("state_58", [föhr], "Schleswig-Holstein")},
            SIA={"state_2232": district("state_2232", ["th"], "Trang"), "state_724": district("state_724", ["surat", lanta], "Surat")},
        )
        migrated, _, _ = apply_tno_parent_repairs(existing, owners, rules=rules)
        self.assertEqual(migrated["tags"]["GNG"]["districts"]["maoming"]["feature_ids"], sorted([a, b, "mo"]))
        self.assertEqual(migrated["tags"]["GER"]["districts"]["schleswig_holstein"]["feature_ids"], sorted([föhr, "de"]))
        self.assertEqual(migrated["tags"]["SIA"]["districts"]["state_2232"]["feature_ids"], sorted([lanta, "th"]))
        self.assertNotIn("state_1017", migrated["tags"]["GNG"]["districts"])
        self.assertNotIn("state_58", migrated["tags"]["GER"]["districts"])
        import copy
        clean_source = copy.deepcopy(existing)
        for tag, gid in (("GNG", "state_1017"), ("GER", "state_58")):
            del clean_source["tags"][tag]["districts"][gid]
        clean_source["tags"]["SIA"]["districts"]["state_724"]["feature_ids"].remove(lanta)
        clean_source["tags"]["SIA"]["districts"]["state_2232"]["feature_ids"].append(lanta)
        clean, _, report = apply_tno_parent_repairs(clean_source, owners, rules=rules,
            restoration_report={"restored": [{"id": fid, "country_code": "XX"} for fid in (a, b, föhr)]})
        self.assertEqual(clean, migrated)
        self.assertEqual(report["skipped"], [])
        replay, changed, _ = apply_tno_parent_repairs(clean, owners, rules=rules)
        self.assertEqual(replay, clean)
        self.assertEqual(changed, {})

    def test_explicit_review_overrides_restored_remote_island_host_parent(self):
        original = payload(AAA={"mainland": district("mainland", ["mainland-host"]),
                                "archipelago": district("archipelago", ["other-island"])})
        owners = {"mainland-host": "AAA", "other-island": "AAA", "new-island": "AAA"}
        rules = {"moves": [{
            "feature_id": "new-island", "owner": "AAA",
            "from_group": "mainland", "to_group": "archipelago",
            "name_en": "Archipelago", "name_zh": "群岛",
        }]}
        restored = {"restored": [{"id": "new-island", "host_feature_id": "mainland-host",
                                   "batch": "highres"}]}
        result, _, report = apply_tno_parent_repairs(original, owners, rules=rules,
                                                       restoration_report=restored)
        groups = result["tags"]["AAA"]["districts"]
        self.assertEqual(groups["mainland"]["feature_ids"], ["mainland-host"])
        self.assertEqual(groups["archipelago"]["feature_ids"], ["new-island", "other-island"])
        self.assertEqual(report["skipped"], [])
        already_wrong = payload(AAA={
            "mainland": district("mainland", ["mainland-host", "new-island"]),
            "archipelago": district("archipelago", ["other-island"]),
        })
        corrected, _, _ = apply_tno_parent_repairs(already_wrong, owners, rules=rules)
        self.assertEqual(corrected, result)

    def test_explicit_child_parent_review_supersedes_ancestor_on_every_replay(self):
        original = payload(AAA={"old": district("old", ["child-a", "child-b"])})
        owners = {"child-a": "AAA", "child-b": "AAA"}
        splits = {"retired": ["child-a", "child-b"]}
        rules = {"moves": [
            {"feature_id": "retired", "owner": "AAA", "from_group": "old",
             "to_group": "parent-review", "name_en": "Parent", "name_zh": "上级"},
            {"feature_id": "child-a", "owner": "AAA", "from_group": "parent-review",
             "to_group": "leaf-review", "name_en": "Leaf", "name_zh": "子区"},
        ]}
        first, _, report = apply_tno_parent_repairs(original, owners, rules=rules, splits=splits)
        groups = first["tags"]["AAA"]["districts"]
        self.assertEqual(groups["parent-review"]["feature_ids"], ["child-b"])
        self.assertEqual(groups["leaf-review"]["feature_ids"], ["child-a"])
        self.assertEqual(report["skipped"], [])
        second, affected, report = apply_tno_parent_repairs(first, owners, rules=rules, splits=splits)
        self.assertEqual(second, first)
        self.assertEqual(affected, {})
        self.assertEqual(report["skipped"], [])

    def test_reviewed_central_sulawesi_parent_applies_to_both_split_children(self):
        parent = "ID_ADM1_65028918B55787629749874"
        children = [parent + "__SPLIT_BANGGAI", parent + "__SPLIT_PALU_POSO"]
        source = read_json_source(RULE_PATH)["tno_1962"]
        rules = {"moves": [rule for rule in source["moves"] if rule["feature_id"] == parent]}
        original = payload(INS={"state_823": district("state_823", children + ["gorontalo"])})
        owners = dict.fromkeys(children + ["gorontalo"], "INS")
        corrected, affected, report = apply_tno_parent_repairs(
            original, owners, rules=rules, splits={parent: children},
        )
        groups = corrected["tags"]["INS"]["districts"]
        self.assertEqual(groups["state_823"]["feature_ids"], ["gorontalo"])
        self.assertEqual(groups["ins_central_sulawesi"]["feature_ids"], sorted(children))
        self.assertEqual(groups["ins_central_sulawesi"]["name_zh"], "中苏拉威西")
        self.assertEqual(affected["INS"], {"state_823", "ins_central_sulawesi"})
        self.assertEqual(len(report["moved"]), 2)
        replay, changed, _ = apply_tno_parent_repairs(
            corrected, owners, rules=rules, splits={parent: children},
        )
        self.assertEqual(replay, corrected)
        self.assertEqual(changed, {})

    def test_christmas_island_parent_follows_reviewed_opening_owner_transfer(self):
        fid = "AU_REMOTE_INDIAN_OCEAN_TERRITORIES"
        source = read_json_source(RULE_PATH)["tno_1962"]
        rules = {"moves": [rule for rule in source["moves"] if rule["feature_id"] == fid]}
        original = payload(AST={
            "state_674": district("state_674", [fid, "mainland"]),
        }, INS={"sumatra": district("sumatra", ["sumatra"])})
        owners = {"mainland": "AST", "sumatra": "INS", fid: "AST"}
        before, _, _ = apply_tno_parent_repairs(original, owners, rules=rules)
        self.assertEqual(before["tags"]["AST"]["districts"]["indian_ocean_territories"]["feature_ids"], [fid])
        owners[fid] = "INS"
        corrected, affected, report = apply_tno_parent_repairs(before, owners, rules=rules)
        self.assertNotIn("indian_ocean_territories", corrected["tags"]["AST"]["districts"])
        ins = corrected["tags"]["INS"]["districts"]["state_711"]
        self.assertEqual(ins["feature_ids"], [fid])
        self.assertEqual(ins["name_en"], "Christmas Island")
        self.assertEqual(affected["AST"], {"indian_ocean_territories"})
        self.assertEqual(affected["INS"], {"state_711"})
        self.assertEqual(report["moved"][0]["from_owner"], "AST")
        replay, changed, _ = apply_tno_parent_repairs(corrected, owners, rules=rules)
        self.assertEqual(replay, corrected)
        self.assertEqual(changed, {})
        # The publishing pipeline can remove a stale former-owner membership
        # before entry into the region repair. The reviewed new parent still
        # needs to be assigned in that case.
        no_old = payload(AST={"state_674": district("state_674", ["mainland"])},
                         INS={"sumatra": district("sumatra", ["sumatra"])})
        newly_assigned, _, _ = apply_tno_parent_repairs(no_old, owners, rules=rules)
        self.assertEqual(newly_assigned, corrected)

    def test_new_historical_tag_keeps_all_existing_territory_accessible(self):
        rules = {
            "moves": [],
            "island_state_labels": {"42": {"name_en": "Coast", "name_zh": "海岸"}},
        }
        owners = {"historic-coast": "AAA", "interior": "AAA", "restored": "AAA"}
        source = {"countries": {"AA": {"owner": "AAA", "state_id": 42}}, "features": {}}
        result, _, _ = apply_tno_parent_repairs(
            payload(), owners, rules=rules,
            restoration_report={"restored": [
                {"id": "restored", "country_code": "AA", "batch": "historically_omitted"},
            ]},
            strategic={"historic-coast": "s42"},
            island_rules=source,
        )
        groups = result["tags"]["AAA"]["districts"]
        self.assertEqual(groups["state_42"]["feature_ids"], ["historic-coast", "restored"])
        self.assertEqual(groups["other_existing_territory"]["feature_ids"], ["interior"])

    def test_reviewed_new_regions_resolve_splits_and_keep_complete_owner_coverage(self):
        rules = {
            "moves": [],
            "new_groups": {"AAA": [
                {"district_id": "north", "name_en": "North", "name_zh": "北部",
                 "feature_ids": ["old-north"]},
                {"district_id": "south", "name_en": "South", "name_zh": "南部",
                 "feature_ids": ["south"]},
            ]},
        }
        owners = {"north-a": "AAA", "north-b": "AAA", "south": "AAA", "foreign": "BBB"}
        splits = {"old-north": ["north-a", "north-b", "foreign"]}
        original = payload(BBB={"foreign": district("foreign", ["foreign"])})
        result, affected, report = apply_tno_parent_repairs(original, owners, rules=rules, splits=splits)
        self.assertEqual(result["tags"]["AAA"]["districts"]["north"]["feature_ids"],
                         ["north-a", "north-b"])
        self.assertEqual(result["tags"]["AAA"]["districts"]["south"]["feature_ids"], ["south"])
        self.assertEqual(result["tags"]["BBB"], original["tags"]["BBB"])
        self.assertEqual(len(report["supplemented"]), 3)
        self.assertEqual(affected["AAA"], {"north", "south"})
        spec = project_tno_specs({"tags": {}}, result, affected)
        self.assertTrue(spec["tags"]["AAA"]["require_complete_match"])
        second, changed, report = apply_tno_parent_repairs(result, owners, rules=rules, splits=splits)
        self.assertEqual(second, result)
        self.assertEqual(changed, {})
        self.assertEqual(report["supplemented"], [])
        with self.assertRaisesRegex(ValueError, "Incomplete reviewed parent inventory"):
            apply_tno_parent_repairs(
                original, {**owners, "unreviewed": "AAA"}, rules=rules, splits=splits,
            )

    def test_new_cuban_parent_groups_activate_only_after_reviewed_split(self):
        rules = {
            "moves": [],
            "new_groups_after_split": {"CUB": "CU"},
            "new_groups": {"CUB": [
                {"district_id": "state_315", "name_en": "West", "name_zh": "西部",
                 "feature_ids": ["CU__SPLIT_A"]},
                {"district_id": "state_1239", "name_en": "East", "name_zh": "东部",
                 "feature_ids": ["CU__SPLIT_B"]},
            ]},
        }
        unchanged, affected, report = apply_tno_parent_repairs(payload(), {"CU": "CUB"}, rules=rules)
        self.assertEqual(unchanged, payload())
        self.assertEqual(affected, {})
        self.assertEqual(report["supplemented"], [])
        owners = {"CU__SPLIT_A": "CUB", "CU__SPLIT_B": "CUB"}
        divided, affected, report = apply_tno_parent_repairs(payload(), owners, rules=rules)
        self.assertEqual(divided["tags"]["CUB"]["districts"]["state_315"]["feature_ids"], ["CU__SPLIT_A"])
        self.assertEqual(divided["tags"]["CUB"]["districts"]["state_1239"]["feature_ids"], ["CU__SPLIT_B"])
        self.assertEqual(len(report["supplemented"]), 2)

    def test_rcw_geographic_parents_follow_source_root_and_owner(self):
        rules = {"geographic_fallback_tags": {"BKH": {
            "UZB-42": {"name_en": "Bukhara", "name_zh": "布哈拉"},
        }}}
        ids = ["UZB-42__SPLIT_A", "UZB-42__SPLIT_B", "UZB-42__SPLIT_C", "UZB-42__SPLIT_D"]
        topology = {"objects": {"political": {"geometries": [
            {"properties": {"id": fid, "interactive": i != 3}}
            for i, fid in enumerate(ids)
        ]}}}
        owners = {ids[0]: "BKH", ids[1]: "BKH", ids[2]: "RUS", ids[3]: "BKH"}
        original = payload(RUS={"russia": district("russia", [ids[2]])})
        result = append_rcw_geographic_parents(original, topology, owners, rules=rules)
        group = result["tags"]["BKH"]["districts"]["geo_uzb_42"]
        self.assertEqual(group["name_zh"], "布哈拉（地理分区）")
        self.assertEqual(group["feature_ids"], ids[:2])
        self.assertEqual(result["tags"]["RUS"], original["tags"]["RUS"])
        self.assertNotIn("BKH", original["tags"])

    def test_rcw_spec_adds_only_active_supplements_with_matching_owner(self):
        original = {"province_tags": ["RUS"], "uncovered": {}}
        rules = {
            "add_province_tags": ["AMRW"],
            "uncovered": {"RUS": {"Enisei": ["active-island", "other-owner", "missing"]}},
        }
        owners = {"active-island": "RUS", "other-owner": "JAP"}
        updated = prepare_rcw_spec(original, owners, rules=rules)
        self.assertEqual(updated["province_tags"], ["AMRW", "RUS"])
        self.assertEqual(updated["uncovered"], {"RUS": {"Enisei": ["active-island"]}})
        self.assertEqual(original["uncovered"], {})


if __name__ == "__main__":
    unittest.main()
