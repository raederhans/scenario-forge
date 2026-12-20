"""Project historical districts onto the final RCW parcels, after river and seam edits."""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from pathlib import Path
import re
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.regional_geometry import _absolute_topology, _decode_geometry, _feature_id
from tools.build_regional_scenario import (
    CuttingUnits, RULES, SCENARIOS, read, regional_longitudes, surface_area, write,
)

SCENARIO = "rcw_1919"
SPEC = ROOT / "tools/district_specs/rcw_1919.json"


def historical_group(geometry, units, *, by_district, threshold):
    """Require majority coverage of the parcel, then choose the largest overlap at the requested level."""
    areas = Counter()
    for row, overlap in units.overlaps(geometry):
        key = row["unit_key" if by_district else "prov_ENG"]
        areas[key] += surface_area(overlap)
    if not areas or areas.total() <= surface_area(geometry) * threshold:
        return None
    return max(areas, key=lambda key: (areas[key], key))


def group_id(key):
    # Source keys stay stable when the English or Chinese display name changes.
    text = unicodedata.normalize("NFKD", key.replace("Ł", "L")).encode("ascii", "ignore").decode()
    return "rcw_" + re.sub("[^a-z0-9]+", "_", text.lower()).strip("_")


def build_districts(topology, owners, units, membership, spec):
    provinces = set(spec["province_tags"])
    districts = set(spec["district_tags"])
    if provinces & districts:
        raise ValueError("A faction cannot use both governorates and districts")
    labels = {**spec["provinces"], **spec["districts"], **spec["regions"]}
    supplements = {}
    for tag, groups in spec["uncovered"].items():
        for key, members in groups.items():
            for fid in members:
                if fid in supplements or owners.get(fid) != tag or key not in labels:
                    raise ValueError(f"Invalid or duplicate RCW supplement: {tag}/{key}/{fid}")
                supplements[fid] = key

    topo = _absolute_topology(topology) if "transform" in topology else topology
    grouped = defaultdict(lambda: defaultdict(list))
    seen = set()
    for row in topo["objects"]["political"]["geometries"]:
        fid = _feature_id(row)
        tag = owners[fid]
        if tag not in provinces and tag not in districts:
            continue
        # The Akkerman and Ovidiopol shores are selectable named splits, despite their parent ID.
        props = row["properties"]
        if (fid.startswith("RU_ARCTIC_FB_") or "shell fallback" in props.get("name", "").lower()
                or props.get("scenario_helper_kind") == "shell_fallback" or props.get("interactive") is False):
            continue
        geometry = regional_longitudes(_decode_geometry(topo, row), membership["central_meridian"])
        key = historical_group(geometry, units, by_district=tag in districts, threshold=membership["majority_threshold"])
        if key is None:
            key = supplements.pop(fid, None)
        if key not in labels or fid in seen:
            raise ValueError(f"Review RCW membership: {tag}/{fid} ({key})")
        seen.add(fid)
        grouped[tag][key].append(fid)
    if supplements:
        raise ValueError(f"RCW supplements no longer needed: {sorted(supplements)}")
    if grouped.keys() != provinces | districts:
        raise ValueError("RCW faction inventory changed")

    tags = {}
    for tag, groups in sorted(grouped.items()):
        result = {}
        for key, members in sorted(groups.items()):
            gid = group_id(key)
            en, zh = labels[key]
            if gid in result or len(gid) > 64 or not en or not zh:
                raise ValueError(f"Invalid RCW district label or ID: {tag}/{key}")
            result[gid] = {"district_id": gid, "name_en": en, "name_zh": zh, "feature_ids": sorted(members)}
        if len(result) < 2:
            raise ValueError(f"RCW district selection would cover all of {tag}")
        tags[tag] = {"tag": tag, "districts": result}
    return {"version": 1, "generated_at": membership["generated_at"], "scenario_id": SCENARIO, "tags": tags}


def build_published_districts(directory):
    membership = read(RULES / "rcw.membership.json")
    ownership = read(RULES / f"{SCENARIO}.ownership.json")
    excluded = set(membership["excluded_districts"]) | set(ownership["excluded_districts"])
    units = CuttingUnits([f for f in read(RULES / membership["units"])["features"]
                          if f["properties"]["unit_key"] not in excluded])
    spec = read(SPEC)
    if spec["provinces"].keys() != ownership["provinces"].keys():
        raise ValueError("RCW province names no longer match the ownership source")
    from tools.repair_historical_parent_regions import (
        RULE_PATH, append_rcw_geographic_parents, prepare_rcw_spec,
    )

    topology = read(directory / "runtime_topology.topo.json")
    owners = read(directory / "owners.by_feature.json")["owners"]
    repairs = read(RULE_PATH)[SCENARIO]
    spec = prepare_rcw_spec(spec, owners, rules=repairs)
    districts = build_districts(topology, owners, units, membership, spec)
    return append_rcw_geographic_parents(districts, topology, owners, rules=repairs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    directory = SCENARIOS / SCENARIO
    payload = build_published_districts(directory)
    path = directory / "district_groups.manual.json"
    manifest_path = directory / "manifest.json"
    manifest = read(manifest_path)
    url = path.relative_to(ROOT).as_posix()
    if args.check:
        if not path.exists() or read(path) != payload or manifest.get("district_groups_url") != url:
            raise SystemExit("Stale RCW districts. Run python tools/build_rcw_districts.py")
    else:
        write(path, payload)
        manifest["district_groups_url"] = url
        write(manifest_path, manifest)
    groups = [group for entry in payload["tags"].values() for group in entry["districts"].values()]
    print(f"{SCENARIO}: {len(payload['tags'])} factions, {len(groups)} districts, "
          f"{sum(len(group['feature_ids']) for group in groups)} parcels")


if __name__ == "__main__":
    main()
