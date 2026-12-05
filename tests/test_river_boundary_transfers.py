from copy import deepcopy
import json

import pytest
import shapely
from shapely.geometry import LineString, MultiPolygon, box

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.apply_river_boundary_transfers import load_rivers, transfer_topology
from tools.fill_political_coverage_gaps import arc_refs, ring_coordinates


# 夹具以度为单位，单面面积远超真实默认上限，所以放开面积与接收方增长上限。
OPEN = {"max_face_km2": 1e9, "max_receiver_growth": 1e9}


def topology(**parcels):
    # 河线交点吸附到边界已有顶点，所以夹具的边要加密。
    parcels = {key: shapely.segmentize(value, 0.01) for key, value in parcels.items()}
    result = _encode_exact_coverage(list(parcels), list(parcels.values()))
    for row in result["objects"]["political"]["geometries"]:
        row["properties"]["cntr_code"] = "DE"
    return result


def shapes(topo):
    return {row["properties"]["id"]: _decode_geometry(topo, row)
            for row in topo["objects"]["political"]["geometries"]}


def vertical(x):
    return LineString([(x, -1), (x, 2)])


def test_transfer_preserves_coverage_properties_and_shared_external_arc():
    topo = topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1), C=box(0, -1, 3, 0))
    political = topo["objects"]["political"]
    political["computed_neighbors"] = []
    rows = political["geometries"]
    properties = deepcopy([row["properties"] for row in rows])
    before = shapes(topo)
    transfers, report = transfer_topology(topo, [("River", vertical(2))], settings=OPEN, excluded={"C"})
    assert [(t["from"], t["to"], t["river"]) for t in transfers] == [("A", "B", "River")]
    assert report["total_km2"] == transfers[0]["km2"] > 0
    after = shapes(topo)
    assert after.keys() == before.keys()
    assert after["A"].equals(box(0, 0, 2, 1))
    assert after["B"].equals(box(2, 0, 4, 1))
    assert after["C"].equals(before["C"])
    assert after["A"].union(after["B"]).equals(before["A"].union(before["B"]))
    assert [row["properties"] for row in rows] == properties
    assert (2, 0) in map(tuple, ring_coordinates(topo, rows[2]["arcs"][0]))
    assert set(arc_refs(rows[1]["arcs"])) & set(arc_refs(rows[2]["arcs"]))
    assert political["computed_neighbors"] == [[1, 2], [0, 2], [0, 1]]
    snapshot = deepcopy(topo)
    assert transfer_topology(topo, [vertical(2)], settings=OPEN, excluded={"C"})[0] == []
    assert topo == snapshot


def test_thin_face_has_no_interior_core():
    topo = topology(A=box(0, 0, .2, 1), B=box(.2, 0, .3, 1))
    transfers, report = transfer_topology(topo, [vertical(.19)], settings=OPEN)
    assert not transfers
    assert report["skipped"] == {"core_buffer": 1}


@pytest.mark.parametrize("mismatch", ["owner", "controller", "cores"])
def test_next_same_owner_receiver(mismatch):
    topo = topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1), C=box(2.5, 1, 3, 2))
    owners = dict.fromkeys("ABC", "X")
    controllers = dict(owners)
    cores = {"A": ["X", "Y"], "B": ["Y", "X"], "C": ["Y", "X"]}
    if mismatch == "owner":
        owners["B"] = "Y"
    elif mismatch == "controller":
        controllers["B"] = "Y"
    else:
        cores["B"] = ["X"]
    moves, _ = transfer_topology(topo, [vertical(2)], settings=OPEN, owners=owners,
                                 controllers=controllers, cores=cores)
    assert [(m["from"], m["to"]) for m in moves] == [("A", "C")]


def test_bridge_face_cannot_disconnect_donor():
    topo = topology(A=box(0, 0, 6, 1), B=box(3, -1, 5, 0))
    moves, report = transfer_topology(topo, [vertical(3), vertical(5)], settings=OPEN)
    assert not moves
    assert report["skipped"]["feature_connectivity"] == 1


@pytest.mark.parametrize("alternative", [False, True])
def test_group_bridge_protected_unless_receiver_is_in_group(alternative):
    topo = topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1), C=box(2.5, 1, 3, 2))
    moves, report = transfer_topology(topo, [vertical(2)], groups=[{"district": {"A", "C"}}],
                                      excluded=set() if alternative else {"C"}, settings=OPEN)
    if alternative:
        assert [m["to"] for m in moves] == ["C"]
    else:
        assert not moves
        assert report["skipped"] == {"group_connectivity": 1}


def test_multiple_crossings_and_disconnected_original_component():
    island = box(7, 3, 8, 4)
    topo = topology(A=MultiPolygon([box(0, 0, 6, 1), island]), B=box(-1, 0, 0, 1), C=box(6, 0, 7, 1))
    river = LineString([(1, -1), (1, 2), (5, 2), (5, -1)])
    moves, _ = transfer_topology(topo, [river], settings=OPEN)
    assert [(m["from"], m["to"]) for m in moves] == [("A", "B"), ("A", "C")]
    assert shapes(topo)["A"].equals(MultiPolygon([box(1, 0, 5, 1), island]))
    assert not transfer_topology(topo, [river], settings=OPEN)[0]


def test_quantized_river_and_parcels(tmp_path):
    transform = {"scale": [.5, .5], "translate": [0, 0]}
    source = {"transform": transform, "arcs": [[[4, -2], [0, 6]]], "objects": {"rivers": {
        "type": "GeometryCollection", "geometries": [{"type": "LineString", "arcs": [-1],
                                                     "properties": {"name": "Fluss", "name_en": "River"}}]}}}
    path = tmp_path / "basemap.json"
    path.write_bytes(json.dumps(source).encode())
    rivers = load_rivers(path, ["River"])
    assert rivers[0][1].equals(vertical(2))
    topo = topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1))
    topo["transform"] = transform
    for arc in topo["arcs"]:
        x = y = 0
        for p in arc:
            u, v = (int(c * 2) for c in p)
            p[:] = [u - x, v - y]
            x, y = u, v
    moves, _ = transfer_topology(topo, rivers, settings=OPEN)
    assert [m["river"] for m in moves] == ["River"]
    assert shapes(topo)["A"].equals(box(0, 0, 2, 1))


@pytest.mark.parametrize("fail_refresh", [False, True])
def test_scenario_write_and_rollback(tmp_path, monkeypatch, fail_refresh):
    from tools import apply_river_boundary_transfers as tool

    directory = tmp_path / "data/scenarios/blank_base"
    directory.mkdir(parents=True)
    data = directory.parent.parent

    def write(path, doc):
        path.write_bytes(json.dumps(doc, indent=2).encode())

    write(data / "hierarchy.json", {"groups": {}})
    write(data / "world_cities.geojson", {"features": [
        {"geometry": {"type": "Point", "coordinates": [x, .5]},
         "properties": {"id": key, "stable_key": key, "host_feature_id": "A"}}
        for x, key in [(2.5, "crossing"), (1, "inland")]]})
    runtime = directory / "runtime_topology.topo.json"
    write(runtime, topology(A=box(0, 0, 3, 1), B=box(3, 0, 4, 1)))
    write(directory / "manifest.json", {})
    for name in ("city_overrides.json", "city_assets.partial.json"):
        write(directory / name, {"cities": {}})
    original = {p.name: p.read_bytes() for p in directory.iterdir()}

    def refresh(path, assignments, removed):
        assert (path, assignments, removed) == (directory, {}, [])
        assert shapes(json.loads(runtime.read_bytes()))["B"].equals(box(2, 0, 4, 1))
        if fail_refresh:
            write(path / "audit.json", {})
            raise RuntimeError("interrupted refresh")

    monkeypatch.setattr(tool, "ROOT", tmp_path)
    monkeypatch.setattr(tool, "refresh_scenario", refresh)
    monkeypatch.setattr(tool, "synchronize_scenario_snapshot", lambda directory: None)
    if fail_refresh:
        with pytest.raises(RuntimeError, match="interrupted refresh"):
            tool.process_scenario(directory, [vertical(2)], {"settings": OPEN}, False)
        assert {p.name: p.read_bytes() for p in directory.iterdir()} == original
    else:
        report = tool.process_scenario(directory, [vertical(2)], {"settings": OPEN}, False)
        assert report["transfer_count"] == 1
        for name in ("city_overrides.json", "city_assets.partial.json"):
            raw = (directory / name).read_bytes()
            assert b"\r" not in raw
            assert json.loads(raw)["cities"] == {
                "crossing": {"city_id": "crossing", "stable_key": "crossing", "host_feature_id": "B"}}
