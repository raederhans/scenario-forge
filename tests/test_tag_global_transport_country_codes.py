import copy
import json
from pathlib import Path

from shapely.geometry import box

from map_builder.processors.contour_lod import decode_topology
from tools.build_pages_dist import PagesProductionPublicationPolicy
from tools.tag_global_transport_country_codes import tag_topology

ROOT = Path(__file__).resolve().parents[1]


def test_crossing_and_exterior_lines():
    geometries = [
        {"id": i, "type": "LineString", "arcs": [i], "properties": {"id": f"line-{i}", "class": "main"}}
        for i in range(2)
    ]
    topo = {
        "type": "Topology",
        "objects": {"lines": {"type": "GeometryCollection", "geometries": geometries}},
        "transform": {"scale": [0.5, 0.5], "translate": [1, 1]},
        "arcs": [[[0, 0], [12, 0]], [[0, 10], [12, 0]]],
    }
    coverage = {"DE": box(2, 0, 4, 3), "FR": box(4, 0, 6, 3)}
    tag_topology(topo, "lines", coverage)
    result = topo["objects"]["lines"]["geometries"]
    assert [g["id"] for g in result] == [0, 0, 0, 0, 1]
    for g, segment, iso in zip(result, [0, 1, 2, 3, 0], [None, "DE", "FR", None, None]):
        expected = {**geometries[g["id"]]["properties"], "segment": segment}
        if iso:
            expected["country_iso"] = iso
        assert g["properties"] == expected
    assert [list(line.coords) for line in decode_topology(topo, "lines").geometry] == [
        [(1, 1), (2, 1)], [(2, 1), (4, 1)], [(4, 1), (6, 1)], [(6, 1), (7, 1)], [(1, 6), (7, 6)]
    ]
    once = copy.deepcopy(topo)
    tag_topology(topo, "lines", coverage)
    assert topo == once


def test_german_and_swiss_interior_railways():
    path = ROOT / "data/transport_layers/global_rail/regions/europe/shards/eu_w012_e010/railways.preview.topo.json"
    topo = json.loads(path.read_bytes())
    geometries = topo["objects"]["railways"]["geometries"]
    lines = decode_topology(topo, "railways").geometry
    for area, iso in [(box(7, 49, 9, 51), "DE"), (box(7, 46.4, 9, 47.3), None)]:
        samples = [g["properties"] for g, line in zip(geometries, lines) if area.covers(line)]
        assert samples
        assert all(p.get("country_iso") == iso for p in samples)


def test_pages_publishes_country_coverage():
    assert PagesProductionPublicationPolicy().allows("data/transport_layers/country_coverage.json")
