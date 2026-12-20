from copy import deepcopy

from shapely.geometry import Polygon
from shapely.ops import unary_union

from map_builder.regional_geometry import _decode_geometry
from tools.repair_degenerate_parcel_rings import fix_degenerate_rings


def row(identifier, kind, arcs, **properties):
    return {"type": kind, "arcs": arcs, "properties": {"id": identifier, **properties}}


def topology(arcs, rows, *, neighbors=None, extra=None):
    political = {"type": "GeometryCollection", "geometries": rows}
    if neighbors is not None:
        political["computed_neighbors"] = neighbors
    return {"type": "Topology", "arcs": arcs, "objects": {"political": political, **(extra or {})}}


def test_proven_point_and_foldback_shells_can_be_removed_without_dropping_tiny_land():
    square = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]
    zero = [[3, 0], [3, 1], [3, 0]]
    bent_foldback = [[4, 0], [5, 1], [6, 0], [5, 1], [4, 0]]
    tiny = [[8, 0], [8.00000001, 0], [8, 0.00000001], [8, 0]]
    parcel = row("A", "MultiPolygon", [[[0]], [[1]], [[2]], [[3]]])
    data = topology([square, zero, bent_foldback, tiny], [parcel])
    report = fix_degenerate_rings(data, "test")
    assert report["removed_zero_shells"] == 2
    assert report["retained_tiny_positive_rings"] == 1
    assert report["changed_ids"] == ["A"]
    assert parcel["arcs"] == [[[0]], [[3]]]
    assert data["arcs"] == [square, zero, bent_foldback, tiny]
    repaired = _decode_geometry(data, parcel)
    assert repaired.is_valid
    assert repaired.equals(unary_union([Polygon(square), Polygon(tiny)]))
    assert len(repaired.geoms) == 2
    snapshot = deepcopy(data)
    assert not fix_degenerate_rings(data, "test")["changed_ids"]
    assert data == snapshot


def test_zero_holes_and_inverse_arc_retraces_preserve_real_shared_arcs():
    # The spur is also a separate line layer. Only the false traversal in the
    # political shell is removed, and the neighboring shared edge is retained.
    arcs = [
        [[0, 0], [1, 0]], [[1, 0], [1, 1]], [[1, 1], [0, 1], [0, 0]],
        [[1, 0], [2, 0], [2, 1], [1, 1]],
        [[0, 0], [-1, 0]],
        [[0.1, 0.1], [0.2, 0.1], [0.1, 0.1]],
    ]
    a = row("A", "Polygon", [[4, ~4, 0, 1, 2], [5]])
    b = row("B", "Polygon", [[3, ~1]])
    river = {"type": "LineString", "arcs": [4]}
    original_arcs = deepcopy(arcs)
    data = topology(arcs, [a, b], neighbors=[[1], [0]], extra={"rivers": river})
    report = fix_degenerate_rings(data, "test")
    assert report["removed_zero_holes"] == 1
    assert report["cancelled_inverse_pairs"] == 1
    assert report["changed_ids"] == ["A"]
    assert a["arcs"] == [[0, 1, 2]]
    assert b["arcs"] == [[3, ~1]]
    assert river["arcs"] == [4]
    assert data["arcs"] == original_arcs
    assert data["objects"]["political"]["computed_neighbors"] == [[1], [0]]
    assert _decode_geometry(data, a).boundary.intersection(_decode_geometry(data, b).boundary).length == 1


def test_bowtie_with_zero_signed_area_keeps_both_polygonal_lobes():
    bowtie = [[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]
    a = row("A", "Polygon", [[0]])
    data = topology([bowtie], [a])
    report = fix_degenerate_rings(data, "test")
    assert report["self_intersections_repaired"] == 1
    assert report["removed_zero_shells"] == 0
    repaired = _decode_geometry(data, a)
    assert repaired.is_valid and repaired.geom_type == "MultiPolygon"
    assert len(repaired.geoms) == 2
    assert repaired.area == 2


def test_whole_zero_support_feature_retains_its_id_and_linework():
    a = row("RU_ARCTIC_FB_001", "Polygon", [[0]])
    data = topology([[[0, 0], [1, 1], [0, 0]]], [a])
    snapshot = deepcopy(data)
    report = fix_degenerate_rings(data, "test")
    assert report["pure_zero_features"] == ["RU_ARCTIC_FB_001"]
    assert not report["changed_ids"]
    assert data == snapshot


def test_bowtie_repair_does_not_discard_a_shared_nonzero_arc():
    # This exterior arc contains a line-only spur retained by an independent
    # object. The attempted polygon recoding cannot represent that whole arc.
    arcs = [[[0, 0], [1, 1], [0, 2], [2, 2], [1, 1], [2, 0], [0, 0], [-1, 0], [0, 0]]]
    a = row("A", "Polygon", [[0]])
    data = topology(arcs, [a], extra={"other": {"type": "LineString", "arcs": [0]}})
    snapshot = deepcopy(data)
    report = fix_degenerate_rings(data, "test")
    assert report["unresolved"] and report["unresolved"][0]["id"] == "A"
    assert not report["changed_ids"]
    assert data == snapshot


def test_only_whole_linework_ghost_reference_may_detach_from_a_parcel():
    # Two distinct source arcs traverse the same spur in opposite directions.
    # The old line remains in the independent overlay, while the square and
    # its legitimate shared side are kept exactly.
    arcs = [
        [[0, 0], [1, 0]], [[1, 0], [1, 1]], [[1, 1], [0, 1], [0, 0]],
        [[1, 0], [2, 0], [2, 1], [1, 1]],
        [[0, 0], [-1, 0]], [[-1, 0], [0, 0]],
    ]
    a = row("A", "Polygon", [[4, 5, 0, 1, 2]])
    b = row("B", "Polygon", [[3, ~1]])
    overlay = {"type": "LineString", "arcs": [4]}
    data = topology(arcs, [a, b], neighbors=[[1], [0]], extra={"overlay": overlay})
    old_arcs = deepcopy(arcs)
    report = fix_degenerate_rings(data, "test")
    assert report["self_intersections_repaired"] == 1
    assert report["detached_zero_contact_arc_references"] == 1
    assert data["arcs"][:len(old_arcs)] == old_arcs
    assert overlay["arcs"] == [4]
    assert _decode_geometry(data, a).equals(Polygon([(0, 0), (1, 0), (1, 1), (0, 1)]))
    assert _decode_geometry(data, a).boundary.intersection(_decode_geometry(data, b).boundary).length == 1
    assert data["objects"]["political"]["computed_neighbors"] == [[1], [0]]
