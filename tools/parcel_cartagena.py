"""Build a reviewed coastal Bolívar subdivision using DANE municipality boundaries."""
from __future__ import annotations

import json
from pathlib import Path

import shapely
from shapely.geometry import Point, mapping, shape

ROOT = Path(__file__).resolve().parents[1]
RULE_PATH = ROOT / "data/scenario-rules/parcel_cartagena.json"
PARENT = "CO_ADM1_COL-1413"
SCENARIOS = ("blank_base", "modern_world", "hoi4_1936", "hoi4_1939", "tno_1962")
CARTAGENA_CODES = frozenset({"13001", "13838"})  # Cartagena de Indias and Turbana
SIMPLIFICATION_DEGREES = 0.003
CARTAGENA_VP = (-75.49328, 10.39817)
TURBANA_ANCHOR = (-75.4775767649781, 10.20368976017058)
MAGANGUE_CITY = (-74.75467, 9.24202)
REMAINDER_CITIES = {
    "Magangué": MAGANGUE_CITY,
    "El Carmen de Bolívar": (-75.12023, 9.7174),
    "Turbaco": (-75.41137, 10.32944),
    "Arjona": (-75.34389, 10.25444),
    "Mompós": (-74.42667, 9.24194),
}


def load_cartagena_rules(path=RULE_PATH):
    """Return the frozen entries accepted by refine_world_parcels.refine."""
    return json.loads(Path(path).read_text(encoding="utf-8"))["entries"]


def build_cartagena_entry(municipalities):
    """Dissolve the matched 46 DANE/geoBoundaries municipalities of Bolívar.

    The contiguous Cartagena–Turbana coastal area represents the independently
    named TNO Cartagena city province. The remaining municipalities stay in
    Bolívar. Both masks supply a shared seam; scenario shorelines and existing
    detached components remain authoritative in the downstream partitioner.
    """
    by_code = {}
    for feature in municipalities["features"]:
        code = feature["properties"]["divipola_code"]
        if code in by_code or not code.startswith("13"):
            raise ValueError(f"Unexpected or duplicate Bolívar municipality {code}")
        geometry = shape(feature["geometry"])
        if geometry.is_empty or not geometry.is_valid:
            raise ValueError(f"Invalid Bolívar municipality {code}")
        by_code[code] = geometry

    if len(by_code) != 46 or not CARTAGENA_CODES <= by_code.keys():
        raise ValueError("Expected all 46 Bolívar municipalities including Cartagena and Turbana")
    if by_code["13001"].boundary.intersection(by_code["13838"].boundary).length <= 0:
        raise ValueError("Cartagena and Turbana must share an actual administrative seam")
    if not shapely.coverage_is_valid(list(by_code.values())):
        raise ValueError("Bolívar requires matching municipal boundaries")

    coastal = shapely.coverage_union_all([by_code[code] for code in sorted(CARTAGENA_CODES)])
    rest = shapely.coverage_union_all([
        by_code[code] for code in sorted(by_code.keys() - CARTAGENA_CODES)
    ])
    coastal, rest = shapely.coverage_simplify([coastal, rest], SIMPLIFICATION_DEGREES)
    if not shapely.coverage_is_valid([coastal, rest]):
        raise ValueError("Bolívar masks no longer share an exact seam")
    coastal_main = max(shapely.get_parts(coastal), key=lambda part: part.area)
    if (not coastal_main.covers(Point(CARTAGENA_VP))
            or not coastal_main.covers(Point(TURBANA_ANCHOR))
            or rest.geom_type != "Polygon"
            or any(not rest.covers(Point(point)) for point in REMAINDER_CITIES.values())):
        raise ValueError("The two continuous Bolívar regions must retain their reviewed cities")

    return {
        "parent": PARENT,
        "maps": list(SCENARIOS),
        "source": "DANE 2020 municipalities via geoBoundaries COL-ADM2-7082276",
        "regions": [
            {
                "suffix": "CARTAGENA",
                "en": "Cartagena",
                "zh": "卡塔赫纳",
                "units": sorted(CARTAGENA_CODES),
                "anchor": list(CARTAGENA_VP),
                "geometry": mapping(coastal),
            },
            {
                "suffix": "BOLIVAR_REST",
                "en": "Bolívar · Remainder",
                "zh": "玻利瓦尔其余地区",
                "units": sorted(by_code.keys() - CARTAGENA_CODES),
                "anchor": list(MAGANGUE_CITY),
                "geometry": mapping(rest),
            },
        ],
    }
