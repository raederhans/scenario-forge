"""Larger statistical areas built from the map's existing parent group IDs.

The names here identify stable groups, including the original ASCII keys for
Japanese and Brazilian names. See docs/parcel-regions.zh-CN.md for sources.
"""
from collections import Counter


US_DIVISIONS = (
    ("New England", "新英格兰", "Connecticut Maine Massachusetts New_Hampshire Rhode_Island Vermont"),
    ("Middle Atlantic", "中大西洋", "New_Jersey New_York Pennsylvania"),
    ("East North Central", "东北中部", "Illinois Indiana Michigan Ohio Wisconsin"),
    ("West North Central", "西北中部", "Iowa Kansas Minnesota Missouri Nebraska North_Dakota South_Dakota"),
    ("South Atlantic", "南大西洋", "Delaware District_of_Columbia Florida Georgia Maryland North_Carolina South_Carolina Virginia West_Virginia"),
    ("East South Central", "东南中部", "Alabama Kentucky Mississippi Tennessee"),
    ("West South Central", "西南中部", "Arkansas Louisiana Oklahoma Texas"),
    ("Mountain", "山地", "Arizona Colorado Idaho Montana Nevada New_Mexico Utah Wyoming"),
    ("Pacific", "太平洋", "Alaska California Hawaii Oregon Washington"),
)


def _us_region(first, last):
    return " ".join(item[2] for item in US_DIVISIONS[first - 1:last])


LEVELS = (
    ("US", "census_division", "Census division", "人口普查分区", US_DIVISIONS),
    ("US", "census_region", "Census region", "人口普查大区", (
        ("Northeast", "东北部", _us_region(1, 2)),
        ("Midwest", "中西部", _us_region(3, 4)),
        ("South", "南部", _us_region(5, 7)),
        ("West", "西部", _us_region(8, 9)),
    )),
    ("CA", "sgc_region", "Geographical region (SGC 2021)", "地理分区（2021）", (
        ("Atlantic", "大西洋地区", "Newfoundland_and_Labrador Prince_Edward_Island Nova_Scotia New_Brunswick"),
        ("Quebec", "魁北克", "Quebec"),
        ("Ontario", "安大略", "Ontario"),
        ("Prairies", "草原地区", "Manitoba Saskatchewan Alberta"),
        ("British Columbia", "不列颠哥伦比亚", "British_Columbia"),
        ("Territories", "北部地区", "Yukon Northwest_Territories Nunavut"),
    )),
    ("JP", "geographic_region", "Geographic region", "地方", (
        ("Hokkaido", "北海道", "Hokkaid"),
        ("Tohoku", "东北地方", "Aomori Akita Iwate Yamagata Miyagi Fukushima"),
        ("Kanto", "关东地方", "Tokyo Ibaraki Kanagawa Gunma Saitama Chiba Tochigi"),
        ("Chubu", "中部地方", "Niigata Toyama Ishikawa Fukui Yamanashi Nagano Gifu Shizuoka Aichi"),
        ("Kinki", "近畿地方", "Mie Shiga Ky_to saka Hy_go Nara Wakayama"),
        ("Chugoku", "中国地方", "Hiroshima Okayama Yamaguchi Tottori Shimane"),
        ("Shikoku", "四国地方", "Tokushima Ehime Kagawa K_chi"),
        ("Kyushu / Okinawa", "九州及冲绳", "Fukuoka Saga Nagasaki Kumamoto ita Miyazaki Kagoshima Okinawa"),
    )),
    ("BR", "major_region", "Major region (IBGE)", "地理大区（IBGE）", (
        ("North", "北部", "Rond_nia Acre Amazonas Roraima Par Amap Tocantins"),
        ("Northeast", "东北部", "Maranh_o Piau Cear Rio_Grande_do_Norte Para_ba Pernambuco Alagoas Sergipe Bahia"),
        ("Southeast", "东南部", "Minas_Gerais Esp_rito_Santo Rio_de_Janeiro S_o_Paulo"),
        ("South", "南部", "Paran Santa_Catarina Rio_Grande_do_Sul"),
        ("Central-West", "中西部", "Mato_Grosso_do_Sul Mato_Grosso Goi_s Federal"),
    )),
)


def add_macroregions(countries, parents):
    for country, level, label, label_zh, definitions in LEVELS:
        if country not in countries:
            continue
        groups = {}
        for name, zh, names in definitions:
            key = f"{country}_{level}_" + name.replace(" / ", "_").replace(" ", "_")
            groups[key] = {
                "label": name, "label_zh": zh,
                "parent_groups": [f"{country}_{part}" for part in names.split()],
            }
        expected = {key for key in parents if key.startswith(country + "_")}
        members = Counter(key for area in groups.values() for key in area["parent_groups"])
        if members != Counter(expected) or any(not parents[key] for key in expected):
            raise ValueError(f"Review inconsistent {country} parent groups in {level}")
        countries[country]["levels"][level] = {
            "label": label, "label_zh": label_zh, "groups": groups,
        }
