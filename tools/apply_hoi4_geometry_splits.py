from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
import argparse
import functools
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import numpy as np
import shapely
from pyproj import Geod
from shapely.geometry import LineString, shape, mapping
from shapely.geometry.polygon import orient

from map_builder.regional_geometry import (
    _absolute_topology, _compact_arcs, _decode_geometry, _encode_exact_coverage,
    _geometries, _offset_arcs, _update_bbox,
)
from tools.rebuild_polar_assets import read, write, refresh_neighbors
from tools.materialize_polar_scenarios import refresh_scenario
from tools.rebind_city_hosts import rebind_city_hosts
from tools.check_scenario_contracts import write_json, _minimal_geo_locale_patch_payload


def area_km2(geometry):
    polygons = [geometry] if geometry.geom_type == "Polygon" else geometry.geoms
    geod = Geod(ellps="WGS84")
    return sum(abs(geod.geometry_area_perimeter(orient(p, sign=1))[0]) for p in polygons) / 1e6


def arc_ids(value):
    if isinstance(value, list):
        for item in value:
            yield from arc_ids(item)
    else:
        yield value if value >= 0 else ~value


def share_cut_arcs(topology, cuts):
    for index, boundaries in cuts.items():
        boundary = shapely.union_all(boundaries)
        arc = topology["arcs"][index]
        noded = [arc[0]]
        for a, b in zip(arc, arc[1:]):
            segment = LineString([a, b])
            points = {tuple(p) for p in shapely.get_coordinates(segment.intersection(boundary))}
            points -= {tuple(a), tuple(b)}
            noded.extend([list(p) for p in sorted(points, key=lambda p: (p[0]-a[0])**2 + (p[1]-a[1])**2)])
            noded.append(b)
        topology["arcs"][index] = noded
    junctions = {tuple(p) for arc in topology["arcs"] for p in (arc[0], arc[-1])}
    arcs, registry, remap = [], {}, {}
    for index, arc in enumerate(topology["arcs"]):
        indices, start = [], 0
        for end in range(1, len(arc)):
            if tuple(arc[end]) not in junctions and end != len(arc)-1:
                continue
            forward = tuple(map(tuple, arc[start:end+1]))
            canonical = min(forward, forward[::-1])
            if canonical not in registry:
                registry[canonical] = len(arcs)
                arcs.append([list(p) for p in canonical])
            number = registry[canonical]
            indices.append(number if canonical == forward else ~number)
            start = end
        remap[index] = indices

    def rewrite(value):
        if not value or isinstance(value[0], list):
            return [rewrite(v) for v in value]
        return [new for old in value for new in
                (remap[old] if old >= 0 else [~i for i in reversed(remap[~old])])]

    for obj in topology["objects"].values():
        for row in _geometries(obj):
            if "arcs" in row:
                row["arcs"] = rewrite(row["arcs"])
    topology["arcs"] = arcs
    _compact_arcs(topology)


def entry_parts(entry):
    binary = any(key in entry for key in ("polygon", "inside", "outside"))
    multi = any(key in entry for key in ("parts", "remainder"))
    if binary == multi or (binary and not all(key in entry for key in ("polygon", "inside", "outside"))) or (multi and "parts" not in entry):
        raise ValueError(f"Split entry must use exactly one rule format: {entry['id']}")
    if binary:
        return [entry["inside"], entry["outside"]]
    return [*entry["parts"], *([entry["remainder"]] if "remainder" in entry else [])]


def entry_child_ids(entry, parent):
    return [parent + "__SPLIT_" + part["suffix"] for part in entry_parts(entry)]


def scenario_entry(entry, scenario):
    """Apply a part's per-scenario name override (``scenario_names: {scenario: {name_en, name_zh}}``)."""
    entry = deepcopy(entry)
    for key in ("parts", "remainder", "inside", "outside"):
        definitions = entry.get(key)
        for part in definitions if isinstance(definitions, list) else [definitions] if definitions else []:
            part.update(part.pop("scenario_names", {}).get(scenario, {}))
    return entry


def load_cut_geometry(spec, rules_dir):
    if ("polygon" in spec) == ("polygon_source" in spec):
        raise ValueError("Exactly one of polygon and polygon_source is required")
    if "polygon" in spec:
        geometry = shape(spec["polygon"])
    else:
        source = spec["polygon_source"]
        collection = read(Path(rules_dir) / source["path"])
        crs = collection.get("crs", {}).get("properties", {}).get("name", "")
        if crs and crs not in {"urn:ogc:def:crs:OGC:1.3:CRS84", "EPSG:4326", "urn:ogc:def:crs:EPSG::4326"}:
            raise ValueError(f"Unsupported cut CRS: {crs}")
        values = set(source["values"])
        selected = [f for f in collection["features"] if f["properties"].get(source["property"]) in values]
        missing = values - {f["properties"][source["property"]] for f in selected}
        if missing:
            raise ValueError(f"Missing cut units: {sorted(missing)}")
        geometries = [shape(f["geometry"]) for f in selected]
        if any(g.is_empty or not g.is_valid or g.geom_type not in {"Polygon", "MultiPolygon"} for g in geometries):
            raise ValueError("Invalid source cut geometry")
        geometry = shapely.union_all(geometries)
    if geometry.is_empty or not geometry.is_valid or geometry.geom_type not in {"Polygon", "MultiPolygon"}:
        raise ValueError("Invalid cut geometry")
    xmin, ymin, xmax, ymax = geometry.bounds
    if xmin < -180 or xmax > 180 or ymin < -90 or ymax > 90:
        raise ValueError("Cut coordinates must be longitude/latitude")
    return geometry


def validate_partition_plan(rules):
    parents, children = set(), set()
    for entry in rules["entries"]:
        definitions = entry_parts(entry)
        suffixes = [part["suffix"] for part in definitions]
        if len(suffixes) != len(set(suffixes)):
            raise ValueError(f"Duplicate suffix: {entry['id']}")
        for parent in entry["feature_ids"]:
            if parent in parents:
                raise ValueError(f"Duplicate parent: {parent}")
            parents.add(parent)
            ids = set(entry_child_ids(entry, parent))
            if children & ids:
                raise ValueError(f"Conflicting children: {parent}")
            children.update(ids)
    if parents & children:
        raise ValueError("Nested split parents are not allowed")


def compile_external_parts(rules, rules_dir, topology, lineage=None):
    validate_partition_plan(rules)
    result = deepcopy(rules)
    result["entries"] = []
    absolute = _absolute_topology(topology)
    rows = {r["properties"]["id"]: r for r in absolute["objects"]["political"]["geometries"]}
    for entry in rules["entries"]:
        if "parts" not in entry:
            result["entries"].append(deepcopy(entry))
            continue
        masks = [load_cut_geometry(p, rules_dir) for p in entry["parts"]]
        for parent in entry["feature_ids"]:
            if parent in rows:
                if any(child in rows for child in entry_child_ids(entry, parent)):
                    raise ValueError(f"Existing split child conflicts with parent: {parent}")
                original = _decode_geometry(absolute, rows[parent])
            else:
                children = (lineage or {}).get(parent, entry_child_ids(entry, parent))
                if not children or any(child not in rows for child in children):
                    raise ValueError(f"Missing split parent or children: {parent}")
                original = shapely.union_all([_decode_geometry(absolute, rows[child]) for child in children])
            compiled = deepcopy(entry)
            compiled["feature_ids"], compiled["parts"] = [parent], []
            remaining = original
            for part, mask in zip(entry["parts"], masks):
                clipped = remaining.intersection(mask)
                if clipped.area == 0:
                    continue
                if clipped.geom_type == "GeometryCollection":
                    clipped = shapely.union_all([g for g in clipped.geoms if g.geom_type in {"Polygon", "MultiPolygon"}])
                definition = {k: v for k, v in part.items() if k not in {"polygon", "polygon_source"}}
                compiled["parts"].append({**definition, "polygon": mapping(clipped)})
                remaining = remaining.difference(mask)
            if not compiled["parts"]:
                continue
            if remaining.is_empty:
                compiled.pop("remainder", None)
            result["entries"].append(compiled)
    validate_partition_plan(result)
    return result


NODE_DISTANCE = 1e-9


def _segments(lines):
    # Unique segments: a mask edge lying on the outline would otherwise appear twice, and polygonize
    # drops the faces around a doubled edge.
    unique = {tuple(sorted(pair)) for line in lines
              for pair in zip(line.coords, list(line.coords)[1:]) if pair[0] != pair[1]}
    return [LineString(pair) for pair in sorted(unique)]


def cut_linework(original, polygons):
    """Crossings of the masks with the parent's outline, and the mask lines inside the parent.

    Clipping each mask in turn computes every crossing again in a separate overlay; the copies differ in
    the last bits, so sibling and neighbour edges stop matching exactly. With ``exact_noding`` the
    crossings are computed once here, inserted into the shared arcs, and reused by every side.
    """
    boundary = original.boundary
    lines = shapely.union_all([boundary, *[polygon.boundary for polygon in polygons]])
    known = {tuple(p) for p in shapely.get_coordinates(boundary)}
    interior, outline = [], []
    for piece in shapely.get_parts(lines):
        middle = piece.interpolate(0.5, normalized=True)
        if boundary.distance(middle) < NODE_DISTANCE:
            outline.append(piece)
        elif original.contains(middle):
            interior.append(piece)
    # Walk the noded outline back into whole rings: each crossing then sits between the two original
    # vertices of the segment it was computed on. Guessing by distance fails on hairline spikes, where
    # both edges of the spike pass within 1e-17 of the crossing.
    crossings = defaultdict(set)
    for line in shapely.get_parts(shapely.line_merge(shapely.MultiLineString(outline))):
        coords = [tuple(p) for p in line.coords]
        closed = coords[0] == coords[-1]
        if closed:
            coords = coords[:-1]
        anchors = [i for i, p in enumerate(coords) if p in known]
        for i, point in enumerate(coords):
            if point in known:
                continue
            before = [a for a in anchors if a < i] or ([anchors[-1]] if closed and anchors else [])
            after = [a for a in anchors if a > i] or ([anchors[0]] if closed and anchors else [])
            crossings[point].add(tuple(sorted((coords[before[-1]], coords[after[0]])))
                                 if before and after else None)
    return dict(crossings), interior


def arc_index_tree(topology):
    envelopes = [shapely.envelope(shapely.multipoints(arc)) for arc in topology["arcs"]]
    return shapely.STRtree(envelopes)


def _nearest_segment(arc, point):
    coords = np.asarray(arc, dtype=float)
    a, b = coords[:-1], coords[1:]
    d = b - a
    length2 = (d * d).sum(axis=1)
    t = np.where(length2 > 0, ((point - a) * d).sum(axis=1) / np.where(length2 > 0, length2, 1), 0)
    closest = a + np.clip(t, 0, 1)[:, None] * d
    distance = np.hypot(*(closest - point).T)
    k = int(distance.argmin())
    return k, float(distance[k]), float(t[k])


def assign_crossings(topology, row, crossings, inserts, tree):
    """Node the parent's own segment each crossing was computed on, and every neighbour arc passing
    within NODE_DISTANCE of it (outlines that run along each other without sharing vertices)."""
    own = set(arc_ids(row["arcs"]))
    segments = defaultdict(list)
    for index in own:
        arc = topology["arcs"][index]
        for k, (a, b) in enumerate(zip(arc, arc[1:])):
            segments[tuple(sorted((tuple(a), tuple(b))))].append((index, k))
    for point, keys in crossings.items():
        location = np.asarray(point, dtype=float)
        placed = [hit for key in keys if key for hit in segments.get(key, ())]
        if not placed:
            index = min(own, key=lambda index: _nearest_segment(topology["arcs"][index], location)[1])
            placed = [(index, _nearest_segment(topology["arcs"][index], location)[0])]
        for index, k in placed:
            inserts[index][k].add(point)
        for index in tree.query(shapely.Point(point), predicate="dwithin", distance=NODE_DISTANCE):
            index = int(index)
            if index in own:
                continue
            k, distance, t = _nearest_segment(topology["arcs"][index], location)
            if distance < NODE_DISTANCE and 0 < t < 1:
                inserts[index][k].add(point)


def _on_segment(coords, a, b):
    """Runs of consecutive ``coords`` within NODE_DISTANCE of segment a-b, strictly between its ends."""
    d = b - a
    length2 = float((d * d).sum())
    if length2 == 0 or not len(coords):
        return []
    t = ((coords - a) * d).sum(axis=1) / length2
    closest = a + np.clip(t, 0, 1)[:, None] * d
    hit = (np.hypot(*(closest - coords).T) < NODE_DISTANCE) & (t > 0) & (t < 1)
    runs, current = [], []
    for row, flag in zip(coords.tolist(), hit):
        if flag:
            current.append(tuple(row))
        elif current:
            runs.append(current)
            current = []
    return runs + ([current] if current else [])


def node_arcs(topology, inserts, tree):
    """Insert the crossings; a segment that gets one also takes the neighbour vertices lying on it.

    TNO has T-junctions where a neighbour's vertex sits on a long edge without being one of its vertices.
    Bending that edge at a crossing would push such a vertex across it, so it is inserted as well."""
    # Neighbour runs are read from the arcs as they were before any insertion.
    snapshot = {index: np.asarray(topology["arcs"][index], dtype=float) for index in inserts}
    original = lambda index: snapshot[index] if index in snapshot else np.asarray(topology["arcs"][index], dtype=float)
    for index, by_segment in inserts.items():
        arc = topology["arcs"][index]
        noded = [arc[0]]
        for k, (a, b) in enumerate(zip(arc, arc[1:])):
            distance = lambda p: (p[0]-a[0])**2 + (p[1]-a[1])**2
            crossings = sorted(by_segment.get(k, ()), key=distance)
            runs = []
            if crossings:
                start, end = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
                for other in tree.query(LineString([a, b]), predicate="dwithin", distance=NODE_DISTANCE):
                    if int(other) != index:
                        # Keep the neighbour's own order: its vertices can fold back by 1e-13 along the edge.
                        for run in _on_segment(original(int(other)), start, end):
                            runs.append(run if distance(run[0]) <= distance(run[-1]) else run[::-1])
            sequence = [p for run in sorted(runs, key=lambda run: distance(run[0])) for p in run]
            for point in crossings:
                # A crossing can fall inside a neighbour run's span; put it where it lies along the edge.
                position = next((i for i, p in enumerate(sequence) if distance(p) > distance(point)), len(sequence))
                sequence.insert(position, point)
            seen = {tuple(a), tuple(b)}
            for p in sequence:
                if p not in seen:
                    seen.add(p)
                    noded.append(list(p))
            noded.append(b)
        topology["arcs"][index] = noded


def screen_insertions(topology, row, inserts, tree, arc_features, by_id):
    """Try each arc's insertions on a scratch copy and keep only those that leave every parcel on that
    arc valid. Returns None when one of the parent's own arcs cannot take its crossings.

    TNO has hairline spikes whose return edge grazes an earlier vertex by 1e-15; bending such an edge by
    a crossing flips that vertex to the other side. A neighbour arc that cannot take the point keeps its
    old T-junction; a parent whose own outline cannot take it keeps sequential clipping.
    """
    own = set(arc_ids(row["arcs"]))
    kept = {}
    for index, by_segment in inserts.items():
        scratch = dict(topology)
        scratch["arcs"] = list(topology["arcs"])
        node_arcs(scratch, {index: by_segment}, tree)
        if all(_decode_geometry(scratch, by_id[fid]).is_valid or not _decode_geometry(topology, by_id[fid]).is_valid
               for fid in arc_features[index]):
            kept[index] = by_segment
        elif index in own:
            return None
    return kept


def noded_partition(original, interior, polygons, keep_remainder):
    """Faces of the already noded outline plus the interior mask lines, each given to the first mask
    holding it (the remainder takes the rest), merged without another overlay."""
    rings = [ring for polygon in shapely.get_parts(original) for ring in [polygon.exterior, *polygon.interiors]]
    faces = [face for face in shapely.get_parts(shapely.polygonize(_segments([*rings, *interior])).geoms)
             if original.contains(face.point_on_surface())]
    groups = [[] for _ in range(len(polygons) + (1 if keep_remainder else 0))]
    for face in faces:
        probe = face.point_on_surface()
        index = next((i for i, polygon in enumerate(polygons) if polygon.contains(probe)), None)
        if index is None:
            if not keep_remainder:
                raise ValueError("Split without remainder must cover parent")
            index = len(polygons)
        groups[index].append(face)
    return [shapely.coverage_union_all(group) if group else shapely.Polygon() for group in groups]


def absorb_specks(parts, limit, exact=False):
    """Hand each detached bit smaller than ``limit`` to the sibling it touches most.

    Sequential clipping against masks drawn on a different resolution leaves float residue of a few
    square metres; publishing rounds such bits into degenerate rings. Moving them between siblings keeps
    the parent's ground unchanged.
    """
    parts = list(parts)
    for index, part in enumerate(parts):
        components = sorted(getattr(part, "geoms", [part]), key=lambda c: c.area, reverse=True)
        kept = components[:1]
        for component in components[1:]:
            halo = component.buffer(1e-7)
            shares = [(halo.intersection(other).area, other_index) for other_index, other in enumerate(parts)
                      if other_index != index and component.area < limit and halo.intersects(other)]
            if not shares:
                kept.append(component)
                continue
            target = max(shares)[1]
            merge = shapely.coverage_union_all if exact else shapely.union_all
            parts[target] = merge([parts[target], component])
        parts[index] = kept[0] if len(kept) == 1 else shapely.MultiPolygon(kept)
    return parts


def merge_detached_parts(parts, exact=False):
    """Keep each part's largest piece; hand every detached piece to the sibling it touches most.

    Masks drawn on another source's parcels leave exclaves where the outlines disagree. Within one parent
    the siblings share owner and outline, so moving such a piece changes no colour or border between
    owners. A piece that touches no sibling (an island) stays where it is.
    """
    count = lambda items: sum(len(shapely.get_parts(item)) for item in items)
    for _ in range(3):
        before = count(parts)
        parts = absorb_specks(parts, float("inf"), exact)
        if count(parts) == before:
            break
    return parts


def fold_exclaves_into_neighbours(result, by_id, geometries, parent_of, owners, exact):
    """Move a child's detached pieces that touch no sibling into the same-owner parcel they touch most.

    Such pieces are exclaves the parent already had (TNO merged parcels carry many); once the parent is
    cut small they stand out. Only parcels of the child's owner take them, unsplit neighbours or children
    of other parents, so no border between owners moves. Returns the unsplit neighbours' new geometries;
    children are updated in ``geometries``.
    """
    children = set(geometries)
    parents = set(parent_of.values())
    owner_of = lambda fid: owners.get(parent_of[fid]) if fid in children else owners.get(fid)
    outside = [fid for fid in by_id if fid not in children and fid not in parents and owners.get(fid) is not None]
    shapes = {fid: _decode_geometry(result, by_id[fid]) for fid in outside}
    candidates = [*outside, *sorted(children)]
    tree = shapely.STRtree([shapes[fid] if fid in shapes else geometries[fid] for fid in candidates])
    grown = {}
    current = lambda fid: geometries[fid] if fid in children else grown.get(fid, shapes[fid])
    merge = shapely.coverage_union_all if exact else shapely.union_all
    for child in sorted(children):
        components = sorted(shapely.get_parts(geometries[child]), key=lambda c: c.area, reverse=True)
        if len(components) < 2:
            continue
        owner, kept = owner_of(child), components[:1]
        for component in components[1:]:
            halo = component.buffer(1e-7)
            shares = [(halo.intersection(current(fid)).area, fid)
                      for fid in (candidates[int(i)] for i in tree.query(halo, predicate="intersects"))
                      if fid != child and owner_of(fid) == owner]
            shares = [share for share in shares if share[0] > 0]
            if not shares:
                kept.append(component)
                continue
            target = max(shares)[1]
            # Coverage union needs exactly matching edges; a neighbour outside the noded parents may not
            # have them, and GEOS then raises or returns an invalid shape.
            try:
                joined = merge([current(target), component])
            except shapely.errors.GEOSException:
                joined = None
            if joined is None or not joined.is_valid:
                joined = shapely.union_all([current(target), component])
            if target in children:
                geometries[target] = joined
            else:
                grown[target] = joined
        geometries[child] = kept[0] if len(kept) == 1 else shapely.MultiPolygon(kept)
    return grown


def split_topology(topology, rules, lineage=None, owners=None):
    validate_partition_plan(rules)
    result = _absolute_topology(topology)
    rows = result["objects"]["political"]["geometries"]
    by_id = {row["properties"]["id"]: row for row in rows}
    lineage = lineage or {}
    splits, additions, geometries, measurements = {}, [], {}, []
    cuts = defaultdict(list)
    exact = bool(rules.get("exact_noding"))
    tolerance = rules["area_tolerance_degrees2"]
    interiors = {}
    if exact:
        inserts = defaultdict(lambda: defaultdict(set))
        tree = arc_index_tree(result)
        arc_features = defaultdict(set)
        for row in rows:
            for index in arc_ids(row.get("arcs", [])):
                arc_features[index].add(row["properties"]["id"])
        for entry in rules["entries"]:
            polygons = [shape(entry["polygon"])] if "polygon" in entry else [shape(part["polygon"]) for part in entry["parts"]]
            for parent in entry["feature_ids"]:
                if parent in by_id and not any(child in by_id for child in entry_child_ids(entry, parent)):
                    crossings, interior = cut_linework(_decode_geometry(result, by_id[parent]), polygons)
                    local = defaultdict(lambda: defaultdict(set))
                    assign_crossings(result, by_id[parent], crossings, local, tree)
                    local = screen_insertions(result, by_id[parent], local, tree, arc_features, by_id)
                    if local is None:
                        print(f"exact noding fell back to clipping: {parent}", file=sys.stderr)
                        continue
                    interiors[parent] = interior
                    for index, by_segment in local.items():
                        for k, points in by_segment.items():
                            inserts[index][k].update(points)
        touched = {fid for index in inserts for fid in arc_features[index]}
        before = {fid for fid in touched if _decode_geometry(result, by_id[fid]).is_valid}
        node_arcs(result, inserts, tree)
        broken = sorted(fid for fid in before if not _decode_geometry(result, by_id[fid]).is_valid)
        if broken:
            raise ValueError(f"Exact noding made parcels invalid: {broken[:5]}")
    for entry in rules["entries"]:
        definitions = entry_parts(entry)
        polygons = [shape(entry["polygon"])] if "polygon" in entry else [shape(part["polygon"]) for part in entry["parts"]]
        if any(not polygon.is_valid for polygon in polygons):
            raise ValueError(f"Invalid cut polygon: {entry['id']}")
        for parent in entry["feature_ids"]:
            children = entry_child_ids(entry, parent)
            if parent not in by_id:
                if all(child in by_id or (lineage.get(child) and all(leaf in by_id for leaf in lineage[child]))
                       for child in children):
                    continue
                raise ValueError(f"Missing split parent or children: {parent}")
            if any(child in by_id for child in children):
                raise ValueError(f"Existing split child conflicts with parent: {parent}")
            row = by_id[parent]
            original = _decode_geometry(result, row)
            remaining = original
            parts = []
            noded = exact and parent in interiors
            if noded:
                keep = "polygon" in entry or "remainder" in entry
                try:
                    parts = noded_partition(original, interiors[parent], polygons, keep)
                except ValueError:
                    raise ValueError(f"Split without remainder must cover parent: {entry['id']}: {parent}")
                if rules.get("speck_area_degrees2"):
                    parts = absorb_specks(parts, rules["speck_area_degrees2"], True)
                if rules.get("merge_detached_parts"):
                    parts = merge_detached_parts(parts, True)
                if any(p.is_empty or not p.is_valid or p.geom_type not in {"Polygon", "MultiPolygon"} for p in parts)                         or abs(sum(p.area for p in parts) - original.area) > tolerance:
                    # Crossings from neighbouring parents can meet this outline's own in ways the face
                    # walk does not resolve; clip this parent the old way on its already noded outline.
                    print(f"exact noding fell back to clipping: {parent}", file=sys.stderr)
                    parts, noded = [], False
            for polygon in (() if noded else polygons):
                clipped = remaining.intersection(polygon)
                if clipped.geom_type == "GeometryCollection":
                    clipped = shapely.union_all([g for g in clipped.geoms if g.geom_type in {"Polygon", "MultiPolygon"}])
                parts.append(clipped)
                remaining = remaining.difference(polygon)
            if noded:
                pass
            elif "polygon" in entry or "remainder" in entry:
                if remaining.geom_type == "GeometryCollection":
                    remaining = shapely.union_all([g for g in remaining.geoms if g.geom_type in {"Polygon", "MultiPolygon"}])
                parts.append(remaining)
            elif not remaining.is_empty:
                raise ValueError(f"Split without remainder must cover parent: {entry['id']}: {parent}")
            if rules.get("speck_area_degrees2") and not noded:
                parts = absorb_specks(parts, rules["speck_area_degrees2"])
            if rules.get("merge_detached_parts") and not noded:
                parts = merge_detached_parts(parts)
            if any(p.is_empty or not p.is_valid or p.geom_type not in {"Polygon", "MultiPolygon"} for p in parts):
                raise ValueError(f"Split must produce valid polygonal parts: {entry['id']}: {parent}")
            union = shapely.union_all(parts)
            if original.symmetric_difference(union).area > tolerance:
                # GEOS's cascaded union drops ground on some dense TNO parcels (SAU-862 lost 0.057 deg²);
                # folding the parts one at a time does not.
                union = functools.reduce(lambda a, b: a.union(b), parts)
            drift = original.symmetric_difference(union).area
            # Overlap as area counted twice: pairwise intersections misreport on dense parcels where one
            # piece nests in another's notch (GEOS returned the whole piece for several TNO parcels).
            overlap = max(0.0, sum(p.area for p in parts) - union.area)
            if drift > tolerance or overlap > tolerance or abs(sum(p.area for p in parts)-original.area) > tolerance:
                raise ValueError(f"Split coverage mismatch: {parent}")
            splits[parent] = children
            for index in (() if noded else arc_ids(row["arcs"])):
                # Exact mode noded the arcs up front; a parent that fell back still needs its cuts.
                cuts[index].extend(polygon.boundary for polygon in polygons)
            for child, part, definition in zip(children, parts, definitions):
                props = deepcopy(row["properties"])
                original_name = props.get("name_en") or props.get("name") or parent
                props["aliases"] = list(dict.fromkeys([*props.get("aliases", []), original_name]))
                if definition.get("full_name"):
                    # The definition names the child outright instead of qualifying the parent name.
                    props.update(id=child, name=definition["name_en"], name_en=definition["name_en"],
                                 name_zh=definition["name_zh"], full_name=True)
                else:
                    props.update(id=child, name=original_name + " · " + definition["name_en"],
                                 name_en=original_name + " · " + definition["name_en"],
                                 name_zh=(props.get("name_zh") or original_name) + " · " + definition["name_zh"])
                additions.append({"type": part.geom_type, "properties": props})
                geometries[child] = part
                measurements.append(dict(parent_id=parent, child_id=child, area_km2=area_km2(part),
                                         area_degrees2=part.area, conservation_error_degrees2=drift,
                                         overlap_degrees2=overlap, sources=entry["sources"]))
    if not splits:
        return topology, {}, []
    grown = {}
    if rules.get("merge_detached_parts") and owners:
        parent_of = {child: parent for parent, children in splits.items() for child in children}
        grown = fold_exclaves_into_neighbours(result, by_id, geometries, parent_of, owners, exact)
        for row, measurement in zip(additions, measurements):
            part = geometries[measurement["child_id"]]
            row["type"] = part.geom_type
            measurement.update(area_km2=area_km2(part), area_degrees2=part.area)
    targets = [by_id[fid] for fid in grown]
    for row in targets:
        row["type"] = grown[row["properties"]["id"]].geom_type
    encoded = _encode_exact_coverage([*geometries, *grown], [*geometries.values(), *grown.values()])
    offset = len(result["arcs"])
    result["arcs"].extend(encoded["arcs"])
    for row, encoded_row in zip([*additions, *targets], encoded["objects"]["political"]["geometries"]):
        row["arcs"] = _offset_arcs(encoded_row["arcs"], offset)
    rows[:] = [row for row in rows if row["properties"]["id"] not in splits] + additions
    share_cut_arcs(result, cuts)
    _update_bbox(result)
    expected = {**geometries, **grown}
    for row in [*additions, *targets]:
        fid = row["properties"]["id"]
        actual = _decode_geometry(result, row)
        if not actual.is_valid or actual.symmetric_difference(expected[fid]).area > tolerance:
            raise ValueError(f"Encoded split changed geometry: {fid}")
    refresh_neighbors(topology, result, set(expected))
    return result, splits, measurements


def run_scenario(scenario_dir, rules):
    topology_path = scenario_dir / "runtime_topology.topo.json"
    before = read(topology_path)
    manifest = read(scenario_dir / "manifest.json")
    feature_splits = manifest.setdefault("hierarchy_overrides", {}).setdefault("feature_splits", {})
    owner_path = scenario_dir / "owners.by_feature.json"
    owners = read(owner_path)["owners"] if scenario_dir.name != "blank_base" and owner_path.exists() else None
    after, splits, measurements = split_topology(before, rules, feature_splits, owners)
    if not splits:
        return {"changed": 0, "measurements": []}
    lineage = {child: parent for parent, children in splits.items() for child in children}
    if scenario_dir.name == "blank_base":
        # blank_base is ownerless: children carry no assignment rows.
        assignments = {}
    else:
        cores = read(scenario_dir / "cores.by_feature.json")["cores"]
        controller_path = scenario_dir / "controllers.by_feature.json"
        controllers = read(controller_path)["controllers"] if controller_path.exists() else owners
        assignments = {child: dict(parent_id=parent, owner=owners[parent], controller=controllers[parent], cores=cores[parent])
                       for child, parent in lineage.items()}
    feature_splits.update(splits)

    def leaves(fid):
        return [leaf for child in feature_splits[fid]
                for leaf in (leaves(child) if child in feature_splits else [child])]

    # Runtime projection resolves one level, so a re-split child must resolve to its final leaves.
    for fid in list(feature_splits):
        feature_splits[fid] = leaves(fid)
    patch_path = scenario_dir / "geo_locale_patch.json"
    patch = (read(patch_path) if patch_path.exists() else
             _minimal_geo_locale_patch_payload(scenario_dir.name, manifest.get("generated_at", "")))
    shared_names = read(ROOT / "data/locales.json")["geo"]
    for row in after["objects"]["political"]["geometries"]:
        props = row["properties"]
        if props["id"] in lineage:
            parent = lineage[props["id"]]
            source_names = patch["geo"].get("id::"+parent) or patch["geo"].get(parent) or shared_names.get("id::"+parent, {})
            for lang in ("en", "zh") if not props.pop("full_name", False) else ():
                suffix = props["name_"+lang].rsplit(" · ", 1)[-1]
                props["name_"+lang] = source_names.get(lang, props["name_"+lang].rsplit(" · ", 1)[0]) + " · " + suffix
            props["name"] = props["name_en"]
            props["aliases"] = list(dict.fromkeys([*props.get("aliases", []), *source_names.values()]))
            patch["geo"]["id::"+props["id"]] = {"en": props["name_en"], "zh": props["name_zh"]}
    # The frontend resolves split names through the patch's id:: keys, so the patch must be registered.
    manifest.setdefault("geo_locale_patch_url", f"data/scenarios/{scenario_dir.name}/geo_locale_patch.json")
    write_json(scenario_dir / "manifest.json", manifest)
    write_json(scenario_dir / "geo_locale_patch.json", patch)
    write(topology_path, after)
    refresh_scenario(scenario_dir, assignments, removed_ids=list(splits))
    rebind_city_hosts(scenario_dir)
    return {"changed": len(splits), "measurements": measurements}


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--rules", type=Path, default=ROOT / "data/scenario-rules/hoi4_geometry_splits.json")
    parser.add_argument("--scenarios", nargs="+")
    parser.add_argument("--migration-output", type=Path, default=ROOT / "data/feature-migrations/hoi4_feature_splits.v1.json")
    args = parser.parse_args(argv)
    rules = read(args.rules)
    validate_partition_plan(rules)
    scenarios = args.scenarios or rules["scenarios"]
    compiled = []
    external = any("polygon_source" in part for entry in rules["entries"] for part in entry.get("parts", []))
    for scenario in scenarios:
        # An entry may narrow the file's scenarios with its own "scenarios" list.
        scoped = {**rules, "entries": [scenario_entry(entry, scenario) for entry in rules["entries"]
                                       if scenario in entry.get("scenarios", [scenario])]}
        if external:
            directory = ROOT / "data/scenarios" / scenario
            compiled.append(compile_external_parts(scoped, args.rules.parent,
                            read(directory / "runtime_topology.topo.json"),
                            read(directory / "manifest.json").get("hierarchy_overrides", {}).get("feature_splits", {})))
        else:
            compiled.append(scoped)
    mappings = [{parent: entry_child_ids(entry, parent)
                 for entry in plan["entries"] for parent in entry["feature_ids"]}
                for plan in compiled or [rules]]
    common = {parent: children for parent, children in mappings[0].items()
              if all(mapping.get(parent) == children for mapping in mappings[1:])}
    scoped_splits = {}
    for scenario, mapping in zip(scenarios, mappings):
        specific = {parent: children for parent, children in mapping.items() if parent not in common}
        if specific:
            scoped_splits[scenario] = specific
    write_json(args.migration_output, {
        "version": 1, "scenarios": scenarios,
        "feature_splits": common,
        **({"scenario_feature_splits": scoped_splits} if scoped_splits else {}),
        "semantics": "Copy parent paint and list membership to all children; explicit child paint wins. Runtime authority: scenario manifest hierarchy_overrides.feature_splits.",
    })
    for scenario, plan in zip(scenarios, compiled):
        report = run_scenario(ROOT / "data/scenarios" / scenario, plan)
        if report["changed"]:
            write_json(ROOT / ".runtime/reports/generated" / f"{scenario}.geometry-splits.json", report)
        print(json.dumps({"scenario": scenario, **report}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
