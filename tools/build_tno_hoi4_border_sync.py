"""Derive TNO 1962 split rules from the HOI4 border refinements already applied to blank_base.

blank_base shares the HOI4 base geometry, so the HOI4 rule files apply to it exactly. TNO 1962 uses a
roughly ten times denser political topology (its parcel edges sit up to ~0.07° away from the HOI4 ones)
and its own parcel merges, so the HOI4 masks cannot be applied to it directly: they would leave thin
strips along every parcel edge. This tool looks at every TNO parcel that a
blank_base split leaf reaches, finds the leaves (and the ground outside every leaf) that really occupy
it, and cuts it when there are two or more; TNO ground that no blank_base piece covers goes to the
nearest piece, so TNO's edge detail joins its neighbour instead of becoming stray strips. Its own
earlier output is merged back first, so a rerun after the rules are applied gives the same rules.

Run after the blank_base splits are applied; then apply the output with
``tools/apply_hoi4_geometry_splits.py --rules data/scenario-rules/tno_1962.hoi4_border_sync.geometry_splits.json
--migration-output data/feature-migrations/tno_1962_hoi4_border_sync.v1.json``.
"""
from __future__ import annotations

import argparse
import functools
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import shapely
from shapely.geometry import mapping
from shapely.strtree import STRtree

from map_builder.regional_geometry import _absolute_topology, _decode_geometry
from tools.apply_hoi4_geometry_splits import area_km2, entry_parts
from tools.check_scenario_contracts import write_json
from tools.rebuild_polar_assets import read

RULES = ROOT / "data/scenario-rules"
SOURCE_FILES = [
    "hoi4_geometry_splits.json",
    "hoi4_border_refinements.geometry_splits.json",
    "city_districts.geometry_splits.json",
    "hoi4_border_refinements_w4.geometry_splits.json",
    "hoi4_hgo_hotspots.geometry_splits.json",
    "hoi4_hgo_hotspots_2.geometry_splits.json",
    "hoi4_hgo_hotspots_3.geometry_splits.json",
]
OUTPUT = RULES / "tno_1962.hoi4_border_sync.geometry_splits.json"
SOURCES = RULES / "tno_1962.hoi4_border_sync.sources.geojson"
SCENARIO = "tno_1962"
SIMPLIFY_DEGREES = 0.002    # far below the edge offset the nearest-piece split absorbs
STRAY_SHARE = 0.2           # a detached bit smaller than this share of its piece is a resolution artefact
TOUCH_DEGREES = 1e-6
EDGE_MARGIN = 1e-4
SEAM_DEGREES = 1e-5         # about 1 m; closer offsets make GEOS treat the rings as coincident
SAMPLE_DEGREES = 0.005      # boundary sampling for the nearest-piece split; well under the ~0.03–0.07° edge offset
MIN_PIECE_KM2 = 1.0
CORE_DEGREES = 0.005        # a piece must keep ground this far inside its edges: the two resolutions' edge strips do not
LEAF_SHARE = 0.2            # ... and hold this share of its blank_base leaf
PARCEL_SHARE = 0.15         # ... or this share of the TNO parcel
MIN_PARCEL_KM2 = 20.0       # smaller TNO parcels (e.g. San Marino's municipalities) are already finer than the HOI4 lines


def polygonal_km2(geometry):
    polygons = [p for g in getattr(geometry, "geoms", [geometry]) if g.geom_type in {"Polygon", "MultiPolygon"}
                for p in getattr(g, "geoms", [g])]
    return area_km2(shapely.MultiPolygon(polygons)) if polygons else 0.0


def polygonal(geometry):
    polygons = [p for g in getattr(geometry, "geoms", [geometry]) if g.geom_type in {"Polygon", "MultiPolygon"}
                for p in getattr(g, "geoms", [g])]
    return shapely.MultiPolygon(polygons) if polygons else shapely.MultiPolygon()


def overlap_area(a, b):
    try:
        return a.intersection(b).area
    except shapely.errors.GEOSException:
        return a.buffer(0).intersection(b.buffer(0)).area


def absorb_stray_bits(parts, homes):
    """Give each detached bit of a piece that touches another piece to the neighbour it shares most with.

    The two resolutions disagree along every edge, so the nearest-piece split leaves specks and
    strips. A bit that touches no other piece is a real island, and a bit lying mostly on its own
    blank_base piece is an exclave the HOI4 rules drew on purpose; both stay.
    """
    parts = [polygonal(p) for p in parts]
    for _ in range(5):
        moved = False
        for index, part in enumerate(parts):
            components = sorted(part.geoms, key=lambda c: c.area, reverse=True)
            if len(components) < 2:
                continue
            kept = [components[0]]
            for component in components[1:]:
                own = overlap_area(component, homes[index])
                if component.area >= STRAY_SHARE * part.area or own >= 0.5 * component.area:
                    kept.append(component)
                    continue
                halo = component.buffer(TOUCH_DEGREES)
                shares = [(halo.intersection(other).area, other_index) for other_index, other in enumerate(parts)
                          if other_index != index and not other.is_empty and halo.intersects(other)]
                if not shares or max(shares)[0] <= 0:
                    kept.append(component)
                    continue
                target = max(shares)[1]
                parts[target] = polygonal(parts[target].union(component))
                moved = True
            parts[index] = polygonal(shapely.MultiPolygon(kept) if len(kept) > 1 else kept[0])
        if not moved:
            break
    return parts


def decode_all(topology_path, wanted=None):
    topology = _absolute_topology(read(topology_path))
    result = {}
    for row in topology["objects"]["political"]["geometries"]:
        fid = row["properties"]["id"]
        if wanted is not None and fid not in wanted:
            continue
        try:
            geometry = _decode_geometry(topology, row)
            result[fid] = geometry if geometry.is_valid else shapely.make_valid(geometry)
        except ValueError:
            continue
    return result


def rule_definitions():
    """child id -> part definition, and the set of remainder child ids, across the source rule files."""
    definitions, remainders = {}, set()
    for name in SOURCE_FILES:
        for entry in read(RULES / name)["entries"]:
            parts = entry_parts(entry)
            last = entry.get("remainder") or entry.get("outside")
            for parent in entry["feature_ids"]:
                for part in parts:
                    definitions[parent + "__SPLIT_" + part["suffix"]] = part
                if last:
                    remainders.add(parent + "__SPLIT_" + last["suffix"])
    return definitions, remainders


def is_remainder_leaf(root, leaf, remainders):
    current = root
    for suffix in leaf[len(root):].split("__SPLIT_")[1:]:
        current = current + "__SPLIT_" + suffix
        if current not in remainders:
            return False
    return True


def tno_name(leaf, blank_name, definitions):
    """TNO name of a blank leaf: TNO's own override, else the rule's default (never another scenario's override)."""
    definition = definitions.get(leaf, {})
    names = definition.get("scenario_names", {})
    source = names.get(SCENARIO) or (definition if names else None)
    if not source:
        return blank_name
    if {**definition, **source}.get("full_name"):
        return {"en": source["name_en"], "zh": source["name_zh"]}
    return {"en": blank_name["en"].rsplit(" · ", 1)[0] + " · " + source["name_en"],
            "zh": blank_name["zh"].rsplit(" · ", 1)[0] + " · " + source["name_zh"]}


def unique_suffix(suffix, used):
    candidate, index = suffix, 2
    while candidate in used:
        candidate, index = f"{suffix}_{index}", index + 1
    return candidate


def merge_previous_output(tno):
    """Merge this tool's applied output back into its parents, so a rerun sees TNO as before the sync."""
    if not OUTPUT.exists():
        return tno
    for entry in read(OUTPUT)["entries"]:
        parent = entry["feature_ids"][0]
        suffixes = [part["suffix"] for part in entry["parts"]] + [entry["remainder"]["suffix"]]
        children = [parent + "__SPLIT_" + suffix for suffix in suffixes if parent + "__SPLIT_" + suffix in tno]
        if children and parent not in tno:
            # A fine grid keeps the union robust: without it GEOS drops whole children of some dense parcels
            # (SAU-862 lost EAST_HAQL), while the snap changes the area by under 1e-9 deg².
            pieces = [tno.pop(child) for child in children]
            merged = shapely.union_all(pieces, grid_size=1e-9)
            if abs(merged.area - sum(piece.area for piece in pieces)) > 1e-8:
                merged = functools.reduce(lambda a, b: a.union(b), pieces)
            tno[parent] = merged
    return tno


def occupies(piece, leaf_area, parcel_area):
    """Whether ``piece`` is real ground of its source inside a TNO parcel, not an edge strip between resolutions."""
    piece = polygonal(piece)
    if polygonal_km2(piece) < MIN_PIECE_KM2 or piece.buffer(-CORE_DEGREES).is_empty:
        return False
    return piece.area >= LEAF_SHARE * leaf_area or piece.area >= PARCEL_SHARE * parcel_area


def nearest_regions(sites, envelope):
    """Split ``envelope`` by nearest site (label -> geometry), using boundary samples every SAMPLE_DEGREES."""
    points, labels = [], []
    for label, geometry in sites.items():
        coordinates = shapely.get_coordinates(shapely.segmentize(geometry.boundary, SAMPLE_DEGREES))
        points.extend((round(x, 6), round(y, 6)) for x, y in coordinates)
        labels.extend([label] * len(coordinates))
    unique = {}
    for point, label in zip(points, labels):
        unique.setdefault(point, label)
    cells = shapely.voronoi_polygons(shapely.MultiPoint(list(unique)), extend_to=envelope, ordered=True)
    cells = shapely.make_valid(shapely.set_precision(list(cells.geoms), 1e-7))
    grouped = {label: [] for label in sites}
    for cell, label in zip(cells, unique.values()):
        grouped[label].append(cell)
    regions = {label: shapely.union_all(group, grid_size=1e-7).intersection(envelope)
               for label, group in grouped.items() if group}
    # The regions tile the envelope; simplifying them as one coverage drops the sampling staircase
    # (which otherwise breaks the split tool's overlap check) without opening gaps between them.
    labels = list(regions)
    simplified = shapely.coverage_simplify([regions[label] for label in labels], SIMPLIFY_DEGREES)
    return dict(zip(labels, simplified))


def build():
    blank_dir = ROOT / "data/scenarios/blank_base"
    tno_dir = ROOT / "data/scenarios" / SCENARIO
    splits = read(blank_dir / "manifest.json")["hierarchy_overrides"]["feature_splits"]
    roots = {key: leaves for key, leaves in splits.items()
             if not any(key.startswith(other + "__SPLIT_") for other in splits if other != key)}
    patch = read(blank_dir / "geo_locale_patch.json")["geo"]
    definitions, remainders = rule_definitions()
    blank = decode_all(blank_dir / "runtime_topology.topo.json")
    tno = merge_previous_output(decode_all(tno_dir / "runtime_topology.topo.json"))
    tno_ids = sorted(tno)
    tno_tree = STRtree([tno[fid] for fid in tno_ids])
    leaf_root = {leaf: root for root, leaves in roots.items() for leaf in leaves}
    leaf_ids = sorted(leaf_root)
    leaf_tree = STRtree([blank[leaf] for leaf in leaf_ids])
    other_ids = sorted(fid for fid in blank if fid not in leaf_root)
    other_tree = STRtree([blank[fid] for fid in other_ids])

    placements = {leaf: [] for leaf in leaf_ids}
    # Ownerless TNO parcels (shell and polar fallbacks) carry no assignment to hand down to pieces.
    owners = read(tno_dir / "owners.by_feature.json")["owners"]
    # A parent merged back from this tool's output is owned through its children.
    owned = {fid.rsplit("__SPLIT_", depth)[0] for fid in owners for depth in range(fid.count("__SPLIT_") + 1)}
    candidates = sorted({tno_ids[i] for leaf in leaf_ids for i in tno_tree.query(blank[leaf])} & owned)
    entries, features, skipped = [], [], []
    for parent in candidates:
        parcel = tno[parent]
        near = sorted(leaf_ids[i] for i in leaf_tree.query(parcel))
        overlap = {leaf: polygonal(parcel.intersection(blank[leaf])) for leaf in near}
        present = [leaf for leaf in near if occupies(overlap[leaf], blank[leaf].area, parcel.area)]
        outside = polygonal(parcel.difference(shapely.union_all([blank[leaf] for leaf in near])))
        has_outside = occupies(outside, float("inf"), parcel.area)
        if len(present) + has_outside < 2 or area_km2(parcel) < MIN_PARCEL_KM2:
            for leaf in present:
                placements[leaf].append({"parcel": parent, "as": "whole parcel"})
            continue
        # The remainder keeps the parcel's own rest if it is a split root, else the ground outside the leaves.
        own_rest = [leaf for leaf in present if leaf_root[leaf] == parent and is_remainder_leaf(parent, leaf, remainders)]
        if own_rest:
            remainder_leaf = own_rest[0]
        elif has_outside:
            remainder_leaf = None
        else:
            rest_like = [leaf for leaf in present if is_remainder_leaf(leaf_root[leaf], leaf, remainders)]
            remainder_leaf = max(rest_like or present, key=lambda leaf: (overlap[leaf].area, leaf))
        zone = shapely.box(*parcel.bounds).buffer(0.2, join_style="mitre")
        sites = {leaf: blank[leaf].intersection(zone) for leaf in present if leaf != remainder_leaf}
        rest_home = [blank[remainder_leaf]] if remainder_leaf else []
        if has_outside:
            rest_home += [blank[other_ids[i]] for i in other_tree.query(parcel)] + [outside.buffer(-CORE_DEGREES)]
        sites[None] = polygonal(shapely.make_valid(shapely.union_all(rest_home).intersection(zone)))
        footprint = shapely.union_all(list(sites.values()))
        envelope = shapely.box(*parcel.union(footprint).bounds).buffer(0.05, join_style="mitre")
        # TNO ground the blank pieces do not cover goes to the nearest piece (or to the rest).
        regions = nearest_regions(sites, envelope)
        pieces, geometries, remaining, suffixes = [], [], parcel, set()
        for leaf in [leaf for leaf in present if leaf != remainder_leaf]:
            suffix = unique_suffix(leaf[len(leaf_root[leaf]) + len("__SPLIT_"):], suffixes)
            mask = sites[leaf].union(regions.get(leaf, shapely.Polygon()).difference(footprint))
            if polygonal_km2(remaining.intersection(mask)) < MIN_PIECE_KM2:
                continue
            clipped = polygonal(remaining.intersection(mask))
            remaining = remaining.difference(mask)
            suffixes.add(suffix)
            pieces.append((leaf, suffix))
            geometries.append(clipped)
        if not pieces:
            skipped.append({"parent": parent, "reason": "no piece survives the nearest-piece split"})
            continue
        geometries = absorb_stray_bits([*geometries, polygonal(remaining)],
                                       [sites[leaf] for leaf, _suffix in pieces] + [sites[None]])
        parts = []
        for (leaf, suffix), geometry in zip(pieces, geometries):
            name = tno_name(leaf, patch["id::" + leaf], definitions)
            unit = parent + "__SPLIT_" + suffix
            placements[leaf].append({"parcel": parent, "as": unit})
            parts.append({"suffix": suffix, "name_en": name["en"], "name_zh": name["zh"], "full_name": True,
                          "polygon_source": {"path": SOURCES.name, "property": "unit", "values": [unit]}})
            # The mask is the finished piece, reaching past the parcel edge and a hair into the pieces cut
            # after it: re-clipping then reproduces it without float specks along the shared edges.
            geometry = shapely.make_valid(geometry)
            outward = shapely.make_valid(geometry.buffer(EDGE_MARGIN, join_style="mitre").difference(parcel))
            mask = shapely.union_all([geometry, outward]).buffer(SEAM_DEGREES, join_style="mitre")
            features.append({"type": "Feature", "properties": {"unit": unit, "blank_leaf": leaf},
                             "geometry": mapping(polygonal(shapely.make_valid(mask)))})
        if remainder_leaf:
            suffix = unique_suffix(remainder_leaf[len(leaf_root[remainder_leaf]) + len("__SPLIT_"):], suffixes)
            name = tno_name(remainder_leaf, patch["id::" + remainder_leaf], definitions)
            remainder = {"suffix": suffix, "name_en": name["en"], "name_zh": name["zh"], "full_name": True}
            placements[remainder_leaf].append({"parcel": parent, "as": parent + "__SPLIT_" + suffix})
        else:
            remainder = {"suffix": unique_suffix("REST", suffixes), "name_en": "Remainder", "name_zh": "余部"}
        roots_here = sorted({leaf_root[leaf] for leaf in present})
        entries.append({
            "id": f"hoi4_border_sync_{parent}",
            "feature_ids": [parent],
            "parts": parts,
            "remainder": remainder,
            "sources": [f"blank_base split leaves of {', '.join(roots_here)}"],
            "notes": ("Same parcel as blank_base/HOI4." if roots_here == [parent] else
                      "TNO draws this ground differently; cut by the blank_base pieces that occupy it."),
        })
    report = []
    for root, leaves in sorted(roots.items()):
        rows = {}
        for leaf in leaves:
            if placements[leaf]:
                rows[leaf] = placements[leaf]
                continue
            reach = sum(polygonal_km2(polygonal(blank[leaf].intersection(tno[tno_ids[i]])))
                        for i in tno_tree.query(blank[leaf]))
            rows[leaf] = [{"unplaced": "no TNO land" if reach < MIN_PIECE_KM2 else
                           f"only edge strips ({reach:.1f} km2 of {area_km2(blank[leaf]):.1f} km2) inside TNO parcels"}]
        report.append({"root": root, "leaves": rows})
    rules = {
        "version": 1,
        "scenarios": [SCENARIO],
        # TNO's dense edges leave sequential-clipping residue of up to ~1e-8 deg²; keep headroom above it.
        "area_tolerance_degrees2": 1e-7,
        # Clipping leaves float residue of a few m² along the masks; give it to the touching sibling.
        "speck_area_degrees2": 1e-7,
        # Compute each mask crossing once and share it with siblings, split neighbours and T-junctions.
        "exact_noding": True,
        # Siblings share owner and outline: fold exclaves into the sibling they touch most.
        "merge_detached_parts": True,
        "description": ("HOI4 1936/1939 border refinements carried over to TNO 1962. Generated by "
                        "tools/build_tno_hoi4_border_sync.py from the blank_base split leaves; do not edit by hand."),
        "entries": entries,
    }
    return rules, {"type": "FeatureCollection", "features": features}, report, skipped


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--report", type=Path, default=ROOT / ".runtime/reports/generated/tno_1962.hoi4_border_sync.json")
    args = parser.parse_args(argv)
    rules, sources, report, skipped = build()
    write_json(OUTPUT, rules)
    write_json(SOURCES, sources)
    write_json(args.report, {"roots": report, "skipped": skipped})
    unplaced = [leaf for row in report for leaf, places in row["leaves"].items() if "unplaced" in places[0]]
    print(json.dumps({"entries": len(rules["entries"]), "pieces": len(sources["features"]),
                      "roots": len(report), "unplaced_leaves": len(unplaced), "skipped_targets": len(skipped)},
                     ensure_ascii=False))

if __name__ == "__main__":
    main()
