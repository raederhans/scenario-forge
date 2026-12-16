from copy import deepcopy

import pytest
from shapely import STRtree
from shapely.geometry import Point, Polygon, box

from map_builder.regional_geometry import _encode_exact_coverage
from tools.audit_political_seams import (
    CONTACT_TOLERANCE_DEGREES, adjoining_parcels, audit_topology, geographic_area,
)


def topology_for(*entries):
    ids, countries, geometries = zip(*entries)
    topology = _encode_exact_coverage(ids, geometries)
    for row, country in zip(topology["objects"]["political"]["geometries"], countries):
        row["properties"]["cntr_code"] = country
    return topology


PARCELS = (
    ("west", "US", box(0, 0, 2, 2)),
    ("east", "US", box(2, 0, 4, 2)),
)
GAP = box(0.5, 0.5, 3.5, 0.505)
LAND = [box(0, 0, 4, 2)]
OWNERS = {"west": "USA", "east": "USA"}


def audit_corridor(**kwargs):
    topology = topology_for(*((fid, country, polygon.difference(GAP)) for fid, country, polygon in PARCELS))
    original = deepcopy(topology)
    options = {"land": LAND, "water": [], "owners": OWNERS, **kwargs}
    report = audit_topology(topology, **options)
    assert topology == original
    return report


def test_long_dry_corridor_is_detected_and_measured_in_metres():
    report = audit_corridor(countries={"US"})
    assert report["counts"] == {"narrow_dry_candidate": 1}
    [gap] = report["gaps"]
    assert gap["bounds"] == list(GAP.bounds)
    assert GAP.contains(Point(gap["point"]))
    assert gap["area_km2"] > 100
    assert gap["maximum_width_m"] == pytest.approx(553, abs=1)
    assert gap["aspect_ratio"] > 500
    assert gap["dry_land_fraction"] == pytest.approx(1)
    assert gap["boundary_contact_fraction"] == pytest.approx(1)
    assert {contact["feature_id"] for contact in gap["contacts"]} == {"west", "east"}
    assert {contact["owner"] for contact in gap["contacts"]} == {"USA"}


@pytest.mark.parametrize(("overrides", "expected"), [
    ({"water": [GAP]}, "water"),
    ({"water": [box(2, 0, 4, 2)]}, "mixed_land_water"),
    ({"land": [box(2, 0, 4, 2)]}, "insufficient_land_evidence"),
    ({"controllers": {"east": "OTHER"}}, "mixed_jurisdiction"),
    ({"cores": {"east": ["OTHER"]}}, "mixed_jurisdiction"),
    ({"owners": {"west": "USA"}}, "mixed_jurisdiction"),
])
def test_audit_distinguishes_water_land_and_jurisdiction(overrides, expected):
    [gap] = audit_corridor(**overrides)["gaps"]
    assert gap["status"] == expected
    if expected == "mixed_land_water":
        assert gap["water_fraction"] == pytest.approx(0.5)
        assert gap["dry_land_km2"] == pytest.approx(gap["area_km2"] / 2)


def test_geographic_filter_uses_all_bordering_parcels_even_when_owners_agree():
    topology = topology_for(("west", "US", PARCELS[0][2].difference(GAP)),
                            ("east", "CA", PARCELS[1][2].difference(GAP)))
    report = audit_topology(topology, land=LAND, water=[], owners=OWNERS, countries={"CA"})
    assert report["counts"] == {"mixed_jurisdiction": 1}
    assert report["scanned_gap_count"] == 1
    assert report["reported_gap_count"] == 1
    report = audit_topology(topology, land=LAND, water=[], owners=OWNERS, countries={"RU"})
    assert report["scanned_gap_count"] == 1
    assert report["reported_gap_count"] == 0


def test_enclosed_island_coverage_is_subtracted_and_its_hole_is_reported_once():
    outer = box(0, 0, 2, 2)
    channel = box(0.4, 0.4, 1.6, 1.6)
    isle = box(0.6, 0.6, 1.4, 1.4)
    inner_hole = box(0.8, 0.8, 1, 1)
    topology = topology_for(("outer", "RU", outer.difference(channel)),
                            ("island", "RU", isle.difference(inner_hole)))
    report = audit_topology(topology, land=[outer], water=[])
    assert [gap["bounds"] for gap in report["gaps"]] == [list(channel.bounds), list(inner_hole.bounds)]
    [outer_gap, inner_gap] = report["gaps"]
    assert {contact["feature_id"] for contact in outer_gap["contacts"]} == {"outer", "island"}
    assert [contact["feature_id"] for contact in inner_gap["contacts"]] == ["island"]
    assert outer_gap["area_km2"] < 12_000


def test_contact_tolerance_recovers_near_collinear_border_without_counting_corners():
    offset = CONTACT_TOLERANCE_DEGREES / 2
    gap = box(0, 0, 1, 1)
    features = [
        (box(-1, 0, -offset, 1), {"feature_id": "border"}),
        (box(1, 1, 2, 2), {"feature_id": "corner"}),
    ]
    contacts, coverage = adjoining_parcels(gap, features, STRtree([geometry for geometry, _ in features]))
    assert [contact["feature_id"] for contact in contacts] == ["border"]
    assert contacts[0]["boundary_contact_m"] > 100_000
    assert coverage == pytest.approx(0.25, abs=0.005)


def test_area_keeps_long_thin_face_with_nearly_coincident_tail():
    # Actual difference along the Colorado / Wyoming boundary. Densifying
    # the polygon as a surface can retain only a 90 m² sliver on GEOS.
    gap = Polygon([
        (-108.0216733791308, 40.99976607697701), (-106.36158838843336, 41.00037617402745),
        (-106.321165, 40.999123), (-106.29073082103518, 40.99871492722814),
        (-106.19206192061921, 40.998655008550074), (-109.05049050490504, 41.00039084690847),
    ])
    assert gap.is_valid
    assert geographic_area(gap) == pytest.approx(12.984, abs=0.001)
