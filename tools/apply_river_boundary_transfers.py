"""Move river-cut political faces to contiguous same-owner neighbors."""
import argparse
from collections import Counter, defaultdict
from contextlib import ExitStack, redirect_stdout
import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from shapely import STRtree
from shapely.affinity import scale
from shapely.errors import GEOSException
from shapely.geometry import LineString, Point
from shapely.ops import polygonize, unary_union

from map_builder.json_source import read_json_source, write_runtime_topology_source
from map_builder.regional_geometry import (
    _absolute_topology, _decode_geometry, _encode_exact_coverage, _geometries,
)
from map_builder.scenario_city_overrides_composer import extract_city_assets_payload
from tools.absorb_shell_fragments import (
    FRAGMENT, district_rows, external_arcs, geographic_country, index_arcs, remap_arcs,
)
from tools.apply_hoi4_geometry_splits import entry_child_ids
from tools.apply_political_feature_merges import feature_id, rewrite
from tools.fill_political_coverage_gaps import (
    AREA_TOLERANCE, GEOD, arc_refs, area_km2, boundary_length, decode_political, polygonal,
    polygons, rewrite_shared_arcs, ring_coordinates,
)
from tools.materialize_polar_scenarios import refresh_scenario, synchronize_scenario_snapshot

SCENARIOS = ("blank_base", "modern_world", "hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919")


def load_rivers(path, names):
    """按名称选河线。条目可写成 {"name": ..., "bbox": [西, 南, 东, 北]}，只取中心落在范围内的河段（同名异河）。"""
    source = read_json_source(path)
    specs = [item if isinstance(item, dict) else {"name": item} for item in names]
    wanted = {spec["name"].casefold(): spec for spec in specs}
    rows = []
    labels = []
    for row in source["objects"]["rivers"]["geometries"]:
        props = row["properties"]
        for field in ("name", "name_en"):
            key = (props.get(field) or "").casefold()
            if key in wanted:
                rows.append(row)
                labels.append(wanted[key])
                break
    # Decode only selected arcs from the multi-layer basemap.
    refs = sorted({ref for row in rows for ref in arc_refs(row["arcs"])})
    mapping = {ref: [i] for i, ref in enumerate(refs)}
    local = {"arcs": [source["arcs"][ref] for ref in refs],
             "objects": {"rivers": {"type": "GeometryCollection", "geometries": [
                 dict(row, arcs=remap_arcs(row["arcs"], mapping)) for row in rows]}}}
    if "transform" in source:
        local = _absolute_topology(dict(local, transform=source["transform"]))
    result = []
    for spec, row in zip(labels, local["objects"]["rivers"]["geometries"]):
        line = _decode_geometry(local, row)
        if "bbox" in spec:
            west, south, east, north = spec["bbox"]
            center = line.centroid
            if not (west <= center.x <= east and south <= center.y <= north):
                continue
        result.append((spec["name"], line))
    return result


def component_count(geometry):
    return sum(1 for _ in polygons(geometry))


def line_parts(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == "LineString":
        return [geometry]
    return [part for item in getattr(geometry, "geoms", []) for part in line_parts(item)]


def snapped_water(part, water):
    """河线裁到地块内，并把落在边界上的端点吸附到边界已有顶点。

    河线与边界的交点是新算出的浮点坐标；插进共享边后，邻居那一侧的弧就对不上。
    只用已有顶点切面，切出的面与邻居共享的仍是原坐标。
    """
    vertices = [tuple(c) for ring in (part.exterior, *part.interiors) for c in ring.coords[:-1]]
    vertex_tree = STRtree([Point(v) for v in vertices])
    boundary = part.boundary
    pieces = []
    for line in line_parts(water.intersection(part)):
        coords = [tuple(c) for c in line.coords]
        for end in (0, -1):
            point = Point(coords[end])
            if boundary.distance(point) > 1e-9:
                continue
            nearest = sorted(map(int, vertex_tree.query(point.buffer(0.05))),
                             key=lambda i: Point(vertices[i]).distance(point))[:4]
            for i in nearest:
                trial = list(coords)
                trial[end] = vertices[i]
                if part.buffer(1e-9).covers(LineString(trial)):
                    coords = trial
                    break
            else:
                coords = None
                break
        if coords and len(set(coords)) > 1:
            pieces.append(LineString(coords))
    return pieces


def candidate_faces(geometry, water):
    for part in polygons(geometry):
        if not part.intersects(water):
            continue
        pieces = snapped_water(part, water)
        if not pieces:
            continue
        faces = [face for face in polygonize(unary_union([part.boundary, *pieces]))
                 if part.covers(face.representative_point())]
        known = {tuple(c) for ring in (part.exterior, *part.interiors) for c in ring.coords}
        known.update(tuple(c) for piece in pieces for c in piece.coords)
        boundary = part.boundary
        # 若边界上仍出现新节点（河线与边界相切等），这一块不切，避免改动邻居共享的弧。
        if any(tuple(c) not in known and boundary.distance(Point(c)) < 1e-9
               for face in faces for c in face.exterior.coords):
            continue
        faces.sort(key=lambda f: (-area_km2(f), f.bounds))
        yield from faces[1:]


def with_orphans(source, face, limit_km2):
    """F 转走后会与 A 主体断开的小面（低于面积门槛、贴着 F）随 F 一起转走，避免留下飞地。"""
    if source.geom_type != "Polygon":
        return face
    parts = sorted(polygons(source.difference(face)), key=lambda p: p.area, reverse=True)
    if len(parts) < 2:
        return face
    orphans = [p for p in parts[1:] if area_km2(p) < limit_km2 and p.distance(face) < 1e-9]
    if len(orphans) != len(parts) - 1:
        return face
    merged = unary_union([face, *orphans])
    return merged if merged.geom_type == "Polygon" else face


def has_core(face, km):
    lon, lat = face.centroid.coords[0]
    dx = GEOD.inv(lon, lat, lon + 1, lat)[2] / 1000
    dy = GEOD.inv(lon, lat, lon, lat - 1 if lat > 0 else lat + 1)[2] / 1000
    return not scale(face, dx, dy, origin=(lon, lat)).buffer(-km).is_empty


def _encode_geometry_group(topology, rows, indices, updated, arc_users, *, node_edges=None):
    shared, neighbors = external_arcs(rows, indices, arc_users)
    fixed = [topology["arcs"][ref] for ref in shared]
    if node_edges is not None:
        fixed = node_edges(fixed, updated)
    tracker = {"type": "MultiLineString", "arcs": [[i] for i in range(len(shared))]}
    targets = [{"type": "Polygon", "arcs": []} for _ in indices]
    local = {"arcs": fixed, "objects": {"source": tracker, "political": {"geometries": targets}}}
    encoded = _encode_exact_coverage([feature_id(rows[i]) for i in indices], updated)
    rewrite_shared_arcs(local, encoded, set(range(len(indices))))
    used = {ref for row in targets for ref in arc_refs(row["arcs"])}
    for old, chain in zip(fixed, tracker["arcs"]):
        coords = ring_coordinates(local, chain)
        if coords != old and not LineString(old).equals(LineString(coords)):
            raise ValueError("external_coordinates")
        if not used.issuperset(arc_refs(chain)):
            raise ValueError("external_seam")
    actual = [_decode_geometry(local, row) for row in targets]
    for geometry, expected in zip(actual, updated):
        if not geometry.is_valid or geometry.symmetric_difference(expected).area > AREA_TOLERANCE:
            raise ValueError("invalid_encoding")
    return local["arcs"], targets, actual, neighbors, dict(zip(shared, tracker["arcs"]))


def apply_geometry_group(topology, rows, shapes, indices, updated, arc_users, *, validate=None, node_edges=None):
    """Write replacement polygons in place while preserving exterior shared arcs.

    The optional validator receives the decoded replacements before any writes.
    Callers own checks on expected coverage and overlaps between polygons.
    """
    indices, updated = tuple(indices), tuple(updated)
    if len(indices) != len(updated) or len(set(indices)) != len(indices):
        raise ValueError("invalid_group")
    if not indices:
        return
    if any(g.is_empty or g.geom_type not in ("Polygon", "MultiPolygon") or not g.is_valid for g in updated):
        raise ValueError("invalid_geometry")
    arcs, targets, actual, neighbors, replacements = _encode_geometry_group(
        topology, rows, indices, updated, arc_users, node_edges=node_edges)
    if validate is not None:
        validate(actual)

    # Keep unsplit external arcs at their original indices, including reversed uses.
    global_refs = {}
    for ref, chain in replacements.items():
        if len(chain) == 1:
            index = chain[0]
            arc = arcs[index] if index >= 0 else arcs[~index][::-1]
            if arc == topology["arcs"][ref]:
                global_refs[index if index >= 0 else ~index] = [ref if index >= 0 else ~ref]
    for index, arc in enumerate(arcs):
        if index not in global_refs:
            global_refs[index] = [len(topology["arcs"])]
            topology["arcs"].append(arc)
    replacements = {ref: remap_arcs(chain, global_refs) for ref, chain in replacements.items()}

    def update_refs(row, refs):
        old = set(arc_refs(row["arcs"]))
        new = set(arc_refs(refs))
        for ref in old - new:
            arc_users[ref] = [user for user in arc_users[ref] if user is not row]
        for ref in new - old:
            arc_users[ref].append(row)
        row["arcs"] = refs

    for row, _ in neighbors.values():
        update_refs(row, remap_arcs(row["arcs"], replacements))
    for i, target, geometry in zip(indices, targets, actual):
        update_refs(rows[i], remap_arcs(target["arcs"], global_refs))
        rows[i]["type"] = target["type"]
        shapes[i] = geometry


def apply_face(topology, rows, shapes, a, b, face, adjacent, memberships, arc_users):
    old_a, old_b = shapes[a], shapes[b]
    new_a, new_b = old_a.difference(face), old_b.union(face)
    for before, after in ((old_a, new_a), (old_b, new_b)):
        if after.is_empty or after.geom_type not in ("Polygon", "MultiPolygon") or not after.is_valid:
            raise ValueError("invalid_geometry")
        if component_count(after) > component_count(before):
            raise ValueError("feature_connectivity")
    for members in memberships[a]:
        if b in members:
            continue
        rest = unary_union([shapes[i] for i in members if i != a])
        if component_count(rest.union(new_a)) > component_count(rest.union(old_a)):
            raise ValueError("group_connectivity")

    def validate_transfer(actual):
        # Existing overlap with a third party can change hands within A∪B.
        old_pair = old_a.union(old_b)
        new_pair = actual[0].union(actual[1])
        if old_pair.symmetric_difference(new_pair).area > AREA_TOLERANCE:
            raise ValueError("coverage")
        for j in adjacent:
            if j not in (a, b) and new_pair.intersection(shapes[j]).area > old_pair.intersection(shapes[j]).area + AREA_TOLERANCE:
                raise ValueError("overlap")
        if actual[0].intersection(actual[1]).area > AREA_TOLERANCE:
            raise ValueError("overlap")

    apply_geometry_group(topology, rows, shapes, (a, b), (new_a, new_b), arc_users, validate=validate_transfer)


def transfer_topology(topology, rivers, *, owners=None, controllers=None, cores=None,
                      groups=(), excluded=frozenset(), settings, assess_transfer=None):
    absolute = _absolute_topology(topology) if "transform" in topology else topology
    political = absolute["objects"]["political"]
    rows = political["geometries"]
    ids = [feature_id(row) for row in rows]
    indices = {key: i for i, key in enumerate(ids)}
    controllers = owners if controllers is None else controllers
    if owners is None:
        tags = [geographic_country(row) for row in rows]
    else:
        cores = cores or {}
        tags = [(owners[key], controllers.get(key, owners[key]), frozenset(cores.get(key, ())))
                if owners.get(key) else None for key in ids]
    memberships = defaultdict(list)
    for mapping in groups:
        for members in mapping.values():
            member_indices = {indices[key] for key in members if key in indices}
            for i in member_indices:
                memberships[i].append(member_indices)
    arc_users = defaultdict(list)
    for obj in absolute["objects"].values():
        for row in _geometries(obj):
            if "arcs" in row:
                index_arcs(arc_users, row)
    shapes = []
    invalid_sources = set()
    for index, row in enumerate(rows):
        geometry, skipped_rings = decode_political(absolute, row)
        if settings.get("require_valid_source") and (skipped_rings or not geometry.is_valid):
            invalid_sources.add(index)
        shapes.append(polygonal(geometry))
    named = [("", river) if hasattr(river, "geom_type") else river for river in rivers]
    lines = [line for _, line in named]
    river_tree = STRtree(lines)
    transfers = []
    # Unless the caller enforces a monotonically increasing objective, block
    # reverse transfers across the same pair during this invocation.
    allow_reverse = settings.get("allow_reverse_transfers", False)
    if allow_reverse and assess_transfer is None:
        raise ValueError("Reverse transfers require a monotonic assessment")
    moved = set()
    for _ in range(settings.get("max_passes", 20)):
        skipped = Counter()
        start = len(transfers)
        tree = STRtree(shapes)
        candidates = sorted(set(map(int, tree.query(lines, predicate="intersects")[1])), key=ids.__getitem__)
        for a in candidates:
            if a in invalid_sources or ids[a] in excluded or FRAGMENT.search(ids[a]):
                continue
            source = shapes[a]
            hits = sorted(river_tree.query(source, predicate="intersects"))
            water = unary_union([lines[k] for k in hits])
            for face in candidate_faces(source, water):
                face = with_orphans(shapes[a], face, settings.get("min_face_km2", 20))
                area = area_km2(face)
                if area < settings.get("min_face_km2", 20):
                    skipped["min_face_km2"] += 1
                    continue
                if area < area_km2(shapes[a]) * settings.get("min_face_fraction", 0.03):
                    skipped["min_face_fraction"] += 1
                    continue
                if area > settings.get("max_face_km2", 5000):
                    skipped["max_face_km2"] += 1
                    continue
                if not has_core(face, settings.get("core_buffer_km", 1.5)):
                    skipped["core_buffer"] += 1
                    continue
                contact = face.boundary.intersection(source.boundary).difference(water)
                adjacent = tree.query(shapes[a], predicate="intersects")
                eligible = []
                reason = "no_shared_edge"
                for b in adjacent:
                    if (b == a or b in invalid_sources or ids[b] in excluded
                            or FRAGMENT.search(ids[b]) or (not allow_reverse and (b, a) in moved)):
                        continue
                    # 接收方最多长到原来的 1 + max_receiver_growth 倍，避免小地块吞下大片对岸。
                    if area > settings.get("max_receiver_growth", 1.0) * area_km2(shapes[b]):
                        reason = "receiver_growth"
                        continue
                    length = boundary_length(contact.intersection(shapes[b].boundary)) / 1000
                    if length <= 0 or length < settings.get("min_shared_km", 2):
                        continue
                    if not tags[a] or tags[b] != tags[a]:
                        reason = "ownership"
                        continue
                    eligible.append((-length, ids[b], b))
                for _, key, b in sorted(eligible):
                    try:
                        assessment = assess_transfer(ids[a], key, shapes[a], shapes[b], face, water) if assess_transfer else {}
                        apply_face(absolute, rows, shapes, a, b, face, adjacent, memberships, arc_users)
                    except (ValueError, GEOSException) as exc:
                        reason = "geometry_overlay" if isinstance(exc, GEOSException) else str(exc)
                        continue
                    k = max(hits, key=lambda k: face.boundary.intersection(lines[k]).length)
                    transfers.append({"from": ids[a], "to": key, "km2": area, "river": named[k][0], **assessment})
                    moved.add((a, b))
                    tree = STRtree(shapes)
                    break
                else:
                    skipped[reason] += 1
        if len(transfers) == start:
            break
    else:
        skipped["unconverged_after_max_passes"] += 1
    if transfers:
        if "computed_neighbors" in political:
            neighbors = [[] for _ in rows]
            for i, j in zip(*tree.query(shapes, predicate="intersects")):
                if i != j:
                    neighbors[i].append(int(j))
            political["computed_neighbors"] = [sorted(row) for row in neighbors]
        if topology is not absolute:
            topology.clear()
            topology.update(absolute)
    return transfers, {"candidates": len(transfers) + sum(skipped.values()), "transfer_count": len(transfers),
                       "skipped": dict(skipped), "total_km2": sum(row["km2"] for row in transfers)}


def scenario_groups(directory):
    groups = [read_json_source(directory.parent.parent / "hierarchy.json")["groups"]]
    districts = directory / "district_groups.manual.json"
    if districts.exists():
        groups.append({key: row["feature_ids"] for key, row in district_rows(read_json_source(districts))})
    if directory.name.startswith("hoi4_"):
        buckets = defaultdict(list)
        for key, bucket in read_json_source(directory / "strategic_values.by_feature.json")["bucket_by_feature"].items():
            buckets[bucket].append(key)
        groups.append(buckets)
    return groups


def rebind_cities(directory, topology, changed):
    path = directory / "city_overrides.json"
    payload = read_json_source(path)
    ids = []
    shapes = []
    for row in topology["objects"]["political"]["geometries"]:
        key = feature_id(row)
        if key in changed:
            ids.append(key)
            shapes.append(_decode_geometry(topology, row))
    tree = STRtree(shapes)
    rebound = False
    for feature in read_json_source(directory.parent.parent / "world_cities.geojson")["features"]:
        props = feature["properties"]
        key = props["id"]
        city = payload["cities"].get(key, {})
        host = city.get("host_feature_id", props.get("host_feature_id"))
        if host not in changed:
            continue
        point = Point(feature["geometry"]["coordinates"])
        hits = [ids[j] for j in tree.query(point, predicate="intersects")]
        if hits and host not in hits:
            city = payload["cities"].setdefault(key, {"city_id": key, "stable_key": props["stable_key"]})
            city["host_feature_id"] = min(hits)
            rebound = True
    if rebound:
        rewrite(path, lambda _: payload)
        partial = directory / "city_assets.partial.json"
        if partial.exists():
            rewrite(partial, lambda _: extract_city_assets_payload(payload, scenario_id=directory.name))
        synchronize_scenario_snapshot(directory)


def excluded_ids(config):
    """配置里列出的地块，加上沿河切分出的城市子块（它们已沿河，不再收发面积）。"""
    excluded = set(config.get("excluded_feature_ids", ()))
    for name in config.get("excluded_split_rules", ()):
        rules = read_json_source(ROOT / "data/scenario-rules" / name)
        for entry in rules["entries"]:
            for parent in entry["feature_ids"]:
                excluded.update(entry_child_ids(entry, parent))
    return excluded


def process_scenario(directory, rivers, config, dry_run):
    topology = read_json_source(directory / "runtime_topology.topo.json")
    assignments = {}
    if directory.name != "blank_base":
        for field in ("owners", "controllers", "cores"):
            path = directory / f"{field}.by_feature.json"
            if field != "controllers" or path.exists():
                assignments[field] = read_json_source(path)[field]
    transfers, report = transfer_topology(
        topology, rivers, **assignments, groups=scenario_groups(directory),
        excluded=excluded_ids(config), settings=config.get("settings", {}))
    if report["skipped"].get("unconverged_after_max_passes"):
        raise RuntimeError(f"{directory.name}: 转移在 max_passes 内未收敛（可能有多块地块循环转让），不写入")
    report_path = ROOT / ".runtime/reports/generated" / f"{directory.name}.river-transfers.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    summary = dict(scenario=directory.name, **report)
    with ExitStack() as cleanup, ExitStack() as rollback:
        if transfers and not dry_run:
            scratch = ROOT / ".runtime/tmp"
            scratch.mkdir(parents=True, exist_ok=True)
            tmp = Path(cleanup.enter_context(TemporaryDirectory(dir=scratch)))
            backup = tmp / directory.name
            shutil.copytree(directory, backup)
            rollback.callback(backup.replace, directory)
            rollback.callback(directory.replace, tmp / "incomplete")
            with redirect_stdout(sys.stderr):
                written = write_runtime_topology_source(directory, topology)
                rewrite(directory / "manifest.json", lambda doc: dict(
                    doc, runtime_topology_url=f"data/scenarios/{directory.name}/{written.name}"))
                refresh_scenario(directory, {}, [])
                rebind_cities(directory, topology, {row[k] for row in transfers for k in ("from", "to")})
        report_path.write_text(json.dumps(dict(summary, transfers=transfers), ensure_ascii=False, indent=2) + "\n",
                               encoding="utf-8", newline="\n")
        rollback.pop_all()
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--scenario", action="extend", nargs="+", choices=SCENARIOS)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    config = read_json_source(args.config)
    rivers = load_rivers(ROOT / "data/europe_topology.json", config["rivers"])
    for name in dict.fromkeys(args.scenario or config.get("scenarios", SCENARIOS)):
        summary = process_scenario(ROOT / "data/scenarios" / name, rivers, config, args.dry_run)
        print(json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
