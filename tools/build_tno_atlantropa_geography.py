"""Generate the optional TNO coast comparison and northern Adriatic reconstruction.

Run python tools/build_tno_atlantropa_geography.py from any directory. The old
coast is measured; post-project place names and courses are scenario proposals.
Only the overlay is written. The opening topology and global layers stay intact.
"""
from __future__ import annotations

import argparse
import json
from math import dist
from pathlib import Path
import sys

import shapely
from shapely.geometry import LineString, MultiLineString, Point, Polygon, box, mapping, shape
from shapely.ops import nearest_points, unary_union

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.build_tno_atlantropa_urban import load_json, polygon_parts, valid_polygonal
from tools.scenario_topology_decode import topology_object_to_geojson

SCENARIO = ROOT / "data/scenarios/tno_1962"
DEFAULT_OUTPUT = SCENARIO / "atlantropa_geography.geojson"
LAKE_ID = "ATLSEA_FILL_adriatica_12"
PILOT = box(12.05, 44.0, 13.3, 45.62)
PRECISION = 0.000001


def historical_shore(land, exposed):
    """Keep ocean shores adjacent to emerged terrain, never inland lake rings.

    The coastline and the donor province mesh were simplified independently.
    A narrow search band bridges displacement without drawing the band itself.
    """
    shore = MultiLineString([p.exterior for p in polygon_parts(land)])
    search = exposed.simplify(0.002).buffer(0.035, quad_segs=3)
    pieces = shapely.line_merge(shore.intersection(search))
    return MultiLineString([
        line.simplify(0.001) for line in shapely.get_parts(pieces) if line.length > 0.012
    ])


def trace(points):
    """Round interior bends while keeping junctions and both endpoints fixed."""
    for _ in range(2):
        rounded = [points[0]]
        for a, b in zip(points, points[1:]):
            for t in (0.25, 0.75):
                rounded.append(tuple(x + t * (y - x) for x, y in zip(a, b)))
        points = [*rounded, points[-1]]
    return LineString(points).simplify(0.0007)


def build_geography():
    atlas = load_json(SCENARIO / "scenario_atlantropa.topo.json")
    features = topology_object_to_geojson(atlas, "scenario_atlantropa")["features"]
    surfaces = {kind: [] for kind in ("water", "shoal", "land")}
    for feature in features:
        props = feature["properties"]
        geom = valid_polygonal(shape(feature["geometry"]))
        surfaces[props["atl_render_layer"]].append(geom)
    lake = next(shape(f["geometry"]) for f in features if f["properties"]["id"] == LAKE_ID)
    exposed = unary_union(surfaces["land"])
    old = topology_object_to_geojson(load_json(ROOT / "data/europe_topology.json"), "land")
    frame = box(*exposed.bounds).buffer(1.0)
    original = unary_union([valid_polygonal(shape(f["geometry"])).intersection(frame) for f in old["features"]])
    blocked = unary_union([g for g in surfaces["water"] + surfaces["shoal"] if PILOT.intersects(g)])
    dry = exposed.intersection(PILOT).difference(blocked).difference(original)
    patches = {
        f["properties"]["id"]: shape(f["geometry"])
        for f in load_json(SCENARIO / "urban_overlays.geojson")["features"]
    }
    output = []

    def add(layer, kind, key, geometry, zh, en, **detail):
        geometry = shapely.set_precision(geometry, PRECISION)
        if geometry.is_empty or not geometry.is_valid:
            raise ValueError(f"Invalid geometry for {key}")
        if geometry.geom_type in ("MultiPolygon", "Polygon"):
            # d3-geo expects clockwise exterior rings for small polygons.
            geometry = shapely.orient_polygons(geometry, exterior_cw=True)
        output.append({
            "type": "Feature",
            "properties": {
                "id": key, "layer": layer, "kind": kind, "name": {"zh": zh, "en": en},
                "source": "baseline" if layer == "oldCoast" else "scenario_design", **detail,
            },
            "geometry": mapping(geometry),
        })

    add("oldCoast", "coast", "former_shore", historical_shore(original, exposed),
        "工程前地中海岸线", "Pre-project Mediterranean coast")

    # Follow the existing rivers' eastern endpoints, including the short join
    # across the offset between the river and coast datasets. The ETOPO 2022
    # shelf falls east of the old delta. Both channels turn south there. The
    # final low divide needs a managed outlet, not an assumed natural gradient.
    rivers = load_json(ROOT / "data/global_rivers.geojson")["features"]
    mouths = {
        f["properties"]["name"]: max(shapely.get_coordinates(shape(f["geometry"])), key=lambda xy: xy[0])
        for f in rivers if f["properties"]["name"] in {"Po", "Adige"}
    }
    junction = (12.698, 44.906)
    gate = (12.752, 44.531)
    # Snap to an actual shoreline vertex so the canal still touches the
    # rounded lake polygon after both have been quantized for publication.
    outlet = min(lake.exterior.coords, key=lambda xy: dist(xy, (12.731, 44.345)))
    po = trace([mouths["Po"], (12.563, 44.972), (12.597, 44.958), (12.637, 44.968),
                (12.659, 44.948), (12.644, 44.931), (12.674, 44.914), junction])
    adige = trace([mouths["Adige"], (12.383, 45.173), (12.429, 45.152), (12.493, 45.159),
                   (12.532, 45.132), (12.594, 45.144), (12.682, 45.115), (12.668, 45.082),
                   (12.684, 45.063), (12.658, 45.042), (12.7, 45.018), (12.688, 44.998),
                   (12.724, 44.971), (12.702, 44.945), junction])
    lower = trace([junction, (12.735, 44.893), (12.747, 44.856), (12.721, 44.845),
                   (12.732, 44.814), (12.701, 44.795), (12.708, 44.771), (12.745, 44.756),
                   (12.727, 44.731), (12.759, 44.702), (12.743, 44.662), (12.763, 44.637),
                   (12.738, 44.619), (12.752, 44.574), gate])
    canal = LineString([gate, (12.752, 44.458), (12.727, 44.414), outlet])
    add("hydrology", "river", "po", po, "波河", "Po")
    add("hydrology", "tributary", "adige", adige, "阿迪杰河", "Adige")
    add("hydrology", "river", "lower_po", lower, "波河下游", "Lower Po")
    add("hydrology", "canal", "lagoon_outlet", canal, "拉文纳引水渠", "Canale di Ravenna")
    add("hydrology", "lake", "ravenna", lake, "拉文纳潟湖", "Laguna di Ravenna",
        surface_id=LAKE_ID, anchor=list(lake.representative_point().coords[0]))

    # All five settlements occupy existing modeled urban footprints. The
    # lagoon port is inland. No seagoing passage is assumed across the basin.
    sites = {}
    for key, patch, zh, en in (
        ("lagoon_port", "UA_ATL_0076", "潟湖港", "Porto della Laguna"),
        ("new_venice", "UA_ATL_0081", "新威尼斯", "Nuova Venezia"),
        ("po_port", "UA_ATL_0082", "波河港", "Porto del Po"),
        ("saltworks", "UA_ATL_0088", "亚得里亚盐场", "Saline Adriatiche"),
        ("polder_town", "UA_ATL_0072", "围垦镇", "Borgo della Bonifica"),
    ):
        site = patches[patch].representative_point()
        if not dry.contains(site):
            raise ValueError(f"Urban patch {patch} no longer on exposed land")
        sites[key] = site.coords[0]
        add("settlements", "town", key, site, zh, en, urban_id=patch)

    rails = load_json(ROOT / "data/transport_layers/tno_era_rail/era_rail.geojson")["features"]
    rail = unary_union([shape(f["geometry"]) for f in rails if f["geometry"]["type"] == "LineString"
                        and PILOT.intersects(shape(f["geometry"]))])
    for key, target, via, zh, en in (
        ("venice_link", "new_venice", [(12.421, 45.462), (12.508, 45.454)], "威尼斯联络线", "Venezia link"),
        ("polder_link", "polder_town", [(12.239, 44.866), (12.26, 44.802)], "围垦支线", "Bonifica branch"),
    ):
        start = nearest_points(Point(via[0]), rail)[1].coords[0]
        add("settlements", "rail", key, trace([start, *via, sites[target]]), zh, en)
    add("settlements", "rail", "salt_branch", trace([sites["new_venice"], (12.715, 45.421),
        (12.81, 45.38), sites["saltworks"]]), "盐场支线", "Saline branch")
    add("settlements", "rail", "river_branch", trace([sites["new_venice"], (12.585, 45.356),
        (12.55, 45.256), (12.596, 45.17), sites["po_port"]]), "河港支线", "Porto del Po branch")
    add("settlements", "rail", "lagoon_branch", trace([sites["polder_town"], (12.312, 44.605),
        sites["lagoon_port"]]), "潟湖支线", "Laguna branch")
    add("engineering", "sluice", "lagoon_gate", Point(gate), "潟湖节制闸", "Chiusa della Laguna")
    # A short basin connects the existing port footprint to the new river.
    dock = min(po.coords, key=lambda xy: dist(xy, sites["po_port"]))
    add("engineering", "dock", "port_basin", LineString([sites["po_port"], dock]), "河港水道", "Port basin")
    polder = [(12.303, 44.554), (12.427, 44.55), (12.488, 44.655), (12.445, 44.755), (12.33, 44.777)]
    add("engineering", "levee", "polder_dike", LineString(polder), "围垦堤", "Argine della Bonifica")
    add("engineering", "pump", "polder_pump", Point(polder[1]), "排涝泵站", "Idrovora")

    # Allocate zones in order so boundaries can touch but areas never overlap.
    remainder = dry.buffer(-0.0002).difference(unary_union(list(patches.values())))
    floodplain = unary_union([po, adige, lower]).buffer(0.053, quad_segs=3)
    for kind, area, zh, en in (
        ("wetland", lake.buffer(0.046, quad_segs=4), "湖滨湿地", "Lagoon marshes"),
        ("alluvium", floodplain, "河谷冲积地", "Alluvial belt"),
        ("polder", Polygon(polder), "围垦地", "Polders"),
        ("saltern", Polygon([(12.827, 45.294), (12.95, 45.17), (13.102, 45.224),
                             (13.106, 45.342), (12.966, 45.403)]), "盐田", "Salt pans"),
        ("salt_flat", Polygon([(12.86, 45.052), (13.19, 45.174), (13.284, 44.936),
                               (13.23, 44.513), (12.971, 44.405), (12.848, 44.722)]),
         "亚得里亚盐漠", "Adriatic salt flats"),
    ):
        pieces = [p for p in polygon_parts(remainder.intersection(area)) if p.area > 0.0003]
        zone = unary_union(pieces)
        add("landUse", kind, kind, zone, zh, en, anchor=list(zone.representative_point().coords[0]))
        remainder = remainder.difference(area)
    return {
        "type": "FeatureCollection", "scenario_id": "tno_1962", "version": 1,
        "sources": {
            "baseline": "data/europe_topology.json#land",
            "scenario_design": "Speculative northern Adriatic geography on the TNO 1962 map. "
                               "Routes and names are editorial reconstructions, not historical records.",
        },
        "features": output,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    result = build_geography()
    args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{len(result['features'])} features written to {args.output}")


if __name__ == "__main__":
    main()
