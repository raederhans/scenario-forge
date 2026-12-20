from copy import deepcopy

import pytest
from shapely import box

from scenario_builder.hoi4.strategic import STRATEGIC_METRIC_KEYS
from scenario_builder.hoi4.reviewed_locations import apply_parcel_sites
from tools.reconcile_parcel_states import align_reviewed_cities, balances, reconcile, rebind_victory_points


def setup_state():
    def metrics(population, oil, roads):
        values = dict.fromkeys(STRATEGIC_METRIC_KEYS, 0.0)
        values.update(manpower=population, oil=oil, infrastructure=roads)
        return values

    original = {
        "scenario_id": "region",
        "as_of_date": "1962-01-01",
        "bucket_by_feature": {"A": "s1", "B": "s1", "C": "pool:X"},
        "buckets": {"s1": {"owner_tag": "X", "state_id": 1, **metrics(100, 0, 1)},
                    "pool:X": {"owner_tag": "X", **metrics(450, 7, 4)}},
        "resource_points": {"features": [{"type": "Feature",
                                         "properties": {"resource": "oil", "amount": 7, "owner_tag": "X",
                                                        "attribution": "country_pooled", "state_ids": [2, 3]}}]},
        "diagnostics": {"states_pooled": 2, "states_anchored": 1, "located_pooled_states": [2, 3]},
    }
    rules = {
        "reviews": {"regions": {"B": {"owner": "Y", "previous": "s1", "state": 2}}},
        "scenarios": {"region": {
            "as_of": "1962.1.1.1", "review": "regions",
            "states": {"2": {"owner_tag": "X", "file_name": "2-land.txt", "metrics": metrics(300, 5, 4)}},
            "pools": {"X": {"target_state_ids": [2], "initial_metrics": metrics(450, 7, 4),
                            "other_infrastructure": 2}},
        }},
    }
    return original, {"A": "X", "B": "Y", "C": "X"}, rules


def test_split_uses_reviewed_source_state_with_project_sovereignty_unchanged():
    original, owners, rules = setup_state()
    snapshot = deepcopy(original)

    def find_anchors(candidates):
        assert candidates == {2: ["B"]}
        return {2: (5.1, 3.4)}

    updated, report = reconcile(original, owners, rules, find_anchors)
    assert original == snapshot
    assert owners["B"] == "Y"
    assert updated["bucket_by_feature"] == {"A": "s1", "B": "s2", "C": "pool:X"}
    assert balances(updated) == balances(original)
    assert updated["buckets"]["pool:X"]["infrastructure"] == 2
    assert updated["buckets"]["s2"]["owner_tag"] == "X"
    points = updated["resource_points"]["features"]
    assert [pt["properties"]["amount"] for pt in points] == [2, 5]
    assert points[1]["geometry"]["coordinates"] == [5.1, 3.4]
    assert report["promoted"] == [2]
    assert updated["diagnostics"] == {"states_pooled": 1, "states_anchored": 2,
                                      "located_pooled_states": [3], "resource_point_count": 2}
    repeated, repeat = reconcile(updated, owners, rules, lambda _: pytest.fail("already anchored"))
    assert repeated == updated and repeat["links_changed"] == 0 and not repeat["promoted"]


def test_full_pool_can_be_converted_to_the_final_two_real_states():
    data, owners, rules = setup_state()
    region = rules["scenarios"]["region"]
    region["states"]["3"] = {
        "owner_tag": "X", "file_name": "3-sea.txt", "metrics": {
            **dict.fromkeys(STRATEGIC_METRIC_KEYS, 0.0), "manpower": 150, "oil": 2, "infrastructure": 2,
        },
    }
    region["pools"]["X"].update(target_state_ids=[2, 3], other_infrastructure=0)
    region["additional_reviews"] = {"C": {"previous": "pool:X", "owner": "X", "state": 3}}
    updated, summary = reconcile(data, owners, rules, lambda _: {2: (5, 3), 3: (9, 6)})
    assert updated["bucket_by_feature"] == {"A": "s1", "B": "s2", "C": "s3"}
    assert updated["buckets"]["pool:X"]["manpower"] == 0
    assert summary["cleared_zero_buckets"] == ["pool:X"]
    assert balances(updated) == balances(data)
    assert reconcile(updated, owners, rules, lambda _: pytest.fail("unexpected promotion"))[0] == updated


def test_bookmark_owner_override_is_specific_to_the_affected_feature():
    data, owners, rules = setup_state()
    region = rules["scenarios"]["region"]
    region["opening_exceptions"] = {"B": {"owner": "Z", "previous": "s1"}}
    with pytest.raises(ValueError, match="Stale attribution"):
        reconcile(data, owners, rules, None)
    updated, _ = reconcile(data, {**owners, "B": "Z"}, rules, lambda _: {2: (5, 3)})
    assert updated["bucket_by_feature"]["B"] == "s2"
    region["additional_reviews"] = {"B": {"owner": "Z", "previous": "s1", "state": 2}}
    with pytest.raises(ValueError, match="Duplicate"):
        reconcile(data, owners, rules, None)


@pytest.mark.parametrize("failure", ["date", "owner", "state", "unreferenced", "source", "pool", "point"])
def test_refuses_inconsistent_or_incomplete_reassignment_without_side_effects(failure):
    data, owners, rules = setup_state()
    if failure == "date":
        data["as_of_date"] = "1936-01-01"
    elif failure == "owner":
        owners["B"] = "Z"
    elif failure == "state":
        data["bucket_by_feature"]["B"] = "pool:X"
    elif failure == "unreferenced":
        data["bucket_by_feature"]["A"] = "pool:X"
    elif failure == "source":
        del rules["scenarios"]["region"]["states"]["2"]["metrics"]["oil"]
    elif failure == "pool":
        data["buckets"]["pool:X"]["manpower"] += 1
    elif failure == "point":
        data["resource_points"]["features"][0]["properties"]["state_ids"] = [3]
    snapshot = deepcopy(data)
    with pytest.raises(ValueError):
        reconcile(data, owners, rules, lambda _: {2: (0, 0)})
    assert data == snapshot


def test_bind_victory_points_to_children_without_placing_them_across_a_strait():
    points = [
        dict(name="West", city_id="W", host_feature_id="A", state_id=4, lon=0.5, lat=0.5),
        dict(name="Harbour", city_id="H", host_feature_id="A", state_id=3, lon=1.1, lat=0.8),
    ]
    original = deepcopy(points)
    shapes = {"B": box(0, 0, 1, 1), "C": box(2, 0, 3, 1)}
    owners = {"B": "X", "C": "X"}
    lineage = {"A": ["B", "C"]}
    with pytest.raises(ValueError, match="Ambiguous"):
        rebind_victory_points(points, owners, lineage, {}, shapes)
    assert points == original
    assert rebind_victory_points(points, owners, lineage, {"H": "C"}, shapes) == 2
    assert points == [dict(original[0], host_feature_id="B"), dict(original[1], host_feature_id="C")]
    assert rebind_victory_points(points, owners, lineage, {"H": "C"}, shapes) == 0


def test_nested_state_review_defers_only_a_planned_subdivision_and_preserves_specific_decisions():
    original, owners, rules = setup_state()
    cfg = rules["scenarios"]["region"]
    cfg["states"]["1"] = {"owner_tag": "X", "file_name": "1-peninsula.txt"}
    cfg["additional_reviews"] = {"island": {"owner": "Y", "state": 1, "previous": "s2"}}
    lineage = {"B": ["mainland", "island"]}
    with pytest.raises(ValueError, match="Stale"):
        reconcile(original, owners, rules, None)
    first, _ = reconcile(original, owners, rules, lambda _: {2: (1, 1)}, pending_splits=lineage)
    assert first["bucket_by_feature"].pop("B") == "s2"
    first["bucket_by_feature"].update(mainland="s2", island="s2")
    owners.pop("B")
    owners.update(mainland="Y", island="Y")
    second, report = reconcile(first, owners, rules, None, splits=lineage)
    assert report["links_changed"] == 1
    assert second["bucket_by_feature"]["mainland"] == "s2"
    assert second["bucket_by_feature"]["island"] == "s1"
    assert balances(second) == balances(original)
    repeated, _ = reconcile(second, owners, rules, None, splits=lineage)
    assert second == repeated


def test_empty_offshore_economy_does_not_consume_mainland_production():
    original, owners, rules = setup_state()
    rules["reviews"]["regions"].clear()
    rules["scenarios"]["region"]["unmodeled_islands"] = {"B": {"owner": "Y", "previous": "s1"}}
    updated, _ = reconcile(original, owners, rules, None)
    assert updated["bucket_by_feature"]["B"] == "island_unmodeled:Y"
    assert updated["buckets"]["island_unmodeled:Y"]["manpower"] == 0
    assert updated["buckets"]["s1"] == original["buckets"]["s1"]
    assert reconcile(updated, owners, rules, None)[0] == updated
    updated["buckets"]["island_unmodeled:Y"]["oil"] = 8
    with pytest.raises(ValueError, match="island economy"):
        reconcile(updated, owners, rules, None)


def test_city_and_victory_point_move_together_without_overwriting_a_manually_reviewed_capital():
    point = dict(name="Harbour", state_id=1, province_id=11, value=5, owner_tag="XX", city_id="C",
                 host_feature_id="old", lon=1.0, lat=2.0)
    reviews = [dict(name="Harbour", state_id=1, province_id=11, source_owner="XX", target_owner="YY",
                    host="new", previous="old", maps=["demo"], city_id="C")]
    cities = {"cities": {"C": {"host_feature_id": "old", "aliases": ["Port"]}},
              "capital_city_hints": {"YY": {"host_feature_id": "old", "city_id": "C",
                                            "lon": 3, "lat": 4, "resolution_method": "manual"}}}
    owners = {"old": "YY", "new": "YY"}
    assert apply_parcel_sites([point], "demo", owners, rules=reviews, links={"new": "s1"}) == 1
    assert align_reviewed_cities("demo", cities, {}, [point], owners, reviews) == 1
    assert point["host_feature_id"] == cities["cities"]["C"]["host_feature_id"] == "new"
    assert (point["value"], point["owner_tag"]) == (5, "XX")
    assert cities["cities"]["C"]["aliases"] == ["Port"]
    assert cities["capital_city_hints"]["YY"]["host_feature_id"] == "old"
    assert align_reviewed_cities("demo", cities, {}, [point], owners, reviews) == 0


def test_reviewed_standalone_site_cannot_keep_the_reference_of_an_unrelated_city():
    point = dict(name="Port", state_id=7, province_id=33, value=1, owner_tag="A",
                 city_id="C", stable_key="id::C", host_feature_id="old")
    reviews = [dict(name="Port", state_id=7, province_id=33, source_owner="A", target_owner="A",
                    host="new", previous="old", maps=["demo"], located_at=[1.2, 3.4])]
    with pytest.raises(ValueError, match="Wrong strategic state"):
        apply_parcel_sites([point], "demo", {"new": "A"}, rules=reviews, links={"new": "s8"})
    assert point["host_feature_id"] == "old"
    assert apply_parcel_sites([point], "demo", {"new": "A"}, rules=reviews, links={"new": "s7"}) == 1
    assert (point["lon"], point["lat"], point["match_method"]) == (1.2, 3.4, "reviewed_site")
    assert "city_id" not in point and "stable_key" not in point
    assert apply_parcel_sites([point], "demo", {"new": "A"}, rules=reviews, links={"new": "s7"}) == 0
