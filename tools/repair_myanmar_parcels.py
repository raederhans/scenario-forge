"""Move reviewed uninhabited Myanmar township-cut remnants into contiguous parcels.

The reviewed fragments were created by clipping a coarse state outline with
the original ADM3 township polygons. Only matching opening rights are
eligible, and the outer footprint of all affected faces is conserved.
"""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path

import shapely as sh

from map_builder.json_source import read_json_source
from map_builder.regional_geometry import _compact_arcs
from tools.apply_european_river_transfers import point_rows
from tools.cartographic_geometry import PoliticalCanvas
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2, boundary_length
from tools.refine_political_boundaries import DATA, topology_path
from tools.repair_parcel_fragments import political_key


RULES_PATH = Path(__file__).resolve().parents[1] / "data/scenario-rules/myanmar_parcels.json"


def repair_myanmar_parcels(topology, scope, registry, *, rules=None, sites=None):
    """Apply reviewed interior boundary changes and return the topology and report."""
    rules = read_json_source(RULES_PATH)["entries"] if rules is None else rules
    active = [rule for rule in rules if scope in rule["maps"]]
    report = {"changed_ids": [], "repairs": []}
    if not active:
        return topology, report

    canvas = PoliticalCanvas(topology)
    if sites is None:
        sites = point_rows(DATA, topology_path(scope).parent)
    protected = sh.STRtree([sh.Point(point) for point in sites])
    transfers = defaultdict(list)
    taken = defaultdict(list)

    # Resolve every pin before any changes. The source and target must still
    # have the opening rights and the actual shared edge that were reviewed.
    for rule in active:
        source, target = rule["source"], rule["target"]
        anchor = sh.Point(rule["anchor"])
        expected = (rule["owner"], rule["controller"], frozenset(rule["cores"]))
        if (political_key(registry, source) != expected
                or political_key(registry, target) != expected):
            raise ValueError(f"Myanmar fragment opening rights changed: {source}/{target}")
        if source not in canvas.indices or target not in canvas.indices:
            raise ValueError(f"Myanmar fragment parcel missing: {source}/{target}")

        donor = canvas.shape(source)
        recipient = canvas.shape(target)
        if recipient.covers(anchor) and not donor.covers(anchor):
            continue

        candidates = [part for part in sh.get_parts(donor) if part.contains(anchor)]
        if len(candidates) != 1 or recipient.covers(anchor):
            raise ValueError(f"Myanmar fragment anchor changed: {source} at {rule['anchor']}")
        piece = candidates[0]
        if piece.equals(max(sh.get_parts(donor), key=area_km2)):
            raise ValueError(f"Myanmar fragment identifies the main parcel: {source}")
        if any(piece.equals(other) for other in taken[source]):
            raise ValueError(f"Myanmar fragment is listed twice: {source}")
        cell_area = area_km2(piece)
        low, high = rule["area_range_km2"]
        if not low <= cell_area <= high or len(protected.query(piece, predicate="intersects")):
            raise ValueError(f"Myanmar fragment footprint or protected site changed: {source}")
        shared_km = boundary_length(piece.boundary.intersection(recipient.boundary)) / 1000
        if (shared_km < rule["min_shared_km"]
                or piece.intersection(recipient).area > AREA_TOLERANCE):
            raise ValueError(f"Myanmar fragment shared edge changed: {source}/{target}")

        taken[source].append(piece)
        transfers[target].append(piece)
        report["repairs"].append({
            "from": source,
            "to": target,
            "point": list(rule["anchor"]),
            "km2": cell_area,
            "shared_km": shared_km,
            "owner": expected[0],
        })

    if not report["repairs"]:
        return topology, report

    ids = sorted(set(taken) | set(transfers))
    replacements = []
    for fid in ids:
        original = canvas.shape(fid)
        retained = [
            part for part in sh.get_parts(original)
            if not any(part.equals(piece) for piece in taken.get(fid, ()))
        ]
        if not retained:
            raise ValueError(f"Myanmar fragment would erase a parcel: {fid}")
        combined = sh.union_all([*retained, *transfers.get(fid, ())])
        if sh.get_num_geometries(combined) > len(retained):
            raise ValueError(f"Myanmar fragment would add a detached component: {fid}")
        replacements.append(combined)

    # Publish all matching-ownership moves together. PoliticalCanvas checks
    # complete coverage, no new overlaps, component count and exterior arcs.
    if canvas.replace(ids, replacements):
        canvas.update_neighbors()
        _compact_arcs(topology)
        report["changed_ids"] = ids
    else:
        raise ValueError("Myanmar fragment replacements unexpectedly made no changes")
    return topology, report
