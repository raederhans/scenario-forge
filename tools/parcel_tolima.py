"""Build and replay a reviewed Tolima subdivision using Colombian municipality boundaries."""
from __future__ import annotations

import json
from pathlib import Path

import shapely
from shapely.geometry import Point, mapping, shape

ROOT = Path(__file__).resolve().parents[1]
RULE_PATH = ROOT / "data/scenario-rules/parcel_tolima.json"
PARENT = "CO_ADM1_COL-1402"
SCENARIOS = ("blank_base", "modern_world", "hoi4_1936", "hoi4_1939", "tno_1962")
IBAGUE_CODES = frozenset({
    "73001",  # Ibagué
    "73124",  # Cajamarca
    "73168",  # Chaparral
    "73555",  # Planadas
    "73616",  # Rioblanco
    "73622",  # Roncesvalles
    "73624",  # Rovira
    "73675",  # San Antonio
})
SIMPLIFICATION_DEGREES = 0.003
IBAGUE_VP = (-75.20289, 4.43573)
LIBANO_VP = (-75.06232, 4.9218)
GUAMO_VP = (-74.9701, 4.03078)


def load_tolima_rules(path=RULE_PATH):
    """Return independent entries compatible with refine_world_parcels.refine."""
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    return payload["entries"]


def build_tolima_entry(municipalities):
    """Dissolve the 47 reviewed DANE municipalities into two real geographic regions.

    The input is the matched DANE/geoBoundaries ADM2 collection for department
    73. DANE DIVIPOLA codes identify municipalities unambiguously, while the
    geometry is taken from the frozen geoBoundaries DANE source snapshot.
    Internal boundaries are simplified as one coverage so both siblings keep
    the same seam. The downstream partitioner retains the existing political
    parcel exterior in each scenario.
    """
    by_code = {}
    for feature in municipalities["features"]:
        code = feature["properties"]["divipola_code"]
        if code in by_code or not code.startswith("73"):
            raise ValueError(f"Unexpected or duplicate Tolima municipality {code}")
        geometry = shape(feature["geometry"])
        if geometry.is_empty or not geometry.is_valid:
            raise ValueError(f"Invalid Tolima municipality {code}")
        by_code[code] = geometry

    if len(by_code) != 47 or not IBAGUE_CODES <= by_code.keys():
        raise ValueError("Expected all 47 Tolima municipalities and all eight Ibagué members")
    if not shapely.coverage_is_valid(list(by_code.values())):
        raise ValueError("The two Tolima source regions require matching municipal boundaries")

    west = shapely.coverage_union_all([by_code[code] for code in sorted(IBAGUE_CODES)])
    east = shapely.coverage_union_all([
        by_code[code] for code in sorted(by_code.keys() - IBAGUE_CODES)
    ])
    if west.geom_type != "Polygon":
        raise ValueError("The Ibagué administrative region must be contiguous")
    west, east = shapely.coverage_simplify([west, east], SIMPLIFICATION_DEGREES)
    if not shapely.coverage_is_valid([west, east]):
        raise ValueError("Tolima masks no longer share an exact coverage seam")

    regions = [
        {
            "suffix": "IBAGUE",
            "en": "Ibagué",
            "zh": "伊瓦格",
            "units": sorted(IBAGUE_CODES),
            "anchor": list(IBAGUE_VP),
            "geometry": mapping(west),
        },
        {
            "suffix": "TOLIMA_REST",
            "en": "Tolima · Remainder",
            "zh": "托利马其余地区",
            "units": sorted(by_code.keys() - IBAGUE_CODES),
            "anchor": list(LIBANO_VP),
            "geometry": mapping(east),
        },
    ]
    if (not west.covers(Point(IBAGUE_VP))
            or not east.covers(Point(LIBANO_VP))
            or not east.covers(Point(GUAMO_VP))):
        raise ValueError("A reviewed Tolima victory point changed source region")

    return {
        "parent": PARENT,
        "maps": list(SCENARIOS),
        "source": "DANE 2020 municipalities via geoBoundaries COL-ADM2-7082276",
        "regions": regions,
    }
