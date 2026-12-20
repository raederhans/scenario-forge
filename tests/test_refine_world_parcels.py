"""Regression checks on geographic subdivision, topology and saved ID lineage."""
from copy import deepcopy

import pytest
import shapely as sh
from shapely.geometry import mapping

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.refine_world_parcels import partition, refine


def region(suffix, polygon, anchor):
    return {"suffix": suffix, "en": suffix, "zh": suffix, "anchor": anchor,
            "geometry": mapping(polygon)}


def test_source_seam_preserves_hole_exterior_and_shared_neighbor():
    lake = sh.box(1, .25, 1.5, .75)
    island = sh.box(1, -1, 1.05, -.95)
    mainland = sh.box(0, 0, 4, 4).difference(lake)
    parent = sh.union_all([mainland, island])
    neighbor = sh.box(4, 0, 5, 4)
    old_id = "large__SPLIT_REST"
    topology = _encode_exact_coverage([old_id, "neighbor"], [parent, neighbor])
    political = topology["objects"]["political"]
    political["computed_neighbors"] = [[1], [0]]
    # The source boundary ends are slightly inside the published parcel.
    # The lower source also reaches the pre-existing island.
    rule = {"parent": "large", "maps": ["hoi4_1936"], "parents_by_map": {"hoi4_1936": old_id},
            "regions": [
                region("SOUTH", sh.box(.02, -1.1, 3.98, 2), [2, 1]),
                region("NORTH", sh.box(.02, 2, 3.98, 4), [2, 3]),
            ]}
    splits, changed = refine(topology, "hoi4_1936", {}, rules=[rule])
    assert splits == {old_id: ["large__SPLIT_SOUTH", "large__SPLIT_NORTH"]}
    assert set(changed) == set(splits[old_id])
    rows = {row["properties"]["id"]: row for row in political["geometries"]}
    south, north = (_decode_geometry(topology, rows[fid]) for fid in splits[old_id])
    assert sh.union_all([south, north]).equals(parent)
    assert south.covers(island)
    assert not south.covers(lake.centroid)
    assert _decode_geometry(topology, rows["neighbor"]).equals(neighbor)
    for fid, geometry in zip(splits[old_id], [south, north]):
        i = political["geometries"].index(rows[fid])
        assert 1 in political["computed_neighbors"][i]
        assert i in political["computed_neighbors"][1]
        assert geometry.boundary.intersection(neighbor.boundary).length == 2
    assert refine(topology, "hoi4_1936", {}, rules=[rule]) == ({}, [])


def test_small_inland_detached_source_piece_rejoins_the_surrounding_sibling():
    parent = sh.box(0, 0, 6, 4)
    west = sh.box(0, 0, 3, 4)
    tiny_piece = sh.box(4, 1, 4.01, 1.01)
    masks = [west.union(tiny_piece), parent.difference(west).difference(tiny_piece)]
    left, right = partition(parent, [
        region("WEST", masks[0], [1, 2]),
        region("EAST", masks[1], [5, 2]),
    ])
    assert left.equals(west)
    assert right.covers(tiny_piece)
    assert left.geom_type == right.geom_type == "Polygon"
    assert sh.union_all([left, right]).equals(parent)


def test_missing_anchor_rejected_before_geometry_and_ids_are_changed():
    topology = _encode_exact_coverage(["large"], [sh.box(0, 0, 4, 4)])
    snapshot = deepcopy(topology)
    rule = {"parent": "large", "maps": ["test"], "regions": [
        region("SOUTH", sh.box(0, 0, 4, 2), [1, 3]),
        region("NORTH", sh.box(0, 2, 4, 4), [1, 3]),
    ]}
    with pytest.raises(ValueError, match="Anchor outside child SOUTH"):
        refine(topology, "test", {}, rules=[rule])
    assert topology == snapshot

def test_reviewed_large_island_becomes_an_independent_parcel_without_new_edges():
    main = sh.box(0, 0, 4, 4)
    island = sh.box(5, 0, 6, 1)
    parent = sh.union_all([main, island])
    west = sh.union_all([sh.box(0, 0, 2, 4), island])
    east = sh.box(2, 0, 4, 4)
    detached = {
        "from": "WEST", "suffix": "ISLAND", "en": "Island", "zh": "岛",
        "anchor": [5.5, .5], "min_area_km2": 10000, "max_area_km2": 15000,
    }
    children = partition(parent, [
        region("WEST", west, [1, 2]),
        region("EAST", east, [3, 2]),
    ], detached_regions=[detached])
    assert children[0].equals(sh.box(0, 0, 2, 4))
    assert children[1].equals(east)
    assert children[2].equals(island)
    assert sh.union_all(children).equals(parent)



def test_adjacent_source_rules_encode_together_and_preserve_both_parent_footprints():
    left, right = sh.box(0, 0, 2, 4), sh.box(2, 0, 4, 4)
    topology = _encode_exact_coverage(["left", "right"], [left, right])
    topology["objects"]["political"]["computed_neighbors"] = [[1], [0]]
    rules = [
        {"parent": key, "maps": ["test"], "joint_batch": "adjacent",
         "regions": [region("SOUTH", sh.box(x, 0, x + 2, seam), [x + 1, .5]),
                     region("NORTH", sh.box(x, seam, x + 2, 4), [x + 1, 3.5])]}
        for key, x, seam in (("left", 0, 1.7), ("right", 2, 2.3))
    ]
    splits, changed = refine(topology, "test", {}, rules=rules)
    assert len(changed) == 4
    rows = {row["properties"]["id"]: row for row in topology["objects"]["political"]["geometries"]}
    for parent, original in (("left", left), ("right", right)):
        shapes = [_decode_geometry(topology, rows[fid]) for fid in splits[parent]]
        assert sh.union_all(shapes).equals(original)
    assert refine(topology, "test", {}, rules=rules) == ({}, [])
