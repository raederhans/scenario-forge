import json
from copy import deepcopy

import pytest
from shapely.geometry import LineString, box

from tools.apply_european_river_transfers import make_assessor, point_rows
from tools.apply_river_boundary_transfers import transfer_topology
from tests.test_river_boundary_transfers import shapes, topology, OPEN


SETTINGS = {**OPEN, "min_compactness_ratio": .7, "min_river_gain_km": 8,
            "max_prior_river_loss_km": .5, "require_valid_source": True}
COUNTRIES = {"A": "DE", "B": "DE"}


def test_european_rule_gains_river_boundary_and_converges():
    topo = topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1))
    before = shapes(topo)
    water = LineString([(2, -1), (2, 2)])
    assess = make_assessor([], COUNTRIES, {"A": "1", "B": "1"}, [], SETTINGS)
    moves, _ = transfer_topology(topo, [("River", water)], settings=SETTINGS, assess_transfer=assess)
    assert [(m["from"], m["to"], m["river"]) for m in moves] == [("A", "B", "River")]
    assert moves[0]["river_border_gain_km"] > 100
    after = shapes(topo)
    assert before["A"].union(before["B"]).equals(after["A"].union(after["B"]))
    assert after["A"].equals(box(0, 0, 2, 1))
    assert after["B"].equals(box(2, 0, 4, 1))
    applied = deepcopy(topo)
    assert not transfer_topology(topo, [water], settings=SETTINGS, assess_transfer=assess)[0]
    assert applied == topo


@pytest.mark.parametrize("points,countries,buckets,prior,reason", [
    ([(2.5, .5)], COUNTRIES, None, [], "protected_point"),
    ([], {"A": "DE", "B": "FR"}, None, [], "geographic_country"),
    ([], COUNTRIES, {"A": "1", "B": "2"}, [], "strategic_state"),
    ([], COUNTRIES, None, [LineString([(3, 0), (3, 1)])], "previous_river_alignment"),
])
def test_european_rule_protects_city_country_state_and_existing_river(points, countries, buckets, prior, reason):
    topo = topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1))
    snapshot = deepcopy(topo)
    assess = make_assessor(points, countries, buckets, prior, SETTINGS)
    moves, report = transfer_topology(topo, [LineString([(2, -1), (2, 2)])],
                                       settings=SETTINGS, assess_transfer=assess)
    assert not moves
    assert report["skipped"] == {reason: 1}
    assert topo == snapshot


def test_small_river_gain_rejected():
    source = box(0, 0, 3, 1)
    receiver = box(3, 0, 4, 1)
    face = box(2, 0, 3, 1)
    assess = make_assessor([], COUNTRIES, None, [], {**SETTINGS, "min_river_gain_km": 200})
    with pytest.raises(ValueError, match="river_border_gain"):
        assess("A", "B", source, receiver, face, LineString([(2, 0), (2, 1)]))


def test_scenario_protected_point_coordinates(tmp_path):
    data = tmp_path / "data"
    scenario = data / "scenarios" / "hoi4_1936"
    preset = data / "operational_presets/divisions"
    scenario.mkdir(parents=True)
    preset.mkdir(parents=True)

    def write(path, value):
        path.write_text(json.dumps(value), encoding="utf8")

    cities = [
        {"type": "Feature", "properties": {"id": key}, "geometry": {"type": "Point", "coordinates": [x, 1]}}
        for key, x in (("unchanged", 1), ("relocated", 2), ("hidden", 3))
    ]
    write(data / "world_cities.geojson", {"features": cities})
    write(scenario / "city_overrides.json", {
        "cities": {
            "relocated": {"lon": 4, "lat": 1},
            "hidden": {"hidden": True},
            "local_city": {"lon": 5, "lat": 1},
        },
        "capital_city_hints": {"A": {"lon": 6, "lat": 1}},
    })
    write(preset / "hoi4_1936.expanded.json", {
        "divisions": [{"anchor": {"lon": 7, "lat": 1}}],
        "headquarters": [{"anchor": {"lon": 8, "lat": 1}}],
    })
    assert point_rows(data, scenario) == [(x, 1) for x in [1, 4, 5, 6, 7, 8]]


def test_mutual_monotonic_transfers_converge_in_one_call():
    # A winding old boundary has two opposite protrusions across one river.
    # Both changes increase its coincident river length.
    a = box(0, 0, 2, 1).union(box(2, 0, 2.5, .4)).difference(box(1.5, .6, 2, 1))
    b = box(0, 0, 4, 1).difference(a)
    topo = topology(A=a, B=b)
    water = LineString([(2, -1), (2, 2)])
    settings = {**SETTINGS, "allow_reverse_transfers": True}
    assess = make_assessor([], COUNTRIES, None, [], settings)
    moves, _ = transfer_topology(topo, [water], settings=settings, assess_transfer=assess)
    assert {(m["from"], m["to"]) for m in moves} == {("A", "B"), ("B", "A")}
    assert shapes(topo)["A"].equals(box(0, 0, 2, 1))
    assert shapes(topo)["B"].equals(box(2, 0, 4, 1))
    assert not transfer_topology(topo, [water], settings=settings, assess_transfer=assess)[0]
