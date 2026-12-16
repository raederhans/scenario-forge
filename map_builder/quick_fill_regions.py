"""Geographic editing groups from the repository's Natural Earth admin-1 snapshot.

Only reviewed regional series with complete, exact source-ID membership qualify.
The labels describe that snapshot, not the administration of a scenario year.
"""
from __future__ import annotations

from pathlib import Path

# Thailand lacks region_cod; Nepal uses it for the leaves themselves.
# In both cases the region string is the shared key. In the Philippines
# PH-13 includes several mainland provinces, so keep the region number.
LABELS = {
    "TH": {
        "Central": ("Central Thailand", "泰国中部"),
        "Eastern": ("Eastern Thailand", "泰国东部"),
        "Northern": ("Northern Thailand", "泰国北部"),
        "Northeastern": ("Northeastern Thailand", "泰国东北部"),
        "Southern": ("Southern Thailand", "泰国南部"),
        "Western": ("Western Thailand", "泰国西部"),
    },
    "NP": {
        "Central": ("Central Nepal", "尼泊尔中部"),
        "East": ("Eastern Nepal", "尼泊尔东部"),
        "West": ("Western Nepal", "尼泊尔西部"),
        "Mid-Western": ("Mid-Western Nepal", "尼泊尔中西部"),
        "Far-Western": ("Far-Western Nepal", "尼泊尔远西部"),
    },
    "LK": {
        "LK-1": ("Western Province", "西部省"),
        "LK-2": ("Central Province", "中央省"),
        "LK-3": ("Southern Province", "南部省"),
        "LK-4": ("Northern Province", "北部省"),
        "LK-5": ("Eastern Province", "东部省"),
        "LK-6": ("North Western Province", "西北省"),
        "LK-7": ("North Central Province", "北中省"),
        "LK-8": ("Uva Province", "乌瓦省"),
        "LK-9": ("Sabaragamuwa Province", "萨伯勒格穆沃省"),
    },
    "PH": {
        "PH-00": ("National Capital Region", "国家首都区"),
        "PH-01": ("Ilocos", "伊罗戈区"),
        "PH-02": ("Cagayan Valley", "卡加延河谷区"),
        "PH-03": ("Central Luzon", "中吕宋区"),
        "PH-40": ("CALABARZON", "卡拉巴松区"),
        "PH-41": ("MIMAROPA", "民马罗巴区"),
        "PH-05": ("Bicol", "比科尔区"),
        "PH-06": ("Western Visayas", "西米沙鄢区"),
        "PH-07": ("Central Visayas", "中米沙鄢区"),
        "PH-08": ("Eastern Visayas", "东米沙鄢区"),
        "PH-09": ("Zamboanga Peninsula", "三宝颜半岛区"),
        "PH-10": ("Northern Mindanao", "北棉兰老区"),
        "PH-11": ("Davao", "达沃区"),
        "PH-12": ("SOCCSKSARGEN", "索科斯克萨尔根区"),
        "PH-13": ("Region XIII", "第十三区"),
        "PH-14": ("Autonomous Region in Muslim Mindanao", "棉兰老穆斯林自治区"),
        "PH-15": ("Cordillera Administrative Region", "科迪勒拉行政区"),
    },
    "AZ": {
        "AZ-01": ("Absheron", "阿布歇隆"),
        "AZ-02": ("Ganja–Gazakh", "占贾－加扎赫"),
        "AZ-03": ("Shaki–Zaqatala", "舍基－扎加塔拉"),
        "AZ-04": ("Lankaran", "连科兰"),
        "AZ-05": ("Guba–Khachmaz", "库巴－哈奇马斯"),
        "AZ-06": ("Aran", "阿兰"),
        "AZ-07": ("Yukhari Garabakh", "上卡拉巴赫"),
        "AZ-08": ("Kalbajar–Lachin", "克尔巴贾尔－拉钦"),
        "AZ-09": ("Daghlig Shirvan", "山地希尔万"),
        "AZ-10": ("Nakhchivan", "纳希切万"),
    },
}


def load_region_keys(data_dir: Path) -> dict:
    import geopandas as gpd

    columns = ["adm1_code", "iso_a2", "region", "region_cod"]
    rows = gpd.read_file(data_dir / "ne_10m_admin_1_states_provinces.shp", columns=columns, ignore_geometry=True)
    keys = {}
    for feature_id, country, region, region_code in rows[columns].itertuples(index=False, name=None):
        if country == "KN" or feature_id in {"UGA-2631", "UGA-5598"}:
            keys[country, feature_id] = region
            continue
        if country not in LABELS:
            continue
        key = region if country in {"TH", "NP"} else region_code
        if key not in LABELS[country] or (country, feature_id) in keys:
            raise ValueError(f"Unknown or ambiguous Natural Earth region for {country} {feature_id}")
        keys[country, feature_id] = key
    return keys


def build_region_levels(by_country: dict, region_keys: dict, merged_members: dict) -> dict:
    countries = {}
    for country, labels in LABELS.items():
        groups = {}
        for row in by_country.get(country, []):
            feature_id = row["id"]
            members = merged_members.get(feature_id, [feature_id])
            regions = {region_keys.get((country, member)) for member in members}
            if len(regions) != 1 or None in regions:
                raise ValueError(f"Missing or cross-region Natural Earth membership: {feature_id}")
            key = regions.pop()
            en, zh = labels[key]
            group_id = f"{country}_NE_{key}"
            group = groups.setdefault(group_id, {"label": en, "label_zh": zh, "feature_ids": []})
            group["feature_ids"].append(feature_id)
        if groups:
            countries[country] = {"default_level": "ne_region", "levels": {"ne_region": {
                "label": "Geographic region (Natural Earth)", "groups": groups,
            }}}
    return countries


def build_blank_region_groups(region_keys: dict, groups: dict) -> dict:
    """Only the ownerless blank map restores these source geometries."""
    additions = {}
    for island, label_zh, count in (("Saint Kitts", "圣基茨岛", 9), ("Nevis", "尼维斯岛", 5)):
        ids = sorted(f"BLANK_SOURCE_NE_{fid}" for (country, fid), region in region_keys.items()
                     if country == "KN" and region == island)
        if len(ids) != count:
            raise ValueError(f"Review restored island membership for {island}")
        additions["KN_" + island.replace(" ", "_")] = {
            "label": island, "label_zh": label_zh, "feature_ids": ids,
        }

    central = ["UGA-2631", "UGA-5598"]  # Kalangala and Buvuma
    if any(region_keys.get(("UG", fid)) != "Central" for fid in central):
        raise ValueError("Review restored Central Region districts in Uganda")
    additions["UG_Central_Region"] = {
        "label_zh": "中部区", "feature_ids": [f"BLANK_SOURCE_NE_{fid}" for fid in central],
    }

    # geoBoundaries shapeIDs for Morigaon and Udupi. The same largest-overlap
    # rule as build_india_groups places >98% of each in the indicated state.
    additions["IN_Assam"] = {"feature_ids": ["IN_ADM2_76128533B17968019348564"]}
    additions["IN_Karnataka"] = {"feature_ids": ["IN_ADM2_76128533B4839184447445"]}
    for key, record in additions.items():
        if "label" not in record and not groups.get(key):
            raise ValueError(f"Missing parent for restored blank parcels: {key}")
    return additions
