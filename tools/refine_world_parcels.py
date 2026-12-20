"""Subdivide reviewed coarse parcels using geographic source boundaries.

The selected source regions supply only internal seams. Existing political
footprints and rights remain authoritative, including historical water cuts
and pre-existing offshore components. Source polygons are kept locally as a
compact, versioned rule set so replay needs no network access.
"""
from __future__ import annotations

import argparse
from collections import Counter
from copy import deepcopy
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shapely as sh
from shapely.geometry import LineString, Point, shape
from shapely.ops import nearest_points, polygonize

from map_builder.json_source import read_json_source
from map_builder.regional_geometry import _compact_arcs, _decode_geometry
from tools.absorb_shell_fragments import external_arcs
from tools.apply_political_feature_merges import feature_id
from tools.apply_river_boundary_transfers import SCENARIOS, apply_geometry_group, line_parts
from tools.cartographic_geometry import PoliticalCanvas, node_intersections, validate_partition
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2
from tools.refine_political_boundaries import flattened_splits, registries, topology_path

RULE_PATH = ROOT / "data/scenario-rules/world_parcels.json"
MAX_ENDPOINT_KM = 45


def read_rules(path=RULE_PATH):
    from tools.parcel_tolima import load_tolima_rules
    rules = json.loads(Path(path).read_text(encoding="utf-8"))
    if path == RULE_PATH:
        rules["entries"].extend(load_tolima_rules())
        rules["entries"].extend(read_json_source(path.with_name("parcel_banggai.json"))["entries"])
        rules["entries"].extend(read_json_source(path.with_name("parcel_papua.json"))["entries"])
        rules["entries"].extend(read_json_source(path.with_name("parcel_archipelagos.json"))["entries"])
    return rules


def shared_seams(masks):
    seams = [
        a.boundary.intersection(b.boundary)
        for i, a in enumerate(masks)
        for b in masks[i + 1 :]
    ]
    lines = [line for seam in seams for line in line_parts(seam)]
    if not lines:
        return []
    return line_parts(sh.line_merge(sh.union_all(lines)))


def km_distance(a, b):
    longitude_scale = 111.32 * math.cos(math.radians((a.y + b.y) / 2))
    return math.hypot((a.x - b.x) * longitude_scale, (a.y - b.y) * 111.13)


def extend_exterior_ends(lines, parent):
    """Extend source junctions at the edge only across a small outline discrepancy."""
    endpoints = Counter(tuple(line.coords[i]) for line in lines for i in (0, -1))
    boundary = parent.boundary
    extended = []
    for line in lines:
        points = list(line.coords)
        for end in (0, -1):
            endpoint = Point(points[end])
            if endpoints[points[end]] != 1 or not parent.contains(endpoint):
                continue
            nearest = nearest_points(endpoint, boundary)[1]
            distance = endpoint.distance(nearest)
            if distance and km_distance(endpoint, nearest) <= MAX_ENDPOINT_KM:
                # Pass through the outline before noding it. Computing a
                # clipped endpoint separately could leave a floating-point
                # gap between the seam and its intended boundary.
                factor = 1 + .01 / distance
                outside = (
                    endpoint.x + factor * (nearest.x - endpoint.x),
                    endpoint.y + factor * (nearest.y - endpoint.y),
                )
                if end == 0:
                    points.insert(0, outside)
                else:
                    points.append(outside)
        extended.append(LineString(points))
    return extended


def source_label(face, masks):
    hits = [face.intersection(mask).area for mask in masks]
    if max(hits) > 0:
        return max(range(len(masks)), key=lambda i: (hits[i], -i))
    return min(range(len(masks)), key=lambda i: (face.distance(masks[i]), i))


def transfer_detached(pieces, source, target, small):
    if small.boundary.intersection(pieces[target].boundary).length <= 1e-9:
        return False
    new_target = sh.coverage_union_all([pieces[target], small])
    remaining = [p for p in sh.get_parts(pieces[source]) if not p.equals(small)]
    new_source = sh.coverage_union_all(remaining)
    if not new_source.is_valid or not new_target.is_valid:
        return False
    if sh.get_num_geometries(new_target) > sh.get_num_geometries(pieces[target]):
        return False
    pieces[source], pieces[target] = new_source, new_target
    return True


def join_faces_by_source(faces, masks, reviewed=()):
    groups = [[] for _ in masks]
    for face in faces:
        groups[source_label(face, masks)].append(face)
    pieces = [sh.coverage_union_all(group) if group else sh.Polygon() for group in groups]
    for source, target, point, limit in reviewed:
        components = sorted(sh.get_parts(pieces[source]), key=lambda p: -p.area)
        candidates = [part for part in components[1:] if part.contains(point)]
        if len(candidates) != 1 or area_km2(candidates[0]) > limit or not transfer_detached(
            pieces, source, target, candidates[0]
        ):
            raise ValueError(f"Reviewed detached face no longer matches at {point}")

    # A small face from a source coastline or shared outline discrepancy can
    # sit on the wrong side of an otherwise continuous child. Reattach only
    # a detached piece that shares an actual segment with another sibling.
    for _ in range(len(pieces)):
        moved = False
        for i, geometry in enumerate(pieces):
            components = sorted(sh.get_parts(geometry), key=lambda p: -p.area)
            if len(components) <= 1:
                continue
            largest = components[0]
            for small in components[1:]:
                if area_km2(small) > min(500, max(10, .05 * area_km2(largest))):
                    continue
                shared = [
                    (small.boundary.intersection(other.boundary).length, j)
                    for j, other in enumerate(pieces)
                    if i != j and not other.is_empty
                ]
                if not shared:
                    continue
                length, target = max(shared)
                if length <= 1e-9:
                    continue
                moved = transfer_detached(pieces, i, target, small) or moved
        if not moved:
            break
    return pieces


def partition(parent, regions, reviewed_fragments=(), detached_regions=()):
    masks = [shape(region["geometry"]) for region in regions]
    if parent.is_empty or len(masks) < 2 or not parent.is_valid or any(
        not mask.is_valid or mask.is_empty for mask in masks
    ):
        raise ValueError("Invalid source or parcel")
    seam_lines = shared_seams(masks)
    groups = [[] for _ in masks]
    indices = {row["suffix"]: i for i, row in enumerate(regions)}
    reviewed = [
        (indices[row["from"]], indices[row["to"]], Point(row["anchor"]), row["max_area_km2"])
        for row in reviewed_fragments
    ]
    applied = 0
    components = sorted(sh.get_parts(parent), key=area_km2, reverse=True)
    # Apply internal seams on the main landmass. Entire existing detached
    # islands belong to the region covering them best, even if a modern
    # statistical boundary crosses their coast.
    for component in components[1:]:
        groups[source_label(component, masks)].append(component)
    for component in components[:1]:
        # All local boundaries are noded together so siblings share cut vertices.
        relevant = [line for line in seam_lines if line.distance(component) < .5]
        cuts = extend_exterior_ends(relevant, component)
        if not cuts or area_km2(component) < 500:
            groups[source_label(component, masks)].append(component)
            continue
        faces = [
            face for face in polygonize(sh.union_all([component.boundary, *cuts]))
            if component.covers(face.representative_point())
        ]
        if not faces or abs(sum(face.area for face in faces) - component.area) > 1e-10:
            raise ValueError("Interior seams did not partition the parcel")
        local = [row for row in reviewed if component.contains(row[2])]
        applied += len(local)
        for group, geometry in zip(groups, join_faces_by_source(faces, masks, local)):
            if not geometry.is_empty:
                group.append(geometry)

    if applied != len(reviewed):
        raise ValueError("Reviewed detached face was not found")
    if any(not group for group in groups):
        raise ValueError("One or more source regions did not receive a child")
    children = [sh.coverage_union_all(group) for group in groups]
    # At a point contact, two valid components can have different vertex
    # sequences. Re-node those components before checking the exact footprint.
    for index, child in enumerate(children):
        if not child.is_valid:
            children[index] = sh.union_all(groups[index])
    # Reviewed major islands and large source-region components can be
    # independent editing units. Claim the entire containing component by
    # its interior anchor. No new shoreline or land division is drawn.
    child_masks = list(masks)
    for row in detached_regions:
        source = indices[row["from"]]
        anchor = Point(row["anchor"])
        parts = list(sh.get_parts(children[source]))
        matches = [part for part in parts if part.contains(anchor)]
        if len(parts) < 2 or len(matches) != 1:
            raise ValueError(f"Ambiguous independent component {row['suffix']}")
        selected = matches[0]
        area = area_km2(selected)
        if not row["min_area_km2"] <= area <= row["max_area_km2"]:
            raise ValueError(f"Independent component area changed {row['suffix']}")
        children[source] = sh.coverage_union_all([part for part in parts if not part.equals(selected)])
        children.append(selected)
        child_masks.append(masks[source])
    validate_partition([parent], children, new_faces=len(children) - 1)

    parent_area = area_km2(parent)
    small_limit = min(500, parent_area / 200)
    for index, (child, mask, region) in enumerate(zip(children, child_masks, [*regions, *detached_regions])):
        # A child must have substantial land and principally follow its source.
        # A whole source island already passed its individual area range.
        # Apply the general floor only to parcels created by a new cut.
        if index < len(regions) and area_km2(child) < small_limit:
            raise ValueError(f"Unexpectedly small child {region['suffix']}")
        if child.intersection(mask).area < .75 * child.area:
            raise ValueError(f"Child outside its source region {region['suffix']}")
        anchor = Point(region["anchor"])
        if not child.covers(anchor):
            raise ValueError(f"Anchor outside child {region['suffix']}")
    return children


def partition_components(parent, regions):
    """Group existing whole islands. A reviewed remainder may retain adjacent islets."""
    parts = list(sh.get_parts(parent))
    if not parent.is_valid or len(parts) < len(regions) or len(regions) < 2:
        raise ValueError("Insufficient separate islands for the requested groups")
    groups = [[] for _ in regions]
    unclaimed = set(range(len(parts)))
    remainder = None
    for index, region in enumerate(regions):
        if region.get("keep_remaining"):
            if remainder is not None:
                raise ValueError("More than one remainder for a multipart parcel")
            remainder = index
        for anchor in region["component_anchors"]:
            point = Point(anchor)
            hits = [i for i in unclaimed if parts[i].contains(point)]
            if len(hits) != 1:
                raise ValueError(f"Missing or overlapping island anchor for {region['suffix']}: {anchor}")
            groups[index].append(parts[hits[0]])
            unclaimed.remove(hits[0])
    if unclaimed:
        if remainder is None:
            raise ValueError("Unassigned components in reviewed island partition")
        groups[remainder].extend(parts[i] for i in sorted(unclaimed))
    children = [sh.coverage_union_all(group) for group in groups]
    for child, region in zip(children, regions):
        low, high = region["area_range_km2"]
        if child.is_empty or not low <= area_km2(child) <= high:
            raise ValueError(f"Changed island extent for {region['suffix']}")
    validate_partition([parent], children, new_faces=len(children) - 1)
    return children


def child_definitions(rule):
    return [*rule["regions"], *rule.get("detached_regions", ())]


def child_ids(rule):
    base = rule["parent"]
    return [base + "__SPLIT_" + row["suffix"] for row in child_definitions(rule)]


def component_rules(scope):
    """Late subdivisions use the already recovered coastline and historical state boundaries."""
    from tools.repair_mexico_parcels import SPLIT_PATH
    if scope not in SCENARIOS or scope == "rcw_1919":
        return []
    paths = (SPLIT_PATH, RULE_PATH.with_name("parcel_remote_islands.json"))
    return [rule for path in paths for rule in read_json_source(path)["entries"]
            if scope in rule["maps"]]


def mainland_rules(scope):
    from tools.parcel_cartagena import load_cartagena_rules
    if scope not in SCENARIOS or scope == "rcw_1919":
        return []
    path = RULE_PATH.with_name("parcel_aceh_sulawesi.json")
    entries = read_json_source(path)["entries"] + load_cartagena_rules()
    return [rule for rule in entries if scope in rule["maps"]]


def component_lineage(scope):
    changes = {rule.get("parents_by_map", {}).get(scope, rule["parent"]): child_ids(rule)
               for rule in component_rules(scope)}
    return flattened_splits(changes, {row["parent"]: child_ids(row) for row in mainland_rules(scope)})


def split_components(topology, scope, registry):
    """Separate existing islands before cutting regency seams on their mainland."""
    mainland = mainland_rules(scope)
    upcoming = {row["parent"]: child_ids(row) for row in mainland}
    outer, first = refine(topology, scope, registry, rules=component_rules(scope), later_splits=upcoming)
    inner, second = refine(topology, scope, registry, rules=mainland) if mainland else ({}, [])
    intermediate = inner.keys() & set(first)
    lineage = flattened_splits(outer, inner)
    # Opening rights always come from a parent present at the start of this
    # transaction. Keep intermediate IDs as save aliases, never as owners.
    active = {key: ids for key, ids in lineage.items() if key not in intermediate}
    aliases = {key: lineage[key] for key in sorted(intermediate)}
    return active, aliases, (set(first) | set(second)) - intermediate


def split_canvas_group(canvas, parcels):
    # Prepare every source partition before updating rows. Adjacent parent
    # parcels with reviewed simultaneous cuts must be encoded together, so
    # their shared original edge is noded once on both sides.
    prepared = []
    for parent, rule in parcels:
        original = canvas.shape(parent)
        if rule.get("whole_components"):
            faces = partition_components(original, rule["regions"])
        else:
            faces = partition(original, rule["regions"], rule.get("reviewed_fragments", ()),
                              rule.get("detached_regions", ()))
        prepared.append((parent, rule, original, child_ids(rule), faces))

    indices, faces, original, spans, result = [], [], [], [], {}
    for parent, rule, footprint, children, pieces in prepared:
        old_index = canvas.indices.pop(parent)
        child_indices = [old_index]
        source = canvas.rows[old_index]
        props = deepcopy(source["properties"])
        for _ in children[1:]:
            child_indices.append(len(canvas.rows))
            canvas.rows.append({"type": "Polygon", "properties": {}, "arcs": []})
            if "computed_neighbors" in canvas.political:
                canvas.political["computed_neighbors"].append([])
        for i, child, region in zip(child_indices, children, child_definitions(rule)):
            properties = deepcopy(props)
            properties.update(id=child, name=region["en"], name_en=region["en"], name_zh=region["zh"])
            properties["aliases"] = list(dict.fromkeys([*props.get("aliases", []), props.get("name", parent)]))
            canvas.rows[i]["properties"] = properties
            if "id" in source:
                canvas.rows[i]["id"] = child
            canvas.indices[child] = i
        spans.append((len(faces), len(faces) + len(pieces)))
        indices.extend(child_indices)
        faces.extend(pieces)
        original.append(footprint)
        result[parent] = children

    _, neighbours = external_arcs(canvas.rows, indices, canvas.arc_users)
    neighbours_before = {
        feature_id(row): _decode_geometry(canvas.topology, row)
        for row, _ in neighbours.values()
    }

    def validate(decoded):
        validate_partition(original, decoded, new_faces=len(decoded) - len(original))
        for footprint, (start, stop) in zip(original, spans):
            validate_partition([footprint], decoded[start:stop], new_faces=stop - start - 1)

    apply_geometry_group(canvas.topology, canvas.rows, canvas.shapes, indices, faces, canvas.arc_users,
                         validate=validate, node_edges=node_intersections)
    for neighbour, _ in neighbours.values():
        fid = feature_id(neighbour)
        before = neighbours_before[fid]
        if before.is_valid:
            after = _decode_geometry(canvas.topology, neighbour)
            if not after.is_valid or before.symmetric_difference(after).area > AREA_TOLERANCE:
                raise ValueError(f"Subdivision changed the exterior neighbour {fid}")
        canvas.shapes.pop(canvas.indices[fid], None)
    canvas.changed.update(indices)
    return result


def split_canvas(canvas, parent, rule):
    return split_canvas_group(canvas, [(parent, rule)])[parent]


def refine(topology, scope, registry, *, rules=None, later_splits=None):
    """In-place geometry edit, returning pending lineage and changed child IDs."""
    canvas = PoliticalCanvas(topology)
    splits = {}
    pending = {}
    for rule in (rules if rules is not None else read_rules()["entries"]):
        if scope not in rule["maps"]:
            continue
        parent = rule.get("parents_by_map", {}).get(scope, rule["parent"])
        children = child_ids(rule)
        if parent not in canvas.indices and all(
                child in canvas.indices or (
                    later_splits and later_splits.get(child)
                    and all(fid in canvas.indices for fid in later_splits[child])
                ) for child in children):
            continue
        if parent not in canvas.indices or any(child in canvas.indices for child in children):
            raise ValueError(f"{scope}/{parent}: missing parent or incomplete replacement")
        pending.setdefault(rule.get("joint_batch", parent), []).append((parent, rule))
    for batch, parcels in pending.items():
        try:
            splits.update(split_canvas_group(canvas, parcels))
        except (ValueError, sh.errors.GEOSException) as exc:
            raise ValueError(f"{scope}/{batch}: {exc}") from exc
    if splits:
        if "political_precision_feature_ids" in topology:
            topology["political_precision_feature_ids"] = [
                child for parent in topology["political_precision_feature_ids"]
                for child in splits.get(parent, [parent])
            ]
        canvas.update_neighbors()
        _compact_arcs(topology)
    return splits, [feature_id(canvas.rows[i]) for i in sorted(canvas.changed)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", action="append", choices=SCENARIOS)
    parser.add_argument("--check", action="store_true", help="Fail when reviewed subdivisions remain")
    args = parser.parse_args()
    pending = 0
    for scope in args.scope or SCENARIOS:
        topology = read_json_source(topology_path(scope))
        splits, changed = refine(topology, scope, registries(scope), later_splits=component_lineage(scope))
        print(f"{scope}: {len(splits)} parents, {len(changed)} child parcels", flush=True)
        pending += len(splits)
    return int(args.check and pending > 0)


if __name__ == "__main__":
    raise SystemExit(main())
