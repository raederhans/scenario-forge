"""从本机 HOI4 与 TNO 的开局陆军部署生成剧本标注包。"""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import re
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scenario_builder.hoi4.parser import parse_definition_csv
from scenario_builder.hoi4.politics import DATE_RE, _date, _parse
from tools.build_era_railways import (
    HOI4_CONTROL_SCENARIO_DIR, PROFILES, ModCylindricalGeoreference,
    VanillaGeoreference, haversine_km, load_mod_sources, round_coord,
)

PACKS = ROOT / "data/operational_presets/packs"
SCENARIOS = ROOT / "data/scenarios"
BATTALIONS = {
    "light_armor": "arm", "medium_armor": "arm", "heavy_armor": "arm",
    "modern_armor": "arm", "mbt": "arm", "motorized": "mot",
    "mechanized": "mech", "apc": "mech", "ifv": "mech", "cavalry": "cav",
    "mountaineers": "mountain", "marine": "marine", "paratrooper": "airborne",
    "air_assault": "airborne", "militia": "militia", "irregular_infantry": "militia",
    "artillery_brigade": "art", "anti_tank_brigade": "at", "anti_air_brigade": "aa",
}


def opening_oob(text, cutoff):
    entries = _parse(text)

    def candidates(block):
        for key, value in block:
            if key.lower() in ("set_oob", "oob"):
                yield value
            elif key.lower() in ("if", "else_if", "else"):
                yield from candidates(value)

    cutoff_date = _date(cutoff)
    dated = [(_date(key), block) for key, block in entries
             if DATE_RE.fullmatch(key) and _date(key) <= cutoff_date]
    blocks = [entries] + [block for _, block in sorted(dated, key=lambda item: item[0])]
    for block in reversed(blocks):
        names = list(candidates(block))
        if names:
            # 基础 OOB 通常直接以 TAG_年份 命名，DLC 变体另带后缀。
            return min(names, key=lambda name: ("_nsb" in name.lower(), len(name), name))
    return None


def parse_oob(text):
    entries = _parse(text)
    templates = {}
    divisions = []
    for key, block in entries:
        if key == "division_template":
            template = dict(block)
            counts = Counter(BATTALIONS.get(kind.lower(), "inf")
                             for kind, _ in template.get("regiments", []))
            templates[template["name"]] = counts.most_common(1)[0][0] if counts else "inf"
        elif key == "units":
            divisions.extend(dict(fields) for kind, fields in block if kind == "division")
        elif key == "division":
            divisions.append(dict(block))
    return [(int(d["location"]), templates.get(d["division_template"], "inf")) for d in divisions]


@dataclass(frozen=True)
class Cluster:
    tag: str
    province: int
    preset: str
    size: int


def cluster_divisions(tag, divisions, positions, radius_km=250):
    groups = []
    remaining = sorted(divisions)
    while remaining:
        seed = positions[remaining[0][0]]
        coords = np.array([positions[province] for province, _ in remaining])
        nearby = haversine_km(*seed, *coords.T) <= radius_km
        members = [d for d, keep in zip(remaining, nearby) if keep]
        remaining = [d for d, keep in zip(remaining, nearby) if not keep]
        lon, lat = coords[nearby].T
        center_lon = seed[0] + np.mean((lon - seed[0] + 180) % 360 - 180)
        nearest = int(np.argmin(haversine_km(lon, lat, center_lon, lat.mean())))
        preset = Counter(kind for _, kind in members).most_common(1)[0][0]
        groups.append(Cluster(tag, members[nearest][0], preset, len(members)))
    return groups


def select_clusters(groups, limit=150):
    largest = {}
    extras = []
    for group in sorted(groups, key=lambda g: (-g.size, g.tag, g.province)):
        if group.tag in largest:
            extras.append(group)
        else:
            largest[group.tag] = group
    if len(largest) > limit:
        raise ValueError(f"{len(largest)} 个国家无法各保留一簇，上限为 {limit}")
    return sorted([*largest.values(), *extras[:limit - len(largest)]],
                  key=lambda g: (g.tag, -g.size, g.province))


def echelon(size):
    if size <= 2:
        return "div"
    return "corps" if size <= 8 else "army"


def region_names(root):
    by_province = {}
    for path in sorted((root / "map/strategicregions").glob("*.txt")):
        for key, block in _parse(path.read_text(encoding="utf-8-sig")):
            if key == "strategic_region":
                region = dict(block)
                for pid, _ in region["provinces"]:
                    by_province[int(pid)] = region["name"]
    names = {}
    for lang in ("english", "simp_chinese"):
        path = root / "localisation" / lang / f"strategic_region_names_l_{lang}.yml"
        text = path.read_text(encoding="utf-8-sig") if path.exists() else ""
        names[lang] = dict(re.findall(r'^\s*(\w+):\d*\s+"([^"]+)"', text, re.M))
    return by_province, names


def build_pack(scenario, root, positions, regions):
    scenario_dir = SCENARIOS / scenario
    countries = json.loads((scenario_dir / "countries.json").read_text(encoding="utf-8"))["countries"]
    cutoff = json.loads((scenario_dir / "manifest.json").read_text(encoding="utf-8"))["bookmark_date"]
    unknown_countries = set()
    without_army = set()
    groups = []
    units = {p.stem.lower(): p for p in (root / "history/units").iterdir() if p.suffix.lower() == ".txt"}
    for path in sorted((root / "history/countries").iterdir()):
        if path.suffix.lower() != ".txt":
            continue
        tag = path.stem.partition("-")[0].strip()
        if tag not in countries:
            unknown_countries.add(tag)
            continue
        name = opening_oob(path.read_text(encoding="utf-8-sig"), cutoff)
        oob = units.get(name.lower()) if name else None
        divisions = parse_oob(oob.read_text(encoding="utf-8-sig")) if oob else []
        if not divisions:
            without_army.add(tag)
            continue
        groups.extend(cluster_divisions(tag, divisions, positions))

    province_region, names = regions
    numbers = Counter()
    counters = []
    for group in select_clusters(groups):
        tag = group.tag
        numbers[tag] += 1
        index = numbers[tag]
        region = province_region.get(group.province)
        en = names["english"].get(region)
        zh = names["simp_chinese"].get(region)
        lon, lat = positions[group.province]
        counters.append({
            "id": f"{tag.lower()}_{index:02}", "nationTag": tag, "presetId": group.preset,
            "echelon": echelon(group.size),
            "label_en": f"{en} Group" if en else f"Group {index}",
            "label_zh": f"{zh}集团" if zh else f"第{index}集团",
            "strengthText": f"×{group.size}", "lon": round_coord(lon), "lat": round_coord(lat),
        })
    for field in ("label_en", "label_zh"):
        by_label = defaultdict(list)
        for counter in counters:
            by_label[counter["nationTag"], counter[field]].append(counter)
        for matches in by_label.values():
            if len(matches) > 1:
                for index, counter in enumerate(matches, 1):
                    counter[field] += f" {index}"
    pack = {"version": 1, "scenarioId": scenario, "lines": [], "graphics": [], "counters": counters}
    PACKS.mkdir(parents=True, exist_ok=True)
    (PACKS / f"{scenario}.json").write_bytes((json.dumps(pack, ensure_ascii=False, indent=2) + "\n").encode())
    print(f"{scenario}  国家 {len(numbers)}  师 {sum(g.size for g in groups)}  "
          f"算子 {len(counters)}")
    print(f"  跳过 TAG（countries.json 中不存在）：{', '.join(sorted(unknown_countries)) or '无'}")
    print(f"  跳过 TAG（缺少 OOB 或没有陆军师）：{', '.join(sorted(without_army)) or '无'}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, default=Path(
        "C:/Program Files (x86)/Steam/steamapps/common/Hearts of Iron IV"))
    parser.add_argument("--mod-root", type=Path, default=Path(PROFILES["tno"]["mod_root"]))
    args = parser.parse_args()
    vanilla = VanillaGeoreference.build(args.source_root, ROOT / HOI4_CONTROL_SCENARIO_DIR
                                        / "strategic_values.by_feature.json")
    positions, _ = vanilla.positions(sorted(vanilla.anchors))
    regions = region_names(args.source_root)
    for scenario in PROFILES["hoi4"]["register"]:
        build_pack(scenario, args.source_root, positions, regions)

    anchors, _, _, (width, _) = load_mod_sources(args.mod_root)
    base_defs = parse_definition_csv(args.source_root / "map/definition.csv")
    mod_defs = parse_definition_csv(args.mod_root / "map/definition.csv")
    shared = {pid: positions[pid] for pid in positions.keys() & anchors.keys()
              if base_defs[pid].province_type == mod_defs[pid].province_type == "land"}
    model = ModCylindricalGeoreference(anchors, shared, width=width)
    mod_positions = {pid: shared[pid] if pid in model.consistent_ids else model.to_lonlat(*xy)
                     for pid, xy in anchors.items()}
    build_pack("tno_1962", args.mod_root, mod_positions, region_names(args.mod_root))


if __name__ == "__main__":
    main()
