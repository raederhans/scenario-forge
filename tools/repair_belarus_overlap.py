"""Remove reviewed redundant Belarus border coverage after scenario geometry settles."""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path

import shapely as sh
from shapely.geometry import shape

from map_builder.json_source import read_json_source
from map_builder.regional_geometry import _compact_arcs
from tools.absorb_shell_fragments import district_memberships
from tools.apply_european_river_transfers import point_rows
from tools.cartographic_geometry import PoliticalCanvas
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2, decode_political, polygons
from tools.recover_shell_islands import replace_row_parts
from tools.restore_parcel_islands import polygonal

DATA = Path(__file__).resolve().parents[1] / "data"
RULE_PATH = DATA / "scenario-rules" / "belarus_border_overlaps.geojson"
MIN_AREA_KM2 = 0.02


def rights_of(registry, feature_id):
    owner = registry.get("owners", {}).get(feature_id)
    if not owner:
        return None
    controller = registry.get("controllers", {}).get(feature_id, owner)
    return [owner, controller, sorted(registry.get("cores", {}).get(feature_id, []))]


def safe_remainder(original, revised):
    """Keep each surviving original component whole, with no new hole or scrap."""
    if revised.is_empty or not revised.is_valid or revised.geom_type not in {"Polygon", "MultiPolygon"}:
        return False
    original_parts = list(polygons(original))
    remaining_parts = list(polygons(revised))
    if len(remaining_parts) > len(original_parts):
        return False
    assigned = set()
    for part in remaining_parts:
        candidates = [i for i, old in enumerate(original_parts)
                      if old.covers(part.representative_point())
                      and part.difference(old).area <= AREA_TOLERANCE]
        if len(candidates) != 1 or candidates[0] in assigned:
            return False
        old = original_parts[candidates[0]]
        if len(part.interiors) > len(old.interiors):
            return False
        old_holes = [sh.Polygon(ring).representative_point() for ring in old.interiors]
        if any(not any(sh.Polygon(ring).covers(point) for point in old_holes) for ring in part.interiors):
            return False
        if area_km2(part) < MIN_AREA_KM2 and area_km2(old) >= MIN_AREA_KM2:
            return False
        assigned.add(candidates[0])
    return True


def _same_district_state(directory, a, b):
    groups = district_memberships(directory)
    strategic_path = directory / "strategic_values.by_feature.json"
    states = read_json_source(strategic_path)["bucket_by_feature"] if strategic_path.exists() else {}
    return bool(groups.get(a) and groups.get(a) == groups.get(b) and states.get(a) == states.get(b))


def repair_overlaps(topology, scope, registry, *, rules=None, sites=None, data_dir=DATA):
    """Subtract only an agreed mask already covered by its identified surviving parcel."""
    if topology.get("transform"):
        raise ValueError("Reviewed border overlap repair requires absolute topology arcs")
    if rules is None:
        rules = read_json_source(RULE_PATH)
    cases = sorted((case["order"], feature, case) for feature in rules["features"]
                   for case in feature["properties"]["cases"] if case["scope"] == scope)
    report = {"scope": scope, "changed_ids": [], "repairs": [], "skipped": [], "removed_overlap_km2": 0.0}
    if not cases:
        return report
    directory = data_dir / "scenarios" / scope
    if sites is None:
        sites = point_rows(data_dir, None if scope == "blank_base" else directory)
    points = [sh.Point(point) for point in sites if 22 < point[0] < 34 and 50 < point[1] < 57.5]
    point_tree = sh.STRtree(points)
    canvas = PoliticalCanvas(topology)
    selected = {}
    original = {}
    cuts = defaultdict(list)
    for _, feature, case in cases:
        keep, trim = case["winner"], case["loser"]
        ids = (keep, trim)
        reason = None
        if any(fid not in canvas.indices for fid in ids):
            reason = "missing_reviewed_parcel"
        elif any(canvas.rows[canvas.indices[fid]].get("properties", {}).get("interactive") is False
                 or canvas.rows[canvas.indices[fid]].get("properties", {}).get("render_as_base_geography")
                 for fid in ids):
            reason = "reviewed_parcel_no_longer_interactive"
        elif (rights_of(registry, keep) != case["winner_rights"]
              or rights_of(registry, trim) != case["loser_rights"]):
            reason = "political_rights_changed"
        elif case.get("require_same_district_state") and not _same_district_state(directory, keep, trim):
            reason = "district_or_state_changed"
        if reason:
            report["skipped"].append({"winner": keep, "loser": trim, "reason": reason})
            continue
        for fid in ids:
            if fid not in selected:
                row = canvas.rows[canvas.indices[fid]]
                selected[fid] = polygonal(decode_political(topology, row)[0])
                original[fid] = selected[fid]
        winner, loser = selected[keep], selected[trim]
        mask = shape(feature["geometry"])
        remaining = polygonal(loser.intersection(mask))
        if remaining.area <= AREA_TOLERANCE:
            # Another identical replay must do no work. Verify surviving land.
            if mask.difference(winner).area > AREA_TOLERANCE:
                report["skipped"].append({"winner": keep, "loser": trim, "reason": "reviewed_coverage_missing"})
            continue
        cut = polygonal(remaining.intersection(winner))
        expected = case["removed_km2"]
        removed = area_km2(cut)
        # Exact footprint identity is stronger than comparing geodesic area:
        # noding a straight lon/lat segment can alter the area calculation
        # slightly while leaving the polygon itself identical.
        if mask.symmetric_difference(cut).area > AREA_TOLERANCE:
            reason = "reviewed_overlap_changed"
        elif len(point_tree.query(cut, predicate="intersects")):
            reason = "protected_site"
        else:
            revised = polygonal(loser.difference(cut))
            if not safe_remainder(loser, revised):
                reason = "new_component_or_hole"
            elif loser.union(winner).symmetric_difference(revised.union(winner)).area > AREA_TOLERANCE:
                reason = "combined_coverage_changed"
        if reason:
            report["skipped"].append({"winner": keep, "loser": trim, "reason": reason,
                                      "actual_km2": removed, "expected_km2": expected,
                                      "uncovered_deg2": remaining.difference(winner).area})
            continue
        selected[trim] = revised
        cuts[trim].append(cut)
        report["repairs"].append({"winner": keep, "loser": trim, "removed_km2": removed,
                                  "evidence": case["evidence"]})
    changed = set(cuts)
    for trim, masks in cuts.items():
        row = canvas.rows[canvas.indices[trim]]
        if not replace_row_parts(topology, row, polygonal(sh.union_all(masks))):
            raise ValueError(f"Reviewed redundant mask unexpectedly emptied {trim}")
        decoded = polygonal(decode_political(topology, row)[0])
        if decoded.symmetric_difference(selected[trim]).area > AREA_TOLERANCE or not safe_remainder(original[trim], decoded):
            raise ValueError(f"Arc encoding changed reviewed Belarus parcel {trim}")
    if changed:
        # Re-index current arc ownership after local encodings, then recompute
        # only the incident geometric adjacency, retaining unaffected links.
        canvas = PoliticalCanvas(topology)
        canvas.changed = {canvas.indices[fid] for fid in changed}
        canvas.update_neighbors()
        _compact_arcs(topology)
    report["changed_ids"] = sorted(changed)
    report["removed_overlap_km2"] = sum(row["removed_km2"] for row in report["repairs"])
    return report
