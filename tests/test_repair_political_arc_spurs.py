from copy import deepcopy
import json
import sys

import pytest
import shapely as sh

from tools.fill_political_coverage_gaps import decode_political
from tools import repair_political_arc_spurs as command
from tools.repair_political_arc_spurs import repair_arc_spurs


def parcel(fid, *rings):
    return {"type": "Polygon", "arcs": list(rings), "properties": {"id": fid, "owner": "ABC"}}


def topology(arcs, *rows):
    return {
        "type": "Topology", "arcs": arcs,
        "objects": {"political": {"type": "GeometryCollection", "geometries": list(rows),
                                  "computed_neighbors": [[1], [0]] if len(rows) == 2 else [[]]}},
    }


@pytest.mark.parametrize("ring", [[0, 1, 2, ~2, ~1, 3], [2, ~2, ~1, 3, 0, 1]])
def test_nested_spur_does_not_remove_neighbor_arcs_or_real_shared_boundary(ring):
    first = parcel("DE936", ring)
    second = parcel("DE937", [~0, 4, ~1])
    surface = topology([
        [[0, 0], [1, 0]], [[1, 0], [2, 0]], [[2, 0], [2, 1]],
        [[1, 0], [1, 1], [0, 1], [0, 0]], [[0, 0], [0, -1], [2, -1], [2, 0]],
    ], first, second)
    original = deepcopy(surface)
    assert not decode_political(surface, first)[0].is_valid
    assert repair_arc_spurs(surface)["repaired_ids"] == ["DE936"]
    assert decode_political(surface, first)[0].equals(sh.box(0, 0, 1, 1))
    assert decode_political(surface, second)[0].equals(sh.box(0, -1, 2, 0))
    original["objects"]["political"]["geometries"][0]["arcs"] = [[0, 3] if ring[0] == 0 else [3, 0]]
    assert surface == original
    assert repair_arc_spurs(surface)["repaired_ids"] == []
    assert surface == original


def test_touching_islands_keep_the_original_directed_arcs_and_identity():
    islands = parcel("RU_ARCTIC_FB_259", [0, 1, 2, 3, 4])
    surface = topology([
        [[1, 0], [0, 0]], [[0, 0], [0, 0]], [[0, 0], [0, -1]],
        [[0, -1], [-1, -1], [-1, 0], [0, 0]], [[0, 0], [0, 1], [1, 1], [1, 0]],
    ], islands)
    assert repair_arc_spurs(surface)["repaired_ids"] == ["RU_ARCTIC_FB_259"]
    assert islands["type"] == "MultiPolygon"
    assert islands["arcs"] == [[[2, 3]], [[0, 4]]]
    result, dropped = decode_political(surface, islands)
    assert not dropped and result.is_valid
    assert result.equals(sh.MultiPolygon([sh.box(-1, -1, 0, 0), sh.box(0, 0, 1, 1)]))


def test_disconnected_reciprocal_arcs_cannot_be_used_as_evidence():
    row = parcel("RU_ARCTIC_FB_1", [0, 1, ~1, 2])
    surface = topology([
        [[0, 0], [1, 0]], [[3, 0], [4, 0]], [[1, 0], [1, 1], [0, 1], [0, 0]],
    ], row)
    before = deepcopy(surface)
    assert repair_arc_spurs(surface)["counts"] == {"disconnected": 1}
    assert surface == before


def test_crossing_surface_is_not_replaced_with_polygonized_faces():
    row = parcel("A", [0, 1, ~1])
    surface = topology([[[0, 0], [3, 1], [0, 1], [2, 0], [0, 0]], [[0, 0], [-1, -1]]], row)
    before = deepcopy(surface)
    assert repair_arc_spurs(surface)["repaired_ids"] == []
    assert surface == before


def test_hole_stays_with_its_island_after_removing_a_retraced_bridge():
    row = parcel("islands", [0, 1, 2, ~1, 3], [4])
    surface = topology([
        [[0, 0], [2, 0]], [[2, 0], [4, 0]],
        [[4, 0], [6, 0], [6, 2], [4, 2], [4, 0]],
        [[2, 0], [2, 2], [0, 2], [0, 0]],
        [[4.5, .5], [4.5, 1.5], [5.5, 1.5], [5.5, .5], [4.5, .5]],
    ], row)
    before = deepcopy(surface["arcs"])
    assert repair_arc_spurs(surface)["repaired_ids"] == ["islands"]
    assert surface["arcs"] == before
    assert row["arcs"] == [[[2], [4]], [[0, 3]]]
    result, dropped = decode_political(surface, row)
    assert not dropped and result.is_valid
    assert result.equals(sh.box(0, 0, 2, 2).union(sh.box(4, 0, 6, 2)).difference(sh.box(4.5, .5, 5.5, 1.5)))
    assert not repair_arc_spurs(surface)["repaired_ids"]


def test_a_touching_loop_can_be_a_hole_only_with_opposite_winding():
    for loop, accepted in ((1, True), (~1, False)):
        row = parcel("lake", [0, loop, 2], [3])
        surface = topology([
            [[0, 0], [4, 0]], [[4, 0], [2, 1], [3, 2], [4, 0]],
            [[4, 0], [4, 4], [0, 4], [0, 0]],
            [[.5, 2], [.5, 3], [1.5, 3], [1.5, 2], [.5, 2]],
        ], row)
        before = deepcopy(surface)
        repair_arc_spurs(surface)
        if accepted:
            assert row["arcs"] == [[0, 2], [1], [3]]
            result, dropped = decode_political(surface, row)
            assert not dropped and result.is_valid and len(result.interiors) == 2
        else:
            assert surface == before


def test_reversed_triangle_requires_consensus_and_preserves_the_original_net_walk():
    fid = "GB_SHELL_FB_190"
    row = parcel(fid, [0, 1, 2, 3, ~0])
    surface = topology([
        [[0, 0], [-1, 0]], [[1, 0], [0, 0]], [[0, 1], [1, 0]], [[0, 0], [0, 1]],
    ], row)
    triangle = sh.Polygon([(0, 0), (1, 0), (0, 1)])
    witnesses = {key: {fid: triangle} for key in ("coarse", "detail", "blank_base", "modern_world")}
    witnesses["detail"][fid] = sh.reverse(triangle)
    initial = deepcopy(surface)
    for key in witnesses:
        incomplete = {**witnesses, key: {}}
        assert not repair_arc_spurs(surface, witnesses=incomplete)["repaired_ids"]
        conflict = {**witnesses, key: {fid: sh.Polygon([(0, 0), (1, 0), (0, 1.001)])}}
        assert not repair_arc_spurs(surface, witnesses=conflict)["repaired_ids"]
        assert surface == initial
    assert repair_arc_spurs(surface, witnesses=witnesses)["repaired_ids"] == [fid]
    assert row["arcs"] == [[~1, ~2, ~3]]
    assert decode_political(surface, row)[0].equals_exact(triangle, 0)
    assert surface["arcs"] == initial["arcs"]
    assert not repair_arc_spurs(surface, witnesses=witnesses)["repaired_ids"]


@pytest.mark.parametrize("end", [[0, 0], [0, 1e-14]])
def test_only_an_exact_point_part_can_be_omitted_when_recovering_a_touching_hole(end):
    row = {"type": "MultiPolygon", "arcs": [[[0]], [[1, 2, 3]]], "properties": {"id": "DE803"}}
    surface = topology([
        [[0, 0], end],
        [[0, 0], [4, 0]],
        [[4, 0], [2, 1], [3, 2], [4, 0]],
        [[4, 0], [4, 4], [0, 4], [0, 0]],
    ], row)
    before = deepcopy(surface)
    report = repair_arc_spurs(surface)
    if end == [0, 0]:
        assert report["repaired_ids"] == ["DE803"]
        assert row["arcs"] == [[[1, 3], [2]]]
        result, dropped = decode_political(surface, row)
        assert not dropped and result.is_valid and len(result.geoms[0].interiors) == 1
        assert surface["arcs"] == before["arcs"]
    else:
        assert not report["repaired_ids"]
        assert surface == before


def test_base_command_stages_separate_compact_candidates_and_preserves_source(tmp_path, monkeypatch):
    source = tmp_path / "europe_topology.na_v2.json"
    raw = topology([
        [[0, 0], [1, 0]], [[1, 0], [2, 0]], [[1, 0], [1, 1], [0, 1], [0, 0]],
    ], parcel("land", [0, 1, ~1, 2]))
    raw["objects"]["water_regions"] = {"type": "GeometryCollection", "geometries": []}
    source.write_text(json.dumps(raw), encoding="utf-8")
    monkeypatch.setattr(command, "ROOT", tmp_path)
    monkeypatch.setattr(sys, "argv", ["repair", "--base-topology", str(source)])
    command.main()
    assert json.loads(source.read_bytes()) == raw
    target = tmp_path / ".runtime/tmp/parcel-base-repair/staged" / source.name
    raw["objects"]["political"]["geometries"][0]["arcs"] = [[0, 2]]
    assert json.loads(target.read_bytes()) == raw
    assert json.loads(target.with_suffix(".repairs.json").read_bytes())["repaired_ids"] == ["land"]
    monkeypatch.setattr(sys, "argv", ["repair", "--base-topology", str(target)])
    with pytest.raises(SystemExit):
        command.main()
    assert json.loads(target.read_bytes()) == raw
