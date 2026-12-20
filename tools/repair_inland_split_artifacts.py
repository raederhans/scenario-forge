"""Correct source-reviewed distant components in historical border splits.

A clipped administrative mask can carry remote mainland scraps or islands
into a historic leaf. Transfer only the complete, identified components
back to their sibling, preserving the existing physical land footprint.
"""
from __future__ import annotations

from copy import deepcopy
from pathlib import Path

import shapely as sh
from shapely.geometry import shape
from shapely.ops import nearest_points

from map_builder.json_source import read_json_source
from tools.cartographic_geometry import PoliticalCanvas, validate_partition
from tools.fill_political_coverage_gaps import (
    AREA_TOLERANCE, GEOD, area_km2, boundary_length, decode_political,
)
from tools.apply_political_feature_merges import feature_id

RULE_DIR = Path(__file__).resolve().parents[1] / "data" / "scenario-rules"
RULE_PATH = RULE_DIR / "inland_split_artifacts.json"


def blank_retained_sites():
    """Historical split fragments that neutral-map cleanup must preserve."""
    entries = read_json_source(RULE_PATH)["blank_retained_sites"]
    return tuple(tuple(entry["anchor"]) for entry in entries)


def _remote_source(rule):
    collection = read_json_source(RULE_DIR / rule["source"])
    matches = [shape(f["geometry"]) for f in collection["features"]
               if f["properties"].get("unit") == rule["source_unit"]]
    if len(matches) != 1:
        raise ValueError(f"Missing unique source mask: {rule['id']}")
    mask = matches[0]
    parts = list(sh.get_parts(mask))
    main = max(parts, key=area_km2)
    bounds = sh.box(*rule["remote_source_bounds"])
    remote = [p for p in parts if not p.equals(main) and bounds.covers(p)]
    if (len(remote) != rule["max_source_parts"]
            or sum(map(area_km2, remote)) > rule["max_source_km2"]
            or len(parts) != len(remote) + 1):
        raise ValueError(f"Reviewed source mask changed: {rule['id']}")
    return sh.union_all(remote)


def _separation_km(part, main):
    a, b = nearest_points(part, main)
    return abs(GEOD.inv(a.x, a.y, b.x, b.y)[2]) / 1000


def _plan_transfer(rule, source, target, remote):
    parts = sorted(sh.get_parts(source), key=area_km2, reverse=True)
    main = parts[0]
    if main.intersection(remote).area > AREA_TOLERANCE:
        raise ValueError(f"Reviewed source artifact touches donor mainland: {rule['id']}")
    moved = []
    for part in parts[1:]:
        overlap = part.intersection(remote).area
        if overlap <= AREA_TOLERANCE:
            continue
        if overlap < .99 * part.area or _separation_km(part, main) < rule["min_separation_km"]:
            raise ValueError(f"Unreviewed component overlaps historical source outlier: {rule['id']}")
        moved.append(part)
    return _finalize_transfer(rule, source, target, moved)


def _retained_border_land(topology, rows, scope, target):
    """A reviewed duplicate may survive only on the neighbouring parcel."""
    if scope != "blank_base":
        return []
    masks = read_json_source(RULE_DIR / "belarus_border_overlaps.geojson")
    kept = []
    for feature in masks["features"]:
        for case in feature["properties"]["cases"]:
            if case["scope"] == scope and case["loser"] == target and case["winner"] in rows:
                winner = decode_political(topology, rows[case["winner"]])[0]
                mask = shape(feature["geometry"])
                if mask.difference(winner).area <= AREA_TOLERANCE:
                    kept.append(mask.intersection(winner))
    return kept


def _plan_reviewed_transfer(rule, source, target, *, protected=None, retained=()):
    """Select precise fragments whose historical attribution was independently checked."""
    parts = sorted(sh.get_parts(source), key=area_km2, reverse=True)
    main = parts[0]
    moved = []
    for item in rule["reviewed_components"]:
        point = sh.Point(item["anchor"])
        matches = [p for p in parts if p.covers(point)]
        if not matches:
            if target.covers(point) or any(land.covers(point) for land in retained):
                continue
            raise ValueError(f"Reviewed fragment point is missing: {rule['id']} / {item['anchor']}")
        if len(matches) != 1 or target.covers(point):
            raise ValueError(f"Reviewed fragment point has ambiguous attribution: {rule['id']}")
        part = matches[0]
        if (part.equals(main)
                or max(abs(a - b) for a, b in zip(part.bounds, item["bounds"])) > 1e-7
                or abs(area_km2(part) - item["km2"]) > max(1e-7, item["km2"] * 1e-6)
                or _separation_km(part, main) < rule["min_separation_km"]):
            raise ValueError(f"Reviewed fragment geometry changed: {rule['id']} / {item['anchor']}")
        if protected is not None and len(protected.query(part, predicate="intersects")):
            raise ValueError(f"Reviewed fragment contains a protected site: {rule['id']}")
        shared_km = boundary_length(part.boundary.intersection(target.boundary)) / 1000
        if shared_km < .1 * item["contact_km"] or shared_km < 1e-5:
            raise ValueError(f"Reviewed fragment lacks historical sibling contact: {rule['id']}")
        if any(part.equals(p) for p in moved):
            raise ValueError(f"Duplicate reviewed historical fragment: {rule['id']}")
        moved.append(part)
    return _finalize_transfer(rule, source, target, moved)


def _finalize_transfer(rule, source, target, moved):
    if not moved:
        return None
    area = sum(map(area_km2, moved))
    if len(moved) > rule["max_transfer_parts"] or area > rule["max_transfer_km2"]:
        raise ValueError(f"Reviewed transfer exceeds component budget: {rule['id']}")
    region = sh.union_all(moved)
    if target.intersection(region).area > AREA_TOLERANCE:
        raise ValueError(f"Historical sibling already overlaps transferred land: {rule['id']}")
    result = (source.difference(region), target.union(region))
    validate_partition((source, target), result)
    return result, moved


def _verify_rights(registry, rule, scope):
    expected = rule["scopes"][scope]
    if expected is None:
        return
    owners = registry.get("owners", {})
    controllers = registry.get("controllers", {})
    cores = registry.get("cores", {})
    for fid, owner in zip((rule["from"], rule["to"]), expected):
        if (owners.get(fid) != owner or controllers.get(fid, owner) != owner
                or set(cores.get(fid, ())) != {owner}):
            raise ValueError(f"Reviewed political attribution changed: {fid} / {scope}")


def _verify_matching_groups(rule, groups):
    source, target = rule["from"], rule["to"]
    if (len(groups) < 3 or not groups[1].get(source) or not groups[2].get(source)
            or any(table.get(source) != table.get(target) for table in groups)):
        raise ValueError(f"Reviewed HGO geographic or strategic group changed: {rule['id']}")


def repair_inland_split_artifacts(topology, scope, registry, *, rules=None, groups=None, sites=None):
    """Return a new topology for reviewed edits and an idempotent report.

    The selected fragments have specific documented historical and geographic
    evidence. No generic distance/area heuristic changes opening ownership.
    """
    report = {"scope": scope, "changed_ids": [], "repairs": []}
    if rules is None:
        rules = read_json_source(RULE_PATH)["entries"]
    rules = [r for r in rules if scope in r["scopes"]]
    if not rules:
        return topology, report
    guarded = any(rule.get("require_matching_groups") for rule in rules)
    if guarded:
        # These same-rights HGO cuts must stay inside their geographic and
        # strategic state groups even after a later source attribution review.
        if groups is None:
            from tools.repair_parcel_fragments import load_groups
            groups = load_groups(scope)
        if sites is None:
            from tools.apply_european_river_transfers import point_rows
            sites = point_rows(RULE_DIR.parent, RULE_DIR.parent / "scenarios" / scope)
        protected = sh.STRtree([sh.Point(site) for site in sites])
    else:
        protected = None
    rows = {feature_id(r): r for r in topology["objects"]["political"]["geometries"]}
    planned = []
    for rule in rules:
        ids = [rule["from"], rule["to"]]
        if any(fid not in rows for fid in ids):
            raise ValueError(f"Missing reviewed historical split: {rule['id']} / {scope}")
        for fid in ids:
            p = rows[fid].get("properties", {})
            if p.get("interactive") is False or p.get("render_as_base_geography"):
                raise ValueError(f"Reviewed split is not interactive: {fid}")
        _verify_rights(registry, rule, scope)
        if rule.get("require_matching_groups"):
            _verify_matching_groups(rule, groups)
        shapes = [decode_political(topology, rows[fid])[0] for fid in ids]
        if "reviewed_components" in rule:
            plan = _plan_reviewed_transfer(
                rule, *shapes,
                protected=protected if rule.get("require_matching_groups") else None,
                retained=_retained_border_land(topology, rows, scope, rule["to"]),
            )
        else:
            remote = _remote_source(rule)
            plan = _plan_transfer(rule, *shapes, remote)
        if plan is not None:
            planned.append((rule, shapes, *plan))
    if not planned:
        return topology, report

    result = deepcopy(topology)
    canvas = PoliticalCanvas(result)
    for rule, originals, revised, moved in planned:
        ids = [rule["from"], rule["to"]]
        if not canvas.replace(ids, revised):
            raise ValueError(f"Transfer did not change source split: {rule['id']}")
        decoded = [decode_political(result, canvas.rows[canvas.indices[fid]])[0] for fid in ids]
        validate_partition(originals, decoded)
        if any(a.symmetric_difference(b).area > AREA_TOLERANCE for a, b in zip(revised, decoded)):
            raise ValueError(f"Encoded historical component changed: {rule['id']}")
        # All transferred land remains available to the same geographic parent.
        report["changed_ids"].extend(ids)
        report["repairs"].append({
            "rule": rule["id"], "from": ids[0], "to": ids[1],
            "moved_components": len(moved),
            "moved_km2": sum(map(area_km2, moved)),
            "components_before": [len(sh.get_parts(g)) for g in originals],
            "components_after": [len(sh.get_parts(g)) for g in decoded],
            "points": [list(g.representative_point().coords[0]) for g in moved],
            "expected_owners": rule["scopes"][scope],
            "evidence": rule["evidence"],
        })
    canvas.update_neighbors()
    return result, report
