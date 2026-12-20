from copy import deepcopy

import pytest
import shapely as sh

from tests.test_river_boundary_transfers import shapes, topology
from tools.fill_political_coverage_gaps import area_km2
from tools.repair_myanmar_parcels import repair_myanmar_parcels


MAIN = sh.box(3, 0, 4, 1)
WEST = sh.box(0, 0, 1, 1)
TIP = sh.box(1, .15, 1.05, .4)
OTHER_TIP = sh.box(1, .6, 1.02, .9)


def fixture_rule(piece=TIP, **overrides):
    point = piece.representative_point()
    area = area_km2(piece)
    return {
        "maps": ["modern_world"],
        "source": "CHIN_REMAINDER",
        "target": "TOWNSHIP",
        "anchor": [point.x, point.y],
        "owner": "CHR",
        "controller": "CHR",
        "cores": ["MM"],
        "area_range_km2": [area * .99, area * 1.01],
        "min_shared_km": 1,
        **overrides,
    }


def fixture_registry():
    ids = ("CHIN_REMAINDER", "TOWNSHIP")
    return {
        "owners": {fid: "CHR" for fid in ids},
        "controllers": {fid: "CHR" for fid in ids},
        "cores": {fid: ["MM"] for fid in ids},
    }


def test_reviewed_township_components_attach_once_and_preserve_outside_faces():
    external = sh.box(1.05, .15, 1.5, .4)
    data = topology(
        CHIN_REMAINDER=sh.MultiPolygon([MAIN, TIP, OTHER_TIP]),
        TOWNSHIP=WEST,
        EXTERNAL=external,
    )
    before = shapes(data)
    rules = [fixture_rule(), fixture_rule(OTHER_TIP)]

    result, report = repair_myanmar_parcels(
        data, "modern_world", fixture_registry(), rules=rules, sites=(),
    )
    after = shapes(result)
    assert report["changed_ids"] == ["CHIN_REMAINDER", "TOWNSHIP"]
    assert len(report["repairs"]) == 2
    assert after["CHIN_REMAINDER"].equals(MAIN)
    assert after["TOWNSHIP"].equals(sh.union_all([WEST, TIP, OTHER_TIP]))
    assert after["EXTERNAL"].equals(external)
    assert sh.union_all(list(before.values())).equals(sh.union_all(list(after.values())))

    snapshot = deepcopy(result)
    _, repeat = repair_myanmar_parcels(
        result, "modern_world", fixture_registry(), rules=rules, sites=(),
    )
    assert repeat == {"changed_ids": [], "repairs": []}
    assert snapshot == result


@pytest.mark.parametrize("field, value", [
    ("owners", "MM"),
    ("controllers", "MM"),
    ("cores", ["MM", "CHR"]),
])
def test_project_rights_mismatch_fails_before_mutation(field, value):
    data = topology(CHIN_REMAINDER=sh.MultiPolygon([MAIN, TIP]), TOWNSHIP=WEST)
    registry = fixture_registry()
    registry[field]["TOWNSHIP"] = value
    snapshot = deepcopy(data)
    with pytest.raises(ValueError, match="opening rights changed"):
        repair_myanmar_parcels(
            data, "modern_world", registry, rules=[fixture_rule()], sites=(),
        )
    assert data == snapshot


def test_protected_anchor_and_water_gap_are_not_transferred():
    data = topology(CHIN_REMAINDER=sh.MultiPolygon([MAIN, TIP]), TOWNSHIP=WEST)
    snapshot = deepcopy(data)
    with pytest.raises(ValueError, match="protected site"):
        repair_myanmar_parcels(
            data, "modern_world", fixture_registry(), rules=[fixture_rule()],
            sites=[(1.02, .2)],
        )
    assert data == snapshot

    gap_tip = sh.box(1.001, .15, 1.05, .4)
    gap = topology(CHIN_REMAINDER=sh.MultiPolygon([MAIN, gap_tip]), TOWNSHIP=WEST)
    snapshot = deepcopy(gap)
    with pytest.raises(ValueError, match="shared edge changed"):
        repair_myanmar_parcels(
            gap, "modern_world", fixture_registry(),
            rules=[fixture_rule(gap_tip)], sites=(),
        )
    assert gap == snapshot


def test_invalid_second_review_does_not_apply_first():
    data = topology(
        CHIN_REMAINDER=sh.MultiPolygon([MAIN, TIP, OTHER_TIP]), TOWNSHIP=WEST,
    )
    snapshot = deepcopy(data)
    rules = [fixture_rule(), fixture_rule(OTHER_TIP, area_range_km2=[0, 0.1])]
    with pytest.raises(ValueError, match="footprint"):
        repair_myanmar_parcels(
            data, "modern_world", fixture_registry(), rules=rules, sites=(),
        )
    assert snapshot == data


def test_historical_scope_without_modern_township_cuts_is_no_op():
    data = topology(CHIN=sh.box(0, 0, 1, 1))
    snapshot = deepcopy(data)
    result, report = repair_myanmar_parcels(
        data, "hoi4_1936", {}, rules=[fixture_rule()],
    )
    assert report == {"changed_ids": [], "repairs": []}
    assert result == snapshot
