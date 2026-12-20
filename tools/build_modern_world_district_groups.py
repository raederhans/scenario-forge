"""生成 modern_world 按开局归属展示的双语大区。"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.scenario_context import write_json_transaction
from map_builder.quick_fill_supplements import projected_parent_groups, read_inventory
from tools.build_tno_district_groups import materialize

DATA = ROOT / "data"
SCENARIO = DATA / "scenarios" / "modern_world"
SPEC = ROOT / "tools" / "district_specs" / "modern_world.json"


def read_json(path):
    return json.loads(path.read_bytes())


def source_leaves(feature_id, merges):
    parent = feature_id.partition("__SPLIT_")[0]
    if parent not in merges:
        yield parent
        return
    for member in merges[parent]:
        yield from source_leaves(member, merges)


def build_tags():
    spec = read_json(SPEC)
    hierarchy = read_json(DATA / "hierarchy.json")
    owners = read_json(SCENARIO / "owners.by_feature.json")["owners"]
    overrides = read_json(SCENARIO / "manifest.json")["hierarchy_overrides"]
    scope = hierarchy.get("quick_fill", {}).get("scope_groups", {}).get("modern_world", {})
    projected_groups = projected_parent_groups(hierarchy, overrides, scope)
    inventory = read_inventory(DATA)
    for key, record in scope.get("groups", {}).items():
        if record.get("label"):
            hierarchy["labels"][key] = record["label"]
        if record.get("label_zh"):
            hierarchy["labels_zh"][key] = record["label_zh"]
    merges = {}
    for plan in read_json(DATA / "feature-migrations" / "political_feature_merges.v1.json")["plans"]:
        if plan["scenarios"] is None or "modern_world" in plan["scenarios"]:
            merges.update(plan["groups"])
    merges.update(overrides["feature_merges"])

    regions = {dep: key for key, region in spec["fr_regions"].items() for dep in region["departments"]}
    names = {**spec["fr_regions"], **spec["de_nuts2"], **spec["occupied_districts"]}
    parents = read_json(DATA / "political_feature_merges" / "parent_names.json")["parents"]
    labels_zh = {key: record["zh"] for key, record in parents.items()}
    labels_zh.update(hierarchy["labels_zh"])
    labels_zh.update(spec["existing_names_zh"])

    members = {tag: defaultdict(list) for tag in ("FR", "DE", "RU", "UA")}
    for group_id, children in projected_groups.items():
        tag = group_id.partition("_")[0]
        if tag not in members:
            continue
        for feature_id in children:
            if owners.get(feature_id) != tag:
                continue
            district = group_id
            if feature_id in inventory and tag == "DE" and feature_id != "DE_PRIMARY_GAP_5":
                continue
            if feature_id in inventory and tag == "FR":
                evidence = inventory[feature_id].get("host_evidence", {}).get("modern_world", {})
                host = evidence.get("feature_id", "") if evidence.get("basis") == "same_source_admin1" else ""
                if not host or host not in owners:
                    continue
                source_id = host
            else:
                source_id = feature_id
            if tag == "FR":
                district, = {regions.get(leaf.removeprefix("FR_ARR_")[:2], group_id)
                             for leaf in source_leaves(source_id, merges)}
            elif tag == "DE":
                if feature_id == "DE_PRIMARY_GAP_5":
                    district = group_id
                elif feature_id in spec["de_cross_nuts2"]:
                    district = spec["de_cross_nuts2"][feature_id]["district"]
                else:
                    nuts2, = {leaf[:4] for leaf in source_leaves(source_id, merges)}
                    if nuts2 in spec["de_nuts2"]:
                        district = nuts2
            members[tag][district].append(feature_id)

    for district, record in spec["occupied_districts"].items():
        members["RU"][district] = [i for i in record["feature_ids"] if not i.startswith("UA_SHELL_FB_")]

    # A restored parcel may have a verified geographic subject in Ukraine
    # but the scenario gives its opening ownership to Russia. Extend the
    # corresponding existing scenario district only for reviewed new
    # geography; leave all existing historical/occupied decisions intact.
    occupied_geography = {"UA_Kherson": "RU_Kherson",
                          "UA_Donetsk": "RU_Donetsk",
                          "UA_Luhansk": "RU_Luhansk",
                          "UA_Zaporizhzhia": "RU_Zaporizhzhia"}
    assigned = {fid for ids in members["RU"].values() for fid in ids}
    for group, district in occupied_geography.items():
        for fid in projected_groups.get(group, []):
            if fid in inventory and owners.get(fid) == "RU" and fid not in assigned:
                members["RU"][district].append(fid)
                assigned.add(fid)

    tags = {}
    for tag, groups in members.items():
        districts = {}
        for key, ids in sorted(groups.items()):
            districts[key] = {
                "district_id": key,
                "name_en": names[key]["name_en"] if key in names else hierarchy["labels"][key],
                "name_zh": names[key]["name_zh"] if key in names else labels_zh[key],
                "feature_ids": sorted(ids),
            }
        tags[tag] = {"tag": tag, "districts": districts}
    return tags


def main():
    context, mutations, payload = materialize(build_tags(), "modern_world")
    write_json_transaction([
        (context["mutationsPath"], mutations),
        (context["districtGroupsPath"], payload),
    ])


if __name__ == "__main__":
    main()
