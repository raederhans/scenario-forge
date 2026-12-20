"""Small edits to the interior of a coverage, with a fixed exterior.

Never buffer an entire political layer. Only explicitly listed faces may
exchange land. Shared political arcs are preserved by apply_geometry_group.
Other layers retain their original geometry and arc references.
"""
from __future__ import annotations

from collections import defaultdict
import math

import shapely as sh
from shapely.ops import polygonize

from map_builder.regional_geometry import _decode_geometry
from tools.absorb_shell_fragments import external_arcs, index_arcs
from tools.apply_political_feature_merges import feature_id
from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, decode_political


def split_frontier(first, second, first_anchor, seam):
    """Divide a joined face along a reviewed ridgeline, preserving lake holes."""
    a, b = first, second
    # An adjacent edit may have moved an endpoint since the last run.
    inner = sh.LineString(seam[1:-1])
    if a.boundary.covers(inner) and b.boundary.covers(inner):
        return a, b
    parts = sorted(sh.get_parts(a.union(b)), key=lambda part: -part.area)
    main = parts[0]

    def endpoint(xy):
        point = min(main.exterior.coords, key=lambda c: math.dist(xy, c))
        if math.dist(xy, point) > 1e-6:
            raise ValueError(f"Missing exterior node at {xy}")
        return point

    line = sh.LineString([endpoint(seam[0]), *seam[1:-1], endpoint(seam[-1])])
    if not line.is_simple or not main.covers(line) or not main.boundary.intersection(line).equals(line.boundary):
        raise ValueError("Frontier leaves the land polygon or crosses a hole")
    shells = list(polygonize(sh.union_all([main.exterior, line])))
    if len(shells) != 2:
        raise ValueError("Frontier must divide exactly one face into two")
    shells.sort(key=lambda x: not x.contains(sh.Point(first_anchor)))
    if not shells[0].contains(sh.Point(first_anchor)):
        raise ValueError("Reference town is outside the divided face")
    # Test holes on the original rings, including the hairline water cuts
    # that would be lost by polygonizing the whole boundary a second time.
    faces = [sh.Polygon(shell.exterior, [
        hole for hole in main.interiors if shell.covers(sh.Polygon(hole).representative_point())
    ]) for shell in shells]
    # Reattach disconnected scraps to the closest new mainland. They were
    # already disjoint in the source, no new components may be introduced.
    groups = [[face] for face in faces]
    for part in parts[1:]:
        owner = min(range(2), key=lambda i: faces[i].distance(part))
        groups[owner].append(part)
    return tuple(sh.union_all(group) for group in groups)


def validate_partition(original, result, *, new_faces=0):
    if any(x is None or x.is_empty or not x.is_valid or x.geom_type not in ('Polygon', 'MultiPolygon')
           for x in (*original, *result)):
        raise ValueError("Invalid political polygon")
    if sum(sh.get_num_geometries(x) for x in result) > sum(sh.get_num_geometries(x) for x in original) + new_faces:
        raise ValueError("Additional detached component")
    before = sh.union_all(original)
    after = sh.union_all(result)
    if before.symmetric_difference(after).area > AREA_TOLERANCE:
        raise ValueError("Political footprint changed")
    for i, x in enumerate(result):
        if any(x.intersection(y).area > AREA_TOLERANCE for y in result[:i]):
            raise ValueError("Overlapping political faces")


def node_intersections(fixed, updated):
    """Insert only computed cut endpoints on fixed arcs, to floating point precision.

    GEOS intersections on diagonal edges can land a few ulps off the
    mathematical segment. Preserve the original vertices in order and reuse
    the actual new coordinate on *both* sides instead of rounding the map.
    """
    epsilon = 1e-13
    known = {tuple(xy) for arc in fixed for xy in arc}
    extra = set(map(tuple, sh.get_coordinates(updated))) - known
    if not extra:
        return fixed
    points = [sh.Point(p) for p in sorted(extra)]
    tree = sh.STRtree(points)
    result = []
    for arc in fixed:
        line = sh.LineString(arc)
        candidates = [points[i] for i in tree.query(line, predicate="dwithin", distance=epsilon)]
        if not candidates:
            result.append(arc)
            continue
        nodes = [arc[0]]
        for a, b in zip(arc, arc[1:]):
            edge = sh.LineString([a, b])
            on_edge = [p for p in candidates if p.distance(edge) <= epsilon
                       and epsilon < edge.project(p) < edge.length - epsilon]
            for p in sorted(on_edge, key=edge.project):
                nodes.append(list(p.coords[0]))
            nodes.append(b)
        if line.hausdorff_distance(sh.LineString(nodes)) > epsilon:
            raise ValueError("Exterior edge moved")
        result.append(nodes)
    return result


class PoliticalCanvas:
    """Keep indexes aligned with a topology as groups are edited in place."""

    def __init__(self, topology):
        if topology.get("transform"):
            raise ValueError("Decode quantized coordinates before refining the coverage")
        self.topology = topology
        self.political = topology["objects"]["political"]
        self.rows = self.political["geometries"]
        self.indices = {feature_id(row): i for i, row in enumerate(self.rows)}
        self.arc_users = defaultdict(list)
        # An old interior political arc may also be an urban outline or a
        # river. Leave that independent object's old arc in place when a new
        # political boundary is drawn. Fallback underlays are also
        # independent underlays, sometimes buried under overlapping towns.
        for row in self.rows:
            if "arcs" in row and not feature_id(row).startswith(("RU_ARCTIC_FB_", "DE_SHELL_FB_")):
                index_arcs(self.arc_users, row)
        self.shapes = {}
        self.changed = set()

    def shape(self, fid):
        i = self.indices[fid]
        if i not in self.shapes:
            self.shapes[i] = _decode_geometry(self.topology, self.rows[i])
        return self.shapes[i]

    def replace(self, ids, result):
        indices = [self.indices[fid] for fid in ids]
        original = [self.shape(fid) for fid in ids]
        if len(original) != len(result):
            raise ValueError("Feature count changed")
        if all(x.equals(y) for x, y in zip(original, result)):
            return False
        validate_partition(original, result)
        node_edges = node_intersections if ids[0].startswith("RU_") else None
        if node_edges:
            _, neighbors = external_arcs(self.rows, indices, self.arc_users)
        apply_geometry_group(
            self.topology, self.rows, self.shapes, indices, result, self.arc_users,
            validate=lambda decoded: validate_partition(original, decoded), node_edges=node_edges,
        )
        if node_edges:
            for row, _ in neighbors.values():
                self.shapes.pop(self.indices[feature_id(row)], None)
        self.changed.update(indices)
        return True

    def apply_frontiers(self, rules, splits):
        for rule in rules:
            ids = rule["features"]
            if already_subdivided(ids, self.indices, splits):
                continue
            try:
                replacement = split_frontier(
                    *[self.shape(fid) for fid in ids], rule["first_anchor"], rule["seam"],
                )
                self.replace(ids, replacement)
            except (ValueError, KeyError, sh.errors.GEOSException) as exc:
                raise ValueError(f"Failed to partition {rule['name']}: {exc}") from exc

    def update_neighbors(self):
        """Recompute incident edges only, retaining unrelated scenario links."""
        graph = self.political.get("computed_neighbors")
        if graph is None or not self.changed:
            return
        shapes = [self.shapes[i] if i in self.shapes else decode_political(self.topology, row)[0]
                  for i, row in enumerate(self.rows)]
        tree = sh.STRtree(shapes)
        for i in sorted(self.changed):
            linked = set(map(int, tree.query(shapes[i], predicate="intersects"))) - {i}
            for j in set(graph[i]) | linked:
                neighbors = set(graph[j])
                if j in linked:
                    neighbors.add(i)
                else:
                    neighbors.discard(i)
                graph[j] = sorted(neighbors)
            graph[i] = sorted(linked)


def ring_path(ring, endpoints):
    """Follow the CCW path between *existing* vertices, preserving the shared arc."""
    coords = list(ring.coords)[:-1]
    if not ring.is_ccw:
        coords.reverse()
    indices = []
    for requested in endpoints:
        index = min(range(len(coords)), key=lambda i: math.dist(coords[i], requested))
        if math.dist(coords[index], requested) > 2e-7:
            return []
        indices.append(index)
    i, j = indices
    if i == j:
        return []
    return coords[i:j + 1] if i < j else coords[i:] + coords[:j + 1]


def open_neighborhood(donor, city, rule):
    """Open one side of a ring without crossing a river or another city.

    A partial opening retains the inner outline between two surveyed vertices
    (for a cluster or a split city). A single city can use a reviewed inland
    line. Both methods retain *all* of the old city and the exterior outline.
    """
    sites = rule["outer"]
    if all(city.distance(sh.Point(xy)) < 2e-7 for xy in sites):
        return donor, city
    if "inner" in rule:
        candidates = [part for part in sh.get_parts(donor) if ring_path(part.exterior, sites)]
        if len(candidates) != 1:
            raise ValueError("Outer arc missing or ambiguous")
        main = candidates[0]
        paths = [path for ring in main.interiors if (path := ring_path(ring, rule["inner"]))]
        if len(paths) != 1:
            raise ValueError("City outline missing or ambiguous")
        inland = paths[0][::-1]
        if not city.boundary.covers(sh.LineString(inland)):
            raise ValueError("Opening crosses another bank or town")
    else:
        main = max(sh.get_parts(donor.union(city)), key=lambda part: part.intersection(city).area)
        inland = rule["inland"]
    boundary = ring_path(main.exterior, sites)
    if not boundary:
        raise ValueError("Missing outer arc")
    pocket = sh.Polygon(boundary + inland)
    if not pocket.is_valid or not main.covers(pocket):
        raise ValueError("Opening crosses the exterior")
    remainder, expanded = donor.difference(pocket), city.union(pocket)
    if expanded.area <= city.area or remainder.area < donor.area * .75:
        raise ValueError("Unexpected change of area")
    if any(sh.get_num_geometries(after) > sh.get_num_geometries(before)
           for before, after in [(donor, remainder), (city, expanded)]):
        raise ValueError("Opening would detach a parcel")
    return remainder, expanded


def apply_neighborhoods(canvas, rules, scope, *, owners=None, controllers=None, cores=None):
    changed = []
    for rule in rules:
        if scope not in rule["maps"]:
            continue
        donor, city = rule["donor"], rule["city"]
        try:
            for registry in (owners, controllers, cores):
                if registry and registry[donor] != registry[city]:
                    raise ValueError("Opening would cross a political boundary")
            updated = open_neighborhood(canvas.shape(donor), canvas.shape(city), rule)
            if canvas.replace((donor, city), updated):
                changed.append(city)
        except (ValueError, KeyError, sh.errors.GEOSException) as exc:
            raise ValueError(f"{scope} · {donor} → {city}: {exc}") from exc
    return changed


def replace_shared_edge(first, second, line):
    """Replace just one stretch even when the two regions meet in several places."""
    replacement = sh.LineString(line)
    if first.boundary.covers(replacement) and second.boundary.covers(replacement):
        return first, second
    if not replacement.is_simple:
        raise ValueError("Self-crossing frontier")
    shared = first.boundary.intersection(second.boundary)
    sites = [line[0], line[-1]]

    def redraw(shape):
        pieces = []
        replaced = False
        for part in sh.get_parts(shape):
            for ends, middle in ((sites, line[1:-1]), (sites[::-1], line[-2:0:-1])):
                path = ring_path(part.exterior, ends)
                if path and shared.covers(sh.LineString(path)):
                    if replaced:
                        raise ValueError("Ambiguous shared edge")
                    other = ring_path(part.exterior, ends[::-1])
                    pieces.append(sh.Polygon(other + middle, part.interiors))
                    replaced = True
                    break
            else:
                pieces.append(part)
        if not replaced:
            raise ValueError(f"Missing shared edge at {sites}")
        return sh.union_all(pieces)

    return redraw(first), redraw(second)


def already_subdivided(ids, indices, splits):
    missing = [fid for fid in ids if fid not in indices]
    return bool(missing) and all(fid in splits and all(c in indices for c in splits[fid]) for fid in missing)


def apply_edges(canvas, rules, splits):
    for rule in rules:
        ids = rule["features"]
        if already_subdivided(ids, canvas.indices, splits):
            continue  # Already subdivided at the new frontier.
        try:
            updated = replace_shared_edge(*[canvas.shape(fid) for fid in ids], rule["line"])
            canvas.replace(ids, updated)
        except (ValueError, KeyError, sh.errors.GEOSException) as exc:
            raise ValueError(f"Failed to redraw {rule['name']}: {exc}") from exc


def absorb_enclosed_fragments(canvas, rules, scope, *, owners=None, controllers=None, cores=None):
    """Return identified, uninhabited pieces to the parcel around them.

    No whole feature may disappear. Explicit anchors avoid confusing a small
    detached polygon with a neighboring town or an island in a lake.
    """
    for rule in rules:
        if scope not in rule["maps"]:
            continue
        source, target = rule["source"], rule["target"]
        for registry in (owners, controllers, cores):
            if registry and registry[source] != registry[target]:
                raise ValueError(f"Fragment crosses political boundary: {source}/{target}")
        point = sh.Point(rule["anchor"])
        src, dst = canvas.shape(source), canvas.shape(target)
        if dst.contains(point):
            continue
        parts = [part for part in sh.get_parts(src) if part.contains(point)]
        # After aligning the Warta the former enclave can be part of its
        # original mainland. Both anchors must lie in one connected polygon.
        mainland = rule.get("joined_source_anchor")
        if mainland and len(parts) == 1 and parts[0].contains(sh.Point(mainland)):
            continue
        if len(parts) != 1 or parts[0].area > .06 * src.area:
            raise ValueError(f"Missing or oversized fragment of {source} at {point}")
        island = parts[0]
        if not any(sh.Polygon(ring).equals(island) for part in sh.get_parts(dst) for ring in part.interiors):
            raise ValueError(f"Not enclosed: {source} at {point}")
        canvas.replace((source, target), (src.difference(island), dst.union(island)))
