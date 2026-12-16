"""Stage lossless repairs of self-touching rings and reviewed shell triangles.

Run python tools/repair_political_arc_spurs.py after any inland seam repair.
The candidate topology and audit are under .runtime/tmp/arc-spurs/<scenario>.
After review, refresh the scenario contracts, political ID rasters and GHSL
statistics from the staged topology. The command never replaces live data.
For base maps, pass --base-topology PATH (repeatable) pointing to the
post-seam file. Staged files go under .runtime/tmp/parcel-base-repair/staged/.
"""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shapely as sh

from map_builder.io.writers import write_json_atomic
from map_builder.json_source import read_json_source, write_runtime_topology_source
from map_builder.regional_geometry import _decode_geometry
from tools.apply_political_feature_merges import feature_id
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, arc_refs, decode_political, polygonal

SCENARIOS = ("hoi4_1936", "hoi4_1939")
BASE_TOPOLOGIES = ("europe_topology.na_v2.json", "europe_topology.runtime_political_v1.json")

# Three distinct tiny shell footprints recur under several historical IDs.
# A matching name alone is not evidence: require the two published resolutions
# and the two independently valid maps to agree on each entire triangle.
REVIEWED_SHELLS = frozenset({
    "GB_SHELL_FB_190", "GB_SHELL_FB_219", "GB_SHELL_FB_248", "GB_SHELL_FB_270",
    "GB_SHELL_FB_273", "GB_SHELL_FB_295", "GB_SHELL_FB_298", "GB_SHELL_FB_320",
    "GB_SHELL_FB_323", "RU_ARCTIC_FB_9175",
})


def load_shell_witnesses(data_root, name):
    """Collect reference geometries by stable ID, never by spatial proximity."""
    def read_surfaces(path):
        source = read_json_source(path)
        if "transform" in source:
            raise ValueError("Shell witnesses must use absolute coordinates")
        return {feature_id(row): _decode_geometry(source, row)
                for row in source["objects"]["political"]["geometries"]
                if feature_id(row) in REVIEWED_SHELLS}

    scenarios = data_root / "scenarios"
    folder = scenarios / name
    sources = {key: read_surfaces(scenarios / key / "runtime_topology.topo.json")
               for key in ("blank_base", "modern_world")}
    sources["coarse"] = read_surfaces(folder / "chunks/political.coarse.r0c0.json")
    detail = sources["detail"] = {}
    for entry in read_json_source(folder / "detail_chunks.manifest.json")["chunks"]:
        if entry["layer"] != "political" or entry["lod"] != "detail":
            continue
        payload = read_json_source(folder / "chunks" / Path(entry["url"]).name)
        for feature in payload["features"]:
            fid = feature_id(feature)
            if fid in REVIEWED_SHELLS:
                if fid in detail:
                    raise ValueError(f"Duplicate detail witness for {fid}")
                detail[fid] = sh.geometry.shape(feature["geometry"])
    return sources


def _endpoints(arcs, ref):
    arc = arcs[ref if ref >= 0 else ~ref]
    return (tuple(arc[0]), tuple(arc[-1])) if ref >= 0 else (tuple(arc[-1]), tuple(arc[0]))


def _cancel_spurs(arcs, ring):
    """Cancel only an arc followed by the very same arc backwards, cyclically."""
    stack = []
    for ref in ring:
        arc = arcs[ref if ref >= 0 else ~ref]
        if all(p == arc[0] for p in arc):
            continue
        if stack and stack[-1] == ~ref:
            stack.pop()
        else:
            stack.append(ref)
    i = 0
    while 2 * i + 1 < len(stack) and stack[i] == ~stack[-1 - i]:
        i += 1
    return stack[i:len(stack) - i]


def _cycles(arcs, ring):
    """Separate closed walks at exact junctions without reversing or splicing arcs."""
    path = []
    positions = {}
    for ref in ring:
        start, end = _endpoints(arcs, ref)
        positions[start] = len(path)
        path.append((start, ref))
        if end in positions:
            index = positions[end]
            cycle = path[index:]
            del path[index:]
            for point, _ in cycle:
                del positions[point]
            refs = _cancel_spurs(arcs, [arc for _, arc in cycle])
            if refs:
                yield refs
    if path:
        raise ValueError("Unclosed walk in a connected ring")


def _split_part(topology, rings):
    """Restore rings only when every enclosed walk has one unambiguous parent."""
    if len(rings) > 1 and not all(rings):
        return None
    cycles = [cycle for ring in rings for cycle in _cycles(topology["arcs"], ring)]
    if len(cycles) <= 1:
        return [[cycle] for cycle in cycles]
    if cycles == rings:
        return [rings]
    surfaces = []
    for cycle in cycles:
        surface, dropped = decode_political(topology, {"type": "Polygon", "arcs": [cycle]})
        if dropped or surface.is_empty or not surface.is_valid:
            return None
        surfaces.append(surface)
    parts = {}
    holes = []
    for i, surface in enumerate(surfaces):
        parents = [j for j, other in enumerate(surfaces) if j != i and other.contains(surface)]
        if not parents:
            parts[i] = [cycles[i]]
        elif len(parents) == 1:
            holes.append((i, parents[0]))
        else:
            return None
    for i, parent in holes:
        if parent not in parts or surfaces[i].exterior.is_ccw == surfaces[parent].exterior.is_ccw:
            return None
        parts[parent].append(cycles[i])
    return list(parts.values())


def _net_edges(surface):
    edges = Counter((a, b) for part in sh.get_parts(surface) for ring in sh.get_rings(part)
                    for a, b in zip(ring.coords, ring.coords[1:]) if a != b)
    return edges - Counter({(b, a): count for (a, b), count in edges.items()})


def _reviewed_triangle(topology, row, before, witnesses):
    fid = feature_id(row)
    if fid not in REVIEWED_SHELLS or not witnesses or row["type"] != "Polygon" or len(row["arcs"]) != 1:
        return None
    arcs, ring = topology["arcs"], row["arcs"][0]
    if not ring or any(len(arcs[i]) != 2 for i in arc_refs(ring)):
        return None
    # Preserve the original order. Each surviving two-point arc was encoded
    # backwards. No sorting, arbitrary joining or new coordinates are allowed.
    refs = [~ref for ref in _cancel_spurs(arcs, ring)]
    if len(refs) != 3 or any(_endpoints(arcs, a)[1] != _endpoints(arcs, b)[0]
                             for a, b in zip(refs, refs[1:] + refs[:1])):
        return None
    candidate = {**row, "arcs": [refs]}
    surface = _decode_geometry(topology, candidate)
    if not surface.is_valid or surface.area <= AREA_TOLERANCE:
        return None
    # Python keeps the preceding endpoint at a discontinuity; topojson-client
    # keeps the following one and D3 closes the walk at its first vertex.
    client = sh.Polygon([_endpoints(arcs, ref)[0] for ref in ring])
    directed = _net_edges(surface)
    reverse = Counter({(b, a): n for (a, b), n in directed.items()})
    surfaces = {"python": before, "client": client}
    for key in ("coarse", "detail", "blank_base", "modern_world"):
        surfaces[key] = witnesses.get(key, {}).get(fid)
    for source, other in surfaces.items():
        if other is None or (source in ("blank_base", "modern_world") and not other.is_valid):
            return None
        # Published layers may normalize the winding of the whole exterior.
        allowed = (directed,) if source in ("python", "client") else (directed, reverse)
        if (_net_edges(other) not in allowed or abs(other.area - surface.area) > AREA_TOLERANCE
                or not polygonal(other).equals(surface)):
            return None
    return candidate


def _candidate(topology, row, before, witnesses):
    arcs = topology["arcs"]
    parts = [row["arcs"]] if row["type"] == "Polygon" else row["arcs"]
    cleaned = []
    for part in parts:
        for ring in part:
            # Disconnected references are decoder-dependent. Only the
            # independently witnessed triangles above can bypass this gate.
            if not ring or any(_endpoints(arcs, a)[1] != _endpoints(arcs, b)[0]
                               for a, b in zip(ring, ring[1:] + ring[:1])):
                candidate = _reviewed_triangle(topology, row, before, witnesses)
                if candidate is None:
                    return None, "disconnected"
                return _verify_candidate(topology, row, before, candidate)
        rings = [_cancel_spurs(arcs, ring) for ring in part]
        split = _split_part(topology, rings)
        if split is None:
            return None, "ambiguous_hole"
        cleaned.extend(split)
    if not cleaned:
        return None, "empty"
    single = len(cleaned) == 1 and row["type"] == "Polygon"
    candidate = {**row, "type": "Polygon" if single else "MultiPolygon",
                 "arcs": cleaned[0] if single else cleaned}
    if candidate == row:
        return None, "unchanged"
    return _verify_candidate(topology, row, before, candidate)


def _without_point_parts(topology, row):
    # A collapsed island may consist of just two copies of one vertex.
    # Shapely cannot construct a LinearRing from it. Exclude only a whole
    # one-ring part whose every coordinate is that exact same vertex.
    if row["type"] != "MultiPolygon":
        return row
    parts = []
    for part in row["arcs"]:
        if len(part) == 1 and part[0]:
            points = {tuple(point) for ref in arc_refs(part) for point in topology["arcs"][ref]}
            if len(points) == 1:
                continue
        parts.append(part)
    return {**row, "arcs": parts}


def _verify_candidate(topology, row, before, candidate):
    arcs = topology["arcs"]
    after, dropped = decode_political(topology, candidate)
    if dropped or after.is_empty or not after.is_valid:
        return None, "invalid"

    # make_valid is an independent check only. Every output coordinate comes
    # from an unchanged input arc, including any exterior shared with a neighbor.
    try:
        original = _decode_geometry(topology, _without_point_parts(topology, row))
        for surface in (before, original):
            if abs(surface.area - after.area) > AREA_TOLERANCE or not polygonal(surface).equals(after):
                return None, "changed_surface"
    except (ValueError, sh.GEOSException):
        return None, "unverifiable"
    removed = set(arc_refs(row["arcs"])) - set(arc_refs(candidate["arcs"]))
    if any(sh.LineString(arcs[i]).intersection(after.boundary).length > 0
           for i in removed if len(arcs[i]) >= 2):
        return None, "shared_boundary"
    return candidate, "repaired"


def repair_arc_spurs(topology, *, witnesses=None):
    if "transform" in topology:
        raise ValueError("Arc spur repair requires absolute coordinates")
    counts = Counter()
    repaired = []
    for row in topology["objects"]["political"]["geometries"]:
        if row.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        before, _ = decode_political(topology, row)
        if before.is_valid:
            continue
        candidate, reason = _candidate(topology, row, before, witnesses)
        counts[reason] += 1
        if candidate:
            row.update(candidate)
            repaired.append(feature_id(row))
    return {"counts": dict(counts), "repaired_ids": repaired}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--scenario", action="append", choices=SCENARIOS)
    source.add_argument("--base-topology", action="append", type=Path)
    args = parser.parse_args()
    if args.base_topology:
        directory = ROOT / ".runtime/tmp/parcel-base-repair/staged"
        for path in args.base_topology:
            target = directory / path.name
            if path.name not in BASE_TOPOLOGIES or path.resolve() == target.resolve():
                parser.error(f"Expected a distinct input named one of {BASE_TOPOLOGIES}")
            topology = read_json_source(path)
            witnesses = (load_shell_witnesses(ROOT / "data", "hoi4_1936")
                         if path.name == "europe_topology.runtime_political_v1.json" else None)
            report = repair_arc_spurs(topology, witnesses=witnesses)
            directory.mkdir(parents=True, exist_ok=True)
            write_json_atomic(target, topology, allow_nan=False, indent=None, separators=(",", ":"))
            write_json_atomic(target.with_suffix(".repairs.json"), report, allow_nan=False, indent=2)
            print(path.name, report["counts"], flush=True)
        return
    for name in args.scenario or SCENARIOS:
        topology = read_json_source(ROOT / "data/scenarios" / name / "runtime_topology.topo.json")
        report = repair_arc_spurs(topology, witnesses=load_shell_witnesses(ROOT / "data", name))
        directory = ROOT / ".runtime/tmp/arc-spurs" / name
        directory.mkdir(parents=True, exist_ok=True)
        write_runtime_topology_source(directory, topology)
        write_json_atomic(directory / "repairs.json", report, allow_nan=False, indent=2)
        print(name, report["counts"], flush=True)


if __name__ == "__main__":
    main()
