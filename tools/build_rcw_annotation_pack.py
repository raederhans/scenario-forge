import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

from shapely.geometry import LineString
from shapely.ops import nearest_points

if __package__:
    from .build_defense_line_presets import decode_arcs, distance_km, simplify
else:
    from build_defense_line_presets import decode_arcs, distance_km, simplify


ROOT = Path(__file__).resolve().parents[1]
SCENARIO = ROOT / "data/scenarios/rcw_1919"
OUTPUT = ROOT / "data/operational_presets/packs/rcw_1919.json"
MIN_FRONT_KM = 80
MAX_GAP_KM = 200

ATTACKS = [
    ("denikin_moscow", "Advance on Moscow", "进军莫斯科",
     [(36.23, 49.99), (36.19, 51.73), (36.06, 52.97)]),
    ("yudenich_petrograd", "Advance on Petrograd", "进军彼得格勒",
     [(28.61, 59.38), (29.13, 59.44), (30.13, 59.57), (30.32, 59.93)]),
    ("red_omsk", "Advance on Omsk", "向鄂木斯克推进",
     [(65.34, 55.44), (69.15, 54.87), (73.37, 54.99)]),
    ("red_orel", "Orel counteroffensive", "奥廖尔反击",
     [(36.68, 53.28), (36.06, 52.97), (35.77, 52.35)]),
]
COUNTERS = [
    ("volunteer_army", "VOLR", "inf", "Volunteer Army", "志愿军", 36.06, 52.97),
    ("don_army", "DON", "cav", "Don Army", "顿河军", 39.2, 51.67),
    ("caucasus_army", "CAUA", "cav", "Caucasus Army", "高加索军", 44.51, 48.71),
    ("northwest_army", "YDNC", "inf", "North-Western Army", "西北军", 28.61, 59.38),
    ("northern_army", "MILL", "inf", "Northern Army", "北方军", 40.54, 64.54),
    ("kolchak_first", "KONE", "inf", "1st Siberian Army", "西伯利亚第 1 集团军", 68.26, 58.2),
    ("kolchak_third", "KTHR", "inf", "3rd Army (former Western Army)", "第 3 集团军（原西方军）", 69.15, 54.87),
    ("red_south", "RSOF", "hq", "Southern Front", "南方面军", 37.62, 54.19),
    ("red_southeast", "RSEF", "hq", "South-Eastern Front", "东南方面军", 46.03, 51.53),
    ("red_east", "REF", "hq", "Eastern Front", "东方面军", 60.6, 56.84),
    ("red_seventh", "RWF", "inf", "7th Army", "第 7 集团军", 30.32, 59.93),
]


def length_km(points):
    return sum(distance_km(a, b) for a, b in zip(points, points[1:]))


def shared_fronts(topology, owners, alliances):
    by_side = {"rcw_red": set(), "rcw_white": set()}
    for geometry in topology["objects"]["political"]["geometries"]:
        side = alliances.get(owners.get(geometry["properties"]["id"]))
        if side in by_side:
            polygons = geometry["arcs"] if geometry["type"] == "MultiPolygon" else [geometry["arcs"]]
            for polygon in polygons:
                for ring in polygon:
                    by_side[side].update(index if index >= 0 else ~index for index in ring)

    arcs = decode_arcs(topology)
    shared = by_side["rcw_red"] & by_side["rcw_white"]
    incident = defaultdict(list)
    for index in sorted(shared):
        arc = arcs[index]
        incident[tuple(arc[0])].append(index)
        incident[tuple(arc[-1])].append(index)

    fronts = []
    while shared:
        index = min(shared)
        shared.remove(index)
        points = list(arcs[index])
        for _ in range(2):
            points.reverse()
            while True:
                index = next((i for i in incident[tuple(points[-1])] if i in shared), None)
                if index is None:
                    break
                shared.remove(index)
                arc = arcs[index]
                points.extend(arc[1:] if arc[0] == points[-1] else arc[-2::-1])
        fronts.append(points)
    return fronts


def front_region(points):
    lon, lat = (sum(axis) / len(points) for axis in zip(*points))
    if 52 <= lon <= 62 and lat < 43:
        return "transcaspian", "Transcaspian Front", "外里海战线"
    if lat >= 62:
        return "north", "Northern Front", "北方战线"
    if lat >= 56 and lon < 33:
        return "northwest", "North-Western Front", "西北战线"
    if lon >= 52:
        return "east", "Eastern Front", "东方战线"
    return "south", "Southern Front", "南方战线"


def turns_back(a, b, c):
    scale = math.cos(math.radians(b[1]))
    u = ((b[0] - a[0]) * scale, b[1] - a[1])
    v = ((c[0] - b[0]) * scale, c[1] - b[1])
    return u[0] * v[0] + u[1] * v[1] < -0.5 * math.hypot(*u) * math.hypot(*v)


def smooth_chain(points):
    tolerance = 0.12
    while True:
        reduced = [[round(x, 3), round(y, 3)] for x, y in simplify(points, tolerance)]
        if len(reduced) <= 60 and LineString(reduced).is_simple:
            return reduced
        tolerance *= 1.5


def join_segments(segments, axis):
    pool = []
    for points in segments:
        if points[0] != points[-1]:
            part = smooth_chain(points)
            pool.append(part if part[0][axis] <= part[-1][axis] else part[::-1])
    candidates = sorted(
        (gap, i, j)
        for i, left in enumerate(pool) for j, right in enumerate(pool)
        if i != j and left[-1][axis] <= right[0][axis]
        and (gap := distance_km(left[-1], right[0])) <= MAX_GAP_KM
    )
    chains = dict(enumerate(pool))
    head_by_tail = {i: i for i in chains}
    tail_by_head = head_by_tail.copy()
    for gap, i, j in candidates:
        head = head_by_tail.get(i)
        if head is None or j not in chains or head == j:
            continue
        left, right = chains[head], chains[j]
        if gap == 0:
            if turns_back(left[-2], left[-1], right[1]):
                continue
            right = right[1:]
        elif turns_back(left[-2], left[-1], right[0]) or turns_back(left[-1], right[0], right[1]):
            continue
        joined = left + right
        if LineString(joined).is_simple:
            del chains[j], head_by_tail[i]
            chains[head] = joined
            tail = tail_by_head.pop(j)
            tail_by_head[head] = tail
            head_by_tail[tail] = head
    simplified = (smooth_chain(chain) for chain in chains.values())
    return [chain for chain in simplified if length_km(chain) >= MIN_FRONT_KM]


def regional_lines(fronts):
    regions = defaultdict(list)
    for points in fronts:
        regions[front_region(points)].append(points)
    lines = []
    for (region, en, zh), segments in regions.items():
        axis = 1 if region in {"east", "transcaspian"} else 0
        chains = sorted(join_segments(segments, axis), key=length_km, reverse=True)
        if not chains:
            continue
        selected = [chains[0]]
        for other in chains[1:]:
            if length_km(other) <= 400:
                break
            a, b = nearest_points(LineString(chains[0]), LineString(other))
            if distance_km(a.coords[0], b.coords[0]) > MAX_GAP_KM:
                selected.append(other)
                break
        selected.sort(key=lambda chain: LineString(chain).centroid.x)
        for i, points in enumerate(selected):
            key, label_en, label_zh = f"front_{region}", en, zh
            if len(selected) == 2:
                sector, sector_zh = [("west", "西段"), ("east", "东段")][i]
                key += f"_{sector}"
                label_en += f" ({sector.title()} Sector)"
                label_zh += f"（{sector_zh}）"
            lines.append({"id": key, "kind": "frontline", "label_en": label_en,
                          "label_zh": label_zh, "points": points})
    return lines


def build_pack():
    topology = json.loads((SCENARIO / "runtime_topology.topo.json").read_bytes())
    owners = json.loads((SCENARIO / "owners.by_feature.json").read_bytes())["owners"]
    factions = json.loads((ROOT / "data/scenario-rules/rcw_1919.factions.json").read_bytes())["factions"]
    fronts = shared_fronts(topology, owners, {f["tag"]: f["alliance"] for f in factions})
    lines = regional_lines(fronts)
    graphics = [{"id": key, "kind": "attack", "label_en": en, "label_zh": zh, "points": points}
                for key, en, zh, points in ATTACKS]
    counters = [{"id": key, "nationTag": tag, "presetId": preset, "echelon": "army",
                 "label_en": en, "label_zh": zh, "strengthText": "", "lon": lon, "lat": lat}
                for key, tag, preset, en, zh, lon, lat in COUNTERS]
    return {"version": 1, "scenarioId": "rcw_1919", "lines": lines, "graphics": graphics, "counters": counters}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    pack = build_pack()
    for line in pack["lines"]:
        points = line["points"]
        print(f"{line['id']}: {len(points)} points, {length_km(points):.0f} km")
    content = (json.dumps(pack, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if args.check:
        return 0 if OUTPUT.exists() and OUTPUT.read_bytes() == content else 1
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_bytes(content)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
