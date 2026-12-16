from copy import deepcopy

import pytest
import shapely as sh

from map_builder.regional_geometry import _encode_exact_coverage
from tools.fill_political_coverage_gaps import arc_refs, decode_political
from tools.repair_inland_political_seams import (
    RegionalFootprint, ReviewedFootprint, chad_footprint, original_parcels, partition, repair, repair_base,
    verify_dry_pixels, verify_regional_review,
)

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


@pytest.mark.parametrize("code", ["TD", "AFA"])
def test_chad_corridor_preserves_source_border_in_both_scenario_geographies(code):
    # Quantized runtime vertices before the repair. A small portion of this
    # gap lies on the other side of the source border with Niger.
    gap = sh.Polygon([
        (16.669966699667015, 16.341071127711274), (17.849417568433804, 15.786200895308346),
        (17.843578435784366, 15.792546206462063), (15.46755467554675, 16.90521859418594),
    ])
    ids, tree = original_parcels(code)
    covered, excluded = chad_footprint(gap, tree)
    assert ids and all(fid.startswith("TD_ADM1_TCD-") for fid in ids)
    assert 4.4 < excluded < 4.6
    assert covered.difference(sh.union_all(tree.geometries)).area < 1e-12
    assert not covered.covers(sh.Point(15.46755467554675, 16.90521859418594))
    with pytest.raises(ValueError, match="Unexpected Chad/Niger"):
        chad_footprint(gap, sh.STRtree([sh.box(15.8, 15, 18, 18)]))


def test_base_repair_uses_base_country_ids_and_protects_nonpolitical_arcs(monkeypatch):
    monkeypatch.setattr("tools.repair_inland_political_seams.REVIEWED", [SEED])
    topology, original = example()
    shoreline = deepcopy(topology["objects"]["political"]["geometries"][2])
    topology["objects"]["water_regions"] = deepcopy(shoreline)
    topology["objects"]["political"]["geometries"][1]["properties"]["id"] = "east"
    source = (["west", "east"], sh.STRtree(original[:2]))
    with pytest.raises(ValueError, match="protected_surface"):
        repair_base(topology, [LAND], [GAP], sources=lambda _: source)
    assert repair_base(topology, [LAND], [], sources=lambda _: source)[0]["status"] == "repaired"
    assert topology["objects"]["water_regions"] == shoreline
    assert decode_political(topology, shoreline)[0].equals(original[2])
    after = deepcopy(topology)
    assert repair_base(topology, [LAND], [], sources=lambda _: source)[0]["status"] == "already_covered"
    assert topology == after


def test_regional_enclosure_requires_every_historical_owner_and_no_mask():
    rules = {"provinces": {"A": "SOV"}, "districts": {}, "masks": [], "excluded_districts": []}
    props = {"districts": ["A/West", "A/East"], "owner": "SOV"}
    districts = {"A/West": sh.box(0, 0, 2, 1), "A/East": sh.box(2, 0, 4, 1)}
    verify_regional_review(GAP, props, districts, rules)
    with pytest.raises(ValueError, match="outside"):
        verify_regional_review(GAP, {**props, "districts": ["A/West"]}, districts, rules)
    with pytest.raises(ValueError, match="ownership"):
        verify_regional_review(GAP, props, districts, {**rules, "districts": {"A/East": "OTHER"}})
    for mask in ({"points": [[1, 0.501]]}, {"polygon": [list(LAND.exterior.coords)]}):
        with pytest.raises(ValueError, match="historical mask"):
            verify_regional_review(GAP, props, districts, {**rules, "masks": [{"id": "test", **mask}]})


def test_regional_review_allows_exact_wider_hole_but_preserves_water_and_identity_checks():
    gap = sh.box(0.5, 0.1, 2.5, 0.9)
    topology = _encode_exact_coverage(["UA_A"], [LAND.difference(gap)])
    topology["objects"]["political"]["geometries"][0]["properties"]["cntr_code"] = "UA"
    review = RegionalFootprint(gap, frozenset({"UA_A"}), "ROM", country="UA")
    opts = dict(reviewed=[review], sources=lambda _: (["UA_A"], sh.STRtree([LAND])))
    assignments = {"owners": {"UA_A": "ROM"}}
    assert run(topology, **opts, assignments=assignments, water=[GAP])["status"] == "protected_surface"
    assert run(topology, **opts)["status"] == "changed_contacts"
    assert run(topology, **opts, assignments=assignments)["status"] == "repaired"


def test_pixel_screen_requires_both_tiles_and_rejects_intermittent_or_unclassified_water(tmp_path):
    import numpy as np
    import rasterio

    gap = sh.box(0.7, 0.1, 1.3, 0.4)

    def tile(x, value):
        with rasterio.open(tmp_path / f"{x}.tif", "w", driver="GTiff", width=1, height=1, count=1,
                           dtype="uint8", crs="EPSG:4326",
                           transform=rasterio.transform.from_origin(x, 1, 1, 1)) as dataset:
            dataset.write(np.array([[value]], dtype=np.uint8), 1)

    tile(0, 0)
    tile(1, 0)
    counts = {"0.tif": 1, "1.tif": 1}
    verify_dry_pixels(gap, counts, tmp_path)
    with pytest.raises(ValueError, match="Incomplete"):
        verify_dry_pixels(gap, {"0.tif": 1}, tmp_path)
    for value in (1, 100, 255):
        tile(1, value)
        with pytest.raises(ValueError, match="Water"):
            verify_dry_pixels(gap, counts, tmp_path)
