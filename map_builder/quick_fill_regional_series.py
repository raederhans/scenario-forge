"""Dated geographic crosswalks for the published admin-1 snapshot.

The numbers are Natural Earth adm1_code suffixes, not ISO codes. See
docs/parcel-regions.zh-CN.md and docs/parcel-additional-regions.zh-CN.md
for the primary tables and boundary vintages.
"""
from collections import Counter

# ID prefix, English and Chinese scope, region name pairs and source IDs.
SERIES = {
    "DZ": ("DZA", "2019 MICS planning area", "2019 年 MICS 规划区", (
        ("North Central", "北部中区", (2195, 2209, 2196, 2198, 2210, 2213, 2197, 2208, 2200, 2199)),
        ("Northeast", "东北部", (2163, 2217, 2166, 2165, 2220, 2222, 2164, 2218)),
        ("Northwest", "西北部", (2145, 2147, 2202, 2144, 2203, 2146, 2201)),
        ("Central High Plateaus", "中部高原", (2212, 2193, 2214)),
        ("Eastern High Plateaus", "东部高原", (2215, 2216, 2219, 2207, 2221, 2223)),
        ("Western High Plateaus", "西部高原", (2205, 2204, 2206, 2149, 2190)),
        ("Southwest", "西南部", (2148, 2150, 2143)),
        ("Southeast", "东南部", (2192, 2211, 2191, 2194)),
        ("Deep South", "极南部", (2189, 2188)),
    )),
    "EG": ("EGY", "2000 DHS region", "2000 年人口健康调查区", (
        ("Urban governorates", "城市省", (1533, 1543, 1538, 1536)),
        ("Lower Egypt", "下埃及", (1539, 1537, 1535, 1534, 1547, 1530, 1532, 1541, 1531)),
        ("Upper Egypt", "上埃及", (1544, 1546, 1542, 1545, 1549, 1552, 1551, 1548)),
        ("Frontier governorates", "边境省", (1550, 1540, 1558, 1557, 1556)),
    )),
    "TN": ("TUN", "2021 regional accounts area", "2021 年地区核算区", (
        ("Greater Tunis", "大突尼斯", (108, 104, 102)),
        ("Northeast", "东北部", (107, 105, 120)),
        ("Northwest", "西北部", (103, 106, 109, 115)),
        ("East Central", "中东部", (119, 117, 116, 114)),
        ("West Central", "中西部", (118, 110, 113)),
        ("Southeast", "东南部", (111, 96, 98)),
        ("Southwest", "西南部", (112, 101, 97)),
    )),
    "BT": ("BTN", "2025 migration study region", "2025 年迁移调查区", (
        ("Eastern", "东部", (2483, 2490, 2491, 2492, 2493, 2484)),
        ("Central Eastern", "中东部", (2480, 2482, 2486, 2485)),
        ("Central Western", "中西部", (2434, 2437, 2440, 2481, 2487)),
        ("Western", "西部", (2433, 2435, 2436, 2438, 2439)),
    )),
    "IQ": ("IRQ", "2017 World Bank study area", "2017 年世界银行研究分区", (
        ("Kurdistan", "库尔德斯坦", (3046, 3050, 3242)),
        ("North", "北部", (3051, 3049, 3052)),
        ("Baghdad", "巴格达", (3063,)),
        ("Central", "中部", (3471, 3243, 3061, 3062, 3227, 3472)),
        ("South", "南部", (3224, 3225, 3223, 3226, 3222)),
    )),
    "JO": ("JOR", "2007 JPFHS region", "2007 年人口与家庭健康调查区", (
        ("North", "北部", (854, 856, 855, 850)),
        ("Central", "中部", (851, 860, 857, 858)),
        ("South", "南部", (859, 852, 853, 849)),
    )),
    "VN": ("VNM", "2023 socioeconomic planning region", "2023 年经济社会规划区", (
        ("Northern Midlands and Mountains", "北部丘陵和山区", (512, 511, 454, 470, 469, 452, 451, 457, 5483, 458, 453, 455, 450, 459)),
        ("Red River Delta", "红河三角洲", (462, 4600, 460, 461, 464, 463, 471, 468, 467, 466, 429)),
        ("North Central and Central Coast", "北中部和中部沿海", (456, 475, 474, 476, 489, 490, 491, 487, 488, 485, 482, 479, 481, 496)),
        ("Central Highlands", "西原", (486, 478, 477, 4835, 480)),
        ("Southeast", "东南部", (501, 497, 495, 483, 484, 444)),
        ("Mekong Delta", "湄公河三角洲", (499, 503, 4834, 504, 509, 510, 498, 500, 502, 505, 508, 506, 507)),
    )),
    "AF": ("AFG", "2016–17 ALCS statistical region", "2016–17 年生活状况调查统计区", (
        ("Central", "中部", (1767, 1768, 1771, 1769, 1772, 1774)),
        ("South", "南部", (1757, 1758, 1759, 3413)),
        ("East", "东部", (1762, 1770, 1764, 1761)),
        ("Northeast", "东北部", (1760, 1766, 1763, 1765)),
        ("North", "北部", (1744, 1745, 1746, 1773, 1748)),
        ("West", "西部", (1741, 1749, 1742)),
        ("Southwest", "西南部", (1750, 1754, 1751, 1752, 1755)),
        ("West Central", "中西部", (1743, 1753, 1747)),
    )),
    "KR": ("KOR", "2024 Bank of Korea economic region", "2024 年韩国银行经济分区", (
        ("Capital", "首都圈", (2497, 2495, 2498)),
        ("Southeast", "东南圈", (2507, 2508, 2505)),
        ("Chungcheong", "忠清圈", (2503, 5129, 2494, 2502)),
        ("Honam", "湖南圈", (2500, 2499, 2506)),
        ("Daegyeong", "大邱庆北圈", (2504, 2509)),
        ("Gangwon", "江原圈", (2496,)),
        ("Jeju", "济州圈", (2510,)),
    )),
    "LA": ("LAO", "2023 Yearbook statistical region", "2023 年鉴统计区", (
        ("North", "北部", (3291, 3272, 3290, 3271, 3289, 3288, 3278)),
        ("Central", "中部", (3283, 3286, 3284, 3292, 3293, 3282)),
        ("South", "南部", (3281, 3295, 3280, 3294)),
    )),
    "MN": ("MNG", "2024 development planning region", "2024 年发展规划区", (
        ("Western", "西部", (3208, 3319, 3318, 3322, 3320)),
        ("Khangai", "杭爱", (3316, 3317, 3327)),
        ("Northern", "北部", (3323, 3324, 3321)),
        ("Central", "中部", (3328, 3326, 3329)),
        ("Eastern", "东部", (3332, 3333, 3315)),
        ("Gobi", "戈壁", (3330, 3297, 3325, 3298)),
        ("Ulaanbaatar", "乌兰巴托", (3331,)),
    )),
    "KH": ("KHM", "2013 agricultural census geographic zone", "2013 年农业普查自然地理区", (
        ("Tonle Sap Lake", "洞里萨湖区", (1777, 1778, 1783, 1781, 1782, 1788, 1785, 1780)),
        ("Plains", "平原区", (1784, 1786, 1789, 1790, 1801, 1802)),
        ("Plateau and Mountainous", "高原和山区", (1787, 1791, 1795, 1794, 1793, 1792)),
        ("Coastal", "沿海区", (1797, 1779, 1800, 1798)),
    )),
}


def build_regional_series(by_country: dict) -> dict:
    result = {}
    for country, (prefix, label, label_zh, zones) in SERIES.items():
        rows = by_country.get(country)
        if not rows:
            continue
        groups = {}
        for name, name_zh, suffixes in zones:
            key = f"{country}_region_{name.replace(' ', '_')}"
            groups[key] = {
                "label": f"{name} · {label}", "label_zh": f"{name_zh} · {label_zh}",
                "feature_ids": [f"{prefix}-{suffix}" for suffix in suffixes],
            }
        published = Counter(row["id"] for row in rows)
        mapped = Counter(fid for group in groups.values() for fid in group["feature_ids"])
        if len(groups) != len(zones) or mapped != published or any(n != 1 for n in mapped.values()):
            raise ValueError(f"Review missing, duplicate or obsolete {country} regional memberships")
        result[country] = {"default_level": "regional_series", "levels": {"regional_series": {
            "label": label, "label_zh": label_zh, "groups": groups,
        }}}
    return result
