from copy import deepcopy

import pytest

from scenario_builder.hoi4.reviewed_locations import refresh_state_links
from scenario_builder.hoi4.strategic import load_world_city_index
from tools import refresh_scenario_places as refresh


def test_refresh_places_discards_obsolete_coastal_snap_for_reviewed_seat():
    cid = "CITY::ne::1159149085"
    host = "MO_ADMIN0_PASSTHROUGH"
    seat = dict(city_id=cid, host_feature_id=host, lon=113.54611, lat=22.20056,
                resolution_method="reviewed_capital")
    payload = {"capitals_by_tag": {"MO": cid}, "capital_city_hints": {"MO": seat},
               "cities": {cid: dict(city_id=cid, host_feature_id=host, lon=113.533295, lat=22.225872)}}
    refresh.apply_place_rules(payload, {}, {host}, scenario_id="modern_world")
    point = payload["cities"][cid]
    assert (point["lon"], point["lat"]) == (seat["lon"], seat["lat"])


KOREAN_ISLANDS = {
    "ISLAND_NE_KOR_2498_f906f7024f99": "s525",
    "ISLAND_NE_KOR_2505_845a3b0cd9e9": "s1030",
    "ISLAND_NE_KOR_2506_92894abad826": "s1031",
    "KR_PRIMARY_GAP_4": "s1031",
}


@pytest.fixture(scope="module")
def korean_bookmark():
    directory = refresh.DATA / "scenarios/hoi4_1936"
    owners = refresh.read(directory / "owners.by_feature.json")["owners"]
    topology = refresh.read(directory / "runtime_topology.topo.json")
    properties = {row["properties"]["id"]: row["properties"]
                  for row in topology["objects"]["political"]["geometries"]}
    return directory, owners, properties


def test_restored_korean_islands_keep_their_source_review_and_old_crosswalk_remains_exact(korean_bookmark):
    directory, owners, properties = korean_bookmark
    reviewed = refresh.reviewed_states(directory.name, directory, owners, properties)
    assert reviewed["KOR-2498"] == 525
    assert reviewed["KOR-2506"] == 1031
    assert set(KOREAN_ISLANDS).isdisjoint(reviewed)

    unexpected = "KOR_UNREVIEWED_EXTRA"
    with pytest.raises(ValueError, match="Review KOR district membership"):
        refresh.reviewed_states(
            directory.name, directory,
            {**owners, unexpected: "KOR"},
            {**properties, unexpected: {"id": unexpected, "cntr_code": "KR"}},
        )


def test_restored_island_group_cannot_be_silently_excluded_if_it_has_a_stale_parent(korean_bookmark, monkeypatch):
    directory, owners, properties = korean_bookmark
    read = refresh.read
    district_path = directory / "district_groups.manual.json"
    payload = deepcopy(read(district_path))
    groups = payload["tags"]["KOR"]["districts"]
    fid = "ISLAND_NE_KOR_2498_f906f7024f99"
    groups["kr_gyeonggi"]["feature_ids"].remove(fid)
    groups["kr_gangwon"]["feature_ids"].append(fid)

    monkeypatch.setattr(refresh, "read", lambda path: payload if path == district_path else read(path))
    with pytest.raises(ValueError, match="restored island district links require review"):
        refresh.reviewed_states(directory.name, directory, owners, properties)


def test_reconciled_source_state_must_match_the_existing_economic_ledger(korean_bookmark):
    directory, owners, _ = korean_bookmark
    strategic = refresh.read(directory / "strategic_values.by_feature.json")
    assert "CA_FED_46002" in refresh.reconciled_state_features(
        directory.name, directory, owners, strategic,
    )
    stale = deepcopy(strategic)
    stale["bucket_by_feature"]["CA_FED_46002"] = "s467"
    with pytest.raises(ValueError, match="requires reconciliation|Stale attribution"):
        refresh.reconciled_state_features(directory.name, directory, owners, stale)


def test_legacy_state_links_cannot_claim_promoted_buckets_or_replace_precise_reviews():
    owners = {fid: "X" for fid in ("A", "B", "C", "D")}
    payload = {
        "buckets": {
            "pool:X": {"attribution": "country_pooled"},
            "s1": {"attribution": "vp_anchor"},
            "s2": {"attribution": "vp_anchor"},
            "s3": {"attribution": "reviewed_parcel_state"},
        },
        "bucket_by_feature": {
            "A": "pool:X", "B": "s1", "C": "s3", "D": "s1",
        },
    }
    refresh_state_links(
        payload, owners, {"A": 3, "B": 2, "C": 2, "D": 2},
        protected_feature_ids={"B"},
    )
    assert payload["bucket_by_feature"] == {
        "A": "pool:X", "B": "s1", "C": "s3", "D": "s2",
    }
    with pytest.raises(ValueError, match="missing its opening membership"):
        refresh_state_links(payload, owners, {"MISSING": 2})


@pytest.mark.parametrize("scenario_id", ["hoi4_1936", "hoi4_1939"])
def test_published_hoi4_strategic_values_are_idempotent_under_place_review(scenario_id):
    directory = refresh.DATA / "scenarios" / scenario_id
    owners = refresh.read(directory / "owners.by_feature.json")["owners"]
    topology = refresh.read(directory / "runtime_topology.topo.json")
    properties = {row["properties"]["id"]: row["properties"]
                  for row in topology["objects"]["political"]["geometries"]}
    strategic = refresh.read(directory / "strategic_values.by_feature.json")
    copy = deepcopy(strategic)
    overrides = refresh.read(directory / "city_overrides.json")
    city_index = load_world_city_index(payload=refresh.read(refresh.DATA / "world_cities.geojson"))
    outputs = {}
    refresh.refresh_strategic(
        scenario_id, directory, owners, properties, city_index, overrides, outputs, copy,
    )
    assert outputs["strategic_values.by_feature.json"] == strategic
    for fid, bucket in KOREAN_ISLANDS.items():
        assert copy["bucket_by_feature"][fid] == bucket
    assert outputs["manifest.json"] == refresh.read(directory / "manifest.json")
    assert outputs["audit.json"] == refresh.read(directory / "audit.json")
