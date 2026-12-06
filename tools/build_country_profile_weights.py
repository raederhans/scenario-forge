"""生成国家档案按领土重算用的逐地块权重。

剧本口径：HOI4 与 TNO 用游戏的州人口和民用、军用工厂，按 2020 人口分布（缺数据时按面积、再按地块数）拆到地块；
现代剧本直接用 2020 人口分布。前端只用这些权重求「地块占开局所属国的份额」，总量仍取档案里的数值。
"""
import argparse
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
GHSL = DATA / "thematic_layers/population/ghsl_population_2020_v1"
OUTPUT = DATA / "country_profiles/v1"
STATE_SCENARIOS = ("hoi4_1936", "hoi4_1939", "tno_1962")
MODERN_SCENARIOS = ("modern_world",)


def read(path: Path):
    return json.loads(path.read_bytes())


def usable(value) -> float:
    return value if isinstance(value, (int, float)) and value > 0 else 0.0


FACTORY_KEYS = ("civilian_factories", "military_factories")


def split_buckets(strategic: dict, ghsl: dict) -> tuple[dict, dict]:
    members = defaultdict(list)
    for fid, bucket in strategic["bucket_by_feature"].items():
        members[bucket].append(fid)
    population, factories = {}, {key: {} for key in FACTORY_KEYS}
    for bucket_id, fids in members.items():
        bucket = strategic["buckets"][bucket_id]
        rows = [ghsl.get(fid, {}) for fid in fids]
        weights = [usable(row.get("population")) for row in rows]
        if not sum(weights):
            weights = [usable(row.get("land_area_km2")) for row in rows]
        if not sum(weights):
            weights = [1.0] * len(fids)
        total = sum(weights)
        for fid, weight in zip(fids, weights):
            share = weight / total
            population[fid] = bucket["manpower"] * share
            for key in FACTORY_KEYS:
                factories[key][fid] = bucket[key] * share
    return population, factories


def compact(values: dict, digits: int) -> dict:
    return {fid: round(value, digits) if digits else round(value) for fid, value in sorted(values.items()) if value > 0}


def build(scenario: str, geometry_version: str) -> dict:
    ghsl = read(GHSL / "features" / f"{scenario}.json")
    if ghsl["geometry_version"] != geometry_version:
        raise SystemExit(f"{scenario}: 人口表与清单的几何版本不一致")
    features = ghsl["features"]
    payload = {"schema_version": 1, "scenario_id": scenario, "geometry_version": geometry_version}
    if scenario in MODERN_SCENARIOS:
        payload["basis"] = "ghsl_2020_population"
        payload["population"] = compact({fid: usable(row.get("population")) for fid, row in features.items()}, 0)
        return payload
    strategic = read(DATA / "scenarios" / scenario / "strategic_values.by_feature.json")
    population, factories = split_buckets(strategic, features)
    payload["basis"] = "scenario_state_manpower_and_factories"
    payload["population"] = compact(population, 0)
    for key, values in factories.items():
        if any(values.values()):
            payload[key] = compact(values, 3)
    return payload


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="只核对已生成文件是否最新")
    args = parser.parse_args()
    manifest = read(GHSL / "manifest.json")["scenarios"]
    stale = []
    for scenario in (*MODERN_SCENARIOS, *STATE_SCENARIOS):
        payload = build(scenario, manifest[scenario]["geometry_version"])
        path = OUTPUT / f"{scenario}.weights.json"
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        if args.check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                stale.append(str(path))
        else:
            path.write_text(text, encoding="utf-8", newline="\n")
            print(f"{path.relative_to(ROOT)}: {len(payload['population'])} 个地块，{len(text) // 1024} KB")
    if stale:
        raise SystemExit("权重文件过期，请重跑 tools/build_country_profile_weights.py：\n" + "\n".join(stale))


if __name__ == "__main__":
    main()
