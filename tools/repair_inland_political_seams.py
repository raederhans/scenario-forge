"""Stage reviewed inland seams by intersecting the empty area with original parcels.

Run python tools/repair_inland_political_seams.py [--scenario modern_world].
Outputs are candidates only. Refresh scenario contracts and any downstream
population, chunk and raster assets before publishing a candidate.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from dataclasses import dataclass
from functools import cache
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import geopandas as gpd
import shapely as sh

from map_builder.io.writers import write_json_atomic
from map_builder.json_source import read_json_source, write_runtime_topology_source
from map_builder.political_feature_merge_plans import ordered_plans, plan_scenarios
from map_builder.processors.north_america import _build_us_zones
from map_builder.regional_geometry import _geometries
from tools.absorb_shell_fragments import geographic_country, index_arcs
from tools.apply_political_feature_merges import feature_id
from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.audit_political_seams import (
    MAX_CANDIDATE_WIDTH_M, adjoining_parcels, corridor_dimensions, enclosed_gaps, geographic_area,
    load_shared_inputs, load_source_inputs, overlap,
)
from tools.fill_political_coverage_gaps import (
    AREA_TOLERANCE, DATA, decode_political, polygonal, shared_arc_lengths, validate_shared_arcs,
)

# Seed, review envelope and geographic country. Only an enclosed component
# containing the seed may be added, never the envelope itself.
REVIEWED = (
    ("US", (-117.321952, 41.995397), (-120.32, 41.98, -114.27, 42.01)),
    ("US", (-104.002149, 36.997453), (-105.73, 36.98, -103.04, 37.01)),
    ("US", (-104.053771, 43.998184), (-104.69, 40.99, -104.03, 45.01)),
    ("US", (-104.362794, 41.001259), (-108.04, 40.98, -102.04, 41.02)),
    ("RU", (46.312049, 52.843690), (46.30, 52.83, 46.33, 52.86)),
    ("RU", (89.632500, 55.637913), (89.61, 55.62, 89.65, 55.66)),
)


@dataclass(frozen=True)
class ReviewedFootprint:
    geometry: sh.Polygon
    contacts: frozenset[str]
    owner: str | None
    historic_unit: str | None = None


def russian_reviews(name, manifest_path):
    """Limit single-parcel repairs to separately checked, scenario-specific surfaces."""
    collection = read_json_source(DATA / "scenario-rules/ru.reviewed_inland_seams.geojson")
    dropped = set(read_json_source(manifest_path.parent / "audit.json").get("dropped_shell_ids", ()))
    for feature in collection["features"]:
        props = feature["properties"]
        if name not in props["owners"]:
            continue
        if props.get("dropped_shell") and props["dropped_shell"] not in dropped:
            raise ValueError(f"Missing regional evidence for {props['dropped_shell']}")
        yield ReviewedFootprint(sh.geometry.shape(feature["geometry"]), frozenset(props["contacts"]),
                                props["owners"][name], props.get("historic_unit"))


def historical_parent(review, hierarchy):
    """Only resolve a regional child when its actual district contains the full hole."""
    child, = review.contacts
    parent, separator, district = child.partition("__RCW_")
    expected = re.sub(r"[^A-Za-z0-9]+", "_", review.historic_unit).strip("_")
    if not separator or district != expected or child not in hierarchy.get("feature_splits", {}).get(parent, ()):
        raise ValueError(f"Undocumented regional split of {parent}")
    units = read_json_source(DATA / "scenario-rules/rcw.sources/units_1897.geojson")
    unit, = (row for row in units["features"] if row["properties"]["unit_key"] == review.historic_unit)
    if not sh.geometry.shape(unit["geometry"]).covers(review.geometry):
        raise ValueError(f"Outside historical district for {child}")
    return parent


@cache
def original_parcels(country):
    if country == "US":
        frame = _build_us_zones(simplify=False)
        ids = frame.id
    elif country == "RU":
        frame = gpd.read_file(DATA / "geoBoundaries-RUS-ADM2.geojson").to_crs(4326)
        ids = "RU_RAY_" + frame.shapeID
    else:
        raise ValueError(country)
    if not ids.is_unique:
        raise ValueError("Duplicate source parcel IDs")
    return list(ids), sh.STRtree(frame.geometry.array)


def source_members(fid, hierarchy):
    parent = fid.removesuffix("__SPLIT_REST")
    if parent != fid and fid not in hierarchy.get("feature_splits", {}).get(parent, ()):
        raise ValueError(f"Undocumented split of {parent}")
    members = hierarchy.get("feature_merges", {}).get(parent)
    if members:
        for member in members:
            yield from source_members(member, hierarchy)
    else:
        yield parent.removesuffix("__R")


def partition(gap, receivers, hierarchy, sources):
    # Preserve exact junctions already shared with parcels outside the group.
    vertices = sh.MultiPoint(sh.get_coordinates(list(receivers.values())))
    snapped = sh.snap(gap, vertices, 1e-10)
    if not snapped.is_valid or snapped.symmetric_difference(gap).area > AREA_TOLERANCE:
        raise ValueError("Invalid boundary after matching existing junctions")
    gap = snapped
    by_source = defaultdict(set)
    for fid in receivers:
        for original in source_members(fid, hierarchy):
            by_source[original].add(fid)
    ids, tree = sources
    pieces = defaultdict(list)
    for i in sorted(tree.query(gap, predicate="intersects")):
        piece = gap.intersection(tree.geometries[i])
        if piece.area <= AREA_TOLERANCE:
            continue
        targets = by_source[ids[i]]
        if len(targets) != 1:
            raise ValueError(f"Missing or ambiguous receiver for {ids[i]}")
        pieces[next(iter(targets))].append(polygonal(piece))
    additions = {fid: sh.union_all(parts) for fid, parts in pieces.items()}
    added = sh.union_all(list(additions.values()))
    if added.symmetric_difference(gap).area > AREA_TOLERANCE:
        raise ValueError("Source parcels do not cover the gap")
    if sum(g.area for g in additions.values()) - added.area > AREA_TOLERANCE:
        raise ValueError("Overlapping source assignments")
    # Intersection vertices on long straight sides may miss the side by a few
    # ulps. Node both banks at precisely the same new coordinates before union.
    points = sh.MultiPoint(sh.get_coordinates([gap, *additions.values()]))
    updated = {}
    for fid, original in receivers.items():
        addition = additions.get(fid, sh.Polygon())
        result = sh.snap(original, points, 1e-10).union(addition)
        # Overlay at a nearly collinear junction can leave a backtracking
        # interior ring. Match decode_political's area floor on valid faces.
        if result.geom_type not in ("Polygon", "MultiPolygon") or not result.is_valid:
            raise ValueError(f"Invalid union for {fid}")
        parts = [sh.Polygon(p.exterior, [r for r in p.interiors if sh.Polygon(r).area >= AREA_TOLERANCE])
                 for p in sh.get_parts(result)]
        result = parts[0] if len(parts) == 1 else sh.MultiPolygon(parts)
        if not result.is_valid or sh.get_num_geometries(result) > sh.get_num_geometries(original):
            raise ValueError(f"Invalid or disconnected addition for {fid}")
        if (original.difference(result).area > AREA_TOLERANCE
                or result.difference(original).symmetric_difference(addition).area > AREA_TOLERANCE):
            raise ValueError(f"Out-of-scope coordinates for {fid}")
        updated[fid] = result
    return updated, additions


def repair(topology, hierarchy, land, water, assignments, *, reviewed=REVIEWED, sources=original_parcels):
    political = topology["objects"]["political"]
    rows = political["geometries"]
    ids = [feature_id(row) for row in rows]
    indices = {fid: i for i, fid in enumerate(ids)}
    if len(indices) != len(rows):
        raise ValueError("Duplicate runtime IDs")
    shapes, features = [], []
    owners = assignments.get("owners", {})
    for fid, row in zip(ids, rows):
        g, _ = decode_political(topology, row)
        invalid = not g.is_valid
        shapes.append(polygonal(g) if invalid else g)
        features.append((shapes[-1], dict(feature_id=fid, country=geographic_country(row),
                         owner=owners.get(fid), controller=assignments.get("controllers", {}).get(fid, owners.get(fid)),
                         cores=sorted(assignments.get("cores", {}).get(fid, ())), invalid=invalid)))
    tree, lt, wt = map(sh.STRtree, (shapes, land, water))
    previous_arcs = shared_arc_lengths(topology)
    arc_users = defaultdict(list)
    for obj in topology["objects"].values():
        for row in _geometries(obj):
            if "arcs" in row:
                index_arcs(arc_users, row)
    report = []
    for spec in reviewed:
        footprint = spec if isinstance(spec, ReviewedFootprint) else None
        if footprint:
            country = "RU"
            seed = tuple(footprint.geometry.representative_point().coords[0])
            bounds = footprint.geometry.buffer(0.002).bounds
        else:
            country, seed, bounds = spec
        point, frame = sh.Point(seed), sh.box(*bounds)
        item = {"point": seed, "country": country}
        report.append(item)
        local = sorted(tree.query(frame, predicate="intersects"))
        if any(shapes[i].covers(point) for i in local):
            item["status"] = "already_covered"
            continue
        if footprint:
            # Clip after union so a nearly coincident junction is not split by
            # the review window. Never write coordinates from the review file.
            empty = frame.difference(sh.union_all([shapes[i] for i in local]))
            gap = next((g for g in sh.get_parts(empty) if g.contains(point)), None)
            if gap is None or gap.symmetric_difference(footprint.geometry).area > AREA_TOLERANCE:
                item["status"] = "changed_footprint"
                continue
        else:
            clipped = [shapes[i].intersection(frame) for i in local]
            gap = next((g for g in enclosed_gaps(clipped) if g.contains(point)), None)
        if gap is None or not frame.contains_properly(gap) or gap.interiors:
            item["status"] = "outside_reviewed_extent"
            continue
        width, _ = corridor_dimensions(gap, point)
        if (width > MAX_CANDIDATE_WIDTH_M or overlap(gap, water, wt).area > AREA_TOLERANCE
                or gap.difference(overlap(gap, land, lt)).area > AREA_TOLERANCE):
            item["status"] = "protected_surface"
            continue
        contacts, support = adjoining_parcels(gap, features, tree)
        tags = {(c["owner"], c["controller"], tuple(c["cores"])) for c in contacts}
        if footprint and (footprint.contacts != {c["feature_id"] for c in contacts}
                          or any(c["owner"] != footprint.owner for c in contacts)):
            item["status"] = "changed_contacts"
            continue
        if (not contacts or (len(contacts) == 1 and not footprint) or support < 0.999999 or len(tags) != 1
                or any(c["invalid"] or c["country"] != country or (owners and not c["owner"]) for c in contacts)):
            item["status"] = "unverified_boundary"
            continue
        group = sorted(indices[c["feature_id"]] for c in contacts)
        before = {ids[i]: shapes[i] for i in group}
        lineage = hierarchy
        if footprint and footprint.historic_unit:
            parent = historical_parent(footprint, hierarchy)
            lineage = {**hierarchy, "feature_merges": {**hierarchy.get("feature_merges", {}),
                                                       ids[group[0]]: [parent]}}
        updated, additions = partition(gap, before, lineage, sources(country))
        # Existing overlaps elsewhere on the same parcels are left intact.
        # Include third parties meeting the corridor only at a junction.
        for fid, addition in additions.items():
            for j in local:
                if addition.intersection(shapes[j]).area > AREA_TOLERANCE:
                    raise ValueError(f"New overlap between {fid} and {ids[j]}")
        apply_geometry_group(topology, rows, shapes, group, [updated[ids[i]] for i in group], arc_users)
        for i in group:
            new, dropped = decode_political(topology, rows[i])
            if dropped or not new.is_valid or new.symmetric_difference(updated[ids[i]]).area > AREA_TOLERANCE:
                raise ValueError(f"Invalid round trip for {ids[i]}")
            features[i] = (new, features[i][1])
        if gap.difference(sh.union_all([shapes[i] for i in group])).area > AREA_TOLERANCE:
            raise ValueError("Residual gap after encoding")
        if "computed_neighbors" in political:
            neighbors = political["computed_neighbors"]
            for i in group:
                for j in group:
                    if i != j and shapes[i].intersects(shapes[j]) and j not in neighbors[i]:
                        neighbors[i] = sorted([*neighbors[i], j])
        item.update(status="repaired", area_km2=geographic_area(gap), width_m=width,
                    additions_km2={k: geographic_area(v) for k, v in additions.items()})
        tree = sh.STRtree(shapes)
    comparison = validate_shared_arcs(previous_arcs, shared_arc_lengths(topology), (), {})
    if not comparison["passed"]:
        raise ValueError(f"Lost shared edges: {comparison['shared_arc_violations'][:3]}")
    return report


def main():
    scenarios = {entry["scenario_id"]: ROOT / entry["manifest_url"]
                 for entry in read_json_source(DATA / "scenarios/index.json")["scenarios"]}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=scenarios, action="append")
    args = parser.parse_args()
    shared = load_shared_inputs()
    for name in args.scenario or scenarios:
        manifest = scenarios[name]
        _, topology, land, water, assignments, _ = load_source_inputs(name, manifest, None, shared)
        metadata = read_json_source(manifest)
        hierarchy = metadata["hierarchy_overrides"]
        # The manifest only lists surviving parents. Resolve intermediate
        # mergers in application order, including the regional scenario base.
        base = metadata.get("source", {}).get("base_scenario")
        merges = {group["id"]: group["member_ids"] for _, plan in ordered_plans(DATA)
                  if name in plan_scenarios(plan) or base in plan_scenarios(plan) for group in plan["groups"]}
        hierarchy["feature_merges"] = {**merges, **hierarchy.get("feature_merges", {})}
        report = repair(topology, hierarchy, land, water, assignments,
                        reviewed=(*REVIEWED, *russian_reviews(name, manifest)))
        directory = ROOT / ".runtime/tmp/inland-seams" / name
        directory.mkdir(parents=True, exist_ok=True)
        write_runtime_topology_source(directory, topology)
        write_json_atomic(directory / "repairs.json", report, allow_nan=False, indent=2)
        print(name, [r["status"] for r in report], flush=True)


if __name__ == "__main__":
    main()
