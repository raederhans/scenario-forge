"""Source-backed geographic supplements for scenario-specific restored parcels.

Keep the shared source hierarchy stable; apply reviewed assignments after
scenario merges/splits, using only parcel IDs actually present in that scope.
"""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from pathlib import Path
import re

from map_builder.json_source import read_json_source, resolve_json_source_path

SAFE_HOST_BASES = {"same_source_admin1", "existing_claim_meridian_or_neutral_region",
                   "reviewed_shell_island_geographic_host"}
# A host's ADM1 source identity cannot prove a narrower prefecture/department.
TNO_RECOVERY_SUFFIX = re.compile(r"__tno1962_\d+$")
SAFE_EXPLICIT_LEVELS = {"regional_series", "polar_region", "nuts2", "ne_region",
                        "region", "admin1", "geographic_region"}
RETIRED_MACAO_CN_ID = "CN_CITY_17275852B34966799109471"
MACAO_ID = "MO_ADMIN0_PASSTHROUGH"
# Reviewed direct source parcels independently identify these geographic units.
DIRECT_REGION_RULES = {
    "CAPITAL_ISLAND_NE_IND_2443_KAVARATTI": ("parent", "IN_Lakshadweep", "Lakshadweep", "拉克沙群岛", ""),
    "CAPITAL_ISLAND_NE_ITA_5397_ISCHIA": ("nuts2", "IT_NUTS2_ITF3", "Campania", "坎帕尼亚", ""),
    "CAPITAL_ISLAND_NE_VNM_496_PHU_QUY": ("regional_series", "VN_region_North_Central_and_Central_Coast", "North Central and Central Coast", "北中部和中部沿海", ""),

    # Reviewed Natural Earth admin-1 intersections, with the donor footprint
    # overlapping only the named region of its source country.
    "JP_PRIMARY_GAP_14": ("parent", "JP_Hiroshima", "Hiroshima", "广岛县", ""),
    "KR_PRIMARY_GAP_4": ("regional_series", "KR_region_Honam", "Honam", "湖南圈", ""),
    "MM_PRIMARY_GAP_10": ("parent", "MM_SOURCE_MMR_3273", "Rakhine State", "若开邦", "MMR-3273"),
    # TNO retains two Antimeridian Chukotka districts absent from the shared
    # baseline; source RUS-2321 overlaps 99.58% and 99.25% respectively.
    "RU_RAY_50074027B2401368915177": ("parent", "RU_Chukotka_Autonomous_Okrug", "Chukotka Autonomous Okrug", "楚科奇自治区", ""),
    "RU_RAY_50074027B3022028163112": ("parent", "RU_Chukotka_Autonomous_Okrug", "Chukotka Autonomous Okrug", "楚科奇自治区", ""),
    "RU_PRIMARY_GAP_38": ("parent", "RU_Krasnoyarsk_Krai", "Krasnoyarsk Krai", "克拉斯诺亚尔斯克边疆区", ""),
    "RU_PRIMARY_GAP_73": ("parent", "RU_Krasnoyarsk_Krai", "Krasnoyarsk Krai", "克拉斯诺亚尔斯克边疆区", ""),
    "SA_PRIMARY_GAP_4": ("regional_series", "SA_region_Northern", "Northern", "北部", ""),
    "NZ_PRIMARY_GAP_5": ("parent", "NZ_Subantarctic_Islands", "New Zealand Subantarctic Islands", "新西兰亚南极群岛", ""),
    "NZ_PRIMARY_GAP_9": ("parent", "NZ_Subantarctic_Islands", "New Zealand Subantarctic Islands", "新西兰亚南极群岛", ""),
    "AU_REMOTE_ASHMORE_CARTIER": ("parent", "AU_Ashmore_and_Cartier_Islands", "Ashmore and Cartier Islands", "阿什莫尔和卡捷群岛", ""),
    "AU_REMOTE_INDIAN_OCEAN_TERRITORIES": ("parent", "AU_Indian_Ocean_Territories", "Indian Ocean Territories", "印度洋领地", ""),
    "ISLAND_AU_COCOS": ("parent", "AU_Indian_Ocean_Territories", "Indian Ocean Territories", "印度洋领地", ""),
    "ISLAND_AU_NORFOLK": ("parent", "AU_Norfolk_Island", "Norfolk Island", "诺福克岛", ""),
    # The village's official jurisdiction includes the Volcano Islands and
    # Minamitorishima: https://en.vill.ogasawara.tokyo.jp/nature/
    # Hahajima also belongs to Ogasawara Village, as its official island guide states:
    # https://en.vill.ogasawara.tokyo.jp/wp-content/uploads/sites/3/files1/en_pamphlet.pdf#page=2
    "JP_PRIMARY_GAP_2": ("parent", "JP_Ogasawara_Remote_Islands", "Ogasawara · Remote islands", "小笠原远岛", ""),
    "ISLAND_JP_IWO": ("parent", "JP_Ogasawara_Remote_Islands", "Ogasawara · Remote islands", "小笠原远岛", ""),
    "ISLAND_JP_MARCUS": ("parent", "JP_Ogasawara_Remote_Islands", "Ogasawara · Remote islands", "小笠原远岛", ""),
    "ISLAND_NE_JPN_3502_aa3bf2ab788d": ("parent", "JP_Kagoshima", "Kagoshima", "鹿儿岛县", ""),
    "ISLAND_NE_JPN_1830_0c4ef7653060": ("parent", "JP_Kagoshima", "Kagoshima", "鹿儿岛县", ""),
    "ISLAND_NE_JPN_1860_3b1a05205b28": ("parent", "JP_Tokyo", "Tokyo", "东京都", ""),
    "ISLAND_US_MIDWAY": ("parent", "US_Midway_Atoll", "Midway Atoll", "中途岛", ""),
    "ISLAND_US_WAKE": ("parent", "US_Wake_Island", "Wake Island", "威克岛", ""),
    "ISLAND_US_JOHNSTON": ("parent", "US_Johnston_Atoll", "Johnston Atoll", "约翰斯顿环礁", ""),
    "ISLAND_GB_PITCAIRN": ("parent", "GB_Pitcairn_Islands", "Pitcairn Islands", "皮特凯恩群岛", ""),
    "ISLAND_NZ_TOKELAU": ("parent", "NZ_Tokelau", "Tokelau", "托克劳群岛", ""),
    "NL_PRIMARY_GAP_1": ("parent", "NL_Caribbean_Netherlands", "Caribbean Netherlands · Bonaire", "荷属加勒比区·博奈尔", ""),
    "UA_SHELL_FB_204__SPLIT_AKKERMAN": ("parent", "UA_Odessa", "Odessa", "敖德萨州", ""),
    "UA_SHELL_FB_204__SPLIT_OVIDIOPOL": ("parent", "UA_Odessa", "Odessa", "敖德萨州", ""),
    "UA_PRIMARY_GAP_1": ("parent", "UA_Kherson", "Kherson", "赫尔松州", ""),
    "BLANK_SOURCE_NE_KAB+00?": ("regional_series", "KZ_region_South", "South", "南部", ""),
    "BLANK_SOURCE_NE_MEX+99?": ("parent", "MX_Yucat_n", "Yucatán", "尤卡坦州", ""),
    "BLANK_SOURCE_NE_NZL-5477": ("parent", "NZ_Subantarctic_Islands", "New Zealand Subantarctic Islands", "新西兰亚南极群岛", ""),
    "AE_PRIMARY_GAP_4": ("parent", "AE_SOURCE_ARE_349", "Abu Dhabi", "阿布扎比", "ARE-349"),
    "CN_PRIMARY_GAP_2": ("parent", "CN_Zhejiang", "Zhejiang Province", "浙江省", ""),
    "CN_PRIMARY_GAP_4": ("parent", "CN_Zhejiang", "Zhejiang Province", "浙江省", ""),
    "CN_PRIMARY_GAP_10": ("parent", "CN_Guangdong", "Guangdong Province", "广东省", ""),
    "CN_PRIMARY_GAP_11": ("parent", "CN_Guangdong", "Guangdong Province", "广东省", ""),
    "DE_PRIMARY_GAP_5": ("parent", "DE_Schleswig_Holstein", "Schleswig-Holstein", "石勒苏益格-荷尔斯泰因", ""),
    "IT_PRIMARY_GAP_7": ("nuts2", "IT_NUTS2_ITG2", "Sardinia", "撒丁", ""),
    "VN_PRIMARY_GAP_6": ("regional_series", "VN_region_Red_River_Delta", "Red River Delta", "红河三角洲", ""),
    "PT_PRIMARY_GAP_1": ("nuts2", "PT_NUTS2_PT30", "Madeira", "马德拉", ""),
}
DIRECT_REGION_RULES.update({
    f"NO_PRIMARY_GAP_{i}": ("nuts2", "NO_NUTS2_NO09", "Svalbard and Jan Mayen", "斯瓦尔巴和扬马延", "")
    for i in (15, 16, 26, 27, 28, 29, 30, 31, 32)
})
DIRECT_REGION_RULES.update({
    f"PT_PRIMARY_GAP_{i}": ("nuts2", "PT_NUTS2_PT20", "Azores", "亚速尔群岛", "")
    for i in range(2, 9)
})
DIRECT_REGION_RULES.update({
    f"ES_PRIMARY_GAP_{i}": ("nuts2", "ES_NUTS2_ES70", "Canary Islands", "加那利群岛", "")
    for i in range(1, 8)
})
DIRECT_REGION_RULES.update({
    f"IN_PRIMARY_GAP_{i}": ("parent", "IN_Andaman_and_Nicobar", "Andaman and Nicobar Islands", "安达曼和尼科巴群岛", "")
    for i in (1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12)
})




# These countries choose a non-parent geographic level by default or offer it
# explicitly. Their outlying islands must also have a distinct assignment
# at that level, rather than inherit the mainland statistical group.
REMOTE_ISLAND_LEVELS = {
    "JP_PRIMARY_GAP_2": ("geographic_region", "JP_geographic_region_Ogasawara_Remote_Islands",
                         "Ogasawara · Remote islands", "小笠原远岛"),
    "ISLAND_JP_IWO": ("geographic_region", "JP_geographic_region_Ogasawara_Remote_Islands",
                      "Ogasawara · Remote islands", "小笠原远岛"),
    "ISLAND_JP_MARCUS": ("geographic_region", "JP_geographic_region_Ogasawara_Remote_Islands",
                         "Ogasawara · Remote islands", "小笠原远岛"),
    "ISLAND_GB_PITCAIRN": ("region", "GB_REGION_PITCAIRN", "Pitcairn Islands", "皮特凯恩群岛"),
}
# Exact Natural Earth admin-1 codes override ambiguous nearby host parcels,
# including runtime coastal support geometry and islands whose host is a donor.
SOURCE_REGION_RULES = {
    "BVT+00?": [("parent", "NO_Bouvet_Island", "Bouvet Island", "布韦岛")],
    # Mexico's CONANP confirms the coordinates of MEX+99? are Arrecife
    # Alacranes off the Yucatán: https://simec.conanp.gob.mx/pdf_poligonos/61_pol.pdf
    "MEX+99?": [("parent", "MX_Yucat_n", "Yucatán", "尤卡坦州")],
    "GBR-2744": [("parent", "GB_Scotland", "Scotland", "苏格兰"),
                 ("region", "GB_REGION_UKM", "Scotland", "苏格兰")],
    # The physical island inventory pins these exact NE10m ADM1 codes. A
    # historical host review may add state/rights-specific evidence, but it
    # cannot remove the independently established modern geographic parent.
    "MYS-1140": [("regional_series", "MY_region_Northern_Peninsula", "Northern Peninsular Malaysia", "马来半岛北部")],
    "CHN-1180": [("parent", "CN_Guangdong", "Guangdong Province", "广东省")],
    "CHN-1813": [("parent", "CN_Liaoning", "Liaoning Province", "辽宁省")],
    "CHN-1820": [("parent", "CN_Zhejiang", "Zhejiang Province", "浙江省")],
    "RUS-2333": [("parent", "RU_Murmansk", "Murmansk Oblast", "摩尔曼斯克州")],
    "RUS-2612": [("parent", "RU_Sakha_Republic", "Sakha Republic", "萨哈共和国")],
    "RUS-2616": [("parent", "RU_Sakhalin", "Sakhalin Oblast", "萨哈林州")],
    "RUS-2354": [("parent", "RU_Arkhangelsk", "Arkhangelsk Oblast", "阿尔汉格尔斯克州")],
    "RUS-2382": [("parent", "RU_Yamalo_Nenets_Autonomous_Okrug", "Yamalo-Nenets Autonomous Okrug", "亚马尔-涅涅茨自治区")],
    "RUS-2321": [("parent", "RU_Chukotka_Autonomous_Okrug", "Chukotka Autonomous Okrug", "楚科奇自治区")],
    "RUS-2603": [("parent", "RU_Krasnoyarsk_Krai", "Krasnoyarsk Krai", "克拉斯诺亚尔斯克边疆区")],
    "UKR-4827": [("parent", "UA_Kherson", "Kherson", "赫尔松州")],
    "PRT-735": [("nuts2", "PT_NUTS2_PT20", "Azores", "亚速尔群岛")],
    "NOR-901": [("nuts2", "NO_NUTS2_NO09", "Svalbard and Jan Mayen", "斯瓦尔巴和扬马延")],
    "NZL-5479": [("parent", "NZ_Subantarctic_Islands", "New Zealand Subantarctic Islands", "新西兰亚南极群岛")],
    "NZL-5477": [("parent", "NZ_Subantarctic_Islands", "New Zealand Subantarctic Islands", "新西兰亚南极群岛")],
}



# The province boundaries come from Natural Earth; the four broad regions
# correspond to the reviewed TNO source-state geography (315/1236/1238/1239).
CUBA_REGIONS = {
    "CU_Pinar_del_Rio_and_Havana": ("Pinar del Río and Havana", "比那尔德里奥与哈瓦那",
        ("PINAR_DEL_RIO", "ARTEMISA", "HAVANA", "MAYABEQUE", "ISLA_DE_LA_JUVENTUD")),
    "CU_Matanzas_and_Las_Villas": ("Matanzas and Las Villas", "马坦萨斯与拉斯维利亚斯",
        ("MATANZAS", "VILLA_CLARA", "CIENFUEGOS", "SANCTI_SPIRITUS")),
    "CU_Camaguey": ("Camagüey", "卡马圭",
        ("CIEGO_DE_AVILA", "CAMAGUEY")),
    "CU_Oriente": ("Oriente", "奥连特",
        ("LAS_TUNAS", "HOLGUIN", "GRANMA", "SANTIAGO_DE_CUBA", "GUANTANAMO")),
}


def read_inventory(data_dir):
    inventory = {}
    for filename in ("parcel_islands.sources.geojson", "parcel_islands.highres.geojson"):
        path = data_dir / "scenario-rules" / filename
        if not path.exists():
            continue
        for feature in read_json_source(path)["features"]:
            row = feature["properties"]
            inventory[row["id"]] = row
    shell_path = data_dir / "scenario-rules" / "shell_islands.json"
    if shell_path.exists():
        for entry in read_json_source(shell_path)["entries"]:
            for scope, item in entry["scopes"].items():
                if item["mode"] != "independent":
                    continue
                fid = item["target_id"]
                row = inventory.setdefault(fid, {
                    "id": fid, "cntr_code": entry["source_geo_iso2"],
                    "name": entry["name"], "name_zh": entry["name_zh"],
                })
                row.setdefault("host_evidence", {})[scope] = {
                    "feature_id": item["geographic_host_id"],
                    "basis": "reviewed_shell_island_geographic_host",
                }
    return inventory


def reviewed_parent_groups():
    path = Path(__file__).resolve().parents[1] / "data/scenario-rules/geographic_parents.json"
    return read_json_source(path)["groups"]


def reviewed_projected_parent_groups():
    path = Path(__file__).resolve().parents[1] / "data/scenario-rules/geographic_parents.json"
    return read_json_source(path).get("projected_groups", [])


def repair_shared_parents(hierarchy):
    """Keep physical administrative geography separate from opening sovereignty."""
    groups = hierarchy["groups"]
    for rule in reviewed_parent_groups():
        old, new = rule["from_group"], rule["to_group"]
        ids = set(rule["feature_ids"])
        assigned = set(groups.get(old, ())) | set(groups.get(new, ()))
        if not assigned.intersection(ids):
            continue
        if ids - assigned:
            raise ValueError(f"Partial source region for {new}: {sorted(ids - assigned)}")
        groups[old] = [fid for fid in groups[old] if fid not in ids]
        groups[new] = sorted(set(groups.get(new, ())) | ids)
        hierarchy["labels"][new] = rule["label"]
        hierarchy.setdefault("labels_zh", {})[new] = rule["label_zh"]


def repair_topology_parents(topology):
    """Correct existing source metadata without adding fields to stripped layers."""
    by_id = {fid: row for row in reviewed_parent_groups() for fid in row["feature_ids"]}
    changed = []
    for row in topology["objects"]["political"]["geometries"]:
        props = row["properties"]
        fid = props["id"]
        if fid not in by_id or "admin1_group" not in props:
            continue
        if props["admin1_group"] == by_id[fid]["label"]:
            continue
        if props["admin1_group"] not in ("", "Kherson", "Baden-Württemberg"):
            raise ValueError(f"Review revised source group for {fid}")
        props["admin1_group"] = by_id[fid]["label"]
        changed.append(fid)
    return changed


def repair_macao_geographic_parent(hierarchy, properties):
    """Remove the reviewed mislocated anonymous China leaf after Macao replaces it."""
    if RETIRED_MACAO_CN_ID in properties or MACAO_ID not in properties:
        return
    macao = properties[MACAO_ID]
    if (macao.get("source_geo_iso2") or macao.get("cntr_code")) != "MO":
        raise ValueError("Review Macao replacement geographic identity")
    groups = hierarchy["groups"]
    parents = [key for key, ids in groups.items() if RETIRED_MACAO_CN_ID in ids]
    if not parents:
        return
    if parents != ["CN_Guangdong"]:
        raise ValueError(f"Review changed retired Macao parent: {parents}")
    groups["CN_Guangdong"] = [fid for fid in groups["CN_Guangdong"] if fid != RETIRED_MACAO_CN_ID]


def topology_properties(path):
    return {row["properties"]["id"]: row["properties"]
            for row in read_json_source(path)["objects"]["political"]["geometries"]
            if row.get("properties", {}).get("id")}


def scope_inputs(data_dir):
    yield "base", topology_properties(data_dir / "europe_topology.runtime_political_v1.json"), {}
    scenario_dir = data_dir / "scenarios"
    if not scenario_dir.exists():
        return
    for path in sorted(scenario_dir.iterdir()):
        manifest_path = path / "manifest.json"
        topology_path = path / "runtime_topology.topo.json"
        if not manifest_path.exists() or not resolve_json_source_path(topology_path).exists():
            continue
        manifest = read_json_source(manifest_path)
        yield path.name, topology_properties(topology_path), manifest.get("hierarchy_overrides", {})


def projection(override, grouped_ids=()):
    targets = {member: merged for merged, members in override.get("feature_merges", {}).items()
               for member in members}
    splits = override.get("feature_splits", {})
    redirects = override.get("feature_redirects", {})

    def redirect(fid):
        current = fid
        seen = set()
        while current in redirects:
            target = redirects[current]
            if not isinstance(target, str) or not target or target.strip() != target or target == current or target in seen:
                return fid
            seen.add(current)
            current = target
        return current

    def direct(fid):
        target = targets.get(fid, fid)
        return splits.get(target, [target])

    # Match the runtime: explicit current membership is stronger evidence
    # than a retired alias elsewhere at the same geographic level.
    retained = {member for ids in grouped_ids for fid in ids
                if redirect(fid) == fid for member in direct(fid)} if redirects else set()

    def project(ids):
        output = []
        for fid in ids:
            target = redirect(fid)
            output.extend(member for member in direct(target)
                          if target == fid or member not in retained)
        return list(dict.fromkeys(output))
    return project


def projected_parent_groups(hierarchy, override, scope_record=None):
    groups = hierarchy["groups"]
    if override.get("country_codes") and override.get("groups"):
        countries = set(override["country_codes"])
        groups = {key: ids for key, ids in groups.items() if key.split("_")[0] not in countries}
        groups.update(override["groups"])
    project = projection(override, groups.values())
    removals = set((scope_record or {}).get("remove_ids", []))
    result = {key: [fid for fid in project(ids) if fid not in removals]
              for key, ids in groups.items()}
    for key, record in (scope_record or {}).get("groups", {}).items():
        result[key] = list(dict.fromkeys(result.get(key, []) + record["feature_ids"]))
    return result


def load_source_merges(data_dir):
    path = data_dir / "feature-migrations" / "political_feature_merges.v1.json"
    if not path.exists():
        return {}
    return {key: members for plan in read_json_source(path)["plans"] for key, members in plan["groups"].items()}


def source_membership_index(hierarchy, metadata):
    parents = defaultdict(set)
    levels = defaultdict(set)
    for key, ids in hierarchy["groups"].items():
        for fid in ids:
            parents[fid].add(key)
    for country, spec in metadata.get("countries", {}).items():
        for level_id, level in spec.get("levels", {}).items():
            if level.get("alias"):
                continue
            for key, group in level.get("groups", {}).items():
                for fid in group.get("feature_ids", []):
                    levels[fid].add((country, level_id, key))
    return parents, levels


def unanimous_source_membership(fid, index, merges):
    # Require every recorded merge member to agree on its source geography.
    if fid in index:
        return index[fid]
    members = merges.get(fid)
    if not members:
        return set()
    return set.intersection(*(unanimous_source_membership(member, index, merges) for member in members))


def russian_parent_rule(data_dir):
    path = data_dir / "scenario-rules" / "russian_geographic_parents.json"
    return read_json_source(path) if path.exists() else {}


def repair_russian_groups(hierarchy, rule):
    """Rehome confirmed baseline leaves; mixed parcels lack a single federal parent."""
    if not rule:
        return
    affected = set(rule["mixed_baseline_ids"])
    for metadata in rule["groups"].values():
        affected.update(metadata["members"])
    groups = hierarchy["groups"]
    known = {fid for ids in groups.values() for fid in ids}
    for key in list(groups):
        groups[key] = [fid for fid in groups[key] if fid not in affected]
    for key, metadata in rule["groups"].items():
        members = sorted(set(metadata["members"]) & known)
        if members:
            groups[key] = sorted(set(groups.get(key, [])) | set(members))
        hierarchy["labels"][key] = metadata["label"]
        hierarchy.setdefault("labels_zh", {})[key] = metadata["label_zh"]


def explicit_membership(metadata, override, present):
    result = {}
    for code, spec in metadata.get("countries", {}).items():
        for level_id, level in spec.get("levels", {}).items():
            if level_id not in SAFE_EXPLICIT_LEVELS or level.get("alias"):
                continue
            groups = level.get("groups", {})
            project = projection(override, (group.get("feature_ids", []) for group in groups.values()))
            for key, group in groups.items():
                if group.get("feature_ids"):
                    result[(code, level_id, key)] = set(project(group["feature_ids"])) & present
    return result


def add_member(record, key, fid, label="", label_zh=""):
    group = record.setdefault(key, {"feature_ids": []})
    if label:
        group["label"] = label
    if label_zh:
        group["label_zh"] = label_zh
    if fid not in group["feature_ids"]:
        group["feature_ids"].append(fid)


def scope_supplement(hierarchy, metadata, inventory, rule, scope, properties, override, source_merges=None):
    project = projection(override)
    present = set(properties)
    parent_groups = projected_parent_groups(hierarchy, override)
    parent_by_id = defaultdict(set)
    for key, members in parent_groups.items():
        for fid in members:
            if fid in present:
                parent_by_id[fid].add(key)
    explicit = explicit_membership(metadata, override, present)
    explicit_by_id = defaultdict(set)
    for key, members in explicit.items():
        for fid in members:
            explicit_by_id[fid].add(key)
    record = {"remove_ids": [], "groups": {}, "levels": {}, "no_parent_codes": [], "no_parent_feature_ids": []}

    # This redirect changes geographic identity. Its new Macao parcel cannot
    # inherit the obsolete anonymous leaf's Guangdong parent or prefecture.
    if MACAO_ID in present and RETIRED_MACAO_CN_ID not in present:
        record["remove_ids"].extend([RETIRED_MACAO_CN_ID, MACAO_ID])
        record["no_parent_codes"].append("MO")

    def add_parent(key, fid, label="", zh=""):
        add_member(record["groups"], key, fid, label if key not in hierarchy["labels"] else "",
                   zh if key not in hierarchy.get("labels_zh", {}) else "")

    def add_level(country, level, key, fid, label="", zh=""):
        groups = record["levels"].setdefault(country, {}).setdefault(level, {"groups": {}})["groups"]
        old = metadata.get("countries", {}).get(country, {}).get("levels", {}).get(level, {}).get("groups", {}).get(key, {})
        add_member(groups, key, fid, label if not old.get("label") else "",
                   zh if not old.get("label_zh") else "")

    cuba_ids = {f"CU__SPLIT_{suffix}" for _, _, suffixes in CUBA_REGIONS.values() for suffix in suffixes}
    if present & cuba_ids:
        if not cuba_ids <= present:
            raise ValueError(f"Incomplete Cuba province coverage in {scope}")
        for key, (label, zh, suffixes) in CUBA_REGIONS.items():
            for suffix in suffixes:
                add_parent(key, "CU__SPLIT_" + suffix, label, zh)
        record["levels"]["CU"] = {"geographic_region": {
            "label": "Geographic region", "label_zh": "地理大区", "alias": "parent", "groups": {},
        }}

    # Some historical border cuts leave parts of a source parcel on separate
    # sides of a modern administrative boundary. Only move the reviewed leaves
    # that actually exist here, retaining the original parent's other parts.
    for correction in reviewed_projected_parent_groups():
        old, new = correction["from_group"], correction["to_group"]
        for fid in sorted(set(correction["feature_ids"]) & present):
            if parent_by_id[fid] - {old, new}:
                raise ValueError(f"Review changed projected geographic parent for {fid}: {sorted(parent_by_id[fid])}")
            record["remove_ids"].append(fid)
            add_parent(new, fid, correction["label"], correction["label_zh"])

    # The coarse Okinawa source includes the Amami group. Its dedicated
    # parcels belong to Kagoshima, regardless of the scenario economy.
    for suffix in ("AMAMI", "TOKUNOSHIMA", "OKINOERABU"):
        fid = "JPN-3502__SPLIT_" + suffix
        if fid in present:
            record["remove_ids"].append(fid)
            add_parent("JP_Kagoshima", fid, "Kagoshima", "鹿儿岛县")

    # These small outlying islands crossed an administrative boundary when
    # the old archipelagos were grouped by their largest islands.
    for fid, parent in (
        ("ID_ADM1_65028918B10722647473585__SPLIT_KARIMATA", "ID_West_Kalimantan"),
        ("ID_ADM1_65028918B94007491868798__SPLIT_MENUI", "ID_Central_Sulawesi"),
    ):
        if fid in present:
            record["remove_ids"].append(fid)
            add_parent(parent, fid)
    if "PHL-2534__SPLIT_MAPUN" in present:
        record["remove_ids"].append("PHL-2534__SPLIT_MAPUN")
        add_level("PH", "ne_region", "PH_NE_PH-14", "PHL-2534__SPLIT_MAPUN")

    # Preserve the northern parent for Jayapura, Waropen and its offshore
    # islands. Group the remaining regencies under the three 2022 provinces.
    for key, label, zh, suffixes in (
        ("ID_Central_Papua", "Central Papua", "中巴布亚省", ("CENTRAL", "NABIRE")),
        ("ID_Highland_Papua", "Highland Papua", "巴布亚高地省", ("HIGHLANDS",)),
        ("ID_South_Papua", "South Papua", "南巴布亚省", ("SOUTH", "KOMORAN", "YOS_SUDARSO")),
    ):
        for suffix in suffixes:
            fid = "ID_ADM1_65028918B16658067687714__SPLIT_" + suffix
            if fid in present:
                record["remove_ids"].append(fid)
                add_parent(key, fid, label, zh)

    # The same two mixed source parcels are merged differently in TNO.
    # Correct the post-projection child memberships, independently of ownership.
    mixed = set(rule.get("mixed_baseline_ids", [])) | set(rule.get("mixed_scenario_ids", []))
    for fid in sorted(present):
        root, sep, child = fid.partition("__SPLIT_")
        if root not in mixed:
            continue
        record["remove_ids"].append(fid)
        if sep and child.startswith("ALTAI_"):
            key = "RU_Altai_Krai" if child == "ALTAI_KRAI" else "RU_Altai_Republic"
            labels = rule["groups"][key]
            add_parent(key, fid, labels["label"], labels["label_zh"])

    # Arctic recovery in TNO assigns a separate historical owner to an
    # extra piece of a named source parcel. The producer builds the exact
    # __tno1962_N lineage in map_builder/processors/arctic_recovery.py.
    # RCW also retains some merged IDs from the 1936/modern source maps
    # despite lacking those merge declarations in its own manifest.
    source_parents, source_levels = source_membership_index(hierarchy, metadata)
    merges = source_merges or {}
    for fid in sorted(present):
        ancestor = None
        if scope == "tno_1962" and TNO_RECOVERY_SUFFIX.search(fid):
            ancestor = TNO_RECOVERY_SUFFIX.sub("", fid)
        elif scope == "rcw_1919" and not parent_by_id.get(fid):
            candidate = fid.partition("__SPLIT_")[0]
            if candidate in merges and candidate not in mixed:
                ancestor = candidate
        if not ancestor:
            continue
        inherited = unanimous_source_membership(ancestor, source_parents, merges)
        if len(inherited) == 1:
            add_parent(next(iter(inherited)), fid)
        for country, level_id, key in unanimous_source_membership(ancestor, source_levels, merges):
            add_level(country, level_id, key, fid)

    # A first-level source province/emirate that was actually subdivided
    # in a scenario is a meaningful parent for its exact descendants. An
    # unsplit neighbouring province still has no verified higher region.
    coarse_sources = {"ARE": "AE", "BGD": "BD", "MMR": "MM", "OMN": "OM", "YEM": "YE"}
    for source, descendants in override.get("feature_splits", {}).items():
        match = re.fullmatch(r"([A-Z]{3})-\d+", source)
        if not match or match.group(1) not in coarse_sources:
            continue
        children = [fid for fid in descendants if fid in present]
        if len(children) < 2:
            continue
        country = coarse_sources[match.group(1)]
        key = country + "_SOURCE_" + source.replace("-", "_")
        name = properties[children[0]].get("name", "").split(" · ")[0].strip()
        if not name:
            continue
        for fid in children:
            add_parent(key, fid, name)

    # Existing reviewed source-recovery membership also applies to other
    # scenarios once these exact restored IDs are included in their topology.
    covered = set()
    for key, group in metadata.get("blank_base_groups", {}).items():
        for fid in sorted(set(group["feature_ids"]) & present):
            if fid in DIRECT_REGION_RULES and (fid.startswith("ISLAND_") or fid in REMOTE_ISLAND_LEVELS):
                continue
            add_parent(key, fid, group.get("label", ""), group.get("label_zh", ""))
            covered.add(fid)

    source_inventory = dict(inventory)
    for fid in sorted(present & DIRECT_REGION_RULES.keys() - inventory.keys()):
        country = DIRECT_REGION_RULES[fid][1].split("_")[0]
        source_inventory[fid] = {"cntr_code": country}
    for fid, row in sorted(source_inventory.items()):
        if fid not in present or fid in covered:
            continue
        country = row["cntr_code"]
        if fid in DIRECT_REGION_RULES:
            level, key, label, zh, host = DIRECT_REGION_RULES[fid]
            if level == "parent" and (fid.startswith("ISLAND_") or fid in REMOTE_ISLAND_LEVELS):
                record["remove_ids"].append(fid)
            if level == "parent":
                add_parent(key, fid, label, zh)
                if host:
                    for member in project([host]):
                        if member in present:
                            add_parent(key, member, label, zh)
            else:
                add_level(country, level, key, fid, label, zh)
            if fid in REMOTE_ISLAND_LEVELS:
                remote_level, remote_key, remote_label, remote_zh = REMOTE_ISLAND_LEVELS[fid]
                add_level(country, remote_level, remote_key, fid, remote_label, remote_zh)
            continue
        source_rules = SOURCE_REGION_RULES.get(row.get("source_id"), [])
        if source_rules:
            for level, key, label, zh in source_rules:
                if not key.startswith(country + "_"):
                    raise ValueError(f"Cross-country source region: {fid} / {key}")
                if level == "parent":
                    add_parent(key, fid, label, zh)
                else:
                    add_level(country, level, key, fid, label, zh)
            continue
        evidence = row.get("host_evidence", {}).get(scope, {})
        if evidence.get("basis") not in SAFE_HOST_BASES:
            continue
        host = evidence.get("feature_id", "")
        # Prefer the exact evidenced ID, then its projected descendants.
        hosts = set(project([host])) & present
        if host in present:
            hosts.add(host)
        if not hosts:
            continue
        parents = {key for member in hosts for key in parent_by_id[member]
                   if key.startswith(country + "_")}
        if len(parents) == 1 and not parent_by_id.get(fid):
            add_parent(next(iter(parents)), fid)
        # Only add to broad explicit levels supported by the same source
        # admin-1 identity; mixed or missing host evidence stays unresolved.
        levels = defaultdict(set)
        for member in hosts:
            for code, level, key in explicit_by_id[member]:
                if code == country:
                    levels[level].add(key)
        for level, keys in levels.items():
            if len(keys) == 1 and not any(code == country and level_id == level
                                          for code, level_id, _ in explicit_by_id.get(fid, ())):
                add_level(country, level, next(iter(keys)), fid)

        if not parents and not levels and evidence["basis"] == "same_source_admin1":
            sources = row.get("source_admin1_ids", [])
            # A source region may be represented by several scenario children.
            # Include the exact source unit, not a neighbouring country parcel.
            matching = {member for source in sources for member in project([source]) if member in present}
            if len(sources) == 1 and matching:
                source = sources[0]
                key = country + "_SOURCE_" + re.sub(r"[^A-Za-z0-9]+", "_", source).strip("_")
                label = row["name"].split(" · ")[0]
                zh = row.get("name_zh", "").split(" · ")[0]
                for member in sorted(matching | {fid}):
                    add_parent(key, member, label, zh)

    restored_by_country = defaultdict(list)
    for fid, row in inventory.items():
        if fid in present:
            restored_by_country[row["cntr_code"]].append(fid)
    for cc, ids in sorted(restored_by_country.items()):
        if cc == "AQ" and "AQ" in present:
            record["no_parent_codes"].append(cc)
            continue
        has_parent = any(key.startswith(cc + "_") for key in parent_groups) or any(
            key.startswith(cc + "_") for key in record["groups"])
        if not has_parent and cc not in record["levels"] and not metadata.get("countries", {}).get(cc, {}).get("levels"):
            record["no_parent_codes"].append(cc)

    # A new island may form a valid same-ADM1 group with its source mainland
    # while the country's other first-level units still have no reviewed
    # geographic parent. Record this at parcel granularity.
    coarse = {"AE": "ARE", "BD": "BGD", "MM": "MMR", "OM": "OMN", "YE": "YEM"}
    mapped = set(parent_by_id) | set(explicit_by_id)
    for item in record["groups"].values():
        mapped.update(item["feature_ids"])
    for levels in record["levels"].values():
        for level in levels.values():
            for item in level["groups"].values():
                mapped.update(item["feature_ids"])
    for cc, prefix in coarse.items():
        for fid in sorted(present - mapped):
            if fid.startswith(prefix + "-") and "__SPLIT_" not in fid:
                record["no_parent_feature_ids"].append(fid)
    for cc in ("IS", "MT", "VA", "GI"):
        has_source = any(fid == cc or (fid.startswith(cc) and not fid.startswith("ISLAND_"))
                         for fid in present) or (
            cc == "GI" and "BLANK_SOURCE_NE_GIB+00?" in present
        )
        if has_source and not any(
            key.startswith(cc + "_") for key in parent_groups
        ):
            record["no_parent_codes"].append(cc)
    record["remove_ids"] = sorted(set(record["remove_ids"]))
    record["no_parent_codes"] = sorted(set(record["no_parent_codes"]))
    return {key: value for key, value in record.items() if value}


def build_scope_geography_metadata(hierarchy, metadata, data_dir):
    inventory = read_inventory(data_dir)
    rule = russian_parent_rule(data_dir)
    source_merges = load_source_merges(data_dir)
    if not inventory and not rule:
        return {}
    return {scope: supplement for scope, properties, override in scope_inputs(data_dir)
            if (supplement := scope_supplement(hierarchy, metadata, inventory, rule,
                                               scope, properties, override, source_merges))}
