"""Divide oversized regions at named towns and open all sides of city rings.

These are schematic internal boundaries for painting. Each endpoint snaps
to an existing outer or city-ring vertex. No tessellation, external boundary
movement or change to the center city's ID is involved.
"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
import math

import shapely as sh
from shapely.affinity import scale
from shapely.ops import polygonize

from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.cartographic_geometry import validate_partition
from tools.fill_political_coverage_gaps import area_km2


def enlarge_minsk(canvas):
    """Remove the overlapping outline in the general map and grow the capital."""
    host, city = "BY_INT_MINSK", "BY_CITY_MINSK"
    if host not in canvas.indices:
        return
    base, urban = canvas.shape(host), canvas.shape(city)
    if area_km2(urban) >= 340:
        return
    center = urban.centroid
    sx = 111.32 * math.cos(math.radians(center.y))
    footprint = scale(urban, sx, 111.13, origin=center)
    rim = footprint.convex_hull.buffer(3.0, quad_segs=3).simplify(0.8)
    mask = scale(rim, 1 / sx, 1 / 111.13, origin=center)
    city_face = urban.union(base.intersection(mask))
    canvas.replace((host, city), (base.difference(city_face), city_face))


def snap_endpoint(main, xy, towards, ring):
    # Start with the closest original vertex. At sharp headlands it may be
    # hidden behind a bend, so require a visible route into the polygon.
    cosine = math.cos(math.radians(xy[1]))

    def distance(point):
        return math.hypot((point[0] - xy[0]) * cosine, point[1] - xy[1])

    for candidate in sorted(ring.coords, key=distance):
        if distance(candidate) > .28:
            break
        line = sh.LineString([candidate, towards])
        if main.covers(line) and line.intersection(main.boundary).equals(sh.Point(candidate)):
            return candidate
    raise ValueError(f"No visible boundary vertex for {xy} towards {towards}")


def sectors(parent, rule):
    parts = sorted(sh.get_parts(parent), key=lambda q: -q.area)
    main = parts[0]
    lines = []
    anchors = Counter(tuple(p) for path in rule["lines"] for p in path)
    # A repeated control point is an internal junction shared by two cuts.
    # Where there is a city, the lines start at the city and go outwards.
    hole = None
    if "city" in rule:
        hole = max(main.interiors, key=lambda ring: sh.Polygon(ring).area)
    for path in rule["lines"]:
        coords = [tuple(p) for p in path]
        for i, j in ((0, 1), (-1, -2)):
            if anchors[coords[i]] == 1:
                ring = hole if i == 0 and hole is not None else main.exterior
                coords[i] = snap_endpoint(main, coords[i], coords[j], ring)
        line = sh.LineString(coords)
        if not line.is_simple or not main.covers(line):
            raise ValueError(f"Cut crosses the boundary near {line.difference(main).wkt[:140]}")
        lines.append(line)

    # Polygonize only the active rings. Keep tiny holes exactly as supplied.
    boundaries = [main.exterior, *lines]
    if hole is not None:
        boundaries.append(hole)
    shells = list(polygonize(sh.union_all(boundaries)))
    if hole is not None:
        shells = [shell for shell in shells if not shell.equals(sh.Polygon(hole))]
    return assemble_sectors(parent, rule, restore_holes(shells, main, hole) + parts[1:])


def restore_holes(shells, main, hole):
    return [sh.Polygon(shell.exterior, [
        r for r in main.interiors if (hole is None or not r.equals(hole))
        and shell.covers(sh.Polygon(r).representative_point())
    ]) for shell in shells]


def northern_sectors(canvas, parent, rule):
    """Cut one urban ring at a time. Several towns may share one outer district."""
    parts = list(sh.get_parts(parent))
    for path in rule["paths"]:
        city = canvas.shape(path["city"])
        town = max(sh.get_parts(city), key=lambda q: q.area).representative_point()
        matches = [
            (index, ring) for index, part in enumerate(parts) for ring in part.interiors
            if sh.Polygon(ring).contains(town)
        ]
        if len(matches) != 1:
            raise ValueError(f"Missing or ambiguous city ring: {path['city']}")
        index, hole = matches[0]
        main = parts[index]
        boundaries = [main.exterior, hole]
        for line in path["lines"]:
            coords = list(line)
            for end, ring in ((0, hole), (-1, main.exterior)):
                point = min(ring.coords, key=lambda xy: math.dist(coords[end], xy))
                if math.dist(point, coords[end]) > 1e-6:
                    raise ValueError(f"Missing endpoint at {coords[end]}")
                coords[end] = point
            cut = sh.LineString(coords)
            if not cut.is_simple or not main.covers(cut) or not cut.intersection(main.boundary).equals(cut.boundary):
                raise ValueError(f"Invalid rural division at {coords[0]}")
            boundaries.append(cut)
        shells = [p for p in polygonize(sh.union_all(boundaries)) if not p.equals(sh.Polygon(hole))]
        faces = restore_holes(shells, main, hole)
        if len(faces) != 2 or any(p.boundary.intersection(city.boundary).length < .003 for p in faces):
            raise ValueError(f"Both sides must reach the city of {path['city']}")
        parts[index:index + 1] = faces
    return assemble_sectors(parent, rule, parts)


def assemble_sectors(parent, rule, parts):
    selected = []
    for row in rule["regions"]:
        point = sh.Point(row["anchor"])
        matched = [i for i, shell in enumerate(parts) if shell.contains(point)]
        if len(matched) != 1 or matched[0] in selected:
            raise ValueError(f"Ambiguous anchor for {row['suffix']}: {point}")
        selected.append(matched[0])
    groups = [[parts[i]] for i in selected]
    for i, island in enumerate(parts):
        if i in selected:
            continue
        if island.area > .2 * max(group[0].area for group in groups):
            raise ValueError(f"Missing anchor at {island.bounds}")
        choice = min(range(len(groups)), key=lambda j: groups[j][0].distance(island))
        groups[choice].append(island)
    faces = [sh.union_all(group) for group in groups]
    if any(area_km2(face) < 90 for face in faces):
        raise ValueError("Unexpectedly small sector")
    validate_partition([parent], faces, new_faces=len(faces) - 1)
    return faces


def apply_sectors(canvas, rules, scope):
    """Replace the parent at its original index and append its other children."""
    splits = {}
    for rule in rules:
        if scope not in rule["maps"]:
            continue
        parent = rule["parent"]
        children = [parent + "__SPLIT_" + row["suffix"] for row in rule["regions"]]
        splits[parent] = children
        if parent not in canvas.indices and all(fid in canvas.indices for fid in children):
            continue
        if any(fid in canvas.indices for fid in children):
            raise ValueError(f"Partially occupied split IDs for {parent}")
        original = canvas.shape(parent)
        try:
            result = northern_sectors(canvas, original, rule) if "paths" in rule else sectors(original, rule)
        except (ValueError, sh.errors.GEOSException) as exc:
            raise ValueError(f"{scope}/{parent}: {exc}") from exc
        if "city" in rule:
            center = canvas.shape(rule["city"])
            for face in result:
                if face.boundary.intersection(center.boundary).length < 0.003:
                    raise ValueError(f"{parent}: small or missing contact with central city")
        index = canvas.indices.pop(parent)
        indices = [index]
        source = canvas.rows[index]
        for _ in children[1:]:
            indices.append(len(canvas.rows))
            canvas.rows.append({"type": "Polygon", "properties": {}, "arcs": []})
            if "computed_neighbors" in canvas.political:
                canvas.political["computed_neighbors"].append([])
        original_props = source["properties"]
        for i, child, region in zip(indices, children, rule["regions"]):
            props = deepcopy(original_props)
            props.update(id=child, name=region["en"], name_en=region["en"], name_zh=region["zh"])
            props["aliases"] = list(dict.fromkeys([
                *props.get("aliases", []), original_props.get("name", parent),
            ]))
            canvas.rows[i]["properties"] = props
            if "id" in source:
                canvas.rows[i]["id"] = child
            canvas.indices[child] = i
        apply_geometry_group(
            canvas.topology, canvas.rows, canvas.shapes, indices, result, canvas.arc_users,
            validate=lambda actual: validate_partition([original], actual, new_faces=len(children) - 1),
        )
        canvas.changed.update(indices)
    return splits
