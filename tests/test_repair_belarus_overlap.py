from copy import deepcopy

from shapely.geometry import MultiPolygon, box, mapping

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.fill_political_coverage_gaps import area_km2
from tools.repair_belarus_overlap import repair_overlaps, safe_remainder


def fixture(winner=None, loser=None, mask=None):
    winner = winner if winner is not None else box(25, 55, 26, 56)
    loser = loser if loser is not None else box(25.8, 55.1, 26.8, 55.9)
    mask = mask if mask is not None else winner.intersection(loser)
    neighbor = box(26.8, 55.1, 27, 55.9)
    topology = _encode_exact_coverage(["BY", "LT", "neighbor"], [winner, loser, neighbor])
    rows = topology["objects"]["political"]["geometries"]
    for row in rows:
        row["properties"]["interactive"] = True
    topology["objects"]["political"]["computed_neighbors"] = [[1], [0, 2], [1]]
    registry = {"owners": {"BY": "BY", "LT": "LT", "neighbor": "LT"},
                "cores": {"BY": ["BY"], "LT": ["LT"], "neighbor": ["LT"]}}
    rule = {"features": [{"type": "Feature", "geometry": mapping(mask), "properties": {"cases": [{
        "scope": "modern_world", "order": 0, "winner": "BY", "loser": "LT",
        "winner_rights": ["BY", "BY", ["BY"]], "loser_rights": ["LT", "LT", ["LT"]],
        "removed_km2": area_km2(mask), "evidence": "agreed reviewed country mask",
    }]}}]}
    return topology, registry, rule, winner, loser, neighbor


def geometry(topology, index):
    return _decode_geometry(topology, topology["objects"]["political"]["geometries"][index])


def test_reviewed_overlap_removes_only_duplicate_land_and_is_idempotent():
    topology, registry, rule, winner, loser, neighbor = fixture()
    snapshot = deepcopy(registry)
    properties = [deepcopy(row["properties"]) for row in topology["objects"]["political"]["geometries"]]
    report = repair_overlaps(topology, "modern_world", registry, rules=rule, sites=[])
    assert report["changed_ids"] == ["LT"]
    assert report["skipped"] == []
    assert geometry(topology, 0).equals(winner)
    assert geometry(topology, 1).equals(loser.difference(winner))
    assert geometry(topology, 2).equals(neighbor)
    assert geometry(topology, 0).intersection(geometry(topology, 1)).area == 0
    assert geometry(topology, 0).union(geometry(topology, 1)).equals(winner.union(loser))
    assert topology["objects"]["political"]["computed_neighbors"] == [[1], [0, 2], [1]]
    assert [r["properties"] for r in topology["objects"]["political"]["geometries"]] == properties
    assert registry == snapshot
    committed = deepcopy(topology)
    retry = repair_overlaps(topology, "modern_world", registry, rules=rule, sites=[])
    assert retry["changed_ids"] == []
    assert retry["skipped"] == []
    assert topology == committed


def test_reviewed_overlap_does_not_change_a_protected_site():
    topology, registry, rule, *_ = fixture()
    snapshot = deepcopy(topology)
    report = repair_overlaps(topology, "modern_world", registry, rules=rule, sites=[(25.9, 55.5)])
    assert report["changed_ids"] == []
    assert report["skipped"][0]["reason"] == "protected_site"
    assert topology == snapshot


def test_reviewed_overlap_refuses_a_new_hole_or_detached_component():
    topology, registry, rule, *_ = fixture(box(25.2, 55.2, 25.4, 55.4), box(25, 55, 26, 56))
    snapshot = deepcopy(topology)
    report = repair_overlaps(topology, "modern_world", registry, rules=rule, sites=[])
    assert report["changed_ids"] == []
    assert report["skipped"][0]["reason"] == "new_component_or_hole"
    assert topology == snapshot
    # Removing one old remote component cannot disguise a new split in the mainland.
    original = MultiPolygon([box(25, 55, 26, 56), box(27, 55, 27.1, 55.1)])
    revised = MultiPolygon([box(25, 55, 25.4, 56), box(25.6, 55, 26, 56)])
    assert not safe_remainder(original, revised)


def test_reviewed_overlap_refuses_changed_rights_and_incomplete_coverage():
    topology, registry, rule, *_ = fixture()
    snapshot = deepcopy(topology)
    registry["owners"]["LT"] = "OTHER"
    result = repair_overlaps(topology, "modern_world", registry, rules=rule, sites=[])
    assert result["skipped"][0]["reason"] == "political_rights_changed"
    assert topology == snapshot
    registry["owners"]["LT"] = "LT"
    rule["features"][0]["geometry"] = mapping(box(25.8, 55.1, 26.2, 55.9))
    result = repair_overlaps(topology, "modern_world", registry, rules=rule, sites=[])
    assert result["skipped"][0]["reason"] == "reviewed_overlap_changed"
    assert topology == snapshot
