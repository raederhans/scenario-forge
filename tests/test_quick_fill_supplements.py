from pathlib import Path

import pytest

from map_builder.quick_fill_supplements import (
    CUBA_REGIONS,
    projected_parent_groups,
    read_inventory,
    repair_macao_geographic_parent,
    repair_russian_groups,
    scope_supplement,
)
from map_builder.quick_fill_country_groups import region_metadata, update_country_groups


def test_scenario_recovery_inherits_exact_source_and_rejects_country_only_host():
    hierarchy = {"groups": {"RU_Chukotka": ["RU_direct"], "RU_other": ["RU_remote"]},
                 "labels": {}, "labels_zh": {}}
    metadata = {"countries": {"RU": {"levels": {"statistical": {"groups": {
        "RU_east": {"feature_ids": ["RU_direct"]},
        "RU_west": {"feature_ids": ["RU_remote"]},
    }}}}}}
    inventory = {
        "island1": {"cntr_code": "RU", "host_evidence": {"tno_1962": {
            "feature_id": "RU_direct", "basis": "same_source_admin1"}}},
        "island2": {"cntr_code": "RU", "host_evidence": {"tno_1962": {
            "feature_id": "RU_remote", "basis": "unanimous_existing_country"}}},
    }
    properties = {fid: {"id": fid} for fid in
                  ("RU_direct", "RU_direct__tno1962_1", "RU_remote", "island1", "island2")}
    supplement = scope_supplement(hierarchy, metadata, inventory, {}, "tno_1962", properties, {})
    groups = projected_parent_groups(hierarchy, {}, supplement)
    assert set(groups["RU_Chukotka"]) == {"RU_direct", "RU_direct__tno1962_1", "island1"}
    assert "island2" not in groups["RU_other"]
    assert supplement["levels"]["RU"]["statistical"]["groups"]["RU_east"]["feature_ids"] == [
        "RU_direct__tno1962_1"
    ]


def test_historical_merge_needs_unanimous_source_geography():
    hierarchy = {"groups": {"RU_east": ["a", "b"], "RU_west": ["c"]}, "labels": {}, "labels_zh": {}}
    merges = {"same": ["a", "b"], "mixed": ["b", "c"]}
    props = {fid: {"id": fid} for fid in ("same__SPLIT_NORTH", "mixed__SPLIT_SOUTH")}
    supplement = scope_supplement(hierarchy, {"countries": {}}, {}, {}, "rcw_1919",
                                   props, {}, merges)
    assert supplement["groups"]["RU_east"]["feature_ids"] == ["same__SPLIT_NORTH"]
    assert not any("mixed__SPLIT_SOUTH" in row["feature_ids"] for row in supplement["groups"].values())


def test_russian_parent_repair_is_retry_safe_and_drops_mixed_parcel():
    hierarchy = {"groups": {"RU_Altai_Republic": ["k", "r", "mixed"], "RU_Murmansk": ["i", "other"]},
                 "labels": {}, "labels_zh": {}}
    rule = {
        "mixed_baseline_ids": ["mixed"], "mixed_scenario_ids": [],
        "groups": {
            "RU_Altai_Krai": {"label": "Altai Krai", "label_zh": "边疆区", "members": {"k": 1}},
            "RU_Altai_Republic": {"label": "Altai Republic", "label_zh": "共和国", "members": {"r": 1}},
            "RU_Chukotka_Autonomous_Okrug": {"label": "Chukotka", "label_zh": "楚科奇", "members": {"i": 1}},
        },
    }
    repair_russian_groups(hierarchy, rule)
    repair_russian_groups(hierarchy, rule)
    assert hierarchy["groups"] == {
        "RU_Altai_Republic": ["r"], "RU_Murmansk": ["other"],
        "RU_Altai_Krai": ["k"], "RU_Chukotka_Autonomous_Okrug": ["i"],
    }


def test_cuba_four_groups_partition_every_present_source_province():
    hierarchy = {"groups": {}, "labels": {}, "labels_zh": {}}
    properties = {f"CU__SPLIT_{suffix}": {} for _, _, suffixes in CUBA_REGIONS.values() for suffix in suffixes}
    supplement = scope_supplement(hierarchy, {"countries": {}}, {}, {}, "modern_world", properties, {})
    groups = supplement["groups"]
    assert sorted(len(row["feature_ids"]) for row in groups.values()) == [2, 4, 5, 5]
    assert {fid for row in groups.values() for fid in row["feature_ids"]} == set(properties)
    assert supplement["levels"]["CU"]["geographic_region"]["alias"] == "parent"
    with pytest.raises(ValueError, match="Incomplete Cuba"):
        scope_supplement(hierarchy, {"countries": {}}, {}, {}, "modern_world",
                         dict(list(properties.items())[1:]), {})


def test_country_region_correction_moves_the_existing_entry():
    hierarchy = {"country_groups": {
        "country_meta": {"GS": region_metadata("Other", "Unclassified")},
        "continents": [{"id": "continent_other", "label": "Other", "subregions": [
            {"id": "subregion_unclassified", "label": "Unclassified", "countries": ["GS"]},
        ]}],
    }}
    correct = region_metadata("South America", "South America")
    update_country_groups(hierarchy, {"GS": correct})
    update_country_groups(hierarchy, {"GS": correct})
    groups = hierarchy["country_groups"]
    assert groups["country_meta"]["GS"] == correct
    assert groups["continents"] == [{"id": "continent_south_america", "label": "South America",
                                    "subregions": [{"id": "subregion_south_america",
                                                    "label": "South America", "countries": ["GS"]}]}]


def test_retired_geographic_aliases_respect_explicit_current_membership():
    hierarchy = {"groups": {"RU_old": ["alias", "other"], "RU_current": ["current"]},
                 "labels": {}, "labels_zh": {}}
    override = {"feature_redirects": {"alias": "current", "other": "new"}}
    assert projected_parent_groups(hierarchy, override) == {
        "RU_old": ["new"], "RU_current": ["current"],
    }
    metadata = {"countries": {"RU": {"levels": {"region": {"groups": {
        "old": {"feature_ids": ["alias", "other"]},
        "current": {"feature_ids": ["current"]},
    }}}}}}
    inventory = {"island": {"cntr_code": "RU", "host_evidence": {"hoi4_1936": {
        "feature_id": "alias", "basis": "same_source_admin1"}}}}
    properties = {fid: {} for fid in ("current", "new", "island")}
    record = scope_supplement(hierarchy, metadata, inventory, {}, "hoi4_1936", properties, override)
    assert record["groups"] == {"RU_current": {"feature_ids": ["island"]}}
    assert record["levels"]["RU"]["region"]["groups"] == {"current": {"feature_ids": ["island"]}}


def test_independent_shell_islands_inherit_reviewed_geographic_host(tmp_path):
    import json
    rules = tmp_path / "scenario-rules"
    rules.mkdir()
    (rules / "shell_islands.json").write_text(json.dumps({"entries": [{
        "name": "Island", "name_zh": "岛", "source_geo_iso2": "RU",
        "scopes": {
            "hoi4_1936": {"mode": "independent", "target_id": "ISLAND", "geographic_host_id": "HOST"},
            "modern_world": {"mode": "merge", "target_id": "HOST", "geographic_host_id": "HOST"},
        },
    }]}), encoding="utf-8")
    inventory = read_inventory(tmp_path)
    assert set(inventory) == {"ISLAND"}
    assert set(inventory["ISLAND"]["host_evidence"]) == {"hoi4_1936"}
    hierarchy = {"groups": {"RU_Sakha": ["HOST"]}, "labels": {}, "labels_zh": {}}
    props = {"HOST": {}, "ISLAND": {}}
    supplement = scope_supplement(hierarchy, {"countries": {}}, inventory, {}, "hoi4_1936", props, {})
    assert supplement["groups"] == {"RU_Sakha": {"feature_ids": ["ISLAND"]}}
    hierarchy["groups"]["RU_reviewed"] = ["ISLAND"]
    assert "groups" not in scope_supplement(hierarchy, {"countries": {}}, inventory, {}, "hoi4_1936", props, {})


def test_remote_modeled_islands_are_separate_from_mainland_geographic_groups():
    mainland = ["JP_main", "US_main", "GB_main", "AU_main", "NZ_main"]
    parent_ids = {"AU_REMOTE_INDIAN_OCEAN_TERRITORIES", "ISLAND_AU_COCOS", "ISLAND_AU_NORFOLK",
        "ISLAND_JP_IWO", "ISLAND_JP_MARCUS", "JP_PRIMARY_GAP_2", "ISLAND_US_MIDWAY", "ISLAND_US_WAKE",
        "ISLAND_US_JOHNSTON", "ISLAND_GB_PITCAIRN", "ISLAND_NZ_TOKELAU"}
    hierarchy = {"groups": {
        "JP_Tokyo": ["JP_main", "ISLAND_JP_IWO", "JP_PRIMARY_GAP_2"], "US_California": ["US_main"],
        "GB_England": ["GB_main", "ISLAND_GB_PITCAIRN"], "AU_New_South_Wales": ["AU_main"],
        "NZ_North_Island": ["NZ_main"],
    }, "labels": {}, "labels_zh": {}}
    metadata = {"countries": {
        "JP": {"default_level": "prefecture", "levels": {
            "prefecture": {"alias": "parent"},
            "geographic_region": {"groups": {"JP_geographic_region_Kanto": {"parent_groups": ["JP_Tokyo"]}}},
        }},
        "GB": {"default_level": "region", "levels": {
            "region": {"groups": {"GB_REGION_UKJ": {"feature_ids": ["GB_main", "ISLAND_GB_PITCAIRN"]}}},
        }},
    }}
    inventory = {fid: {"cntr_code": fid.split("_")[1]} for fid in parent_ids if fid.startswith("ISLAND_")}
    inventory.update({fid: {"cntr_code": fid} for fid in ("NR", "TV", "BL")})
    properties = {fid: {} for fid in set(mainland) | parent_ids | {"NR", "TV", "BL"}}
    record = scope_supplement(hierarchy, metadata, inventory, {}, "modern_world", properties, {})
    groups = projected_parent_groups(hierarchy, {}, record)
    assert groups["AU_Indian_Ocean_Territories"] == ["AU_REMOTE_INDIAN_OCEAN_TERRITORIES", "ISLAND_AU_COCOS"]
    assert groups["AU_Norfolk_Island"] == ["ISLAND_AU_NORFOLK"]
    assert groups["JP_Ogasawara_Remote_Islands"] == ["ISLAND_JP_IWO", "ISLAND_JP_MARCUS", "JP_PRIMARY_GAP_2"]
    assert groups["JP_Tokyo"] == ["JP_main"]
    assert groups["GB_England"] == ["GB_main"]
    assert groups["US_Midway_Atoll"] == ["ISLAND_US_MIDWAY"]
    assert groups["US_Wake_Island"] == ["ISLAND_US_WAKE"]
    assert groups["US_Johnston_Atoll"] == ["ISLAND_US_JOHNSTON"]
    assert groups["GB_Pitcairn_Islands"] == ["ISLAND_GB_PITCAIRN"]
    assert groups["NZ_Tokelau"] == ["ISLAND_NZ_TOKELAU"]
    assert record["levels"]["GB"]["region"]["groups"]["GB_REGION_PITCAIRN"]["feature_ids"] == ["ISLAND_GB_PITCAIRN"]
    assert record["levels"]["JP"]["geographic_region"]["groups"]["JP_geographic_region_Ogasawara_Remote_Islands"]["feature_ids"] == ["ISLAND_JP_IWO", "ISLAND_JP_MARCUS", "JP_PRIMARY_GAP_2"]
    assert set(record["no_parent_codes"]) == {"NR", "TV", "BL"}


def test_bukovina_split_leaves_use_chernivtsi_and_preserve_galician_siblings():
    parents = ["UA_RAY_74538382B20694939957091", "UA_RAY_74538382B36952464312213"]
    bukovina = [parent + "__SPLIT_BUKOVINA" for parent in parents]
    galicia = [parent + "__SPLIT_GALICIA" for parent in parents]
    hierarchy = {"groups": {"UA_Ivano_Frankivsk": parents + ["other"], "UA_Chernivtsi": ["chernivtsi"]},
                 "labels": {}, "labels_zh": {}}
    metadata = {"countries": {"UA": {"levels": {"oblast": {"alias": "parent"}}}}}
    override = {"feature_splits": {p: [b, g] for p, b, g in zip(parents, bukovina, galicia)}}
    for scope in ("blank_base", "hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919"):
        props = {fid: {} for fid in bukovina + galicia + ["other", "chernivtsi"]}
        record = scope_supplement(hierarchy, metadata, {}, {}, scope, props, override)
        groups = projected_parent_groups(hierarchy, override, record)
        assert set(groups["UA_Ivano_Frankivsk"]) == {*galicia, "other"}
        assert set(groups["UA_Chernivtsi"]) == {*bukovina, "chernivtsi"}
        assert set(record["remove_ids"]) == set(bukovina)
    props = {fid: {} for fid in parents + ["other", "chernivtsi"]}
    assert scope_supplement(hierarchy, metadata, {}, {}, "modern_world", props, {}) == {}


def test_macao_geographic_parent_retires_only_reviewed_anonymous_cn_leaf():
    old, macao = "CN_CITY_17275852B34966799109471", "MO_ADMIN0_PASSTHROUGH"
    hierarchy = {"groups": {"CN_Guangdong": ["Zhuhai", old], "CN_Guangxi": ["Other"]},
                 "labels": {}, "labels_zh": {}}
    repair_macao_geographic_parent(hierarchy, {old: {"cntr_code": "CN"}})
    assert hierarchy["groups"]["CN_Guangdong"] == ["Zhuhai", old]
    properties = {"Zhuhai": {"cntr_code": "CN"}, "Other": {}, macao: {"cntr_code": "MO"}}
    # A pre-registration scenario projection must not resurrect Macao as Chinese ADM2.
    record = scope_supplement(hierarchy, {"countries": {}}, {}, {}, "modern_world",
                              properties, {"feature_redirects": {old: macao}})
    groups = projected_parent_groups(hierarchy, {"feature_redirects": {old: macao}}, record)
    assert groups["CN_Guangdong"] == ["Zhuhai"]
    assert record["no_parent_codes"] == ["MO"]
    repair_macao_geographic_parent(hierarchy, properties)
    repair_macao_geographic_parent(hierarchy, properties)
    assert hierarchy["groups"] == {"CN_Guangdong": ["Zhuhai"], "CN_Guangxi": ["Other"]}


def test_central_sulawesi_and_chukotka_inherit_exact_geographic_groups():
    parent = "ID_ADM1_65028918B55787629749874"
    children = [parent + "__SPLIT_BANGGAI", parent + "__SPLIT_PALU_POSO"]
    chukotka = ["RU_RAY_50074027B3022028163112", "RU_RAY_50074027B2401368915177"]
    hierarchy = {"groups": {"ID_Central_Sulawesi": [parent],
                             "RU_Chukotka_Autonomous_Okrug": ["Iultinsky"]},
                 "labels": {}, "labels_zh": {}}
    props = {fid: {} for fid in [*children, *chukotka, "Iultinsky"]}
    override = {"feature_splits": {parent: children}}
    record = scope_supplement(hierarchy, {"countries": {}}, {}, {}, "modern_world", props, override)
    groups = projected_parent_groups(hierarchy, override, record)
    assert groups["ID_Central_Sulawesi"] == children
    assert set(groups["RU_Chukotka_Autonomous_Okrug"]) == {"Iultinsky", *chukotka}


def test_china_crosswalk_rebuild_signature_uses_only_authoritative_cn_leaves(monkeypatch):
    import hashlib
    import json
    from tools import build_china_prefecture_crosswalk as builder
    monkeypatch.setattr(builder, "aliases", lambda _: set())
    old = "CN_CITY_17275852B34966799109471"
    hierarchy = {"groups": {"CN_Guangdong": [old], "CN_Beijing": ["BEIJING"]}}
    features = [
        {"id": "MO_ADMIN0_PASSTHROUGH", "cntr_code": "MO"},
        {"id": "BEIJING", "name": "Beijing", "cntr_code": "CN"},
        {"id": "ISLAND_NE_CHN_123", "name": "Restored island", "cntr_code": "CN"},
    ]
    repair_macao_geographic_parent(hierarchy, {f["id"]: f for f in features})
    result = builder.build_crosswalk(hierarchy, features, [
        {"code": "11", "name": "Beijing", "children": []},
        {"code": "44", "name": "Guangdong", "children": []},
    ])
    expected = hashlib.sha256(json.dumps([("BEIJING", "Beijing")], ensure_ascii=True,
                                          separators=(",", ":")).encode()).hexdigest()
    assert result["input_feature_signature"] == expected
    assert result["groups"]["CN_PREF_1100"]["feature_ids"] == ["BEIJING"]
    assert not result["unresolved"]


def test_reviewed_historical_island_host_basis_does_not_erase_exact_source_geography():
    hierarchy = {"groups": {"CN_Guangdong": ["Zhuhai"], "RU_Sakhalin": ["Kurils"]},
                 "labels": {}, "labels_zh": {}}
    metadata = {"countries": {"MY": {"default_level": "regional_series", "levels": {
        "regional_series": {"groups": {"MY_region_Northern_Peninsula": {"feature_ids": ["MYS-1140"]}}},
    }}}}
    inventory = {
        "ISLAND_MY": {"cntr_code": "MY", "source_id": "MYS-1140",
                      "host_evidence": {"hoi4_1936": {"feature_id": "MYS-1140",
                         "basis": "reviewed_dayang_bunting_langkawi_kedah_state"}}},
        "ISLAND_CN": {"cntr_code": "CN", "source_id": "CHN-1180",
                      "host_evidence": {"hoi4_1936": {"feature_id": "Zhuhai",
                         "basis": "reviewed_zhuhai_doumen_coastal_islands"}}},
        "ISLAND_RU": {"cntr_code": "RU", "source_id": "RUS-2616",
                      "host_evidence": {"hoi4_1936": {"feature_id": "Kurils",
                         "basis": "reviewed_severo_kurilsky_district_project_north_kurils_rights"}}},
    }
    properties = {fid: {} for fid in ["ISLAND_MY", "ISLAND_CN", "ISLAND_RU", "MYS-1140", "Zhuhai", "Kurils"]}
    supplement = scope_supplement(hierarchy, metadata, inventory, {}, "hoi4_1936", properties, {})
    groups = projected_parent_groups(hierarchy, {}, supplement)
    assert groups["CN_Guangdong"] == ["Zhuhai", "ISLAND_CN"]
    assert groups["RU_Sakhalin"] == ["Kurils", "ISLAND_RU"]
    assert supplement["levels"]["MY"]["regional_series"]["groups"]["MY_region_Northern_Peninsula"]["feature_ids"] == ["ISLAND_MY"]
