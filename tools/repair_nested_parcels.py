"""Recover small municipalities and independent islands hidden by larger coarser outlines."""
from __future__ import annotations

import shapely as sh

from map_builder.json_source import read_json_source
from tools.apply_river_boundary_transfers import apply_geometry_group
from tools.cartographic_geometry import PoliticalCanvas, node_intersections, validate_partition
from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2
from tools.refine_political_boundaries import DATA, topology_path
from tools.repair_duplicate_parcel_coverage import encode_replacements
from tools.repair_parcel_fragments import political_key

RULES = DATA / "scenario-rules"
KWUN_TONG = "HK_ADM1_HKG-5161"
EAST_KOWLOON = ("HK_ADM1_HKG-5160", "HK_ADM1_HKG-5162")
# Same-island double coverage. The editor suppresses each backing ID only while
# its full interactive counterpart is present. Preserve both IDs for old saves.
ISLAND_BACKINGS = (("AX", "FI200"), ("TWN-3415", "CN_CITY_17275852B81539652141986"))


def apply_partition(canvas, ids, original, updated):
    def check(decoded):
        validate_partition(original, decoded)
        for before, after in zip(original, decoded):
            if sh.get_num_geometries(after) > sh.get_num_geometries(before):
                raise ValueError(f"Additional component in {ids}")
    check(updated)
    indices = [canvas.indices[key] for key in ids]
    try:
        apply_geometry_group(canvas.topology, canvas.rows, canvas.shapes, indices, updated, canvas.arc_users,
                             node_edges=node_intersections, validate=check)
    except ValueError as error:
        if str(error) != "external_seam" or "__RCW_" not in ids[0]:
            raise
        # The 1919 provincial cut can leave an outside reference inside an
        # overlap. Verify the complete old coordinate chain for every user.
        encode_replacements(canvas.topology, canvas.rows, set(indices), dict(zip(indices, updated)),
                            canvas.arc_users)
        canvas.arc_users = PoliticalCanvas(canvas.topology).arc_users
        canvas.shapes.clear()
    canvas.changed.update(indices)


def clip_municipality(canvas, rule, registry):
    ids = (rule["specific"], rule["surrounding"])
    first, other = (canvas.shape(fid) for fid in ids)
    overlap = first.intersection(other)
    if overlap.area <= AREA_TOLERANCE:
        return None
    left, right = (political_key(registry, key) for key in ids)
    if left is None or right is None:
        raise ValueError(f"Missing municipal rights for {ids}")
    common = left == right
    if not common and not rule.get("distinct_administration"):
        raise ValueError(f"Unreviewed municipal rights for {ids}")
    if overlap.area / first.area < .25 or other.area < first.area * 2:
        raise ValueError(f"Review changed municipal boundaries for {ids}")
    inner, outer = first, other.difference(first)
    # Cutting a town out of a surrounding district occasionally severs a small
    # peninsula. Rejoin only the pre-reviewed excess pieces with identical
    # rights, and only where the affected feature gains no disconnected face.
    budget = rule.get("max_detached_km2", 0)
    transferred = 0.0
    if budget and common:
        kept = []
        for piece in sh.get_parts(other):
            parts = sorted(sh.get_parts(piece.difference(first)), key=lambda g: -g.area)
            kept.extend(parts[:1])
            for remnant in parts[1:]:
                transferred += area_km2(remnant)
                if transferred > budget or remnant.boundary.intersection(inner.boundary).length <= 0:
                    raise ValueError(f"Unexpected detached land at {ids}")
                inner = inner.union(remnant)
        outer = sh.union_all(kept)
    apply_partition(canvas, ids, [first, other], [inner, outer])
    return dict(ids=ids, overlap_km2=area_km2(overlap), joined_km2=transferred)


def restore_san_marino(canvas):
    """Reconstruct the nine districts from one shared administrative coverage."""
    source = read_json_source(RULES / "san_marino_parcels.geojson")
    municipalities = {f["properties"]["id"]: sh.geometry.shape(f["geometry"]) for f in source["features"]}
    if len(municipalities) != 9 or not sh.coverage_is_valid(list(municipalities.values())):
        raise ValueError("Invalid San Marino source coverage")
    rimini = (["ITI31", "ITH59"] if "ITH59" in canvas.indices else
              ["ITH59__SPLIT_REST", "ITI31", "ITH59__SPLIT_SAN_MARINO"])
    ids = [*municipalities, *rimini]
    original = [canvas.shape(fid) for fid in ids]
    if all(shape.symmetric_difference(old).area <= AREA_TOLERANCE
           for shape, old in zip(municipalities.values(), original)):
        return None
    # Preserve the scenario's separate Serravalle edge and the complete outer
    # coastline. Italian land is divided using the extant external districts.
    updated = list(municipalities.values())
    rest = sh.union_all(original).difference(sh.union_all(updated))
    for key in rimini[:-1]:
        before = canvas.shape(key)
        updated.append(before.intersection(rest))
        rest = rest.difference(before)
    updated.append(rest)
    apply_partition(canvas, ids, original, updated)
    return dict(ids=ids, overlap_km2=sum(map(area_km2, original)) - sum(map(area_km2, updated)))


def merge_island_coverage(canvas, detail, backing):
    if backing not in canvas.indices or detail not in canvas.indices:
        return None
    main, alternate = canvas.shape(detail), canvas.shape(backing)
    if alternate.difference(main).area <= AREA_TOLERANCE:
        return None
    if main.intersection(alternate).area < .5 * min(main.area, alternate.area):
        raise ValueError(f"Review changed island coverage for {detail}")
    combined = main.union(alternate)
    if sh.get_num_geometries(combined) > max(sh.get_num_geometries(g) for g in (main, alternate)):
        raise ValueError(f"Unexpected isolated component at {detail}")
    index = canvas.indices[detail]
    apply_geometry_group(canvas.topology, canvas.rows, canvas.shapes, [index], [combined], canvas.arc_users,
                         validate=lambda decoded: validate_partition([combined], decoded))
    canvas.changed.add(index)
    return dict(detail=detail, backing=backing, additional_km2=area_km2(combined.difference(main)))


def restore_kwun_tong(canvas, registry):
    """One missing district kept the backup polygon visible over all of Hong Kong."""
    if KWUN_TONG in canvas.indices:
        return None
    if any(political_key(registry, key) != ("GNG", "GNG", {"GNG"}) for key in EAST_KOWLOON):
        raise ValueError("Unexpected opening status of the neighboring Kowloon districts")
    source = PoliticalCanvas(read_json_source(topology_path("base")))
    district = source.shape(KWUN_TONG)
    precise = [canvas.shape(fid) for fid in canvas.indices if fid.startswith("HK_ADM1_HKG-")]
    if len(precise) != 17:
        raise ValueError("Incomplete Hong Kong district layer")
    # The other seventeen districts already own their coastlines. Reduce the
    # restored district to the previously missing area only.
    face = district.difference(sh.union_all(precise))
    if face.geom_type != "Polygon" or not face.is_valid or not 9 < area_km2(face) < 11:
        raise ValueError("Unexpected Kwun Tong footprint")
    row = {"type": "Polygon", "arcs": [], "properties": {
        **source.rows[source.indices[KWUN_TONG]]["properties"],
        "name_zh": "观塘", "name_en": "Kwun Tong", "source_geo_iso2": "HK",
    }}
    index = len(canvas.rows)
    canvas.indices[KWUN_TONG] = index
    canvas.rows.append(row)
    if (graph := canvas.political.get("computed_neighbors")) is not None:
        graph.append([])
    apply_geometry_group(canvas.topology, canvas.rows, canvas.shapes, [index], [face], canvas.arc_users,
                         validate=lambda decoded: validate_partition([face], decoded))
    canvas.changed.add(index)
    return dict(id=KWUN_TONG, source_geo_iso2="HK", geographic_host_id=EAST_KOWLOON[0],
                rights_source_id=EAST_KOWLOON[0], name={"en": "Kwun Tong", "zh": "观塘"})


def repair_nested_parcels(topology, scope, registry):
    canvas = PoliticalCanvas(topology)
    repairs = []
    for rule in read_json_source(RULES / "municipal_parcel_overlaps.json")["pairs"]:
        if scope in rule["maps"]:
            result = clip_municipality(canvas, rule, registry)
            if result:
                repairs.append(result)
    if scope != "rcw_1919":
        san_marino = restore_san_marino(canvas)
        if san_marino:
            repairs.append(san_marino)
    recovered = {}
    if scope == "tno_1962":
        if district := restore_kwun_tong(canvas, registry):
            recovered[KWUN_TONG] = district
    islands = []
    for primary, backing in ISLAND_BACKINGS:
        if item := merge_island_coverage(canvas, primary, backing):
            islands.append(item)
    if canvas.changed:
        canvas.update_neighbors()
    changed = sorted(canvas.rows[i]["properties"]["id"] for i in canvas.changed)
    return dict(municipalities=repairs, island_coverages=islands, changed_ids=changed, new_features=recovered)
