from copy import deepcopy
import json

import pytest

from scenario_builder.hoi4.models import StateRecord
from scenario_builder.hoi4.strategic import STRATEGIC_METRIC_KEYS, _state_metric_values
from tools.parcel_island_history import (
    prepare_island_history, repair_resource_points, resolve_island_history,
    sum_state_metrics, transfer_state_buckets,
)


def state(sid, manpower, infrastructure, oil):
    return StateRecord(sid, f"{sid}-island.txt", "X", "Y", ["Z"], [sid], "island",
                       manpower=manpower, resources={"oil": oil},
                       buildings={"infrastructure": infrastructure})


def test_pooled_metrics_transferred_once_with_infrastructure_max():
    states = {1: state(1, 100, 4, 2), 2: state(2, 200, 2, 5)}
    buckets = {"pool:X": {"owner_tag": "X", "attribution": "country_pooled",
                          **sum_state_metrics(states.keys(), states)}}
    before = deepcopy(buckets)
    assert transfer_state_buckets(buckets, states, {1}) == {1}
    assert buckets["pool:X"]["manpower"] == 200
    assert buckets["pool:X"]["infrastructure"] == 2
    assert buckets["s1"]["oil"] == 2
    for metric in STRATEGIC_METRIC_KEYS:
        values = [row[metric] for row in buckets.values()]
        result = max(values) if metric == "infrastructure" else sum(values)
        assert before["pool:X"][metric] == result
    snapshot = deepcopy(buckets)
    assert transfer_state_buckets(buckets, states, {1}) == set()
    assert buckets == snapshot


def test_pooled_metrics_reject_mismatched_source():
    states = {1: state(1, 100, 4, 2)}
    buckets = {"pool:X": {"owner_tag": "X", "manpower": 500}}
    snapshot = deepcopy(buckets)
    with pytest.raises(ValueError, match="Source pool disagreement"):
        transfer_state_buckets(buckets, states, {1})
    assert buckets == snapshot


def test_resource_markers_are_split_without_duplicate_amount():
    states = {1: state(1, 100, 4, 2), 2: state(2, 200, 2, 5)}
    points = {"features": [{"type": "Feature", "properties": {
        "resource": "oil", "amount": 7, "owner_tag": "X", "anchor_kind": "owner_feature_centroid",
        "attribution": "country_pooled", "state_ids": [1, 2], "tier": 3,
    }, "geometry": {"type": "Point", "coordinates": [0, 0]}}]}
    repair_resource_points(points, states, {1}, {1: (5, 5)})
    assert sum(row["properties"]["amount"] for row in points["features"]) == 7
    assert points["features"][0]["properties"]["state_ids"] == [2]
    assert points["features"][0]["properties"]["amount"] == 5
    assert points["features"][1]["properties"]["state_id"] == 1
    assert points["features"][1]["geometry"]["coordinates"] == [5, 5]
    snapshot = deepcopy(points)
    repair_resource_points(points, states, set(), {1: (5, 5)})
    assert points == snapshot


def test_prepare_history_adds_missing_cores_and_retains_exact_source_bucket(tmp_path):
    directory = tmp_path / "hoi4_1936"
    directory.mkdir()
    source = tmp_path / "game/history/states"
    source.mkdir(parents=True)
    (source / "1-island.txt").write_text(
        "state = { id = 1 manpower = 100 provinces = {1} resources = { oil = 2 }"
        " history = { owner = X controller = Y add_core_of = Z buildings = { infrastructure = 4 } } }",
        encoding="utf8",
    )
    def write(name, doc):
        (directory / name).write_text(json.dumps(doc), encoding="utf8")
    write("countries.json", {"countries": {"X": {"tag": "X"}, "Y": {"tag": "Y"}},
                             "alliances": {"allies": {"member_count": 0}}})
    write("owners.by_feature.json", {"owners": {"old_wrong_island": "X"}})
    old = {"buckets": {"s1": {"state_id": 1, "owner_tag": "X", "attribution": "vp_anchor",
                              **_state_metric_values(state(1, 100, 4, 2))}},
           "bucket_by_feature": {"old_wrong_island": "s1"},
           "resource_points": {"type": "FeatureCollection", "features": []},
           "diagnostics": {"feature_centroid_count": 1}}
    write("strategic_values.by_feature.json", old)
    rule = {"state_id": 1, "source_owner": "X", "source_controller": "Y", "source_cores": ["Z"],
            "owner": "X", "controller": "Y", "cores": ["Z"], "evidence": "history/states/1-island.txt"}
    rules = {"scenarios": {"hoi4_1936": {
        "as_of": "1936.1.1.12", "countries": {"ZZ": {"state_id": None, "owner": "Y"}},
        "features": {"island": rule},
        "country_metadata": {"Z": {"tag": "Z", "alliance": "allies", "color_hex": "#112233"}},
        "previous_bucket_misassignments": {"old_wrong_island": "s1"},
    }}}
    islands = [{"id": "island", "country_code": "ZZ", "action": "append", "anchor": [12, 2]}]
    assert resolve_island_history("hoi4_1936", "island", "ZZ", rules) == rule
    result = prepare_island_history(directory, islands, source_root=source.parent.parent, rules=rules)
    assert result["assignments"] == {"island": {"owner": "X", "controller": "Y", "cores": ["Z"]}}
    assert result["countries"]["Z"]["color_hex"] == "#112233"
    assert result["countries_payload"]["alliances"]["allies"]["member_count"] == 1
    assert result["strategic"]["bucket_by_feature"]["island"] == "s1"
    assert result["strategic"]["bucket_by_feature"]["old_wrong_island"] == "island_unmodeled:X"
    assert result["strategic"]["buckets"]["s1"] == old["buckets"]["s1"]
    assert result["strategic"]["resource_points"]["features"][0]["geometry"]["coordinates"] == [12, 2]
    assert json.loads((directory / "strategic_values.by_feature.json").read_bytes()) == old
    json.dumps(result, allow_nan=False)
    # Simulate the caller writing the returned data and replay without changing any metrics.
    write("countries.json", result["countries_payload"])
    write("owners.by_feature.json", {"owners": {"old_wrong_island": "X", "island": "X"}})
    write("strategic_values.by_feature.json", result["strategic"])
    again = prepare_island_history(directory, islands, source_root=source.parent.parent, rules=rules)
    assert not again["countries"]
    assert again["strategic"] == result["strategic"]


def test_offline_snapshot_pools_match_live_state_accounting():
    states = {1: state(1, 100, 4, 2), 2: state(2, 200, 2, 5), 3: state(3, 300, 3, 7)}
    live_buckets = {"pool:X": {"owner_tag": "X", **sum_state_metrics(states, states)}}
    offline_buckets = deepcopy(live_buckets)
    snapshot = {"X": {
        "initial_metrics": sum_state_metrics(states, states),
        "target_state_ids": [1, 2],
        "other_infrastructure": 3,
    }}
    for selected in ({1}, {2}, {1, 2}):
        assert transfer_state_buckets(live_buckets, states, selected) == transfer_state_buckets(
            offline_buckets, {1: states[1], 2: states[2]}, selected, pool_snapshot=snapshot)
        assert offline_buckets == live_buckets
