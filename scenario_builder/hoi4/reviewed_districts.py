"""Reviewed parcel-to-district crosswalks shared by the two HOI4 bookmarks.

Resolve against the *final* owner and the stable parent of a river/lake split.
Only reviewed assignments supersede the strategic-anchor approximation. Each
district is materialized separately for every owner, including occupied areas.
"""
from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path

from map_builder.quick_fill_hierarchy import load_feature_merge_members, resolve_fr_department


def invert(groups):
    result = {}
    for key, members in groups.items():
        for member in members:
            if member in result:
                raise ValueError(f"Duplicate district lookup key: {member}")
            result[member] = key
    return result


# A numeric key denotes a game state. Historical subdivisions below that level
# have their own namespace and never acquire a strategic bucket by proximity.
LABELS = {
    1: ("Corsica", "科西嘉"), 4: ("Lower Austria", "下奥地利"),
    14: ("Brittany", "布列塔尼"), 15: ("Normandy", "诺曼底"),
    16: ("Île-de-France", "法兰西岛"), 17: ("Franche-Comté", "弗朗什-孔泰"),
    18: ("Champagne", "香槟"), 19: ("Aquitaine", "阿基坦"),
    20: ("Rhône", "罗讷"), 21: ("Bouches-du-Rhône", "罗讷河口"),
    22: ("Languedoc", "朗格多克"), 23: ("Poitou", "普瓦图"),
    24: ("Centre", "中央大区"), 25: ("Limousin", "利穆赞"),
    26: ("Auvergne", "奥弗涅"), 27: ("Bourgogne", "勃艮第"),
    28: ("Alsace-Lorraine", "阿尔萨斯-洛林"), 29: ("Nord-Pas-de-Calais", "北部-加来海峡"),
    30: ("Loire", "卢瓦尔"), 31: ("Midi-Pyrénées", "南部-比利牛斯"),
    32: ("Alpes", "阿尔卑斯"), 33: ("Centre-Sud", "中南大区"),
    52: ("Oberbayern", "上巴伐利亚"), 53: ("Niederbayern", "下巴伐利亚"),
    54: ("Franken", "弗兰肯"), 63: ("Hinterpommern", "后波美拉尼亚"),
    67: ("Oberschlesien", "上西里西亚"), 152: ("Upper Austria", "上奥地利"),
    153: ("Tyrol", "蒂罗尔"), 276: ("Southern Ontario", "南安大略"),
    282: ("Kantō", "关东"), 283: ("Gansu", "甘肃"),
    459: ("Algiers", "阿尔及尔"), 460: ("Constantine", "君士坦丁"),
    464: ("Nova Scotia", "新斯科舍"), 465: ("New Brunswick", "新不伦瑞克"),
    466: ("Nord-du-Québec", "北魁北克"), 467: ("Manitoba", "曼尼托巴"),
    468: ("St. Lawrence", "圣劳伦斯"), 469: ("Saskatchewan", "萨斯喀彻温"),
    470: ("Alberta", "阿尔伯塔"), 473: ("British Columbia", "不列颠哥伦比亚"),
    513: ("Tlemcen", "特莱姆森"), 529: ("San’yō", "山阳"),
    534: ("Kōshin’etsu", "甲信越"), 535: ("Hokuriku", "北陆"),
    591: ("Hainan", "海南"), 592: ("Guangzhou", "广州"), 593: ("Guangdong", "广东"),
    594: ("Nanning", "南宁"), 595: ("Fujian", "福建"), 596: ("Zhejiang", "浙江"),
    597: ("Shandong", "山东"), 598: ("Jiangsu", "江苏"), 599: ("Guangxi", "广西"),
    600: ("Jiangxi", "江西"), 602: ("Hunan", "湖南"), 603: ("Guizhou", "贵州"),
    605: ("Sichuan", "四川"), 606: ("Anhui", "安徽"), 607: ("Henan", "河南"),
    608: ("Beiping", "北平"), 609: ("East Hebei", "冀东"),
    612: ("Xilingol", "锡林郭勒"), 613: ("Shanghai", "上海"), 614: ("Hebei", "河北"),
    615: ("Shanxi", "山西"), 620: ("Hubei", "湖北"), 621: ("Suiyuan", "绥远"),
    682: ("Northern Ontario", "北安大略"), 735: ("Savoy", "萨伏依"),
    740: ("Vancouver Island", "温哥华岛"), 743: ("Qingdao", "青岛"),
    744: ("Xi’an", "西安"), 746: ("Ordos", "鄂尔多斯"), 748: ("Zunyi", "遵义"),
    749: ("Huangshan", "黄山"), 750: ("Changde", "常德"),
    763: ("Königsberg", "柯尼斯堡"), 785: ("Picardy", "皮卡第"),
    806: ("Pyrénées-Atlantiques", "比利牛斯-大西洋"), 851: ("Var", "瓦尔"),
    863: ("Mauricie", "莫里西"), 975: ("Burgenland", "布尔根兰"),
    976: ("Styria-Carinthia", "施泰尔马克-克恩滕"), 978: ("Baden", "巴登"),
    1020: ("San’in", "山阴"), 1032: ("Yan’an", "延安"), 1033: ("Nanlu", "南路"),
    1034: ("Suzhou", "苏州"), 1035: ("Nanjing", "南京"), 1036: ("Wuhan", "武汉"),
    1037: ("Chongqing", "重庆"), 1038: ("Jinan", "济南"), 1039: ("South Chahar", "察南"),
    1041: ("Chengdu", "成都"), 1045: ("Guyuan", "固原"),
    "ca_pei": ("Prince Edward Island", "爱德华王子岛"),
}

US_STATES = {
    261: ("Ohio", "俄亥俄"), 357: ("New England", "新英格兰"),
    358: ("New York", "纽约"), 359: ("New Jersey", "新泽西"),
    360: ("Pennsylvania", "宾夕法尼亚"), 361: ("Maryland", "马里兰"),
    362: ("Virginia", "弗吉尼亚"), 363: ("North Carolina", "北卡罗来纳"),
    364: ("South Carolina", "南卡罗来纳"), 365: ("Georgia", "佐治亚"),
    366: ("Florida", "佛罗里达"), 367: ("Alabama", "阿拉巴马"),
    368: ("Tennessee", "田纳西"), 369: ("Kentucky", "肯塔基"),
    370: ("Mississippi", "密西西比"), 371: ("Louisiana", "路易斯安那"),
    372: ("Arkansas", "阿肯色"), 373: ("Missouri", "密苏里"),
    374: ("Oklahoma", "俄克拉荷马"), 375: ("Texas", "德克萨斯"),
    376: ("New Mexico", "新墨西哥"), 377: ("Arizona", "亚利桑那"),
    378: ("California", "加利福尼亚"), 379: ("Nevada", "内华达"),
    380: ("Utah", "犹他"), 381: ("Wyoming", "怀俄明"),
    382: ("Colorado", "科罗拉多"), 383: ("Kansas", "堪萨斯"),
    384: ("Nebraska", "内布拉斯加"), 385: ("Oregon", "俄勒冈"),
    386: ("Washington", "华盛顿"), 387: ("Idaho", "爱达荷"),
    388: ("Montana", "蒙大拿"), 389: ("North Dakota", "北达科他"),
    390: ("South Dakota", "南达科他"), 391: ("Minnesota", "明尼苏达"),
    392: ("Iowa", "艾奥瓦"), 393: ("Michigan", "密歇根"),
    394: ("Wisconsin", "威斯康星"), 395: ("Illinois", "伊利诺伊"),
    396: ("Indiana", "印第安纳"), 816: ("West Virginia", "西弗吉尼亚"),
}
LABELS.update(US_STATES)
US_LOOKUP = {en: state for state, (en, _) in US_STATES.items() if state != 357}
US_LOOKUP.update(dict.fromkeys(
    ("Connecticut", "Maine", "Massachusetts", "New Hampshire", "Rhode Island", "Vermont"), 357))
US_LOOKUP.update({"Delaware": 361, "District of Columbia": 361})

CANADA = {
    "Nova Scotia": 464, "New Brunswick": 465, "Prince Edward Island": "ca_pei",
    "Manitoba": 467, "Saskatchewan": 469, "Alberta": 470,
    "Ontario": 276, "Quebec": 468, "British Columbia": 473,
}
CANADA_PARTS = invert({
    466: ["CA_FED_24001", "CA_FED_24021"],
    682: [f"CA_FED_{n}" for n in (35044, 35045, 35073, 35091, 35103, 35104, 35107, 35108)],
    740: ["CA_FED_59010", "CA_FED_59012", "CA_FED_59021", "CA_FED_59029", "CA_FED_59042", "CA_MRG_02a592f4a083"],
    863: [f"CA_FED_{n}" for n in (24018, 24030, 24033, 24070, 24075)],
})

# Département codes also resolve merged arrondissements via the published
# feature-merge ledger. Nancy, Annecy, Nice and Bayonne follow bookmark VPs.
FRANCE = invert({state: codes.split() for state, codes in {
    1: "2A 2B", 14: "22 29 35 56", 15: "14 27 50 61 76", 16: "75 77 78 91 92 93 94 95",
    17: "25 39 54 70 88 90", 18: "08 10 51 52 55", 19: "24 33 40 47",
    20: "01 07 42 69", 21: "13 84", 22: "11 30 34 48 66", 23: "16 17 79 86",
    24: "28 37 41 45 72", 25: "19 23 87", 26: "03 15 43 63", 27: "21 58 71 89",
    28: "57 67 68", 29: "59 62", 30: "44 49 53 85", 31: "09 12 31 32 46 65 81 82",
    32: "04 05 26 38", 33: "18 36", 735: "06 73 74", 785: "02 60 80", 806: "64", 851: "83",
}.items()})
ALGERIA = invert({state: [f"DZA-{n}" for n in members] for state, members in {
    459: (2144, 2145, 2195, 2196, 2197, 2198, 2200, 2202, 2203, 2209, 2210, 2213),
    460: (2163, 2164, 2165, 2166, 2207, 2208, 2215, 2217, 2218, 2220, 2221, 2222),
    513: (2146, 2147, 2199, 2201, 2204, 2205, 2206, 2214, 2216, 2219, 2223),
}.items()})

AUSTRIA = {"AT11": 975, "AT12": 4, "AT13": 4, "AT21": 976, "AT22": 976,
           "AT31": 152, "AT32": 152, "AT33": 153, "AT34": 153}
BAVARIA = {"DE21": 52, "DE22": 53, "DE23": 53, "DE24": 54, "DE25": 54, "DE26": 54, "DE27": 52}
EASTERN_GERMANY = invert({
    63: ("PL_MRG_727dd6268093", "PL_POW_2201", "PL_POW_2203", "PL_POW_2212", "PL_POW_2263", "PL_POW_3031"),
    67: ("PL_POW_1602", "PL_POW_2405", "PL_POW_2411", "PL_POW_2462", "PL_POW_2466", "PL_POW_2478"),
})
JAPAN = {"JPN-1822": 529, "JPN-1824": 1020, "JPN-1846": 534,
         "JPN-1848": 535, "JPN-1861": 534, "JPN-3503": 282}

# The parent political tags are scenario-specific. Keep the Kinmen parcel
# separate: it lies outside the five prefectures and three agencies of Taiwan.
SUBDIVISIONS = {
    "TAI": {
        "tw_taihoku": ("Taihoku Prefecture", "台北州", "TWN-1163 TWN-1164 TWN-1166 TWN-1167"),
        "tw_shinchiku": ("Shinchiku Prefecture", "新竹州", "TWN-1161 TWN-1162 TWN-1165 TWN-1168"),
        "tw_taichu": ("Taichū Prefecture", "台中州", "TWN-1169 TWN-1173 TWN-1174"),
        "tw_tainan": ("Tainan Prefecture", "台南州", "TWN-1160 TWN-1170 TWN-1171 TWN-1176"),
        "tw_takao": ("Takao Prefecture", "高雄州", "TWN-1156 TWN-1158"),
        "tw_hoko": ("Hōko Agency", "澎湖厅", "TWN-3414"),
        "tw_karenko": ("Karenkō Agency", "花莲港厅", "TWN-1172"),
        "tw_taito": ("Taitō Agency", "台东厅", "TWN-1177"),
        "tw_kinmen": ("Kinmen", "金门", "TWN-3415"),
    },
    "KOR": {
        "kr_gyeonggi": ("Gyeonggi", "京畿道", "KOR-2495 KOR-2497 KOR-2498"),
        "kr_gangwon": ("Gangwon", "江原道", "KOR-2496 PRK-3308"),
        "kr_chungbuk": ("North Chungcheong", "忠清北道", "KOR-2494"),
        "kr_chungnam": ("South Chungcheong", "忠清南道", "KOR-2502 KOR-2503 KOR-5129"),
        "kr_jeonbuk": ("North Jeolla", "全罗北道", "KOR-2499"),
        "kr_jeonnam": ("South Jeolla", "全罗南道", "KOR-2500 KOR-2506 KOR-2510"),
        "kr_gyeongbuk": ("North Gyeongsang", "庆尚北道", "KOR-2504 KOR-2509"),
        "kr_gyeongnam": ("South Gyeongsang", "庆尚南道", "KOR-2505 KOR-2507 KOR-2508"),
        "kr_hwanghae": ("Hwanghae", "黄海道", "PRK-3303 PRK-3304"),
        "kr_pyeongbuk": ("North Pyongan", "平安北道", "PRK-3310 PRK-3312"),
        "kr_pyeongnam": ("South Pyongan", "平安南道", "PRK-3305 PRK-3313"),
        "kr_hambuk": ("North Hamgyong", "咸镜北道", "PRK-3307 PRK-5495"),
        "kr_hamnam": ("South Hamgyong", "咸镜南道", "PRK-3311 PRK-3314"),
    },
    "VIN": {
        "vn_tonkin": ("Tonkin", "东京（北圻）",
                      "VNM-429 VNM-450 VNM-451 VNM-452 VNM-453 VNM-454 VNM-455 VNM-457 VNM-458 VNM-459 "
                      "VNM-460 VNM-4600 VNM-461 VNM-462 VNM-463 VNM-464 VNM-466 VNM-467 VNM-468 VNM-469 "
                      "VNM-470 VNM-471 VNM-511 VNM-512 VNM-5483"),
        "vn_annam": ("Annam", "安南（中圻）",
                     "VNM-456 VNM-474 VNM-475 VNM-476 VNM-477 VNM-478 VNM-479 VNM-480 VNM-481 VNM-482 "
                     "VNM-4835 VNM-485 VNM-486 VNM-487 VNM-488 VNM-489 VNM-490 VNM-491 VNM-496"),
        "vn_cochinchina": ("Cochinchina", "交趾支那（南圻）",
                           "VNM-444 VNM-483 VNM-4834 VNM-484 VNM-495 VNM-497 VNM-498 VNM-499 VNM-500 "
                           "VNM-501 VNM-502 VNM-503 VNM-504 VNM-505 VNM-506 VNM-507 VNM-508 VNM-509 VNM-510"),
    },
}

# Soviet state numbers follow the scenario's victory points, including the
# Donbas and the Urals (Stalino and Sverdlovsk both have distant namesakes).
SOVIET_PARENT = {
    "UKR": {"UA_Donetsk": 227, "UA_Luhansk": 228, "UA_Khmelnytskyi": 199,
            "UA_Chernihiv": 193, "UA_Sumy": 225, "UA_Kharkiv": 221, "UA_Zhytomyr": 201,
            "UA_Kyiv": 202, "UA_Poltava": 259},
    "SOV": {"RU_Khanty_Mansi_Autonomous_Okrug": 580, "RU_Samara": 251, "RU_Stavropol_Krai": 235, "RU_Sverdlovsk": 653, "RU_Ulyanovsk": 250},
}
SOVIET_PARCELS = invert({
    218: ["RU_RAY_50074027B" + n for n in (
        "33024478162838", "33448065960180", "34419784992527", "36318854676634", "40672414055189",
        "54706574675580", "74235850605725", "86355118616383", "88311001056531", "96632027100715",
        "98786634162425", "99437248655047")],
    235: ["RU_MRG_" + n for n in ("551eb13ac0b0", "88df92bd6ae6", "9e4203eedd50", "a47028982d36",
                                    "c95553bedc56", "d79a5c8b8671")],
    250: ["RU_MRG_" + n for n in ("0d8fd8e60da3", "1cab462b85a7", "384b6ae65f4e", "5a4cd4b44b6d")],
    653: ["RU_MRG_" + n for n in ("092626482afc", "0a979d718e91", "2ba0ef54920c", "7a7536733086",
                                    "a27d346b2a79", "a78f8c3b44c8", "e0018e0b7dbf", "efde66add412")],
})
LABELS.update({
    193: ("Chernigov", "切尔尼戈夫"), 199: ("Proskurov", "普罗斯库罗夫"),
    201: ("Zhitomir", "日托米尔"), 202: ("Kiev", "基辅"), 218: ("Rostov", "罗斯托夫"),
    221: ("Kharkov", "哈尔科夫"), 225: ("Sumy", "苏梅"), 227: ("Stalino", "斯大林诺"),
    228: ("Voroshilovgrad", "伏罗希洛夫格勒"), 235: ("Voroshilovsk", "伏罗希洛夫斯克"),
    250: ("Ulyanovsk", "乌里扬诺夫斯克"), 251: ("Kuybyshev", "古比雪夫"),
    259: ("Poltava", "波尔塔瓦"), 321: ("Goa", "果阿"), 405: ("Tashkent", "塔什干"),
    443: ("Sind", "信德"), 653: ("Sverdlovsk", "斯维尔德洛夫斯克"),
    732: ("Pamir", "帕米尔"), 742: ("Stalinabad", "斯大林纳巴德"),
    830: ("Bukhara", "布哈拉"), 831: ("Khiva", "希瓦"),
})

# Use local regions when a single game state covers the whole selectable tag.
SUBDIVISIONS.update({
    "KYR": {
        "kg_frunze": ("Frunze and Chu Valley", "伏龙芝与楚河谷地", "KGZ-1115 KGZ-1116 KGZ-1121"),
        "kg_tian_shan": ("Issyk-Kul and Naryn", "伊塞克湖与纳伦", "KGZ-1117 KGZ-1118"),
        "kg_fergana": ("Fergana Valley", "费尔干纳谷地", "KGZ-1119 KGZ-1120 KGZ-1122"),
    },
    "TAJ": {
        732: (*LABELS[732], "TJK-366"), 742: (*LABELS[742], "TJK-367 TJK-368 TJK-5491"),
        "tj_leninabad": ("Leninabad", "列宁纳巴德", "TJK-369"),
    },
    "UZB": {
        405: (*LABELS[405], "UZB-363 UZB-364 UZB-365 UZB-370 UZB-371 UZB-372 UZB-4828"),
        830: (*LABELS[830], "UZB-354 UZB-358 UZB-361 UZB-362"),
        831: (*LABELS[831], "UZB-355"),
        585: ("Kyzylkum", "克孜勒库姆", "UZB-357"),
    },
    "HYD": {
        "hyd_telangana": ("Telangana", "特伦甘纳",
                          "IN_ADM2_76128533B34824326075805 IN_ADM2_76128533B84676164211579 "
                          "IN_MRG_0de8d89a2f89__SPLIT_REST IN_MRG_5efd18a5a879 IN_MRG_754bc8685c80 "
                          "IN_MRG_af11073db84a IN_MRG_ed11798c23bd"),
        "hyd_marathwada": ("Marathwada", "马拉塔瓦达",
                           "IN_ADM2_76128533B39329594544563 IN_ADM2_76128533B63783580004876 "
                           "IN_MRG_16da719e5c4e__SPLIT_PARBHANI IN_MRG_58d0077e7cf9__SPLIT_JALNA IN_MRG_ffed35f9503d"),
        "hyd_karnatak": ("Hyderabad-Karnatak", "海德拉巴卡纳塔克",
                         "IN_ADM2_76128533B1083016608278 IN_ADM2_76128533B9794868259401 IN_MRG_5e70f0363dee__SPLIT_RAICHUR"),
    },
    "GOA": {
        321: (*LABELS[321], "IN_ADM2_76128533B1711704044407 IN_ADM2_76128533B63117839967753"),
        "goa_damao": ("Damão and Nagar Haveli", "达曼与纳加尔哈维利",
                      "IN_ADM2_76128533B15180319517641 IN_ADM2_76128533B43252171579976"),
        "goa_diu": ("Diu", "第乌", "IN_ADM2_76128533B56857410767766"),
    },
    "IWA": {
        "iwa_nawanagar": ("Nawanagar", "纳瓦纳加尔", "IN_ADM2_76128533B35205406647638 IN_ADM2_76128533B74381554567803"),
        "iwa_kathiawar": ("Central and Southern Kathiawar", "卡提阿瓦半岛中南部",
                          "IN_ADM2_76128533B74992405432705 IN_ADM2_76128533B93450974047240 IN_MRG_dfe0e83efbc8"),
    },
    "IRA": {
        "ira_marwar": ("Marwar and Jaisalmer", "马尔瓦尔与杰伊瑟尔梅尔",
                       "IN_ADM2_76128533B14849085202492 IN_ADM2_76128533B75922461866405__SPLIT_PLAYA_RANN_OF_KUTCH "
                       "IN_ADM2_76128533B75922461866405__SPLIT_REST IN_ADM2_76128533B84094142280102"),
        "ira_bikaner": ("Bikaner", "比卡内尔",
                        "IN_ADM2_76128533B55039756001726 IN_ADM2_76128533B66825707357376 "
                        "IN_ADM2_76128533B72079972234594 IN_ADM2_76128533B92044109913630"),
        "ira_jaipur": ("Jaipur and Eastern Rajputana", "斋浦尔与东拉杰普塔纳",
                       "IN_ADM2_76128533B28755611410447 IN_MRG_33e99e4bc668 IN_MRG_7faf281261de"),
        "ira_hadoti": ("Hadoti", "哈多蒂",
                       "IN_ADM2_76128533B74447895476194 IN_ADM2_76128533B91943656836526 IN_ADM2_76128533B98308664713511"),
        "ira_mewar": ("Mewar and Southern Rajputana", "梅瓦尔与南拉杰普塔纳",
                      "IN_MRG_6dcfb635492b IN_MRG_8aa5d9ed9b9f IN_MRG_c84cc721f026__SPLIT_PLAYA_RANN_OF_KUTCH "
                      "IN_MRG_c84cc721f026__SPLIT_REST"),
    },
})

for groups in SUBDIVISIONS.values():
    LABELS.update({key: (en, zh) for key, (en, zh, _) in groups.items()})

# County IDs are location evidence, not legal boundaries. In particular, the
# Qinzhou ports belong to Nanlu, Zhangjiakou to Chahar, Wanxian to Sichuan,
# and Huizhou (Guangdong) is distinct from Huizhou (southern Anhui).
CHINA_TAGS = {"CHI", "YUE", "HBC", "EHC", "LUQ", "HNN", "CHU", "GXC", "SHX", "MEN",
              "JCC", "JSC", "NCP", "RGC", "JCJ", "NWA"}
CHINA_PROVINCES = {
    "CN_Gansu": 283, "CN_Ningxia": 1045, "CN_Shaanxi": 744, "CN_Anhui": 606,
    "CN_Fujian": 595, "CN_Guangdong": 592, "CN_Hainan": 591, "CN_Guangxi": 594,
    "CN_Guizhou": 603, "CN_Henan": 607, "CN_Hubei": 620, "CN_Hunan": 602,
    "CN_Jiangsu": 598, "CN_Jiangxi": 600, "CN_Shanghai": 613, "CN_Zhejiang": 596,
    "CN_Sichuan": 605, "CN_Chongqing": 1037, "CN_Shandong": 1038, "CN_Hebei": 614,
    "CN_Beijing": 608, "CN_Tianjin": 608, "CN_Shanxi": 615, "CN_Inner_Mongolia": 621,
}
CHINA_PREFECTURES = invert({state: codes.split() for state, codes in {
    593: "4402 4403 4405 4413 4414 4415 4416 4419 4451 4452",
    597: "3706 3710", 599: "4502 4503 4504 4511", 608: "1306 1310", 609: "1302 1303",
    612: "1525", 743: "3702", 746: "1503 1506 1508", 748: "5203 5206", 749: "3410",
    750: "4307 4308 4312 4331", 1032: "6106", 1033: "4505 4506 4507",
    1034: "3202 3204 3205 3206", 1035: "3201 3211",
    1036: "4201 4202 4207 4209 4211 4212 4213", 1037: "5103 5105 5110 5115 5116",
    1039: "1307", 1041: "5101 5106 5107 5111 5114 5120",
}.items()})
# Stable source IDs for ambiguous romanisations, pre-merger cities and split
# jurisdictions. Never fall back to a global name match (e.g. the three Wei).
CHINA_COUNTIES = invert({
    state: [code if code.startswith("CN_") else f"CN_CITY_17275852B{code}" for code in codes.split()]
    for state, codes in {
        593: "29929254137559 40485497211548 40827597599959 66204891178522 80086875950659",
        599: "30057579778613 5638517994669 72190836262784 77859179845033 81663654183510 85962848339274",
        605: "12784406241328 1694066732521 2280889616396 28870905079762 41039470029518 58286340999894 "
             "70395773762989 75915877381439 81470372710272 84087342889910 99042359000457 75311953663492",
        608: "31491185089163 32989531796686 37388992508665",
        609: "26763632681669 60414806889849 62534367670886 75890737929332 79805983057899 72792517073116 "
             "24643771294108 7080321063595 72922623961147 95574356023337 35450332359336 23021356422447 84296108244083",
        612: "60640643165285 79222988236433", 743: "79149802712659",
        746: "41932351427715 50201707862643 56784937332062",
        748: "404444017551 58322354790029 77945295007031 80797002792061 82327711064596 CN_MRG_4508995da9a6",
        750: "27218734116347 46756156758774 74953697630233 79971137199373 CN_MRG_14e9e4cde2f8",
        1033: "CN_MRG_54a435d63591", 1034: "1464685470526 42065564755438 63077243364371 67197169551607",
        1035: "53672972261894", 1036: "1379721554141 30892899597118 83812560805647",
        1037: "1257312703969 27690331557972 329525942101",
        1039: "68447300329810 16095129082560 53922912898325",
        1041: "10243812034258 1554261680821 44537959548587 46371387056770 51799179526286 52714554825867 "
              "57047696875398 75036083307954 76519295903131 85360434089813 92176345134366 9838053353656",
    }.items()
})
LABELS.update({
    "east_hebei_west": ("Tongzhou", "通州"),
    "east_hebei_east": ("Tangshan", "唐山"),
    "cn_hanzhong": ("Hanzhong", "汉中"),
})


def china_district(tag, parent, province, prefecture):
    if tag == "EHC":
        return "east_hebei_west" if province == "CN_Beijing" or prefecture == "1310" or parent in (
            "CN_CITY_17275852B60414806889849", "CN_CITY_17275852B75890737929332"
        ) else "east_hebei_east"
    if tag == "NWA" and prefecture == "6107":
        return "cn_hanzhong"
    return CHINA_COUNTIES.get(parent, CHINA_PREFECTURES.get(prefecture, CHINA_PROVINCES[province]))


# Region codes are used as a crosswalk only where their coverage is known.
# UKM72 + UKM77 contains Fife (Rosyth). For the inseparable UKM76/84/95
# polygon use Lanark, the home of the Scottish Hamilton.
BRITISH_PARTS = invert({state: ids.split() for state, ids in {
    120: "UKM63 UKM64 UKM65 UKM66 UK_MRG_32be8ff42d1d",
    121: "UKM73 UKM75 UKM78 UKM91 UK_MRG_6b5533cccee5",
    133: "UKM81 UKM82 UKM92 UK_MRG_3af31571b83c UK_MRG_a36fda7ab641",
    136: "UKM50 UKM71 GB_NUTS1_UKM",
    122: "UK_MRG_5e86e440be06 UK_MRG_e60d28324bee GB_NUTS1_UKL",
    127: "UK_MRG_b91d40f3e558 GB_NUTS1_UKJ",
}.items()})
BRITISH_PREFIXES = {"UKL": 122, "UKJ2": 127, "UKJ3": 127, "UKJ4": 127, "UKF": 129, "UKG": 128}
LABELS.update({
    120: ("Scottish Highlands", "苏格兰高地"), 121: ("Lothian", "洛锡安"),
    122: ("Wales", "威尔士"), 127: ("Sussex", "萨塞克斯"),
    128: ("West Midlands", "西米德兰兹"), 129: ("East Midlands", "东米德兰兹"),
    133: ("Lanark", "拉纳克"), 136: ("Aberdeenshire", "阿伯丁郡"),
    146: ("Karelia", "卡累利阿"), 722: ("Petsamo", "佩察莫"), 928: ("Kymi", "屈米"),
    163: ("Zara", "扎拉"), 188: ("Memel", "梅梅尔"), 189: ("Žemaitija", "萨莫吉希亚"),
    191: ("Tartu", "塔尔图"), 406: ("Guryev", "古里耶夫"), 418: ("Semnan", "塞姆南"),
    488: ("Bolívar", "玻利瓦尔"), 576: ("Yeniseisk", "叶尼塞斯克"), 580: ("Tobolsk", "托博尔斯克"),
    583: ("Kustanay", "库斯塔奈"), 587: ("Mangyshlak", "曼格什拉克"), 588: ("Semipalatinsk", "塞米巴拉金斯克"),
    810: ("Latgale", "拉特加尔"), 813: ("Virumaa", "维鲁马"), 814: ("Sūduva", "苏杜瓦"),
    815: ("Aukštaitija", "奥克施泰蒂亚"), 1010: ("Al Anbar", "安巴尔"),
    "kz_north": ("Petropavlovsk", "彼得罗巴甫洛夫斯克"),
    "kz_south": ("Chimkent", "奇姆肯特"), "kz_karaganda": ("Karaganda", "卡拉干达"),
    "kz_talas": ("Talas Valley", "塔拉斯河谷"),
    "kba_nalchik": ("Nalchik", "纳尔奇克"), "kba_elbrus": ("Elbrus", "厄尔布鲁士"),
    "tuva_west": ("Western Tuva", "西图瓦"), "tuva_east": ("Todzha and Kaa-Khem", "托贾与小叶尼塞河"),
    "tuva_south": ("Southern Tuva", "南图瓦"), "tuva_central": ("Kyzyl and the Upper Yenisei", "克孜勒与上叶尼塞河"),
})
# These boundaries cross countries in today's atlas. The precise owner and
# split suffix matter: in 1939 Memel moves to GER while Palanga stays in LIT.
LOCAL_PARTS = {
    "FIN": {
        "FI1C5": 928, "RU_RAY_50074027B59329255842991": 722,
        "RU_CITY_SAINT_PETERSBURG__SPLIT_TERIJOKI": 146,
        **{"RU_RAY_50074027B" + key: 146 for key in (
            "13545966526097", "1834792813283", "28012955245015", "39999494546000", "59818225076566", "665779401805")},
    },
    "ITA": {"HR033__SPLIT_ZARA": 163},
    "VEN": {"VE_ADM1_VEN-39": 488},
    "PER": {"IRN-3215": 418},
    "IRQ": {"IRQ-3471": 1010},
    "EST": {"RU_RAY_50074027B5223158268211__SPLIT_NARVATAGUSE": 813,
            "RU_RAY_50074027B99227036451137__SPLIT_JAANILINN": 813,
            "RU_RAY_50074027B90555869339870__SPLIT_PETSERI": 191, "RU_ARCTIC_FB_043": 191},
    "LAT": {"RU_RAY_50074027B19741518738580__SPLIT_KACENI": 810,
            "RU_RAY_50074027B88274438285408__SPLIT_ABRENE": 810,
            "RU_RAY_50074027B90555869339870__SPLIT_LATVIAN": 810,
            **{f"RU_ARCTIC_FB_{n:03}": 810 for n in (44, 47, 48, 49, 51)}},
    "LIT": {"LT023__SPLIT_REST": 189, "LT025": 815, "LT029__SPLIT_REST": 815, "RU_ARCTIC_FB_039": 814},
    "SOV": {"RU_RAY_50074027B59423174958471": 576},
    "KAZ": {"KAZ-3198": 406, "KAZ-3236": 587, "KAZ-3203": "kz_karaganda", "KAZ-3204": "kz_north",
            "KAZ-3251": "kz_south", "KAZ-3252": "kz_talas", "KAZ-3206": 588},
    "KBA": {"RU_RAY_50074027B20695979575241": "kba_nalchik", "RU_RAY_50074027B96475461506325": "kba_elbrus"},
    "TAN": invert({key: ids.split() for key, ids in {
        "tuva_west": "RU_MRG_4141b3936e66 RU_RAY_50074027B15616734085439 RU_RAY_50074027B66597444347097",
        "tuva_east": "RU_RAY_50074027B21767783082498 RU_RAY_50074027B28237485565854 RU_RAY_50074027B55220147812936",
        "tuva_central": "RU_MRG_c28154cdec34 RU_RAY_50074027B69216573561209 RU_RAY_50074027B82563298264185",
        "tuva_south": "RU_RAY_50074027B33807030271571 RU_RAY_50074027B35209567650538",
    }.items()}),
}
MEMEL = {"LT023__SPLIT_MEMEL", "LT027__SPLIT_POGEGEN"}


def reviewed_assignments(owners, properties, data_dir: Path, *, excluded_feature_ids=frozenset()):
    """Return only reviewed parcel IDs; keep every other generated assignment."""
    owners = {fid: tag for fid, tag in owners.items() if fid not in excluded_feature_ids}
    merged = load_feature_merge_members(data_dir)
    hierarchy = json.loads((data_dir / "hierarchy.json").read_text(encoding="utf-8"))
    konigsberg = set(hierarchy["groups"]["RU_Kaliningrad"]) | {"RU_MRG_742985642ff9"}
    provinces = invert({k: members for k, members in hierarchy["groups"].items() if k in CHINA_PROVINCES})
    soviet = invert({k: members for k, members in hierarchy["groups"].items()
                     if any(k in regions for regions in SOVIET_PARENT.values())})
    crosswalk = json.loads((data_dir / "quick_fill/china_prefecture_crosswalk.v1.json").read_text(encoding="utf-8"))
    prefectures = invert({k.removeprefix("CN_PREF_"): v["feature_ids"] for k, v in crosswalk["groups"].items()})
    reviewed = {}
    for tag, groups in SUBDIVISIONS.items():
        lookup = invert({k: codes.split() for k, (_, _, codes) in groups.items()})
        actual = {fid for fid, owner in owners.items() if owner == tag}
        if actual != lookup.keys():
            raise ValueError(f"Review {tag} district membership: {sorted(actual ^ lookup.keys())}")
        reviewed.update(lookup)

    for fid, tag in owners.items():
        parent = fid.split("__SPLIT_", 1)[0]
        local = LOCAL_PARTS.get(tag, {})
        if fid in local or parent in local:
            reviewed[fid] = local.get(fid, local.get(parent))
        elif tag in {"GER", "LIT"} and fid in MEMEL:
            reviewed[fid] = 188
        elif tag == "ENG":
            key = BRITISH_PARTS.get(parent) or BRITISH_PREFIXES.get(parent[:4]) or BRITISH_PREFIXES.get(parent[:3])
            if key:
                reviewed[fid] = key
        elif tag == "USA":
            reviewed[fid] = US_LOOKUP[properties[fid]["admin1_group"]]
        elif tag == "CAN":
            reviewed[fid] = CANADA_PARTS.get(parent, CANADA[properties[fid]["admin1_group"]])
        elif tag == "FRA":
            if parent.startswith("DZA-"):
                reviewed[fid] = ALGERIA[parent]
            elif parent == "MC_ADMIN0_PASSTHROUGH":
                reviewed[fid] = 735
            else:
                reviewed[fid] = FRANCE[resolve_fr_department(parent, merged)]
        elif tag in {"AUS", "GER"} and parent.startswith("AT"):
            reviewed[fid] = AUSTRIA[parent[:4]]
        elif tag == "GER":
            if fid == "CH057__SPLIT_BUSINGEN":
                reviewed[fid] = 978
            elif parent in konigsberg:
                reviewed[fid] = 763
            elif parent in EASTERN_GERMANY:
                reviewed[fid] = EASTERN_GERMANY[parent]
            else:
                states = {BAVARIA.get(member[:4]) for member in merged.get(parent, [parent])}
                if len(states) == 1 and None not in states:
                    reviewed[fid] = states.pop()
        elif tag == "JAP" and parent in JAPAN:
            reviewed[fid] = JAPAN[parent]
        elif tag == "RAJ" and parent == "PAK-1114":
            reviewed[fid] = 443
        elif tag == "SOV" and parent in SOVIET_PARCELS:
            reviewed[fid] = SOVIET_PARCELS[parent]
        elif tag in SOVIET_PARENT and soviet.get(parent) in SOVIET_PARENT[tag]:
            reviewed[fid] = SOVIET_PARENT[tag][soviet[parent]]
        elif tag in CHINA_TAGS:
            reviewed[fid] = china_district(tag, parent, provinces[parent], prefectures.get(parent))
    return reviewed


def district_order(key):
    return (0, int(key[6:])) if key.startswith("state_") else (1, key)


def apply_reviewed_districts(payload, owners, properties, data_dir: Path, *, excluded_feature_ids=frozenset()):
    assignments = reviewed_assignments(owners, properties, data_dir, excluded_feature_ids=excluded_feature_ids)
    by_tag = defaultdict(dict)
    for fid, key in assignments.items():
        by_tag[owners[fid]][fid] = key
    for tag, replacements in by_tag.items():
        districts = payload["tags"].get(tag, {}).get("districts", {})
        records = {key: {**row, "feature_ids": []} for key, row in districts.items()}
        previous = {fid: key for key, row in districts.items() for fid in row["feature_ids"]}
        for fid in sorted(f for f, owner in owners.items() if owner == tag and f not in excluded_feature_ids):
            if fid not in replacements:
                records[previous[fid]]["feature_ids"].append(fid)
                continue
            key = replacements[fid]
            district_id = f"state_{key}" if isinstance(key, int) else key
            en, zh = LABELS[key]
            if key == 608 and payload["scenario_id"] == "hoi4_1939":
                en, zh = "Peking", "北京"
            record = records.setdefault(district_id, {
                "district_id": district_id, "name_en": en, "name_zh": zh, "feature_ids": [],
            })
            record.update(name_en=en, name_zh=zh)
            record["feature_ids"].append(fid)
        active = {k: row for k, row in records.items() if row["feature_ids"]}
        if len(active) < 2:
            raise ValueError(f"Review {tag}: district would cover its entire country")
        payload["tags"][tag] = {"tag": tag, "districts": {k: active[k] for k in sorted(active, key=district_order)}}
    payload["tags"] = dict(sorted(payload["tags"].items()))
    return payload
