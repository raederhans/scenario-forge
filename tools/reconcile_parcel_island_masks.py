"""Update only the physical and named-water masks touched by restored islands."""
from __future__ import annotations

import argparse
from collections import defaultdict
from copy import deepcopy
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shapely
from shapely.affinity import affine_transform
from shapely.geometry import GeometryCollection, Polygon, mapping, shape
from shapely.geometry.polygon import orient
from shapely.strtree import STRtree

from map_builder.regional_geometry import _absolute_topology, _compact_arcs, _decode_geometry
from tools.fill_political_coverage_gaps import area_km2, polygons, ring_coordinates
from tools.restore_parcel_islands import (
    AREA_TOLERANCE, polygonal, read, source_inventory,
)

MAX_ARC_POINTS = 512


def footprint_from_inventory(report, inventory=None):
    """Supply the full-scope reviewed footprint to a primary physical topology."""
    inventory = source_inventory() if inventory is None else inventory
    wanted = set(report["changed_ids"])
    return polygonal(shapely.union_all([shape(feature["geometry"])
                                      for feature in inventory["features"]
                                      if feature["properties"]["id"] in wanted]))


def restored_footprint(topology, report):
    """Read the result's actual island land, including its post-restore coast."""
    wanted = set(report["changed_ids"])
    return polygonal(shapely.union_all([
        _decode_geometry(topology, row)
        for row in topology["objects"]["political"]["geometries"]
        if row["properties"]["id"] in wanted
    ]))


def snap_to_grid(geometry, transform):
    if transform is None or geometry.is_empty:
        return geometry
    sx, sy = transform["scale"]
    tx, ty = transform["translate"]
    grid = affine_transform(geometry, [1 / sx, 0, 0, 1 / sy, -tx / sx, -ty / sy])
    grid = shapely.set_precision(polygonal(grid), 1.0, mode="valid_output")
    return polygonal(affine_transform(grid, [sx, 0, 0, sy, tx, ty]))


class MaskEditor:
    def __init__(self, topology):
        self.original = topology
        self.transform = topology.get("transform")
        self.absolute = _absolute_topology(topology)
        self.original_arc_count = len(topology["arcs"])

    def ring(self, coordinates):
        points = [list(xy[:2]) for xy in coordinates]
        if len(points) < 4 or points[0] != points[-1]:
            raise ValueError("New mask ring must close")
        references = []
        step = MAX_ARC_POINTS - 1
        for start in range(0, len(points) - 1, step):
            references.append(len(self.absolute["arcs"]))
            self.absolute["arcs"].append(points[start:min(start + MAX_ARC_POINTS, len(points))])
        return references

    def polygon(self, geometry):
        p = orient(geometry, sign=-1)
        return [self.ring(p.exterior.coords), *[self.ring(hole.coords) for hole in p.interiors]]

    def polygon_rows(self, object_name):
        entries, geometries = [], []
        for i, row in enumerate(self.absolute["objects"][object_name]["geometries"]):
            groups = [row["arcs"]] if row["type"] == "Polygon" else row["arcs"]
            for j, rings in enumerate(groups):
                entries.append((i, j))
                coords = [ring_coordinates(self.absolute, refs) for refs in rings]
                if not coords or len(set(map(tuple, coords[0]))) < 3:
                    geometries.append(GeometryCollection())
                    continue
                holes = [ring for ring in coords[1:] if len(set(map(tuple, ring))) >= 3]
                geometries.append(polygonal(Polygon(coords[0], holes)))
        return entries, geometries

    def replace_parts(self, object_name, changes, extra=()):
        rows = self.absolute["objects"][object_name]["geometries"]
        next_rows = []
        for i, row in enumerate(rows):
            groups = [row["arcs"]] if row["type"] == "Polygon" else row["arcs"]
            next_groups = []
            for j, rings in enumerate(groups):
                replacement = changes.get((i, j))
                if replacement is None:
                    next_groups.append(rings)
                else:
                    next_groups.extend(self.polygon(p) for p in replacement)
            if not next_groups:
                continue
            if len(next_groups) == 1:
                row["type"], row["arcs"] = "Polygon", next_groups[0]
            else:
                row["type"], row["arcs"] = "MultiPolygon", next_groups
            next_rows.append(row)
        if extra:
            if len(rows) == 1 and len(next_rows) == 1:
                old = next_rows[0]
                groups = [old["arcs"]] if old["type"] == "Polygon" else old["arcs"]
                old["type"] = "MultiPolygon"
                old["arcs"] = [*groups, *[self.polygon(p) for p in extra]]
            else:
                next_rows.extend({"type": "Polygon", "arcs": self.polygon(p)} for p in extra)
        self.absolute["objects"][object_name]["geometries"] = next_rows

    def finish(self):
        if not self.transform:
            _compact_arcs(self.absolute)
            return self.absolute
        # Only append newly encoded mask arcs to the existing integer grid.
        # Every old quantized arc and point retains its original representation.
        result = deepcopy(self.original)
        result["objects"] = self.absolute["objects"]
        sx, sy = self.transform["scale"]
        tx, ty = self.transform["translate"]
        for arc in self.absolute["arcs"][self.original_arc_count:]:
            previous = (0, 0)
            encoded = []
            for lon, lat in arc:
                coord = (round((lon - tx) / sx), round((lat - ty) / sy))
                encoded.append([coord[0] - previous[0], coord[1] - previous[1]])
                previous = coord
            result["arcs"].append(encoded)
        # Point/MultiPoint coordinates are not arcs and still use integer
        # positions in the quantized result.
        def preserve_points(new, old):
            if old.get("type") in {"Point", "MultiPoint"}:
                new["coordinates"] = deepcopy(old["coordinates"])
            for a, b in zip(new.get("geometries", ()), old.get("geometries", ())):
                preserve_points(a, b)
        for name in result["objects"]:
            if name not in {"land", "ocean", "water_regions", "scenario_water",
                            "land_mask", "context_land_mask", "scenario_coastline"}:
                preserve_points(result["objects"][name], self.original["objects"][name])
        _compact_arcs(result)
        return result


def union_groups(existing, footprint):
    """Group only existing polygon parts connected by a proposed island."""
    candidates = list(polygons(footprint))
    tree = STRtree(existing)
    groups = []
    for candidate in candidates:
        links = {int(i) for i in tree.query(candidate, predicate="intersects")}
        candidate_group = {"links": links, "land": [candidate]}
        retained = []
        for group in groups:
            if links & group["links"]:
                candidate_group["links"].update(group["links"])
                candidate_group["land"].extend(group["land"])
            else:
                retained.append(group)
        retained.append(candidate_group)
        groups = retained
    return groups


def augment_land(editor, object_name, footprint):
    entries, existing = editor.polygon_rows(object_name)
    changes, extra = {}, []
    added = []
    for group in union_groups(existing, footprint):
        links = sorted(group["links"])
        old = polygonal(shapely.union_all([existing[i] for i in links]))
        new = polygonal(shapely.union_all(group["land"]))
        fresh = polygonal(new.difference(old))
        if fresh.is_empty or fresh.area <= AREA_TOLERANCE:
            continue
        combined = snap_to_grid(old.union(new), editor.transform)
        if combined.is_empty or not combined.is_valid:
            raise ValueError(f"Restored land produced invalid {object_name} geometry")
        if links:
            changes[entries[links[0]]] = list(polygons(combined))
            changes.update({entries[i]: [] for i in links[1:]})
        else:
            extra.extend(polygons(combined))
        added.append(fresh)
    if changes or extra:
        editor.replace_parts(object_name, changes, extra)
    return {"changed_part_count": len(changes), "added_part_count": len(extra),
            "added_km2": area_km2(shapely.union_all(added))}


def subtract_ocean(editor, footprint):
    """Patch only the spherical ocean's affected land-hole rings.

    The legacy polar/date-line shell contains intentional planar self contacts.
    Its arc references are kept verbatim. Local differences use repaired
    temporary shell copies, and the newly restored island rings are encoded with
    positive winding as ocean holes.
    """
    rows = editor.absolute["objects"]["ocean"]["geometries"]
    removed = []
    extra_water = []
    changed_count = 0
    for row in rows:
        if row["type"] != "Polygon":
            raise ValueError("Unexpected legacy ocean mask geometry")
        rings = row["arcs"]
        shell_coords = ring_coordinates(editor.absolute, rings[0])
        shell = polygonal(Polygon(shell_coords))
        local = polygonal(footprint.intersection(shell))
        if local.is_empty:
            continue
        holes, hole_indices = [], []
        for j, references in enumerate(rings[1:], 1):
            coords = ring_coordinates(editor.absolute, references)
            if len(set(map(tuple, coords))) < 3:
                continue
            holes.append(polygonal(Polygon(coords)))
            hole_indices.append(j)
        changes = {}
        extra = []
        for group in union_groups(holes, local):
            links = sorted(group["links"])
            old = polygonal(shapely.union_all([holes[i] for i in links]))
            new = polygonal(shapely.union_all(group["land"]))
            fresh = polygonal(new.difference(old))
            if fresh.is_empty or fresh.area <= AREA_TOLERANCE:
                continue
            combined = snap_to_grid(old.union(new), editor.transform)
            if combined.is_empty or not combined.is_valid:
                raise ValueError("Invalid restored ocean hole")
            new_holes = []
            for part in polygons(combined):
                ocean_hole = orient(part, sign=1)
                new_holes.append(editor.ring(ocean_hole.exterior.coords))
                for interior in ocean_hole.interiors:
                    # An interior lagoon remains water. Its own D3 polygon
                    # restores the same nesting semantics as the original sea.
                    extra_water.append(orient(Polygon(interior), sign=-1))
            if links:
                changes[hole_indices[links[0]]] = new_holes
                changes.update({hole_indices[i]: [] for i in links[1:]})
            else:
                extra.extend(new_holes)
            removed.append(fresh)
        if changes or extra:
            rows_new = [rings[0]]
            for j, references in enumerate(rings[1:], 1):
                rows_new.extend(changes.get(j, [references]))
            row["arcs"] = [*rows_new, *extra]
            changed_count += len(changes) + len(extra)
    rows.extend({"type": "Polygon", "arcs": editor.polygon(part)} for part in extra_water)
    return {"changed_hole_count": changed_count,
            "removed_km2": area_km2(shapely.union_all(removed)),
            "lagoon_part_count": len(extra_water)}


def clip_external_water(collection, footprint):
    """Subtract the exact reviewed land from intersecting external water rows."""
    result = deepcopy(collection)
    changed = {}
    for feature in result["features"]:
        original = shape(feature["geometry"])
        if not original.is_valid and original.intersects(footprint):
            raise ValueError(f"Existing intersecting named water invalid: {feature['properties']['id']}")
        overlap = original.intersection(footprint)
        if overlap.area <= AREA_TOLERANCE:
            continue
        expected = polygonal(original.difference(footprint))
        if expected.is_empty or not expected.is_valid:
            raise ValueError(f"Island restore would eliminate named water {feature['properties']['id']}")
        feature["geometry"] = mapping(expected)
        changed[feature["properties"]["id"]] = area_km2(overlap)
    return result, changed


def densify_new_edges(geometry, max_step=0.25):
    def densify(ring):
        result = []
        for a, b in zip(ring.coords, list(ring.coords)[1:]):
            dx, dy = b[0] - a[0], b[1] - a[1]
            segments = max(1, math.ceil((max(abs(dx), abs(dy)) - 1e-10) / max_step))
            result.extend((a[0] + dx * step / segments, a[1] + dy * step / segments)
                          for step in range(segments))
        result.append(result[0])
        return result
    return polygonal(shapely.union_all([
        Polygon(densify(p.exterior), [densify(ring) for ring in p.interiors])
        for p in polygons(geometry)
    ]))

def subtract_named_water(editor, object_name, footprint, external=None):
    rows = editor.absolute["objects"][object_name]["geometries"]
    replacements = {}
    removed = {}
    for row in rows:
        original = _decode_geometry(editor.absolute, row)
        if original.is_empty or not original.intersects(footprint):
            continue
        fid = row.get("properties", {}).get("id")
        if not original.is_valid:
            raise ValueError(f"Existing intersecting named water invalid: {fid}")
        overlap = original.intersection(footprint)
        if overlap.area <= AREA_TOLERANCE:
            continue
        expected = polygonal(original.difference(footprint))
        if expected.is_empty:
            raise ValueError(f"Island would consume named water {fid}, type={row.get('properties',{}).get('water_type')}")
        # Existing named water is already densified. Insert linear vertices
        # only where the new clipping edge would exceed the 0.25° contract.
        # Keep every old source coordinate on unaffected edges.
        result = snap_to_grid(densify_new_edges(expected), editor.transform)
        if result.is_empty or not result.is_valid:
            raise ValueError(f"Invalid restored named water {fid}")
        if not editor.transform and result.symmetric_difference(expected).area > max(1e-8, expected.length * 1e-11):
            raise ValueError(f"Water compiler changed unrelated geometry: {fid}")
        # The renderer receives the exact same winding as other named-water
        # features, with long segments linearly densified before encoding.
        result_parts = [editor.polygon(part) for part in polygons(result)]
        row["type"] = "Polygon" if len(result_parts) == 1 else "MultiPolygon"
        row["arcs"] = result_parts[0] if len(result_parts) == 1 else result_parts
        replacements[fid] = result
        removed[fid] = area_km2(overlap)
    updated = None
    source_changes = {}
    if external is not None:
        updated, source_changes = clip_external_water(external, footprint)
        for feature in updated["features"]:
            fid = feature["properties"]["id"]
            if fid in replacements:
                # Use the actual runtime edited geometry (including any
                # quantized mask precision) for the source export.
                feature["geometry"] = mapping(replacements[fid])
    return updated, {"changed_water_ids": sorted(replacements),
                     "external_changed_water_ids": sorted(source_changes),
                     "removed_km2": sum(removed.values()), "removed_by_id_km2": removed}


def reconcile_island_masks(topology, footprint, *, external_water=None):
    """Return (updated topology, updated optional source water, mask report)."""
    if footprint.is_empty:
        return topology, external_water, {}
    editor = MaskEditor(topology)
    footprint = snap_to_grid(footprint, editor.transform)
    report = {"footprint_km2": area_km2(footprint)}
    names = editor.absolute["objects"]
    for name in ("land", "land_mask", "context_land_mask", "scenario_coastline"):
        if name in names:
            report[name] = augment_land(editor, name, footprint)
    if "ocean" in names:
        report["ocean"] = subtract_ocean(editor, footprint)
    water_object = "scenario_water" if "scenario_water" in names else "water_regions"
    updated_water = external_water
    if water_object in names:
        updated_water, report[water_object] = subtract_named_water(editor, water_object, footprint, external_water)
    result = editor.finish()
    return result, updated_water, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--restoration-report", required=True, type=Path)
    parser.add_argument("--from-inventory", action="store_true")
    parser.add_argument("--water-input", type=Path)
    parser.add_argument("--water-output", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--report", required=True, type=Path)
    args = parser.parse_args()
    topology = read(args.input)
    restoration_report = read(args.restoration_report)
    footprint = footprint_from_inventory(restoration_report) if args.from_inventory else restored_footprint(topology, restoration_report)
    external_water = read(args.water_input) if args.water_input else None
    result, water, report = reconcile_island_masks(topology, footprint, external_water=external_water)
    args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    if args.water_output and water is not None:
        args.water_output.write_text(json.dumps(water, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
