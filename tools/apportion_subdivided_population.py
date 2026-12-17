"""Offline migration of the existing GHSL statistical units onto the drawing map.

Only a complete source rebuild can move the statistical boundaries of existing
IDs. New subdivisions share the former parent's observations using the checked
in count tiles as weights. The statistical source hash and method are retained
separately from the display topology used for the join. No raster is modified.
"""
from __future__ import annotations

import argparse
from collections import Counter
from functools import lru_cache
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import numpy as np
import shapely as sh

from map_builder.population_spatial import CRS_NAME, prepare_features, project_geometry, read_json, sha256, write_json
from tools.refine_political_boundaries import sector_lineage, sector_rules, topology_path

LAYER = ROOT / "data/thematic_layers/population/ghsl_population_2020_v1"
METHOD = "parent_total_weighted_by_published_5km_ghsl_counts"


def apportion(total, weights):
    if not weights or min(weights) < 0 or not all(map(math.isfinite, weights)):
        raise ValueError("Invalid allocation weights")
    summed = math.fsum(weights)
    if not summed:
        if total == 0:
            return [0.] * len(weights)
        raise ValueError("No published observation for a nonzero total")
    values = [total * (weight / summed) for weight in weights]
    # Let the largest observation absorb any floating point remainder.
    index = weights.index(max(weights))
    values[index] = total - math.fsum(values[:index] + values[index + 1:])
    if min(values) < 0 or not math.isclose(math.fsum(values), total, rel_tol=1e-13):
        raise ValueError("Failed to conserve the parent total")
    return values


@lru_cache(maxsize=64)
def populated_cells(url):
    tile = read_json(ROOT / url)
    if tile["crs"] != CRS_NAME or tile["cell_size_m"] != 5000:
        raise ValueError(f"Unexpected detail grid for {url}")
    # Rows run southward from the top-left corner. Missing cells and cells
    # with zero inhabitants contribute no count. Neither implies coverage.
    counts = np.asarray([(idx, n) for idx, n, _ in tile["cells"] if n > 0]).reshape(-1, 2)
    left, _, _, top = tile["bounds"]
    size = tile["cell_size_m"]
    rows, cols = np.divmod(counts[:, 0].astype(int), tile["width"])
    x, y = left + cols * size, top - rows * size
    boxes = sh.box(x, y - size, x + size, y)
    return sh.STRtree(boxes), counts[:, 1] / (size * size)


def count_weight(pieces, tiles, tile_index):
    total = 0.
    for piece, multiplicity in pieces:
        for idx in sorted(tile_index.query(piece, predicate="intersects")):
            tree, counts_per_m2 = populated_cells(tiles[idx]["url"])
            hits = tree.query(piece, predicate="intersects")
            if len(hits):
                area = sh.area(sh.intersection(piece, tree.geometries[hits]))
                total += float(area @ counts_per_m2[hits]) / multiplicity
    return total


def split_observations(fid, source, children, weights, areas):
    if source["status"] not in ("ok", "partial_coverage"):
        raise ValueError(f"Unmeasured parent {fid}")
    if not children or len(set(children)) != len(children) or fid in children:
        raise ValueError(f"Invalid subdivision IDs for {fid}")
    if len(weights) != len(children) or len(areas) != len(children) or min(areas) <= 0:
        raise ValueError(f"Missing land or weights for {fid}")
    people = apportion(source["population"], weights)
    land = apportion(source["land_area_km2"], areas)
    return {child: {
        "population": population, "land_area_km2": area,
        "density": population / area if source["status"] == "ok" else None,
        "coverage_fraction": source["coverage_fraction"], "status": source["status"],
        "source_epoch": source["source_epoch"], "statistical_parent_id": fid,
        "population_estimation_method": METHOD,
    } for child, population, area in zip(children, people, land)}


def pending_splits(lineage, rows, previous):
    """Accept an untouched parent or a fully recorded earlier migration."""
    pending = {}
    for parent, ids in lineage.items():
        present = set(ids).intersection(rows)
        if parent in rows and not present and parent not in previous:
            pending[parent] = ids
        elif (parent in rows or present != set(ids) or previous.get(parent, {}).get("children") != ids
              or any(rows[fid].get("statistical_parent_id") != parent for fid in ids)):
            raise ValueError(f"Incomplete statistical subdivision for {parent}")
    return pending


def migrate(scope, descriptor, audit, rules, tiles, lakes):
    path = ROOT / descriptor["features_url"]
    doc = read_json(path)
    target = sha256(topology_path(scope))
    rows = doc["features"]
    if doc["geometry_version"] != descriptor["geometry_version"]:
        raise ValueError(f"{scope}: inconsistent input version")
    if doc["geometry_version"] == target:
        print(scope, "already registered", flush=True)
        return None
    topo = read_json(topology_path(scope))
    geometries = topo["objects"]["political"]["geometries"]
    core = {row["properties"]["id"] for row in geometries}
    migration = dict(audit.get("subdivisions", {}))
    splits = pending_splits(sector_lineage(scope, rules), rows, migration)
    children = {c for parts in splits.values() for c in parts}
    if not set(splits) <= rows.keys() or children & rows.keys() or core - rows.keys() != children:
        raise ValueError(f"{scope}: expected exactly the pre-subdivision statistical units")
    if len(rows.keys() - core - splits.keys()) != descriptor.get("extra_feature_count", 0):
        raise ValueError(f"{scope}: unexpected retired IDs")
    # Limit the overlay to these parcels and their known overlapping neighbors.
    relevant = set(children)
    for pair in audit["overlap_pairs"]:
        if pair["a"] in splits or pair["b"] in splits:
            relevant.update((pair["a"], pair["b"]))
    subset = [row for row in geometries if row["properties"]["id"] in relevant]
    sliced = {**topo, "objects": {"political": {"geometries": subset}}}
    entries, _ = prepare_features(sliced, lakes)
    by_id = {entry["id"]: entry for entry in entries}
    index = sh.STRtree([sh.box(*tile["bounds"]) for tile in tiles])
    previous = doc.get("statistical_geometry_version", doc["geometry_version"])
    totals = {field: math.fsum(r[field] or 0 for r in rows.values()) for field in ("population", "land_area_km2")}
    for parent, ids in sorted(splits.items()):
        source = rows.pop(parent)
        weights = [count_weight(by_id[fid]["pieces"], tiles, index) for fid in ids]
        areas = [by_id[fid]["weighted_area_m2"] for fid in ids]
        rows.update(split_observations(parent, source, ids, weights, areas))
        migration[parent] = {"children": ids, "source": source, "population_weights": weights, "area_weights_m2": areas}
    for field, expected in totals.items():
        if not math.isclose(math.fsum(r[field] or 0 for r in rows.values()), expected, rel_tol=1e-13):
            raise ValueError(f"{scope}: changed {field} total")
    doc.update(geometry_version=target, statistical_geometry_version=previous, feature_count=len(rows))
    descriptor.update(geometry_version=target, statistical_geometry_version=previous,
                      feature_count=len(rows), core_feature_count=len(core))
    audit.update(status_counts=dict(Counter(row["status"] for row in rows.values())),
                 geometry_sha256=target, statistical_geometry_version=previous,
                 subdivision_method=METHOD, subdivisions=migration)
    print(scope, len(splits), "parents →", len(children), "children. Population and land area conserved.", flush=True)
    return doc


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    layer, audit = [read_json(LAYER / name) for name in ("manifest.json", "audit.json")]
    lakes = [project_geometry(sh.geometry.shape(f["geometry"]))
             for f in read_json(ROOT / layer["provenance"]["land_mask_url"])["features"]]
    if any(not p.is_valid for p in lakes):
        raise ValueError("Invalid lake mask")
    rules = sector_rules()
    updates = {}
    for scope, descriptor in layer["scenarios"].items():
        updated = migrate(scope, descriptor, audit["scenarios"][scope], rules,
                          layer["raster"]["detail_tiles"], lakes)
        if updated:
            updates[ROOT / descriptor["features_url"]] = updated
    if updates and args.write:
        # Validate all four maps before touching any published file.
        for path, payload in updates.items():
            write_json(path, payload)
        layer["provenance"]["drawing_boundary_update"] = {
            "method": METHOD, "weight_resolution_m": 5000,
            "description": "The geometry version identifies the display join. Population and land area for retained IDs "
                           "use the preceding statistical geometry. Children conserve parent totals, with population "
                           "weighted by intersected count cells and area by lake-masked equal-area shares. "
                           "Coverage status is inherited. The original overlap and partition audits describe the "
                           "statistical source. A full 1 km rebuild supersedes this allocation."
        }
        write_json(LAYER / "audit.json", audit)
        write_json(LAYER / "manifest.json", layer)


if __name__ == "__main__":
    main()
