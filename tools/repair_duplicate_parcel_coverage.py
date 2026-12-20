"""Remove reviewed duplicate parcel coverage while preserving distinct land and references."""
from __future__ import annotations

from collections import defaultdict
import math
import json
from pathlib import Path

from shapely.errors import GEOSException
from shapely.geometry import LineString
from shapely.ops import unary_union

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage
from tools.absorb_shell_fragments import remap_arcs, index_arcs, external_arcs
from tools.apply_political_feature_merges import feature_id
from tools.fill_political_coverage_gaps import (
    AREA_TOLERANCE, arc_refs, area_km2, rewrite_shared_arcs, ring_coordinates,
)
from tools.repair_degenerate_parcel_rings import all_arc_rows
from tools.cartographic_geometry import PoliticalCanvas

RULES = Path(__file__).resolve().parents[1] / "data/scenario-rules/duplicate_parcel_coverage.json"


def rights_for(registry, identifier):
    owner = registry.get("owners", {}).get(identifier)
    return {
        "owner": owner,
        "controller": registry.get("controllers", {}).get(identifier, owner),
        "cores": sorted(registry.get("cores", {}).get(identifier, ())),
    }


def verify_rights(registry, rule, live_ids):
    if not registry.get("owners"):
        if rule.get("expected_rights"):
            raise ValueError("missing_political_registry")
        return
    expected = rule.get("expected_rights")
    for group in rule["groups"]:
        survivor = group["survivor"]
        for identifier in (survivor, *group["remove"]):
            if identifier not in live_ids:
                continue
            actual = rights_for(registry, identifier)
            if not actual["owner"]:
                raise ValueError(f"missing_rights:{identifier}")
            if expected:
                required = expected[identifier]
                desired = {**required, "cores": sorted(required["cores"])}
            else:
                desired = rights_for(registry, survivor)
            if actual != desired:
                raise ValueError(f"unexpected_rights:{identifier}")


def encode_replacements(topology, rows, selected, outputs, arc_users):
    """Re-encode only the group and preserve exact linework of all outside users."""
    shared, outside = external_arcs(rows, selected, arc_users)
    original = [topology["arcs"][ref] for ref in shared]
    fixed, chains = [], []
    boundary = unary_union([geometry.boundary for geometry in outputs.values()])
    for arc in original:
        line = LineString(arc)
        remaining = line.intersection(boundary).length
        # Keep wholly retained or wholly absorbed arcs in their original chains.
        # Only partly clipped arcs need inspection at each existing vertex.
        edges = ([a, b] for a, b in zip(arc, arc[1:])) if 0 < remaining < line.length else [arc]
        start = len(fixed)
        fixed.extend(edges)
        chains.append(list(range(start, len(fixed))))
    tracker = {"type": "MultiLineString", "arcs": chains}
    targets = [{"type": "Polygon", "arcs": []} for _ in outputs]
    local = {"arcs": fixed, "objects": {
        "source": tracker, "political": {"geometries": targets}}}
    encoded = _encode_exact_coverage(
        [feature_id(rows[i]) for i in outputs], list(outputs.values()))
    rewrite_shared_arcs(local, encoded, set(range(len(targets))))

    used = {ref for row in targets for ref in arc_refs(row["arcs"])}
    partial_seams = []
    for old_ref, old_arc, chain in zip(shared, original, tracker["arcs"]):
        coordinates = ring_coordinates(local, chain)
        if coordinates != old_arc and not LineString(old_arc).equals(LineString(coordinates)):
            raise ValueError("external_coordinates")
        # A formerly duplicated edge can lie inside the resulting parcel.
        # Keep the outside row's reference and require sharing on real seams.
        for ref in set(arc_refs(chain)) - used:
            line = LineString(local["arcs"][ref])
            remaining = line.intersection(boundary).length
            if remaining <= 0:
                continue
            if math.isclose(remaining, line.length, rel_tol=1e-10, abs_tol=1e-13):
                raise ValueError("external_seam")
            # A partly covered segment whose intersection endpoint cannot be
            # represented as an exact collinear float must retain the outside
            # path verbatim. The geometric overlap is reported, and the old
            # neighbor relationship is projected onto the surviving parcel.
            partial_seams.append({"old_arc": old_ref, "length_deg": line.length,
                                  "remaining_deg": remaining})

    actual = [_decode_geometry(local, row) for row in targets]
    for result, expected in zip(actual, outputs.values()):
        if not result.is_valid or not result.equals(expected):
            raise ValueError("invalid_encoding")

    # Nothing is mutated before all coverage and outside-linework checks pass.
    global_refs = {}
    replacements = dict(zip(shared, tracker["arcs"]))
    for ref, chain in replacements.items():
        if len(chain) == 1:
            index = chain[0]
            arc = local["arcs"][index] if index >= 0 else local["arcs"][~index][::-1]
            if arc == topology["arcs"][ref]:
                global_refs[index if index >= 0 else ~index] = [ref if index >= 0 else ~ref]
    for index, arc in enumerate(local["arcs"]):
        if index not in global_refs:
            global_refs[index] = [len(topology["arcs"])]
            topology["arcs"].append(arc)
    outside_replacements = {
        ref: remap_arcs(chain, global_refs) for ref, chain in replacements.items()}
    for row, _ in outside.values():
        row["arcs"] = remap_arcs(row["arcs"], outside_replacements)
    for i, target in zip(outputs, targets):
        rows[i]["type"] = target["type"]
        rows[i]["arcs"] = remap_arcs(target["arcs"], global_refs)
    return partial_seams


def validate_polygon(geometry):
    if geometry.is_empty or not geometry.is_valid or geometry.geom_type not in ("Polygon", "MultiPolygon"):
        raise ValueError("invalid_geometry")


def apply_rule(topology, registry, rule):
    political = topology["objects"]["political"]
    rows = political["geometries"]
    indices = {feature_id(row): i for i, row in enumerate(rows)}
    groups = rule["groups"]
    participants = {identifier for group in groups
                    for identifier in (group["survivor"], *group["remove"])}
    if all(identifier not in indices for group in groups for identifier in group["remove"]):
        return None
    if not participants.issubset(indices):
        raise ValueError("incomplete_reviewed_group")
    verify_rights(registry, rule, participants)
    selected = [indices[key] for key in sorted(participants)]
    before = {i: _decode_geometry(topology, rows[i]) for i in selected}
    for geometry in before.values():
        validate_polygon(geometry)
    outputs = {}
    redirects = {}
    original_coverage = unary_union(list(before.values()))
    canonical = {indices[group["survivor"]]: before[indices[group["survivor"]]] for group in groups}
    for group in groups:
        winner = indices[group["survivor"]]
        original = before[winner]
        losers = [indices[key] for key in group["remove"]]
        for loser in losers:
            donor = before[loser]
            intersection = original.intersection(donor)
            if rule["action"] == "subtract" and intersection.area <= AREA_TOLERANCE:
                return None
            if intersection.area / min(original.area, donor.area) < rule["minimum_overlap_fraction"]:
                raise ValueError("reviewed_overlap_changed")
        if rule["action"] == "subtract":
            # The named city remains canonical; unique rayon land stays selectable.
            outputs[winner] = original
            for loser in losers:
                outputs[loser] = before[loser].difference(original)
        elif rule["action"] == "merge":
            # Preserve all canonical bank polygons themselves first. Assign only
            # donor-only area to each corresponding bank, avoiding dual occupation.
            other_canonical = unary_union([g for i, g in canonical.items() if i != winner])
            added = unary_union([before[loser] for loser in losers]).difference(other_canonical)
            if outputs:
                added = added.difference(unary_union(list(outputs.values())))
            outputs[winner] = original.union(added)
            redirects.update({feature_id(rows[i]): group["survivor"] for i in losers})
        else:
            raise ValueError("unknown_action")

    for geometry in outputs.values():
        validate_polygon(geometry)
    after = unary_union(list(outputs.values()))
    if not original_coverage.equals(after):
        error_area = original_coverage.symmetric_difference(after).area
        if error_area > AREA_TOLERANCE:
            raise ValueError("coverage_changed")
    if sum(len(g.geoms) if g.geom_type == "MultiPolygon" else 1 for g in outputs.values()) > sum(
            len(g.geoms) if g.geom_type == "MultiPolygon" else 1 for g in before.values()):
        raise ValueError("additional_disconnected_parts")
    values = list(outputs.values())
    for i, a in enumerate(values):
        if any(a.intersection(b).area > AREA_TOLERANCE for b in values[i + 1:]):
            raise ValueError("new_overlap")

    changed = [feature_id(rows[i]) for i, result in outputs.items()
               if not before[i].equals(result)]
    arc_users = defaultdict(list)
    for row in all_arc_rows(topology):
        index_arcs(arc_users, row)
    partial_seams = encode_replacements(topology, rows, selected, outputs, arc_users)
    if redirects:
        project_neighbors(political, rows, redirects)
        if "political_precision_feature_ids" in topology:
            topology["political_precision_feature_ids"] = list(dict.fromkeys(
                redirects.get(key, key) for key in topology["political_precision_feature_ids"]))
    return {
        "rule": rule["id"],
        "changed_ids": sorted(changed),
        "redirects": redirects,
        "notes": rule["notes"],
        "partial_shared_segments": partial_seams,
        "before_union_km2": area_km2(original_coverage),
        "after_union_km2": area_km2(after),
        "coverage_delta_deg2": original_coverage.symmetric_difference(after).area,
        "duplicate_km2_removed": sum(area_km2(g) for g in before.values())
            - sum(area_km2(g) for g in outputs.values()),
    }


def project_neighbors(political, old_rows, redirects):
    # The graph follows each removed ID to its canonical survivor. All previous
    # links between unaffected parcels retain their original endpoints.
    identifiers = [feature_id(row) for row in old_rows]
    rows = [row for row in old_rows if feature_id(row) not in redirects]
    indices = {feature_id(row): i for i, row in enumerate(rows)}
    if "computed_neighbors" in political:
        neighbors = [set() for _ in rows]
        for i, old_neighbors in enumerate(political["computed_neighbors"]):
            source = indices[redirects.get(identifiers[i], identifiers[i])]
            for j in old_neighbors:
                target = indices[redirects.get(identifiers[j], identifiers[j])]
                if source != target:
                    neighbors[source].add(target)
        political["computed_neighbors"] = [sorted(items) for items in neighbors]
    political["geometries"] = rows


def apply_duplicate_repairs(topology, scope, registry, *, rules=None):
    """Apply explicit reviewed repairs in place and report downstream redirects.

    The registry is read-only; callers project rights, state buckets, references
    and group membership using the report. A failed guard leaves that group intact.
    Published source topologies use unquantized, absolute arc coordinates.
    """
    if topology.get("transform"):
        raise ValueError("absolute_topology_required")
    rules = rules if rules is not None else json.loads(RULES.read_text(encoding="utf-8"))
    report = {"scope": scope, "changed_ids": [], "redirects": {}, "notes": [], "moves": [],
              "applied": [], "deferred": [], "skipped": []}
    for rule in rules["entries"]:
        if scope not in rule["scopes"]:
            continue
        try:
            result = apply_rule(topology, registry, rule)
        except (ValueError, GEOSException) as error:
            report["skipped"].append({"rule": rule["id"], "reason": str(error)})
            continue
        if result:
            report["changed_ids"].extend(result["changed_ids"])
            report["redirects"].update(result["redirects"])
            report["notes"].append({"rule": rule["id"], **result["notes"]})
            notes = result["notes"]
            if notes.get("required_rights") and notes.get("survivor"):
                identifier = notes["survivor"]
                before_rights = rights_for(registry, identifier)
                after_rights = notes["required_rights"]
                if before_rights != {**after_rights, "cores": sorted(after_rights["cores"])}:
                    report["moves"].append({"id": identifier, "before": before_rights,
                                            "after": after_rights, "target_bucket": notes["target_bucket"],
                                            "target_district": notes["target_district"]})
            report["applied"].append(result)
    report["changed_ids"] = sorted(set(report["changed_ids"]) - report["redirects"].keys())
    if report["applied"] and "computed_neighbors" in topology["objects"]["political"]:
        # The bank partition can shift an existing contact from one surviving
        # bank to the other. Recompute incident geometric adjacency, leaving all
        # unrelated old neighbor entries intact.
        canvas = PoliticalCanvas(topology)
        canvas.changed = {canvas.indices[key] for key in (
            set(report["changed_ids"]) | set(report["redirects"].values()))}
        canvas.update_neighbors()
    report["deferred"] = [item for item in rules.get("deferred", ()) if scope in item["scopes"]]
    return report
