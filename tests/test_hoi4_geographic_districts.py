import json
from copy import deepcopy
from pathlib import Path

import pytest

from tools.hoi4_geographic_districts import (
    apply_geographic_corrections, apply_restored_island_groups, group_index,
    lineage_leaves, validate_district_coverage,
)


def group(key, members, label=None):
    return {"district_id": key, "name_en": label or key, "name_zh": label or key,
            "feature_ids": sorted(members)}


def test_explicit_geographic_corrections_are_split_aware_and_owner_scoped():
    owners = {"A__SPLIT_EAST": "X", "A__SPLIT_WEST": "Y", "B": "X", "C": "X"}
    payload = {"scenario_id": "hoi4_1936", "tags": {
        "X": {"tag": "X", "districts": {"wrong": group("wrong", ["A__SPLIT_EAST", "B"]),
                                       "other": group("other", ["C"])}}}}
    rules = {"entries": [{"scenarios": ["hoi4_1936"], "tags": ["X"], "district_id": "region",
                           "name_en": "Island", "name_zh": "海岛", "parent_ids": ["A"]}]}
    original = deepcopy(owners)
    apply_geographic_corrections(payload, owners, rules)
    assert owners == original
    assert group_index(payload)["A__SPLIT_EAST"] == ("X", "region")
    assert "A__SPLIT_WEST" not in group_index(payload)
    assert group_index(payload)["B"] == ("X", "wrong")
    validate_district_coverage(payload, owners)
    applied = deepcopy(payload)
    apply_geographic_corrections(payload, owners, rules)
    assert payload == applied


def test_restored_island_exact_state_and_highres_inheritance():
    owners = {"existing": "X", "existing2": "X", "first": "X", "high": "X"}
    payload = {"scenario_id": "hoi4_1936", "tags": {
        "X": {"tag": "X", "districts": {"g1": group("g1", ["existing"]),
                                       "g2": group("g2", ["existing2"])}}}}
    ownership_rules = {"scenarios": {"hoi4_1936": {
        "countries": {"FJ": {"state_id": 636, "owner": "X"}}, "features": {}}}}
    old = {"first": {"cntr_code": "FJ"}}
    high = {"high": {"host_evidence": {"hoi4_1936": {"feature_id": "first"}}}}
    apply_restored_island_groups(payload, owners, old, high, ownership_rules)
    assert group_index(payload)["first"] == group_index(payload)["high"] == ("X", "state_636")
    assert payload["tags"]["X"]["districts"]["state_636"]["name_zh"] == "斐济"
    validate_district_coverage(payload, owners)
    applied = deepcopy(payload)
    apply_restored_island_groups(payload, owners, old, high, ownership_rules)
    assert payload == applied


def test_restored_island_rejects_cross_owner_host():
    owners = {"A": "X", "B": "X", "C": "Y", "D": "Y", "new": "X"}
    payload = {"scenario_id": "hoi4_1936", "tags": {
        "X": {"tag": "X", "districts": {"g1": group("g1", ["A"]), "g2": group("g2", ["B"])}},
        "Y": {"tag": "Y", "districts": {"g1": group("g1", ["C"]), "g2": group("g2", ["D"])}}}}
    high = {"new": {"host_evidence": {"hoi4_1936": {"feature_id": "C"}}}}
    with pytest.raises(ValueError, match="does not have a reviewed parent"):
        apply_restored_island_groups(payload, owners, {}, high, {})


@pytest.mark.parametrize("scenario_id", ["hoi4_1936", "hoi4_1939"])
def test_reviewed_geographic_regressions_against_scenario(scenario_id):
    root = Path(__file__).resolve().parents[1]
    d = root / "data/scenarios" / scenario_id
    payload = json.loads((d / "district_groups.manual.json").read_bytes())
    owners = json.loads((d / "owners.by_feature.json").read_bytes())["owners"]
    rules = json.loads((root / "data/scenario-rules/hoi4_geographic_district_repair.json").read_bytes())
    hierarchy = json.loads((d / "manifest.json").read_bytes())["hierarchy_overrides"]
    apply_geographic_corrections(payload, owners, rules, hierarchy_overrides=hierarchy)
    index = group_index(payload)
    assert index["NO0B1"] == ("NOR", "state_914")
    assert index["NO_PRIMARY_GAP_15"] == ("NOR", "nor_svalbard")
    assert index["NO074__SPLIT_NYELV"] == ("NOR", "state_925")
    assert index["PHL-2534__SPLIT_PALAWAN"] == index["PHL-5533"] == ("PHI", "state_626")
    assert index["PHL-2534__SPLIT_MAPUN"] == index["PHL-2511"] == ("PHI", "state_1025")
    assert index["ISLAND_NE_BVT_00_1af909bf1cd8"] == ("NOR", "geo_bouvet_island")
    assert index["ISLAND_NE_PRT_735_862050240bde"] == ("POR", "state_698")
    assert index["GL__SPLIT_DISKO"] == index["ISLAND_NE_GRL_2743_5831c3e699de"] == ("GRN", "greenland_disko")
    assert index["GL__SPLIT_MILNE_LAND"] == ("GRN", "greenland_scoresby")
    assert index["RU_MRG_18dd0a266ccd"] == ("SOV", "state_637")
    assert index["RU_RAY_50074027B95321834439264"] == ("SOV", "ru_commander_islands")
    assert index["TF__SPLIT_KERGUELEN"] == index["TF__SPLIT_CROZET"] == ("MAD", "mad_southern_islands")
    assert index["AU_REMOTE_INDIAN_OCEAN_TERRITORIES"] == ("STR", "str_indian_ocean")
    assert index["LBY-2973"] == (owners["LBY-2973"], "ly_tripolitania")
    assert index["LBY-2984"] == (owners["LBY-2984"], "ly_cyrenaica")

    reviewed = {
        "BR_ADM1_BRA-594": ("BRA", "state_938"),
        "BR_ADM1_BRA-681": ("BRA", "state_939"),
        "CA_FED_46002": ("CAN", "state_867"),
        "OMN-2425": ("OMA", "state_1013"),
        "OMN-4836": ("OMA", "oma_buraymi"),
        "VE_ADM1_VEN-38": ("VEN", "state_488"),
        "VE_ADM1_VEN-39": ("VEN", "state_488"),
        "SAU-848__SPLIT_NORTH_TABUK": ("SAU", "state_855"),
        "SAU-862__SPLIT_HAQL": ("SAU", "state_855"),
        "SAU-862__SPLIT_AL_QALIBAH": ("SAU", "state_854"),
        "SAU-861__SPLIT_ARAR": ("SAU", "sa_northern_frontier"),
        "SAU-846": ("SAU", "state_857"),
        "SAU-1096": ("SAU", "state_858"),
        "CN_CITY_17275852B88683518272743": ("TIB", "state_758"),
        "CN_CITY_17275852B22198079892765": ("TIB", "state_322"),
        "AU_ADM1_AUS-2650__SPLIT_ALICE_SPRINGS": ("NTR", "state_674"),
        "AU_ADM1_AUS-2650__SPLIT_BARKLY": ("NTR", "state_674"),
        "AU_ADM1_AUS-2651__SPLIT_KIMBERLEY": ("AST", "state_870"),
        "AU_ADM1_AUS-2657__SPLIT_FAR_NORTH": ("AST", "state_872"),
        "ISLAND_NE_AUS_2651_1209a9269114": ("AST", "state_522"),
        "ISLAND_NE_AUS_2657_95de51886f0e": ("AST", "state_872"),
        "MNG-3298": ("MON", "state_817"),
    }
    for fid, expected in reviewed.items():
        leaves = lineage_leaves(fid, owners, hierarchy)
        assert leaves and all(index[leaf] == expected for leaf in leaves), fid


def test_restored_island_inherits_manifest_lineage_and_rejects_ambiguous_districts():
    hierarchy = {
        "feature_splits": {
            "WA__SPLIT_REST": ["WA__SPLIT_PERTH", "WA__SPLIT_NORTH"],
            "WA__SPLIT_NORTH": ["WA__SPLIT_KIMBERLEY", "WA__SPLIT_PILBARA"],
        },
        "feature_merges": {"WA__SPLIT_PILBARA": ["old_pilbara"]},
    }
    descendants = ["WA__SPLIT_PERTH", "WA__SPLIT_KIMBERLEY", "WA__SPLIT_PILBARA"]
    owners = {fid: "X" for fid in descendants + ["island", "other"]}
    original = {"scenario_id": "hoi4_1936", "tags": {
        "X": {"tag": "X", "districts": {"wa": group("wa", descendants),
                                       "other": group("other", ["other"])}}}}
    high = {"island": {"host_evidence": {"hoi4_1936": {"feature_id": "WA__SPLIT_REST"}}}}
    assert lineage_leaves("old_pilbara", owners, hierarchy) == {"WA__SPLIT_PILBARA"}
    payload = deepcopy(original)
    apply_restored_island_groups(payload, owners, {}, high, {}, hierarchy_overrides=hierarchy)
    assert group_index(payload)["island"] == ("X", "wa")
    validate_district_coverage(payload, owners)
    ambiguous = deepcopy(original)
    districts = ambiguous["tags"]["X"]["districts"]
    districts["wa"]["feature_ids"].remove("WA__SPLIT_KIMBERLEY")
    districts["other"]["feature_ids"].append("WA__SPLIT_KIMBERLEY")
    with pytest.raises(ValueError, match="spans multiple districts"):
        apply_restored_island_groups(ambiguous, owners, {}, high, {}, hierarchy_overrides=hierarchy)
    # A separately reviewed island position supersedes its obsolete source host
    # when that host now spans multiple physical regions.
    apply_restored_island_groups(ambiguous, owners, {}, high, {}, hierarchy_overrides=hierarchy,
                                 explicit_geographic_groups={"island": ("wa", "wa", "wa")})
    assert group_index(ambiguous)["island"] == ("X", "wa")
    validate_district_coverage(ambiguous, owners)


def test_single_state_is_collapsed_only_for_the_reviewed_membership():
    rules = {"entries": [], "collapse_single_state_tags": {"QAT": {
        "sole_state": 101, "misassigned_group": "neighbour", "misassigned_feature": "cape",
        "feature_ids": ["cape", "peninsula"],
    }}}
    owners = {"cape": "QAT", "peninsula": "QAT"}
    payload = {"scenario_id": "demo", "tags": {"QAT": {"districts": {
        "state_101": group("state_101", ["peninsula"]), "neighbour": group("neighbour", ["cape"]),
    }}}}
    with pytest.raises(ValueError, match="coverage"):
        apply_geographic_corrections(payload, {**owners, "new": "QAT"}, rules)
    apply_geographic_corrections(payload, owners, rules)
    assert "QAT" not in payload["tags"]
    assert apply_geographic_corrections(payload, owners, rules) == {}
