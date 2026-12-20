"""Recover reviewed maritime parcels while retaining all published political IDs.

The source inventory comes from already published Blank Map/Modern World parcels
and the checked-in Natural Earth 10m administrative layer. It does not depend on
the excluded game-map coastline or proximity to a neighboring country.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from copy import deepcopy
from functools import lru_cache
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shapely
from shapely.geometry import GeometryCollection, Point, mapping, shape
from shapely.strtree import STRtree

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage, _offset_arcs
from tools.fill_political_coverage_gaps import area_km2, decode_political, polygons
from tools.build_blank_base_scenario import FORBIDDEN_BLANK_PROPERTIES

DATA = ROOT / "data"
SOURCE_PATH = DATA / "scenario-rules/parcel_islands.sources.geojson"
HIGHRES_SOURCE_PATH = DATA / "scenario-rules/parcel_islands.highres.geojson"
MIN_ISLAND_AREA_KM2 = 50.0
MAX_EXISTING_COVERAGE = 0.05
AREA_TOLERANCE = 1e-11
GLOBAL_SCOPES = frozenset({"full", "base", "blank_base", "modern_world",
                          "hoi4_1936", "hoi4_1939", "tno_1962"})
# Explicitly reviewed original blacklist. Keep independent of any future
# adjustment to the initial map-builder filtering.
OMITTED_ISLAND_COUNTRIES = frozenset({
    "AS", "CK", "FJ", "FM", "GU", "KI", "MH", "MP", "NC", "NF", "NR",
    "NU", "PF", "PN", "PW", "SB", "TK", "TO", "TV", "VU", "WF", "WS",
    "AG", "AI", "AW", "BB", "BL", "BM", "CW", "DM", "GD", "KN", "KY",
    "LC", "MF", "MS", "SX", "TC", "VC", "VG", "VI",
})
# Existing Modern World IDs represent complete isolated land components. These
# names are geographic labels, separate from historical ownership assignments.
PRIMARY_DONOR_NAMES = {
    "IN_PRIMARY_GAP_1": "Car Nicobar",
    "IN_PRIMARY_GAP_2": "Little Andaman",
    "IN_PRIMARY_GAP_3": "South Andaman",
    "IN_PRIMARY_GAP_4": "Andaman Islands",
    "IN_PRIMARY_GAP_5": "Andaman Islands",
    "IN_PRIMARY_GAP_7": "Great Nicobar",
    "IN_PRIMARY_GAP_8": "Nicobar Islands",
    "IN_PRIMARY_GAP_9": "Nicobar Islands",
    "IN_PRIMARY_GAP_10": "Nicobar Islands",
    "IN_PRIMARY_GAP_11": "Nicobar Islands",
    "IN_PRIMARY_GAP_12": "Andaman Islands",
    "ES_PRIMARY_GAP_1": "El Hierro",
    "ES_PRIMARY_GAP_2": "Gran Canaria",
    "ES_PRIMARY_GAP_3": "La Gomera",
    "ES_PRIMARY_GAP_4": "Tenerife",
    "ES_PRIMARY_GAP_5": "Fuerteventura",
    "ES_PRIMARY_GAP_6": "La Palma",
    "ES_PRIMARY_GAP_7": "Lanzarote",
    "PT_PRIMARY_GAP_1": "Madeira",
    "PT_PRIMARY_GAP_2": "Santa Maria",
    "PT_PRIMARY_GAP_3": "São Miguel",
    "PT_PRIMARY_GAP_4": "Pico",
    "PT_PRIMARY_GAP_5": "Faial",
    "PT_PRIMARY_GAP_6": "São Jorge",
    "PT_PRIMARY_GAP_7": "Terceira",
    "PT_PRIMARY_GAP_8": "Flores",
    "NZ_PRIMARY_GAP_5": "Campbell Island",
    "NZ_PRIMARY_GAP_9": "Auckland Island",
    "NL_PRIMARY_GAP_1": "Bonaire",
    "KR_PRIMARY_GAP_4": "Southwest Korean islands",
    "MM_PRIMARY_GAP_10": "Myanmar coastal island",
    "CN_PRIMARY_GAP_2": "Zhoushan Islands",
    "CN_PRIMARY_GAP_4": "Zhoushan Islands",
    "CN_PRIMARY_GAP_10": "Guangdong coastal island",
    "CN_PRIMARY_GAP_11": "Guangdong coastal island",
    "DE_PRIMARY_GAP_5": "North Frisian Islands",
    "IT_PRIMARY_GAP_7": "Asinara",
    "AE_PRIMARY_GAP_4": "Abu Dhabi Island",
    "VN_PRIMARY_GAP_6": "Hải Phòng coastal island",
    "JP_PRIMARY_GAP_2": "Ogasawara Islands",
    "JP_PRIMARY_GAP_14": "Seto Inland Sea island",
    "SA_PRIMARY_GAP_4": "Saudi Red Sea island",
    "RU_PRIMARY_GAP_38": "Russian Arctic island",
    "RU_PRIMARY_GAP_73": "Russian Arctic island",
    "RE_PRIMARY": "Réunion",
    "MQ_PRIMARY": "Martinique",
    "GP_PRIMARY": "Guadeloupe",
    "YT_PRIMARY": "Mayotte",
}


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def polygonal(geometry):
    """Make temporary invalid geometry usable for overlap tests."""
    if geometry is None or geometry.is_empty:
        return GeometryCollection()
    if not geometry.is_valid:
        try:
            geometry = shapely.make_valid(geometry)
        except shapely.errors.GEOSException:
            geometry = geometry.buffer(0)
    return shapely.union_all(list(polygons(geometry)))


def decode_rows(topology):
    rows = topology["objects"]["political"]["geometries"]
    return {row["properties"]["id"]: (row, _decode_geometry(topology, row)) for row in rows}


def source_feature(fid, geometry, code, name, scopes, source, **extra):
    return {
        "type": "Feature",
        "properties": {
            "id": fid, "cntr_code": code, "name": name,
            "source": source, "scopes": sorted(scopes), **extra,
        },
        "geometry": mapping(geometry),
    }


def island_components(geometry):
    """Group source components joined across the date line for the size screen."""
    from shapely.affinity import translate

    components = list(polygons(geometry))
    positive = [i for i, p in enumerate(components) if p.bounds[2] >= 179.99999]
    negative = [i for i, p in enumerate(components) if p.bounds[0] <= -179.99999]
    parents = list(range(len(components)))

    def root(index):
        while parents[index] != index:
            index = parents[index]
        return index

    for i in positive:
        for j in negative:
            if components[i].distance(translate(components[j], xoff=360)) <= 1e-7:
                parents[root(j)] = root(i)
    groups = defaultdict(list)
    for i, part in enumerate(components):
        groups[root(i)].append(part)
    return [shapely.union_all(parts) for parts in groups.values()]


def build_source_inventory(blank, modern, admin1, capitals, protected_water=None):
    """Build the fixed restoration inventory from the original reviewed donors."""
    blank_rows = decode_rows(blank)
    modern_rows = decode_rows(modern)
    source_rows = {str(row.adm1_code): row for row in admin1.itertuples()
                   if row.iso_a2 in OMITTED_ISLAND_COUNTRIES}
    # Blank contains land that was separately recovered in an earlier review.
    restored = {}
    countries = set()
    for fid, (item, geometry) in blank_rows.items():
        if not fid.startswith("BLANK_SOURCE_NE_"):
            continue
        key = fid.removeprefix("BLANK_SOURCE_NE_")
        row = source_rows.get(key)
        if row is None:
            continue
        restored[fid] = polygonal(geometry)
        countries.add(row.iso_a2)

    by_country = defaultdict(list)
    for key, row in source_rows.items():
        geometry = polygonal(row.geometry)
        if geometry.is_empty:
            continue
        by_country[row.iso_a2].append((key, row, geometry))

    # Recover an entire source island only if the ownerless donor is nearly
    # absent. Coast refinements within a represented island stay out of scope.
    for code, rows in sorted(by_country.items()):
        source_union = shapely.union_all([geometry for _, _, geometry in rows])
        previous = shapely.union_all([restored.get("BLANK_SOURCE_NE_" + key, GeometryCollection())
                                     for key, _, _ in rows])
        islands = island_components(source_union)
        big_islands = [g for g in islands if area_km2(g) >= MIN_ISLAND_AREA_KM2]
        if big_islands:
            countries.add(code)
        if code not in countries:
            continue
        selected = list(big_islands)
        # When a country was omitted wholesale, the ownerless recovery used a
        # much coarser physical-land mask. Its partial island areas remain
        # valid source land, but the full high-resolution source may include
        # major unrepresented coastlines. Keep that whole connected island.
        selected.extend(g for g in islands if g.intersection(previous).area > AREA_TOLERANCE)
        # An already represented country should also have its capital island.
        # City coordinates can be generalized, so permit at most 0.12 degrees to
        # locate the matching source land; never synthesize a buffer.
        points = capitals.get(code, [])
        for point in points:
            if not islands:
                continue
            nearest = min(islands, key=lambda part: part.distance(point))
            if nearest.distance(point) <= 0.12:
                selected.append(nearest)
        # Saint Martin and Sint Maarten share one large physical island.
        if code in {"MF", "SX"}:
            selected.extend(islands)
        candidate = shapely.union_all(selected)
        for key, _, geometry in rows:
            fid = "BLANK_SOURCE_NE_" + key
            added = polygonal(geometry.intersection(candidate).difference(previous))
            if not added.is_empty:
                restored[fid] = polygonal(shapely.union_all([restored.get(fid, GeometryCollection()), added]))
        # Kiribati needs distinct historical assignment domains: the existing
        # Blank Map ID is the Line Islands. The capital lies in the Gilbert
        # Islands, which carry a different owner in both HOI4 bookmarks.
        if code == "KI":
            row = next(row for key, row, _ in rows if key == "KIR+00?")
            gilbert = shapely.union_all([p for p in polygons(polygonal(row.geometry))
                                        if p.representative_point().x > 0])
            fid = "BLANK_SOURCE_NE_KIR+00?"
            line = restored.get(fid, GeometryCollection())
            restored[fid] = shapely.union_all([p for p in polygons(line) if p.representative_point().x < 0])
            restored[fid + "__GILBERT"] = gilbert

    result = []
    for fid, geometry in sorted(restored.items()):
        if geometry.is_empty:
            continue
        key = fid.removeprefix("BLANK_SOURCE_NE_").removesuffix("__GILBERT")
        row = source_rows[key]
        name = str(row.name)
        if name in {"nan", "None"}:
            name = str(row.admin)
        if row.iso_a2 == "KI":
            name = "Gilbert Islands" if fid.endswith("__GILBERT") else "Line Islands"
        bilingual = {}
        if isinstance(row.name_zh, str) and row.name_zh and row.name_zh != "-99":
            bilingual["name_zh"] = row.name_zh
        if row.iso_a2 == "KI":
            bilingual["name_zh"] = "吉尔伯特群岛" if fid.endswith("__GILBERT") else "莱恩群岛"
        result.append(source_feature(
            fid, geometry, row.iso_a2, name, GLOBAL_SCOPES,
            "blank_map_and_natural_earth_10m_admin1", source_id=key,
            country_name=str(row.admin), **bilingual,
        ))

    for fid, name in sorted(PRIMARY_DONOR_NAMES.items()):
        item, geometry = modern_rows[fid]
        props = item["properties"]
        scopes = set(GLOBAL_SCOPES)
        if fid == "IT_PRIMARY_GAP_7":
            # Atlantropa owns the Tyrrhenian coastline in TNO.
            scopes.remove("tno_1962")
        if fid.startswith("RU_PRIMARY_GAP_"):
            scopes.add("rcw_1919")
        if fid == "IN_PRIMARY_GAP_4" and protected_water is not None:
            # Minnie Bay has its own published, interactive source footprint.
            # The old coarse Andaman shape contains it in its entirety.
            geometry = polygonal(geometry.difference(protected_water))
        result.append(source_feature(
            fid, polygonal(geometry), props["cntr_code"], name, scopes, "modern_world_primary_island",
            source_id=fid,
        ))
    return {"type": "FeatureCollection", "features": result}


@lru_cache(maxsize=1)
def source_inventory():
    primary = read(SOURCE_PATH)
    highres = read(HIGHRES_SOURCE_PATH)
    return {"type": "FeatureCollection", "features": [*primary["features"], *highres["features"]]}


def restore_islands(topology, scope, *, inventory=None):
    """Append candidates to one topology and return (topology, diagnostics).

    Full existing coverage checks are local to a candidate's bounding box. All
    untouched geometry objects and arcs remain stable. No overwrite of existing
    land is allowed, even if a source outline crosses it by a tiny sliver.
    """
    if topology.get("transform"):
        raise ValueError("Island restoration expects absolute TopoJSON coordinates")
    if scope not in GLOBAL_SCOPES | {"rcw_1919"}:
        raise ValueError(f"Unsupported island restoration scope: {scope}")
    inventory = source_inventory() if inventory is None else inventory
    rows = topology["objects"]["political"]["geometries"]
    indices = {row["properties"]["id"]: i for i, row in enumerate(rows)}
    if len(indices) != len(rows):
        raise ValueError("Duplicate political IDs before island restoration")
    geoms = [decode_political(topology, row)[0] for row in rows]
    tree = STRtree(geoms)
    additions, accepted, rejected = {}, [], []
    candidate_ids = set()
    for feature in inventory["features"]:
        properties = feature["properties"]
        fid = properties["id"]
        if scope not in properties["scopes"]:
            continue
        if fid in candidate_ids:
            raise ValueError(f"Duplicate restoration candidate: {fid}")
        candidate_ids.add(fid)
        geom = shape(feature["geometry"])
        if geom.is_empty or not geom.is_valid or geom.geom_type not in {"Polygon", "MultiPolygon"}:
            raise ValueError(f"Invalid island restoration candidate {fid}")
        previous_index = indices.get(fid)
        own_already_subtracted = False
        if previous_index is not None:
            # Existing IDs are authoritative. Gaps within already represented
            # polygons must not move their shorelines. Add only wholly missing
            # detached components from the reviewed source.
            own = polygonal(geoms[previous_index])
            if properties["source"] == "blank_map_and_natural_earth_10m_admin1":
                # High-resolution source supplements the legacy coarse
                # physical-land clipping, including connected coast omitted
                # from an otherwise represented island.
                geom = polygonal(geom.difference(own))
                own_already_subtracted = True
            else:
                geom = shapely.union_all([part for part in polygons(geom)
                                          if part.intersection(own).area < MAX_EXISTING_COVERAGE * part.area])
            if geom.is_empty:
                continue
        overlaps = []
        # Avoid using an entire archipelago envelope at the date line: a
        # candidate can have polygons on both ±180° with the other 359° empty.
        for part in polygons(geom):
            for j in tree.query(part):
                if own_already_subtracted and int(j) == previous_index:
                    # A second overlay with the already-subtracted shoreline
                    # can create a spurious sliver from shared floating-point
                    # boundary coordinates and erase otherwise valid land.
                    continue
                existing = polygonal(geoms[int(j)])
                if existing.intersects(part):
                    overlaps.append(existing.intersection(part))
            overlaps.extend(entry[0].intersection(part) for entry in additions.values()
                            if entry[0].intersects(part))
        occupied = polygonal(shapely.union_all(overlaps))
        intersection = geom.intersection(occupied)
        coverage = intersection.area / geom.area
        if coverage >= MAX_EXISTING_COVERAGE:
            rejected.append({"id": fid, "reason": "existing_coverage", "coverage_ratio": coverage,
                             "source": properties["source"]})
            continue
        # Treat source overlap as a possible coastline registration conflict.
        # Keep no overlaps with existing land, including adjacent countries.
        fresh = geom if intersection.area == 0 else polygonal(geom.difference(occupied))
        if fresh.is_empty or fresh.area <= AREA_TOLERANCE:
            continue
        if geom.area - fresh.area > max(AREA_TOLERANCE, geom.area * MAX_EXISTING_COVERAGE):
            raise ValueError(f"Island intersects existing political coverage: {fid}")
        if previous_index is not None:
            if not own.is_valid:
                raise ValueError(f"Cannot extend invalid existing island {fid}")
            fresh_union = polygonal(own.union(fresh))
            if fresh_union.is_empty or not fresh_union.is_valid:
                raise ValueError(f"Invalid updated island {fid}")
        else:
            fresh_union = fresh
        additions[fid] = (fresh, fresh_union, properties)
        accepted.append({
            "id": fid, "country_code": properties["cntr_code"], "source_id": properties["source_id"],
            "name": properties["name"], "action": "extend" if previous_index is not None else "append",
            "source": properties["source"],
            "batch": "highres" if properties["source"] == "natural_earth_10m_admin1_and_land" else "historically_omitted",
            "source_admin1_ids": properties.get("source_admin1_ids", []),
            "host_feature_id": properties.get("host_evidence", {}).get(scope, {}).get("feature_id"),
            "host_basis": properties.get("host_evidence", {}).get(scope, {}).get("basis"),
            "restored_km2": area_km2(fresh), "bounds": list(fresh.bounds),
            "anchor": list(fresh.representative_point().coords[0]),
            "overlap_before_ratio": coverage,
        })
    if not additions:
        return topology, {"scope": scope, "added_ids": [], "changed_ids": [], "restored": [], "skipped": rejected}

    # Encode only new/extended features, retaining all other layer coordinates.
    # Existing rows do not shift; positional adjacency data remains meaningful.
    result = deepcopy(topology)
    political = result["objects"]["political"]
    output_rows = political["geometries"]
    encoded = _encode_exact_coverage(list(additions), [entry[1] for entry in additions.values()])
    arc_offset = len(result["arcs"])
    result["arcs"].extend(encoded["arcs"])
    changed_ids = []
    added_ids = []
    for encoded_row in encoded["objects"]["political"]["geometries"]:
        fid = encoded_row["properties"]["id"]
        _, geometry, properties = additions[fid]
        target_index = indices.get(fid)
        if target_index is None:
            props = {
                "id": fid, "name": properties["name"], "cntr_code": properties["cntr_code"],
                "source_geo_iso2": properties["cntr_code"],
                "detail_tier": "source_recovery", "__source": properties["source"],
            }
            for key in ("name_zh",):
                if properties.get(key):
                    props[key] = properties[key]
            if scope == "blank_base":
                props = {key: value for key, value in props.items()
                         if key not in FORBIDDEN_BLANK_PROPERTIES}
            target_index = len(output_rows)
            indices[fid] = target_index
            output_rows.append({"properties": props})
            geoms.append(geometry)
            added_ids.append(fid)
        else:
            geoms[target_index] = geometry
        changed_ids.append(fid)
        target = output_rows[target_index]
        target["type"] = encoded_row["type"]
        target["arcs"] = _offset_arcs(encoded_row["arcs"], arc_offset)
        if not _decode_geometry(result, target).equals(geometry):
            raise ValueError(f"Island topology failed to preserve source geometry {fid}")

    graph = political.get("computed_neighbors")
    if graph is not None:
        if len(graph) != len(rows):
            raise ValueError("Existing political neighbor graph does not match feature count")
        graph.extend([] for _ in added_ids)
        tree = STRtree(geoms)
        for fid in changed_ids:
            i = indices[fid]
            links = set(map(int, tree.query(geoms[i], predicate="intersects"))) - {i}
            for j in set(graph[i]) | links:
                adjacent = set(graph[j])
                if j in links:
                    adjacent.add(i)
                else:
                    adjacent.discard(i)
                graph[j] = sorted(adjacent)
            graph[i] = sorted(links)
    return result, {
        "scope": scope, "added_ids": added_ids, "changed_ids": changed_ids,
        "restored": accepted, "skipped": rejected,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", choices=sorted(GLOBAL_SCOPES | {"rcw_1919"}))
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--build-source-inventory", action="store_true")
    args = parser.parse_args()
    if args.build_source_inventory:
        import geopandas as gpd
        admin = gpd.read_file(DATA / "ne_10m_admin_1_states_provinces.shp",
                              columns=["iso_a2", "adm1_code", "name", "name_zh", "admin"])
        capitals = defaultdict(list)
        for feature in read(DATA / "world_cities.geojson")["features"]:
            props = feature["properties"]
            if props.get("is_country_capital"):
                capitals[props.get("country_code")].append(shape(feature["geometry"]))
        protected_water = shapely.union_all([
            shape(feature["geometry"])
            for path in (DATA / "water_regions.geojson", DATA / "scenarios/tno_1962/water_regions.geojson")
            for feature in read(path)["features"]
            if feature["properties"]["id"] in {"marine_minnie_bay", "tno_minnie_bay"}
        ])
        inventory = build_source_inventory(read(DATA / "scenarios/blank_base/runtime_topology.topo.json"),
                                           read(DATA / "scenarios/modern_world/runtime_topology.topo.json"),
                                           admin, capitals, protected_water)
        args.report.write_text(json.dumps(inventory, ensure_ascii=False, separators=(",", ":")) + "\n",
                               encoding="utf-8")
        return
    if args.scope is None or args.input is None:
        parser.error("--scope and --input are required for restoring a topology")
    result, report = restore_islands(read(args.input), args.scope)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.output:
        args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n",
                               encoding="utf-8")


if __name__ == "__main__":
    main()
