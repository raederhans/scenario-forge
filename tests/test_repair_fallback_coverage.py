from copy import deepcopy

import pytest
from shapely.geometry import box, mapping, shape

from map_builder.regional_geometry import _encode_exact_coverage
from tools.fill_political_coverage_gaps import area_km2, decode_political
from tools.repair_fallback_coverage import recover_fallback_coverage, partition_missing_land, eligible
from tools.restore_parcel_islands import polygonal


def fixture():
    mother_id = "RU_ARCTIC_FB_002"
    duplicate_a, duplicate_b = "RU_ARCTIC_FB_8026", "RU_ARCTIC_FB_10039"
    mainland = box(-180, 64, -174, 68)
    west = box(177, 64, 180, 68)
    duplicate = box(-178, 64, -177, 64.1)
    water = box(-178.05, 64, -177.96, 64.05)
    topology = _encode_exact_coverage(
        [mother_id, duplicate_a, duplicate_b, "WEST"], [mainland, duplicate, duplicate, west])
    for row in topology["objects"]["political"]["geometries"]:
        row["properties"].update(cntr_code="RU", name=row["properties"]["id"])
    municipalities = {"WEST": box(-180, 64, -178, 68),
                      "CHUKOT": box(-178, 64, -176, 68),
                      "PROVIDEN": box(-176, 64, -174, 68)}
    rules = {
        "scopes": {"scene": {"mother_id": mother_id, "donor_ids": [mother_id, duplicate_a, duplicate_b],
                            "expected_rights": {"owners": "SOV", "controllers": None, "cores": ["SOV"]},
                            "expected_mother_area_km2": [area_km2(mainland) * .99, area_km2(mainland) * 1.01]}},
        "features": [{"properties": {"id": fid, "role": "municipality", "name": fid, "name_zh": fid,
                                      "source_geo_iso2": "RU"}, "geometry": mapping(mask)}
                     for fid, mask in municipalities.items()] +
                    [{"properties": {"id": "PHYSICAL", "role": "physical_land"}, "geometry": mapping(mainland)}],
    }
    registry = {"owners": {fid: "SOV" for fid in [mother_id, duplicate_a, duplicate_b, "WEST"]},
                "cores": {fid: ["SOV"] for fid in [mother_id, duplicate_a, duplicate_b, "WEST"]}}
    return topology, rules, registry, mainland, west, water


def geometries(topology):
    return {row["properties"]["id"]: polygonal(decode_political(topology, row)[0])
            for row in topology["objects"]["political"]["geometries"]}


def test_recover_missing_land_preserves_existing_host_and_water_and_retires_only_duplicates():
    topology, rules, registry, mother, west, water = fixture()
    original = deepcopy(topology)
    result, report = recover_fallback_coverage(topology, "scene", registry, rules=rules, water_geometries=[water])
    assert topology == original
    after = geometries(result)
    assert after["WEST"].covers(west)
    assert after["WEST"].bounds[0] == -180 and after["WEST"].bounds[2] == 180
    assert not after["CHUKOT"].intersects(water.representative_point())
    assert after["RU_ARCTIC_FB_002"].equals(water)
    assert after["RU_ARCTIC_FB_8026"].equals(water.intersection(box(-178, 64, -177, 64.1)))
    assert "RU_ARCTIC_FB_10039" not in after
    assert report["duplicate_remnants"] == {"RU_ARCTIC_FB_10039": "RU_ARCTIC_FB_8026"}
    assert report["redirects"] == report["duplicate_remnants"]
    assert set(report["new_features"]) == {"CHUKOT", "PROVIDEN"}
    assert shape(report["selectable_footprint"]).symmetric_difference(mother.difference(water)).area < 1e-10
    rows = {row["properties"]["id"]: row for row in result["objects"]["political"]["geometries"]}
    assert all(eligible(rows[fid]) for fid in ("WEST", "CHUKOT", "PROVIDEN"))
    # A retry is a no-op once all authoritative recipients have been installed.
    retried, again = recover_fallback_coverage(result, "scene", registry, rules=rules)
    assert retried is result
    assert not again["changed_ids"]


def test_requires_same_reviewed_political_rights():
    topology, rules, registry, *_ = fixture()
    registry["owners"]["WEST"] = "OTHER"
    with pytest.raises(ValueError, match="reviewed political rights changed"):
        recover_fallback_coverage(topology, "scene", registry, rules=rules)


def test_ne_residual_attached_to_one_source_can_be_added_but_detached_island_stays_unassigned():
    land = box(0, 0, 3, 2).union(box(5, 0, 6, 1))
    municipalities = {"A": box(0, 0, 1, 2), "B": box(1, 0, 2.9, 2)}
    result = partition_missing_land(land, municipalities, land)
    assert result["B"].equals(box(1, 0, 3, 2))
    assert not result["A"].union(result["B"]).intersects(box(5, 0, 6, 1))
