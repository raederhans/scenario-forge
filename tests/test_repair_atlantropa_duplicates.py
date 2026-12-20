from copy import deepcopy

import pytest
from shapely.geometry import MultiPolygon, box

from map_builder.regional_geometry import _encode_exact_coverage, _decode_geometry
from tools.extract_scenario_atlantropa import build_single_object_topology
from tools.fill_political_coverage_gaps import area_km2
from tools.repair_atlantropa_duplicates import repair_atlantropa_duplicates


def fixture():
    mainland = MultiPolygon([box(1, 1, 2, 2), box(3, 3, 3.1, 3.1)])
    overlay = MultiPolygon([box(0, 0, 2.5, 2.5), box(8, 8, 9, 9)])
    topology = _encode_exact_coverage(["BASE", "ATLISL_duplicate"], [mainland, overlay])
    rows = topology["objects"]["political"]["geometries"]
    rows[0]["properties"].update(__source="detail", cntr_code="ES")
    rows[1]["properties"].update(__source="hgo_donor", cntr_code="ATL",
        atl_render_layer="land", atl_interactive=True, interactive=True, owner_tag="IBR")
    topology["objects"]["political"]["geometries"] = [rows[0]]
    topology["objects"]["scenario_atlantropa"] = {"type": "GeometryCollection", "geometries": [rows[1]]}
    registry = {"owners": {"BASE": "IBR", "ATLISL_duplicate": "IBR"},
                "cores": {"BASE": ["SPR", "IBR"], "ATLISL_duplicate": ["IBR"]}}
    area = area_km2(mainland.intersection(overlay))
    rule = (("BASE", "ATLISL_duplicate", "IBR", "land", (area * .99, area * 1.01)),)
    return topology, registry, rule, mainland, overlay


def test_clips_only_overlapping_overlay_and_preserves_original_geometry_arcs_and_properties():
    topo, registry, rules, mainland, overlay = fixture()
    old = deepcopy(topo)
    out, report = repair_atlantropa_duplicates(topo, "tno_1962", registry, rules=rules)
    assert topo == old
    assert out["objects"]["political"] == old["objects"]["political"]
    out_overlay = out["objects"]["scenario_atlantropa"]["geometries"][0]
    old_overlay = old["objects"]["scenario_atlantropa"]["geometries"][0]
    assert out_overlay["properties"] == old_overlay["properties"]
    assert out_overlay["arcs"][-1] != []
    assert old_overlay["arcs"][1] in out_overlay["arcs"]
    revised = _decode_geometry(out, out_overlay)
    assert revised.intersection(mainland).area == 0
    assert revised.union(mainland).equals(overlay.union(mainland))
    assert len(revised.geoms) == 2
    assert report["changed_ids"] == ["ATLISL_duplicate"]
    # The production extractor's independent topology contains the same holes.
    extracted = build_single_object_topology(out, "scenario_atlantropa")
    assert _decode_geometry(extracted, extracted["objects"]["scenario_atlantropa"]["geometries"][0]).equals(revised)
    retry, report = repair_atlantropa_duplicates(out, "tno_1962", registry, rules=rules)
    assert retry is out and report["changed_ids"] == []


def test_reviewed_different_owner_and_fully_consumed_overlay_fail_closed():
    topo, registry, rules, _, _ = fixture()
    registry["owners"]["BASE"] = "OTHER"
    with pytest.raises(ValueError, match="opening owner"):
        repair_atlantropa_duplicates(topo, "tno_1962", registry, rules=rules)
    topo, registry, rules, *_ = fixture()
    base = topo["objects"]["political"]["geometries"][0]
    overlay = topo["objects"]["scenario_atlantropa"]["geometries"][0]
    overlay["arcs"] = deepcopy(base["arcs"])
    area = area_km2(_decode_geometry(topo, base))
    with pytest.raises(ValueError, match="retire or trivialize"):
        repair_atlantropa_duplicates(topo, "tno_1962", registry,
            rules=(("BASE", "ATLISL_duplicate", "IBR", "land", (area * .99, area * 1.01)),))
