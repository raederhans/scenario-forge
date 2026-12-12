from copy import deepcopy

import pytest
import shapely as sh

from map_builder.regional_geometry import _encode_exact_coverage
from tools.fill_political_coverage_gaps import arc_refs, decode_political
from tools.repair_inland_political_seams import ReviewedFootprint, repair, partition

GAP = sh.box(0.2, 0.5, 3.8, 0.505)
LAND = sh.box(0, 0, 4, 1)
SEED = ("US", (1, 0.502), (0.1, 0.45, 3.9, 0.55))
SOURCE = (["a", "b", "c"], sh.STRtree([sh.box(0, 0, 1, 1), sh.box(1, 0, 2, 1), sh.box(2, 0, 4, 1)]))
HIERARCHY = {"feature_merges": {"west": ["ab", "unused"], "ab": ["a", "b"]},
             "feature_splits": {"c__R": ["c__R__SPLIT_REST"]}}
IDS = ["west", "c__R__SPLIT_REST", "outside"]


def example():
    original = [sh.box(0, 0, 2, 1), sh.box(2, 0, 4, 1), sh.box(4, 0, 5, 1)]
    topology = _encode_exact_coverage(IDS, [g.difference(GAP) for g in original])
    political = topology["objects"]["political"]
    for row in political["geometries"]:
        row["properties"]["cntr_code"] = "US"
    political["computed_neighbors"] = [[1], [0, 2], [1]]
    return topology, original


def run(topology, **options):
    args = dict(water=[], land=[LAND], assignments={}, reviewed=[SEED], sources=lambda _: SOURCE)
    return repair(topology, HIERARCHY, **{**args, **options})[0]


def test_source_partition_round_trip_keeps_external_edges_and_is_idempotent():
    topology, expected = example()
    assert run(topology)["status"] == "repaired"
    rows = topology["objects"]["political"]["geometries"]
    assert [row["properties"]["id"] for row in rows] == IDS
    for row, geometry in zip(rows, expected):
        assert decode_political(topology, row)[0].equals(geometry)
    refs = [set(arc_refs(row["arcs"])) for row in rows]
    assert refs[0] & refs[1] and refs[1] & refs[2]
    after = deepcopy(topology)
    assert run(topology)["status"] == "already_covered"
    assert after == topology


@pytest.mark.parametrize("options,reason", [
    ({"water": [GAP]}, "protected_surface"),
    ({"land": [LAND.difference(GAP)]}, "protected_surface"),
    ({"assignments": {"owners": {"west": "A", IDS[1]: "B"}}}, "unverified_boundary"),
    ({"assignments": {"controllers": {"west": "B"}}}, "unverified_boundary"),
    ({"assignments": {"cores": {"west": ["X"]}}}, "unverified_boundary"),
    ({"reviewed": [("US", (1, 0.502), (0.6, 0.4, 1.5, 0.6))]}, "outside_reviewed_extent"),
])
def test_excluded_gaps_never_change_the_topology(options, reason):
    topology, _ = example()
    before = deepcopy(topology)
    assert run(topology, **options)["status"] == reason
    assert topology == before


def test_missing_and_ambiguous_sources_cannot_claim_a_corridor():
    regions = {"a": LAND.difference(GAP)}
    with pytest.raises(ValueError, match="do not cover"):
        partition(GAP, regions, {}, (["a"], sh.STRtree([sh.box(0, 0, 2, 1)])))
    with pytest.raises(ValueError, match="ambiguous"):
        partition(GAP, {**regions, "a__R": regions["a"]}, {}, (["a"], sh.STRtree([LAND])))


def single_hole(fid="RU_A"):
    topology = _encode_exact_coverage([fid], [LAND.difference(GAP)])
    topology["objects"]["political"]["geometries"][0]["properties"]["cntr_code"] = "RU"
    return topology


def test_single_parcel_hole_needs_a_reviewed_footprint_and_matching_source():
    topology = single_hole()
    before = deepcopy(topology)
    source = lambda _: (["RU_A"], sh.STRtree([LAND]))
    review = ReviewedFootprint(GAP, frozenset({"RU_A"}), None)
    assert run(topology, reviewed=[("RU", *SEED[1:])], sources=source)["status"] == "unverified_boundary"
    assert run(topology, reviewed=[review], sources=source, water=[GAP])["status"] == "protected_surface"
    assert topology == before
    assert run(topology, reviewed=[review], sources=source)["status"] == "repaired"
    row, = topology["objects"]["political"]["geometries"]
    assert decode_political(topology, row)[0].equals(LAND)
    assert run(topology, reviewed=[review], sources=source)["status"] == "already_covered"


@pytest.mark.parametrize("geometry,contacts,owner,status", [
    (sh.box(0.2, 0.5, 3.799, 0.505), {"RU_A"}, None, "changed_footprint"),
    (GAP, {"RU_B"}, None, "changed_contacts"),
    (GAP, {"RU_A"}, "SOV", "changed_contacts"),
])
def test_prior_approval_is_not_reused_after_geometry_or_identity_drift(geometry, contacts, owner, status):
    topology = single_hole()
    before = deepcopy(topology)
    review = ReviewedFootprint(geometry, frozenset(contacts), owner)
    assert run(topology, reviewed=[review])["status"] == status
    assert topology == before


def test_historical_split_requires_matching_lineage_and_full_district_coverage(monkeypatch):
    child = "RU_A__RCW_Province_North"
    review = ReviewedFootprint(GAP, frozenset({child}), "SOV", "Province/North")
    topology = single_hole(child)
    hierarchy = {"feature_splits": {}}
    def apply():
        return repair(topology, hierarchy, [LAND], [], {"owners": {child: "SOV"}},
                      reviewed=[review], sources=lambda _: (["RU_A"], sh.STRtree([LAND])))[0]

    with pytest.raises(ValueError, match="Undocumented"):
        apply()
    hierarchy["feature_splits"]["RU_A"] = [child]
    unit = {"properties": {"unit_key": "Province/North"}, "geometry": sh.geometry.mapping(sh.box(0, 0, 3, 1))}
    monkeypatch.setattr("tools.repair_inland_political_seams.read_json_source", lambda _: {"features": [unit]})
    with pytest.raises(ValueError, match="Outside historical district"):
        apply()
    unit["geometry"] = sh.geometry.mapping(LAND)
    assert apply()["status"] == "repaired"
