"""Repair provably degenerate parcel rings without erasing any polygonal land."""
from __future__ import annotations

from collections import defaultdict
import math

from shapely import make_valid
from shapely.errors import GEOSException
from shapely.geometry import GeometryCollection, LineString, Point, Polygon
from shapely.ops import unary_union
from shapely.validation import explain_validity

from tools.absorb_shell_fragments import index_arcs
from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.fill_political_coverage_gaps import arc_refs, polygons
from tools.repair_parcel_fragments import editable


def polygonal_support(geometry):
    """Keep all polygonal faces, including both lobes of a bowtie."""
    if geometry.is_empty:
        return GeometryCollection()
    if geometry.geom_type == "MultiPolygon":
        parts = [polygonal_support(part) for part in geometry.geoms]
        return unary_union(parts)
    repaired = geometry if geometry.is_valid else make_valid(geometry)
    return unary_union(list(polygons(repaired)))


def cancel_inverse_arcs(refs):
    """Cancel paths that immediately return along the identical TopoJSON arc."""
    chain = []
    for ref in refs:
        if chain and chain[-1] == ~ref:
            chain.pop()
        else:
            chain.append(ref)
    while len(chain) > 1 and chain[0] == ~chain[-1]:
        chain = chain[1:-1]
    return chain


class RingDecoder:
    def __init__(self, topology):
        self.arcs = topology["arcs"]
        self.transform = topology.get("transform")
        self.cache = {}

    def arc(self, ref):
        index = ref if ref >= 0 else ~ref
        if not self.transform:
            coords = [tuple(point[:2]) for point in self.arcs[index]]
            return coords if ref >= 0 else coords[::-1]
        if index not in self.cache:
            source = self.arcs[index]
            if self.transform:
                sx, sy = self.transform["scale"]
                tx, ty = self.transform["translate"]
                x = y = 0
                coords = []
                for dx, dy, *_ in source:
                    x += dx
                    y += dy
                    coords.append((x * sx + tx, y * sy + ty))
            else:
                coords = [tuple(point[:2]) for point in source]
            self.cache[index] = coords
        coords = self.cache[index]
        return coords if ref >= 0 else coords[::-1]

    def ring(self, refs):
        points = []
        for ref in refs:
            coords = self.arc(ref)
            points.extend(coords if not points else coords[1:])
        return points


def ring_surface(points):
    """Only an exact line/point or linework with no polygonal face may vanish."""
    if any(not all(math.isfinite(value) for value in point) for point in points):
        raise ValueError("nonfinite_ring")
    if len(set(points)) <= 2:
        return GeometryCollection(), "collinear"
    polygon = Polygon(points)
    if polygon.is_valid:
        return polygon, None
    if LineString(points).convex_hull.area == 0:
        return GeometryCollection(), "collinear"
    support = polygonal_support(polygon)
    if support.is_empty:
        return support, "foldback"
    return support, None


def semantic_parts(parts, decoder):
    """Construct each polygon's area, preserving independent components before union."""
    result = []
    for rings in parts:
        if not rings:
            continue
        shell = decoder.ring(rings[0])
        if len(set(shell)) < 3:
            continue
        holes = [coords for refs in rings[1:] if len(set(coords := decoder.ring(refs))) >= 3]
        result.append(polygonal_support(Polygon(shell, holes)))
    return unary_union(result)


def raw_shape(parts, decoder):
    # A valid repaired ring always has the original closure or an explicit
    # cancelled reverse path. GEOS may reject wholly degenerate components.
    from shapely.geometry import MultiPolygon
    surfaces = [Polygon(decoder.ring(rings[0]), [decoder.ring(r) for r in rings[1:]])
                for rings in parts if rings]
    if len(surfaces) == 1:
        return surfaces[0]
    return MultiPolygon(surfaces)


def clean_parts(parts, decoder):
    stats = {"zero_shells": 0, "zero_holes": 0, "inverse_arc_pairs": 0,
             "tiny_positive_rings": 0}
    retained, ambiguous = [], False
    for rings in parts:
        if not rings:
            stats["zero_shells"] += 1
            continue
        decoded = [(refs, *ring_surface(decoder.ring(refs))) for refs in rings]
        if decoded[0][2]:
            if all(reason for _, _, reason in decoded):
                stats["zero_shells"] += 1
                continue
            # Do not interpret a positive-area hole under a degenerate shell.
            ambiguous = True
            retained.append(rings)
            continue
        output = []
        for i, (refs, surface, zero_reason) in enumerate(decoded):
            if zero_reason:
                stats["zero_holes"] += 1
                continue
            # This threshold is diagnostic only. A positive-area ring is never
            # dropped or changed merely because of its size.
            if 0 < surface.area < 1e-12:
                stats["tiny_positive_rings"] += 1
            shorter = cancel_inverse_arcs(refs)
            if shorter != refs and shorter:
                new_surface, new_zero = ring_surface(decoder.ring(shorter))
                if not new_zero and surface.equals(new_surface):
                    stats["inverse_arc_pairs"] += (len(refs) - len(shorter)) // 2
                    refs = shorter
            output.append(refs)
        retained.append(output)
    return retained, stats, ambiguous


def all_arc_rows(topology):
    pending = list(topology["objects"].values())
    while pending:
        obj = pending.pop()
        pending.extend(obj.get("geometries", ()))
        if "arcs" in obj:
            yield obj


def update_refs(row, refs, arc_users):
    old = set(arc_refs(row["arcs"]))
    new = set(arc_refs(refs))
    for arc in old - new:
        arc_users[arc] = [user for user in arc_users[arc] if user is not row]
    for arc in new - old:
        arc_users[arc].append(row)
    row["arcs"] = refs


def raw_valid(parts, decoder):
    try:
        geometry = raw_shape(parts, decoder)
        return geometry, geometry.is_valid and not geometry.is_empty
    except (ValueError, TypeError, GEOSException):
        return GeometryCollection(), False


def proved_ghost_external_arcs(topology, row, expected, arc_users):
    # A reversed path can be shared in the source graph without supporting a
    # real parcel edge. Remove only this broken feature's reference to a whole
    # such arc. Every other reference and its original coordinates stay intact.
    boundary = expected.boundary
    ghosts = {}
    for ref in set(arc_refs(row["arcs"])):
        other_users = [other for other in arc_users[ref] if other is not row]
        if not other_users:
            continue
        coordinates = topology["arcs"][ref]
        if len(set(map(tuple, coordinates))) <= 1:
            ghosts[ref] = other_users
            continue
        line = LineString(coordinates)
        if line.intersection(boundary).length != 0:
            continue
        # Conservatively protect near-coincident edges too. The positive
        # separation check prevents floating-point noise in make_valid from
        # turning a real exterior edge into an apparently unrelated line.
        near_boundary = False
        for a, b in zip(coordinates, coordinates[1:]):
            if a == b:
                continue
            for fraction in (0.25, 0.5, 0.75):
                point = Point(a[0] + fraction * (b[0] - a[0]),
                              a[1] + fraction * (b[1] - a[1]))
                if boundary.distance(point) <= 1e-12:
                    near_boundary = True
                    break
            if near_boundary:
                break
        if not near_boundary:
            ghosts[ref] = other_users
    return ghosts


def apply_preserving_external_edges(topology, rows, shapes, index, expected, arc_users, validate):
    try:
        apply_geometry_group(topology, rows, shapes, (index,), (expected,), arc_users,
                             validate=validate)
        return 0
    except ValueError as error:
        if str(error) != "external_seam":
            raise
        row = rows[index]
        ghosts = proved_ghost_external_arcs(topology, row, expected, arc_users)
        if not ghosts:
            raise
        # The normal encoder preserves all actual shared exterior edges. Only
        # exclude references with zero positive-length contact from its list of
        # mandatory edges. The original external arcs are not overwritten.
        for ref in ghosts:
            arc_users[ref] = [row]
        try:
            apply_geometry_group(topology, rows, shapes, (index,), (expected,), arc_users,
                                 validate=validate)
        finally:
            for ref, others in ghosts.items():
                arc_users[ref].extend(others)
        return len(ghosts)


def fix_degenerate_rings(topology, scope):
    """Repair the supplied political TopoJSON in place, retaining every feature ID.

    Zero-area rings are removed only after proving that they contain no polygonal
    face. Genuine positive-area components of malformed geometry are retained by
    exact polygonal equivalence. Re-encoding preserves exterior arc linework and
    leaves unrelated shapes and independent layer references alone.
    """
    rows = topology["objects"]["political"]["geometries"]
    decoder = RingDecoder(topology)
    arc_users = defaultdict(list)
    for row in all_arc_rows(topology):
        index_arcs(arc_users, row)
    changed, geometry_changed, details = set(), set(), []
    unresolved = []
    report = {
        "scope": scope, "features": len(rows), "invalid_before": 0,
        "invalid_after": 0, "removed_zero_shells": 0, "removed_zero_holes": 0,
        "cancelled_inverse_pairs": 0, "retained_tiny_positive_rings": 0,
        "pure_zero_features": [], "retained_support_invalid": 0,
        "self_intersections_repaired": 0, "support_polygonal_repairs": 0,
        "detached_zero_contact_arc_references": 0,
    }
    row_index = {id(row): i for i, row in enumerate(rows)}
    shapes = {}
    for index, row in enumerate(rows):
        kind = row.get("type")
        if kind not in ("Polygon", "MultiPolygon"):
            continue
        fid = row["properties"]["id"]
        parts = [row["arcs"]] if kind == "Polygon" else row["arcs"]
        support_row = not editable(row)
        original, valid_before = raw_valid(parts, decoder)
        report["invalid_before"] += int(not valid_before)
        try:
            kept, stats, ambiguous = clean_parts(parts, decoder)
            report["retained_tiny_positive_rings"] += stats["tiny_positive_rings"]
            if not kept:
                report["pure_zero_features"].append(fid)
                report["invalid_after"] += 1
                continue
            if ambiguous:
                raise ValueError("positive_hole_under_degenerate_shell")
            candidate, valid_after_trim = raw_valid(kept, decoder)
            if kept != parts:
                # Compare to the polygonal support of every original component,
                # not signed area (which vanishes for self-intersecting bowties).
                expected_before = semantic_parts(parts, decoder)
                expected_after = semantic_parts(kept, decoder)
                if not expected_before.equals(expected_after):
                    raise ValueError("polygonal_support_changed_by_ring_cleanup")
            if valid_after_trim:
                if kept != parts:
                    refs = kept[0] if kind == "Polygon" else kept
                    update_refs(row, refs, arc_users)
                    changed.add(fid)
                    geometry_changed.add(fid)
                    report["removed_zero_shells"] += stats["zero_shells"]
                    report["removed_zero_holes"] += stats["zero_holes"]
                    report["cancelled_inverse_pairs"] += stats["inverse_arc_pairs"]
                    details.append({"id": fid, "action": "ring_cleanup", **stats})
                continue

            if decoder.transform:
                raise ValueError("quantized_self_intersection_requires_exact_reencoding")
            expected = semantic_parts(kept, decoder)
            if expected.is_empty or not expected.is_valid or expected.geom_type not in ("Polygon", "MultiPolygon"):
                raise ValueError("no_safe_polygonal_repair")
            old_refs = row["arcs"]
            old_type = row["type"]
            old_arcs_count = len(topology["arcs"])
            # Include neighboring references in the changed ledger if the new
            # boundary must introduce a shared arc junction.
            neighbors = {id(other): (other, other["arcs"]) for ref in arc_refs(old_refs)
                         for other in arc_users[ref] if other is not row}
            # The shared-arc rewrite is transactional up to validation. The
            # additionally strict equality test forbids deletion of a tiny face.
            def exact_support(actual):
                if not actual[0].equals(expected):
                    raise ValueError("encoded_polygonal_support_changed")
            detached = apply_preserving_external_edges(
                topology, rows, shapes, index, expected, arc_users, exact_support)
            report["detached_zero_contact_arc_references"] += detached
            # The encoder preserved all external reference chains. It appends
            # only new arcs; pre-existing arc coordinates remain untouched.
            if row["arcs"] != old_refs or row["type"] != old_type:
                changed.add(fid)
                geometry_changed.add(fid)
            for other, prior in neighbors.values():
                if other["arcs"] != prior and id(other) in row_index:
                    changed.add(rows[row_index[id(other)]]["properties"]["id"])
            report["removed_zero_shells"] += stats["zero_shells"]
            report["removed_zero_holes"] += stats["zero_holes"]
            report["cancelled_inverse_pairs"] += stats["inverse_arc_pairs"]
            report["self_intersections_repaired"] += 1
            report["support_polygonal_repairs"] += int(support_row)
            details.append({"id": fid, "action": "polygonal_repair",
                            "original_area_degrees2": original.area,
                            "preserved_area_degrees2": expected.area,
                            "appended_arcs": len(topology["arcs"]) - old_arcs_count,
                            "detached_zero_contact_arc_references": detached,
                            "reason": explain_validity(original)})
        except (ValueError, GEOSException, TypeError, IndexError) as error:
            report["invalid_after"] += int(not valid_before)
            report["retained_support_invalid"] += int(support_row and not valid_before)
            unresolved.append({"id": fid, "reason": str(error),
                               "original_validity": explain_validity(original)})
    report["changed_ids"] = sorted(changed)
    report["geometry_changed_ids"] = sorted(geometry_changed)
    report["unresolved"] = unresolved
    report["details"] = details
    return report
