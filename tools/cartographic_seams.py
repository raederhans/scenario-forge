"""Remove double-painted strips between the German, Polish and Belarusian layers.

Some county sources encode both banks of a frontier in both neighbors.
Prefer the narrower parcel at these small intersections, so that a suburb
or a pre-existing border split isn't erased by the surrounding region.
"""

from __future__ import annotations

from collections import defaultdict

import shapely as sh

from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2, decode_political


def overlapping_groups(shapes):
    """Process connected sets together. Pairwise edits can leave triple overlaps."""
    keys = sorted(shapes)
    tree = sh.STRtree([shapes[fid] for fid in keys])
    adjacent = defaultdict(set)
    for i, fid in enumerate(keys):
        for j in tree.query(shapes[fid], predicate="intersects"):
            if j >= i:
                continue
            other = keys[j]
            if shapes[fid].intersection(shapes[other]).area > AREA_TOLERANCE:
                adjacent[fid].add(other)
                adjacent[other].add(fid)
    while adjacent:
        stack, group = [min(adjacent)], set()
        while stack:
            fid = stack.pop()
            if fid not in group:
                group.add(fid)
                stack.extend(adjacent.pop(fid, set()))
        yield sorted(group)


def separate_strips(original):
    order = sorted(range(len(original)), key=lambda i: original[i].area)
    result = list(original)
    for position, index in enumerate(order):
        shape = original[index]
        earlier = [original[i] for i in order[:position] if shape.intersects(original[i])]
        if earlier:
            result[index] = shape.difference(sh.union_all(earlier))

    # A crossing can detach the pointed end of a strip. Return only this
    # small piece to the neighbor with the longest actual common edge.
    for index, shape in enumerate(original):
        parts = sorted(sh.get_parts(result[index]), key=lambda p: -p.area)
        for tip in parts[sh.get_num_geometries(shape):]:
            if area_km2(tip) > 4:
                raise ValueError("Large detached component at a frontier")
            contacts = [(face.boundary.intersection(tip.boundary).length, j)
                        for j, face in enumerate(result) if j != index and face.intersects(tip)]
            if not contacts or max(contacts)[0] == 0:
                raise ValueError("Isolated fragment at a frontier")
            _, target = max(contacts)
            result[target] = result[target].union(tip)
            result[index] = result[index].difference(tip)
    if any(a.difference(b).area > .05 * a.area or area_km2(b.difference(a)) > 4 for a, b in zip(original, result)):
        raise ValueError("Overlapping area exceeds the limit for a border strip")
    return result


def stitch_counties(canvas):
    shapes = {}
    for fid, i in canvas.indices.items():
        if not fid.startswith(("DE", "PL_", "BY_")) or "_FB_" in fid:
            continue
        # Some archived versions have zero-area collapsed rings, e.g. DE80N.
        # Never repair a self-crossing area implicitly.
        face, skipped = decode_political(canvas.topology, canvas.rows[i])
        if face is None or face.is_empty or not face.is_valid:
            raise ValueError(f"Invalid county outline: {fid}")
        shapes[fid] = face
        if skipped:
            canvas.shapes[i] = face
    for ids in overlapping_groups(shapes):
        try:
            canvas.replace(ids, separate_strips([canvas.shape(fid) for fid in ids]))
        except (ValueError, sh.errors.GEOSException) as exc:
            raise ValueError(f"Overlapping counties at {ids[0]} ({len(ids)} parcels): {exc}") from exc
