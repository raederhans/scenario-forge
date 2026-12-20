from copy import deepcopy

from shapely.geometry import Polygon, box
from shapely.ops import unary_union

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.fill_political_coverage_gaps import arc_refs
from tools.repair_duplicate_parcel_coverage import apply_duplicate_repairs


def topology(ids, shapes):
    result = _encode_exact_coverage(ids, shapes)
    result["objects"]["political"]["computed_neighbors"] = [
        [j for j, other in enumerate(shapes) if i != j and geometry.intersects(other)]
        for i, geometry in enumerate(shapes)]
    return result


def rights(tag):
    return {"owner": tag, "controller": tag, "cores": [tag]}


def registry(**tags):
    return {"owners": tags, "controllers": dict(tags),
            "cores": {key: [tag] for key, tag in tags.items()}}


def rule(groups, **extra):
    entry = {"id": "reviewed", "scopes": ["test"], "action": "merge",
             "groups": [{"survivor": s, "remove": r} for s, r in groups],
             "minimum_overlap_fraction": 0.8, "notes": {"basis": "reviewed"}}
    return {"entries": [{**entry, **extra}]}


def rows_by_id(data):
    return {r["properties"]["id"]: r for r in data["objects"]["political"]["geometries"]}


def geometry(data, key):
    return _decode_geometry(data, rows_by_id(data)[key])


def test_union_redirect_preserves_coverage_neighbor_and_external_arc():
    a = Polygon([(0, 0), (2, 0), (2, 2), (0, 2)])
    b = box(0.1, 0.1, 2.15, 1.9)
    c = Polygon([(0, 0), (0, 2), (-1, 2), (-1, 0)])
    data = topology(["a", "b", "c"], [a, b, c])
    old_shared = set(arc_refs(rows_by_id(data)["a"]["arcs"])) & set(arc_refs(rows_by_id(data)["c"]["arcs"]))
    assert old_shared
    data["objects"]["river"] = {"type": "LineString", "arcs": [next(iter(old_shared))]}
    reg = registry(a="A", b="A", c="A")
    rules = rule([("a", ["b"])])
    expected = a.union(b)
    result = apply_duplicate_repairs(data, "test", reg, rules=rules)
    assert not result["skipped"]
    assert result["changed_ids"] == ["a"]
    assert result["redirects"] == {"b": "a"}
    assert geometry(data, "a").equals(expected)
    assert geometry(data, "c").equals(c)
    assert old_shared.issubset(arc_refs(rows_by_id(data)["a"]["arcs"]))
    assert old_shared.issubset(arc_refs(rows_by_id(data)["c"]["arcs"]))
    assert data["objects"]["river"]["arcs"] == [next(iter(old_shared))]
    assert data["objects"]["political"]["computed_neighbors"] == [[1], [0]]
    assert reg == registry(a="A", b="A", c="A")
    snapshot = deepcopy(data)
    second = apply_duplicate_repairs(data, "test", reg, rules=rules)
    assert not second["applied"]
    assert data == snapshot


def test_unreviewed_cross_government_overlap_is_unchanged():
    data = topology(["a", "b"], [box(0, 0, 2, 2), box(0.1, 0.1, 2, 2)])
    snapshot = deepcopy(data)
    result = apply_duplicate_repairs(data, "test", registry(a="A", b="B"),
                                     rules=rule([("a", ["b"])]))
    assert result["skipped"] == [{"rule": "reviewed", "reason": "unexpected_rights:b"}]
    assert result["redirects"] == {}
    assert data == snapshot


def test_source_reviewed_rights_move_is_reported_without_changing_registry():
    a, b = box(0, 0, 2, 2), box(0.1, 0.1, 2.05, 1.9)
    data = topology(["a", "b"], [a, b])
    reg = registry(a="A", b="B")
    snapshot = deepcopy(reg)
    notes = {"survivor": "a", "required_rights": {"owner": "B", "controller": "B", "cores": ["A", "B"]},
             "target_bucket": "s2", "target_district": {"tag": "B", "district_id": "state_2"},
             "source": "reviewed state and city anchor"}
    rules = rule([("a", ["b"])], expected_rights={"a": rights("A"), "b": rights("B")},
                 notes=notes)
    result = apply_duplicate_repairs(data, "test", reg, rules=rules)
    assert result["redirects"] == {"b": "a"}
    assert result["moves"] == [{"id": "a", "before": rights("A"), "after": notes["required_rights"],
                                "target_bucket": "s2", "target_district": notes["target_district"]}]
    assert reg == snapshot
    assert geometry(data, "a").equals(a.union(b))


def test_bank_merges_keep_original_city_seam_and_unique_coverage():
    east, west = box(1, 0, 2, 4), box(0, 0, 1, 4)
    donor_east = box(1, 0, 2.2, 4)
    donor_west = box(-0.1, 0, 1.1, 4)
    data = topology(["east", "west", "de", "dw"], [east, west, donor_east, donor_west])
    result = apply_duplicate_repairs(data, "test", registry(east="A", west="A", de="A", dw="A"),
                                     rules=rule([("east", ["de"]), ("west", ["dw"])]))
    assert not result["skipped"]
    assert result["redirects"] == {"de": "east", "dw": "west"}
    repaired = geometry(data, "east"), geometry(data, "west")
    assert repaired[0].covers(east) and repaired[1].covers(west)
    assert repaired[0].intersection(repaired[1]).area == 0
    assert unary_union(repaired).equals(unary_union([east, west, donor_east, donor_west]))
    assert data["objects"]["political"]["computed_neighbors"] == [[1], [0]]


def test_difference_cannot_create_detached_rayon_fragments():
    # The duplicate is a larger central strip of a coherent original parcel;
    # preserving an independent rayon with its difference would split it.
    a = box(0.2, 0, 1.8, 2)
    b = box(0, 0, 2, 2)
    # The canonical city and rayon each have one part. The difference yields
    # two pieces plus the unchanged city, triggering the component guard.
    data = topology(["a", "b"], [a, b])
    original = deepcopy(data)
    report = apply_duplicate_repairs(data, "test", {}, rules=rule([("a", ["b"])], action="subtract"))
    assert report["skipped"] == [{"rule": "reviewed", "reason": "additional_disconnected_parts"}]
    assert data == original
