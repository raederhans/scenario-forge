"""Restore the Pearl River Delta's reviewed Hong Kong and Macao land parcels."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path

import shapely as sh
from shapely.geometry import GeometryCollection, mapping, shape

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage, _offset_arcs
from tools.fill_political_coverage_gaps import area_km2, decode_political, polygons
from tools.recover_shell_islands import remap_rows
from tools.restore_parcel_islands import polygonal

ROOT = Path(__file__).resolve().parents[1]
RULE_PATH = ROOT / "data/scenario-rules/pearl_delta_coast.geojson"
HK_FALLBACK = "CN_CITY_17275852B66204891178522"
MACAO = "MO_ADMIN0_PASSTHROUGH"
ZHUHAI = "CN_CITY_17275852B21842931785294"
MACAO_MISREGISTERED = "CN_CITY_17275852B34966799109471"
SHENZHEN = "CN_CITY_17275852B31711539663260"
TOLERANCE = 1e-11
SCOPES = frozenset({"full", "base", "blank_base", "modern_world", "hoi4_1936", "hoi4_1939", "tno_1962"})


def load_pearl_delta_rules(path=RULE_PATH):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def has_area(geometry):
    return not geometry.is_empty and geometry.area > TOLERANCE


def union(parts):
    return polygonal(sh.union_all(list(parts)))


def same(a, b):
    return a.equals(b) or a.symmetric_difference(b).area <= TOLERANCE


def rights_for(registry, fid):
    return {key: registry.get(key, {}).get(fid) for key in ("owners", "controllers", "cores")}


def source_domains(rules):
    admin = {}
    supplemental = []
    physical = None
    for feature in rules["features"]:
        prop, geom = feature["properties"], shape(feature["geometry"])
        if geom.is_empty or not geom.is_valid:
            raise ValueError(f"Invalid Pearl River Delta evidence {prop['id']}")
        if prop["role"] == "physical_land_reference":
            physical = geom
        elif prop["role"] == "administrative_land":
            admin[prop["id"]] = geom
        elif prop["role"] == "reviewed_offshore_land":
            supplemental.append((prop, geom))
    if physical is None:
        raise ValueError("Missing Pearl River Delta physical land reference")
    for prop, geom in supplemental:
        if prop.get("enabled") and not prop.get("included_in_administrative_land"):
            host = prop["target_id"]
            admin[host] = union([admin[host], geom])
    if any(has_area(geom.difference(physical)) for geom in admin.values()):
        raise ValueError("Pearl River Delta assignment extends beyond the physical land source")
    for i, (fid, geom) in enumerate(admin.items()):
        if any(has_area(geom.intersection(other)) for other in list(admin.values())[:i]):
            raise ValueError(f"Overlapping reviewed Pearl River Delta source territories: {fid}")
    return admin, supplemental, physical


def install_encoded_rows(topology, rows, encoded, expected, scope):
    offset = len(topology["arcs"])
    topology["arcs"].extend(encoded["arcs"])
    for item in encoded["objects"]["political"]["geometries"]:
        fid = item["properties"]["id"]
        target = rows[fid]
        target["type"] = item["type"]
        target["arcs"] = _offset_arcs(item["arcs"], offset)
        if not same(_decode_geometry(topology, target), expected[fid]):
            raise ValueError(f"Failed to encode Pearl River Delta geometry {scope}/{fid}")


def repair_pearl_delta_coast(topology, scope, registry=None, *, rules=None):
    """Use fixed administrative and land sources, returning topology and diagnostics.

    The Hong Kong fallback intentionally coincides with the fine leaf union. The
    runtime already hides this fallback whenever the fine leaves are available.
    All active leaves and foreign rights retain their existing IDs. A former
    anonymous Macao polygon has no independent land and is explicitly retired.
    """
    if scope not in SCOPES:
        return topology, {"scope": scope, "changed_ids": [], "redirects": {},
                          "added_physical_land": mapping(GeometryCollection())}
    if topology.get("transform"):
        raise ValueError("Pearl River Delta repair expects absolute coordinates")
    registry = {} if registry is None else registry
    rules = load_pearl_delta_rules() if rules is None else rules
    admin, supplemental, physical = source_domains(rules)
    rows = {row["properties"]["id"]: row for row in topology["objects"]["political"]["geometries"]}
    required = set(admin) | {HK_FALLBACK, MACAO, ZHUHAI, SHENZHEN}
    missing = required - rows.keys()
    if missing:
        raise ValueError(f"Missing reviewed Pearl River Delta IDs in {scope}: {sorted(missing)}")
    # Decode robustly, since older runtime polygons can have collapsed rings.
    original = {fid: decode_political(topology, row)[0] for fid, row in rows.items()}
    hk_ids = tuple(fid for fid in rows if fid in admin and fid != MACAO)
    hk_land = union(admin[fid] for fid in hk_ids)
    mo_land = admin[MACAO]
    reviewed = union([hk_land, mo_land])
    old_hk = union(polygonal(original[fid]) for fid in [*hk_ids, HK_FALLBACK])
    old_mo = polygonal(original[MACAO])
    changes = dict(admin)
    changes[HK_FALLBACK] = hk_land

    retired = {}
    retired_area = {}
    for fid, raw in original.items():
        if fid in changes or raw.is_empty or not raw.intersects(reviewed):
            continue
        geom = polygonal(raw)
        overlap = polygonal(geom.intersection(reviewed))
        if not has_area(overlap):
            continue
        if not fid.startswith("CN_"):
            raise ValueError(f"Unexpected overlapping political territory in {scope}: {fid}")
        remainder = polygonal(geom.difference(reviewed))
        if fid == MACAO_MISREGISTERED:
            surviving = polygonal(remainder.intersection(physical))
            if has_area(surviving):
                raise ValueError(f"Anonymous Macao leaf has another physical land component in {scope}")
            retired[fid] = MACAO
            retired_area[fid] = {"source_land_km2": area_km2(overlap), "unphysical_remainder_km2": area_km2(remainder),
                                 "old_rights": rights_for(registry, fid)}
        elif not has_area(remainder):
            raise ValueError(f"Review required before retiring {scope}/{fid}")
        else:
            changes[fid] = remainder

    excluded = set(admin) | {HK_FALLBACK, MACAO_MISREGISTERED}
    existing_mainland = union(polygonal(changes.get(fid, g)) for fid, g in original.items()
                             if fid not in excluded and g.intersects(physical))
    # The erroneous old Macao polygon lies inland in Zhuhai. Fill only physical
    # land formerly occupied by that ID and not already covered by another parcel.
    former_mo = polygonal(old_mo.intersection(physical).difference(reviewed))
    to_zhuhai = polygonal(former_mo.difference(existing_mainland))
    if has_area(to_zhuhai):
        changes[ZHUHAI] = union([changes.get(ZHUHAI, polygonal(original[ZHUHAI])), to_zhuhai])
    withheld = union(geom for prop, geom in supplemental if not prop.get("enabled"))
    former_hk = polygonal(old_hk.intersection(physical).difference(reviewed))
    remaining = polygonal(former_hk.difference(existing_mainland).difference(to_zhuhai)).difference(withheld)
    shenzhen = polygonal(changes.get(SHENZHEN, original[SHENZHEN]))
    to_shenzhen, unresolved = [], []
    for component in polygons(polygonal(remaining)):
        if not has_area(component):
            continue
        # The only non-Hong-Kong mainland remnants are on the surveyed northern
        # Hong Kong–Shenzhen boundary where the existing Shenzhen face touches.
        if shenzhen.distance(component) <= 1e-6:
            to_shenzhen.append(component)
        else:
            unresolved.append(component)
    unresolved_land = union(unresolved)
    if has_area(unresolved_land):
        raise ValueError(f"Unassigned physical Pearl River Delta remainder in {scope}: {area_km2(unresolved_land):.5f} km2")
    if to_shenzhen:
        changes[SHENZHEN] = union([shenzhen, *to_shenzhen])

    # Nothing except the deliberate fallback may overlap a fine HK/MO face.
    for fid, candidate in changes.items():
        if fid not in admin and fid != HK_FALLBACK and has_area(candidate.intersection(reviewed)):
            raise ValueError(f"Unresolved Pearl River Delta overlap {scope}/{fid}")
        if candidate.is_empty or not candidate.is_valid:
            raise ValueError(f"Invalid revised territories {scope}/{fid}")
    changes = {fid: g for fid, g in changes.items() if not same(polygonal(original[fid]), g)}
    physical_land = union([reviewed, to_zhuhai, *to_shenzhen])
    previously_claimed = union(polygonal(raw) for raw in original.values() if raw.intersects(physical_land))
    physical_increment = polygonal(physical_land.difference(previously_claimed))

    report = {
        "scope": scope, "changed_ids": list(changes), "redirects": retired,
        "retired": retired_area, "new_ids": [],
        "rights_preserved": {fid: rights_for(registry, fid) for fid in sorted(set(changes) - retired.keys())},
        "hk_source_land_km2": area_km2(hk_land), "macao_source_land_km2": area_km2(mo_land),
        "macao_returned_to_zhuhai_km2": area_km2(to_zhuhai),
        "mainland_returned_to_shenzhen_km2": area_km2(union(to_shenzhen)),
        "offshore_reviews": [{
            **prop, "target_rights": rights_for(registry, prop["target_id"]),
            "old_fallback_rights": rights_for(registry, HK_FALLBACK),
        } for prop, _ in supplemental],
        "withheld_physical_land_km2": area_km2(withheld),
        "added_physical_land": mapping(physical_increment),
        "reviewed_physical_footprint": mapping(physical_land),
    }
    if not changes and not retired:
        return topology, report

    result = deepcopy(topology)
    output_rows = {row["properties"]["id"]: row for row in result["objects"]["political"]["geometries"]}
    encoded = _encode_exact_coverage(list(changes), list(changes.values()))
    install_encoded_rows(result, output_rows, encoded, changes, scope)
    live_faces = [polygonal(decode_political(result, output_rows[fid])[0]) for fid in hk_ids]
    live_union = union(live_faces)
    fallback = polygonal(decode_political(result, output_rows[HK_FALLBACK])[0])
    fallback_difference = live_union.symmetric_difference(fallback)
    if has_area(fallback_difference):
        raise ValueError(f"Hong Kong fallback disagrees with the live district union in {scope}")
    report["fallback_union_difference_km2"] = area_km2(fallback_difference)
    if hasattr(sh, "coverage_is_valid"):
        if not sh.coverage_is_valid(live_faces):
            raise ValueError(f"Invalid shared Hong Kong district boundaries in {scope}")
        report["district_coverage_valid"] = True
    remap_rows(result, retired, [], changes)
    return result, report
