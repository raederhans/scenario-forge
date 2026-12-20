"""Build the optional TNO 1962 unification atlas from the published opening map.

Run python tools/build_tno_unification.py after changing the TNO parcels, district
groups or strategic values. Use --check to verify the atlas without writing it.
The reviewed state lists live in the rules so a local mod install isn't required.
"""
from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCENARIO = ROOT / "data/scenarios/tno_1962"
RULES = ROOT / "data/scenario-rules/tno_1962.unification.json"
OUTPUT = SCENARIO / "unification.json"

# The opening owner and even cntr_code may refer to a warlord or a colonial
# administration. The political IDs retain the original 15 base-map sources.
REPUBLIC_PREFIXES = (
    "RU_", "UA_", "BY_", "MDA-", "EE0", "LV0", "LT0", "GEO-", "ARM-", "AZE-",
    "KAZ-", "KGZ-", "TKM-", "TJK-", "UZB-",
)
REPUBLIC_SOURCE_CODES = frozenset({
    "RU", "UA", "BY", "MD", "EE", "LV", "LT", "GE", "AM", "AZ", "KZ", "KG", "TM", "TJ", "UZ",
})


def read(path: Path) -> dict:
    return json.loads(path.read_bytes())


def district_states(districts: dict, owners: dict, home: dict) -> dict[str, int]:
    index = {}
    for tag in home:
        for key, district in districts.get(tag, {}).get("districts", {}).items():
            if not key.startswith("state_"):
                continue
            for fid in district["feature_ids"]:
                if owners.get(fid) != tag or fid in index:
                    raise ValueError(f"Unexpected district membership: {tag}/{key}/{fid}")
                index[fid] = int(key.removeprefix("state_"))
    return index


def split_regions(rules, owners, countries, districts, buckets):
    home, by_state = {}, {}
    for region, spec in rules["regions"].items():
        for tag in spec["homeTags"]:
            if tag in home:
                raise ValueError(f"Conflicting home region for {tag}")
            home[tag] = region
        for state in spec["requiredStates"] + spec.get("additionalStates", []):
            if state in by_state:
                raise ValueError(f"Conflicting region for state {state}")
            by_state[state] = region

    active = set(owners.values())
    russian = {tag for tag in active
               if countries[tag].get("inspector_group_id") == "scenario_group_russia_region"}
    if russian != set(home):
        raise ValueError(f"Review Russian opening tags: {sorted(russian ^ set(home))}")

    # Resolve the two sources only *inside* the warlord area. A strategic bucket
    # can straddle the opening border with Manchukuo or Moskowien.
    states = district_states(districts, owners, home)
    assignment = {}
    for fid, owner in owners.items():
        if owner not in home:
            continue
        if owner == "ONG":
            assignment[fid] = "onega"
            continue
        state = states.get(fid)
        if state is None:
            bucket = buckets.get(fid, "")
            if bucket.startswith("s") and bucket[1:].isdigit():
                state = int(bucket[1:])
        assignment[fid] = by_state.get(state, home[owner])

    adjusted = set()
    for change in rules["adjustments"]:
        target = change["region"]
        for fid in change["ids"]:
            if target not in rules["regions"] or fid not in assignment or fid in adjusted:
                raise ValueError(f"Invalid unification adjustment: {fid} → {target}")
            adjusted.add(fid)
            assignment[fid] = target

    groups = defaultdict(set)
    for fid, region in assignment.items():
        groups[region].add(fid)
    return home, dict(groups)


def claims(owners, districts, geographic_sources):
    by_tag = defaultdict(set)
    for fid, owner in owners.items():
        by_tag[owner].add(fid)

    # State 148 also covers Finnish Lapland. Limit both claims to the parcels
    # from the Russian base map to avoid transferring mainland Finland.
    northern = districts["FIN"]["districts"]
    # Recovered islands have stable source-neutral IDs. Their explicit
    # geographic source still identifies the Russian base-map territory.
    russian_source = {fid for fid in owners
                      if fid.startswith("RU_") or geographic_sources.get(fid) == "RU"}
    frontier = by_tag["FIN"] & russian_source
    kola = frontier.intersection(
        northern["state_1359"]["feature_ids"] + northern["state_148"]["feature_ids"]
    )
    amur = districts["MAN"]["districts"]["hailanpao_amur"]["feature_ids"]
    japan = districts["JAP"]["districts"]
    urajio = set(japan["urajio"]["feature_ids"])
    islands = {fid for key in ("karafuto", "hokkaido_chishima")
               for fid in japan[key]["feature_ids"] if fid in russian_source}
    if islands & urajio or islands | urajio != by_tag["JAP"] & russian_source:
        raise ValueError("Review the Japanese port and island claims")
    return {
        "moskowien": by_tag["RKM"],
        "kaukasien": by_tag["RKK"],
        "karelia": frontier - kola,
        "kola": kola,
        "amur_frontier": set(amur),
        "outer_manchuria": by_tag["MAN"] & russian_source,
        "urajio": urajio,
        "sakhalin_kurils": islands,
        "kazakhstan": by_tag["KAZ"],
        "ussr_1991": {fid for fid in owners if fid.startswith(REPUBLIC_PREFIXES)
                      or geographic_sources.get(fid) in REPUBLIC_SOURCE_CODES},
    }


def build() -> dict:
    rules = read(RULES)
    owners = read(SCENARIO / "owners.by_feature.json")["owners"]
    countries = read(SCENARIO / "countries.json")["countries"]
    districts = read(SCENARIO / "district_groups.manual.json")["tags"]
    buckets = read(SCENARIO / "strategic_values.by_feature.json")["bucket_by_feature"]
    geographic_sources = {
        row["properties"]["id"]: row["properties"]["source_geo_iso2"]
        for row in read(SCENARIO / "runtime_topology.topo.json")["objects"]["political"]["geometries"]
        if row["properties"].get("source_geo_iso2")
    }
    home, groups = split_regions(rules, owners, countries, districts, buckets)
    for key, spec in rules["unions"].items():
        groups[key] = set().union(*(groups[member] for member in spec["members"]))
    groups.update(claims(owners, districts, geographic_sources))
    if not groups["amur_frontier"] < groups["outer_manchuria"]:
        raise ValueError("Amur frontier must be a proper subset of Outer Manchuria")

    regions = []
    for section, kind in (("regions", "region"), ("unions", "union"), ("options", "claim")):
        for key, spec in rules[section].items():
            ids = groups[key]
            if not ids or not ids <= owners.keys():
                raise ValueError(f"Empty region or missing opening parcels: {key}")
            regions.append({
                "id": key,
                "kind": "special" if key in {"southern_urals", "onega"} else kind,
                "name": spec["name"],
                "description": spec["description"],
                "ids": sorted(ids),
            })
    return {"version": 1, "regions": regions, "homeByTag": dict(sorted(home.items()))}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = build()
    content = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
    if not OUTPUT.exists() or OUTPUT.read_bytes() != content:
        if args.check:
            print(f"Out of date: {OUTPUT}")
            return 1
        OUTPUT.write_bytes(content)
    print(f"TNO 1962: {len(payload['regions'])} regions, {len(payload['homeByTag'])} opening tags")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
