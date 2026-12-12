"""Geographic extents for country panel links before detailed map chunks load."""
from __future__ import annotations

from functools import cache


def _arc_ids(nested):
    if isinstance(nested, int):
        yield nested if nested >= 0 else ~nested
    else:
        for item in nested:
            yield from _arc_ids(item)


def panel_bounds(topology, rows):
    """Yield each linked row and its bounding box, decoding only the referenced arcs."""
    geometry = {
        item["properties"]["id"]: item["arcs"]
        for item in topology["objects"]["political"]["geometries"]
        if item.get("properties", {}).get("id") and item.get("arcs")
    }
    transform = topology.get("transform")
    arcs = topology["arcs"]

    @cache
    def arc_bounds(index):
        points = arcs[index]
        if transform:
            x = y = 0
            sx, sy = transform["scale"]
            tx, ty = transform["translate"]
            absolute = []
            for dx, dy in points:
                x += dx
                y += dy
                absolute.append((x * sx + tx, y * sy + ty))
            points = absolute
        xs, ys = zip(*points)
        return min(xs), min(ys), max(xs), max(ys)

    for row in rows:
        if not row.get("ids"):
            continue
        indexes = {index for feature in row["ids"] for index in _arc_ids(geometry[feature])}
        west, south, east, north = zip(*(arc_bounds(index) for index in indexes))
        yield row, (min(west), min(south), max(east), max(north))
