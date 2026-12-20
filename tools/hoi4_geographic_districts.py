"""Reviewed geographic parent groups for HOI4, independent of strategic value buckets."""
from __future__ import annotations

from collections import defaultdict
from pathlib import Path

from map_builder.json_source import read_json_source
from tools.parcel_island_history import resolve_island_history

STATE_NAMES = {
    270: ("Pitcairn Islands", "皮特凯恩群岛"), 630: ("Johnston Atoll", "约翰斯顿环礁"),
    631: ("Midway Atoll", "中途岛"), 632: ("Wake Island", "威克岛"),
    643: ("Ellice Islands", "埃利斯群岛"), 645: ("Iwo Jima", "硫黄岛"),
    648: ("Marcus Island", "南鸟岛"), 711: ("Christmas Island", "圣诞岛"),
    712: ("Cocos Islands", "科科斯群岛"), 725: ("Nauru", "瑙鲁"),
    114: ("Sardinia", "撒丁岛"), 117: ("Campania", "坎帕尼亚"),
    286: ("Southern Annam", "南安南"), 178: ("Canary Islands", "加那利群岛"),
    516: ("Dudinka", "杜金卡"), 529: ("Hiroshima", "广岛"),
    592: ("Guangzhou", "广州"), 596: ("Zhejiang", "浙江"),
    633: ("Marshall Islands", "马绍尔群岛"), 634: ("Solomon Islands", "所罗门群岛"),
    635: ("New Caledonia", "新喀里多尼亚"), 636: ("Fiji", "斐济"),
    638: ("Guam", "关岛"), 639: ("Gilbert Islands", "吉尔伯特群岛"),
    641: ("Society Islands", "社会群岛"), 642: ("Phoenix Islands", "菲尼克斯群岛"),
    646: ("Northern Mariana Islands", "北马里亚纳群岛"),
    647: ("Palau", "帕劳"), 658: ("Abu Dhabi", "阿布扎比"),
    671: ("Annam", "安南"), 679: ("Hejaz", "汉志"),
    684: ("Caroline Islands", "加罗林群岛"), 692: ("Windward Islands", "向风群岛"),
    693: ("Southern Bahamas and Turks and Caicos", "南巴哈马与特克斯和凯科斯群岛"),
    694: ("French Caribbean", "法属加勒比"), 695: ("Curaçao and Leeward Dependencies", "库拉索及背风属岛"),
    696: ("Bermuda", "百慕大"), 697: ("Madeira", "马德拉群岛"), 698: ("Azores", "亚速尔群岛"),
    726: ("Samoa", "萨摩亚"), 727: ("Line Islands", "莱恩群岛"),
    733: ("Andaman and Nicobar Islands", "安达曼和尼科巴群岛"),
    909: ("South Schleswig", "南石勒苏益格"), 997: ("Arakan", "若开"),
    1031: ("Chungcheong and Jeolla", "忠清道与全罗道"),
    1071: ("New Hebrides", "新赫布里底群岛"), 1072: ("American Samoa", "美属萨摩亚"),
}
UNMODELED_NAMES = {
    "AG": ("Antigua and Barbuda", "安提瓜和巴布达"), "AI": ("Anguilla", "安圭拉"),
    "CK": ("Cook Islands", "库克群岛"), "DM": ("Dominica", "多米尼克"),
    "KN": ("Saint Kitts and Nevis", "圣基茨和尼维斯"), "KY": ("Cayman Islands", "开曼群岛"),
    "MS": ("Montserrat", "蒙特塞拉特"), "NU": ("Niue", "纽埃"),
    "SX": ("Sint Maarten", "荷属圣马丁"), "TO": ("Tonga", "汤加"),
    "VG": ("British Virgin Islands", "英属维尔京群岛"), "VI": ("US Virgin Islands", "美属维尔京群岛"),
    "WF": ("Wallis and Futuna", "瓦利斯和富图纳"),
    "JP": ("Chichijima, Bonin Islands", "父岛（小笠原群岛）"),
    "NZ": ("New Zealand Subantarctic Islands", "新西兰亚南极群岛"),
    "IN": ("Laccadive Islands", "拉克代夫群岛"),
}
UNMODELED_SPECIAL = {
    "ISLAND_AU_NORFOLK": ("island_norfolk", "Norfolk Island", "诺福克岛"),
    "ISLAND_NZ_TOKELAU": ("island_tokelau", "Tokelau", "托克劳"),
    "BLANK_SOURCE_NE_PYF-4965": ("island_tuamotu_gambier", "Tuamotu and Gambier Islands", "土阿莫土和甘比尔群岛"),
    "BLANK_SOURCE_NE_PYF-4966": ("island_austral", "Austral Islands", "南方群岛"),
    "BLANK_SOURCE_NE_PYF-4967": ("island_marquesas", "Marquesas Islands", "马克萨斯群岛"),
}


def descendants(fid, parent):
    return fid == parent or fid.startswith(parent + "__SPLIT_")


def lineage_leaves(feature_id, owners, hierarchy_overrides):
    # Some split children are named as siblings of their former parent (for
    # example SPLIT_REST becomes SPLIT_PERTH and other districts). A textual
    # prefix alone cannot recover that lineage.
    splits = hierarchy_overrides.get("feature_splits", {})
    merges = hierarchy_overrides.get("feature_merges", {})
    merge_targets = defaultdict(set)
    for merged, members in merges.items():
        for member in members:
            merge_targets[member].add(merged)
    pending = [feature_id]
    visited = set()
    active = set()
    while pending:
        current = pending.pop()
        if current in visited:
            continue
        visited.add(current)
        if current in owners:
            active.add(current)
        elif current in splits:
            pending.extend(splits[current])
        elif current in merge_targets:
            pending.extend(merge_targets[current])
        else:
            active.update(fid for fid in owners if descendants(fid, current))
    return active


def group_index(payload):
    return {
        fid: (tag, key)
        for tag, row in payload["tags"].items()
        for key, district in row["districts"].items()
        for fid in district["feature_ids"]
    }


def assign_groups(payload, owners, plan):
    """Move only explicitly reviewed parcels, keeping all other membership and labels."""
    by_tag = defaultdict(dict)
    for fid, (key, en, zh) in plan.items():
        by_tag[owners[fid]][fid] = (key, en, zh)
    for tag, assignments in sorted(by_tag.items()):
        districts = payload["tags"].setdefault(tag, {"tag": tag, "districts": {}})["districts"]
        for group in districts.values():
            group["feature_ids"] = [fid for fid in group["feature_ids"] if fid not in assignments]
        for fid, (key, en, zh) in sorted(assignments.items()):
            group = districts.setdefault(key, {
                "district_id": key, "name_en": en, "name_zh": zh, "feature_ids": [],
            })
            group.update(name_en=en, name_zh=zh)
            group["feature_ids"].append(fid)
        districts = {key: group for key, group in districts.items() if group["feature_ids"]}
        for row in districts.values():
            row["feature_ids"] = sorted(set(row["feature_ids"]))
        payload["tags"][tag]["districts"] = dict(sorted(districts.items()))


def apply_geographic_corrections(payload, owners, rules, *, hierarchy_overrides=None):
    plan = {}
    for row in rules["entries"]:
        if payload["scenario_id"] not in row["scenarios"] or row.get("after_split") in owners:
            continue
        match_ids = row.get("feature_ids", []) + row.get("parent_ids", [])
        excludes = row.get("exclude_feature_ids", [])
        matched = set().union(*(lineage_leaves(root, owners, hierarchy_overrides or {}) for root in match_ids))
        excluded = set().union(*(lineage_leaves(root, owners, hierarchy_overrides or {}) for root in excludes))
        for fid in sorted(matched - excluded):
            if owners[fid] not in row["tags"]:
                continue
            target = (row["district_id"], row["name_en"], row["name_zh"])
            if fid in plan and plan[fid] != target:
                raise ValueError(f"Conflicting geographical parent corrections for {fid}")
            plan[fid] = target
    assign_groups(payload, owners, plan)
    # A country with just one real source state has no second selection
    # level. Remove the obsolete split only for the exact reviewed members.
    for tag, correction in rules.get("collapse_single_state_tags", {}).items():
        if tag not in payload["tags"]:
            continue
        districts = payload["tags"][tag]["districts"]
        real = "state_" + str(correction["sole_state"])
        wrong, fid = correction["misassigned_group"], correction["misassigned_feature"]
        all_ids = {key for key, owner in owners.items() if owner == tag}
        if (set(districts) != {real, wrong} or districts[wrong]["feature_ids"] != [fid]
                or all_ids != set(correction["feature_ids"])
                or set(districts[real]["feature_ids"]) != all_ids - {fid}):
            raise ValueError(f"Changed source district coverage for {tag}")
        del payload["tags"][tag]
    return plan


def load_restored_islands(data_dir, owners, scenario_id, hierarchy_overrides=None):
    rules = Path(data_dir) / "scenario-rules"
    results = []
    for name in ("parcel_islands.sources.geojson", "parcel_islands.highres.geojson"):
        path = rules / name
        rows = read_json_source(path)["features"] if path.exists() else []
        active = {}
        for row in rows:
            props = row["properties"]
            root = props["id"]
            if scenario_id not in props.get("scopes", ()):
                continue
            for fid in lineage_leaves(root, owners, hierarchy_overrides or {}):
                if fid in active:
                    raise ValueError(f"Conflicting island sources for {fid}")
                active[fid] = props
        results.append(active)
    # These four primary islands already existed in both vanilla scenarios.
    # The shared restoration inventory also lists them for the maps that lacked
    # them, so their existing vanilla membership must not be replaced here.
    for fid in ("GP_PRIMARY", "MQ_PRIMARY", "RE_PRIMARY", "YT_PRIMARY"):
        results[0].pop(fid, None)
    return tuple(results)


def existing_label(payload, location):
    if location is None:
        return None
    tag, key = location
    district = payload["tags"][tag]["districts"][key]
    return key, district["name_en"], district["name_zh"]


def inherited_group(host, owner, payload, owners, index, hierarchy_overrides=None):
    if host in index:
        location = index[host]
        if location[0] == owner:
            return existing_label(payload, location)
        return None
    children = {index[fid] for fid in lineage_leaves(host, owners, hierarchy_overrides or {})
                if owners[fid] == owner and fid in index}
    if len(children) > 1:
        raise ValueError(f"Historical island host {host} spans multiple districts: {sorted(children)}")
    return existing_label(payload, next(iter(children), None))


def apply_restored_island_groups(payload, owners, old_islands, highres_islands, ownership_rules, *,
                                 hierarchy_overrides=None, explicit_geographic_groups=None):
    """Assign historically reviewed source states or explicit geographic island groups.

    The high-resolution inventory includes a known host parcel per scenario. Its
    group is inherited only for the same opening owner. Tags with no existing
    scenario district table continue to use the editor's shared geography.
    """
    scenario_id = payload["scenario_id"]
    explicit = explicit_geographic_groups or {}
    index = group_index(payload)
    plan = {}
    for fid, props in sorted(old_islands.items()):
        owner = owners[fid]
        if owner not in payload["tags"]:
            continue
        if fid in explicit:
            plan[fid] = explicit[fid]
            continue
        code = props["cntr_code"]
        # Island history is keyed by the recovered source, even after a
        # further split into islands with independently selectable geometry.
        history = resolve_island_history(scenario_id, props.get("id", fid), code, ownership_rules)
        if history["owner"] != owner:
            raise ValueError(f"Restored island {fid} has unexpected owner {owner}")
        if parent := history.get("project_parent_id"):
            if target := inherited_group(parent, owner, payload, owners, index, hierarchy_overrides):
                plan[fid] = target
                continue
        sid = history["state_id"]
        if sid is not None:
            key = f"state_{sid}"
            en, zh = STATE_NAMES[sid]
            plan[fid] = (key, en, zh)
        elif fid in UNMODELED_SPECIAL:
            plan[fid] = UNMODELED_SPECIAL[fid]
        else:
            en, zh = UNMODELED_NAMES[code]
            plan[fid] = (f"island_{code.lower()}", en, zh)
    assign_groups(payload, owners, plan)
    index = group_index(payload)
    inherited = {}
    for fid, props in sorted(highres_islands.items()):
        owner = owners[fid]
        if owner not in payload["tags"]:
            continue
        if fid in explicit:
            inherited[fid] = explicit[fid]
            continue
        host = props.get("host_evidence", {}).get(scenario_id, {}).get("feature_id")
        if not host:
            raise ValueError(f"No source host for restored island {fid}")
        target = inherited_group(host, owner, payload, owners, index, hierarchy_overrides)
        if target is None:
            raise ValueError(f"Restored island {fid} does not have a reviewed parent district: {host}")
        inherited[fid] = target
    assign_groups(payload, owners, inherited)


def validate_district_coverage(payload, owners):
    for tag, record in payload["tags"].items():
        districts = record["districts"]
        ids = [fid for row in districts.values() for fid in row["feature_ids"]]
        expected = {fid for fid, owner in owners.items() if owner == tag}
        if set(ids) != expected or len(ids) != len(set(ids)):
            raise ValueError(f"Geographic district coverage for {tag}: missing {sorted(expected-set(ids))[:8]}, "
                             f"foreign {sorted(set(ids)-expected)[:8]}, repeated {len(ids)-len(set(ids))}")
        # A one-region owner keeps the shared geographic scope in the UI.
        if len(districts) < 2:
            raise ValueError(f"Geographic repair left fewer than two districts for {tag}")
