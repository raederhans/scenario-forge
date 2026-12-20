from copy import deepcopy

import pytest
import shapely as sh
from shapely.geometry import MultiPolygon, box

from map_builder.json_source import read_json_source
from map_builder.regional_geometry import _encode_exact_coverage, _decode_geometry
from tools.fill_political_coverage_gaps import area_km2
from tools.repair_inland_split_artifacts import (
    RULE_PATH, _plan_reviewed_transfer, _remote_source, repair_inland_split_artifacts,
)


def test_replayed_border_cut_requires_actual_coverage_of_the_missing_anchor():
    rule = {"id": "sibling", "reviewed_components": [{"anchor": [2.1, 0.5]}]}
    pair = box(0, 0, 1, 1), box(1, 0, 2, 1)
    assert _plan_reviewed_transfer(rule, *pair, retained=[box(2, 0, 3, 1)]) is None
    with pytest.raises(ValueError, match="fragment point is missing"):
        _plan_reviewed_transfer(rule, *pair, retained=[box(2.2, 0, 3, 1)])


def fixture():
    rule = read_json_source(RULE_PATH)["entries"][0]
    remote = _remote_source(rule)
    reviewed = min(sh.get_parts(remote), key=area_km2)
    main = box(29.1, 66.8, 29.4, 67.0)
    unrelated = box(29.9, 66.70, 29.91, 66.71)
    sibling = box(29.4, 66.8, 29.7, 67.0)
    donor = MultiPolygon([main, reviewed, unrelated])
    other = box(29.7, 66.8, 29.9, 67.0)
    ids = [rule["from"], rule["to"], "other"]
    topology = _encode_exact_coverage(ids, [donor, sibling, other])
    registry = {"owners": {ids[0]: "FIN", ids[1]: "SOV", ids[2]: "SOV"},
                "cores": {ids[0]: ["FIN"], ids[1]: ["SOV"], ids[2]: ["SOV"]}}
    return topology, registry, rule, donor, sibling, unrelated, reviewed, other


def test_only_reviewed_remote_polygon_is_reassigned_and_other_land_unchanged():
    topology, registry, rule, donor, sibling, unrelated, reviewed, other = fixture()
    before = deepcopy(topology)
    result, report = repair_inland_split_artifacts(topology, "hoi4_1936", registry, rules=[rule])
    assert topology == before
    assert result is not topology
    rows = result["objects"]["political"]["geometries"]
    got = [_decode_geometry(result, r) for r in rows]
    assert got[0].equals(donor.difference(reviewed))
    assert got[0].covers(unrelated)
    assert got[1].equals(sibling.union(reviewed))
    assert got[2].equals(other)
    assert got[0].intersection(got[1]).area == 0
    assert got[0].union(got[1]).equals(donor.union(sibling))
    assert report["changed_ids"] == [rule["from"], rule["to"]]
    assert report["repairs"][0]["moved_components"] == 1
    assert report["repairs"][0]["moved_km2"] == pytest.approx(area_km2(reviewed))
    retry, report = repair_inland_split_artifacts(result, "hoi4_1936", registry, rules=[rule])
    assert retry is result and not report["changed_ids"]


def test_changed_rights_or_partial_source_overlap_is_rejected():
    topology, registry, rule, donor, sibling, unrelated, reviewed, _ = fixture()
    registry["owners"][rule["to"]] = "OTHER"
    with pytest.raises(ValueError, match="political attribution changed"):
        repair_inland_split_artifacts(topology, "hoi4_1936", registry, rules=[rule])

    registry["owners"][rule["to"]] = "SOV"
    x, y = reviewed.representative_point().coords[0]
    expanded = box(x-.02, y-.02, x+.02, y+.02)
    invalid = _encode_exact_coverage([rule["from"], rule["to"]],
        [donor.difference(reviewed).union(expanded), sibling])
    with pytest.raises(ValueError, match="Unreviewed component"):
        repair_inland_split_artifacts(invalid, "hoi4_1936", registry, rules=[rule])


def test_unrelated_scope_noop():
    topology, registry, rule, *_ = fixture()
    result, report = repair_inland_split_artifacts(topology, "modern_world", registry, rules=[rule])
    assert result is topology and report["changed_ids"] == []


def test_reviewed_coordinate_requires_same_component_and_adjacent_sibling():
    from tools.fill_political_coverage_gaps import boundary_length

    main = box(0, 0, 1, 1)
    sibling = box(1, 0, 2, 1)
    reviewed = box(2, .2, 2.1, .3)
    uncertain = box(2, .6, 2.1, .7)
    donor = MultiPolygon([main, reviewed, uncertain])
    rule = {
        "id": "historical_lithuania_test",
        "from": "historical_donor", "to": "historical_sibling",
        "min_separation_km": 10,
        "max_transfer_parts": 1, "max_transfer_km2": area_km2(reviewed) * 1.01,
        "scopes": {"hoi4_1936": ["LIT", "POL"]},
        "evidence": "Tested component",
        "reviewed_components": [{
            "anchor": list(reviewed.representative_point().coords[0]),
            "bounds": list(reviewed.bounds), "km2": area_km2(reviewed),
            "contact_km": boundary_length(reviewed.boundary.intersection(sibling.boundary)) / 1000,
        }],
    }
    topology = _encode_exact_coverage([rule["from"], rule["to"]], [donor, sibling])
    registry = {"owners": {rule["from"]: "LIT", rule["to"]: "POL"},
                "cores": {rule["from"]: ["LIT"], rule["to"]: ["POL"]}}
    result, report = repair_inland_split_artifacts(topology, "hoi4_1936", registry, rules=[rule])
    rows = result["objects"]["political"]["geometries"]
    assert _decode_geometry(result, rows[0]).equals(donor.difference(reviewed))
    assert _decode_geometry(result, rows[0]).covers(uncertain)
    assert _decode_geometry(result, rows[1]).equals(sibling.union(reviewed))
    assert report["repairs"][0]["moved_components"] == 1
    retry, report = repair_inland_split_artifacts(result, "hoi4_1936", registry, rules=[rule])
    assert retry is result and report["changed_ids"] == []

    modified = deepcopy(rule)
    modified["reviewed_components"][0]["bounds"][2] += .01
    with pytest.raises(ValueError, match="fragment geometry changed"):
        repair_inland_split_artifacts(topology, "hoi4_1936", registry, rules=[modified])

    detached = _encode_exact_coverage(
        [rule["from"], rule["to"]], [donor, box(1, 0, 1.9, 1)])
    with pytest.raises(ValueError, match="lacks historical sibling contact"):
        repair_inland_split_artifacts(detached, "hoi4_1936", registry, rules=[rule])



def _hgo_fixture():
    from tools.fill_political_coverage_gaps import boundary_length

    main = box(0, 0, 1, 1)
    target = box(1, 0, 2, 1)
    reviewed = box(2, .25, 2.08, .45)
    ids = ["donor", "target"]
    donor = MultiPolygon([main, reviewed])
    topo = _encode_exact_coverage(ids, [donor, target])
    rule = {
        "id": "hgo_contiguous_test",
        "from": "donor",
        "to": "target",
        "min_separation_km": 5,
        "max_transfer_parts": 1,
        "max_transfer_km2": area_km2(reviewed) * 1.01,
        "scopes": {"hoi4_1936": ["SAU", "SAU"]},
        "require_matching_groups": True,
        "evidence": "Exact reviewed fragment",
        "reviewed_components": [{
            "anchor": list(reviewed.representative_point().coords[0]),
            "bounds": list(reviewed.bounds),
            "km2": area_km2(reviewed),
            "contact_km": boundary_length(reviewed.boundary.intersection(target.boundary)) / 1000,
        }],
    }
    registry = {"owners": {k: "SAU" for k in ids}, "cores": {k: ["SAU"] for k in ids}}
    groups = ({"donor": "region", "target": "region"},
              {"donor": "district", "target": "district"},
              {"donor": "s855", "target": "s855"})
    return topo, rule, registry, groups, main, target, reviewed


def test_hgo_reviewed_fragment_retains_same_historical_state_and_district():
    topo, rule, registry, groups, main, target, reviewed = _hgo_fixture()
    changed, report = repair_inland_split_artifacts(
        topo, "hoi4_1936", registry, rules=[rule], groups=groups, sites=(),
    )
    rows = changed["objects"]["political"]["geometries"]
    assert _decode_geometry(changed, rows[0]).equals(main)
    assert _decode_geometry(changed, rows[1]).equals(target.union(reviewed))
    assert report["repairs"][0]["moved_components"] == 1
    again, repeat = repair_inland_split_artifacts(
        changed, "hoi4_1936", registry, rules=[rule], groups=groups, sites=(),
    )
    assert again is changed and repeat["changed_ids"] == []


@pytest.mark.parametrize("index", [0, 1, 2])
def test_hgo_changed_geographic_district_or_state_group_is_blocked(index):
    topo, rule, registry, groups, *_ = _hgo_fixture()
    before = deepcopy(topo)
    groups[index]["target"] = "different"
    with pytest.raises(ValueError, match="geographic or strategic group changed"):
        repair_inland_split_artifacts(
            topo, "hoi4_1936", registry, rules=[rule], groups=groups, sites=(),
        )
    assert topo == before


def test_hgo_reviewed_fragment_protects_existing_city_and_unit_sites():
    topo, rule, registry, groups, _, _, reviewed = _hgo_fixture()
    before = deepcopy(topo)
    point = reviewed.representative_point().coords[0]
    with pytest.raises(ValueError, match="contains a protected site"):
        repair_inland_split_artifacts(
            topo, "hoi4_1936", registry, rules=[rule], groups=groups, sites=[point],
        )
    assert topo == before
