"""Repair reviewed disconnected Mexican synthetic zones without retiring IDs.

Every move corresponds to one complete component of an existing parcel and is
reviewed against the municipality source and all applicable scenario rights.
"""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from pathlib import Path

import shapely as sh

from map_builder.json_source import read_json_source
from tools.absorb_shell_fragments import district_memberships, external_arcs
from tools.apply_european_river_transfers import point_rows
from tools.apply_political_feature_merges import feature_id
from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.cartographic_geometry import PoliticalCanvas, node_intersections
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2, boundary_length, decode_political
from tools.repair_parcel_fragments import political_key

DATA = Path(__file__).resolve().parents[1] / "data"
RULE_PATH = DATA / "scenario-rules" / "mexico_parcel_connectivity.json"
SPLIT_PATH = DATA / "scenario-rules" / "mexico_parcel_component_splits.json"
BASE_SCOPES = {"full", "base"}


def _load_context(scope, protected_sites, buckets, districts):
    directory = None if scope in BASE_SCOPES else DATA / "scenarios" / scope
    source = directory / "strategic_values.by_feature.json" if directory else None
    strategy = read_json_source(source) if source and source.exists() else {}
    if protected_sites is None:
        protected_sites = list(point_rows(DATA, directory))
        protected_sites.extend(
            (row["lon"], row["lat"]) for row in strategy.get("victory_points", [])
            if isinstance(row.get("lon"), (int, float)) and isinstance(row.get("lat"), (int, float))
        )
    if buckets is None:
        buckets = strategy.get("bucket_by_feature", {})
    if districts is None:
        districts = district_memberships(directory) if directory else {}
    points = sh.STRtree([sh.Point(xy) for xy in sorted(set(map(tuple, protected_sites)))])
    return points, buckets, districts


def _main(shape):
    return max(sh.get_parts(shape), key=area_km2)


def _validate_rights(from_id, to_id, registry, buckets, districts):
    if (not from_id.startswith("MX_ZN_") or not to_id.startswith("MX_ZN_")
            or from_id.split("_")[2] != to_id.split("_")[2]):
        raise ValueError("Mexican transfer must remain within its source state")
    if political_key(registry, from_id) != political_key(registry, to_id):
        raise ValueError("Mexican transfer changes opening political rights")
    if buckets and buckets.get(from_id) != buckets.get(to_id):
        raise ValueError("Mexican transfer changes strategic state")
    if districts.get(from_id) != districts.get(to_id):
        raise ValueError("Mexican transfer changes historical parent group")


def _existing_leaves(rows, fid, scope, split_rules):
    if fid in rows:
        return [fid]
    from tools.refine_world_parcels import child_ids

    rule = split_rules.get(fid)
    if rule is not None and scope in rule["maps"]:
        leaves = child_ids(rule)
        if all(leaf in rows for leaf in leaves):
            return leaves
    raise ValueError(f"Missing reviewed Mexican zone: {fid} / {scope}")


def _verify_split_replay(topology, rows, rule, scope, split_rules):
    """A subsequent reviewed 1:N split must not invalidate a completed move."""
    sources = _existing_leaves(rows, rule["from"], scope, split_rules)
    targets = _existing_leaves(rows, rule["to"], scope, split_rules)
    point = sh.Point(rule["anchor"])
    source_contains = any(decode_political(topology, rows[fid])[0].covers(point) for fid in sources)
    target_contains = any(decode_political(topology, rows[fid])[0].covers(point) for fid in targets)
    if source_contains or not target_contains:
        raise ValueError(f"Mexican component was not transferred before reviewed split: {rule['from']}")


def _reviewed_component(source, target, rule, scoped, points):
    anchor = sh.Point(rule["anchor"])
    matches = [part for part in sh.get_parts(source) if part.covers(anchor)]
    if not matches:
        if target.covers(anchor):
            return None, []
        raise ValueError("Reviewed Mexican component anchor is missing")
    if len(matches) != 1 or target.covers(anchor):
        raise ValueError("Reviewed Mexican component anchor has ambiguous ownership")
    part = matches[0]
    if (part.equals(_main(source))
            or max(abs(a - b) for a, b in zip(part.bounds, scoped["bounds"])) > 1e-6
            or abs(area_km2(part) - scoped["area_km2"]) > max(.001, scoped["area_km2"] * 1e-6)):
        raise ValueError("Reviewed Mexican component changed geometry")
    edge = boundary_length(part.boundary.intersection(_main(target).boundary)) / 1000
    if edge < max(.01, .1 * scoped["contact_km"]):
        raise ValueError("Reviewed Mexican component no longer contacts the recipient main face")
    overlap = area_km2(part.intersection(target))
    if overlap > scoped["overlap_km2"] + max(.001, scoped["overlap_km2"] * .001):
        raise ValueError("Reviewed Mexican component overlap increased")
    if overlap > area_km2(part) * .02:
        raise ValueError("Reviewed Mexican component substantially overlaps recipient")
    actual = [tuple(points.geometries[int(i)].coords[0]) for i in points.query(part, predicate="intersects")]
    reviewed = {tuple(xy) for xy in scoped.get("protected_sites", [])}
    if set(actual) - reviewed:
        raise ValueError("Mexican transfer contains an unreviewed city, unit, or victory point")
    return part, sorted(actual)


def _groups(moves):
    adjacency = defaultdict(set)
    by_from = defaultdict(list)
    for move in moves:
        a, b = move["from"], move["to"]
        adjacency[a].add(b)
        adjacency[b].add(a)
        by_from[a].append(move)
    pending = set(adjacency)
    while pending:
        seed = min(pending)
        group = {seed}
        frontier = [seed]
        pending.remove(seed)
        while frontier:
            for other in adjacency[frontier.pop()] & pending:
                group.add(other)
                pending.remove(other)
                frontier.append(other)
        ordered = sorted(group)
        yield ordered, [move for fid in ordered for move in by_from[fid]]


def _validate_group(original, revised):
    if any(g.is_empty or not g.is_valid or g.geom_type not in {"Polygon", "MultiPolygon"}
           for g in revised):
        raise ValueError("Invalid repaired Mexican zone")
    if any(sh.get_num_geometries(after) > sh.get_num_geometries(before)
           for before, after in zip(original, revised)):
        raise ValueError("Mexican repair creates a disconnected zone component")
    prior = sh.union_all(original)
    after = sh.union_all(revised)
    if prior.symmetric_difference(after).area > AREA_TOLERANCE:
        raise ValueError("Mexican repair changes the combined land footprint")
    before_duplication = sum(g.area for g in original) - prior.area
    after_duplication = sum(g.area for g in revised) - after.area
    if after_duplication - before_duplication > AREA_TOLERANCE:
        raise ValueError("Mexican repair increases overlapping coverage")


def repair_mexico_parcels(topology, scope, registry, *, rules=None,
                          protected_sites=None, buckets=None, districts=None):
    """Return repaired topology and changed IDs; caller rebinds reviewed sites."""
    report = {"scope": scope, "changed_ids": [], "repairs": [], "site_rebind": []}
    if rules is None:
        rules = read_json_source(RULE_PATH)["moves"]
    rules = [r for r in rules if scope in r["scopes"]]
    if not rules:
        return topology, report
    points, buckets, districts = _load_context(scope, protected_sites, buckets, districts)
    rows = {feature_id(r): r for r in topology["objects"]["political"]["geometries"]}
    split_rules = ({r["parent"]: r for r in read_json_source(SPLIT_PATH)["entries"]}
                   if SPLIT_PATH.exists() else {})
    planned = []
    shapes = {}
    for rule in rules:
        a, b = rule["from"], rule["to"]
        if a not in rows or b not in rows:
            _verify_split_replay(topology, rows, rule, scope, split_rules)
            continue
        for fid in (a, b):
            if rows[fid].get("properties", {}).get("interactive") is False:
                raise ValueError(f"Reviewed Mexican zone is hidden: {fid}")
            if fid not in shapes:
                shapes[fid] = decode_political(topology, rows[fid])[0]
        _validate_rights(a, b, registry, buckets, districts)
        try:
            part, sites = _reviewed_component(shapes[a], shapes[b], rule,
                                               rule["scopes"][scope], points)
        except ValueError as exc:
            raise ValueError(f"{a} -> {b} / {scope}: {exc}") from exc
        if part is not None:
            planned.append({"from": a, "to": b, "part": part, "sites": sites,
                            "rule": rule})
    if not planned:
        return topology, report

    result = deepcopy(topology)
    canvas = PoliticalCanvas(result)
    for ids, moves in _groups(planned):
        outgoing, incoming = defaultdict(list), defaultdict(list)
        for move in moves:
            outgoing[move["from"]].append(move["part"])
            incoming[move["to"]].append(move["part"])
        original = [shapes[fid] for fid in ids]
        revised = [
            shape.difference(sh.union_all(outgoing[fid])).union(sh.union_all(incoming[fid]))
            for fid, shape in zip(ids, original)
        ]
        _validate_group(original, revised)
        indices = [canvas.indices[fid] for fid in ids]
        _, neighbors = external_arcs(canvas.rows, indices, canvas.arc_users)
        try:
            apply_geometry_group(
                result, canvas.rows, canvas.shapes, indices, revised, canvas.arc_users,
                validate=lambda actual: _validate_group(original, actual),
                node_edges=node_intersections,
            )
        except ValueError as exc:
            if str(exc) != "external_seam" or not neighbors:
                raise ValueError(f"Mexican geometry group {ids}: {exc}") from exc
            # Pre-existing tiny overlaps may make a former exterior shared arc
            # internal to the recipient. Include its unchanged neighbors in the
            # local encoding so their original arc is still represented.
            adjacent = sorted({canvas.indices[feature_id(row)] for row, _ in neighbors.values()})
            unchanged = [decode_political(result, canvas.rows[i])[0] for i in adjacent]
            all_indices = [*indices, *adjacent]
            all_original = [*original, *unchanged]
            all_revised = [*revised, *unchanged]
            _, neighbors = external_arcs(canvas.rows, all_indices, canvas.arc_users)
            try:
                apply_geometry_group(
                    result, canvas.rows, canvas.shapes, all_indices, all_revised,
                    canvas.arc_users,
                    validate=lambda actual: _validate_group(all_original, actual),
                    node_edges=node_intersections,
                )
            except ValueError as error:
                raise ValueError(f"Mexican geometry group {ids}: {error}") from error
        for row, _ in neighbors.values():
            canvas.shapes.pop(canvas.indices[feature_id(row)], None)
        canvas.changed.update(indices)
        actual = [decode_political(result, canvas.rows[i])[0] for i in indices]
        if any(a.symmetric_difference(b).area > AREA_TOLERANCE for a, b in zip(revised, actual)):
            raise ValueError("Encoded Mexican zone differs from approved footprint")
        _validate_group(original, actual)
        report["changed_ids"].extend(ids)
        for move in moves:
            rule = move["rule"]
            report["repairs"].append({
                "from": move["from"], "to": move["to"], "anchor": rule["anchor"],
                "moved_km2": area_km2(move["part"]),
                "distance_km": rule["distance_km"],
                "municipalities": rule["source_municipalities"],
                "reviewed_site_count": len(move["sites"]),
            })
            report["site_rebind"].extend(
                {"from": move["from"], "to": move["to"], "point": list(xy)}
                for xy in move["sites"]
            )
    canvas.update_neighbors()
    report["changed_ids"] = sorted(set(report["changed_ids"]))
    return result, report
