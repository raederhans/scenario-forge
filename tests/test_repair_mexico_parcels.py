from copy import deepcopy

import pytest
from shapely.geometry import MultiPolygon, box

from map_builder.processors.north_america import (
    _connected_components, _stabilize_mexico_zone_groups,
)
from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.fill_political_coverage_gaps import area_km2, boundary_length
from tools.repair_mexico_parcels import repair_mexico_parcels


def test_zone_builder_assigns_disconnected_municipalities_to_connected_neighbor():
    adjacency = [{1}, {0, 2}, {1, 3}, {2, 4}, {3, 5}, {4}]
    groups = [[0, 4, 5], [1, 2, 3]]
    repaired = _stabilize_mexico_zone_groups(groups, adjacency, [10, 5, 4, 2, 1, 1])
    assert repaired == [[0], [1, 2, 3, 4, 5]]
    assert all(len(_connected_components(set(group), adjacency)) == 1 for group in repaired)
    assert sorted(member for group in repaired for member in group) == list(range(6))
    assert _stabilize_mexico_zone_groups(repaired, adjacency, [10, 5, 4, 2, 1, 1]) == repaired


def fixture():
    a, b = "MX_ZN_09_005", "MX_ZN_09_004"
    main = box(0, 0, 1, 1)
    component = box(2, 0, 3, 1)
    other = box(1, 0, 2.01, 1)
    source = MultiPolygon([main, component])
    topo = _encode_exact_coverage([a, b], [source, other])
    scope = "hoi4_1936"
    site = [2.5, .5]
    rule = {
        "from": a, "to": b, "anchor": site, "distance_km": 100,
        "source_municipalities": [{"id": "municipality", "name": "Municipality"}],
        "scopes": {scope: {
            "bounds": list(component.bounds),
            "area_km2": area_km2(component),
            "contact_km": boundary_length(component.boundary.intersection(other.boundary)) / 1000,
            "overlap_km2": area_km2(component.intersection(other)),
            "protected_sites": [site],
        }},
    }
    registry = {"owners": {a: "MEX", b: "MEX"}, "cores": {a: ["MEX"], b: ["MEX"]}}
    buckets = {a: "s1", b: "s1"}
    return topo, rule, registry, buckets, source, other, component, site


def test_repair_preserves_ids_footprint_and_reviewed_site_when_existing_overlap_is_consumed():
    topo, rule, registry, buckets, source, other, component, site = fixture()
    before = deepcopy(topo)
    result, report = repair_mexico_parcels(
        topo, "hoi4_1936", registry, rules=[rule],
        protected_sites=[site], buckets=buckets, districts={},
    )
    assert topo == before
    rows = result["objects"]["political"]["geometries"]
    a, b = [_decode_geometry(result, row) for row in rows]
    assert a.equals(source.difference(component))
    assert b.equals(other.union(component))
    assert a.union(b).equals(source.union(other))
    assert a.intersection(b).area == 0
    assert report["changed_ids"] == sorted([rule["from"], rule["to"]])
    assert report["site_rebind"] == [{"from": rule["from"], "to": rule["to"], "point": site}]
    again, report = repair_mexico_parcels(
        result, "hoi4_1936", registry, rules=[rule],
        protected_sites=[site], buckets=buckets, districts={},
    )
    assert again is result and report["changed_ids"] == []


def test_repair_rejects_wrong_economic_state_or_unreviewed_site():
    topo, rule, registry, buckets, *_ = fixture()
    buckets[rule["to"]] = "s2"
    with pytest.raises(ValueError, match="strategic state"):
        repair_mexico_parcels(topo, "hoi4_1936", registry, rules=[rule],
                              protected_sites=[], buckets=buckets, districts={})
    buckets[rule["to"]] = "s1"
    with pytest.raises(ValueError, match="unreviewed city"):
        repair_mexico_parcels(topo, "hoi4_1936", registry, rules=[rule],
                              protected_sites=[(2.6, .5)], buckets=buckets, districts={})


def test_replay_after_reviewed_parent_split_verifies_moved_anchor(monkeypatch, tmp_path):
    import json
    import tools.repair_mexico_parcels as repair_module

    topo, rule, registry, buckets, source, other, component, site = fixture()
    repaired, _ = repair_mexico_parcels(topo, "hoi4_1936", registry, rules=[rule],
                                          protected_sites=[site], buckets=buckets, districts={})
    donor = rule["from"]
    children = [f"{donor}__SPLIT_WEST", f"{donor}__SPLIT_EAST"]
    split_path = tmp_path / "splits.json"
    split_path.write_text(json.dumps({"entries": [{
        "parent": donor, "maps": ["hoi4_1936"],
        "regions": [{"suffix": "WEST"}, {"suffix": "EAST"}],
    }]}), encoding="utf8")
    monkeypatch.setattr(repair_module, "SPLIT_PATH", split_path)
    after = _encode_exact_coverage(
        [children[0], children[1], rule["to"]],
        [box(0, 0, .5, 1), box(.5, 0, 1, 1), other.union(component)],
    )
    unchanged, report = repair_mexico_parcels(after, "hoi4_1936", registry, rules=[rule],
                                               protected_sites=[site], buckets=buckets, districts={})
    assert unchanged is after and report["changed_ids"] == []
    stale = _encode_exact_coverage(
        [children[0], children[1], rule["to"]],
        [box(0, 0, .5, 1), box(.5, 0, 1, 1).union(component), other],
    )
    with pytest.raises(ValueError, match="not transferred before reviewed split"):
        repair_mexico_parcels(stale, "hoi4_1936", registry, rules=[rule],
                              protected_sites=[site], buckets=buckets, districts={})
