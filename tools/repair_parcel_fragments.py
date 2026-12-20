"""Audit political multipolygons and attach isolated clipping scraps to contiguous land.

Uses the main component of each neighbor, never its centroid or bounding box.
The default operation is read-only. The scenario publication step lives in
refresh_world_parcels.py so changes can be packaged together with other edits.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
import json
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shapely as sh

from map_builder.json_source import read_json_source
from map_builder.quick_fill_supplements import projected_parent_groups
from map_builder.regional_geometry import _compact_arcs
from tools.absorb_shell_fragments import FRAGMENT, geographic_country, district_memberships
from tools.apply_european_river_transfers import point_rows
from tools.apply_political_feature_merges import feature_id
from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.cartographic_geometry import PoliticalCanvas
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2, boundary_length, decode_political
from tools.refine_political_boundaries import BASE, DATA, RULES, SCENARIOS, registries, topology_path
from tools.repair_inland_split_artifacts import blank_retained_sites


@dataclass(frozen=True)
class Policy:
    # Limits apply to each unreviewed detached component, not to whole features.
    max_km2: float = 50
    max_ratio: float = .02
    min_contact: float = .25
    max_compactness: float = .20
    min_contact_km: float = .12


def editable(row):
    props = row.get("properties") or {}
    fid = feature_id(row)
    return (row.get("type") in {"Polygon", "MultiPolygon"} and not FRAGMENT.search(fid)
            and not fid.startswith(("RU_ARCTIC_FB_", "DE_SHELL_FB_"))
            and not props.get("render_as_base_geography") and props.get("interactive") is not False
            and props.get("scenario_helper_kind") != "shell_fallback"
            and "shell fallback" not in str(props.get("name", "")).lower()
            and props.get("detail_tier") not in {"scenario_runtime_shell", "antarctic_sector"}
            and props.get("__source") != "primary")


def load_groups(scope):
    by_parent = defaultdict(set)
    hierarchy = read_json_source(DATA / "hierarchy.json")
    directory = topology_path(scope).parent
    lineage = ({} if scope in BASE else
               read_json_source(directory / "manifest.json").get("hierarchy_overrides", {}))
    extras = hierarchy.get("quick_fill", {}).get("scope_groups", {}).get(scope)
    for key, members in projected_parent_groups(hierarchy, lineage, extras).items():
        for member in members:
            by_parent[member].add(key)
    if scope in BASE:
        return by_parent, {}, {}
    path = directory / "strategic_values.by_feature.json"
    buckets = read_json_source(path)["bucket_by_feature"] if path.exists() else {}
    return by_parent, district_memberships(directory), buckets


def geographic_code(row, groups):
    props = row.get("properties", {})
    if props.get("source_geo_iso2"):
        return props["source_geo_iso2"]
    # Some historical entries store an opening faction in cntr_code. Only a
    # uniquely projected geographic parent can take precedence over that field.
    parents = groups[0].get(feature_id(row)) if groups else None
    if parents and isinstance(parents, (set, frozenset)):
        codes = {key.partition("_")[0] for key in parents}
        if len(codes) == 1:
            code = next(iter(codes))
            if len(code) == 2 and code.isalpha() and code.isupper():
                return code
    return geographic_country(row)


def political_key(registry, fid):
    if not registry.get("owners"):
        return ()
    owner = registry["owners"].get(fid)
    if not owner or fid not in registry["cores"]:
        return None
    return owner, registry.get("controllers", {}).get(fid, owner), frozenset(registry["cores"][fid])


def contact(host, tip, *, align=False):
    # A clip vertex can sit a few ulps off the interior of a straight segment.
    # Only allow that correction on the reviewed Belarus shell. Do not bridge
    # a sliver of sea, or connect two districts meeting at a single point.
    if align:
        host = sh.snap(host, tip, 1e-13)
        tip = sh.snap(tip, host, 1e-13)
    edge = host.boundary.intersection(tip.boundary)
    return boundary_length(edge) / 1000, host, tip


def _clean_join(shape):
    # Along nearly coincident cuts GEOS can emit holes below the threshold
    # used by decode_political. These were absent from both input polygons.
    if shape.geom_type not in ("Polygon", "MultiPolygon") or not shape.is_valid:
        raise ValueError("invalid_join")
    parts = []
    for part in sh.get_parts(shape):
        holes = [r for r in part.interiors if sh.Polygon(r).area >= AREA_TOLERANCE]
        parts.append(sh.Polygon(part.exterior, holes) if len(holes) != len(part.interiors) else part)
    return parts[0] if len(parts) == 1 else sh.MultiPolygon(parts)


def move_to_mainland(canvas, source, target, tips, *, align):
    a, b = canvas.shape(source), canvas.shape(target)
    left = [p for p in sh.get_parts(a) if not any(p.equals(tip) for tip in tips)]
    if not left or len(left) + len(tips) != sh.get_num_geometries(a):
        raise ValueError("donor_changed")
    updated = b
    for tip in tips:
        edge, host, piece = contact(updated, tip, align=align)
        if not edge or host.intersection(piece).area > AREA_TOLERANCE:
            raise ValueError("contact_changed")
        updated = _clean_join(host.union(piece))
    if sh.get_num_geometries(updated) > sh.get_num_geometries(b):
        raise ValueError("disconnected_recipient")
    remainder = left[0] if len(left) == 1 else sh.MultiPolygon(left)
    # Adjacent parcels can already overlap somewhere else. Preserve both
    # coverage and the exact location of that overlap, including on decode.
    before = a.union(b)
    overlap = a.intersection(b)

    def validate(pair):
        donor, recipient = pair
        if (donor.union(recipient).symmetric_difference(before).area > AREA_TOLERANCE
                or donor.intersection(recipient).symmetric_difference(overlap).area > AREA_TOLERANCE):
            raise ValueError("coverage_or_overlap_changed")
        if (sh.get_num_geometries(donor) != len(left)
                or sh.get_num_geometries(recipient) > sh.get_num_geometries(b)):
            raise ValueError("components_changed")
        if any(sh.Polygon(r).area < AREA_TOLERANCE for g in pair
               for part in sh.get_parts(g) for r in (part.exterior, *part.interiors)):
            raise ValueError("degenerate_ring")

    indices = [canvas.indices[source], canvas.indices[target]]
    apply_geometry_group(canvas.topology, canvas.rows, canvas.shapes, indices,
                         (remainder, updated), canvas.arc_users, validate=validate)
    canvas.changed.update(indices)
    return True


def _plan(canvas, registry, groups, points, reviews, policy):
    """One immutable spatial index per pass. A recipient can only grow at its main face."""
    rows = canvas.rows
    shapes, main, countries = [], [], []
    counts = Counter()
    decisions = defaultdict(list)
    for i, row in enumerate(rows):
        if not editable(row):
            counts["support_or_hidden"] += 1
            shape = None
        else:
            shape, dropped = decode_political(canvas.topology, row)
            if dropped or shape.is_empty or not shape.is_valid:
                counts["invalid_or_collapsed"] += 1
                shape = None
        shapes.append(shape)
        if shape is None:
            main.append(None)
        else:
            parts = sh.get_parts(shape)
            counts["parcels"] += 1
            counts["components"] += len(parts)
            counts["multipart"] += int(len(parts) > 1)
            counts["detached"] += len(parts) - 1
            main.append(max(parts, key=lambda p: p.area))
        countries.append(geographic_code(row, groups))
    tree = sh.STRtree(main)
    areas_by_index = {}

    def size(i):
        if i not in areas_by_index:
            areas_by_index[i] = area_km2(main[i])
        return areas_by_index[i]

    for i, shape in enumerate(shapes):
        if shape is None or shape.geom_type != "MultiPolygon":
            continue
        fid = feature_id(rows[i])
        source_rights = political_key(registry, fid)
        belarus = fid.startswith("BY_INT_") and countries[i] == "BY"
        for tip in sh.get_parts(shape):
            if tip.equals_exact(main[i], 0):
                continue
            km2 = area_km2(tip)
            if km2 <= 0 or not countries[i] or source_rights is None:
                counts["unresolved"] += 1
                continue
            if len(points.query(tip, predicate="intersects")):
                counts["protected_point"] += 1
                continue
            if belarus:
                if km2 > 220 or km2 > .06 * size(i):
                    counts["large"] += 1
                    continue
            elif km2 > policy.max_km2 or km2 > policy.max_ratio * size(i):
                counts["large"] += 1
                continue

            perimeter = boundary_length(tip.boundary) / 1000
            if perimeter <= 0:
                counts["unresolved"] += 1
                continue
            compactness = 4 * math.pi * km2 / (perimeter * perimeter)
            ranked = []
            for j in tree.query(tip, predicate="intersects"):
                j = int(j)
                if j == i or countries[i] != countries[j]:
                    continue
                dst = feature_id(rows[j])
                if belarus and not dst.startswith(("BY_RAY_", "BY_HIST_", "BY_INT_")):
                    continue
                link, _, _ = contact(main[j], tip, align=belarus)
                if link <= 0:
                    continue
                ranked.append((-link, dst, j))
            if not ranked:
                counts["no_shared_mainland_edge"] += 1
                continue
            counts["touching"] += 1
            review = next((r for r in reviews.get(fid, ()) if tip.contains(sh.Point(r["anchor"]))), None)
            if review:
                ranked = [r for r in ranked if r[1] == review["target"]]
                if not ranked or abs(km2 - review["area_km2"]) > .001:
                    raise ValueError(f"Reviewed fragment has changed: {fid} at {review['anchor']}")
            # Do not silently choose a different country, government or district
            # just because it shares a shorter side with this fragment.
            neg, dst, j = min(ranked)
            link = -neg
            rights = political_key(registry, dst)
            if rights is None or source_rights != rights:
                if not (belarus and review and source_rights and rights
                        and source_rights == (review["from"], review["from"], {review["from"]})
                        and rights == (review["to"], review["to"], {review["to"]})):
                    counts["political_boundary"] += 1
                    continue
            if not belarus:
                if any(table.get(fid) != table.get(dst) for table in groups):
                    counts["group_boundary"] += 1
                    continue
                # Large collections of sub-hectare cuts between two mapped
                # faces are common along clipped city limits. Both faces must
                # agree on every level, the source parent and political rights.
                common_parent = groups and groups[0].get(fid)
                small_cut = bool(common_parent and len(shape.geoms) >= 10 and km2 < .25
                                 and link / perimeter >= .45)
                if ((link < policy.min_contact_km and not small_cut) or link / perimeter < policy.min_contact
                        or km2 > policy.max_ratio * size(j)):
                    counts["short_edge_or_small_host"] += 1
                    continue
                derived = any(token in fid for token in ("__SPLIT_", "_MRG_", "_ZN_", "__RCW_"))
                if compactness > policy.max_compactness and not (
                        (derived and link / perimeter > .45) or (small_cut and compactness < .6)):
                    counts["compact_enclave"] += 1
                    continue
            elif km2 > .16 * size(j):
                counts["small_host"] += 1
                continue
            if tip.intersection(shapes[j]).area > AREA_TOLERANCE:
                counts["overlap"] += 1
                continue
            item = {"from": fid, "to": dst, "km2": km2, "shared_km": link,
                    "point": list(tip.representative_point().coords[0]), "country": countries[i]}
            if source_rights != rights:
                item["change"] = [source_rights[0], rights[0]]
            decisions[fid, dst].append((tip, item))
    return decisions, counts


def repair_fragments(topology, *, registry, groups=(), sites=(), reviews=(), policy=Policy()):
    canvas = PoliticalCanvas(topology)
    points = sh.STRtree([sh.Point(xy) for xy in sites])
    by_id = defaultdict(list)
    for rule in reviews:
        by_id[rule["source"]].append(rule)
    moves, before = [], None
    for _ in range(12):
        plan, counts = _plan(canvas, registry, groups, points, by_id, policy)
        if before is None:
            before = counts
        errors = []
        start = len(moves)
        def transfer(fid, dst, batch):
            try:
                changed = move_to_mainland(canvas, fid, dst, [tip for tip, _ in batch],
                                           align=fid.startswith("BY_INT_"))
                if changed:
                    moves.extend(item for _, item in batch)
            except (ValueError, sh.errors.GEOSException) as exc:
                if len(batch) > 1:
                    for item in batch:
                        transfer(fid, dst, [item])
                else:
                    errors.append({"from": fid, "to": dst, "count": 1, "reason": str(exc)[:180]})

        for (fid, dst), batch in sorted(plan.items()):
            transfer(fid, dst, batch)
        if len(moves) == start:
            break
    else:
        raise ValueError("Fragment reassignment did not converge")
    if moves:
        canvas.update_neighbors()
        _compact_arcs(topology)
    if before["parcels"] != counts["parcels"]:
        raise ValueError("A political face collapsed during the repair")
    for rule in reviews:
        anchor, target = sh.Point(rule["anchor"]), rule["target"]
        if canvas.shape(target).covers(anchor):
            continue
        # The later Neris realignment transfers one repaired strip between
        # two Polish districts. Accept only the reviewed successor and rights.
        successor = rule.get("after_neris")
        if (successor and successor in canvas.indices and canvas.shape(successor).covers(anchor)
                and political_key(registry, successor) == political_key(registry, target)
                == (rule["to"], rule["to"], {rule["to"]})):
            continue
        raise ValueError(f"Reviewed fragment not assigned to {target}: {rule['anchor']}")
    return {"before": dict(before), "after": dict(counts), "moves": moves,
            "by_country": dict(Counter(x["country"] for x in moves)), "rejected": errors}


# The interwar Polish border cut through the parent districts. These four
# detached parts in the original split agree with the 1931 county boundaries
# (IH PAN, https://data.atlasfontium.pl/layers/geonode:p_19310/metadata_detail).
# Blank maps have no owners to protect the historical line.
HISTORICAL_SPLIT_SITES = (
    (25.70374664, 55.07026421),  # LT029, Święciany
    (23.72788695, 53.92533800),  # LT021, Suwałki
    (23.36001009, 54.23039100),
    (23.51851638, 54.04026800),
)


def apply_fragments(topology, scope):
    directory = None if scope in BASE else topology_path(scope).parent
    reviews = read_json_source(RULES / "belarus_border_fragments.json")["entries"]
    sites = list(point_rows(DATA, directory))
    if scope == "blank_base":
        sites.extend(HISTORICAL_SPLIT_SITES)
        sites.extend(blank_retained_sites())
    return repair_fragments(topology, registry=registries(scope), groups=load_groups(scope),
                            sites=sites, reviews=[r for r in reviews if scope in r["maps"]])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", action="append", choices=[*BASE, *SCENARIOS])
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    changed = False
    output = ROOT / ".runtime/reports/generated/continuity"
    output.mkdir(parents=True, exist_ok=True)
    for scope in args.scope or [*SCENARIOS, *BASE]:
        report = apply_fragments(read_json_source(topology_path(scope)), scope)
        print(scope, report["before"], "→", report["after"], len(report["moves"]), "moves,",
              len(report["rejected"]), "rejected", flush=True)
        changed |= bool(report["moves"])
        (output / f"{scope}.fragments.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    return int(changed and args.check)


if __name__ == "__main__":
    raise SystemExit(main())
