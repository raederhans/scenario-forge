from copy import deepcopy

import pytest
import shapely as sh

from tests.test_river_boundary_transfers import topology, shapes
from tools.repair_parcel_fragments import area_km2, geographic_code, repair_fragments


TIP = sh.box(1, .3, 1.005, .6)
MAIN = sh.box(2, 0, 3, 1)
LAND = sh.box(0, 0, 1, 1)


def test_move_only_touching_strip_and_recompute_incident_links():
    island = sh.box(4, .3, 4.005, .6)
    neighbor = sh.box(1.005, .3, 1.5, .6)
    topo = topology(A=sh.MultiPolygon([MAIN, TIP, island]), B=LAND, C=neighbor)
    graph = topo["objects"]["political"]["computed_neighbors"] = [[1, 2], [0], [0]]
    before = shapes(topo)
    report = repair_fragments(topo, registry={})
    assert [(m["from"], m["to"]) for m in report["moves"]] == [("A", "B")]
    after = shapes(topo)
    assert after["A"].equals(MAIN.union(island))
    assert after["B"].equals(LAND.union(TIP))
    assert after["C"].equals(before["C"])
    assert graph == [[], [2], [1]]
    assert sh.union_all(list(before.values())).equals(sh.union_all(list(after.values())))
    snapshot = deepcopy(topo)
    assert not repair_fragments(topo, registry={})["moves"]
    assert snapshot == topo


@pytest.mark.parametrize("override", [
    {"groups": ({"A": "province-1", "B": "province-2"},)},
    {"sites": [(1.003, .33)]},
    {"registry": {"owners": {"A": "X", "B": "Y"}, "cores": {"A": ["X"], "B": ["Y"]}}},
    {"registry": {"owners": {"A": "X", "B": "X"}, "cores": {"A": ["X"], "B": ["Y"]}}},
    {"registry": {"owners": {"A": "X", "B": "X"}, "cores": {"A": [], "B": []},
                  "controllers": {"A": "X", "B": "Y"}}},
])
def test_respect_protected_memberships_and_sites(override):
    topo = topology(A=sh.MultiPolygon([MAIN, TIP]), B=LAND)
    snapshot = deepcopy(topo)
    assert not repair_fragments(topo, **{"registry": {}, **override})["moves"]
    assert topo == snapshot


@pytest.mark.parametrize("piece", [
    sh.box(1, 1, 1.005, 1.3),  # point contact
    sh.box(1.00001, .3, 1.005, .6),  # strait
    sh.box(1, .3, 1.05, .35),  # compact enclave
    sh.box(1, .3, 1.03, .9),  # large component
])
def test_preserve_islands_enclaves_and_large_landmasses(piece):
    topo = topology(A=sh.MultiPolygon([MAIN, piece]), B=LAND)
    snapshot = deepcopy(topo)
    assert not repair_fragments(topo, registry={})["moves"]
    assert topo == snapshot


def test_unrelated_existing_overlap_does_not_expand():
    main = sh.box(.9, .8, 2, 1.4)
    topo = topology(A=sh.MultiPolygon([main, TIP]), B=LAND)
    original = main.intersection(LAND)
    result = repair_fragments(topo, registry={})
    assert len(result["moves"]) == 1
    polygons = shapes(topo)
    assert original.equals(polygons["A"].intersection(polygons["B"]))


def test_verified_belarus_strip_requires_exact_ownership_and_contact():
    a, b = "BY_INT_TEST", "BY_RAY_TEST"
    topo = topology(**{a: sh.MultiPolygon([MAIN, TIP]), b: LAND})
    for row in topo["objects"]["political"]["geometries"]:
        row["properties"]["cntr_code"] = "BY"
    rights = {"owners": {a: "BLR", b: "POL"}, "cores": {a: ["BLR"], b: ["POL"]}}
    pin = {"source": a, "target": b, "from": "BLR", "to": "POL",
           "area_km2": area_km2(TIP), "anchor": [1.003, .33]}
    assert not repair_fragments(topo, registry=rights)["moves"]
    with pytest.raises(ValueError, match="changed"):
        repair_fragments(topo, registry=rights, reviews=[{**pin, "area_km2": 2}])
    report = repair_fragments(topo, registry=rights, reviews=[pin])
    assert report["moves"][0]["change"] == ["BLR", "POL"]
    assert not repair_fragments(topo, registry=rights, reviews=[pin])["moves"]


def test_many_lepel_like_slivers_move_together_while_a_water_gap_survives():
    strips = [sh.box(1, .04 * i, 1.0003, .04 * i + .03) for i in range(24)]
    offshore = sh.box(1.0001, .97, 1.0004, .99)
    topo = topology(A=sh.MultiPolygon([MAIN, *strips, offshore]), B=LAND)
    report = repair_fragments(topo, registry={})
    assert len(report["moves"]) == len(strips)
    after = shapes(topo)
    assert after["A"].equals(MAIN.union(offshore))
    assert after["B"].equals(sh.union_all([LAND, *strips]))


def test_reviewed_neris_successor_must_contain_the_pin_and_match_every_right():
    topo = topology(BY_INT_TEST=MAIN, WEST=LAND, EAST=TIP)
    pin = {"source": "BY_INT_TEST", "target": "WEST", "after_neris": "EAST",
           "from": "BLR", "to": "POL", "area_km2": area_km2(TIP), "anchor": [1.003, .33]}
    owners = {"BY_INT_TEST": "BLR", "WEST": "POL", "EAST": "POL"}
    registry = {"owners": owners, "cores": {k: [v] for k, v in owners.items()}}
    assert not repair_fragments(topo, registry=registry, reviews=[pin])["moves"]
    registry["cores"]["EAST"].append("BLR")
    with pytest.raises(ValueError, match="not assigned"):
        repair_fragments(topo, registry=registry, reviews=[pin])


def test_unique_geographic_code_precedes_faction_but_never_explicit_source():
    row = {"properties": {"id": "A", "cntr_code": "DE"}}
    assert geographic_code(row, ({"A": {"AU_NSW", "AU_EAST"}},)) == "AU"
    assert geographic_code(row, ({"A": {"AU_NSW", "NZ_CENTER"}},)) == "DE"
    row["properties"]["source_geo_iso2"] = "GB"
    assert geographic_code(row, ({"A": {"AU_NSW"}},)) == "GB"
