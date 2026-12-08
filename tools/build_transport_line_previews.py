"""Derive connected transport previews from the published full-detail lines."""
from __future__ import annotations

import json
import math
import re
from collections import Counter, defaultdict
from itertools import accumulate, pairwise
from pathlib import Path

import shapely
from shapely.geometry import LineString, MultiLineString

LAYERS = Path(__file__).resolve().parents[1] / "data/transport_layers"
GLOBAL_MIN_KM = {"roads": {"motorway": 35, "trunk": 65},
                 "railways": {"mainline": 0, "regional": 32, "secondary": 90}}
COUNTRY_MIN_KM = {"roads": {"motorway": 8, "trunk": 15, "primary": 22, "secondary": 36},
                  "railways": {"mainline": 0, "regional": 12, "secondary": 22}}
COUNTRY_GRID = {"scale": [0.00001, 0.00001], "translate": [0, 0]}
PREVIEW_RULE = "Active lines joined by class, route reference and smallest turn, then selected by chain length."


def line_class(props, key):
    if props.get("status", "active") != "active":
        return ""
    explicit = str(props.get("class") or "").strip().lower()
    if explicit in COUNTRY_MIN_KM[key]:
        return explicit
    if key == "roads":
        return (props.get("road_class") or "").removesuffix("_link")
    if "line_class" in props:
        return {"high_speed": "mainline", "trunk": "regional"}.get(props["line_class"], "secondary")
    if "network_class" in props:
        return "mainline" if props.get("strategic_network") == "S" else "regional"
    if "railway" in props:
        return "regional" if props["railway"] == "rail" else "secondary"
    if "rail_category" in props:
        return "regional" if re.search(r"(?:^|,)\s*110[0124]\s*(?:,|$)", str(props["rail_category"])) else "secondary"
    return "regional"


def grid_points(coords, transform):
    sx, sy = transform["scale"]
    tx, ty = transform["translate"]
    return [(round((x - tx) / sx), round((y - ty) / sy)) for x, y in coords]


def topology_lines(topo, key):
    if "transform" in topo:
        arcs = [list(zip(accumulate(x for x, y in arc), accumulate(y for x, y in arc))) for arc in topo["arcs"]]
    else:
        arcs = [grid_points(arc, COUNTRY_GRID) for arc in topo["arcs"]]
    for g in topo["objects"][key]["geometries"]:
        for refs in [g["arcs"]] if g["type"] == "LineString" else g["arcs"]:
            coords = []
            for ref in refs:
                arc = arcs[ref] if ref >= 0 else arcs[~ref][::-1]
                coords.extend(arc[1:] if coords else arc)
            yield g["properties"], coords


def node_lines(rows, key, thresholds):
    lines, properties, classes = [], [], []
    nodes = {}
    for props, coords in rows:
        cls = line_class(props, key)
        if cls not in thresholds or len(coords) < 2:
            continue
        for i in (0, -1):
            x, y = coords[i]
            if (x, y) not in nodes:
                # Snap to an existing endpoint within one source grid step.
                nodes[x, y] = next((p for p in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1))
                                     if nodes.get(p) == p), (x, y))
            coords[i] = nodes[x, y]
        coords = [p for i, p in enumerate(coords) if i == 0 or p != coords[i - 1]]
        if len(coords) > 1:
            lines.append(LineString(coords))
            properties.append(props)
            classes.append(cls)
    if not lines:
        return [], 0
    # Node endpoint-to-interior contacts only. Interior crossings can be grade-separated.
    coords_by_line = [list(line.coords) for line in lines]
    vertices = list(dict.fromkeys(at for coords in coords_by_line for at in (coords[0], coords[-1])))
    pairs = shapely.STRtree(lines).query(shapely.points(vertices), predicate="dwithin", distance=1)
    cuts = defaultdict(list)
    for vertex_index, line_index in zip(*pairs):
        p = vertices[vertex_index]
        coords = coords_by_line[line_index]
        if math.dist(p, coords[0]) <= 1 or math.dist(p, coords[-1]) <= 1:
            continue
        position = lines[line_index].project(shapely.Point(p))
        if 0 < position < lines[line_index].length:
            cuts[line_index].append((position, p))
    edges = []
    for i, coords in enumerate(coords_by_line):
        stops = cuts.get(i)
        if not stops:
            edges.append((properties[i], classes[i], coords))
            continue
        distances = list(accumulate((math.dist(a, b) for a, b in pairwise(coords)), initial=0))
        start, last = coords[0], 0
        for pos, point in sorted(stops) + [(distances[-1], coords[-1])]:
            part = [start]
            while last + 1 < len(coords) and distances[last + 1] < pos:
                last += 1
                if part[-1] != coords[last]:
                    part.append(coords[last])
            if part[-1] != point:
                part.append(point)
            if len(part) > 1:
                edges.append((properties[i], classes[i], part))
            if last + 1 < len(coords) and distances[last + 1] == pos:
                last += 1
            start = point
    return edges, sum(map(len, cuts.values()))


def derive_chains(rows, key, transform, thresholds):
    edges, contacts = node_lines(rows, key, thresholds)
    sx, sy = transform["scale"]
    tx, ty = transform["translate"]
    ends = defaultdict(list)
    degree = Counter()
    lengths = []
    for i, (_, cls, coords) in enumerate(edges):
        length = 0
        for (x, y), (u, v) in pairwise(coords):
            dx = ((u - x) * sx + 180) % 360 - 180
            length += math.hypot(dx * math.cos(math.radians((v + y) * sy / 2 + ty)), (v - y) * sy)
        lengths.append(length * math.pi / 180 * 6371.0088)
        for side, at in enumerate((coords[0], coords[-1])):
            ends[cls, at].append(2 * i + side)
            degree[at] += 1

    def heading(end):
        props, _, coords = edges[end // 2]
        at, near = (coords[-1], coords[-2]) if end % 2 else (coords[0], coords[1])
        dx = (near[0] - at[0]) * sx * math.cos(math.radians(at[1] * sy + ty))
        dy = (near[1] - at[1]) * sy
        norm = math.hypot(dx, dy)
        return dx / norm, dy / norm, props.get("ref") or props.get("line_number") or props.get("name")

    links = {}
    for incident in ends.values():
        if len(incident) == 2:
            a, b = incident
            links[a], links[b] = b, a
        elif len(incident) > 2:
            directions = [heading(e) for e in incident]
            pairs = []
            for j, (dx, dy, route) in enumerate(directions):
                for k in range(j + 1, len(incident)):
                    ux, uy, other = directions[k]
                    alignment = -(dx * ux + dy * uy)
                    if alignment > .5:
                        pairs.append((-(alignment + bool(route and route == other)), incident[j], incident[k]))
            for _, a, b in sorted(pairs):
                if a not in links and b not in links:
                    links[a], links[b] = b, a

    used, ids = set(), Counter()
    selected = []
    sections = []
    single = 0
    # Start at unpaired ends first, then visit any closed loops.
    open_ends = [end for end in range(2 * len(edges)) if end not in links]
    for start in open_ends + list(range(0, 2 * len(edges), 2)):
        end = start
        chain = []
        while end is not None and end // 2 not in used:
            used.add(end // 2)
            chain.append(end)
            end = links.get(end ^ 1)
        if not chain:
            continue
        dominant = max((e // 2 for e in chain), key=lengths.__getitem__)
        props, cls, _ = edges[dominant]
        km = sum(lengths[e // 2] for e in chain)
        if km < thresholds[cls]:
            continue
        coords = []
        for e in chain:
            part = edges[e // 2][2]
            if e % 2:
                part = part[::-1]
            coords.extend(part[1:] if coords else part)
        anchors = [0] + [j for j in range(1, len(coords) - 1) if degree[coords[j]] > 2] + [len(coords) - 1]
        for a, b in pairwise(anchors):
            sections.append([(x * sx + tx, y * sy + ty) for x, y in coords[a:b + 1]])
        props = props.copy()
        if "id" in props:
            identifier = props["id"]
            ids[identifier] += 1
            if ids[identifier] > 1:
                props["id"] = f"{identifier}:{ids[identifier]}"
        if "length_m" in props:
            props["length_m"] = round(km * 1000)
        selected.append((props, len(anchors) - 1))
        single += len(chain) == 1
    # Simplify all retained stretches together so parallel routes do not acquire crossings.
    network = MultiLineString(sections).simplify(.002, preserve_topology=True)
    simplified = iter(shapely.get_parts(network))
    chains = []
    for props, section_count in selected:
        coords = []
        for _ in range(section_count):
            points = list(next(simplified).coords)
            coords.extend(points[1:] if coords else points)
        chains.append((props, coords))
    return chains, {"endpoint_interior_contacts": contacts, "chain_count": len(chains), "single_edge_chains": single}


def write_preview(full, preview, key, thresholds):
    topo = json.loads(full.read_bytes())
    transform = topo.get("transform", COUNTRY_GRID)
    chains, stats = derive_chains(topology_lines(topo, key), key, transform, thresholds)
    arcs, geometries = [], []
    for i, (props, coords) in enumerate(chains):
        points = grid_points(coords, transform)
        arcs.append([points[0]] + [(u - x, v - y) for (x, y), (u, v) in pairwise(points)])
        geometries.append({"type": "LineString", "properties": props, "arcs": [i], "id": i})
    out = {"type": "Topology", "objects": {key: {"type": "GeometryCollection", "geometries": geometries}},
           "transform": transform, "arcs": arcs}
    preview.write_bytes(json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode())
    return stats


def main():
    coverage = json.loads((LAYERS / "country_coverage.json").read_bytes())
    for family, key, shard_pattern in (("road", "roads", "global_road/shards/*"),
                                       ("rail", "railways", "global_rail/regions/*/shards/*")):
        filename = f"{key}.preview.topo.json"
        previews = sorted(LAYERS.glob(f"{shard_pattern}/{filename}"))
        previews.extend(LAYERS / pack / filename for pack, item in coverage.items() if item["family"] == family)
        for preview in previews:
            country = preview.parent.parent == LAYERS
            thresholds = (COUNTRY_MIN_KM if country else GLOBAL_MIN_KM)[key]
            audit_file = preview.with_name("build_audit.json")
            audit = json.loads(audit_file.read_bytes())
            audit["preview_chains"] = write_preview(preview.with_name(f"{key}.topo.json"), preview, key, thresholds)
            audit["preview_thresholds_m"] = {cls: km * 1000 for cls, km in thresholds.items()}
            audit["preview_rule"] = PREVIEW_RULE
            audit_file.write_text(json.dumps(audit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(preview.parent.name, audit["preview_chains"], flush=True)


if __name__ == "__main__":
    main()
