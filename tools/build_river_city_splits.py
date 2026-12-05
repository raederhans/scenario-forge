"""生成「大城市沿河一分为二」的几何切分规则。

读取各剧本**切分前**的 runtime 拓扑，找出被大河切开的大城市地块：宿主城市人口不低于
--min-population，城市点距河线不超过约 8 km，地块面积不超过 --max-area-km2，且河线把地块
分成两岸后，较小一岸的面积占比不低于 --min-side-fraction。符合条件的地块写成
`data/scenario-rules/river_cities.geometry_splits.json` 的条目，切分掩膜写入同名
`.sources.geojson`，再由 `tools/apply_hoi4_geometry_splits.py` 执行切分。

掩膜 = 小侧各面向外扩 0.02° 后减去主侧面，所以在地块内部，切线正好落在河线上。
河线取地图实际绘制的 `data/europe_topology.json` 的 `objects.rivers`。
规则一旦执行，地块已被切开，生成器读不到原地块；若要修改规则，先还原数据再重新生成。
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import re
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pyproj import Geod
from shapely import STRtree
from shapely.geometry import mapping, shape
from shapely.geometry.polygon import orient
from shapely.ops import polygonize, unary_union

from map_builder.json_source import read_json_source
from map_builder.regional_geometry import _absolute_topology, _decode_geometry
from tools.fill_political_coverage_gaps import decode_political

DATA = ROOT / "data"
RULES = DATA / "scenario-rules"
SCENARIOS = ("blank_base", "modern_world", "hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919")
GEOD = Geod(ellps="WGS84")
# 河名与渲染河流图层的 `name` 一致；同一条河的多个写法都列出。
DEFAULT_RIVERS = (
    "Seine", "Loire", "Rhône", "Garonne", "Dordogne", "Rhine", "Rhein", "Main", "Mosel", "Weser", "Elbe", "Oder",
    "Danube", "Donau", "Vistula", "Dniester", "Dnepre", "Desna", "Pripyat", "Don", "Volga", "Oka", "Kama", "Belaya",
    "Severnaya Dvina", "Pechora", "Ural", "Ob", "Irtysh", "Tobol", "Yenisey", "Angara", "Lena", "Amur",
    "Yangtze", "Chang Jiang", "Huang", "Huai", "Xi", "Pearl", "Songhua", "Liao",
    "Mississippi", "Missouri", "Arkansas", "Tennessee", "Columbia", "Rio Grande",
)
DIRECTIONS = (("NORTH", "North bank", "北岸"), ("EAST", "East bank", "东岸"),
              ("SOUTH", "South bank", "南岸"), ("WEST", "West bank", "西岸"))
# 有约定俗成岸名的城市。
NAMED_SIDES = {
    "Paris": {"NORTH": ("RIVE_DROITE", "Rive Droite", "右岸"), "SOUTH": ("RIVE_GAUCHE", "Rive Gauche", "左岸")},
}


def area_km2(geometry):
    parts = [geometry] if geometry.geom_type == "Polygon" else list(geometry.geoms)
    return sum(abs(GEOD.geometry_area_perimeter(orient(p, sign=1))[0]) for p in parts) / 1e6


def load_rivers(names):
    topology = _absolute_topology(read_json_source(DATA / "europe_topology.json"))
    wanted = set(names)
    return unary_union([_decode_geometry(topology, row) for row in topology["objects"]["rivers"]["geometries"]
                        if (row.get("properties") or {}).get("name") in wanted])


def river_faces(parcel, river):
    """把地块按河线切成面，只保留落在地块内的面。"""
    inside = river.intersection(parcel.buffer(1e-7))
    if inside.is_empty:
        return []
    faces = [face for face in polygonize(unary_union([parcel.boundary, inside]))
             if parcel.covers(face.representative_point())]
    return sorted(faces, key=lambda face: face.area, reverse=True)


def direction(origin, target):
    dx = (target.x - origin.x) * math.cos(math.radians((origin.y + target.y) / 2))
    dy = target.y - origin.y
    bearing = math.degrees(math.atan2(dx, dy)) % 360
    return DIRECTIONS[int(((bearing + 45) % 360) // 90)]


def opposite(entry):
    index = next(i for i, item in enumerate(DIRECTIONS) if item[0] == entry[0])
    return DIRECTIONS[(index + 2) % 4]


def slug(text):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub("[^a-z0-9]+", "_", text.lower()).strip("_")


def scenario_candidates(scenario, river, cities, args):
    topology = read_json_source(DATA / "scenarios" / scenario / "runtime_topology.topo.json")
    topology = _absolute_topology(topology) if "transform" in topology else topology
    rows, geometries = [], []
    for row in topology["objects"]["political"]["geometries"]:
        try:
            geometry, _ = decode_political(topology, row)
        except Exception:
            continue
        if geometry.is_empty:
            continue
        rows.append(row)
        geometries.append(geometry if geometry.is_valid else geometry.buffer(0))
    tree = STRtree(geometries)
    found = {}
    for city in cities:
        point = shape(city["geometry"])
        if point.distance(river) > args.max_city_river_degrees:
            continue
        for index in tree.query(point):
            parcel = geometries[index]
            parcel_id = rows[index]["properties"]["id"]
            if not parcel.covers(point) or "__SPLIT_" in parcel_id or parcel_id in found:
                continue
            total = area_km2(parcel)
            if total > args.max_area_km2:
                continue
            faces = river_faces(parcel, river)
            if len(faces) < 2:
                continue
            major, minors = faces[0], [face for face in faces[1:] if area_km2(face) >= args.min_face_km2]
            minor_area = sum(area_km2(face) for face in minors)
            if not minors or minor_area < args.min_side_fraction * total:
                continue
            found[parcel_id] = {"city": city["properties"], "parcel": parcel, "major": major,
                                "minor": unary_union(minors), "area_km2": total, "minor_km2": minor_area}
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--min-population", type=int, default=500_000)
    parser.add_argument("--max-area-km2", type=float, default=6000)
    parser.add_argument("--min-side-fraction", type=float, default=0.15)
    parser.add_argument("--min-face-km2", type=float, default=3)
    parser.add_argument("--max-city-river-degrees", type=float, default=0.08)
    parser.add_argument("--scenario", nargs="+", default=list(SCENARIOS))
    parser.add_argument("--exclude", nargs="*", default=[], help="不切分的地块 ID")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    river = load_rivers(DEFAULT_RIVERS)
    cities = sorted((f for f in read_json_source(DATA / "world_cities.geojson")["features"]
                     if (f["properties"].get("population") or 0) >= args.min_population),
                    key=lambda f: -(f["properties"]["population"] or 0))
    by_parcel = defaultdict(dict)
    for scenario in args.scenario:
        for parcel_id, found in scenario_candidates(scenario, river, cities, args).items():
            if parcel_id not in args.exclude:
                by_parcel[parcel_id][scenario] = found

    entries, sources, used = [], [], set()
    for parcel_id in sorted(by_parcel):
        per_scenario = by_parcel[parcel_id]
        first = per_scenario[next(s for s in SCENARIOS if s in per_scenario)]
        city = first["city"]
        name = city.get("name_en") or city.get("name")
        key = slug(f"{name}_{parcel_id}")
        while key in used:
            key += "_x"
        used.add(key)
        mask = first["minor"].buffer(0.02).difference(first["major"])
        mask = max(getattr(mask, "geoms", [mask]), key=lambda g: g.area) if mask.geom_type == "MultiPolygon" else mask
        side = direction(first["major"].centroid, first["minor"].centroid)
        rest = opposite(side)
        named = NAMED_SIDES.get(name, {})
        side, rest = named.get(side[0], side), named.get(rest[0], rest)
        sources.append({"type": "Feature", "properties": {"unit": key, "source": "Rendered river line (Natural Earth 1:10m)"},
                        "geometry": mapping(orient(mask, sign=1.0) if mask.geom_type == "Polygon" else mask)})
        entries.append({
            "id": key,
            "feature_ids": [parcel_id],
            "scenarios": [s for s in SCENARIOS if s in per_scenario],
            "parts": [{"suffix": side[0], "name_en": side[1], "name_zh": side[2],
                       "polygon_source": {"path": "river_cities.sources.geojson", "property": "unit", "values": [key]}}],
            "remainder": {"suffix": rest[0], "name_en": rest[1], "name_zh": rest[2]},
            "sources": ["Rendered river line (data/europe_topology.json objects.rivers)"],
            "notes": f"{name} ({city.get('population')}): {round(first['area_km2'])} km², "
                     f"minor bank {round(first['minor_km2'])} km².",
        })
        print(f"{parcel_id}\t{name}\t{','.join(per_scenario)}\t{round(first['area_km2'])}\t{round(first['minor_km2'])}\t{side[0]}")
    if args.dry_run:
        return
    rules = {"version": 1, "scenarios": list(SCENARIOS), "area_tolerance_degrees2": 1e-09, "entries": entries}
    (RULES / "river_cities.geometry_splits.json").write_text(
        json.dumps(rules, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    (RULES / "river_cities.sources.geojson").write_text(
        json.dumps({"type": "FeatureCollection", "features": sources}, ensure_ascii=False) + "\n",
        encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
