"""City asset generation helpers for the map build pipeline."""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import unicodedata
import zipfile
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

import geopandas as gpd
import pandas as pd
from shapely.geometry import Point

from map_builder import config as cfg
from map_builder.city_contract import validate_city_features
from map_builder.io.fetch import fetch_or_cache_binary
from map_builder.io.readers import load_populated_places, read_json_optional
from map_builder.io.writers import write_json_atomic
from map_builder.json_source import read_json_source, resolve_json_source_path
from map_builder.scenario_city_overrides_composer import (
    compose_city_overrides_payload,
)
from map_builder.scenario_capital_rules import apply_reviewed_capitals
from map_builder.scenario_capital_placement import place_capital_markers


GEONAMES_COLUMNS = [
    "geonameid",
    "name",
    "asciiname",
    "alternatenames",
    "latitude",
    "longitude",
    "feature_class",
    "feature_code",
    "country_code",
    "cc2",
    "admin1_code",
    "admin2_code",
    "admin3_code",
    "admin4_code",
    "population",
    "elevation",
    "dem",
    "timezone",
    "modification_date",
]

COUNTRY_CAPITAL_CODES = {"PPLC"}
ADMIN_CAPITAL_CODES = {"PPLA", "PPLA2", "PPLA3", "PPLA4"}
ALIAS_LIMIT = 24
ALIAS_SAMPLE_LIMIT = 200
CITY_TIER_WEIGHT = {"minor": 1, "regional": 2, "major": 3}
CITY_SOURCE_PRIORITY = {"merged": 0, "natural_earth": 1, "geonames": 2}
# Deprecated: use SCENARIO_MANUAL_CAPITALS instead.
TNO_MANUAL_CAPITALS = {
    "GER": "Berlin",
    "USA": "Washington, D.C.",
    "RKM": "Moscow",
    "SAM": "Samara",
    "OMS": "Omsk",
    "PRM": "Perm",
    "NOV": "Novosibirsk",
    "TOM": "Tomsk",
    "TYM": "Tyumen",
    "ORE": "Orenburg",
    "KOM": "Syktyvkar",
    "SBA": "Novosibirsk",
}
# Deprecated: use SCENARIO_CITY_RENAMES instead.
TNO_CITY_RENAMES = {
    "Saint Petersburg": {
        "display_name": {"en": "Leningrad", "zh": "列宁格勒"},
        "aliases": ["Leningrad"],
        "tier": "major",
        "hidden": False,
    },
    "Nizhniy Novgorod": {
        "display_name": {"en": "Gorky", "zh": "高尔基"},
        "aliases": ["Gorky"],
        "tier": "regional",
        "hidden": False,
    },
    "Yekaterinburg": {
        "display_name": {"en": "Sverdlovsk", "zh": "斯维尔德洛夫斯克"},
        "aliases": ["Sverdlovsk"],
        "tier": "regional",
        "hidden": False,
    },
}


SCENARIO_MANUAL_CAPITALS = {
    "tno_1962": {
        "GER": "Berlin",
        "USA": "Washington, D.C.",
        "RKM": "Moscow",
        "SAM": "Samara",
        "OMS": "Omsk",
        "PRM": "Perm",
        "NOV": "Novosibirsk",
        "TOM": "Tomsk",
        "TYM": "Tyumen",
        "ORE": "Orenburg",
        "OUR": "Orenburg",
        "KOM": "Syktyvkar",
        "SBA": "Novosibirsk",
        "RUR": "Kemerovo",
        "RKP": "Warsaw",
        "RKNO": "Oslo",
        "AST": "Canberra",
        "SAF": "Pretoria",
        "HOL": "Paramaribo",
        "GEA": "Dar es Salaam",
        "GCO": "Kinshasa",
        "GSW": "Windhoek",
        "ARE": "Abu Dhabi",
        "BHR": "Manama",
        "QAT": "Doha",
        "PAK": "Islamabad",
        "RSF": "Magadan",
        "PFC": "Petropavlovsk-Kamchatsky",
        "FIC": "Tynda",
    },
}
SOVIET_ERA_CITY_RENAMES = {
    "Saint Petersburg": {
        "display_name": {"en": "Leningrad", "zh": "列宁格勒"},
        "aliases": ["Leningrad"],
        "tier": "major",
        "hidden": False,
    },
    "Nizhniy Novgorod": {
        "display_name": {"en": "Gorky", "zh": "高尔基"},
        "aliases": ["Gorky"],
        "tier": "regional",
        "hidden": False,
    },
    "Yekaterinburg": {
        "display_name": {"en": "Sverdlovsk", "zh": "斯维尔德洛夫斯克"},
        "aliases": ["Sverdlovsk"],
        "tier": "regional",
        "hidden": False,
    },
    "Volgograd": {
        "display_name": {"en": "Stalingrad", "zh": "斯大林格勒"},
        "aliases": ["Stalingrad"],
        "tier": "major",
        "hidden": False,
    },
}
SCENARIO_CITY_RENAMES = {
    # Reviewed stable city IDs prevent a regional or neighbouring city name from leaking into labels.
    "tno_1962": {
        "CITY::gn::11549407": {"display_name": {"en": "Canning Town", "zh": "坎宁镇"}},
        "CITY::gn::11550772": {"display_name": {"en": "Manor Park", "zh": "曼诺公园"}},
        "CITY::gn::11550900": {"display_name": {"en": "Allerton", "zh": "阿勒顿"}},
        "CITY::gn::11551009": {"display_name": {"en": "Chadderton", "zh": "查德顿"}},
        "CITY::gn::11551039": {"display_name": {"en": "Thamesmead", "zh": "泰晤士米德"}},
        "CITY::gn::11551040": {"display_name": {"en": "Brockley", "zh": "布洛利"}},
        "CITY::gn::11592111": {"display_name": {"en": "Blantyre", "zh": "布兰泰尔"}},
        "CITY::gn::11592272": {"display_name": {"en": "Vale of Leven", "zh": "利文谷"}},
        "CITY::gn::11592296": {"display_name": {"en": "Viewpark", "zh": "维尤帕克"}},
        "CITY::gn::11669845": {"display_name": {"en": "Kirkdale", "zh": "利物浦柯克代尔"}},
        "CITY::gn::11669846": {"display_name": {"en": "Kensington", "zh": "肯辛顿"}},
        "CITY::gn::11669847": {"display_name": {"en": "Belle Vale", "zh": "贝尔韦尔"}},
        "CITY::gn::11669848": {"display_name": {"en": "Hunts Cross", "zh": "亨茨克罗斯"}},
        "CITY::gn::11669849": {"display_name": {"en": "Norris Green", "zh": "诺里斯格林"}},
        "CITY::gn::11669854": {"display_name": {"en": "Stamford Hill", "zh": "史丹佛山"}},
        "CITY::gn::11776857": {"display_name": {"en": "Burngreave", "zh": "伯恩格里夫"}},
        "CITY::gn::11777624": {"display_name": {"en": "Archway", "zh": "阿奇韦"}},
        "CITY::gn::11863036": {"display_name": {"en": "Sinfin", "zh": "辛芬"}},
        "CITY::gn::11962456": {"display_name": {"en": "Vartiokylä", "zh": "瓦尔蒂奥屈莱"}},
        "CITY::gn::12047925": {"display_name": {"en": "Ealing Common", "zh": "伊灵公地"}},
        "CITY::gn::12048027": {"display_name": {"en": "South Ruislip", "zh": "南赖斯利普"}},
        "CITY::gn::12048038": {"display_name": {"en": "Wealdstone", "zh": "威尔德斯通"}},
        "CITY::gn::12048142": {"display_name": {"en": "East Barnet", "zh": "东巴尼特"}},
        "CITY::gn::12048177": {"display_name": {"en": "Perry Vale", "zh": "佩里韦尔"}},
        "CITY::gn::12048252": {"display_name": {"en": "Furzedown", "zh": "弗兹当"}},
        "CITY::gn::12048325": {"display_name": {"en": "Seven Sisters", "zh": "七姐妹"}},
        "CITY::gn::12048327": {"display_name": {"en": "Tottenham Hale", "zh": "托特纳姆谷"}},
        "CITY::gn::12076699": {"display_name": {"en": "Washwood Heath", "zh": "沃什伍德希思"}},
        "CITY::gn::12747032": {"display_name": {"en": "East Helsinki", "zh": "东赫尔辛基"}},
        "CITY::gn::13269454": {"display_name": {"en": "Nigg", "zh": "尼格"}},
        "CITY::gn::13353776": {"display_name": {"en": "Primrose Place", "zh": "普里姆罗斯普莱斯"}},
        "CITY::gn::13535632": {"display_name": {"en": "Maaspoort", "zh": "马斯门区"}},
        "CITY::gn::2610020": {"display_name": {"en": "Vordingborg", "zh": "沃尔丁堡"}},
        "CITY::gn::2610310": {"display_name": {"en": "Viby", "zh": "维比"}},
        "CITY::gn::2610734": {"display_name": {"en": "Vanløse", "zh": "万勒瑟"}},
        "CITY::gn::2610789": {"display_name": {"en": "Vallensbæk", "zh": "瓦伦斯拜克"}},
        "CITY::gn::2610802": {"display_name": {"en": "Valby", "zh": "瓦尔比"}},
        "CITY::gn::2611497": {"display_name": {"en": "Tondern", "zh": "滕德恩"}},
        "CITY::gn::2611720": {"display_name": {"en": "Tilst", "zh": "齐尔斯特"}},
        "CITY::gn::2611828": {"display_name": {"en": "Taastrup", "zh": "措斯楚普"}},
        "CITY::gn::2612629": {"display_name": {"en": "Stenløse", "zh": "斯滕勒瑟"}},
        "CITY::gn::2613102": {"display_name": {"en": "Sonderburg", "zh": "宗德堡"}},
        "CITY::gn::2613233": {"display_name": {"en": "Solrød Strand", "zh": "索尔勒斯特兰"}},
        "CITY::gn::2613460": {"display_name": {"en": "Slagelse", "zh": "斯劳厄尔瑟"}},
        "CITY::gn::2613731": {"display_name": {"en": "Skive", "zh": "斯基沃"}},
        "CITY::gn::2614030": {"display_name": {"en": "Silkeborg", "zh": "锡尔克堡"}},
        "CITY::gn::2614600": {"display_name": {"en": "Rødovre", "zh": "勒藻勒"}},
        "CITY::gn::2614764": {"display_name": {"en": "Ringsted", "zh": "灵斯泰兹"}},
        "CITY::gn::2615006": {"display_name": {"en": "Randers", "zh": "兰讷斯"}},
        "CITY::gn::2615961": {"display_name": {"en": "Nykøbing Falster", "zh": "尼克宾法尔斯特"}},
        "CITY::gn::2616015": {"display_name": {"en": "Nyborg", "zh": "尼堡"}},
        "CITY::gn::2616038": {"display_name": {"en": "Næstved", "zh": "奈斯特韦兹"}},
        "CITY::gn::2616235": {"display_name": {"en": "Nørresundby", "zh": "诺勒松比"}},
        "CITY::gn::2616933": {"display_name": {"en": "Middelfart", "zh": "米泽尔法特"}},
        "CITY::gn::2617658": {"display_name": {"en": "Lillerød", "zh": "利勒勒"}},
        "CITY::gn::2618415": {"display_name": {"en": "Køge", "zh": "克厄"}},
        "CITY::gn::2618528": {"display_name": {"en": "Kolding", "zh": "科灵"}},
        "CITY::gn::2618741": {"display_name": {"en": "Klinteby Frihed", "zh": "克林特比弗里海兹"}},
        "CITY::gn::2619154": {"display_name": {"en": "Kalundborg", "zh": "凯隆堡"}},
        "CITY::gn::2619377": {"display_name": {"en": "Ishøj", "zh": "伊斯霍伊"}},
        "CITY::gn::2619528": {"display_name": {"en": "Hvidovre", "zh": "维兹奥勒"}},
        "CITY::gn::2619771": {"display_name": {"en": "Horsens", "zh": "霍尔森斯"}},
        "CITY::gn::2619856": {"display_name": {"en": "Hørsholm", "zh": "赫斯霍尔姆"}},
        "CITY::gn::2620046": {"display_name": {"en": "Holstebro", "zh": "霍尔斯特布罗"}},
        "CITY::gn::2620147": {"display_name": {"en": "Holbæk", "zh": "霍尔拜克"}},
        "CITY::gn::2620214": {"display_name": {"en": "Hjørring", "zh": "约灵"}},
        "CITY::gn::2620425": {"display_name": {"en": "Herning", "zh": "海宁"}},
        "CITY::gn::2620473": {"display_name": {"en": "Helsingør", "zh": "赫尔辛格"}},
        "CITY::gn::2620583": {"display_name": {"en": "Hedensted", "zh": "海曾斯泰兹"}},
        "CITY::gn::2620964": {"display_name": {"en": "Hadersleben", "zh": "哈德斯莱本"}},
        "CITY::gn::2621215": {"display_name": {"en": "Greve", "zh": "格雷沃"}},
        "CITY::gn::2621356": {"display_name": {"en": "Glostrup", "zh": "格洛斯楚普"}},
        "CITY::gn::2621912": {"display_name": {"en": "Frederikssund", "zh": "腓特烈松"}},
        "CITY::gn::2621942": {"display_name": {"en": "Frederiksberg", "zh": "腓特烈斯贝"}},
        "CITY::gn::2621951": {"display_name": {"en": "Fredericia", "zh": "腓特烈西亚"}},
        "CITY::gn::2622306": {"display_name": {"en": "Farum", "zh": "法鲁姆"}},
        "CITY::gn::2623188": {"display_name": {"en": "Charlottenlund", "zh": "夏洛滕隆"}},
        "CITY::gn::2623340": {"display_name": {"en": "Brøndbyvester", "zh": "西布伦比"}},
        "CITY::gn::2624112": {"display_name": {"en": "Birkerød", "zh": "比克勒"}},
        "CITY::gn::2624341": {"display_name": {"en": "Ballerup", "zh": "巴勒鲁普"}},
        "CITY::gn::2624427": {"display_name": {"en": "Avedøre", "zh": "阿韦德勒"}},
        "CITY::gn::2624843": {"display_name": {"en": "Allerød", "zh": "阿勒勒"}},
        "CITY::gn::2624906": {"display_name": {"en": "Albertslund", "zh": "阿尔贝特斯隆"}},
        "CITY::gn::2625070": {"display_name": {"en": "Apenrade", "zh": "阿彭拉德"}},
        "CITY::gn::2633373": {"display_name": {"en": "Yeovil", "zh": "约维尔"}},
        "CITY::gn::2633397": {"display_name": {"en": "Yeadon", "zh": "伊登"}},
        "CITY::gn::2633406": {"display_name": {"en": "Yate", "zh": "耶特"}},
        "CITY::gn::2633415": {"display_name": {"en": "Yarm", "zh": "亚姆"}},
        "CITY::gn::2633485": {"display_name": {"en": "Wrexham", "zh": "雷克瑟姆"}},
        "CITY::gn::2633521": {"display_name": {"en": "Worthing", "zh": "沃辛"}},
        "CITY::gn::2633551": {"display_name": {"en": "Worksop", "zh": "沃克索普"}},
        "CITY::gn::2633553": {"display_name": {"en": "Workington", "zh": "沃金顿"}},
        "CITY::gn::2633561": {"display_name": {"en": "Worcester Park", "zh": "伍斯特公园"}},
        "CITY::gn::2633563": {"display_name": {"en": "Worcester", "zh": "伍斯特"}},
        "CITY::gn::2633653": {"display_name": {"en": "Wood Green", "zh": "伍德格林"}},
        "CITY::gn::2633655": {"display_name": {"en": "Woodford Green", "zh": "伍德福德格林"}},
        "CITY::gn::2633681": {"display_name": {"en": "Wombwell", "zh": "沃姆威尔"}},
        "CITY::gn::2633691": {"display_name": {"en": "Wolverhampton", "zh": "伍尔弗汉普顿"}},
        "CITY::gn::2633708": {"display_name": {"en": "Wokingham", "zh": "沃金厄姆"}},
        "CITY::gn::2633709": {"display_name": {"en": "Woking", "zh": "沃金"}},
        "CITY::gn::2633729": {"display_name": {"en": "Witney", "zh": "威特尼"}},
        "CITY::gn::2633749": {"display_name": {"en": "Witham", "zh": "威特汉姆"}},
        "CITY::gn::2633765": {"display_name": {"en": "Wishaw", "zh": "威萧"}},
        "CITY::gn::2633771": {"display_name": {"en": "Wisbech", "zh": "维斯贝希"}},
        "CITY::gn::2633810": {"display_name": {"en": "Winsford", "zh": "温斯福特"}},
        "CITY::gn::2633842": {"display_name": {"en": "Windsor", "zh": "温莎"}},
        "CITY::gn::2633858": {"display_name": {"en": "Winchester", "zh": "温切斯特"}},
        "CITY::gn::2633866": {"display_name": {"en": "Wimbledon", "zh": "温布尔登"}},
        "CITY::gn::2633883": {"display_name": {"en": "Wilmslow", "zh": "韦姆斯洛"}},
        "CITY::gn::2633907": {"display_name": {"en": "Willesden", "zh": "威尔斯登"}},
        "CITY::gn::2633912": {"display_name": {"en": "Willenhall", "zh": "威伦霍尔"}},
        "CITY::gn::2633936": {"display_name": {"en": "Wigston Magna", "zh": "温格斯顿马格纳"}},
        "CITY::gn::2633948": {"display_name": {"en": "Wigan", "zh": "维冈"}},
        "CITY::gn::2633954": {"display_name": {"en": "Widnes", "zh": "威德尼斯"}},
        "CITY::gn::2633976": {"display_name": {"en": "Wickford", "zh": "威克福德"}},
        "CITY::gn::2634021": {"display_name": {"en": "Whitstable", "zh": "惠特斯特布尔"}},
        "CITY::gn::2634032": {"display_name": {"en": "Whitley Bay", "zh": "惠特利湾"}},
        "CITY::gn::2634096": {"display_name": {"en": "Whitehaven", "zh": "怀特黑文"}},
        "CITY::gn::2634103": {"display_name": {"en": "Whitefield", "zh": "怀特菲尔德"}},
        "CITY::gn::2634155": {"display_name": {"en": "Whickham", "zh": "威克姆"}},
        "CITY::gn::2634202": {"display_name": {"en": "Weymouth", "zh": "韦茅斯"}},
        "CITY::gn::2634204": {"display_name": {"en": "Weybridge", "zh": "威布里奇"}},
        "CITY::gn::2634308": {"display_name": {"en": "Weston-super-Mare", "zh": "滨海韦斯顿"}},
        "CITY::gn::2634340": {"display_name": {"en": "West Molesey", "zh": "西莫尔西"}},
        "CITY::gn::2634341": {"display_name": {"en": "City of Westminster", "zh": "威斯敏斯特"}},
        "CITY::gn::2634387": {"display_name": {"en": "Westhoughton", "zh": "威斯特霍顿"}},
        "CITY::gn::2634403": {"display_name": {"en": "West Ham", "zh": "西汉姆"}},
        "CITY::gn::2634483": {"display_name": {"en": "Westbury", "zh": "韦斯特伯里"}},
        "CITY::gn::2634491": {"display_name": {"en": "West Bromwich", "zh": "西布罗米奇"}},
        "CITY::gn::2634493": {"display_name": {"en": "West Bridgford", "zh": "西布里吉福德"}},
        "CITY::gn::2634549": {"display_name": {"en": "Wembley", "zh": "温布利"}},
        "CITY::gn::2634552": {"display_name": {"en": "Welwyn Garden City", "zh": "韦林花园市"}},
        "CITY::gn::2634573": {"display_name": {"en": "Wellington", "zh": "惠灵顿"}},
        "CITY::gn::2634578": {"display_name": {"en": "Wellingborough", "zh": "韦灵伯勒"}},
        "CITY::gn::2634579": {"display_name": {"en": "Welling", "zh": "韦林"}},
        "CITY::gn::2634616": {"display_name": {"en": "Wednesfield", "zh": "温斯菲尔德"}},
        "CITY::gn::2634617": {"display_name": {"en": "Wednesbury", "zh": "韦恩斯伯里"}},
        "CITY::gn::2634672": {"display_name": {"en": "Wath upon Dearne", "zh": "迪尔恩河畔沃斯"}},
        "CITY::gn::2634677": {"display_name": {"en": "Watford", "zh": "沃特福德"}},
        "CITY::gn::2634686": {"display_name": {"en": "Waterlooville", "zh": "滑铁卢维尔"}},
        "CITY::gn::2634715": {"display_name": {"en": "Washington", "zh": "华盛顿"}},
        "CITY::gn::2634725": {"display_name": {"en": "Warwick", "zh": "沃里克"}},
        "CITY::gn::2634739": {"display_name": {"en": "Warrington", "zh": "沃灵顿"}},
        "CITY::gn::2634755": {"display_name": {"en": "Warminster", "zh": "沃明斯特"}},
        "CITY::gn::2634777": {"display_name": {"en": "Ware", "zh": "威尔"}},
        "CITY::gn::2634801": {"display_name": {"en": "Wantage", "zh": "万蒂奇"}},
        "CITY::gn::2634825": {"display_name": {"en": "Walton-on-Thames", "zh": "泰晤士河畔沃尔顿"}},
        "CITY::gn::2634826": {"display_name": {"en": "Walton-on-the-Naze", "zh": "内兹岬附近沃尔顿"}},
        "CITY::gn::2634838": {"display_name": {"en": "Walthamstow", "zh": "沃尔瑟姆斯托"}},
        "CITY::gn::2634843": {"display_name": {"en": "Waltham Abbey", "zh": "沃尔瑟姆阿比"}},
        "CITY::gn::2634853": {"display_name": {"en": "Walsall", "zh": "沃尔索尔"}},
        "CITY::gn::2634864": {"display_name": {"en": "Wallsend", "zh": "沃尔森德"}},
        "CITY::gn::2634867": {"display_name": {"en": "Wallington", "zh": "瓦灵顿"}},
        "CITY::gn::2634873": {"display_name": {"en": "Wallasey", "zh": "沃勒西"}},
        "CITY::gn::2634887": {"display_name": {"en": "Walkden", "zh": "瓦尔登"}},
        "CITY::gn::2634910": {"display_name": {"en": "Wakefield", "zh": "韦克菲尔德"}},
        "CITY::gn::2635042": {"display_name": {"en": "Uxbridge", "zh": "乌克斯桥"}},
        "CITY::gn::2635062": {"display_name": {"en": "Urmston", "zh": "厄姆斯顿"}},
        "CITY::gn::2635113": {"display_name": {"en": "Upper Norwood", "zh": "上诺伍德"}},
        "CITY::gn::2635243": {"display_name": {"en": "Uckfield", "zh": "厄克菲尔特"}},
        "CITY::gn::2635269": {"display_name": {"en": "Tynemouth", "zh": "泰恩茅斯"}},
        "CITY::gn::2635281": {"display_name": {"en": "Tyldesley", "zh": "缇尔德斯雷"}},
        "CITY::gn::2635412": {"display_name": {"en": "Truro", "zh": "特鲁罗"}},
        "CITY::gn::2635427": {"display_name": {"en": "Trowbridge", "zh": "特罗布里奇"}},
        "CITY::gn::2635603": {"display_name": {"en": "Totton", "zh": "托顿"}},
        "CITY::gn::2635607": {"display_name": {"en": "Totteridge", "zh": "托特里奇"}},
        "CITY::gn::2635608": {"display_name": {"en": "Tottenham", "zh": "托特纳姆"}},
        "CITY::gn::2635650": {"display_name": {"en": "Torquay", "zh": "托基"}},
        "CITY::gn::2635703": {"display_name": {"en": "Tonbridge", "zh": "汤布里奇"}},
        "CITY::gn::2635762": {"display_name": {"en": "Tiverton", "zh": "蒂弗顿"}},
        "CITY::gn::2635785": {"display_name": {"en": "Tipton", "zh": "提普顿"}},
        "CITY::gn::2635997": {"display_name": {"en": "Thorne", "zh": "索恩"}},
        "CITY::gn::2636005": {"display_name": {"en": "Thornaby-on-Tees", "zh": "提斯河畔索纳比"}},
        "CITY::gn::2636032": {"display_name": {"en": "Thetford", "zh": "特福特"}},
        "CITY::gn::2636049": {"display_name": {"en": "Thatcham", "zh": "撒彻姆"}},
        "CITY::gn::2636071": {"display_name": {"en": "Tewkesbury", "zh": "蒂克斯伯里"}},
        "CITY::gn::2636132": {"display_name": {"en": "Teignmouth", "zh": "泰恩茅斯"}},
        "CITY::gn::2636177": {"display_name": {"en": "Taunton", "zh": "汤顿"}},
        "CITY::gn::2636276": {"display_name": {"en": "Tamworth", "zh": "塔姆沃思"}},
        "CITY::gn::2636333": {"display_name": {"en": "Tadley", "zh": "达德雷"}},
        "CITY::gn::2636373": {"display_name": {"en": "Swinton", "zh": "斯温顿"}},
        "CITY::gn::2636389": {"display_name": {"en": "Swindon", "zh": "斯温顿"}},
        "CITY::gn::2636433": {"display_name": {"en": "Swanscombe", "zh": "斯旺司孔"}},
        "CITY::gn::2636439": {"display_name": {"en": "Swanley", "zh": "斯万雷"}},
        "CITY::gn::2636465": {"display_name": {"en": "Swadlincote", "zh": "斯沃德林科特"}},
        "CITY::gn::2636484": {"display_name": {"en": "Sutton in Ashfield", "zh": "萨顿因阿什菲尔德"}},
        "CITY::gn::2636486": {"display_name": {"en": "Sutton Coldfield", "zh": "萨顿科尔德菲尔德"}},
        "CITY::gn::2636503": {"display_name": {"en": "Sutton", "zh": "萨顿"}},
        "CITY::gn::2636534": {"display_name": {"en": "Sunbury-on-Thames", "zh": "泰晤士河畔森伯里"}},
        "CITY::gn::2636564": {"display_name": {"en": "Sudbury", "zh": "萨德伯里"}},
        "CITY::gn::2636616": {"display_name": {"en": "Stroud", "zh": "斯特劳德"}},
        "CITY::gn::2636619": {"display_name": {"en": "Strood", "zh": "斯杜鲁德"}},
        "CITY::gn::2636663": {"display_name": {"en": "Stretford", "zh": "斯特雷特福德"}},
        "CITY::gn::2636675": {"display_name": {"en": "Streatham", "zh": "斯特里汉姆"}},
        "CITY::gn::2636713": {"display_name": {"en": "Stratford-upon-Avon", "zh": "埃文河畔斯特拉特福"}},
        "CITY::gn::2636714": {"display_name": {"en": "Stratford", "zh": "斯特拉特福德"}},
        "CITY::gn::2636749": {"display_name": {"en": "Stowmarket", "zh": "斯托马基特"}},
        "CITY::gn::2636767": {"display_name": {"en": "Stourport-on-Severn", "zh": "塞文河畔斯陶尔波特"}},
        "CITY::gn::2636769": {"display_name": {"en": "Stourbridge", "zh": "斯陶尔布里奇"}},
        "CITY::gn::2636876": {"display_name": {"en": "Stockton-on-Tees", "zh": "蒂斯河畔斯托克顿"}},
        "CITY::gn::2636882": {"display_name": {"en": "Stockport", "zh": "斯托克波特"}},
        "CITY::gn::2636910": {"display_name": {"en": "Stirling", "zh": "斯特林"}},
        "CITY::gn::2636940": {"display_name": {"en": "Stevenage", "zh": "斯蒂夫尼奇"}},
        "CITY::gn::2636948": {"display_name": {"en": "Stepney", "zh": "斯特普尼"}},
        "CITY::gn::2636995": {"display_name": {"en": "Staveley", "zh": "斯塔文雷"}},
        "CITY::gn::2637087": {"display_name": {"en": "Stanford-le-Hope", "zh": "斯丹佛勒霍普"}},
        "CITY::gn::2637104": {"display_name": {"en": "Stamford", "zh": "斯丹姆福特"}},
        "CITY::gn::2637106": {"display_name": {"en": "Stalybridge", "zh": "斯泰利布里奇"}},
        "CITY::gn::2637126": {"display_name": {"en": "Staines", "zh": "斯坦斯"}},
        "CITY::gn::2637142": {"display_name": {"en": "Stafford", "zh": "斯塔福德"}},
        "CITY::gn::2637235": {"display_name": {"en": "Spennymoor", "zh": "斯本尼摩尔"}},
        "CITY::gn::2637241": {"display_name": {"en": "Speke", "zh": "斯皮克"}},
        "CITY::gn::2637265": {"display_name": {"en": "Spalding", "zh": "斯波尔丁"}},
        "CITY::gn::2637329": {"display_name": {"en": "South Shields", "zh": "南希尔兹"}},
        "CITY::gn::2637330": {"display_name": {"en": "Southsea", "zh": "南海城"}},
        "CITY::gn::2637343": {"display_name": {"en": "Southport", "zh": "绍斯波特"}},
        "CITY::gn::2637355": {"display_name": {"en": "South Ockendon", "zh": "南奥肯顿"}},
        "CITY::gn::2637357": {"display_name": {"en": "South Norwood", "zh": "南诺伍德"}},
        "CITY::gn::2637407": {"display_name": {"en": "South Hayling", "zh": "南海灵"}},
        "CITY::gn::2637435": {"display_name": {"en": "South Elmsall", "zh": "南艾姆梭"}},
        "CITY::gn::2637476": {"display_name": {"en": "South Benfleet", "zh": "南本弗利特"}},
        "CITY::gn::2637490": {"display_name": {"en": "Southall", "zh": "绍索尔"}},
        "CITY::gn::2637546": {"display_name": {"en": "Solihull", "zh": "索利赫尔"}},
        "CITY::gn::2637627": {"display_name": {"en": "Slough", "zh": "斯劳"}},
        "CITY::gn::2637659": {"display_name": {"en": "Sleaford", "zh": "斯利福特"}},
        "CITY::gn::2637752": {"display_name": {"en": "Skelmersdale", "zh": "斯克尔默斯代尔"}},
        "CITY::gn::2637762": {"display_name": {"en": "Skegness", "zh": "斯凯格内斯"}},
        "CITY::gn::2637802": {"display_name": {"en": "Sittingbourne", "zh": "锡廷伯恩"}},
        "CITY::gn::2637891": {"display_name": {"en": "Shrewsbury", "zh": "什鲁斯伯里"}},
        "CITY::gn::2637916": {"display_name": {"en": "Shoreham-by-Sea", "zh": "滨海肖勒姆"}},
        "CITY::gn::2637958": {"display_name": {"en": "Shipley", "zh": "希普利"}},
        "CITY::gn::2638043": {"display_name": {"en": "Shepherds Bush", "zh": "谢泼兹布什"}},
        "CITY::gn::2638187": {"display_name": {"en": "Sevenoaks", "zh": "塞文奥克斯"}},
        "CITY::gn::2638235": {"display_name": {"en": "Selby", "zh": "塞尔比"}},
        "CITY::gn::2638302": {"display_name": {"en": "Seaham", "zh": "锡厄姆"}},
        "CITY::gn::2638311": {"display_name": {"en": "Seaford", "zh": "西福德"}},
        "CITY::gn::2638324": {"display_name": {"en": "Scunthorpe", "zh": "斯肯索普"}},
        "CITY::gn::2638568": {"display_name": {"en": "Sandown", "zh": "桑当"}},
        "CITY::gn::2638580": {"display_name": {"en": "Sandhurst", "zh": "桑赫斯特"}},
        "CITY::gn::2638600": {"display_name": {"en": "Sandbach", "zh": "珊巴赫"}},
        "CITY::gn::2638651": {"display_name": {"en": "Saltash", "zh": "索尔塔什"}},
        "CITY::gn::2638664": {"display_name": {"en": "Salisbury", "zh": "索尔兹伯里"}},
        "CITY::gn::2638671": {"display_name": {"en": "Salford", "zh": "索尔福德"}},
        "CITY::gn::2638678": {"display_name": {"en": "Sale", "zh": "塞尔"}},
        "CITY::gn::2638703": {"display_name": {"en": "Saint Peters", "zh": "圣彼得斯"}},
        "CITY::gn::2638717": {"display_name": {"en": "Saint Neots", "zh": "圣尼奥特斯"}},
        "CITY::gn::2638776": {"display_name": {"en": "Saint Ives", "zh": "圣艾芙"}},
        "CITY::gn::2638785": {"display_name": {"en": "St. Helens", "zh": "圣海伦斯"}},
        "CITY::gn::2638864": {"display_name": {"en": "Saint Andrews", "zh": "圣安德鲁斯"}},
        "CITY::gn::2638867": {"display_name": {"en": "St Albans", "zh": "圣奥尔本斯"}},
        "CITY::gn::2638878": {"display_name": {"en": "Saffron Walden", "zh": "萨弗伦沃尔登"}},
        "CITY::gn::2638879": {"display_name": {"en": "Saddleworth", "zh": "萨德沃夫"}},
        "CITY::gn::2638894": {"display_name": {"en": "Ryton", "zh": "赖顿"}},
        "CITY::gn::2638911": {"display_name": {"en": "Ryde", "zh": "赖德"}},
        "CITY::gn::2638926": {"display_name": {"en": "Rutherglen", "zh": "拉瑟格伦"}},
        "CITY::gn::2638946": {"display_name": {"en": "Rushden", "zh": "鲁斯登"}},
        "CITY::gn::2638960": {"display_name": {"en": "Runcorn", "zh": "朗科恩"}},
        "CITY::gn::2638976": {"display_name": {"en": "Ruislip", "zh": "赖斯利普"}},
        "CITY::gn::2638977": {"display_name": {"en": "Rugeley", "zh": "鲁吉利"}},
        "CITY::gn::2638978": {"display_name": {"en": "Rugby", "zh": "拉格比"}},
        "CITY::gn::2639015": {"display_name": {"en": "Royton", "zh": "罗伊登"}},
        "CITY::gn::2639018": {"display_name": {"en": "Royston", "zh": "罗伊斯顿"}},
        "CITY::gn::2639022": {"display_name": {"en": "Royal Tunbridge Wells", "zh": "皇家唐桥井"}},
        "CITY::gn::2639069": {"display_name": {"en": "Rottingdean", "zh": "罗丁迪安"}},
        "CITY::gn::2639093": {"display_name": {"en": "Rotherham", "zh": "罗瑟勒姆"}},
        "CITY::gn::2639189": {"display_name": {"en": "Romsey", "zh": "罗姆西"}},
        "CITY::gn::2639192": {"display_name": {"en": "Romford", "zh": "罗姆福德"}},
        "CITY::gn::2639223": {"display_name": {"en": "Roehampton", "zh": "罗汉普顿"}},
        "CITY::gn::2639265": {"display_name": {"en": "Rochford", "zh": "罗奇福德"}},
        "CITY::gn::2639268": {"display_name": {"en": "Rochester", "zh": "罗彻斯特"}},
        "CITY::gn::2639272": {"display_name": {"en": "Rochdale", "zh": "罗奇代尔"}},
        "CITY::gn::2639317": {"display_name": {"en": "Risca", "zh": "里斯卡"}},
        "CITY::gn::2639323": {"display_name": {"en": "Ripon", "zh": "利邦"}},
        "CITY::gn::2639325": {"display_name": {"en": "Ripley", "zh": "力普利"}},
        "CITY::gn::2639389": {"display_name": {"en": "Richmond", "zh": "里士满"}},
        "CITY::gn::2639409": {"display_name": {"en": "Rhyl", "zh": "莱尔"}},
        "CITY::gn::2639436": {"display_name": {"en": "Rhosllannerchrugog", "zh": "罗斯兰纳赫里戈格"}},
        "CITY::gn::2639447": {"display_name": {"en": "Rhondda", "zh": "朗达"}},
        "CITY::gn::2639495": {"display_name": {"en": "Renfrew", "zh": "伦弗鲁"}},
        "CITY::gn::2639506": {"display_name": {"en": "Reigate", "zh": "赖盖特"}},
        "CITY::gn::2639524": {"display_name": {"en": "Redruth", "zh": "雷德鲁斯"}},
        "CITY::gn::2639545": {"display_name": {"en": "Redhill", "zh": "雷德希尔"}},
        "CITY::gn::2639557": {"display_name": {"en": "Redditch", "zh": "雷迪奇"}},
        "CITY::gn::2639563": {"display_name": {"en": "Redcar", "zh": "雷德卡"}},
        "CITY::gn::2639583": {"display_name": {"en": "Rayleigh", "zh": "蕾利"}},
        "CITY::gn::2639586": {"display_name": {"en": "Rawtenstall", "zh": "罗腾斯托尔"}},
        "CITY::gn::2639588": {"display_name": {"en": "Rawmarsh", "zh": "罗马什"}},
        "CITY::gn::2639660": {"display_name": {"en": "Ramsgate", "zh": "拉姆斯盖特"}},
        "CITY::gn::2639668": {"display_name": {"en": "Ramsbottom", "zh": "拉姆斯伯顿"}},
        "CITY::gn::2639835": {"display_name": {"en": "Putney", "zh": "帕特尼"}},
        "CITY::gn::2639842": {"display_name": {"en": "Purley", "zh": "珀利"}},
        "CITY::gn::2639866": {"display_name": {"en": "Pudsey", "zh": "普迪斯"}},
        "CITY::gn::2639897": {"display_name": {"en": "Prestwich", "zh": "普雷斯特威奇"}},
        "CITY::gn::2639912": {"display_name": {"en": "Preston", "zh": "普雷斯顿"}},
        "CITY::gn::2639926": {"display_name": {"en": "Prestatyn", "zh": "普雷斯塔汀"}},
        "CITY::gn::2639928": {"display_name": {"en": "Prescot", "zh": "普莱斯格特"}},
        "CITY::gn::2639958": {"display_name": {"en": "Poulton-le-Fylde", "zh": "法尔德地区波尔顿"}},
        "CITY::gn::2639970": {"display_name": {"en": "Potters Bar", "zh": "波特斯巴"}},
        "CITY::gn::2639998": {"display_name": {"en": "Portslade", "zh": "波茨莱德"}},
        "CITY::gn::2640037": {"display_name": {"en": "Portishead", "zh": "波蒂斯希德"}},
        "CITY::gn::2640054": {"display_name": {"en": "Porthcawl", "zh": "坡特斯考"}},
        "CITY::gn::2640060": {"display_name": {"en": "Port Glasgow", "zh": "格拉斯哥港"}},
        "CITY::gn::2640085": {"display_name": {"en": "Portadown", "zh": "波塔镇"}},
        "CITY::gn::2640101": {"display_name": {"en": "Poole", "zh": "普尔"}},
        "CITY::gn::2640104": {"display_name": {"en": "Pontypridd", "zh": "庞特普里斯"}},
        "CITY::gn::2640106": {"display_name": {"en": "Pontypool", "zh": "庞蒂浦"}},
        "CITY::gn::2640132": {"display_name": {"en": "Pontefract", "zh": "庞提夫莱克特"}},
        "CITY::gn::2640140": {"display_name": {"en": "Ponders End", "zh": "庞德斯恩德"}},
        "CITY::gn::2640190": {"display_name": {"en": "Plymstock", "zh": "普利姆斯托克"}},
        "CITY::gn::2640201": {"display_name": {"en": "Plumstead", "zh": "普拉姆斯特德"}},
        "CITY::gn::2640246": {"display_name": {"en": "Pitsea", "zh": "皮特西"}},
        "CITY::gn::2640275": {"display_name": {"en": "Pinner", "zh": "平纳"}},
        "CITY::gn::2640349": {"display_name": {"en": "Peterlee", "zh": "彼得利"}},
        "CITY::gn::2640351": {"display_name": {"en": "Peterhead", "zh": "彼得黑德"}},
        "CITY::gn::2640416": {"display_name": {"en": "Penrith", "zh": "彭里斯"}},
        "CITY::gn::2640465": {"display_name": {"en": "Penicuik", "zh": "佩尼库克"}},
        "CITY::gn::2640496": {"display_name": {"en": "Penarth", "zh": "珀纳斯"}},
        "CITY::gn::2640667": {"display_name": {"en": "Palmers Green", "zh": "帕默斯格林"}},
        "CITY::gn::2640677": {"display_name": {"en": "Paisley", "zh": "佩斯利"}},
        "CITY::gn::2640681": {"display_name": {"en": "Paignton", "zh": "佩恩顿"}},
        "CITY::gn::2640861": {"display_name": {"en": "Oswestry", "zh": "奥斯沃斯特里"}},
        "CITY::gn::2640869": {"display_name": {"en": "Ossett", "zh": "奥塞特"}},
        "CITY::gn::2640894": {"display_name": {"en": "Orpington", "zh": "奥尔平顿"}},
        "CITY::gn::2640908": {"display_name": {"en": "Ormskirk", "zh": "奥姆斯柯克"}},
        "CITY::gn::2641022": {"display_name": {"en": "Oldham", "zh": "奥尔德姆"}},
        "CITY::gn::2641134": {"display_name": {"en": "Oadby", "zh": "奥德比"}},
        "CITY::gn::2641157": {"display_name": {"en": "Nuneaton", "zh": "纳尼顿"}},
        "CITY::gn::2641168": {"display_name": {"en": "Notting Hill", "zh": "诺丁山"}},
        "CITY::gn::2641224": {"display_name": {"en": "Northwich", "zh": "诺斯威奇"}},
        "CITY::gn::2641267": {"display_name": {"en": "North Shields", "zh": "北希尔兹"}},
        "CITY::gn::2641290": {"display_name": {"en": "Northolt", "zh": "诺索尔特"}},
        "CITY::gn::2641319": {"display_name": {"en": "Lancing", "zh": "兰辛"}},
        "CITY::gn::2641430": {"display_name": {"en": "Northampton", "zh": "北安普敦"}},
        "CITY::gn::2641435": {"display_name": {"en": "Northallerton", "zh": "诺斯阿勒顿"}},
        "CITY::gn::2641462": {"display_name": {"en": "Norbury", "zh": "诺伯里"}},
        "CITY::gn::2641519": {"display_name": {"en": "Newtownards", "zh": "纽敦纳兹"}},
        "CITY::gn::2641520": {"display_name": {"en": "Newtownabbey", "zh": "纽敦阿比"}},
        "CITY::gn::2641544": {"display_name": {"en": "Newton Mearns", "zh": "牛顿默恩斯"}},
        "CITY::gn::2641546": {"display_name": {"en": "Newton-le-Willows", "zh": "牛顿勒威洛斯"}},
        "CITY::gn::2641555": {"display_name": {"en": "Newton Aycliffe", "zh": "纽顿·艾克利夫"}},
        "CITY::gn::2641557": {"display_name": {"en": "Newton Abbot", "zh": "牛顿阿伯特"}},
        "CITY::gn::2641581": {"display_name": {"en": "Newry", "zh": "纽里"}},
        "CITY::gn::2641589": {"display_name": {"en": "Newquay", "zh": "纽基"}},
        "CITY::gn::2641591": {"display_name": {"en": "Newport Pagnell", "zh": "纽坡特帕格奈尔"}},
        "CITY::gn::2641598": {"display_name": {"en": "Newport", "zh": "纽波特"}},
        "CITY::gn::2641599": {"display_name": {"en": "Newport", "zh": "纽波特"}},
        "CITY::gn::2641609": {"display_name": {"en": "New Milton", "zh": "新米尔顿"}},
        "CITY::gn::2641612": {"display_name": {"en": "New Mills", "zh": "新米尔斯"}},
        "CITY::gn::2641616": {"display_name": {"en": "Newmarket", "zh": "纽马基特"}},
        "CITY::gn::2641617": {"display_name": {"en": "New Malden", "zh": "新莫登"}},
        "CITY::gn::2641661": {"display_name": {"en": "New Cross", "zh": "新十字"}},
        "CITY::gn::2641674": {"display_name": {"en": "Newcastle under Lyme", "zh": "纽卡斯尔安德莱姆"}},
        "CITY::gn::2641689": {"display_name": {"en": "Newbury", "zh": "纽伯里"}},
        "CITY::gn::2641690": {"display_name": {"en": "Newburn", "zh": "纽伯恩"}},
        "CITY::gn::2641731": {"display_name": {"en": "Newark on Trent", "zh": "特伦特河畔纽瓦克"}},
        "CITY::gn::2641783": {"display_name": {"en": "Nether Edge", "zh": "内瑟埃奇"}},
        "CITY::gn::2641795": {"display_name": {"en": "Neston", "zh": "奈斯顿"}},
        "CITY::gn::2641810": {"display_name": {"en": "Nelson", "zh": "纳尔逊"}},
        "CITY::gn::2641843": {"display_name": {"en": "Neath", "zh": "尼思"}},
        "CITY::gn::2641892": {"display_name": {"en": "Nantwich", "zh": "楠特威奇"}},
        "CITY::gn::2641913": {"display_name": {"en": "Nailsea", "zh": "奈尔希"}},
        "CITY::gn::2641942": {"display_name": {"en": "Musselburgh", "zh": "马瑟尔堡"}},
        "CITY::gn::2642096": {"display_name": {"en": "Mountsorrel", "zh": "蒙特索里尔"}},
        "CITY::gn::2642135": {"display_name": {"en": "Motherwell", "zh": "马瑟威尔"}},
        "CITY::gn::2642189": {"display_name": {"en": "Morley", "zh": "莫利"}},
        "CITY::gn::2642204": {"display_name": {"en": "Moreton", "zh": "莫雷顿"}},
        "CITY::gn::2642214": {"display_name": {"en": "Morecambe", "zh": "莫克姆"}},
        "CITY::gn::2642233": {"display_name": {"en": "Morden", "zh": "莫登"}},
        "CITY::gn::2642414": {"display_name": {"en": "Mitcham", "zh": "米彻姆"}},
        "CITY::gn::2642423": {"display_name": {"en": "Mirfield", "zh": "默菲尔德"}},
        "CITY::gn::2642465": {"display_name": {"en": "Milton Keynes", "zh": "米尔顿凯恩斯"}},
        "CITY::gn::2642593": {"display_name": {"en": "Middleton", "zh": "米德尔顿"}},
        "CITY::gn::2642683": {"display_name": {"en": "Mexborough", "zh": "梅克斯博洛"}},
        "CITY::gn::2642705": {"display_name": {"en": "Merthyr Tydfil", "zh": "梅瑟蒂德菲尔"}},
        "CITY::gn::2642763": {"display_name": {"en": "Melton Mowbray", "zh": "梅尔顿莫布雷"}},
        "CITY::gn::2642786": {"display_name": {"en": "Melksham", "zh": "梅尔克舍姆"}},
        "CITY::gn::2642814": {"display_name": {"en": "Meikle Earnock", "zh": "米克尔厄诺克"}},
        "CITY::gn::2642999": {"display_name": {"en": "Marple", "zh": "马尔普"}},
        "CITY::gn::2643003": {"display_name": {"en": "Marlow", "zh": "马洛"}},
        "CITY::gn::2643027": {"display_name": {"en": "Market Harborough", "zh": "马基特哈伯勒"}},
        "CITY::gn::2643044": {"display_name": {"en": "Margate", "zh": "马盖特"}},
        "CITY::gn::2643071": {"display_name": {"en": "March", "zh": "马尔彻"}},
        "CITY::gn::2643096": {"display_name": {"en": "Mansfield Woodhouse", "zh": "曼斯菲尔德伍德豪斯"}},
        "CITY::gn::2643097": {"display_name": {"en": "Mansfield", "zh": "曼斯菲尔德"}},
        "CITY::gn::2643116": {"display_name": {"en": "Mangotsfield", "zh": "曼戈茨菲尔德"}},
        "CITY::gn::2643144": {"display_name": {"en": "Maltby", "zh": "马特比"}},
        "CITY::gn::2643160": {"display_name": {"en": "Maldon", "zh": "莫尔登"}},
        "CITY::gn::2643179": {"display_name": {"en": "Maidstone", "zh": "梅德斯通"}},
        "CITY::gn::2643186": {"display_name": {"en": "Maidenhead", "zh": "梅登黑德"}},
        "CITY::gn::2643198": {"display_name": {"en": "Maghull", "zh": "马格霍尔"}},
        "CITY::gn::2643218": {"display_name": {"en": "Maesteg", "zh": "迈斯泰格"}},
        "CITY::gn::2643266": {"display_name": {"en": "Macclesfield", "zh": "麦克尔斯菲尔德"}},
        "CITY::gn::2643312": {"display_name": {"en": "Lymington", "zh": "利明通"}},
        "CITY::gn::2643490": {"display_name": {"en": "Lowestoft", "zh": "洛斯托夫特"}},
        "CITY::gn::2643553": {"display_name": {"en": "Louth", "zh": "劳斯"}},
        "CITY::gn::2643567": {"display_name": {"en": "Loughborough", "zh": "拉夫堡"}},
        "CITY::gn::2643696": {"display_name": {"en": "Longfield", "zh": "朗菲尔德"}},
        "CITY::gn::2643697": {"display_name": {"en": "Long Eaton", "zh": "朗伊顿"}},
        "CITY::gn::2643734": {"display_name": {"en": "Derry", "zh": "德里"}},
        "CITY::gn::2643776": {"display_name": {"en": "Lofthouse", "zh": "洛夫特豪斯"}},
        "CITY::gn::2644100": {"display_name": {"en": "Llanelly", "zh": "拉内利"}},
        "CITY::gn::2644120": {"display_name": {"en": "Llandudno", "zh": "兰迪德诺"}},
        "CITY::gn::2644204": {"display_name": {"en": "Livingston", "zh": "利文斯通"}},
        "CITY::gn::2644319": {"display_name": {"en": "Littlehampton", "zh": "利特尔汉普顿"}},
        "CITY::gn::2644386": {"display_name": {"en": "Litherland", "zh": "利瑟兰"}},
        "CITY::gn::2644411": {"display_name": {"en": "Lisburn", "zh": "利斯伯恩"}},
        "CITY::gn::2644487": {"display_name": {"en": "Lincoln", "zh": "林肯"}},
        "CITY::gn::2644497": {"display_name": {"en": "Limehouse", "zh": "莱姆豪斯区"}},
        "CITY::gn::2644531": {"display_name": {"en": "Lichfield", "zh": "利奇菲尔德"}},
        "CITY::gn::2644547": {"display_name": {"en": "Leyland", "zh": "利兰"}},
        "CITY::gn::2644559": {"display_name": {"en": "Lewes", "zh": "雷威斯"}},
        "CITY::gn::2644652": {"display_name": {"en": "Leighton Buzzard", "zh": "莱顿巴扎德"}},
        "CITY::gn::2644660": {"display_name": {"en": "Leigh", "zh": "利伊"}},
        "CITY::gn::2644684": {"display_name": {"en": "Leek", "zh": "利克"}},
        "CITY::gn::2644726": {"display_name": {"en": "Leatherhead", "zh": "莱瑟希德"}},
        "CITY::gn::2644737": {"display_name": {"en": "Royal Leamington Spa", "zh": "皇家利明顿温泉"}},
        "CITY::gn::2644849": {"display_name": {"en": "Larne", "zh": "拉恩"}},
        "CITY::gn::2644853": {"display_name": {"en": "Larkhall", "zh": "拉克豪尔"}},
        "CITY::gn::2644972": {"display_name": {"en": "Lancaster", "zh": "兰开斯特"}},
        "CITY::gn::2645261": {"display_name": {"en": "Kirkintilloch", "zh": "柯金蒂洛赫"}},
        "CITY::gn::2645298": {"display_name": {"en": "Kirkcaldy", "zh": "柯科迪"}},
        "CITY::gn::2645309": {"display_name": {"en": "Kirkby in Ashfield", "zh": "柯克比"}},
        "CITY::gn::2645313": {"display_name": {"en": "Kirkby", "zh": "柯克比"}},
        "CITY::gn::2645347": {"display_name": {"en": "Kippax", "zh": "奇普帕斯"}},
        "CITY::gn::2645418": {"display_name": {"en": "Kingswood", "zh": "金斯伍德"}},
        "CITY::gn::2645420": {"display_name": {"en": "Kingswinford", "zh": "金斯温福德"}},
        "CITY::gn::2645456": {"display_name": {"en": "King's Lynn", "zh": "金斯林"}},
        "CITY::gn::2645541": {"display_name": {"en": "Kilwinning", "zh": "基尔温宁"}},
        "CITY::gn::2645605": {"display_name": {"en": "Kilmarnock", "zh": "基尔马诺克"}},
        "CITY::gn::2645721": {"display_name": {"en": "Kidsgrove", "zh": "基兹格罗夫"}},
        "CITY::gn::2645722": {"display_name": {"en": "Kidlington", "zh": "奇丁顿"}},
        "CITY::gn::2645724": {"display_name": {"en": "Kidderminster", "zh": "基德明斯特"}},
        "CITY::gn::2645733": {"display_name": {"en": "Keynsham", "zh": "凯恩舍姆"}},
        "CITY::gn::2645753": {"display_name": {"en": "Kettering", "zh": "凯特林"}},
        "CITY::gn::2645822": {"display_name": {"en": "Kenilworth", "zh": "凯尼尔沃思"}},
        "CITY::gn::2645826": {"display_name": {"en": "Kendal", "zh": "肯德尔"}},
        "CITY::gn::2645831": {"display_name": {"en": "Kempston", "zh": "坎普斯顿"}},
        "CITY::gn::2645889": {"display_name": {"en": "Keighley", "zh": "基斯利"}},
        "CITY::gn::2645951": {"display_name": {"en": "Johnstone", "zh": "约翰斯通"}},
        "CITY::gn::2645972": {"display_name": {"en": "Jarrow", "zh": "雅罗"}},
        "CITY::gn::2646003": {"display_name": {"en": "Islington", "zh": "伊斯灵顿"}},
        "CITY::gn::2646004": {"display_name": {"en": "Isleworth", "zh": "艾尔沃思"}},
        "CITY::gn::2646032": {"display_name": {"en": "Irvine", "zh": "欧文"}},
        "CITY::gn::2646042": {"display_name": {"en": "Irlam", "zh": "埃尔兰姆"}},
        "CITY::gn::2646274": {"display_name": {"en": "Ilkeston", "zh": "伊肯斯顿"}},
        "CITY::gn::2646277": {"display_name": {"en": "Ilford", "zh": "伊尔福德"}},
        "CITY::gn::2646317": {"display_name": {"en": "Hythe", "zh": "海斯"}},
        "CITY::gn::2646327": {"display_name": {"en": "Hyde", "zh": "海德"}},
        "CITY::gn::2646329": {"display_name": {"en": "Huyton", "zh": "海顿"}},
        "CITY::gn::2646393": {"display_name": {"en": "Huntingdon", "zh": "亨廷登"}},
        "CITY::gn::2646434": {"display_name": {"en": "Humberstone", "zh": "亨伯斯通"}},
        "CITY::gn::2646458": {"display_name": {"en": "Huddersfield", "zh": "哈德斯菲尔德"}},
        "CITY::gn::2646460": {"display_name": {"en": "Hucknall", "zh": "哈克诺"}},
        "CITY::gn::2646471": {"display_name": {"en": "Hoyland Nether", "zh": "下霍伊兰"}},
        "CITY::gn::2646504": {"display_name": {"en": "Hove", "zh": "霍夫"}},
        "CITY::gn::2646517": {"display_name": {"en": "Hounslow", "zh": "豪恩斯洛"}},
        "CITY::gn::2646525": {"display_name": {"en": "Houghton-Le-Spring", "zh": "霍顿勒斯普林"}},
        "CITY::gn::2646542": {"display_name": {"en": "Horwich", "zh": "霍里奇"}},
        "CITY::gn::2646557": {"display_name": {"en": "Horsham", "zh": "霍舍姆"}},
        "CITY::gn::2646558": {"display_name": {"en": "Horsforth", "zh": "霍斯福斯"}},
        "CITY::gn::2646606": {"display_name": {"en": "Horley", "zh": "霍尔雷"}},
        "CITY::gn::2646653": {"display_name": {"en": "Hook", "zh": "胡克"}},
        "CITY::gn::2646807": {"display_name": {"en": "Hoddesdon", "zh": "霍兹登"}},
        "CITY::gn::2646826": {"display_name": {"en": "Hitchin", "zh": "希钦"}},
        "CITY::gn::2646862": {"display_name": {"en": "Hindley", "zh": "亨德雷"}},
        "CITY::gn::2646867": {"display_name": {"en": "Hinckley", "zh": "辛克雷"}},
        "CITY::gn::2646914": {"display_name": {"en": "High Wycombe", "zh": "海威科姆"}},
        "CITY::gn::2646976": {"display_name": {"en": "Highbury", "zh": "海布里"}},
        "CITY::gn::2646979": {"display_name": {"en": "High Blantyre", "zh": "上布兰泰尔"}},
        "CITY::gn::2647001": {"display_name": {"en": "Heysham", "zh": "希舍姆"}},
        "CITY::gn::2647026": {"display_name": {"en": "Heswall", "zh": "赫斯瓦尔"}},
        "CITY::gn::2647027": {"display_name": {"en": "Heston", "zh": "海斯顿"}},
        "CITY::gn::2647044": {"display_name": {"en": "Hertford", "zh": "哈特福"}},
        "CITY::gn::2647057": {"display_name": {"en": "Herne Bay", "zh": "赫恩湾"}},
        "CITY::gn::2647074": {"display_name": {"en": "Hereford", "zh": "赫里福德"}},
        "CITY::gn::2647138": {"display_name": {"en": "Hemel Hempstead", "zh": "赫默尔亨普斯特德"}},
        "CITY::gn::2647209": {"display_name": {"en": "Hebburn", "zh": "赫伯恩"}},
        "CITY::gn::2647227": {"display_name": {"en": "Heanor", "zh": "希诺"}},
        "CITY::gn::2647246": {"display_name": {"en": "Hazel Grove", "zh": "黑泽尔格罗夫"}},
        "CITY::gn::2647248": {"display_name": {"en": "Haywards Heath", "zh": "海沃兹希思"}},
        "CITY::gn::2647261": {"display_name": {"en": "Hayes", "zh": "海斯"}},
        "CITY::gn::2647262": {"display_name": {"en": "Hayes", "zh": "海斯"}},
        "CITY::gn::2647265": {"display_name": {"en": "Haydock", "zh": "海多克"}},
        "CITY::gn::2647303": {"display_name": {"en": "Hawarden", "zh": "哈沃尔登"}},
        "CITY::gn::2647310": {"display_name": {"en": "Haverhill", "zh": "哈福希尔"}},
        "CITY::gn::2647317": {"display_name": {"en": "Havant", "zh": "哈文特"}},
        "CITY::gn::2647349": {"display_name": {"en": "Hatfield", "zh": "哈特菲尔德"}},
        "CITY::gn::2647356": {"display_name": {"en": "Hastings", "zh": "海斯廷斯"}},
        "CITY::gn::2647363": {"display_name": {"en": "Haslingden", "zh": "哈斯灵登"}},
        "CITY::gn::2647383": {"display_name": {"en": "Harwich", "zh": "哈维奇"}},
        "CITY::gn::2647398": {"display_name": {"en": "Hartley", "zh": "哈特利"}},
        "CITY::gn::2647400": {"display_name": {"en": "Hartlepool", "zh": "哈特尔普尔"}},
        "CITY::gn::2647425": {"display_name": {"en": "Harrow", "zh": "哈罗"}},
        "CITY::gn::2647428": {"display_name": {"en": "Harrogate", "zh": "哈罗盖特"}},
        "CITY::gn::2647451": {"display_name": {"en": "Harpenden", "zh": "哈彭登"}},
        "CITY::gn::2647461": {"display_name": {"en": "Harlow", "zh": "哈洛"}},
        "CITY::gn::2647468": {"display_name": {"en": "Harlesden", "zh": "哈利斯登"}},
        "CITY::gn::2647514": {"display_name": {"en": "Hanworth", "zh": "汉沃思"}},
        "CITY::gn::2647550": {"display_name": {"en": "Hampton", "zh": "汉普顿"}},
        "CITY::gn::2647570": {"display_name": {"en": "Hamilton", "zh": "哈密尔顿"}},
        "CITY::gn::2647632": {"display_name": {"en": "Halifax", "zh": "哈利法克斯"}},
        "CITY::gn::2647637": {"display_name": {"en": "Halewood", "zh": "黑尔伍德"}},
        "CITY::gn::2647639": {"display_name": {"en": "Halesowen", "zh": "哈尔斯奥文"}},
        "CITY::gn::2647644": {"display_name": {"en": "Hale", "zh": "黑尔"}},
        "CITY::gn::2647655": {"display_name": {"en": "Hailsham", "zh": "海尔舍姆"}},
        "CITY::gn::2647679": {"display_name": {"en": "Hadleigh", "zh": "哈德利"}},
        "CITY::gn::2647784": {"display_name": {"en": "Guiseley", "zh": "盖斯利"}},
        "CITY::gn::2647785": {"display_name": {"en": "Guisborough", "zh": "基斯堡"}},
        "CITY::gn::2647793": {"display_name": {"en": "Guildford", "zh": "吉尔福德"}},
        "CITY::gn::2647837": {"display_name": {"en": "Grove", "zh": "格罗夫"}},
        "CITY::gn::2647878": {"display_name": {"en": "Grimsby", "zh": "格里姆斯比"}},
        "CITY::gn::2647937": {"display_name": {"en": "Greenwich", "zh": "格林威治"}},
        "CITY::gn::2647972": {"display_name": {"en": "Greenford", "zh": "格林福德"}},
        "CITY::gn::2647984": {"display_name": {"en": "Great Yarmouth", "zh": "大雅茅斯"}},
        "CITY::gn::2647985": {"display_name": {"en": "Great Wyrley", "zh": "大威尔雷"}},
        "CITY::gn::2648026": {"display_name": {"en": "Great Sankey", "zh": "大珊奇"}},
        "CITY::gn::2648063": {"display_name": {"en": "Great Malvern", "zh": "大莫尔文"}},
        "CITY::gn::2648182": {"display_name": {"en": "Grays", "zh": "格雷斯"}},
        "CITY::gn::2648187": {"display_name": {"en": "Gravesend", "zh": "格雷夫森德"}},
        "CITY::gn::2648208": {"display_name": {"en": "Grantham", "zh": "格兰瑟姆"}},
        "CITY::gn::2648215": {"display_name": {"en": "Grangemouth", "zh": "格兰奇茅斯"}},
        "CITY::gn::2648272": {"display_name": {"en": "Gosport", "zh": "戈斯波特"}},
        "CITY::gn::2648273": {"display_name": {"en": "Gosforth", "zh": "戈斯福斯"}},
        "CITY::gn::2648290": {"display_name": {"en": "Gorseinon", "zh": "戈赛嫰"}},
        "CITY::gn::2648319": {"display_name": {"en": "Goole", "zh": "古尔"}},
        "CITY::gn::2648356": {"display_name": {"en": "Golborne", "zh": "高博恩"}},
        "CITY::gn::2648372": {"display_name": {"en": "Godalming", "zh": "戈德尔明"}},
        "CITY::gn::2648404": {"display_name": {"en": "Gloucester", "zh": "格洛斯特"}},
        "CITY::gn::2648405": {"display_name": {"en": "Glossop", "zh": "格洛索普"}},
        "CITY::gn::2648438": {"display_name": {"en": "Glenrothes", "zh": "格伦罗西斯"}},
        "CITY::gn::2648448": {"display_name": {"en": "Glen Parva", "zh": "格伦帕瓦"}},
        "CITY::gn::2648657": {"display_name": {"en": "Gillingham", "zh": "吉灵厄姆"}},
        "CITY::gn::2648728": {"display_name": {"en": "Gelligaer", "zh": "格利盖尔"}},
        "CITY::gn::2648773": {"display_name": {"en": "Gateshead", "zh": "盖茨黑德"}},
        "CITY::gn::2648827": {"display_name": {"en": "Garston", "zh": "格尔斯顿"}},
        "CITY::gn::2648945": {"display_name": {"en": "Gainsborough", "zh": "根斯堡"}},
        "CITY::gn::2648970": {"display_name": {"en": "Fylde", "zh": "法尔德"}},
        "CITY::gn::2648988": {"display_name": {"en": "Fulwood", "zh": "富尔伍德"}},
        "CITY::gn::2648997": {"display_name": {"en": "Fulham", "zh": "富勒姆"}},
        "CITY::gn::2649024": {"display_name": {"en": "Frome", "zh": "弗罗姆"}},
        "CITY::gn::2649049": {"display_name": {"en": "Frinton-on-Sea", "zh": "滨海弗林顿"}},
        "CITY::gn::2649055": {"display_name": {"en": "Friern Barnet", "zh": "弗里恩巴尼特"}},
        "CITY::gn::2649198": {"display_name": {"en": "Formby", "zh": "佛安姆比"}},
        "CITY::gn::2649258": {"display_name": {"en": "Folkestone", "zh": "福克斯通"}},
        "CITY::gn::2649301": {"display_name": {"en": "Flint", "zh": "弗林特"}},
        "CITY::gn::2649312": {"display_name": {"en": "Fleetwood", "zh": "费利伍德"}},
        "CITY::gn::2649322": {"display_name": {"en": "Fleet", "zh": "费利特"}},
        "CITY::gn::2649441": {"display_name": {"en": "Finchley", "zh": "芬奇利"}},
        "CITY::gn::2649571": {"display_name": {"en": "Feltham", "zh": "菲尔顿"}},
        "CITY::gn::2649578": {"display_name": {"en": "Felling", "zh": "费灵"}},
        "CITY::gn::2649579": {"display_name": {"en": "Felixstowe", "zh": "费利克斯托"}},
        "CITY::gn::2649610": {"display_name": {"en": "Fazakerley", "zh": "法扎克利"}},
        "CITY::gn::2649622": {"display_name": {"en": "Faversham", "zh": "菲佛舍姆"}},
        "CITY::gn::2649650": {"display_name": {"en": "Farnworth", "zh": "法恩沃思"}},
        "CITY::gn::2649660": {"display_name": {"en": "Farnham", "zh": "法纳姆"}},
        "CITY::gn::2649672": {"display_name": {"en": "Farnborough", "zh": "法恩伯勒"}},
        "CITY::gn::2649692": {"display_name": {"en": "Fareham", "zh": "费勒姆"}},
        "CITY::gn::2649715": {"display_name": {"en": "Falmouth", "zh": "法尔茅斯"}},
        "CITY::gn::2649723": {"display_name": {"en": "Falkirk", "zh": "福尔柯克"}},
        "CITY::gn::2649800": {"display_name": {"en": "Exmouth", "zh": "埃克斯茅斯"}},
        "CITY::gn::2649833": {"display_name": {"en": "Evesham", "zh": "伊夫舍姆"}},
        "CITY::gn::2649911": {"display_name": {"en": "Esher", "zh": "埃舍尔"}},
        "CITY::gn::2649957": {"display_name": {"en": "Epsom", "zh": "埃普索姆"}},
        "CITY::gn::2649996": {"display_name": {"en": "Enfield Lock", "zh": "恩菲尔德洛克"}},
        "CITY::gn::2649997": {"display_name": {"en": "Enfield Town", "zh": "恩菲尔德镇"}},
        "CITY::gn::2650004": {"display_name": {"en": "Emsworth", "zh": "埃姆斯沃思"}},
        "CITY::gn::2650023": {"display_name": {"en": "Ely", "zh": "伊利"}},
        "CITY::gn::2650042": {"display_name": {"en": "Eltham", "zh": "埃尔瑟姆"}},
        "CITY::gn::2650096": {"display_name": {"en": "Ellesmere Port Town", "zh": "埃尔斯米尔港"}},
        "CITY::gn::2650110": {"display_name": {"en": "Elland", "zh": "埃兰"}},
        "CITY::gn::2650122": {"display_name": {"en": "Elgin", "zh": "埃尔金"}},
        "CITY::gn::2650188": {"display_name": {"en": "Egham", "zh": "埃格姆"}},
        "CITY::gn::2650209": {"display_name": {"en": "Edmonton", "zh": "埃德蒙顿"}},
        "CITY::gn::2650278": {"display_name": {"en": "Eccles", "zh": "埃克尔斯"}},
        "CITY::gn::2650285": {"display_name": {"en": "Ebbw Vale", "zh": "埃布韦尔"}},
        "CITY::gn::2650309": {"display_name": {"en": "Eastwood", "zh": "伊斯特伍德"}},
        "CITY::gn::2650346": {"display_name": {"en": "Retford", "zh": "雷特福德"}},
        "CITY::gn::2650376": {"display_name": {"en": "East Molesey", "zh": "东莫尔西"}},
        "CITY::gn::2650396": {"display_name": {"en": "Eastleigh", "zh": "伊斯特利"}},
        "CITY::gn::2650405": {"display_name": {"en": "East Kilbride", "zh": "东基尔布莱德"}},
        "CITY::gn::2650435": {"display_name": {"en": "East Grinstead", "zh": "东格林斯特德"}},
        "CITY::gn::2650470": {"display_name": {"en": "East Dereham", "zh": "德瑞汉姆"}},
        "CITY::gn::2650497": {"display_name": {"en": "Eastbourne", "zh": "伊斯特本"}},
        "CITY::gn::2650628": {"display_name": {"en": "Durham", "zh": "达勒姆"}},
        "CITY::gn::2650657": {"display_name": {"en": "Dunstable", "zh": "邓斯特布尔"}},
        "CITY::gn::2650732": {"display_name": {"en": "Dunfermline", "zh": "邓弗姆林"}},
        "CITY::gn::2650802": {"display_name": {"en": "Dumbarton", "zh": "邓巴顿"}},
        "CITY::gn::2650815": {"display_name": {"en": "Dukinfield", "zh": "登金菲尔德"}},
        "CITY::gn::2650839": {"display_name": {"en": "Dudley", "zh": "达德利"}},
        "CITY::gn::2650962": {"display_name": {"en": "Droylsden", "zh": "德罗伊尔斯登"}},
        "CITY::gn::2650967": {"display_name": {"en": "Dronfield", "zh": "德朗菲尔德"}},
        "CITY::gn::2650983": {"display_name": {"en": "Droitwich", "zh": "德罗伊特威奇泉"}},
        "CITY::gn::2651095": {"display_name": {"en": "Dorking", "zh": "多尔金"}},
        "CITY::gn::2651101": {"display_name": {"en": "Dorchester", "zh": "多切斯特"}},
        "CITY::gn::2651123": {"display_name": {"en": "Doncaster", "zh": "唐卡斯特"}},
        "CITY::gn::2651241": {"display_name": {"en": "Dinnington", "zh": "丁宁顿"}},
        "CITY::gn::2651269": {"display_name": {"en": "Didcot", "zh": "迪高特镇"}},
        "CITY::gn::2651286": {"display_name": {"en": "Dewsbury", "zh": "迪斯伯里"}},
        "CITY::gn::2651294": {"display_name": {"en": "Devizes", "zh": "迪韦齐斯"}},
        "CITY::gn::2651347": {"display_name": {"en": "Derby", "zh": "德比"}},
        "CITY::gn::2651357": {"display_name": {"en": "Denton", "zh": "丹顿"}},
        "CITY::gn::2651468": {"display_name": {"en": "Deal", "zh": "迪尔"}},
        "CITY::gn::2651485": {"display_name": {"en": "Daventry", "zh": "达文特里"}},
        "CITY::gn::2651495": {"display_name": {"en": "Darwen", "zh": "达温"}},
        "CITY::gn::2651497": {"display_name": {"en": "Darton", "zh": "达顿"}},
        "CITY::gn::2651500": {"display_name": {"en": "Dartford", "zh": "达特福德"}},
        "CITY::gn::2651513": {"display_name": {"en": "Darlington", "zh": "达林顿"}},
        "CITY::gn::2651558": {"display_name": {"en": "Dalserf", "zh": "达尔瑟夫"}},
        "CITY::gn::2651621": {"display_name": {"en": "Dagenham", "zh": "达格纳姆"}},
        "CITY::gn::2651654": {"display_name": {"en": "Cwmbran", "zh": "昆布兰"}},
        "CITY::gn::2651715": {"display_name": {"en": "Cumbernauld", "zh": "坎伯诺尔德"}},
        "CITY::gn::2651817": {"display_name": {"en": "Croydon", "zh": "克罗伊登"}},
        "CITY::gn::2651831": {"display_name": {"en": "Crowthorne", "zh": "克罗索恩"}},
        "CITY::gn::2651852": {"display_name": {"en": "Crowborough", "zh": "克罗伯勒"}},
        "CITY::gn::2651984": {"display_name": {"en": "Cricklewood", "zh": "克里科伍德"}},
        "CITY::gn::2652002": {"display_name": {"en": "Crewe", "zh": "克鲁"}},
        "CITY::gn::2652053": {"display_name": {"en": "Crawley", "zh": "克劳利"}},
        "CITY::gn::2652095": {"display_name": {"en": "Cramlington", "zh": "克兰姆灵顿"}},
        "CITY::gn::2652191": {"display_name": {"en": "Cowley", "zh": "考利"}},
        "CITY::gn::2652204": {"display_name": {"en": "Cowes", "zh": "考乌斯"}},
        "CITY::gn::2652249": {"display_name": {"en": "Coulsdon", "zh": "科尔斯登"}},
        "CITY::gn::2652381": {"display_name": {"en": "Corby", "zh": "科尔比"}},
        "CITY::gn::2652437": {"display_name": {"en": "Consett", "zh": "康塞特"}},
        "CITY::gn::2652458": {"display_name": {"en": "Conisbrough", "zh": "科尼斯伯勒"}},
        "CITY::gn::2652464": {"display_name": {"en": "Congleton", "zh": "康格尔顿"}},
        "CITY::gn::2652513": {"display_name": {"en": "Colwyn Bay", "zh": "科尔温湾"}},
        "CITY::gn::2652544": {"display_name": {"en": "Colne", "zh": "科恩"}},
        "CITY::gn::2652586": {"display_name": {"en": "Coleraine", "zh": "科尔雷因"}},
        "CITY::gn::2652618": {"display_name": {"en": "Colchester", "zh": "科尔切斯特"}},
        "CITY::gn::2652622": {"display_name": {"en": "Coity", "zh": "科伊蒂"}},
        "CITY::gn::2652689": {"display_name": {"en": "Cobham", "zh": "科伯姆"}},
        "CITY::gn::2652696": {"display_name": {"en": "Coatbridge", "zh": "科特布里奇"}},
        "CITY::gn::2652698": {"display_name": {"en": "Coalville", "zh": "科尔维尔"}},
        "CITY::gn::2652730": {"display_name": {"en": "Clydebank", "zh": "克莱德班克"}},
        "CITY::gn::2652734": {"display_name": {"en": "Clydach", "zh": "克莱达克"}},
        "CITY::gn::2652861": {"display_name": {"en": "Clevedon", "zh": "克利夫登"}},
        "CITY::gn::2652885": {"display_name": {"en": "Cleethorpes", "zh": "克利索普斯"}},
        "CITY::gn::2652890": {"display_name": {"en": "Cleckheaton", "zh": "克莱克希顿"}},
        "CITY::gn::2652974": {"display_name": {"en": "Clacton-on-Sea", "zh": "滨海克拉克顿"}},
        "CITY::gn::2652995": {"display_name": {"en": "Cirencester", "zh": "赛伦塞斯特"}},
        "CITY::gn::2653075": {"display_name": {"en": "Christchurch", "zh": "克赖斯特彻奇"}},
        "CITY::gn::2653086": {"display_name": {"en": "Chorley", "zh": "乔利"}},
        "CITY::gn::2653121": {"display_name": {"en": "Chiswick", "zh": "奇斯威克"}},
        "CITY::gn::2653123": {"display_name": {"en": "Chislehurst", "zh": "奇斯尔赫斯特区"}},
        "CITY::gn::2653137": {"display_name": {"en": "Chipping Sodbury", "zh": "奇平索德伯里"}},
        "CITY::gn::2653144": {"display_name": {"en": "Chippenham", "zh": "奇彭纳姆"}},
        "CITY::gn::2653148": {"display_name": {"en": "Chingford", "zh": "钦福德"}},
        "CITY::gn::2653192": {"display_name": {"en": "Chichester", "zh": "奇切斯特"}},
        "CITY::gn::2653224": {"display_name": {"en": "Chester-le-Street", "zh": "切斯特勒斯特里特"}},
        "CITY::gn::2653225": {"display_name": {"en": "Chesterfield", "zh": "切斯特菲尔德"}},
        "CITY::gn::2653229": {"display_name": {"en": "Chessington", "zh": "切辛顿"}},
        "CITY::gn::2653232": {"display_name": {"en": "Cheshunt", "zh": "切森特"}},
        "CITY::gn::2653235": {"display_name": {"en": "Chesham", "zh": "切斯汉姆"}},
        "CITY::gn::2653256": {"display_name": {"en": "Chepstow", "zh": "切普斯托"}},
        "CITY::gn::2653261": {"display_name": {"en": "Cheltenham", "zh": "切尔滕纳姆"}},
        "CITY::gn::2653265": {"display_name": {"en": "Chelsea", "zh": "切尔西"}},
        "CITY::gn::2653266": {"display_name": {"en": "Chelmsford", "zh": "切姆斯福德"}},
        "CITY::gn::2653290": {"display_name": {"en": "Cheadle Hulme", "zh": "奇德尔休姆"}},
        "CITY::gn::2653305": {"display_name": {"en": "Chatham", "zh": "查塔姆"}},
        "CITY::gn::2653353": {"display_name": {"en": "Chapeltown", "zh": "查珀尔敦"}},
        "CITY::gn::2653393": {"display_name": {"en": "Chalfont Saint Peter", "zh": "查尔方特圣彼德"}},
        "CITY::gn::2653516": {"display_name": {"en": "Catford", "zh": "卡特福德"}},
        "CITY::gn::2653520": {"display_name": {"en": "Caterham", "zh": "凯特勒姆"}},
        "CITY::gn::2653558": {"display_name": {"en": "Castlereagh", "zh": "卡斯尔雷"}},
        "CITY::gn::2653584": {"display_name": {"en": "Castleford", "zh": "卡斯尔福德"}},
        "CITY::gn::2653634": {"display_name": {"en": "Carterton", "zh": "卡特顿"}},
        "CITY::gn::2653646": {"display_name": {"en": "Carshalton", "zh": "卡尔夏登"}},
        "CITY::gn::2653680": {"display_name": {"en": "Carrickfergus", "zh": "卡里克弗格斯"}},
        "CITY::gn::2653755": {"display_name": {"en": "Carmarthen", "zh": "卡马森"}},
        "CITY::gn::2653877": {"display_name": {"en": "Canterbury", "zh": "坎特伯雷"}},
        "CITY::gn::2653883": {"display_name": {"en": "Cannock", "zh": "坎诺克"}},
        "CITY::gn::2653935": {"display_name": {"en": "Cambuslang", "zh": "坎布斯朗"}},
        "CITY::gn::2653945": {"display_name": {"en": "Camborne", "zh": "坎博恩"}},
        "CITY::gn::2653947": {"display_name": {"en": "Camberley", "zh": "坎伯利"}},
        "CITY::gn::2653974": {"display_name": {"en": "Calne", "zh": "卡恩"}},
        "CITY::gn::2654089": {"display_name": {"en": "Caerphilly", "zh": "卡菲利"}},
        "CITY::gn::2654141": {"display_name": {"en": "Buxton", "zh": "巴克斯顿"}},
        "CITY::gn::2654179": {"display_name": {"en": "Bushey", "zh": "布希"}},
        "CITY::gn::2654186": {"display_name": {"en": "Bury St Edmunds", "zh": "圣埃德蒙兹伯里"}},
        "CITY::gn::2654187": {"display_name": {"en": "Bury", "zh": "伯里"}},
        "CITY::gn::2654200": {"display_name": {"en": "Burton upon Trent", "zh": "特伦特河畔伯顿"}},
        "CITY::gn::2654252": {"display_name": {"en": "Burntwood", "zh": "波恩特伍德"}},
        "CITY::gn::2654264": {"display_name": {"en": "Burnley", "zh": "伯恩利"}},
        "CITY::gn::2654269": {"display_name": {"en": "Burnham-on-Sea", "zh": "滨海班汉姆"}},
        "CITY::gn::2654308": {"display_name": {"en": "Burgess Hill", "zh": "伯吉斯希尔"}},
        "CITY::gn::2654394": {"display_name": {"en": "Buckley", "zh": "布克雷"}},
        "CITY::gn::2654450": {"display_name": {"en": "Brymbo", "zh": "布林博"}},
        "CITY::gn::2654480": {"display_name": {"en": "Broxburn", "zh": "布罗克斯本"}},
        "CITY::gn::2654490": {"display_name": {"en": "Brownhills", "zh": "布朗希尔斯"}},
        "CITY::gn::2654532": {"display_name": {"en": "Brough", "zh": "布拉夫"}},
        "CITY::gn::2654579": {"display_name": {"en": "Bromsgrove", "zh": "布罗姆斯格罗夫"}},
        "CITY::gn::2654635": {"display_name": {"en": "Broadstairs", "zh": "布罗德斯泰斯"}},
        "CITY::gn::2654663": {"display_name": {"en": "Brixham", "zh": "布里克瑟姆"}},
        "CITY::gn::2654668": {"display_name": {"en": "Briton Ferry", "zh": "布里顿费里"}},
        "CITY::gn::2654715": {"display_name": {"en": "Brighouse", "zh": "布里格豪斯"}},
        "CITY::gn::2654724": {"display_name": {"en": "Brierley Hill", "zh": "布赖尔利希尔"}},
        "CITY::gn::2654728": {"display_name": {"en": "Bridlington", "zh": "布里德灵顿"}},
        "CITY::gn::2654730": {"display_name": {"en": "Bridgwater", "zh": "桥水"}},
        "CITY::gn::2654755": {"display_name": {"en": "Bridgend", "zh": "布里真德"}},
        "CITY::gn::2654782": {"display_name": {"en": "Brentwood", "zh": "布伦特伍德"}},
        "CITY::gn::2654789": {"display_name": {"en": "Brent", "zh": "布伦特"}},
        "CITY::gn::2654814": {"display_name": {"en": "Bredbury", "zh": "布雷布利"}},
        "CITY::gn::2654859": {"display_name": {"en": "Braunstone", "zh": "布朗姆斯通镇"}},
        "CITY::gn::2654927": {"display_name": {"en": "Bramhall", "zh": "布拉姆霍尔"}},
        "CITY::gn::2654938": {"display_name": {"en": "Braintree", "zh": "布伦特里"}},
        "CITY::gn::2655009": {"display_name": {"en": "Bracknell", "zh": "布拉克内尔"}},
        "CITY::gn::2655076": {"display_name": {"en": "Bow", "zh": "鲍"}},
        "CITY::gn::2655138": {"display_name": {"en": "Boston", "zh": "波士顿"}},
        "CITY::gn::2655186": {"display_name": {"en": "Borehamwood", "zh": "博勒姆伍德"}},
        "CITY::gn::2655198": {"display_name": {"en": "Bootle", "zh": "布特尔"}},
        "CITY::gn::2655210": {"display_name": {"en": "Bonnyrigg", "zh": "邦尼里格"}},
        "CITY::gn::2655237": {"display_name": {"en": "Bolton", "zh": "博尔顿"}},
        "CITY::gn::2655262": {"display_name": {"en": "Bognor Regis", "zh": "博格诺里吉斯"}},
        "CITY::gn::2655315": {"display_name": {"en": "Blyth", "zh": "布莱希"}},
        "CITY::gn::2655329": {"display_name": {"en": "Bloxwich", "zh": "布洛克斯威奇"}},
        "CITY::gn::2655351": {"display_name": {"en": "Bletchley", "zh": "布莱奇利"}},
        "CITY::gn::2655438": {"display_name": {"en": "Blackwall", "zh": "布莱克沃尔"}},
        "CITY::gn::2655524": {"display_name": {"en": "Blackburn", "zh": "布莱克本"}},
        "CITY::gn::2655557": {"display_name": {"en": "Bishopstoke", "zh": "比索斯图克"}},
        "CITY::gn::2655562": {"display_name": {"en": "Bishops Stortford", "zh": "毕晓普斯托福德"}},
        "CITY::gn::2655582": {"display_name": {"en": "Bishopbriggs", "zh": "毕晓普布里格斯"}},
        "CITY::gn::2655583": {"display_name": {"en": "Bishop Auckland", "zh": "比硕普奥克兰"}},
        "CITY::gn::2655613": {"display_name": {"en": "Birkenhead", "zh": "伯肯黑德"}},
        "CITY::gn::2655642": {"display_name": {"en": "Bingley", "zh": "宾利"}},
        "CITY::gn::2655664": {"display_name": {"en": "Billingham", "zh": "比林汉姆"}},
        "CITY::gn::2655672": {"display_name": {"en": "Billericay", "zh": "比勒里基"}},
        "CITY::gn::2655689": {"display_name": {"en": "Biggleswade", "zh": "比格尔斯威德"}},
        "CITY::gn::2655708": {"display_name": {"en": "Biddulph", "zh": "比达尔夫"}},
        "CITY::gn::2655729": {"display_name": {"en": "Bicester", "zh": "比斯特镇"}},
        "CITY::gn::2655775": {"display_name": {"en": "Bexley", "zh": "贝克斯利"}},
        "CITY::gn::2655777": {"display_name": {"en": "Bexhill-on-Sea", "zh": "贝克斯希尔"}},
        "CITY::gn::2655785": {"display_name": {"en": "Beverley", "zh": "贝弗利"}},
        "CITY::gn::2655858": {"display_name": {"en": "Berkhamsted", "zh": "伯克翰斯德"}},
        "CITY::gn::2655882": {"display_name": {"en": "Bentley", "zh": "本特利"}},
        "CITY::gn::2655942": {"display_name": {"en": "Belper", "zh": "贝柏"}},
        "CITY::gn::2655952": {"display_name": {"en": "Bellshill", "zh": "贝尔斯希尔"}},
        "CITY::gn::2656031": {"display_name": {"en": "Bedworth", "zh": "贝德沃思"}},
        "CITY::gn::2656039": {"display_name": {"en": "Bedlington", "zh": "伯德灵顿"}},
        "CITY::gn::2656046": {"display_name": {"en": "Bedford", "zh": "贝德福德"}},
        "CITY::gn::2656065": {"display_name": {"en": "Beckenham", "zh": "贝肯纳姆"}},
        "CITY::gn::2656070": {"display_name": {"en": "Bebington", "zh": "贝宾顿"}},
        "CITY::gn::2656086": {"display_name": {"en": "Bearsden", "zh": "贝尔斯登"}},
        "CITY::gn::2656168": {"display_name": {"en": "Batley", "zh": "巴特利"}},
        "CITY::gn::2656169": {"display_name": {"en": "Bathgate", "zh": "巴斯盖特"}},
        "CITY::gn::2656192": {"display_name": {"en": "Basingstoke", "zh": "贝辛斯托克"}},
        "CITY::gn::2656194": {"display_name": {"en": "Basildon", "zh": "巴西尔登"}},
        "CITY::gn::2656196": {"display_name": {"en": "Basford", "zh": "巴斯福德"}},
        "CITY::gn::2656235": {"display_name": {"en": "Barry", "zh": "巴里"}},
        "CITY::gn::2656241": {"display_name": {"en": "Barrow-in-Furness", "zh": "巴罗因弗内斯"}},
        "CITY::gn::2656258": {"display_name": {"en": "Barrhead", "zh": "巴赫德"}},
        "CITY::gn::2656284": {"display_name": {"en": "Barnsley", "zh": "巴恩斯利"}},
        "CITY::gn::2656295": {"display_name": {"en": "Barnet", "zh": "巴尼特区"}},
        "CITY::gn::2656296": {"display_name": {"en": "Barnes", "zh": "巴恩斯"}},
        "CITY::gn::2656333": {"display_name": {"en": "Barking", "zh": "巴金"}},
        "CITY::gn::2656379": {"display_name": {"en": "Banstead", "zh": "班斯特德"}},
        "CITY::gn::2656396": {"display_name": {"en": "Bangor", "zh": "班戈"}},
        "CITY::gn::2656406": {"display_name": {"en": "Banbury", "zh": "班布利"}},
        "CITY::gn::2656407": {"display_name": {"en": "Banbridge", "zh": "班布里奇"}},
        "CITY::gn::2656490": {"display_name": {"en": "Ballymena", "zh": "巴利米纳"}},
        "CITY::gn::2656627": {"display_name": {"en": "Baildon", "zh": "白尔登"}},
        "CITY::gn::2656719": {"display_name": {"en": "Aylesbury", "zh": "艾尔斯伯里"}},
        "CITY::gn::2656847": {"display_name": {"en": "Atherton", "zh": "阿特尔顿"}},
        "CITY::gn::2656867": {"display_name": {"en": "Aston", "zh": "阿斯顿"}},
        "CITY::gn::2656915": {"display_name": {"en": "Ashton-under-Lyne", "zh": "阿什顿安德莱恩"}},
        "CITY::gn::2656918": {"display_name": {"en": "Ashton in Makerfield", "zh": "阿什顿-因马克菲尔德"}},
        "CITY::gn::2656946": {"display_name": {"en": "Ashington", "zh": "阿兴顿"}},
        "CITY::gn::2656954": {"display_name": {"en": "Ashford", "zh": "阿什福德"}},
        "CITY::gn::2656955": {"display_name": {"en": "Ashford", "zh": "阿什福德"}},
        "CITY::gn::2656992": {"display_name": {"en": "Ascot", "zh": "雅士谷"}},
        "CITY::gn::2657030": {"display_name": {"en": "Arnold", "zh": "阿诺德"}},
        "CITY::gn::2657215": {"display_name": {"en": "Arbroath", "zh": "阿布罗斯"}},
        "CITY::gn::2657255": {"display_name": {"en": "Antrim", "zh": "安特里姆"}},
        "CITY::gn::2657324": {"display_name": {"en": "Andover", "zh": "安多弗"}},
        "CITY::gn::2657337": {"display_name": {"en": "Ampthill", "zh": "安特希尔"}},
        "CITY::gn::2657345": {"display_name": {"en": "Ammanford", "zh": "安曼福特"}},
        "CITY::gn::2657356": {"display_name": {"en": "Amersham", "zh": "阿默舍姆"}},
        "CITY::gn::2657402": {"display_name": {"en": "Altrincham", "zh": "奥尔特灵厄姆"}},
        "CITY::gn::2657408": {"display_name": {"en": "Alton", "zh": "奥尔顿"}},
        "CITY::gn::2657471": {"display_name": {"en": "Alloa", "zh": "阿洛厄"}},
        "CITY::gn::2657508": {"display_name": {"en": "Alfreton", "zh": "埃尔弗莱顿"}},
        "CITY::gn::2657528": {"display_name": {"en": "Aldridge", "zh": "奥尔德里奇"}},
        "CITY::gn::2657540": {"display_name": {"en": "Aldershot", "zh": "奥尔德肖特"}},
        "CITY::gn::2657613": {"display_name": {"en": "Airdrie", "zh": "埃尔德里"}},
        "CITY::gn::2657658": {"display_name": {"en": "Adwick le Street", "zh": "阿德威克勒斯特里特"}},
        "CITY::gn::2657697": {"display_name": {"en": "Acton", "zh": "厄顿"}},
        "CITY::gn::2657703": {"display_name": {"en": "Acocks Green", "zh": "阿科克斯格林"}},
        "CITY::gn::2657770": {"display_name": {"en": "Accrington", "zh": "阿克宁顿"}},
        "CITY::gn::2657780": {"display_name": {"en": "Abingdon", "zh": "阿宾登"}},
        "CITY::gn::2657782": {"display_name": {"en": "Aberystwyth", "zh": "阿伯里斯特威斯"}},
        "CITY::gn::2657812": {"display_name": {"en": "Abergele", "zh": "阿贝尔格莱"}},
        "CITY::gn::2657835": {"display_name": {"en": "Aberdare", "zh": "阿伯代尔"}},
        "CITY::gn::2662149": {"display_name": {"en": "Ystad", "zh": "于斯塔德"}},
        "CITY::gn::2664050": {"display_name": {"en": "Västra Frölunda", "zh": "西弗勒伦达"}},
        "CITY::gn::2664203": {"display_name": {"en": "Västervik", "zh": "韦斯特维克"}},
        "CITY::gn::2664740": {"display_name": {"en": "Vasastaden", "zh": "瓦萨斯塔登"}},
        "CITY::gn::2664855": {"display_name": {"en": "Värnamo", "zh": "韦纳穆"}},
        "CITY::gn::2664996": {"display_name": {"en": "Varberg", "zh": "瓦尔贝里"}},
        "CITY::gn::2665171": {"display_name": {"en": "Vänersborg", "zh": "维纳什堡"}},
        "CITY::gn::2665452": {"display_name": {"en": "Vallentuna", "zh": "瓦伦蒂纳"}},
        "CITY::gn::2666238": {"display_name": {"en": "Upplands Väsby", "zh": "乌普兰斯韦斯比"}},
        "CITY::gn::2666670": {"display_name": {"en": "Uddevalla", "zh": "乌德瓦拉"}},
        "CITY::gn::2667094": {"display_name": {"en": "Tumba", "zh": "通巴"}},
        "CITY::gn::2667109": {"display_name": {"en": "Tullinge", "zh": "图灵厄"}},
        "CITY::gn::2667402": {"display_name": {"en": "Trelleborg", "zh": "特雷勒堡"}},
        "CITY::gn::2669772": {"display_name": {"en": "Täby", "zh": "泰比"}},
        "CITY::gn::2670879": {"display_name": {"en": "Sundbyberg", "zh": "松德比贝里"}},
        "CITY::gn::2674649": {"display_name": {"en": "Staffanstorp", "zh": "斯塔凡斯托普"}},
        "CITY::gn::2675397": {"display_name": {"en": "Solna", "zh": "索尔纳"}},
        "CITY::gn::2675408": {"display_name": {"en": "Sollentuna", "zh": "索伦蒂纳"}},
        "CITY::gn::2676176": {"display_name": {"en": "Södertälje", "zh": "南泰利耶"}},
        "CITY::gn::2676209": {"display_name": {"en": "Södermalm", "zh": "南城"}},
        "CITY::gn::2677234": {"display_name": {"en": "Skövde", "zh": "舍夫德"}},
        "CITY::gn::2680075": {"display_name": {"en": "Sandviken", "zh": "桑德维肯"}},
        "CITY::gn::2682484": {"display_name": {"en": "Rinkeby", "zh": "林克比"}},
        "CITY::gn::2683034": {"display_name": {"en": "Råsunda", "zh": "罗松达"}},
        "CITY::gn::2684395": {"display_name": {"en": "Partille", "zh": "帕蒂勒"}},
        "CITY::gn::2685828": {"display_name": {"en": "Östermalm", "zh": "厄斯特马尔姆"}},
        "CITY::gn::2686162": {"display_name": {"en": "Oskarshamn", "zh": "奥斯卡港"}},
        "CITY::gn::2688250": {"display_name": {"en": "Norrtälje", "zh": "诺尔泰利耶"}},
        "CITY::gn::2690170": {"display_name": {"en": "Nässjö", "zh": "奈舍"}},
        "CITY::gn::2690580": {"display_name": {"en": "Nacka", "zh": "纳卡"}},
        "CITY::gn::2690960": {"display_name": {"en": "Motala", "zh": "穆塔拉"}},
        "CITY::gn::2691440": {"display_name": {"en": "Mölnlycke", "zh": "默恩吕克"}},
        "CITY::gn::2691459": {"display_name": {"en": "Mölndal", "zh": "默恩达尔"}},
        "CITY::gn::2692475": {"display_name": {"en": "Märsta", "zh": "迈什塔"}},
        "CITY::gn::2693678": {"display_name": {"en": "Lund", "zh": "隆德"}},
        "CITY::gn::2693759": {"display_name": {"en": "Ludvika", "zh": "卢德维卡"}},
        "CITY::gn::2694560": {"display_name": {"en": "Ljungby", "zh": "永比"}},
        "CITY::gn::2696329": {"display_name": {"en": "Lidköping", "zh": "利德雪平"}},
        "CITY::gn::2696334": {"display_name": {"en": "Lidingö", "zh": "利丁厄"}},
        "CITY::gn::2696503": {"display_name": {"en": "Lerum", "zh": "莱鲁姆"}},
        "CITY::gn::2697720": {"display_name": {"en": "Landskrona", "zh": "兰斯克鲁纳"}},
        "CITY::gn::2698691": {"display_name": {"en": "Kungsholmen", "zh": "国王岛"}},
        "CITY::gn::2698729": {"display_name": {"en": "Kungsbacka", "zh": "孔斯巴卡"}},
        "CITY::gn::2698739": {"display_name": {"en": "Kungälv", "zh": "孔艾尔夫"}},
        "CITY::gn::2698767": {"display_name": {"en": "Kumla", "zh": "库姆拉"}},
        "CITY::gn::2699282": {"display_name": {"en": "Kristinehamn", "zh": "克里斯蒂娜港"}},
        "CITY::gn::2699791": {"display_name": {"en": "Köping", "zh": "雪平"}},
        "CITY::gn::2700839": {"display_name": {"en": "Kinna", "zh": "欣纳"}},
        "CITY::gn::2701223": {"display_name": {"en": "Katrineholm", "zh": "卡特琳娜霍尔姆"}},
        "CITY::gn::2701715": {"display_name": {"en": "Karlskoga", "zh": "卡尔斯库加"}},
        "CITY::gn::2701727": {"display_name": {"en": "Karlshamn", "zh": "卡尔斯港"}},
        "CITY::gn::2703396": {"display_name": {"en": "Jakobsberg", "zh": "雅各布斯贝里"}},
        "CITY::gn::2704136": {"display_name": {"en": "Huskvarna", "zh": "胡斯克瓦纳"}},
        "CITY::gn::2704613": {"display_name": {"en": "Hudiksvall", "zh": "胡迪克斯瓦尔"}},
        "CITY::gn::2704620": {"display_name": {"en": "Huddinge", "zh": "胡丁厄"}},
        "CITY::gn::2707399": {"display_name": {"en": "Hässleholm", "zh": "海斯勒霍尔姆"}},
        "CITY::gn::2707462": {"display_name": {"en": "Hässelby Villastad", "zh": "海塞尔比别墅城"}},
        "CITY::gn::2707953": {"display_name": {"en": "Haninge", "zh": "哈宁厄"}},
        "CITY::gn::2709628": {"display_name": {"en": "Gustavsberg", "zh": "古斯塔夫斯贝里"}},
        "CITY::gn::2712993": {"display_name": {"en": "Gamla Uppsala", "zh": "老乌普萨拉"}},
        "CITY::gn::2715568": {"display_name": {"en": "Falköping", "zh": "法尔雪平"}},
        "CITY::gn::2715573": {"display_name": {"en": "Falkenberg", "zh": "法尔肯贝里"}},
        "CITY::gn::2715946": {"display_name": {"en": "Eslöv", "zh": "埃斯勒夫"}},
        "CITY::gn::2715953": {"display_name": {"en": "Eskilstuna", "zh": "埃斯基尔斯蒂纳"}},
        "CITY::gn::2716166": {"display_name": {"en": "Enköping", "zh": "恩雪平"}},
        "CITY::gn::2718000": {"display_name": {"en": "Danderyd", "zh": "丹德吕德"}},
        "CITY::gn::2719111": {"display_name": {"en": "Bromma", "zh": "布罗马"}},
        "CITY::gn::2721259": {"display_name": {"en": "Boo", "zh": "布"}},
        "CITY::gn::2721946": {"display_name": {"en": "Björlanda", "zh": "比约兰达"}},
        "CITY::gn::2725201": {"display_name": {"en": "Årsta", "zh": "奥什塔"}},
        "CITY::gn::2725901": {"display_name": {"en": "Ängelholm", "zh": "恩厄尔霍尔姆"}},
        "CITY::gn::2726756": {"display_name": {"en": "Alingsås", "zh": "阿灵索斯"}},
        "CITY::gn::2727234": {"display_name": {"en": "Åkersberga", "zh": "奥克什贝里亚"}},
        "CITY::gn::2743493": {"display_name": {"en": "Zwijndrecht", "zh": "兹韦恩德雷赫特"}},
        "CITY::gn::2743608": {"display_name": {"en": "Zutphen", "zh": "聚特芬"}},
        "CITY::gn::2743856": {"display_name": {"en": "Zoetermeer", "zh": "祖特梅尔"}},
        "CITY::gn::2743949": {"display_name": {"en": "Zevenaar", "zh": "泽弗纳尔"}},
        "CITY::gn::2743977": {"display_name": {"en": "Zeist", "zh": "宰斯特"}},
        "CITY::gn::2743997": {"display_name": {"en": "Zeewolde", "zh": "泽沃德"}},
        "CITY::gn::2744042": {"display_name": {"en": "Zandvoort", "zh": "赞德福特"}},
        "CITY::gn::2744102": {"display_name": {"en": "Zaltbommel", "zh": "扎尔特博默尔"}},
        "CITY::gn::2744114": {"display_name": {"en": "Zaanstad", "zh": "赞斯塔德"}},
        "CITY::gn::2744118": {"display_name": {"en": "Zaandam", "zh": "赞丹"}},
        "CITY::gn::2744248": {"display_name": {"en": "Woerden", "zh": "武尔登"}},
        "CITY::gn::2744324": {"display_name": {"en": "Wisch", "zh": "维斯"}},
        "CITY::gn::2744332": {"display_name": {"en": "Winterswijk", "zh": "温特斯韦克"}},
        "CITY::gn::2744344": {"display_name": {"en": "Winschoten", "zh": "温斯霍滕"}},
        "CITY::gn::2744483": {"display_name": {"en": "Wijk bij Duurstede", "zh": "迪尔斯泰德附近韦克"}},
        "CITY::gn::2744514": {"display_name": {"en": "Wijchen", "zh": "韦亨"}},
        "CITY::gn::2744549": {"display_name": {"en": "Wierden", "zh": "维尔登"}},
        "CITY::gn::2744904": {"display_name": {"en": "Weesp", "zh": "韦斯普"}},
        "CITY::gn::2744911": {"display_name": {"en": "Weert", "zh": "韦尔特"}},
        "CITY::gn::2744991": {"display_name": {"en": "Wassenaar", "zh": "瓦瑟纳尔"}},
        "CITY::gn::2745088": {"display_name": {"en": "Wageningen", "zh": "瓦赫宁恩"}},
        "CITY::gn::2745096": {"display_name": {"en": "Waddinxveen", "zh": "瓦丁斯芬"}},
        "CITY::gn::2745123": {"display_name": {"en": "Waalwijk", "zh": "瓦尔韦克"}},
        "CITY::gn::2745154": {"display_name": {"en": "Vught", "zh": "菲赫特"}},
        "CITY::gn::2745301": {"display_name": {"en": "Voorschoten", "zh": "福尔斯霍滕"}},
        "CITY::gn::2745321": {"display_name": {"en": "Voorburg", "zh": "福尔堡"}},
        "CITY::gn::2745340": {"display_name": {"en": "Volendam", "zh": "福伦丹"}},
        "CITY::gn::2745392": {"display_name": {"en": "Vlissingen", "zh": "弗利辛恩"}},
        "CITY::gn::2745467": {"display_name": {"en": "Vlaardingen", "zh": "弗拉尔丁恩"}},
        "CITY::gn::2745580": {"display_name": {"en": "Vianen", "zh": "菲亚嫩"}},
        "CITY::gn::2745634": {"display_name": {"en": "Venray", "zh": "芬莱"}},
        "CITY::gn::2745641": {"display_name": {"en": "Venlo", "zh": "芬洛"}},
        "CITY::gn::2745673": {"display_name": {"en": "Velsen-Zuid", "zh": "南费尔森"}},
        "CITY::gn::2745677": {"display_name": {"en": "Velp", "zh": "费尔普"}},
        "CITY::gn::2745726": {"display_name": {"en": "Veghel", "zh": "费赫尔"}},
        "CITY::gn::2745774": {"display_name": {"en": "Veenendaal", "zh": "费嫩达尔"}},
        "CITY::gn::2745783": {"display_name": {"en": "Veendam", "zh": "芬丹"}},
        "CITY::gn::2745860": {"display_name": {"en": "Valkenswaard", "zh": "法尔肯斯瓦德"}},
        "CITY::gn::2745932": {"display_name": {"en": "Urk", "zh": "于尔克"}},
        "CITY::gn::2745973": {"display_name": {"en": "Uithoorn", "zh": "奥特霍伦"}},
        "CITY::gn::2746005": {"display_name": {"en": "Uden", "zh": "乌登"}},
        "CITY::gn::2746133": {"display_name": {"en": "Tubbergen", "zh": "图贝根"}},
        "CITY::gn::2746215": {"display_name": {"en": "Tongelre", "zh": "通赫尔勒"}},
        "CITY::gn::2746301": {"display_name": {"en": "Tilburg", "zh": "蒂尔堡"}},
        "CITY::gn::2746331": {"display_name": {"en": "Tiel", "zh": "蒂尔"}},
        "CITY::gn::2746420": {"display_name": {"en": "Terneuzen", "zh": "泰尔讷曾"}},
        "CITY::gn::2746504": {"display_name": {"en": "Tegelen", "zh": "泰赫伦"}},
        "CITY::gn::2746766": {"display_name": {"en": "Steenwijk", "zh": "斯滕韦克"}},
        "CITY::gn::2746804": {"display_name": {"en": "Steenbergen", "zh": "斯滕贝亨"}},
        "CITY::gn::2746839": {"display_name": {"en": "Staphorst", "zh": "斯塔普霍斯特"}},
        "CITY::gn::2746860": {"display_name": {"en": "Stadskanaal", "zh": "斯塔茨卡纳尔"}},
        "CITY::gn::2746932": {"display_name": {"en": "Spijkenisse", "zh": "斯派克尼瑟"}},
        "CITY::gn::2747034": {"display_name": {"en": "Soest", "zh": "索斯特"}},
        "CITY::gn::2747063": {"display_name": {"en": "Sneek", "zh": "斯内克"}},
        "CITY::gn::2747169": {"display_name": {"en": "Sliedrecht", "zh": "斯利德雷赫特"}},
        "CITY::gn::2747203": {"display_name": {"en": "Sittard", "zh": "锡塔德"}},
        "CITY::gn::2747227": {"display_name": {"en": "Sint-Oedenrode", "zh": "圣乌登罗德"}},
        "CITY::gn::2747364": {"display_name": {"en": "'s-Gravenzande", "zh": "斯赫拉芬赞德"}},
        "CITY::gn::2747584": {"display_name": {"en": "Schijndel", "zh": "什杰德尔"}},
        "CITY::gn::2747596": {"display_name": {"en": "Schiedam", "zh": "斯希丹"}},
        "CITY::gn::2747597": {"display_name": {"en": "Schiebroek", "zh": "斯希布鲁克"}},
        "CITY::gn::2747599": {"display_name": {"en": "Scheveningen", "zh": "斯赫弗宁恩"}},
        "CITY::gn::2747720": {"display_name": {"en": "Schagen", "zh": "斯哈亨"}},
        "CITY::gn::2747751": {"display_name": {"en": "Sassenheim", "zh": "萨森海姆"}},
        "CITY::gn::2747930": {"display_name": {"en": "Roosendaal", "zh": "罗森达尔"}},
        "CITY::gn::2748000": {"display_name": {"en": "Roermond", "zh": "鲁尔蒙德"}},
        "CITY::gn::2748076": {"display_name": {"en": "Rijswijk", "zh": "赖斯韦克"}},
        "CITY::gn::2748083": {"display_name": {"en": "Rijssen", "zh": "赖森"}},
        "CITY::gn::2748130": {"display_name": {"en": "Rijen", "zh": "赖恩"}},
        "CITY::gn::2748172": {"display_name": {"en": "Ridderkerk", "zh": "里德凯尔克"}},
        "CITY::gn::2748178": {"display_name": {"en": "Rhoon", "zh": "罗恩"}},
        "CITY::gn::2748185": {"display_name": {"en": "Rhenen", "zh": "雷嫩"}},
        "CITY::gn::2748371": {"display_name": {"en": "Raalte", "zh": "拉尔特"}},
        "CITY::gn::2748392": {"display_name": {"en": "Putten", "zh": "普滕"}},
        "CITY::gn::2748413": {"display_name": {"en": "Purmerend", "zh": "皮尔默伦德"}},
        "CITY::gn::2748591": {"display_name": {"en": "Pijnacker", "zh": "派恩阿克"}},
        "CITY::gn::2748729": {"display_name": {"en": "Papendrecht", "zh": "帕彭德雷赫特"}},
        "CITY::gn::2749182": {"display_name": {"en": "Oud-Beijerland", "zh": "旧拜耶兰"}},
        "CITY::gn::2749234": {"display_name": {"en": "Oss", "zh": "奥斯"}},
        "CITY::gn::2749450": {"display_name": {"en": "Oosterhout", "zh": "奥斯特豪特"}},
        "CITY::gn::2749604": {"display_name": {"en": "Ommoord", "zh": "奥莫尔德"}},
        "CITY::gn::2749644": {"display_name": {"en": "Oldenzaal", "zh": "奥尔登扎尔"}},
        "CITY::gn::2749680": {"display_name": {"en": "Oisterwijk", "zh": "奥斯特韦克"}},
        "CITY::gn::2749723": {"display_name": {"en": "Oegstgeest", "zh": "乌赫斯特海斯特"}},
        "CITY::gn::2749756": {"display_name": {"en": "Nunspeet", "zh": "宁斯佩特"}},
        "CITY::gn::2749780": {"display_name": {"en": "Nuenen", "zh": "纽南"}},
        "CITY::gn::2749800": {"display_name": {"en": "Nootdorp", "zh": "诺特多普"}},
        "CITY::gn::2749812": {"display_name": {"en": "Noordwijk-Binnen", "zh": "内诺德韦克"}},
        "CITY::gn::2750039": {"display_name": {"en": "Nijverdal", "zh": "奈弗达尔"}},
        "CITY::gn::2750053": {"display_name": {"en": "Nimwegen", "zh": "奈梅亨"}},
        "CITY::gn::2750065": {"display_name": {"en": "Nijkerk", "zh": "奈凯尔克"}},
        "CITY::gn::2750121": {"display_name": {"en": "Nieuw-Vennep", "zh": "新芬讷普"}},
        "CITY::gn::2750325": {"display_name": {"en": "Nieuwegein", "zh": "尼沃海恩"}},
        "CITY::gn::2750521": {"display_name": {"en": "Naarden", "zh": "纳尔登"}},
        "CITY::gn::2750523": {"display_name": {"en": "Naaldwijk", "zh": "纳尔德韦克"}},
        "CITY::gn::2750815": {"display_name": {"en": "Mijdrecht", "zh": "迈德雷赫特"}},
        "CITY::gn::2750884": {"display_name": {"en": "Middelharnis", "zh": "米德尔哈尼斯"}},
        "CITY::gn::2750939": {"display_name": {"en": "Merenwijk", "zh": "梅伦区"}},
        "CITY::gn::2750947": {"display_name": {"en": "Meppel", "zh": "梅珀尔"}},
        "CITY::gn::2751073": {"display_name": {"en": "Medemblik", "zh": "梅登布利克"}},
        "CITY::gn::2751285": {"display_name": {"en": "Maassluis", "zh": "马斯勒伊斯"}},
        "CITY::gn::2751316": {"display_name": {"en": "Maarssen", "zh": "马尔森"}},
        "CITY::gn::2751424": {"display_name": {"en": "Losser", "zh": "洛瑟尔"}},
        "CITY::gn::2751456": {"display_name": {"en": "Loon op Zand", "zh": "卢恩赞德"}},
        "CITY::gn::2751547": {"display_name": {"en": "Lisse", "zh": "利瑟"}},
        "CITY::gn::2751582": {"display_name": {"en": "Lindenholt", "zh": "林登霍尔特"}},
        "CITY::gn::2751651": {"display_name": {"en": "Lichtenvoorde", "zh": "利赫滕福德"}},
        "CITY::gn::2751687": {"display_name": {"en": "Leusden", "zh": "雷斯登"}},
        "CITY::gn::2751738": {"display_name": {"en": "Lelystad", "zh": "莱利斯塔德"}},
        "CITY::gn::2751771": {"display_name": {"en": "Leiderdorp", "zh": "莱德多普"}},
        "CITY::gn::2751773": {"display_name": {"en": "Leiden", "zh": "莱顿"}},
        "CITY::gn::2751808": {"display_name": {"en": "Leerdam", "zh": "莱尔丹"}},
        "CITY::gn::2751834": {"display_name": {"en": "Leek", "zh": "雷克"}},
        "CITY::gn::2752264": {"display_name": {"en": "Krimpen aan den IJssel", "zh": "艾瑟尔河畔克林彭"}},
        "CITY::gn::2752420": {"display_name": {"en": "Korrewegwijk", "zh": "科勒韦赫区"}},
        "CITY::gn::2752923": {"display_name": {"en": "Kerkrade", "zh": "科尔克拉德"}},
        "CITY::gn::2753010": {"display_name": {"en": "Katwijk aan Zee", "zh": "滨海卡特韦克"}},
        "CITY::gn::2753106": {"display_name": {"en": "Kampen", "zh": "坎彭"}},
        "CITY::gn::2753184": {"display_name": {"en": "Loopuytdorp", "zh": "洛普伊特村"}},
        "CITY::gn::2753355": {"display_name": {"en": "IJsselstein", "zh": "艾瑟尔斯泰恩"}},
        "CITY::gn::2753376": {"display_name": {"en": "IJmuiden", "zh": "艾默伊登"}},
        "CITY::gn::2753468": {"display_name": {"en": "Huizen", "zh": "赫伊曾"}},
        "CITY::gn::2753504": {"display_name": {"en": "Huissen", "zh": "赫伊森"}},
        "CITY::gn::2753638": {"display_name": {"en": "Hoorn", "zh": "霍伦"}},
        "CITY::gn::2753666": {"display_name": {"en": "Hoogvliet", "zh": "霍赫弗利特"}},
        "CITY::gn::2753706": {"display_name": {"en": "Hoogezand", "zh": "霍赫赞德"}},
        "CITY::gn::2753719": {"display_name": {"en": "Hoogeveen", "zh": "霍赫芬"}},
        "CITY::gn::2753801": {"display_name": {"en": "Hoofddorp", "zh": "霍夫多普"}},
        "CITY::gn::2753955": {"display_name": {"en": "Hoge Vucht", "zh": "上菲赫特"}},
        "CITY::gn::2753996": {"display_name": {"en": "Hoensbroek", "zh": "洪斯布鲁克"}},
        "CITY::gn::2754064": {"display_name": {"en": "Hilversum", "zh": "希尔弗瑟姆"}},
        "CITY::gn::2754073": {"display_name": {"en": "Hillegom", "zh": "希勒霍姆"}},
        "CITY::gn::2754394": {"display_name": {"en": "Hengelo", "zh": "亨厄洛"}},
        "CITY::gn::2754408": {"display_name": {"en": "Hendrik-Ido-Ambacht", "zh": "亨德里克-伊多-安巴赫特"}},
        "CITY::gn::2754447": {"display_name": {"en": "Helmond", "zh": "海尔蒙德"}},
        "CITY::gn::2754454": {"display_name": {"en": "Hellevoetsluis", "zh": "赫勒富茨劳斯"}},
        "CITY::gn::2754516": {"display_name": {"en": "Heiloo", "zh": "海洛"}},
        "CITY::gn::2754652": {"display_name": {"en": "Heerlen", "zh": "海尔伦"}},
        "CITY::gn::2754659": {"display_name": {"en": "Heerhugowaard", "zh": "海尔许霍瓦德"}},
        "CITY::gn::2754669": {"display_name": {"en": "Heerenveen", "zh": "海伦芬"}},
        "CITY::gn::2754692": {"display_name": {"en": "Heemstede", "zh": "海姆斯泰德"}},
        "CITY::gn::2754697": {"display_name": {"en": "Heemskerk", "zh": "海姆斯凯尔克"}},
        "CITY::gn::2754817": {"display_name": {"en": "Harlingen", "zh": "哈灵根"}},
        "CITY::gn::2754848": {"display_name": {"en": "Harderwijk", "zh": "哈尔德韦克"}},
        "CITY::gn::2754861": {"display_name": {"en": "Hardenberg", "zh": "哈登贝赫"}},
        "CITY::gn::2755030": {"display_name": {"en": "Haaksbergen", "zh": "哈克斯贝亨"}},
        "CITY::gn::2755123": {"display_name": {"en": "Groot IJsselmonde", "zh": "大艾瑟尔蒙德"}},
        "CITY::gn::2755272": {"display_name": {"en": "Groesbeek", "zh": "赫鲁斯贝克"}},
        "CITY::gn::2755420": {"display_name": {"en": "Gouda", "zh": "豪达"}},
        "CITY::gn::2755434": {"display_name": {"en": "Gorinchem", "zh": "霍林赫姆"}},
        "CITY::gn::2755464": {"display_name": {"en": "Goirle", "zh": "霍尔勒"}},
        "CITY::gn::2755476": {"display_name": {"en": "Goes", "zh": "胡斯"}},
        "CITY::gn::2755584": {"display_name": {"en": "Gennep", "zh": "亨讷普"}},
        "CITY::gn::2755605": {"display_name": {"en": "Gemert", "zh": "海默特"}},
        "CITY::gn::2755616": {"display_name": {"en": "Geleen", "zh": "赫伦"}},
        "CITY::gn::2755619": {"display_name": {"en": "Geldrop", "zh": "海尔德洛普"}},
        "CITY::gn::2755633": {"display_name": {"en": "Geldermalsen", "zh": "海尔德马尔森"}},
        "CITY::gn::2755669": {"display_name": {"en": "Geertruidenberg", "zh": "海特勒伊登贝赫"}},
        "CITY::gn::2756059": {"display_name": {"en": "Epe", "zh": "埃佩"}},
        "CITY::gn::2756071": {"display_name": {"en": "Enschede", "zh": "恩斯赫德"}},
        "CITY::gn::2756077": {"display_name": {"en": "Enkhuizen", "zh": "恩克赫伊森"}},
        "CITY::gn::2756136": {"display_name": {"en": "Emmen", "zh": "埃门"}},
        "CITY::gn::2756139": {"display_name": {"en": "Emmeloord", "zh": "埃默洛尔德"}},
        "CITY::gn::2756161": {"display_name": {"en": "Elst", "zh": "埃尔斯特"}},
        "CITY::gn::2756232": {"display_name": {"en": "Elburg", "zh": "埃尔堡"}},
        "CITY::gn::2756295": {"display_name": {"en": "Eibergen", "zh": "艾贝亨"}},
        "CITY::gn::2756342": {"display_name": {"en": "Eersel", "zh": "埃尔瑟尔"}},
        "CITY::gn::2756429": {"display_name": {"en": "Ede", "zh": "埃德"}},
        "CITY::gn::2756507": {"display_name": {"en": "Duiven", "zh": "杜伊文"}},
        "CITY::gn::2756559": {"display_name": {"en": "Dronten", "zh": "德龙滕"}},
        "CITY::gn::2756619": {"display_name": {"en": "Driebergen-Rijsenburg", "zh": "德里贝亨—赖森堡"}},
        "CITY::gn::2756644": {"display_name": {"en": "Drachten", "zh": "德拉赫滕"}},
        "CITY::gn::2756669": {"display_name": {"en": "Dordrecht", "zh": "多德雷赫特"}},
        "CITY::gn::2756723": {"display_name": {"en": "Dongen", "zh": "东根"}},
        "CITY::gn::2756767": {"display_name": {"en": "Doetinchem", "zh": "杜廷赫姆"}},
        "CITY::gn::2756888": {"display_name": {"en": "Diemen", "zh": "迪门"}},
        "CITY::gn::2756896": {"display_name": {"en": "Didam", "zh": "迪达姆"}},
        "CITY::gn::2756987": {"display_name": {"en": "Deventer", "zh": "代芬特尔"}},
        "CITY::gn::2757220": {"display_name": {"en": "Den Helder", "zh": "登海尔德"}},
        "CITY::gn::2757295": {"display_name": {"en": "De Meern", "zh": "德梅恩"}},
        "CITY::gn::2757340": {"display_name": {"en": "Delfzijl", "zh": "代尔夫宰尔"}},
        "CITY::gn::2757345": {"display_name": {"en": "Delft", "zh": "代尔夫特"}},
        "CITY::gn::2757850": {"display_name": {"en": "Dalfsen", "zh": "达尔夫森"}},
        "CITY::gn::2757872": {"display_name": {"en": "Culemborg", "zh": "屈伦博赫"}},
        "CITY::gn::2757890": {"display_name": {"en": "Cranendonck", "zh": "科兰恩东克"}},
        "CITY::gn::2757991": {"display_name": {"en": "Castricum", "zh": "卡斯特里克姆"}},
        "CITY::gn::2758012": {"display_name": {"en": "Capelle aan den IJssel", "zh": "艾瑟尔河畔卡佩勒"}},
        "CITY::gn::2758064": {"display_name": {"en": "Bussum", "zh": "布森"}},
        "CITY::gn::2758174": {"display_name": {"en": "Brunssum", "zh": "布林瑟姆"}},
        "CITY::gn::2758177": {"display_name": {"en": "Brummen", "zh": "布吕门"}},
        "CITY::gn::2758401": {"display_name": {"en": "Breda", "zh": "布雷达"}},
        "CITY::gn::2758460": {"display_name": {"en": "Boxtel", "zh": "博克斯特尔"}},
        "CITY::gn::2758547": {"display_name": {"en": "Boskoop", "zh": "博斯科普"}},
        "CITY::gn::2758587": {"display_name": {"en": "Borssele", "zh": "博尔瑟勒"}},
        "CITY::gn::2758598": {"display_name": {"en": "Borne", "zh": "博尔讷"}},
        "CITY::gn::2758765": {"display_name": {"en": "Bodegraven", "zh": "博德赫拉芬"}},
        "CITY::gn::2758831": {"display_name": {"en": "Blerick", "zh": "布莱里克"}},
        "CITY::gn::2758927": {"display_name": {"en": "Bilthoven", "zh": "比尔特霍芬"}},
        "CITY::gn::2758998": {"display_name": {"en": "Beverwijk", "zh": "贝弗韦克"}},
        "CITY::gn::2759016": {"display_name": {"en": "Beuningen", "zh": "贝宁根"}},
        "CITY::gn::2759040": {"display_name": {"en": "Best", "zh": "贝斯特"}},
        "CITY::gn::2759113": {"display_name": {"en": "Bergschenhoek", "zh": "贝赫森胡克"}},
        "CITY::gn::2759132": {"display_name": {"en": "Bergeyk", "zh": "贝赫艾克"}},
        "CITY::gn::2759145": {"display_name": {"en": "Bergen op Zoom", "zh": "贝亨奥普佐姆"}},
        "CITY::gn::2759154": {"display_name": {"en": "Bergen", "zh": "贝亨"}},
        "CITY::gn::2759178": {"display_name": {"en": "Benthuizen", "zh": "本特赫伊曾"}},
        "CITY::gn::2759197": {"display_name": {"en": "Bennekom", "zh": "本讷科姆"}},
        "CITY::gn::2759407": {"display_name": {"en": "Barneveld", "zh": "巴讷费尔德"}},
        "CITY::gn::2759426": {"display_name": {"en": "Barendrecht", "zh": "巴伦德雷赫特"}},
        "CITY::gn::2759544": {"display_name": {"en": "Baarn", "zh": "巴伦"}},
        "CITY::gn::2759631": {"display_name": {"en": "Assendelft", "zh": "阿森代尔夫特"}},
        "CITY::gn::2759706": {"display_name": {"en": "Apeldoorn", "zh": "阿珀尔多伦"}},
        "CITY::gn::2759798": {"display_name": {"en": "Amstelveen", "zh": "阿姆斯特尔芬"}},
        "CITY::gn::2759821": {"display_name": {"en": "Amersfoort", "zh": "阿默斯福特"}},
        "CITY::gn::2759875": {"display_name": {"en": "Alphen aan den Rijn", "zh": "莱茵河畔阿尔芬"}},
        "CITY::gn::2759879": {"display_name": {"en": "Almere Stad", "zh": "阿尔梅勒城区"}},
        "CITY::gn::2759887": {"display_name": {"en": "Almelo", "zh": "阿尔默洛"}},
        "CITY::gn::2759899": {"display_name": {"en": "Alkmaar", "zh": "阿尔克马尔"}},
        "CITY::gn::2759915": {"display_name": {"en": "Alblasserdam", "zh": "阿尔布拉瑟丹"}},
        "CITY::gn::2760123": {"display_name": {"en": "Aalten", "zh": "阿尔滕"}},
        "CITY::gn::2760134": {"display_name": {"en": "Aalsmeer", "zh": "阿尔斯梅尔"}},
        "CITY::gn::2960596": {"display_name": {"en": "Esch an der Alzette", "zh": "阿尔泽特河畔埃施"}},
        "CITY::gn::2960634": {"display_name": {"en": "Düdelingen", "zh": "迪德林根"}},
        "CITY::gn::2960964": {"display_name": {"en": "Wexford", "zh": "韦克斯福德"}},
        "CITY::gn::2961284": {"display_name": {"en": "Tallaght", "zh": "塔拉特"}},
        "CITY::gn::2961297": {"display_name": {"en": "Swords", "zh": "斯沃司"}},
        "CITY::gn::2961911": {"display_name": {"en": "Rathfarnham", "zh": "拉斯法奈姆"}},
        "CITY::gn::2962290": {"display_name": {"en": "Droichead Nua", "zh": "纽布里奇"}},
        "CITY::gn::2962308": {"display_name": {"en": "Navan", "zh": "纳文"}},
        "CITY::gn::2962334": {"display_name": {"en": "Naas", "zh": "内斯"}},
        "CITY::gn::2962361": {"display_name": {"en": "An Muileann gCearr", "zh": "马林加"}},
        "CITY::gn::2962725": {"display_name": {"en": "Malahide", "zh": "马拉海德"}},
        "CITY::gn::2962785": {"display_name": {"en": "Lucan", "zh": "卢肯"}},
        "CITY::gn::2962961": {"display_name": {"en": "Letterkenny", "zh": "莱特肯尼"}},
        "CITY::gn::2962974": {"display_name": {"en": "Leixlip", "zh": "莱克斯利普"}},
        "CITY::gn::2963848": {"display_name": {"en": "Greystones", "zh": "格雷斯通"}},
        "CITY::gn::2964303": {"display_name": {"en": "Finglas", "zh": "芬格拉斯"}},
        "CITY::gn::2964405": {"display_name": {"en": "Ennis", "zh": "恩尼斯"}},
        "CITY::gn::2964506": {"display_name": {"en": "Dun Laoghaire", "zh": "邓莱里"}},
        "CITY::gn::2964690": {"display_name": {"en": "Douglas", "zh": "道格拉斯"}},
        "CITY::gn::2965353": {"display_name": {"en": "Cluain Meala", "zh": "克朗梅尔"}},
        "CITY::gn::2965529": {"display_name": {"en": "Celbridge", "zh": "塞尔布里奇"}},
        "CITY::gn::2965715": {"display_name": {"en": "Carrigaline", "zh": "卡里格莱恩"}},
        "CITY::gn::2965768": {"display_name": {"en": "Carlow", "zh": "卡洛"}},
        "CITY::gn::2966022": {"display_name": {"en": "Bray", "zh": "布雷"}},
        "CITY::gn::2966110": {"display_name": {"en": "Blanchardstown", "zh": "布兰查斯顿"}},
        "CITY::gn::2966749": {"display_name": {"en": "Ballincollig", "zh": "巴林科利格"}},
        "CITY::gn::2966794": {"display_name": {"en": "Balbriggan", "zh": "巴尔布里根"}},
        "CITY::gn::3042091": {"display_name": {"en": "Saint Helier", "zh": "圣赫利尔"}},
        "CITY::gn::3042287": {"display_name": {"en": "Saint Peter Port", "zh": "圣彼得港"}},
        "CITY::gn::3133904": {"display_name": {"en": "Tromsdalen", "zh": "特罗姆斯谷"}},
        "CITY::gn::3134628": {"display_name": {"en": "Time", "zh": "蒂默"}},
        "CITY::gn::3136765": {"display_name": {"en": "Stjørdalshalsen", "zh": "斯彻达尔斯哈尔森"}},
        "CITY::gn::3140084": {"display_name": {"en": "Sarpsborg", "zh": "萨尔普斯堡"}},
        "CITY::gn::3140390": {"display_name": {"en": "Sandefjord", "zh": "桑讷菲尤尔"}},
        "CITY::gn::3142657": {"display_name": {"en": "Porsgrunn", "zh": "波什格伦"}},
        "CITY::gn::3147465": {"display_name": {"en": "Lillestrøm", "zh": "利勒斯特伦"}},
        "CITY::gn::3147698": {"display_name": {"en": "Levanger", "zh": "莱旺厄尔"}},
        "CITY::gn::3148129": {"display_name": {"en": "Larvik", "zh": "拉尔维克"}},
        "CITY::gn::3149312": {"display_name": {"en": "Kristiansund", "zh": "克里斯蒂安松"}},
        "CITY::gn::3149563": {"display_name": {"en": "Kongsberg", "zh": "孔斯贝格"}},
        "CITY::gn::3151770": {"display_name": {"en": "Horten", "zh": "霍尔滕"}},
        "CITY::gn::3154209": {"display_name": {"en": "Halden", "zh": "哈尔登"}},
        "CITY::gn::3155041": {"display_name": {"en": "Grimstad", "zh": "格里姆斯塔"}},
        "CITY::gn::3156529": {"display_name": {"en": "Fredrikstad", "zh": "腓特烈斯塔"}},
        "CITY::gn::3162657": {"display_name": {"en": "Asker", "zh": "阿斯克尔"}},
        "CITY::gn::3315278": {"display_name": {"en": "Sandyford", "zh": "桑迪福德"}},
        "CITY::gn::3345283": {"display_name": {"en": "Tonypandy", "zh": "汤尼潘帝"}},
        "CITY::gn::3345317": {"display_name": {"en": "Blackwood", "zh": "布莱克伍德"}},
        "CITY::gn::3345432": {"display_name": {"en": "Neston", "zh": "奈斯顿"}},
        "CITY::gn::3345437": {"display_name": {"en": "Camden Town", "zh": "康登镇"}},
        "CITY::gn::3345439": {"display_name": {"en": "Telford", "zh": "特尔福德"}},
        "CITY::gn::3345440": {"display_name": {"en": "Craigavon", "zh": "克雷加文"}},
        "CITY::gn::3383714": {"display_name": {"en": "Lelydorp", "zh": "莱利多普"}},
        "CITY::gn::3415212": {"display_name": {"en": "Kópavogur", "zh": "科帕沃于尔"}},
        "CITY::gn::3416706": {"display_name": {"en": "Hafnarfjörður", "zh": "哈夫纳夫约杜尔"}},
        "CITY::gn::603570": {"display_name": {"en": "Piteå", "zh": "皮特奥"}},
        "CITY::gn::606531": {"display_name": {"en": "Boden", "zh": "博登"}},
        "CITY::gn::630752": {"display_name": {"en": "Ylöjärvi", "zh": "于勒耶尔维"}},
        "CITY::gn::630768": {"display_name": {"en": "Ylivieska", "zh": "上维耶斯卡"}},
        "CITY::gn::631077": {"display_name": {"en": "Vuosaari", "zh": "沃岛"}},
        "CITY::gn::631707": {"display_name": {"en": "Vihti", "zh": "维赫蒂"}},
        "CITY::gn::632370": {"display_name": {"en": "Varkaus", "zh": "瓦尔考斯"}},
        "CITY::gn::632453": {"display_name": {"en": "Vantaa", "zh": "万塔"}},
        "CITY::gn::632542": {"display_name": {"en": "Vammala", "zh": "瓦马拉"}},
        "CITY::gn::632672": {"display_name": {"en": "Valkeakoski", "zh": "瓦尔凯阿科斯基"}},
        "CITY::gn::633591": {"display_name": {"en": "Tuusula", "zh": "图苏拉"}},
        "CITY::gn::634093": {"display_name": {"en": "Tornio", "zh": "托尔尼奥"}},
        "CITY::gn::635080": {"display_name": {"en": "Taka-Töölö", "zh": "后特勒"}},
        "CITY::gn::636947": {"display_name": {"en": "Siilinjärvi", "zh": "锡林耶尔维"}},
        "CITY::gn::637067": {"display_name": {"en": "Sibbo", "zh": "锡博"}},
        "CITY::gn::637219": {"display_name": {"en": "Seinäjoki", "zh": "塞伊奈约基"}},
        "CITY::gn::637948": {"display_name": {"en": "Salo", "zh": "萨洛"}},
        "CITY::gn::639406": {"display_name": {"en": "Riihimäki", "zh": "里希迈基"}},
        "CITY::gn::639734": {"display_name": {"en": "Rauma", "zh": "劳马"}},
        "CITY::gn::640124": {"display_name": {"en": "Raisio", "zh": "拉伊西奥"}},
        "CITY::gn::640276": {"display_name": {"en": "Raahe", "zh": "拉赫"}},
        "CITY::gn::641374": {"display_name": {"en": "Pitäjänmäki", "zh": "堂区山"}},
        "CITY::gn::641489": {"display_name": {"en": "Pirkkala", "zh": "皮尔卡拉"}},
        "CITY::gn::641869": {"display_name": {"en": "Pieksämäki", "zh": "皮耶克赛迈基"}},
        "CITY::gn::643487": {"display_name": {"en": "Oulunkylä", "zh": "奥卢村"}},
        "CITY::gn::643644": {"display_name": {"en": "Orimattila", "zh": "奥里马蒂拉"}},
        "CITY::gn::644171": {"display_name": {"en": "Nurmijärvi", "zh": "努尔米耶尔维"}},
        "CITY::gn::644450": {"display_name": {"en": "Nokia", "zh": "诺基亚"}},
        "CITY::gn::645211": {"display_name": {"en": "Naantali", "zh": "楠塔利"}},
        "CITY::gn::645691": {"display_name": {"en": "Munkkiniemi", "zh": "僧侣半岛"}},
        "CITY::gn::646218": {"display_name": {"en": "Mellunkylä", "zh": "梅伦屈莱"}},
        "CITY::gn::646421": {"display_name": {"en": "Matinkylä", "zh": "马廷屈莱"}},
        "CITY::gn::646723": {"display_name": {"en": "Mäntsälä", "zh": "曼采莱"}},
        "CITY::gn::647731": {"display_name": {"en": "Loimaa", "zh": "洛伊马"}},
        "CITY::gn::647751": {"display_name": {"en": "Lohja", "zh": "洛赫亚"}},
        "CITY::gn::648056": {"display_name": {"en": "Lieto", "zh": "列托"}},
        "CITY::gn::648232": {"display_name": {"en": "Leppävaara", "zh": "莱派瓦拉"}},
        "CITY::gn::648366": {"display_name": {"en": "Lempäälä", "zh": "伦派莱"}},
        "CITY::gn::648635": {"display_name": {"en": "Lauttasaari", "zh": "劳塔岛"}},
        "CITY::gn::648738": {"display_name": {"en": "Laukaa", "zh": "劳卡"}},
        "CITY::gn::649630": {"display_name": {"en": "Kirkkonummi", "zh": "基尔科努米"}},
        "CITY::gn::650095": {"display_name": {"en": "Kurikka", "zh": "库里卡"}},
        "CITY::gn::650946": {"display_name": {"en": "Kotka", "zh": "科特卡"}},
        "CITY::gn::651299": {"display_name": {"en": "Korsholm", "zh": "科什霍尔姆"}},
        "CITY::gn::651659": {"display_name": {"en": "Kontiolahti", "zh": "孔蒂奥拉赫蒂"}},
        "CITY::gn::652305": {"display_name": {"en": "Klaukkala", "zh": "克劳卡拉"}},
        "CITY::gn::653185": {"display_name": {"en": "Kerava", "zh": "凯拉瓦"}},
        "CITY::gn::653616": {"display_name": {"en": "Kauhava", "zh": "考哈瓦"}},
        "CITY::gn::654137": {"display_name": {"en": "Karhula", "zh": "卡尔胡拉"}},
        "CITY::gn::654440": {"display_name": {"en": "Kangasala", "zh": "坎加萨拉"}},
        "CITY::gn::6544881": {"display_name": {"en": "Amsterdam-Zuidoost", "zh": "阿姆斯特丹东南区"}},
        "CITY::gn::6545173": {"display_name": {"en": "Soho", "zh": "伦敦苏豪区"}},
        "CITY::gn::6545243": {"display_name": {"en": "Bayswater", "zh": "贝斯沃特"}},
        "CITY::gn::6545249": {"display_name": {"en": "Pimlico", "zh": "皮米里科"}},
        "CITY::gn::654706": {"display_name": {"en": "Kallio", "zh": "卡利奥"}},
        "CITY::gn::654899": {"display_name": {"en": "Kajaani", "zh": "卡亚尼"}},
        "CITY::gn::655130": {"display_name": {"en": "Kaarina", "zh": "卡里纳"}},
        "CITY::gn::655143": {"display_name": {"en": "Kaarela", "zh": "卡雷拉"}},
        "CITY::gn::6559327": {"display_name": {"en": "North Watford", "zh": "北沃特福德"}},
        "CITY::gn::655958": {"display_name": {"en": "Järvenpää", "zh": "耶尔文佩"}},
        "CITY::gn::656073": {"display_name": {"en": "Janakkala", "zh": "亚纳卡拉"}},
        "CITY::gn::656083": {"display_name": {"en": "Jämsä", "zh": "耶姆赛"}},
        "CITY::gn::656130": {"display_name": {"en": "Jakobstad", "zh": "雅各布斯塔德"}},
        "CITY::gn::656688": {"display_name": {"en": "Imatra", "zh": "伊马特拉"}},
        "CITY::gn::656820": {"display_name": {"en": "Iisalmi", "zh": "伊萨尔米"}},
        "CITY::gn::656913": {"display_name": {"en": "Hyvinkää", "zh": "许温凯"}},
        "CITY::gn::657530": {"display_name": {"en": "Hollola", "zh": "霍洛拉"}},
        "CITY::gn::657531": {"display_name": {"en": "Hollola", "zh": "霍洛拉"}},
        "CITY::gn::658120": {"display_name": {"en": "Hervanta", "zh": "海尔万塔"}},
        "CITY::gn::658132": {"display_name": {"en": "Herttoniemi", "zh": "海尔托半岛"}},
        "CITY::gn::658288": {"display_name": {"en": "Heinola", "zh": "黑诺拉"}},
        "CITY::gn::658629": {"display_name": {"en": "Haukipudas", "zh": "豪基普达斯"}},
        "CITY::gn::659169": {"display_name": {"en": "Hamina", "zh": "哈米纳"}},
        "CITY::gn::659717": {"display_name": {"en": "Haaga", "zh": "哈加"}},
        "CITY::gn::659935": {"display_name": {"en": "Forssa", "zh": "福尔萨"}},
        "CITY::gn::660158": {"display_name": {"en": "Espoo", "zh": "埃斯波"}},
        "CITY::gn::660407": {"display_name": {"en": "Laajasalo", "zh": "拉亚萨洛"}},
        "CITY::gn::661164": {"display_name": {"en": "Anjala", "zh": "安亚拉"}},
        "CITY::gn::6619708": {"display_name": {"en": "Majorna", "zh": "马约纳"}},
        "CITY::gn::6620293": {"display_name": {"en": "Yateley", "zh": "亚特利"}},
        "CITY::gn::6620355": {"display_name": {"en": "Bowthorpe", "zh": "鲍索普"}},
        "CITY::gn::6620360": {"display_name": {"en": "Hedge End", "zh": "黑德兹恩德"}},
        "CITY::gn::6620444": {"display_name": {"en": "Gerrards Cross", "zh": "杰拉兹克罗斯"}},
        "CITY::gn::662095": {"display_name": {"en": "Äänekoski", "zh": "艾内科斯基"}},
        "CITY::gn::6639623": {"display_name": {"en": "Erskine", "zh": "厄斯金恩"}},
        "CITY::gn::6640028": {"display_name": {"en": "Hale", "zh": "黑尔"}},
        "CITY::gn::6690572": {"display_name": {"en": "Kilburn", "zh": "基尔伯恩"}},
        "CITY::gn::6690583": {"display_name": {"en": "Chalk Farm", "zh": "乔克法姆"}},
        "CITY::gn::6690592": {"display_name": {"en": "Amersham on the Hill", "zh": "山上阿默舍姆"}},
        "CITY::gn::6690595": {"display_name": {"en": "Shadwell", "zh": "沙德韦尔"}},
        "CITY::gn::6690602": {"display_name": {"en": "Battersea", "zh": "巴特锡"}},
        "CITY::gn::6690824": {"display_name": {"en": "Tooting", "zh": "图廷"}},
        "CITY::gn::6690862": {"display_name": {"en": "South Croydon", "zh": "南克罗伊登"}},
        "CITY::gn::6690863": {"display_name": {"en": "Hornchurch", "zh": "霍恩彻奇"}},
        "CITY::gn::6690866": {"display_name": {"en": "Surbiton", "zh": "苏别顿"}},
        "CITY::gn::6690867": {"display_name": {"en": "Ewell", "zh": "尤厄尔"}},
        "CITY::gn::6690870": {"display_name": {"en": "Becontree", "zh": "贝肯翠"}},
        "CITY::gn::6690877": {"display_name": {"en": "Brixton", "zh": "布里克斯顿"}},
        "CITY::gn::6690989": {"display_name": {"en": "Bethnal Green", "zh": "贝斯纳尔格林"}},
        "CITY::gn::6691033": {"display_name": {"en": "Donaghmede", "zh": "多纳米德"}},
        "CITY::gn::6691219": {"display_name": {"en": "Failsworth", "zh": "费尔斯沃思"}},
        "CITY::gn::6691227": {"display_name": {"en": "Radcliffe", "zh": "拉德克利夫"}},
        "CITY::gn::6691235": {"display_name": {"en": "Heywood", "zh": "海伍德"}},
        "CITY::gn::6691246": {"display_name": {"en": "Old Trafford", "zh": "老特拉福德区"}},
        "CITY::gn::6691766": {"display_name": {"en": "Longsight", "zh": "朗赛特"}},
        "CITY::gn::6691884": {"display_name": {"en": "Heavitree", "zh": "希维特里"}},
        "CITY::gn::6691927": {"display_name": {"en": "Ferndown", "zh": "芬恩道恩"}},
        "CITY::gn::6692280": {"display_name": {"en": "Canary Wharf", "zh": "金丝雀码头"}},
        "CITY::gn::6692921": {"display_name": {"en": "Leytonstone", "zh": "莱顿斯通"}},
        "CITY::gn::6693007": {"display_name": {"en": "Earl Shilton", "zh": "厄尔诗尔顿"}},
        "CITY::gn::6693242": {"display_name": {"en": "Bordon", "zh": "博登"}},
        "CITY::gn::6693470": {"display_name": {"en": "Lytham St Annes", "zh": "莱萨姆圣安纳斯"}},
        "CITY::gn::6693771": {"display_name": {"en": "Hadley Wood", "zh": "哈德利伍德"}},
        "CITY::gn::6694222": {"display_name": {"en": "Muswell Hill", "zh": "马斯韦尔希尔"}},
        "CITY::gn::6695247": {"display_name": {"en": "Chapel Allerton", "zh": "阿勒顿堂区"}},
        "CITY::gn::6697759": {"display_name": {"en": "South Dublin", "zh": "南都柏林"}},
        "CITY::gn::6929992": {"display_name": {"en": "Berkel en Rodenrijs", "zh": "贝尔克尔与罗登赖斯"}},
        "CITY::gn::6940573": {"display_name": {"en": "Pohjois-Hervanta", "zh": "北海尔万塔"}},
        "CITY::gn::6941548": {"display_name": {"en": "Ypenburg", "zh": "伊彭堡"}},
        "CITY::gn::6947041": {"display_name": {"en": "Blackheath", "zh": "布莱克希斯"}},
        "CITY::gn::6947168": {"display_name": {"en": "Kempston Hardwick", "zh": "肯普斯顿哈德威克"}},
        "CITY::gn::6947756": {"display_name": {"en": "Mendip", "zh": "门迪普"}},
        "CITY::gn::6949461": {"display_name": {"en": "Indre By", "zh": "哥本哈根市中心"}},
        "CITY::gn::7118109": {"display_name": {"en": "Velserbroek", "zh": "费尔瑟布鲁克"}},
        "CITY::gn::7281603": {"display_name": {"en": "Manchester City Centre", "zh": "曼彻斯特市中心"}},
        "CITY::gn::7290015": {"display_name": {"en": "Lower Earley", "zh": "下厄利"}},
        "CITY::gn::7302130": {"display_name": {"en": "Bartley Green", "zh": "巴特利格林"}},
        "CITY::gn::7302137": {"display_name": {"en": "West Ealing", "zh": "西伊灵"}},
        "CITY::gn::7304427": {"display_name": {"en": "Tensta", "zh": "坦斯达"}},
        "CITY::gn::7521636": {"display_name": {"en": "Espoonlahti", "zh": "埃斯波湾"}},
        "CITY::gn::7535506": {"display_name": {"en": "Golders Green", "zh": "格德斯格林"}},
        "CITY::gn::7911271": {"display_name": {"en": "Canvey Island", "zh": "康维岛"}},
        "CITY::gn::7911309": {"display_name": {"en": "Pargas", "zh": "帕尔加斯"}},
        "CITY::gn::798763": {"display_name": {"en": "Viikki", "zh": "维吉"}},
        "CITY::gn::8063096": {"display_name": {"en": "Earlsfield", "zh": "厄尔斯菲尔德"}},
        "CITY::gn::8063574": {"display_name": {"en": "Old Swan", "zh": "老斯旺"}},
        "CITY::gn::8128721": {"display_name": {"en": "Peacehaven", "zh": "皮斯黑文"}},
        "CITY::gn::8198723": {"display_name": {"en": "Sastamala", "zh": "萨斯塔马拉"}},
        "CITY::gn::8224216": {"display_name": {"en": "Letchworth Garden City", "zh": "莱奇沃思"}},
        "CITY::gn::8224580": {"display_name": {"en": "Peckham", "zh": "佩卡姆"}},
        "CITY::gn::8224782": {"display_name": {"en": "Shirley", "zh": "雪莉"}},
        "CITY::gn::8224783": {"display_name": {"en": "Stanley", "zh": "斯丹雷"}},
        "CITY::gn::8299614": {"display_name": {"en": "Rossendale", "zh": "罗森代尔"}},
        "CITY::gn::8299615": {"display_name": {"en": "Thornton-Cleveleys", "zh": "桑顿-克利夫利斯"}},
        "CITY::gn::8299616": {"display_name": {"en": "Deeside", "zh": "迪赛德"}},
        "CITY::gn::8299617": {"display_name": {"en": "High Peak", "zh": "高峰区"}},
        "CITY::gn::8299619": {"display_name": {"en": "Hayling Island", "zh": "海灵岛"}},
        "CITY::gn::8315400": {"display_name": {"en": "Holloway", "zh": "霍洛韦"}},
        "CITY::gn::843404": {"display_name": {"en": "Olari", "zh": "奥拉里"}},
        "CITY::gn::847422": {"display_name": {"en": "Myyrmäki", "zh": "米尔迈基"}},
        "CITY::gn::847506": {"display_name": {"en": "Suutarila", "zh": "苏塔里拉"}},
        "CITY::gn::847507": {"display_name": {"en": "Suurmetsä", "zh": "苏尔梅采"}},
        "CITY::gn::8581595": {"display_name": {"en": "Harringay", "zh": "哈林盖区"}},
        "CITY::gn::8644037": {"display_name": {"en": "Reykjanesbær", "zh": "雷恰内斯拜尔"}},
        "CITY::ne::1159114705": {"display_name": {"en": "Falun", "zh": "法伦"}},
        "CITY::ne::1159116055": {"display_name": {"en": "Vossevangen", "zh": "沃瑟旺恩"}},
        "CITY::ne::1159117009": {"display_name": {"en": "Vänersborg", "zh": "维纳什堡"}},
        "CITY::ne::1159127323": {"display_name": {"en": "Omagh", "zh": "奥马"}},
        "CITY::ne::1159130855": {"display_name": {"en": "Viborg", "zh": "维堡"}},
        "CITY::ne::1159134095": {"display_name": {"en": "Bollnäs", "zh": "博尔奈斯"}},
        "CITY::ne::1159134133": {"display_name": {"en": "Skellefteå", "zh": "谢莱夫特奥"}},
        "CITY::ne::1159134137": {"display_name": {"en": "Visby", "zh": "维斯比"}},
        "CITY::ne::1159135051": {"display_name": {"en": "Perth", "zh": "珀斯"}},
        "CITY::ne::1159135085": {"display_name": {"en": "Hull", "zh": "赫尔"}},
        "CITY::ne::1159135089": {"display_name": {"en": "Derry", "zh": "德里"}},
        "CITY::ne::1159135093": {"display_name": {"en": "Lisburn", "zh": "利斯伯恩"}},
        "CITY::ne::1159135111": {"display_name": {"en": "Dumfries", "zh": "邓弗里斯"}},
        "CITY::ne::1159135115": {"display_name": {"en": "Scarborough", "zh": "斯卡伯勒"}},
        "CITY::ne::1159135241": {"display_name": {"en": "Norwich", "zh": "诺维奇"}},
        "CITY::ne::1159135295": {"display_name": {"en": "Brighton", "zh": "布莱顿"}},
        "CITY::ne::1159135309": {"display_name": {"en": "Portsmouth", "zh": "朴茨茅斯"}},
        "CITY::ne::1159135719": {"display_name": {"en": "Borås", "zh": "布罗斯"}},
        "CITY::ne::1159136315": {"display_name": {"en": "Harstad", "zh": "哈尔斯塔"}},
        "CITY::ne::1159143033": {"display_name": {"en": "Svendborg", "zh": "斯文堡"}},
        "CITY::ne::1159143049": {"display_name": {"en": "Ålborg", "zh": "奥尔堡"}},
        "CITY::ne::1159146057": {"display_name": {"en": "Oranjestad", "zh": "奥拉涅斯塔德"}},
        "CITY::ne::1159146159": {"display_name": {"en": "Kullorsuaq", "zh": "库洛尔苏阿克"}},
        "CITY::ne::1159146373": {"display_name": {"en": "Cardiff", "zh": "加的夫"}},
        "CITY::ne::1159146397": {"display_name": {"en": "Mo i Rana", "zh": "莫伊拉纳"}},
        "CITY::ne::1159146437": {"display_name": {"en": "Luxemburg", "zh": "卢森堡"}},
        "CITY::ne::1159146451": {"display_name": {"en": "Alta", "zh": "阿尔塔"}},
        "CITY::ne::1159147245": {"display_name": {"en": "Ittoqqortoormiit", "zh": "伊托科尔托米特"}},
        "CITY::ne::1159147259": {"display_name": {"en": "Nuussuaq", "zh": "努苏阿克"}},
        "CITY::ne::1159147885": {"display_name": {"en": "Umeå", "zh": "于默奥"}},
        "CITY::ne::1159148253": {"display_name": {"en": "Göteborg", "zh": "哥德堡"}},
        "CITY::ne::1159148699": {"display_name": {"en": "Århus", "zh": "奥胡斯"}},
        "CITY::ne::1159149401": {"display_name": {"en": "Sundsvall", "zh": "松兹瓦尔"}},
        "CITY::ne::1159149457": {"display_name": {"en": "Der Haag", "zh": "海牙"}},
        "CITY::ne::1159150641": {"display_name": {"en": "Drontheim", "zh": "德龙泰姆"}},
        "CITY::ne::1159151437": {"display_name": {"en": "København", "zh": "哥本哈根"}},
        "CITY::gn::10294260": {"display_name": {"en": "Stella", "zh": "斯泰拉"}},
        "CITY::gn::10295350": {"display_name": {"en": "San Carlo All'Arena", "zh": "圣卡洛阿莱纳"}},
        "CITY::gn::10861986": {"display_name": {"en": "Az Zulayl", "zh": "祖莱勒"}},
        "CITY::gn::11204413": {"display_name": {"en": "El Mourouj", "zh": "穆鲁杰"}},
        "CITY::gn::11204500": {"display_name": {"en": "Nuova Costantina", "zh": "新君士坦丁纳"}},
        "CITY::gn::11204573": {"display_name": {"en": "Ezzouhour", "zh": "祖胡尔"}},
        "CITY::gn::11257324": {"display_name": {"en": "Spinaceto", "zh": "斯皮纳切托"}},
        "CITY::gn::11288634": {"display_name": {"en": "Centro", "zh": "中心区"}},
        "CITY::gn::11288635": {"display_name": {"en": "Crocetta", "zh": "克罗切塔"}},
        "CITY::gn::11288638": {"display_name": {"en": "Santa Rita", "zh": "圣丽塔"}},
        "CITY::gn::11288639": {"display_name": {"en": "Mirafiori Sud", "zh": "南米拉菲奥里"}},
        "CITY::gn::11288640": {"display_name": {"en": "Cenisia", "zh": "切尼西亚"}},
        "CITY::gn::11288641": {"display_name": {"en": "Pozzo Strada", "zh": "波佐斯特拉达"}},
        "CITY::gn::11288647": {"display_name": {"en": "San Donato", "zh": "圣多纳托"}},
        "CITY::gn::11288649": {"display_name": {"en": "Parella", "zh": "帕雷拉"}},
        "CITY::gn::11288652": {"display_name": {"en": "Madonna di Campagna", "zh": "马多纳迪坎帕尼亚"}},
        "CITY::gn::11288653": {"display_name": {"en": "Lucento", "zh": "卢琴托"}},
        "CITY::gn::11288655": {"display_name": {"en": "Barriera di Milano", "zh": "巴列拉迪米拉诺"}},
        "CITY::gn::11288660": {"display_name": {"en": "Aurora", "zh": "奥罗拉区"}},
        "CITY::gn::11288662": {"display_name": {"en": "San Salvario", "zh": "圣萨尔瓦里奥"}},
        "CITY::gn::11288668": {"display_name": {"en": "Mirafiori Nord", "zh": "北米拉菲奥里"}},
        "CITY::gn::11747175": {"display_name": {"en": "Neapoli", "zh": "奈阿波利"}},
        "CITY::gn::11838094": {"display_name": {"en": "Brera", "zh": "布雷拉"}},
        "CITY::gn::12022803": {"display_name": {"en": "Adriano", "zh": "阿德里亚诺"}},
        "CITY::gn::12022944": {"display_name": {"en": "Chinatown", "zh": "唐人街"}},
        "CITY::gn::12022992": {"display_name": {"en": "Barriera di Lanzo", "zh": "巴列拉迪兰佐"}},
        "CITY::gn::12023195": {"display_name": {"en": "Campo di Marte", "zh": "坎波迪马尔泰"}},
        "CITY::gn::12037388": {"display_name": {"en": "Den Den", "zh": "登登"}},
        "CITY::gn::12037507": {"display_name": {"en": "Boumhel El Bassatine", "zh": "布姆赫勒巴萨廷"}},
        "CITY::gn::12070058": {"display_name": {"en": "Chiaia", "zh": "基艾亚"}},
        "CITY::gn::12070059": {"display_name": {"en": "Chiaiano", "zh": "基艾亚诺"}},
        "CITY::gn::12070060": {"display_name": {"en": "Vicaria", "zh": "维卡里亚"}},
        "CITY::gn::12070061": {"display_name": {"en": "San Ferdinando", "zh": "圣费迪南多"}},
        "CITY::gn::12070063": {"display_name": {"en": "Pendino", "zh": "彭迪诺"}},
        "CITY::gn::12070064": {"display_name": {"en": "Arenella", "zh": "阿雷内拉"}},
        "CITY::gn::12070065": {"display_name": {"en": "Avvocata", "zh": "阿沃卡塔"}},
        "CITY::gn::12070066": {"display_name": {"en": "Montecalvario", "zh": "蒙泰卡尔瓦里奥"}},
        "CITY::gn::12070067": {"display_name": {"en": "Scampia", "zh": "斯坎皮亚"}},
        "CITY::gn::12070069": {"display_name": {"en": "San Pietro a Patierno", "zh": "圣彼得罗阿帕蒂耶尔诺"}},
        "CITY::gn::12070070": {"display_name": {"en": "San Lorenzo", "zh": "圣洛伦佐"}},
        "CITY::gn::12188754": {"display_name": {"en": "Monte Rosello", "zh": "蒙泰罗塞洛"}},
        "CITY::gn::12188755": {"display_name": {"en": "Arcella", "zh": "阿尔切拉"}},
        "CITY::gn::12188855": {"display_name": {"en": "Casal de' Pazzi", "zh": "卡萨尔德帕齐"}},
        "CITY::gn::12188858": {"display_name": {"en": "Giardinetti-Tor Vergata", "zh": "贾尔迪内蒂-托尔韦尔加塔"}},
        "CITY::gn::12188859": {"display_name": {"en": "Casal Bertone", "zh": "卡萨尔贝尔托内"}},
        "CITY::gn::12212406": {"display_name": {"en": "Beled Hawo", "zh": "贝莱德哈沃"}},
        "CITY::gn::12319241": {"display_name": {"en": "Saint-Roch", "zh": "圣罗克"}},
        "CITY::gn::12319260": {"display_name": {"en": "Les Moulins", "zh": "莱穆兰"}},
        "CITY::gn::12326384": {"display_name": {"en": "District of Taher", "zh": "塔赫尔"}},
        "CITY::gn::12451089": {"display_name": {"en": "Al-'Ubur", "zh": "乌布尔"}},
        "CITY::gn::12640237": {"display_name": {"en": "Collo", "zh": "科洛"}},
        "CITY::gn::12640238": {"display_name": {"en": "Maatkas", "zh": "马阿特卡斯"}},
        "CITY::gn::12640239": {"display_name": {"en": "Sidi Amar", "zh": "西迪阿马尔"}},
        "CITY::gn::13132708": {"display_name": {"en": "Bembla et Mnara", "zh": "本卜拉与姆纳拉"}},
        "CITY::gn::13132710": {"display_name": {"en": "Mnihla", "zh": "姆尼赫拉"}},
        "CITY::gn::13132711": {"display_name": {"en": "Douar Hicher", "zh": "杜瓦尔希谢尔"}},
        "CITY::gn::13132712": {"display_name": {"en": "Ettadhamen", "zh": "塔达蒙"}},
        "CITY::gn::13286467": {"display_name": {"en": "Suwaylih", "zh": "苏韦利赫"}},
        "CITY::gn::13308373": {"display_name": {"en": "Dimtu", "zh": "迪姆图"}},
        "CITY::gn::13308374": {"display_name": {"en": "Badessa", "zh": "巴德萨"}},
        "CITY::gn::13308376": {"display_name": {"en": "Gununo", "zh": "古努诺"}},
        "CITY::gn::13308383": {"display_name": {"en": "Tebela", "zh": "特贝拉"}},
        "CITY::gn::13308387": {"display_name": {"en": "Shanto", "zh": "尚托"}},
        "CITY::gn::13561926": {"display_name": {"en": "Vanchiglietta", "zh": "万基列塔"}},
        "CITY::gn::13580310": {"display_name": {"en": "Plaine du Var", "zh": "瓦尔平原"}},
        "CITY::gn::162627": {"display_name": {"en": "Yabrud", "zh": "耶卜鲁德"}},
        "CITY::gn::163533": {"display_name": {"en": "Tallkalakh", "zh": "泰勒凯莱赫"}},
        "CITY::gn::163779": {"display_name": {"en": "Tallbisah", "zh": "泰勒比塞"}},
        "CITY::gn::164328": {"display_name": {"en": "Shaykh Miskin", "zh": "谢赫米斯金"}},
        "CITY::gn::165060": {"display_name": {"en": "Safita", "zh": "萨菲泰"}},
        "CITY::gn::165929": {"display_name": {"en": "Qatana", "zh": "盖泰纳"}},
        "CITY::gn::165997": {"display_name": {"en": "Jasim", "zh": "贾西姆"}},
        "CITY::gn::166365": {"display_name": {"en": "Nawa", "zh": "奈瓦"}},
        "CITY::gn::168668": {"display_name": {"en": "Kafr Laha", "zh": "卡夫尔拉哈"}},
        "CITY::gn::169113": {"display_name": {"en": "Jayrud", "zh": "杰鲁德"}},
        "CITY::gn::169372": {"display_name": {"en": "`Irbin", "zh": "伊尔宾"}},
        "CITY::gn::169897": {"display_name": {"en": "Harasta", "zh": "哈拉斯塔"}},
        "CITY::gn::170892": {"display_name": {"en": "Darayya", "zh": "德拉雅"}},
        "CITY::gn::170959": {"display_name": {"en": "Da'il", "zh": "达伊勒"}},
        "CITY::gn::171830": {"display_name": {"en": "Baniyas", "zh": "巴尼亚斯"}},
        "CITY::gn::172059": {"display_name": {"en": "Az Zabadani", "zh": "扎巴达尼"}},
        "CITY::gn::172349": {"display_name": {"en": "At Tall", "zh": "阿尔-泰勒"}},
        "CITY::gn::172469": {"display_name": {"en": "As Sanamayn", "zh": "塞奈迈因"}},
        "CITY::gn::172946": {"display_name": {"en": "Ar Rastan", "zh": "拉斯坦"}},
        "CITY::gn::173193": {"display_name": {"en": "An Nabk", "zh": "奈卜克"}},
        "CITY::gn::173312": {"display_name": {"en": "Al Qutayfah", "zh": "古泰法"}},
        "CITY::gn::173322": {"display_name": {"en": "Al Qusayr", "zh": "古赛尔"}},
        "CITY::gn::173361": {"display_name": {"en": "Al Qaryatayn", "zh": "盖尔亚廷"}},
        "CITY::gn::173598": {"display_name": {"en": "Al Kiswah", "zh": "基斯沃"}},
        "CITY::gn::173819": {"display_name": {"en": "Al Hirak", "zh": "希拉克"}},
        "CITY::gn::178077": {"display_name": {"en": "Wote", "zh": "沃特"}},
        "CITY::gn::181032": {"display_name": {"en": "Ruiru", "zh": "鲁依鲁"}},
        "CITY::gn::182880": {"display_name": {"en": "Nyamira", "zh": "尼亚米拉"}},
        "CITY::gn::184379": {"display_name": {"en": "Narok", "zh": "纳罗克"}},
        "CITY::gn::185131": {"display_name": {"en": "Mwala", "zh": "姆瓦拉"}},
        "CITY::gn::185579": {"display_name": {"en": "Murang'a", "zh": "穆兰加"}},
        "CITY::gn::186731": {"display_name": {"en": "Migori", "zh": "米戈利"}},
        "CITY::gn::187113": {"display_name": {"en": "Mbale", "zh": "姆巴莱"}},
        "CITY::gn::187269": {"display_name": {"en": "Matuga", "zh": "马图加"}},
        "CITY::gn::187896": {"display_name": {"en": "Mandera", "zh": "曼德拉"}},
        "CITY::gn::189386": {"display_name": {"en": "Limuru", "zh": "利穆鲁"}},
        "CITY::gn::189723": {"display_name": {"en": "Ongata Rongai", "zh": "翁加塔龙盖"}},
        "CITY::gn::191038": {"display_name": {"en": "Kitui", "zh": "基图伊"}},
        "CITY::gn::192126": {"display_name": {"en": "Kikuyu", "zh": "基库尤"}},
        "CITY::gn::192710": {"display_name": {"en": "Kiambu", "zh": "基安布"}},
        "CITY::gn::192859": {"display_name": {"en": "Kerugoya", "zh": "凯鲁戈亚"}},
        "CITY::gn::193624": {"display_name": {"en": "Karuri", "zh": "卡鲁里"}},
        "CITY::gn::193627": {"display_name": {"en": "Karuri", "zh": "卡鲁里"}},
        "CITY::gn::194038": {"display_name": {"en": "Kapsabet", "zh": "卡普萨贝特"}},
        "CITY::gn::194160": {"display_name": {"en": "Kapenguria", "zh": "卡彭古里亚"}},
        "CITY::gn::195298": {"display_name": {"en": "Kajiado", "zh": "卡贾多"}},
        "CITY::gn::195821": {"display_name": {"en": "Kabarnet", "zh": "卡巴内特"}},
        "CITY::gn::195915": {"display_name": {"en": "Jomvu", "zh": "乔姆武"}},
        "CITY::gn::196185": {"display_name": {"en": "Iten", "zh": "伊滕"}},
        "CITY::gn::196231": {"display_name": {"en": "Isiolo", "zh": "伊西奥洛"}},
        "CITY::gn::196742": {"display_name": {"en": "Homa Bay", "zh": "霍马湾"}},
        "CITY::gn::196752": {"display_name": {"en": "Hola", "zh": "霍拉"}},
        "CITY::gn::199284": {"display_name": {"en": "Chuka", "zh": "丘卡"}},
        "CITY::gn::199989": {"display_name": {"en": "Busia", "zh": "布西亚"}},
        "CITY::gn::2208485": {"display_name": {"en": "Zliten", "zh": "兹利坦"}},
        "CITY::gn::2216349": {"display_name": {"en": "Janzur", "zh": "桑祖尔"}},
        "CITY::gn::2216885": {"display_name": {"en": "Zauia", "zh": "扎乌伊亚"}},
        "CITY::gn::2219235": {"display_name": {"en": "Ubari", "zh": "奥巴里"}},
        "CITY::gn::2219701": {"display_name": {"en": "Al Ajaylat", "zh": "阿贾伊拉特"}},
        "CITY::gn::2219960": {"display_name": {"en": "Al Jadid", "zh": "杰迪德"}},
        "CITY::gn::2220139": {"display_name": {"en": "Al 'Aziziyah", "zh": "阿齐济耶"}},
        "CITY::gn::225037": {"display_name": {"en": "Arta", "zh": "阿尔塔"}},
        "CITY::gn::246013": {"display_name": {"en": "Wadi as Sir", "zh": "瓦迪西尔"}},
        "CITY::gn::2463941": {"display_name": {"en": "Zaouiet Sousse", "zh": "扎维耶特苏塞"}},
        "CITY::gn::2464168": {"display_name": {"en": "Oued Lill", "zh": "瓦迪利勒"}},
        "CITY::gn::2464378": {"display_name": {"en": "Moulares", "zh": "穆拉雷斯"}},
        "CITY::gn::2464522": {"display_name": {"en": "Tinja", "zh": "廷贾"}},
        "CITY::gn::2464804": {"display_name": {"en": "Takelsa", "zh": "塔克勒萨"}},
        "CITY::gn::2464809": {"display_name": {"en": "Tajerouine", "zh": "塔杰鲁因"}},
        "CITY::gn::2464858": {"display_name": {"en": "Tebourba", "zh": "泰布尔巴"}},
        "CITY::gn::2464861": {"display_name": {"en": "Teboulba", "zh": "泰布勒巴"}},
        "CITY::gn::2464953": {"display_name": {"en": "Soliman", "zh": "苏莱曼"}},
        "CITY::gn::2464960": {"display_name": {"en": "Sukrah", "zh": "苏克拉"}},
        "CITY::gn::2464979": {"display_name": {"en": "Sbeitla", "zh": "斯贝特拉"}},
        "CITY::gn::2465840": {"display_name": {"en": "Sidi Bouzid", "zh": "西迪布济德"}},
        "CITY::gn::2466698": {"display_name": {"en": "Sidi Abid", "zh": "西迪阿比德"}},
        "CITY::gn::2467242": {"display_name": {"en": "Sakiet ez Zit", "zh": "萨基耶特宰特"}},
        "CITY::gn::2467243": {"display_name": {"en": "Sakiet ed Daier", "zh": "萨基耶特达耶尔"}},
        "CITY::gn::2467246": {"display_name": {"en": "Skanes", "zh": "斯卡内斯"}},
        "CITY::gn::2467521": {"display_name": {"en": "La Sebala du Mornag", "zh": "塞巴拉穆尔纳格"}},
        "CITY::gn::2467732": {"display_name": {"en": "Rass el Djebel", "zh": "拉斯杰贝勒"}},
        "CITY::gn::2467815": {"display_name": {"en": "Rades", "zh": "拉迪斯"}},
        "CITY::gn::2467856": {"display_name": {"en": "Ksour Essaf", "zh": "克苏尔萨夫"}},
        "CITY::gn::2467898": {"display_name": {"en": "Grombalia", "zh": "隆巴利亚"}},
        "CITY::gn::2467920": {"display_name": {"en": "Korba", "zh": "科尔巴"}},
        "CITY::gn::2467959": {"display_name": {"en": "Kelibia", "zh": "古莱比耶"}},
        "CITY::gn::2468106": {"display_name": {"en": "Ksar Hellal", "zh": "海拉勒堡"}},
        "CITY::gn::2468245": {"display_name": {"en": "Carthage", "zh": "迦太基 (市镇)"}},
        "CITY::gn::2468285": {"display_name": {"en": "El Fahs", "zh": "法赫斯"}},
        "CITY::gn::2468329": {"display_name": {"en": "Galaat el Andeless", "zh": "安达卢斯堡"}},
        "CITY::gn::2468925": {"display_name": {"en": "Midoun", "zh": "米敦"}},
        "CITY::gn::2469081": {"display_name": {"en": "Maatmeur", "zh": "马阿特穆尔"}},
        "CITY::gn::2469088": {"display_name": {"en": "Mateur", "zh": "马特尔"}},
        "CITY::gn::2469140": {"display_name": {"en": "Msaken", "zh": "姆萨肯"}},
        "CITY::gn::2469230": {"display_name": {"en": "Megrine", "zh": "梅格林"}},
        "CITY::gn::2469250": {"display_name": {"en": "Menzel Temime", "zh": "门泽勒泰米姆"}},
        "CITY::gn::2469256": {"display_name": {"en": "Menzel Jemil", "zh": "门泽勒杰米勒"}},
        "CITY::gn::2469262": {"display_name": {"en": "Mennzel Bou Zelfa", "zh": "门泽勒布祖勒法"}},
        "CITY::gn::2469264": {"display_name": {"en": "Ferryville", "zh": "费里维尔"}},
        "CITY::gn::2469268": {"display_name": {"en": "Menzel Abderhaman", "zh": "门泽勒阿卜杜拉赫曼"}},
        "CITY::gn::2469274": {"display_name": {"en": "Manouba", "zh": "马努巴"}},
        "CITY::gn::2469386": {"display_name": {"en": "Medjez el Bab", "zh": "迈贾兹巴卜"}},
        "CITY::gn::2470191": {"display_name": {"en": "Djemmal", "zh": "杰马勒"}},
        "CITY::gn::2470579": {"display_name": {"en": "Hammam Sousse", "zh": "哈马姆苏塞"}},
        "CITY::gn::2470588": {"display_name": {"en": "Hammam-Lif", "zh": "哈马姆利夫"}},
        "CITY::gn::2470656": {"display_name": {"en": "La Goulette", "zh": "拉古莱特"}},
        "CITY::gn::2471003": {"display_name": {"en": "Ghardimaou", "zh": "加迪马乌"}},
        "CITY::gn::247105": {"display_name": {"en": "Sahab", "zh": "萨哈卜"}},
        "CITY::gn::2471055": {"display_name": {"en": "Fouchana", "zh": "富沙纳"}},
        "CITY::gn::2471059": {"display_name": {"en": "Feriana", "zh": "费里亚纳"}},
        "CITY::gn::2471475": {"display_name": {"en": "Douar Tindja", "zh": "杜瓦尔廷贾"}},
        "CITY::gn::2471637": {"display_name": {"en": "Dar Chabanne", "zh": "达尔沙阿班"}},
        "CITY::gn::2471956": {"display_name": {"en": "Bou Salem", "zh": "布萨利姆"}},
        "CITY::gn::2472479": {"display_name": {"en": "Ben Arous", "zh": "本阿鲁斯"}},
        "CITY::gn::2472675": {"display_name": {"en": "Le Bardo", "zh": "巴尔杜"}},
        "CITY::gn::2472722": {"display_name": {"en": "Beni Khiar", "zh": "贝尼希亚尔"}},
        "CITY::gn::2472724": {"display_name": {"en": "Beni Khalled", "zh": "贝尼哈立德"}},
        "CITY::gn::2472833": {"display_name": {"en": "Zouila", "zh": "祖伊拉"}},
        "CITY::gn::2472838": {"display_name": {"en": "Zeramedine", "zh": "泽拉姆丁"}},
        "CITY::gn::2473164": {"display_name": {"en": "Sejoumi", "zh": "塞朱米"}},
        "CITY::gn::2473229": {"display_name": {"en": "Chebba", "zh": "沙拜"}},
        "CITY::gn::2473257": {"display_name": {"en": "Ar Rudayyif", "zh": "鲁代伊夫"}},
        "CITY::gn::2473420": {"display_name": {"en": "Ouardenine", "zh": "韦尔达宁"}},
        "CITY::gn::2473470": {"display_name": {"en": "Gremda", "zh": "格雷姆达"}},
        "CITY::gn::2473481": {"display_name": {"en": "Kalaa Srira", "zh": "小凯拉"}},
        "CITY::gn::2473483": {"display_name": {"en": "Kelaa Kebira", "zh": "大凯拉"}},
        "CITY::gn::2473489": {"display_name": {"en": "La Mornaghia", "zh": "穆尔纳吉亚"}},
        "CITY::gn::2473496": {"display_name": {"en": "Moknine", "zh": "莫克宁"}},
        "CITY::gn::2473499": {"display_name": {"en": "La Mohammedia", "zh": "穆罕默迪亚"}},
        "CITY::gn::2473540": {"display_name": {"en": "La Marsa", "zh": "拉马尔萨"}},
        "CITY::gn::2473570": {"display_name": {"en": "Mahires", "zh": "马哈雷斯"}},
        "CITY::gn::2473626": {"display_name": {"en": "Le Kram", "zh": "克拉姆"}},
        "CITY::gn::2473633": {"display_name": {"en": "Kellabine", "zh": "凯拉宾"}},
        "CITY::gn::2473639": {"display_name": {"en": "Jedeida", "zh": "杰代达"}},
        "CITY::gn::2473654": {"display_name": {"en": "El Jem", "zh": "杰姆"}},
        "CITY::gn::2473744": {"display_name": {"en": "Hammamet", "zh": "哈马马特"}},
        "CITY::gn::2473826": {"display_name": {"en": "Bekalta", "zh": "贝卡勒塔"}},
        "CITY::gn::2473835": {"display_name": {"en": "El Ain", "zh": "艾因"}},
        "CITY::gn::2473876": {"display_name": {"en": "El Alia", "zh": "阿利亚"}},
        "CITY::gn::2473913": {"display_name": {"en": "Akouda", "zh": "阿库达"}},
        "CITY::gn::2474399": {"display_name": {"en": "Condé-Smendou", "zh": "孔代斯芒杜"}},
        "CITY::gn::2475612": {"display_name": {"en": "Tolga", "zh": "图勒加"}},
        "CITY::gn::2475740": {"display_name": {"en": "Tizi Rached", "zh": "提济拉舍德"}},
        "CITY::gn::2475752": {"display_name": {"en": "Tizi-n-Tleta", "zh": "提济恩特莱塔"}},
        "CITY::gn::2475764": {"display_name": {"en": "Tizi Gheniff", "zh": "提济盖尼夫"}},
        "CITY::gn::2475921": {"display_name": {"en": "Tirmitine", "zh": "提尔米丁"}},
        "CITY::gn::2476396": {"display_name": {"en": "Timizart", "zh": "提米扎尔特"}},
        "CITY::gn::2476412": {"display_name": {"en": "el hed", "zh": "埃勒海德"}},
        "CITY::gn::2477255": {"display_name": {"en": "Telerghma", "zh": "特莱格马"}},
        "CITY::gn::2477528": {"display_name": {"en": "Tazoult-Lambese", "zh": "拉百瑟斯"}},
        "CITY::gn::2478226": {"display_name": {"en": "Tamalous", "zh": "塔马卢斯"}},
        "CITY::gn::2478876": {"display_name": {"en": "Tadjenanet", "zh": "塔杰纳奈特"}},
        "CITY::gn::2479161": {"display_name": {"en": "Sour el Ghozlane", "zh": "苏尔古兹兰"}},
        "CITY::gn::2479916": {"display_name": {"en": "Sidi Okba", "zh": "西迪奥克巴"}},
        "CITY::gn::2480198": {"display_name": {"en": "Sidi Merouane", "zh": "西迪梅鲁安"}},
        "CITY::gn::2481246": {"display_name": {"en": "Sídi Aissa", "zh": "西迪阿伊萨"}},
        "CITY::gn::2482090": {"display_name": {"en": "Sedrata", "zh": "塞德拉塔"}},
        "CITY::gn::2482159": {"display_name": {"en": "Seddouk", "zh": "塞杜克"}},
        "CITY::gn::2482447": {"display_name": {"en": "Salah Bey", "zh": "萨拉赫贝伊"}},
        "CITY::gn::2482939": {"display_name": {"en": "Rouached", "zh": "鲁阿谢德"}},
        "CITY::gn::248370": {"display_name": {"en": "Madaba", "zh": "马代巴"}},
        "CITY::gn::2483936": {"display_name": {"en": "Ras el Oued", "zh": "拉斯瓦德"}},
        "CITY::gn::2483968": {"display_name": {"en": "Ras el Aioun", "zh": "拉斯艾因"}},
        "CITY::gn::248460": {"display_name": {"en": "Khuraybat as Suq", "zh": "胡赖拜特苏克"}},
        "CITY::gn::2484933": {"display_name": {"en": "Ouled Djellal", "zh": "奥拉德杰拉勒"}},
        "CITY::gn::2485540": {"display_name": {"en": "Ouenza", "zh": "温扎"}},
        "CITY::gn::2485551": {"display_name": {"en": "Oued Zenati", "zh": "瓦德泽纳提"}},
        "CITY::gn::248583": {"display_name": {"en": "Hayy Khilda", "zh": "希勒达区"}},
        "CITY::gn::2486177": {"display_name": {"en": "N'Gaous", "zh": "恩高斯"}},
        "CITY::gn::2487452": {"display_name": {"en": "Mila", "zh": "米拉"}},
        "CITY::gn::2487805": {"display_name": {"en": "Meskiana", "zh": "迈斯基亚纳"}},
        "CITY::gn::2487882": {"display_name": {"en": "Merouana", "zh": "迈尔瓦纳"}},
        "CITY::gn::2488202": {"display_name": {"en": "Melouza", "zh": "梅卢扎"}},
        "CITY::gn::2488500": {"display_name": {"en": "Mekla", "zh": "迈克拉"}},
        "CITY::gn::248875": {"display_name": {"en": "Jarash", "zh": "杰拉什"}},
        "CITY::gn::2489922": {"display_name": {"en": "M'Daourouch", "zh": "姆达乌鲁什"}},
        "CITY::gn::2490180": {"display_name": {"en": "Mansourah", "zh": "曼苏拉"}},
        "CITY::gn::2490297": {"display_name": {"en": "Makouda", "zh": "马库达"}},
        "CITY::gn::2491042": {"display_name": {"en": "L'Arbaa Nait Irathen", "zh": "拉尔巴纳特伊拉森"}},
        "CITY::gn::2491134": {"display_name": {"en": "Palestro", "zh": "帕莱斯特罗"}},
        "CITY::gn::2491323": {"display_name": {"en": "Cassero Bucari", "zh": "布哈里堡"}},
        "CITY::gn::2491889": {"display_name": {"en": "Mascula", "zh": "马斯库拉"}},
        "CITY::gn::2492345": {"display_name": {"en": "Kerkera", "zh": "凯尔凯拉"}},
        "CITY::gn::2492809": {"display_name": {"en": "Kais", "zh": "凯斯"}},
        "CITY::gn::2493605": {"display_name": {"en": "Ighram", "zh": "伊格拉姆"}},
        "CITY::gn::2493956": {"display_name": {"en": "Heliopolis", "zh": "赫利奥波利斯"}},
        "CITY::gn::2494073": {"display_name": {"en": "Hassi Bahbah", "zh": "哈西巴赫巴赫"}},
        "CITY::gn::2494548": {"display_name": {"en": "Hammamet", "zh": "哈马马特"}},
        "CITY::gn::2494610": {"display_name": {"en": "Hamma Bouziane", "zh": "哈马布济安"}},
        "CITY::gn::2495846": {"display_name": {"en": "Grarem", "zh": "格拉雷姆"}},
        "CITY::gn::2496241": {"display_name": {"en": "Freha", "zh": "弗雷哈"}},
        "CITY::gn::2496573": {"display_name": {"en": "Feraoun", "zh": "费拉云"}},
        "CITY::gn::2496681": {"display_name": {"en": "Fedj M'Zala", "zh": "费杰姆扎拉"}},
        "CITY::gn::2497509": {"display_name": {"en": "El Milia", "zh": "米利耶"}},
        "CITY::gn::2497655": {"display_name": {"en": "El Meghaier", "zh": "梅盖耶尔"}},
        "CITY::gn::2497796": {"display_name": {"en": "El Kseur", "zh": "克瑟"}},
        "CITY::gn::2497849": {"display_name": {"en": "El Khroub", "zh": "赫鲁卜"}},
        "CITY::gn::2498183": {"display_name": {"en": "El Hadjar", "zh": "哈贾尔"}},
        "CITY::gn::2498392": {"display_name": {"en": "El Eulma", "zh": "欧勒马"}},
        "CITY::gn::2498614": {"display_name": {"en": "El Arrouch", "zh": "阿鲁什"}},
        "CITY::gn::2498667": {"display_name": {"en": "El Aouinet", "zh": "欧韦纳特"}},
        "CITY::gn::2498766": {"display_name": {"en": "El Achir", "zh": "阿希尔"}},
        "CITY::gn::2499055": {"display_name": {"en": "Drean", "zh": "德雷安"}},
        "CITY::gn::2499104": {"display_name": {"en": "Draa el Mizan", "zh": "德拉米赞"}},
        "CITY::gn::2500401": {"display_name": {"en": "Bizot", "zh": "比佐"}},
        "CITY::gn::2500904": {"display_name": {"en": "Dar Chioukh", "zh": "达尔希乌赫"}},
        "CITY::gn::2501289": {"display_name": {"en": "Chorfa", "zh": "舒尔法"}},
        "CITY::gn::2501404": {"display_name": {"en": "Cheria", "zh": "舍里耶"}},
        "CITY::gn::2501508": {"display_name": {"en": "Chemini", "zh": "舍米尼"}},
        "CITY::gn::2501525": {"display_name": {"en": "Chellalat el Adhaouara", "zh": "舍拉莱阿德豪拉"}},
        "CITY::gn::2501541": {"display_name": {"en": "Castelduno d'Ampsaga", "zh": "安普萨加堡"}},
        "CITY::gn::2501767": {"display_name": {"en": "Charef", "zh": "沙雷夫"}},
        "CITY::gn::2502385": {"display_name": {"en": "Busada", "zh": "布萨达"}},
        "CITY::gn::2502686": {"display_name": {"en": "Petit", "zh": "珀蒂"}},
        "CITY::gn::2503156": {"display_name": {"en": "Bougaa", "zh": "布加阿"}},
        "CITY::gn::2503237": {"display_name": {"en": "Boudjima", "zh": "布吉马"}},
        "CITY::gn::250336": {"display_name": {"en": "Ar Ramtha", "zh": "赖姆萨"}},
        "CITY::gn::2503620": {"display_name": {"en": "Bordj Zemoura", "zh": "泽穆拉堡"}},
        "CITY::gn::2503654": {"display_name": {"en": "Bordj Ghdir", "zh": "盖迪尔堡"}},
        "CITY::gn::2503755": {"display_name": {"en": "Boghni", "zh": "博格尼"}},
        "CITY::gn::2503852": {"display_name": {"en": "Birine", "zh": "比林"}},
        "CITY::gn::2503878": {"display_name": {"en": "Bir el Ater", "zh": "比尔阿提尔"}},
        "CITY::gn::2504072": {"display_name": {"en": "Besbes", "zh": "贝斯贝斯"}},
        "CITY::gn::2504099": {"display_name": {"en": "Berrouaghia", "zh": "贝鲁阿吉亚"}},
        "CITY::gn::2504136": {"display_name": {"en": "Berrahal", "zh": "贝拉哈尔"}},
        "CITY::gn::2504486": {"display_name": {"en": "Morris", "zh": "莫里斯"}},
        "CITY::gn::2504703": {"display_name": {"en": "Beni Douala", "zh": "贝尼杜瓦拉"}},
        "CITY::gn::2504739": {"display_name": {"en": "Beni Amrane", "zh": "贝尼阿姆兰"}},
        "CITY::gn::2505629": {"display_name": {"en": "Barica", "zh": "巴里卡"}},
        "CITY::gn::2505651": {"display_name": {"en": "Barbacha", "zh": "柏巴沙"}},
        "CITY::gn::2505915": {"display_name": {"en": "Azzaba", "zh": "阿扎巴"}},
        "CITY::gn::2506043": {"display_name": {"en": "Azazga", "zh": "阿扎兹加"}},
        "CITY::gn::250637": {"display_name": {"en": "Al Jubayhah", "zh": "朱拜哈"}},
        "CITY::gn::2506404": {"display_name": {"en": "Arris", "zh": "阿里斯"}},
        "CITY::gn::2506519": {"display_name": {"en": "Arhribs", "zh": "阿格里卜"}},
        "CITY::gn::2507169": {"display_name": {"en": "Amizour", "zh": "阿米祖尔"}},
        "CITY::gn::250718": {"display_name": {"en": "Al Fuhays", "zh": "富海斯"}},
        "CITY::gn::2507646": {"display_name": {"en": "Akbou", "zh": "阿克布"}},
        "CITY::gn::250774": {"display_name": {"en": "Acaba", "zh": "亚喀巴"}},
        "CITY::gn::2507877": {"display_name": {"en": "Ain Touta", "zh": "艾因图塔"}},
        "CITY::gn::2507926": {"display_name": {"en": "Ain Smara", "zh": "艾因斯马拉"}},
        "CITY::gn::2507972": {"display_name": {"en": "Áin Ussera", "zh": "艾因乌塞拉"}},
        "CITY::gn::2507979": {"display_name": {"en": "Ain Oulmene", "zh": "艾因乌勒曼"}},
        "CITY::gn::250799": {"display_name": {"en": "'Ajlun", "zh": "阿杰隆"}},
        "CITY::gn::2508002": {"display_name": {"en": "Ain M'Lila", "zh": "艾因姆利拉"}},
        "CITY::gn::2508059": {"display_name": {"en": "Ain Kercha", "zh": "艾因凯舍拉"}},
        "CITY::gn::2508102": {"display_name": {"en": "Ain Fakroun", "zh": "艾因法克隆"}},
        "CITY::gn::2508130": {"display_name": {"en": "'Ain el Melh", "zh": "艾因梅勒赫"}},
        "CITY::gn::2508152": {"display_name": {"en": "'Ain el Hammam", "zh": "艾因哈马姆"}},
        "CITY::gn::2508184": {"display_name": {"en": "'Ain el Bell", "zh": "艾因贝勒"}},
        "CITY::gn::2508268": {"display_name": {"en": "Ain Bessem", "zh": "艾因贝塞姆"}},
        "CITY::gn::2508287": {"display_name": {"en": "Marcimani", "zh": "马尔奇马尼"}},
        "CITY::gn::2508295": {"display_name": {"en": "'Ain Azel", "zh": "艾因阿泽勒"}},
        "CITY::gn::2508297": {"display_name": {"en": "Ain Arnat", "zh": "艾因阿尔纳特"}},
        "CITY::gn::2508309": {"display_name": {"en": "'Ain Abid", "zh": "艾因阿比德"}},
        "CITY::gn::2508455": {"display_name": {"en": "Ahmed Bel Hadj", "zh": "艾哈迈德贝勒哈吉"}},
        "CITY::gn::251780": {"display_name": {"en": "Voula", "zh": "武拉"}},
        "CITY::gn::251948": {"display_name": {"en": "Vyronas", "zh": "维罗纳斯"}},
        "CITY::gn::252270": {"display_name": {"en": "Vari", "zh": "瓦里"}},
        "CITY::gn::2522713": {"display_name": {"en": "Vittoria", "zh": "维多利亚"}},
        "CITY::gn::2522767": {"display_name": {"en": "Villabate", "zh": "维拉巴泰"}},
        "CITY::gn::2522876": {"display_name": {"en": "Trapani", "zh": "特拉帕尼"}},
        "CITY::gn::2522960": {"display_name": {"en": "Termini Imerese", "zh": "泰尔米尼-伊梅雷塞"}},
        "CITY::gn::2523087": {"display_name": {"en": "Sinnai", "zh": "辛纳伊"}},
        "CITY::gn::2523113": {"display_name": {"en": "Siderno", "zh": "锡代诺"}},
        "CITY::gn::2523136": {"display_name": {"en": "Sestu", "zh": "塞斯图"}},
        "CITY::gn::2523166": {"display_name": {"en": "Selargius", "zh": "塞拉尔朱斯"}},
        "CITY::gn::2523180": {"display_name": {"en": "Scordia", "zh": "斯科尔迪亚"}},
        "CITY::gn::2523192": {"display_name": {"en": "Scicli", "zh": "希克利"}},
        "CITY::gn::2523194": {"display_name": {"en": "Sciacca", "zh": "夏卡"}},
        "CITY::gn::2523460": {"display_name": {"en": "San Giovanni la Punta", "zh": "圣乔瓦尼-拉蓬塔"}},
        "CITY::gn::2523461": {"display_name": {"en": "San Giovanni in Fiore", "zh": "圣乔瓦尼-因菲奥雷"}},
        "CITY::gn::2523513": {"display_name": {"en": "San Cataldo", "zh": "圣卡塔尔多"}},
        "CITY::gn::2523535": {"display_name": {"en": "Sambiase", "zh": "桑比亚塞"}},
        "CITY::gn::2523581": {"display_name": {"en": "Rosolini", "zh": "罗索利尼"}},
        "CITY::gn::2523619": {"display_name": {"en": "Ribera", "zh": "里贝拉"}},
        "CITY::gn::2523665": {"display_name": {"en": "Quartu Sant'Elena", "zh": "夸尔图-圣埃莱娜"}},
        "CITY::gn::2523693": {"display_name": {"en": "Pozzallo", "zh": "波扎洛"}},
        "CITY::gn::2523705": {"display_name": {"en": "Porto Empedocle", "zh": "恩佩多克莱港"}},
        "CITY::gn::2523796": {"display_name": {"en": "Piazza Armerina", "zh": "皮亚扎-阿尔梅里纳"}},
        "CITY::gn::2523866": {"display_name": {"en": "Paterno", "zh": "帕泰尔诺"}},
        "CITY::gn::2523871": {"display_name": {"en": "Partinico", "zh": "帕尔蒂尼科"}},
        "CITY::gn::2523902": {"display_name": {"en": "Palmi", "zh": "帕尔米"}},
        "CITY::gn::2523908": {"display_name": {"en": "Palma di Montechiaro", "zh": "帕尔马-迪蒙泰基亚罗"}},
        "CITY::gn::2523927": {"display_name": {"en": "Palagonia", "zh": "帕拉戈尼亚"}},
        "CITY::gn::2523938": {"display_name": {"en": "Pachino", "zh": "帕基诺"}},
        "CITY::gn::2523964": {"display_name": {"en": "Oristano", "zh": "奥里斯塔诺"}},
        "CITY::gn::2523998": {"display_name": {"en": "Noto", "zh": "诺托"}},
        "CITY::gn::2524006": {"display_name": {"en": "Niscemi", "zh": "尼谢米"}},
        "CITY::gn::2524013": {"display_name": {"en": "Nicastro", "zh": "尼卡斯特罗"}},
        "CITY::gn::2524084": {"display_name": {"en": "Monserrato", "zh": "蒙塞拉托"}},
        "CITY::gn::2524085": {"display_name": {"en": "Monreale", "zh": "蒙雷阿莱"}},
        "CITY::gn::2524119": {"display_name": {"en": "Modica", "zh": "莫迪卡"}},
        "CITY::gn::2524123": {"display_name": {"en": "Misterbianco", "zh": "米斯泰尔比安科"}},
        "CITY::gn::2524126": {"display_name": {"en": "Misilmeri", "zh": "米西尔梅里"}},
        "CITY::gn::2524155": {"display_name": {"en": "Milazzo", "zh": "米拉佐"}},
        "CITY::gn::2524205": {"display_name": {"en": "Mazara del Vallo", "zh": "马扎拉-德尔瓦洛"}},
        "CITY::gn::2524236": {"display_name": {"en": "Mascalucia", "zh": "马斯卡卢恰"}},
        "CITY::gn::2524393": {"display_name": {"en": "Licata", "zh": "利卡塔"}},
        "CITY::gn::2524410": {"display_name": {"en": "Lentini", "zh": "伦蒂尼"}},
        "CITY::gn::2524533": {"display_name": {"en": "Iglesias", "zh": "伊格莱西亚斯"}},
        "CITY::gn::2524606": {"display_name": {"en": "Gioia Tauro", "zh": "焦亚陶罗"}},
        "CITY::gn::2524618": {"display_name": {"en": "Giarre", "zh": "贾雷"}},
        "CITY::gn::2524653": {"display_name": {"en": "Gela", "zh": "杰拉"}},
        "CITY::gn::2524734": {"display_name": {"en": "Floridia", "zh": "弗洛里迪亚"}},
        "CITY::gn::2524786": {"display_name": {"en": "Favara", "zh": "法瓦拉"}},
        "CITY::gn::2524819": {"display_name": {"en": "Enna", "zh": "恩纳"}},
        "CITY::gn::2524907": {"display_name": {"en": "Cosenza", "zh": "科森扎"}},
        "CITY::gn::2524955": {"display_name": {"en": "Comiso", "zh": "科米索"}},
        "CITY::gn::2525070": {"display_name": {"en": "Castrovillari", "zh": "卡斯特罗维拉里"}},
        "CITY::gn::2525083": {"display_name": {"en": "Castelvetrano", "zh": "卡斯泰尔韦特拉诺"}},
        "CITY::gn::2525207": {"display_name": {"en": "Casarano", "zh": "卡萨拉诺"}},
        "CITY::gn::2525350": {"display_name": {"en": "Carini", "zh": "卡里尼"}},
        "CITY::gn::2525362": {"display_name": {"en": "Carbonia", "zh": "卡尔博尼亚"}},
        "CITY::gn::2525405": {"display_name": {"en": "Canicatti", "zh": "卡尼卡蒂"}},
        "CITY::gn::2525448": {"display_name": {"en": "Caltanissetta", "zh": "卡尔塔尼塞塔"}},
        "CITY::gn::2525450": {"display_name": {"en": "Caltagirone", "zh": "卡尔塔吉罗内"}},
        "CITY::gn::2525498": {"display_name": {"en": "Bronte", "zh": "布龙泰"}},
        "CITY::gn::2525560": {"display_name": {"en": "Biancavilla", "zh": "比安卡维拉"}},
        "CITY::gn::2525571": {"display_name": {"en": "Belpasso", "zh": "贝尔帕索"}},
        "CITY::gn::2525597": {"display_name": {"en": "Barcellona Pozzo di Gotto", "zh": "巴切洛纳-波佐迪戈托"}},
        "CITY::gn::2525628": {"display_name": {"en": "Bagheria", "zh": "巴盖里亚"}},
        "CITY::gn::2525643": {"display_name": {"en": "Avola", "zh": "阿沃拉"}},
        "CITY::gn::2525646": {"display_name": {"en": "Augusta", "zh": "奥古斯塔"}},
        "CITY::gn::2525655": {"display_name": {"en": "Assemini", "zh": "阿塞米尼"}},
        "CITY::gn::2525755": {"display_name": {"en": "Alcamo", "zh": "阿尔卡莫"}},
        "CITY::gn::2525764": {"display_name": {"en": "Agrigento", "zh": "阿格里真托"}},
        "CITY::gn::2525769": {"display_name": {"en": "Adrano", "zh": "阿德拉诺"}},
        "CITY::gn::2525790": {"display_name": {"en": "Acireale", "zh": "阿奇雷亚莱"}},
        "CITY::gn::2525791": {"display_name": {"en": "Aci Catena", "zh": "阿奇卡泰纳"}},
        "CITY::gn::2525792": {"display_name": {"en": "Aci Castello", "zh": "阿奇堡"}},
        "CITY::gn::252664": {"display_name": {"en": "Trikala", "zh": "特里卡拉"}},
        "CITY::gn::252910": {"display_name": {"en": "Thivai", "zh": "底比斯"}},
        "CITY::gn::254144": {"display_name": {"en": "Salamina", "zh": "萨拉米斯"}},
        "CITY::gn::254698": {"display_name": {"en": "Preveza", "zh": "普雷韦扎"}},
        "CITY::gn::255377": {"display_name": {"en": "Petroupolis", "zh": "佩特鲁波利"}},
        "CITY::gn::255524": {"display_name": {"en": "Peristeri", "zh": "佩里斯特里"}},
        "CITY::gn::255588": {"display_name": {"en": "Perama", "zh": "派拉马"}},
        "CITY::gn::256075": {"display_name": {"en": "Palaio Faliro", "zh": "旧法利罗"}},
        "CITY::gn::2562266": {"display_name": {"en": "Zabbar", "zh": "扎巴尔"}},
        "CITY::gn::2562501": {"display_name": {"en": "Sliema", "zh": "斯利马"}},
        "CITY::gn::2562541": {"display_name": {"en": "San Pawl il-Bahar", "zh": "圣保罗湾"}},
        "CITY::gn::2562629": {"display_name": {"en": "Qormi", "zh": "戈尔米"}},
        "CITY::gn::2562704": {"display_name": {"en": "Mosta", "zh": "莫斯塔"}},
        "CITY::gn::2563191": {"display_name": {"en": "Birkirkara", "zh": "比尔基卡拉"}},
        "CITY::gn::256429": {"display_name": {"en": "Nikaia", "zh": "尼凯阿"}},
        "CITY::gn::256575": {"display_name": {"en": "Nea Smyrni", "zh": "新斯米尔尼"}},
        "CITY::gn::256598": {"display_name": {"en": "Nea Makri", "zh": "新马克立"}},
        "CITY::gn::256601": {"display_name": {"en": "Ilion", "zh": "伊利翁"}},
        "CITY::gn::256614": {"display_name": {"en": "Nea Ionia", "zh": "新伊奥尼亚"}},
        "CITY::gn::256621": {"display_name": {"en": "Nea Filadelfeia", "zh": "新菲拉泽尔费亚"}},
        "CITY::gn::256622": {"display_name": {"en": "Nea Erythraia", "zh": "新埃里斯雷亚"}},
        "CITY::gn::256750": {"display_name": {"en": "Moskhaton", "zh": "莫斯哈托"}},
        "CITY::gn::257302": {"display_name": {"en": "Melissia", "zh": "梅利西亚"}},
        "CITY::gn::257365": {"display_name": {"en": "Megara", "zh": "迈加拉"}},
        "CITY::gn::258038": {"display_name": {"en": "Artemida", "zh": "阿尔泰米扎"}},
        "CITY::gn::2581754": {"display_name": {"en": "Douane", "zh": "杜瓦内"}},
        "CITY::gn::2584420": {"display_name": {"en": "Dar el Haj Taieb", "zh": "达尔哈吉塔耶卜"}},
        "CITY::gn::258463": {"display_name": {"en": "Livadeia", "zh": "莱瓦贾"}},
        "CITY::gn::2586370": {"display_name": {"en": "Ez Zahra", "zh": "扎赫拉"}},
        "CITY::gn::259128": {"display_name": {"en": "Metamorfosi", "zh": "梅塔莫尔福西"}},
        "CITY::gn::259251": {"display_name": {"en": "Koropi", "zh": "科罗皮"}},
        "CITY::gn::259289": {"display_name": {"en": "Korinthos", "zh": "科林斯"}},
        "CITY::gn::259824": {"display_name": {"en": "Kifisia", "zh": "基菲夏"}},
        "CITY::gn::259949": {"display_name": {"en": "Cholargos", "zh": "霍拉尔戈斯"}},
        "CITY::gn::260172": {"display_name": {"en": "Khalandrion", "zh": "哈兰兹里"}},
        "CITY::gn::260183": {"display_name": {"en": "Chaidari", "zh": "哈伊扎里"}},
        "CITY::gn::260204": {"display_name": {"en": "Keratsini", "zh": "凯拉齐尼"}},
        "CITY::gn::260989": {"display_name": {"en": "Karditsa", "zh": "卡尔季察"}},
        "CITY::gn::261249": {"display_name": {"en": "Kamateron", "zh": "卡马托罗"}},
        "CITY::gn::261414": {"display_name": {"en": "Kallithea", "zh": "卡利塞亚"}},
        "CITY::gn::261614": {"display_name": {"en": "Alimos", "zh": "阿利莫斯"}},
        "CITY::gn::261678": {"display_name": {"en": "Kaisariani", "zh": "凯萨里亚尼"}},
        "CITY::gn::261743": {"display_name": {"en": "Irakleio", "zh": "伊拉克利奥"}},
        "CITY::gn::262036": {"display_name": {"en": "Glyfada", "zh": "格利法扎"}},
        "CITY::gn::262135": {"display_name": {"en": "Galatsi", "zh": "加拉齐"}},
        "CITY::gn::262719": {"display_name": {"en": "Elliniko", "zh": "埃利尼科"}},
        "CITY::gn::262752": {"display_name": {"en": "Elefsina", "zh": "埃莱夫西纳"}},
        "CITY::gn::263312": {"display_name": {"en": "Dhafni", "zh": "扎夫尼"}},
        "CITY::gn::263986": {"display_name": {"en": "Agios Dimitrios", "zh": "圣季米特里奥斯"}},
        "CITY::gn::264111": {"display_name": {"en": "Agia Varvara", "zh": "圣瓦尔瓦拉"}},
        "CITY::gn::264194": {"display_name": {"en": "Agia Paraskevi", "zh": "圣帕拉斯凯维"}},
        "CITY::gn::264445": {"display_name": {"en": "Aspropyrgos", "zh": "阿斯普罗皮戈斯"}},
        "CITY::gn::264516": {"display_name": {"en": "Argyroupoli", "zh": "阿尔伊鲁波利"}},
        "CITY::gn::264559": {"display_name": {"en": "Arta", "zh": "阿尔塔"}},
        "CITY::gn::264670": {"display_name": {"en": "Argos", "zh": "阿尔戈斯"}},
        "CITY::gn::264888": {"display_name": {"en": "Ano Liosia", "zh": "上利奥夏"}},
        "CITY::gn::265243": {"display_name": {"en": "Marousi", "zh": "马鲁西"}},
        "CITY::gn::265252": {"display_name": {"en": "Amaliada", "zh": "阿马利亚扎"}},
        "CITY::gn::265488": {"display_name": {"en": "Acharnes", "zh": "阿哈尔奈斯"}},
        "CITY::gn::265500": {"display_name": {"en": "Aigio", "zh": "艾伊奥"}},
        "CITY::gn::265533": {"display_name": {"en": "Aigaleo", "zh": "艾加莱奥"}},
        "CITY::gn::267008": {"display_name": {"en": "Tiro", "zh": "蒂罗"}},
        "CITY::gn::268743": {"display_name": {"en": "Ra's Bayrut", "zh": "拉斯贝鲁特"}},
        "CITY::gn::273140": {"display_name": {"en": "Jounieh", "zh": "朱尼耶"}},
        "CITY::gn::273203": {"display_name": {"en": "Biblo", "zh": "比布洛"}},
        "CITY::gn::276359": {"display_name": {"en": "Bsharri", "zh": "卜舍里"}},
        "CITY::gn::277130": {"display_name": {"en": "Baalbek", "zh": "巴勒贝克"}},
        "CITY::gn::279997": {"display_name": {"en": "El Hermel", "zh": "赫尔梅尔"}},
        "CITY::gn::280425": {"display_name": {"en": "Aley", "zh": "阿莱"}},
        "CITY::gn::281102": {"display_name": {"en": "Rafah", "zh": "拉法市"}},
        "CITY::gn::281124": {"display_name": {"en": "Khan Yunis", "zh": "汗尤尼斯"}},
        "CITY::gn::281129": {"display_name": {"en": "Jabalya", "zh": "贾巴利亚"}},
        "CITY::gn::281141": {"display_name": {"en": "Dayr al Balah", "zh": "代尔拜莱赫"}},
        "CITY::gn::281581": {"display_name": {"en": "Tubas", "zh": "图巴斯"}},
        "CITY::gn::284315": {"display_name": {"en": "Bethlehem", "zh": "伯利恒"}},
        "CITY::gn::284899": {"display_name": {"en": "Jericho", "zh": "杰里科"}},
        "CITY::gn::293703": {"display_name": {"en": "Rishon LeTsiyyon", "zh": "里雄莱锡安"}},
        "CITY::gn::293725": {"display_name": {"en": "Rehovot", "zh": "雷霍沃特"}},
        "CITY::gn::293788": {"display_name": {"en": "Ramat Gan", "zh": "拉马干"}},
        "CITY::gn::293918": {"display_name": {"en": "Petah Tiqva", "zh": "佩塔提克瓦"}},
        "CITY::gn::294071": {"display_name": {"en": "Netanya", "zh": "内坦亚"}},
        "CITY::gn::294751": {"display_name": {"en": "Holon", "zh": "霍隆"}},
        "CITY::gn::295432": {"display_name": {"en": "Bet Shemesh", "zh": "贝特谢梅什"}},
        "CITY::gn::295514": {"display_name": {"en": "Bnei Brak", "zh": "贝内贝拉克"}},
        "CITY::gn::295548": {"display_name": {"en": "Bat Yam", "zh": "巴特亚姆"}},
        "CITY::gn::295620": {"display_name": {"en": "Ashkelon", "zh": "阿什凯隆"}},
        "CITY::gn::295629": {"display_name": {"en": "Ashdod", "zh": "阿什杜德"}},
        "CITY::gn::2972742": {"display_name": {"en": "Thonon-les-Bains", "zh": "托农莱班"}},
        "CITY::gn::2974655": {"display_name": {"en": "Seynod", "zh": "塞诺"}},
        "CITY::gn::2976406": {"display_name": {"en": "Sallanches", "zh": "萨朗什"}},
        "CITY::gn::2978891": {"display_name": {"en": "Saint-Laurent-du-Var", "zh": "圣罗兰度瓦"}},
        "CITY::gn::2992741": {"display_name": {"en": "Monte-Carlo", "zh": "蒙特卡洛"}},
        "CITY::gn::2994497": {"display_name": {"en": "Menton", "zh": "芒通"}},
        "CITY::gn::3022700": {"display_name": {"en": "Cran-Gevrier", "zh": "克朗-热夫里耶"}},
        "CITY::gn::3024532": {"display_name": {"en": "Cluses", "zh": "克吕兹"}},
        "CITY::gn::3027422": {"display_name": {"en": "Sciamberì", "zh": "希安贝里"}},
        "CITY::gn::3037538": {"display_name": {"en": "Annemasse", "zh": "安纳马斯"}},
        "CITY::gn::3037540": {"display_name": {"en": "Annecy-le-Vieux", "zh": "旧阿讷西"}},
        "CITY::gn::3038266": {"display_name": {"en": "Albertville", "zh": "阿尔贝维尔"}},
        "CITY::gn::3038350": {"display_name": {"en": "Aix-les-Bains", "zh": "艾克斯莱班"}},
        "CITY::gn::3163853": {"display_name": {"en": "Zola Predosa", "zh": "佐拉普雷多萨"}},
        "CITY::gn::3163948": {"display_name": {"en": "Vomero", "zh": "沃梅罗"}},
        "CITY::gn::3163995": {"display_name": {"en": "Voghera", "zh": "沃盖拉"}},
        "CITY::gn::3164028": {"display_name": {"en": "Vittorio Veneto", "zh": "维托里奥威尼托"}},
        "CITY::gn::3164039": {"display_name": {"en": "Viterbo", "zh": "维泰博"}},
        "CITY::gn::3164080": {"display_name": {"en": "Vimodrone", "zh": "维莫德罗内"}},
        "CITY::gn::3164083": {"display_name": {"en": "Vimercate", "zh": "维梅尔卡泰"}},
        "CITY::gn::3164090": {"display_name": {"en": "Lancenigo-Villorba", "zh": "兰切尼戈-维洛尔巴"}},
        "CITY::gn::3164153": {"display_name": {"en": "Villaricca", "zh": "维拉里卡"}},
        "CITY::gn::3164241": {"display_name": {"en": "Villafranca di Verona", "zh": "维罗纳自由镇"}},
        "CITY::gn::3164342": {"display_name": {"en": "Vignola", "zh": "维尼奥拉"}},
        "CITY::gn::3164376": {"display_name": {"en": "Vigevano", "zh": "维杰瓦诺"}},
        "CITY::gn::3164419": {"display_name": {"en": "Vicenza", "zh": "维琴察"}},
        "CITY::gn::3164433": {"display_name": {"en": "Viareggio", "zh": "维亚雷焦"}},
        "CITY::gn::3164440": {"display_name": {"en": "Viadana", "zh": "维亚达纳"}},
        "CITY::gn::3164565": {"display_name": {"en": "Vercelli", "zh": "韦尔切利"}},
        "CITY::gn::3164582": {"display_name": {"en": "Ventimiglia", "zh": "文蒂米利亚"}},
        "CITY::gn::3164617": {"display_name": {"en": "Venaria Reale", "zh": "韦纳里亚雷阿莱"}},
        "CITY::gn::3164630": {"display_name": {"en": "Velletri", "zh": "韦莱特里"}},
        "CITY::gn::3164672": {"display_name": {"en": "Istonio", "zh": "伊斯托尼奥"}},
        "CITY::gn::3164699": {"display_name": {"en": "Varese", "zh": "瓦雷泽"}},
        "CITY::gn::3164741": {"display_name": {"en": "Vanchiglia", "zh": "万基利亚"}},
        "CITY::gn::3164919": {"display_name": {"en": "Valenzano", "zh": "瓦伦扎诺"}},
        "CITY::gn::3164920": {"display_name": {"en": "Valenza", "zh": "瓦伦扎"}},
        "CITY::gn::3164954": {"display_name": {"en": "Valdagno", "zh": "瓦尔达尼奥"}},
        "CITY::gn::3165178": {"display_name": {"en": "Triggiano", "zh": "特里贾诺"}},
        "CITY::gn::3165198": {"display_name": {"en": "Trezzano sul Naviglio", "zh": "纳维廖河畔特雷扎诺"}},
        "CITY::gn::3165207": {"display_name": {"en": "Treviglio", "zh": "特雷维廖"}},
        "CITY::gn::3165240": {"display_name": {"en": "Trentola-Ducenta", "zh": "特伦托拉-杜琴塔"}},
        "CITY::gn::3165275": {"display_name": {"en": "Trecate", "zh": "特雷卡泰"}},
        "CITY::gn::3165322": {"display_name": {"en": "Trani", "zh": "特拉尼"}},
        "CITY::gn::3165340": {"display_name": {"en": "Tradate", "zh": "特拉达泰"}},
        "CITY::gn::3165370": {"display_name": {"en": "Tortona", "zh": "托尔托纳"}},
        "CITY::gn::3165435": {"display_name": {"en": "Torremaggiore", "zh": "托雷马焦雷"}},
        "CITY::gn::3165456": {"display_name": {"en": "Torre del Greco", "zh": "托雷-德尔格雷科"}},
        "CITY::gn::3165475": {"display_name": {"en": "Torre Annunziata", "zh": "托雷安农齐亚塔"}},
        "CITY::gn::3165595": {"display_name": {"en": "Tolentino", "zh": "托伦蒂诺"}},
        "CITY::gn::3165624": {"display_name": {"en": "Tivoli", "zh": "蒂沃利"}},
        "CITY::gn::3165698": {"display_name": {"en": "Thiene", "zh": "特耶内"}},
        "CITY::gn::3165737": {"display_name": {"en": "Terzigno", "zh": "泰尔齐尼奥"}},
        "CITY::gn::3165762": {"display_name": {"en": "Terracina", "zh": "泰拉奇纳"}},
        "CITY::gn::3165771": {"display_name": {"en": "Terni", "zh": "特尔尼"}},
        "CITY::gn::3165773": {"display_name": {"en": "Termoli", "zh": "泰尔莫利"}},
        "CITY::gn::3165788": {"display_name": {"en": "Terlizzi", "zh": "泰利齐"}},
        "CITY::gn::3165803": {"display_name": {"en": "Teramo", "zh": "泰拉莫"}},
        "CITY::gn::3166006": {"display_name": {"en": "Suzzara", "zh": "苏扎拉"}},
        "CITY::gn::3166034": {"display_name": {"en": "Sulmona", "zh": "苏尔莫纳"}},
        "CITY::gn::3166236": {"display_name": {"en": "Spoleto", "zh": "斯波莱托"}},
        "CITY::gn::3166387": {"display_name": {"en": "Sora", "zh": "索拉"}},
        "CITY::gn::3166397": {"display_name": {"en": "Sondrio", "zh": "松德里奥"}},
        "CITY::gn::3166404": {"display_name": {"en": "Somma Vesuviana", "zh": "索马维苏威亚纳"}},
        "CITY::gn::3166465": {"display_name": {"en": "Soccavo", "zh": "索卡沃"}},
        "CITY::gn::3166571": {"display_name": {"en": "Sezze", "zh": "塞泽"}},
        "CITY::gn::3166574": {"display_name": {"en": "Seveso", "zh": "塞韦索"}},
        "CITY::gn::3166576": {"display_name": {"en": "Settimo Torinese", "zh": "塞蒂莫托里内塞"}},
        "CITY::gn::3166595": {"display_name": {"en": "Sestri Levante", "zh": "塞斯特里莱万泰"}},
        "CITY::gn::3166598": {"display_name": {"en": "Sesto San Giovanni", "zh": "塞斯托-圣乔瓦尼"}},
        "CITY::gn::3166601": {"display_name": {"en": "Sesto Fiorentino", "zh": "塞斯托-菲奥伦蒂诺"}},
        "CITY::gn::3166706": {"display_name": {"en": "Seriate", "zh": "塞里亚泰"}},
        "CITY::gn::3166711": {"display_name": {"en": "Seregno", "zh": "塞雷尼奥"}},
        "CITY::gn::3166740": {"display_name": {"en": "Senigallia", "zh": "塞尼加利亚"}},
        "CITY::gn::3166753": {"display_name": {"en": "Senago", "zh": "塞纳戈"}},
        "CITY::gn::3166808": {"display_name": {"en": "Segrate", "zh": "塞格拉泰"}},
        "CITY::gn::3166830": {"display_name": {"en": "Secondigliano", "zh": "塞科迪利亚诺"}},
        "CITY::gn::3166917": {"display_name": {"en": "Schio", "zh": "斯基奥"}},
        "CITY::gn::3166988": {"display_name": {"en": "Scandicci", "zh": "斯坎迪奇"}},
        "CITY::gn::3166989": {"display_name": {"en": "Scandiano", "zh": "斯坎迪亚诺"}},
        "CITY::gn::3167010": {"display_name": {"en": "Scafati", "zh": "斯卡法蒂"}},
        "CITY::gn::3167022": {"display_name": {"en": "Savona", "zh": "萨沃纳"}},
        "CITY::gn::3167034": {"display_name": {"en": "Savigliano", "zh": "萨维利亚诺"}},
        "CITY::gn::3167044": {"display_name": {"en": "Sava", "zh": "萨瓦"}},
        "CITY::gn::3167053": {"display_name": {"en": "Sassuolo", "zh": "萨索罗"}},
        "CITY::gn::3167104": {"display_name": {"en": "Sarzana", "zh": "萨尔扎纳"}},
        "CITY::gn::3167113": {"display_name": {"en": "Saronno", "zh": "萨龙诺"}},
        "CITY::gn::3167116": {"display_name": {"en": "Sarno", "zh": "萨尔诺"}},
        "CITY::gn::3167184": {"display_name": {"en": "San Vito dei Normanni", "zh": "圣维托-代诺尔曼尼"}},
        "CITY::gn::3167327": {"display_name": {"en": "Santeramo in Colle", "zh": "桑泰拉莫-因科莱"}},
        "CITY::gn::3167393": {"display_name": {"en": "Sant'Antonio Abate", "zh": "圣安东尼奥-阿巴泰"}},
        "CITY::gn::3167419": {"display_name": {"en": "Sant'Antimo", "zh": "圣安蒂莫"}},
        "CITY::gn::3167509": {"display_name": {"en": "Sant'Anastasia", "zh": "圣阿纳斯塔夏"}},
        "CITY::gn::3167561": {"display_name": {"en": "Santa Maria Capua Vetere", "zh": "圣马里亚卡普阿韦泰雷"}},
        "CITY::gn::3167731": {"display_name": {"en": "San Severo", "zh": "圣塞韦罗"}},
        "CITY::gn::3167744": {"display_name": {"en": "San Sebastiano", "zh": "圣塞巴斯蒂亚诺"}},
        "CITY::gn::3167751": {"display_name": {"en": "San Salvo", "zh": "圣萨尔沃"}},
        "CITY::gn::3167777": {"display_name": {"en": "Sanremo", "zh": "圣雷莫"}},
        "CITY::gn::3167940": {"display_name": {"en": "San Nicandro Garganico", "zh": "圣尼坎德罗-加尔加尼科"}},
        "CITY::gn::3167953": {"display_name": {"en": "San Miniato", "zh": "圣米尼亚托"}},
        "CITY::gn::3167954": {"display_name": {"en": "San Miniato Basso", "zh": "下圣米尼亚托"}},
        "CITY::gn::3167978": {"display_name": {"en": "San Mauro Torinese", "zh": "圣毛罗托里内塞"}},
        "CITY::gn::3168175": {"display_name": {"en": "San Lazzaro", "zh": "圣拉扎罗"}},
        "CITY::gn::3168209": {"display_name": {"en": "San Giuseppe Vesuviano", "zh": "圣朱塞佩-维苏威亚诺"}},
        "CITY::gn::3168222": {"display_name": {"en": "San Giuliano Milanese", "zh": "圣朱利亚诺-米拉内塞"}},
        "CITY::gn::3168231": {"display_name": {"en": "San Giovanni Valdarno", "zh": "圣乔瓦尼-瓦尔达诺"}},
        "CITY::gn::3168234": {"display_name": {"en": "San Giovanni Rotondo", "zh": "圣乔瓦尼-罗通多"}},
        "CITY::gn::3168236": {"display_name": {"en": "San Giovanni Lupatoto", "zh": "圣乔瓦尼-卢帕托托"}},
        "CITY::gn::3168239": {"display_name": {"en": "San Giovanni in Persiceto", "zh": "圣乔瓦尼-因佩尔西切托"}},
        "CITY::gn::3168257": {"display_name": {"en": "San Giovanni a Teduccio", "zh": "圣乔瓦尼阿泰杜乔"}},
        "CITY::gn::3168309": {"display_name": {"en": "San Giorgio a Cremano", "zh": "圣乔治-阿克雷马诺"}},
        "CITY::gn::3168414": {"display_name": {"en": "San Donato Milanese", "zh": "圣多纳托-米拉内塞"}},
        "CITY::gn::3168429": {"display_name": {"en": "San Dona di Piave", "zh": "皮亚韦河畔圣多纳"}},
        "CITY::gn::3168514": {"display_name": {"en": "San Bonifacio", "zh": "圣博尼法乔"}},
        "CITY::gn::3168550": {"display_name": {"en": "San Benedetto del Tronto", "zh": "圣贝内代托-德尔特龙托"}},
        "CITY::gn::3168609": {"display_name": {"en": "Saluzzo", "zh": "萨卢佐"}},
        "CITY::gn::3168627": {"display_name": {"en": "Salsomaggiore Terme", "zh": "萨尔索马焦雷泰尔梅"}},
        "CITY::gn::3168730": {"display_name": {"en": "Sacile", "zh": "萨奇莱"}},
        "CITY::gn::3168770": {"display_name": {"en": "Ruvo di Puglia", "zh": "普利亚区鲁沃"}},
        "CITY::gn::3168775": {"display_name": {"en": "Rutigliano", "zh": "鲁蒂利亚诺"}},
        "CITY::gn::3168837": {"display_name": {"en": "Rozzano", "zh": "罗扎诺"}},
        "CITY::gn::3168843": {"display_name": {"en": "Rovigo", "zh": "罗维戈"}},
        "CITY::gn::3168854": {"display_name": {"en": "Rovereto", "zh": "罗韦雷托"}},
        "CITY::gn::3168930": {"display_name": {"en": "Rosignano Solvay-Castiglioncello", "zh": "罗西尼亚诺索尔韦—卡斯蒂廖恩切洛"}},
        "CITY::gn::3168936": {"display_name": {"en": "Roseto degli Abruzzi", "zh": "罗塞托-德利阿布鲁齐"}},
        "CITY::gn::3169056": {"display_name": {"en": "Romano di Lombardia", "zh": "伦巴第大区罗马诺"}},
        "CITY::gn::3169181": {"display_name": {"en": "Rocca di Papa", "zh": "罗卡迪帕帕"}},
        "CITY::gn::3169231": {"display_name": {"en": "Rivoli", "zh": "里沃利"}},
        "CITY::gn::3169272": {"display_name": {"en": "Riva del Garda", "zh": "里瓦-德尔加尔达"}},
        "CITY::gn::3169361": {"display_name": {"en": "Rimini", "zh": "里米尼"}},
        "CITY::gn::3169412": {"display_name": {"en": "Rieti", "zh": "列蒂"}},
        "CITY::gn::3169424": {"display_name": {"en": "Riccione", "zh": "里乔内"}},
        "CITY::gn::3169447": {"display_name": {"en": "Rho", "zh": "罗镇"}},
        "CITY::gn::3169522": {"display_name": {"en": "Reggio nell'Emilia", "zh": "雷焦艾米利亚"}},
        "CITY::gn::3169602": {"display_name": {"en": "Rapallo", "zh": "拉帕洛"}},
        "CITY::gn::3169694": {"display_name": {"en": "Quarto Oggiaro", "zh": "夸尔托奥贾罗"}},
        "CITY::gn::3169724": {"display_name": {"en": "Qualiano", "zh": "夸利亚诺"}},
        "CITY::gn::3169742": {"display_name": {"en": "Putignano", "zh": "普蒂尼亚诺"}},
        "CITY::gn::3169921": {"display_name": {"en": "Prato", "zh": "普拉托"}},
        "CITY::gn::3169984": {"display_name": {"en": "Pozzuoli", "zh": "波佐利"}},
        "CITY::gn::3170055": {"display_name": {"en": "Posillipo", "zh": "波西利波"}},
        "CITY::gn::3170069": {"display_name": {"en": "Porto Torres", "zh": "托雷斯港"}},
        "CITY::gn::3170072": {"display_name": {"en": "Porto Sant'Elpidio", "zh": "圣埃尔皮迪奥港"}},
        "CITY::gn::3170073": {"display_name": {"en": "Porto San Giorgio", "zh": "圣乔治港"}},
        "CITY::gn::3170086": {"display_name": {"en": "Portogruaro", "zh": "格鲁阿罗港"}},
        "CITY::gn::3170102": {"display_name": {"en": "Civitanova Marche", "zh": "奇维塔诺瓦-马尔凯"}},
        "CITY::gn::3170116": {"display_name": {"en": "Portici", "zh": "波蒂奇"}},
        "CITY::gn::3170147": {"display_name": {"en": "Pordenone", "zh": "波代诺内"}},
        "CITY::gn::3170206": {"display_name": {"en": "Ponticelli", "zh": "蓬蒂切利"}},
        "CITY::gn::3170272": {"display_name": {"en": "Pontedera", "zh": "蓬泰代拉"}},
        "CITY::gn::3170335": {"display_name": {"en": "Pompei", "zh": "庞贝"}},
        "CITY::gn::3170341": {"display_name": {"en": "Pomigliano d'Arco", "zh": "波米利亚诺-达尔科"}},
        "CITY::gn::3170342": {"display_name": {"en": "Pomezia", "zh": "波梅齐亚"}},
        "CITY::gn::3170446": {"display_name": {"en": "Poggioreale", "zh": "波焦雷亚莱"}},
        "CITY::gn::3170457": {"display_name": {"en": "Poggiomarino", "zh": "波焦马里诺"}},
        "CITY::gn::3170504": {"display_name": {"en": "Poggibonsi", "zh": "波吉邦西"}},
        "CITY::gn::3170621": {"display_name": {"en": "Pistoia", "zh": "皮斯托亚"}},
        "CITY::gn::3170631": {"display_name": {"en": "Piscinola", "zh": "皮希诺拉"}},
        "CITY::gn::3170659": {"display_name": {"en": "Piossasco", "zh": "皮奥萨斯科"}},
        "CITY::gn::3170674": {"display_name": {"en": "Piombino", "zh": "皮翁比诺"}},
        "CITY::gn::3170676": {"display_name": {"en": "Pioltello", "zh": "皮奥尔泰洛"}},
        "CITY::gn::3170694": {"display_name": {"en": "Pinerolo", "zh": "皮内罗洛"}},
        "CITY::gn::3170778": {"display_name": {"en": "Pietrasanta", "zh": "彼得拉桑塔"}},
        "CITY::gn::3170921": {"display_name": {"en": "Pianura", "zh": "皮亚努拉"}},
        "CITY::gn::3171058": {"display_name": {"en": "Piacenza", "zh": "皮亚琴察"}},
        "CITY::gn::3171173": {"display_name": {"en": "Pesaro", "zh": "佩萨罗"}},
        "CITY::gn::3171366": {"display_name": {"en": "Pavia", "zh": "帕维亚"}},
        "CITY::gn::3171484": {"display_name": {"en": "Parabiago", "zh": "帕拉比亚戈"}},
        "CITY::gn::3171562": {"display_name": {"en": "Palo del Colle", "zh": "帕洛-德尔科莱"}},
        "CITY::gn::3171586": {"display_name": {"en": "Palazzolo sull'Oglio", "zh": "帕拉佐洛苏洛廖"}},
        "CITY::gn::3171664": {"display_name": {"en": "Palagiano", "zh": "帕拉贾诺"}},
        "CITY::gn::3171703": {"display_name": {"en": "Pagani", "zh": "帕加尼"}},
        "CITY::gn::3171728": {"display_name": {"en": "Padova", "zh": "帕多瓦"}},
        "CITY::gn::3171737": {"display_name": {"en": "Paderno Dugnano", "zh": "帕代诺杜尼亚诺"}},
        "CITY::gn::3171778": {"display_name": {"en": "Ottaviano", "zh": "奥塔维亚诺"}},
        "CITY::gn::3171786": {"display_name": {"en": "Ostuni", "zh": "奥斯图尼"}},
        "CITY::gn::3171848": {"display_name": {"en": "Osimo", "zh": "奥西莫"}},
        "CITY::gn::3171900": {"display_name": {"en": "Orta Nova", "zh": "新奥尔塔"}},
        "CITY::gn::3171986": {"display_name": {"en": "Orbassano", "zh": "奥尔巴萨诺"}},
        "CITY::gn::3172116": {"display_name": {"en": "Oderzo", "zh": "奥德尔佐"}},
        "CITY::gn::3172154": {"display_name": {"en": "Nuoro", "zh": "努奥罗"}},
        "CITY::gn::3172170": {"display_name": {"en": "Novi Ligure", "zh": "诺维利古雷"}},
        "CITY::gn::3172184": {"display_name": {"en": "Novate Milanese", "zh": "诺瓦泰米拉内塞"}},
        "CITY::gn::3172191": {"display_name": {"en": "Nova Milanese", "zh": "诺瓦米拉内塞"}},
        "CITY::gn::3172227": {"display_name": {"en": "Nola", "zh": "诺拉"}},
        "CITY::gn::3172228": {"display_name": {"en": "Noicattaro", "zh": "诺伊卡塔罗"}},
        "CITY::gn::3172240": {"display_name": {"en": "Noci", "zh": "诺奇"}},
        "CITY::gn::3172243": {"display_name": {"en": "Nocera Superiore", "zh": "上诺切拉"}},
        "CITY::gn::3172244": {"display_name": {"en": "Nocera Inferiore", "zh": "下诺切拉"}},
        "CITY::gn::3172269": {"display_name": {"en": "Nichelino", "zh": "尼凯利诺"}},
        "CITY::gn::3172287": {"display_name": {"en": "Nettuno", "zh": "聂图诺"}},
        "CITY::gn::3172297": {"display_name": {"en": "Nerviano", "zh": "内尔维亚诺"}},
        "CITY::gn::3172379": {"display_name": {"en": "Nardo", "zh": "纳尔多"}},
        "CITY::gn::3172472": {"display_name": {"en": "Mugnano di Napoli", "zh": "穆尼亚诺-迪那波利"}},
        "CITY::gn::3172479": {"display_name": {"en": "Muggio", "zh": "穆吉奥"}},
        "CITY::gn::3172629": {"display_name": {"en": "Monza", "zh": "蒙扎"}},
        "CITY::gn::3172681": {"display_name": {"en": "Montichiari", "zh": "蒙蒂基亚里"}},
        "CITY::gn::3172718": {"display_name": {"en": "Montevarchi", "zh": "蒙特瓦尔基"}},
        "CITY::gn::3172729": {"display_name": {"en": "Montesilvano", "zh": "蒙泰西尔瓦诺"}},
        "CITY::gn::3172768": {"display_name": {"en": "Monterotondo", "zh": "蒙特罗通多"}},
        "CITY::gn::3172828": {"display_name": {"en": "Montemurlo", "zh": "蒙特穆洛"}},
        "CITY::gn::3172979": {"display_name": {"en": "Montecchio Maggiore-Alte Ceccato", "zh": "蒙泰基奥马焦雷-阿尔泰切卡托"}},
        "CITY::gn::3172996": {"display_name": {"en": "Montecatini-Terme", "zh": "蒙特卡蒂尼-泰尔梅"}},
        "CITY::gn::3173029": {"display_name": {"en": "Montebelluna", "zh": "蒙特贝卢纳"}},
        "CITY::gn::3173124": {"display_name": {"en": "Monselice", "zh": "蒙塞利切"}},
        "CITY::gn::3173131": {"display_name": {"en": "Monopoli", "zh": "莫诺波利"}},
        "CITY::gn::3173153": {"display_name": {"en": "Monfalcone", "zh": "蒙法尔科内"}},
        "CITY::gn::3173160": {"display_name": {"en": "Mondragone", "zh": "蒙德拉戈内"}},
        "CITY::gn::3173162": {"display_name": {"en": "Mondovi", "zh": "蒙多维"}},
        "CITY::gn::3173180": {"display_name": {"en": "Moncalieri", "zh": "蒙卡列里"}},
        "CITY::gn::3173287": {"display_name": {"en": "Molfetta", "zh": "莫尔费塔"}},
        "CITY::gn::3173302": {"display_name": {"en": "Mola di Bari", "zh": "莫拉-迪巴里"}},
        "CITY::gn::3173314": {"display_name": {"en": "Mogliano Veneto", "zh": "莫利亚诺威尼托"}},
        "CITY::gn::3173326": {"display_name": {"en": "Modugno", "zh": "莫杜尼奥"}},
        "CITY::gn::3173369": {"display_name": {"en": "Mirano", "zh": "米拉诺"}},
        "CITY::gn::3173370": {"display_name": {"en": "Mirandola", "zh": "米兰多拉"}},
        "CITY::gn::3173385": {"display_name": {"en": "Mira Taglio", "zh": "米拉塔利奥"}},
        "CITY::gn::3173391": {"display_name": {"en": "Minturno", "zh": "明图尔诺"}},
        "CITY::gn::3173473": {"display_name": {"en": "Miano", "zh": "米亚诺"}},
        "CITY::gn::3173529": {"display_name": {"en": "Mestre", "zh": "梅斯特雷"}},
        "CITY::gn::3173537": {"display_name": {"en": "Mesagne", "zh": "梅萨涅"}},
        "CITY::gn::3173577": {"display_name": {"en": "Merano", "zh": "梅拉诺"}},
        "CITY::gn::3173582": {"display_name": {"en": "Mentana", "zh": "门塔纳"}},
        "CITY::gn::3173599": {"display_name": {"en": "Melzo", "zh": "梅尔佐"}},
        "CITY::gn::3173614": {"display_name": {"en": "Melito di Napoli", "zh": "梅利托-迪那波利"}},
        "CITY::gn::3173631": {"display_name": {"en": "Melegnano", "zh": "梅莱尼亚诺"}},
        "CITY::gn::3173671": {"display_name": {"en": "Meda", "zh": "梅达"}},
        "CITY::gn::3173721": {"display_name": {"en": "Matera", "zh": "马泰拉"}},
        "CITY::gn::3173754": {"display_name": {"en": "Massarosa", "zh": "马萨罗萨"}},
        "CITY::gn::3173762": {"display_name": {"en": "Massafra", "zh": "马萨夫拉"}},
        "CITY::gn::3173775": {"display_name": {"en": "Massa", "zh": "马萨"}},
        "CITY::gn::3173841": {"display_name": {"en": "Martina Franca", "zh": "马丁纳弗兰卡"}},
        "CITY::gn::3173914": {"display_name": {"en": "Marino", "zh": "马里诺"}},
        "CITY::gn::3173931": {"display_name": {"en": "Marina di Massa", "zh": "滨海马萨"}},
        "CITY::gn::3173935": {"display_name": {"en": "Marina di Carrara", "zh": "滨海卡拉拉"}},
        "CITY::gn::3173945": {"display_name": {"en": "Marigliano", "zh": "马里利亚诺"}},
        "CITY::gn::3173949": {"display_name": {"en": "Mariano Comense", "zh": "马里亚诺科门塞"}},
        "CITY::gn::3173962": {"display_name": {"en": "Marghera", "zh": "马格拉"}},
        "CITY::gn::3173995": {"display_name": {"en": "Marcianise", "zh": "马尔恰尼塞"}},
        "CITY::gn::3174021": {"display_name": {"en": "Marano di Napoli", "zh": "马拉诺-迪那波利"}},
        "CITY::gn::3174051": {"display_name": {"en": "Mantova", "zh": "曼托瓦"}},
        "CITY::gn::3174092": {"display_name": {"en": "Manfredonia", "zh": "曼弗雷多尼亚"}},
        "CITY::gn::3174096": {"display_name": {"en": "Manduria", "zh": "曼杜里亚"}},
        "CITY::gn::3174141": {"display_name": {"en": "Malnate", "zh": "马尔纳泰"}},
        "CITY::gn::3174295": {"display_name": {"en": "Magenta", "zh": "马真塔"}},
        "CITY::gn::3174358": {"display_name": {"en": "Maddaloni", "zh": "马达洛尼"}},
        "CITY::gn::3174380": {"display_name": {"en": "Macerata", "zh": "马切拉塔"}},
        "CITY::gn::3174494": {"display_name": {"en": "Lugo", "zh": "卢戈"}},
        "CITY::gn::3174526": {"display_name": {"en": "Lucera", "zh": "卢切拉"}},
        "CITY::gn::3174530": {"display_name": {"en": "Lucca", "zh": "卢卡"}},
        "CITY::gn::3174638": {"display_name": {"en": "Lodi", "zh": "洛迪"}},
        "CITY::gn::3174679": {"display_name": {"en": "Lissone", "zh": "利索内"}},
        "CITY::gn::3174719": {"display_name": {"en": "Limbiate", "zh": "林比亚泰"}},
        "CITY::gn::3174741": {"display_name": {"en": "Lido di Ostia", "zh": "奥斯蒂亚海滨"}},
        "CITY::gn::3174748": {"display_name": {"en": "Lido", "zh": "利多"}},
        "CITY::gn::3174921": {"display_name": {"en": "Legnano", "zh": "莱尼亚诺"}},
        "CITY::gn::3174922": {"display_name": {"en": "Legnago", "zh": "莱尼亚戈"}},
        "CITY::gn::3174945": {"display_name": {"en": "Lecco", "zh": "莱科"}},
        "CITY::gn::3175058": {"display_name": {"en": "Littoria", "zh": "利托里亚"}},
        "CITY::gn::3175081": {"display_name": {"en": "La Spezia", "zh": "拉斯佩齐亚"}},
        "CITY::gn::3175173": {"display_name": {"en": "Lanciano", "zh": "兰恰诺"}},
        "CITY::gn::3175238": {"display_name": {"en": "Lainate", "zh": "拉伊纳泰"}},
        "CITY::gn::3175298": {"display_name": {"en": "Ladispoli", "zh": "拉迪斯波利"}},
        "CITY::gn::3175384": {"display_name": {"en": "Ivrea", "zh": "伊夫雷亚"}},
        "CITY::gn::3175445": {"display_name": {"en": "Isernia", "zh": "伊塞尔尼亚"}},
        "CITY::gn::3175453": {"display_name": {"en": "Ischia Porto", "zh": "伊斯基亚港"}},
        "CITY::gn::3175458": {"display_name": {"en": "Ischia", "zh": "伊斯基亚"}},
        "CITY::gn::3175500": {"display_name": {"en": "Pallanza-Intra-Suna", "zh": "帕兰扎-因特拉-苏纳"}},
        "CITY::gn::3175532": {"display_name": {"en": "Imperia", "zh": "因佩里亚"}},
        "CITY::gn::3175537": {"display_name": {"en": "Imola", "zh": "伊莫拉"}},
        "CITY::gn::3175628": {"display_name": {"en": "Jesi", "zh": "耶西"}},
        "CITY::gn::3175678": {"display_name": {"en": "Guidonia", "zh": "圭多尼亚"}},
        "CITY::gn::3175743": {"display_name": {"en": "Grumo Nevano", "zh": "格鲁莫内瓦诺"}},
        "CITY::gn::3175755": {"display_name": {"en": "Grugliasco", "zh": "格鲁利亚斯科"}},
        "CITY::gn::3175773": {"display_name": {"en": "Grottaglie", "zh": "格罗塔列"}},
        "CITY::gn::3175775": {"display_name": {"en": "Grottaferrata", "zh": "格罗塔费拉塔"}},
        "CITY::gn::3175786": {"display_name": {"en": "Grosseto", "zh": "格罗塞托"}},
        "CITY::gn::3175860": {"display_name": {"en": "Gravina in Puglia", "zh": "普利亚区格拉维纳"}},
        "CITY::gn::3175952": {"display_name": {"en": "Gragnano", "zh": "格拉尼亚诺"}},
        "CITY::gn::3175986": {"display_name": {"en": "Gorizia", "zh": "戈里齐亚"}},
        "CITY::gn::3175990": {"display_name": {"en": "Gorgonzola", "zh": "戈尔贡佐拉"}},
        "CITY::gn::3176041": {"display_name": {"en": "Giussano", "zh": "朱萨诺"}},
        "CITY::gn::3176053": {"display_name": {"en": "Giulianova", "zh": "朱利亚诺瓦"}},
        "CITY::gn::3176059": {"display_name": {"en": "Giugliano in Campania", "zh": "坎帕尼亚区朱利亚诺"}},
        "CITY::gn::3176072": {"display_name": {"en": "Giovinazzo", "zh": "焦维纳佐"}},
        "CITY::gn::3176090": {"display_name": {"en": "Gioia del Colle", "zh": "焦亚-德尔科莱"}},
        "CITY::gn::3176097": {"display_name": {"en": "Ginosa", "zh": "吉诺萨"}},
        "CITY::gn::3176177": {"display_name": {"en": "Ghedi", "zh": "盖迪"}},
        "CITY::gn::3176203": {"display_name": {"en": "Genzano di Roma", "zh": "真扎诺-迪罗马"}},
        "CITY::gn::3176322": {"display_name": {"en": "Garbagnate Milanese", "zh": "加尔巴尼亚泰米拉内塞"}},
        "CITY::gn::3176366": {"display_name": {"en": "Gallipoli", "zh": "加利波利"}},
        "CITY::gn::3176379": {"display_name": {"en": "Galliate", "zh": "加利亚泰"}},
        "CITY::gn::3176391": {"display_name": {"en": "Gallarate", "zh": "加拉拉泰"}},
        "CITY::gn::3176407": {"display_name": {"en": "Galatina", "zh": "加拉蒂纳"}},
        "CITY::gn::3176438": {"display_name": {"en": "Gaeta", "zh": "加埃塔"}},
        "CITY::gn::3176477": {"display_name": {"en": "Fuorigrotta", "zh": "富奥里格罗塔"}},
        "CITY::gn::3176515": {"display_name": {"en": "Frosinone", "zh": "弗罗西诺内"}},
        "CITY::gn::3176560": {"display_name": {"en": "Frattaminore", "zh": "弗拉塔米诺雷"}},
        "CITY::gn::3176561": {"display_name": {"en": "Frattamaggiore", "zh": "弗拉塔马焦雷"}},
        "CITY::gn::3176589": {"display_name": {"en": "Frascati", "zh": "弗拉斯卡蒂"}},
        "CITY::gn::3176603": {"display_name": {"en": "Francavilla Fontana", "zh": "弗兰卡维拉丰塔纳"}},
        "CITY::gn::3176605": {"display_name": {"en": "Francavilla al Mare", "zh": "滨海弗兰卡维拉"}},
        "CITY::gn::3176639": {"display_name": {"en": "Fossano", "zh": "福萨诺"}},
        "CITY::gn::3176722": {"display_name": {"en": "Fornacelle", "zh": "福尔纳切莱"}},
        "CITY::gn::3176733": {"display_name": {"en": "Formigine", "zh": "福尔米吉内"}},
        "CITY::gn::3176738": {"display_name": {"en": "Formia", "zh": "福尔米亚"}},
        "CITY::gn::3176746": {"display_name": {"en": "Forli", "zh": "弗利"}},
        "CITY::gn::3176748": {"display_name": {"en": "Forio", "zh": "福里奥"}},
        "CITY::gn::3176843": {"display_name": {"en": "Fondi", "zh": "丰迪"}},
        "CITY::gn::3176849": {"display_name": {"en": "Follonica", "zh": "福洛尼卡"}},
        "CITY::gn::3176854": {"display_name": {"en": "Foligno", "zh": "福利尼奥"}},
        "CITY::gn::3176923": {"display_name": {"en": "Fiumicino", "zh": "菲乌米奇诺"}},
        "CITY::gn::3176970": {"display_name": {"en": "Fiorano", "zh": "菲奥拉诺"}},
        "CITY::gn::3177029": {"display_name": {"en": "Fidenza", "zh": "菲登扎"}},
        "CITY::gn::3177099": {"display_name": {"en": "Fermo", "zh": "费尔莫"}},
        "CITY::gn::3177171": {"display_name": {"en": "Fasano", "zh": "法萨诺"}},
        "CITY::gn::3177219": {"display_name": {"en": "Fano", "zh": "法诺"}},
        "CITY::gn::3177250": {"display_name": {"en": "Falconara Marittima", "zh": "滨海法尔科纳拉"}},
        "CITY::gn::3177300": {"display_name": {"en": "Faenza", "zh": "法恩扎"}},
        "CITY::gn::3177315": {"display_name": {"en": "Fabriano", "zh": "法布里亚诺"}},
        "CITY::gn::3177337": {"display_name": {"en": "Este", "zh": "埃斯泰"}},
        "CITY::gn::3177363": {"display_name": {"en": "Resina", "zh": "雷西纳"}},
        "CITY::gn::3177372": {"display_name": {"en": "Erba", "zh": "埃尔巴"}},
        "CITY::gn::3177400": {"display_name": {"en": "Empoli", "zh": "恩波利"}},
        "CITY::gn::3177438": {"display_name": {"en": "Eboli", "zh": "埃博利"}},
        "CITY::gn::3177532": {"display_name": {"en": "Domodossola", "zh": "多莫多索拉"}},
        "CITY::gn::3177608": {"display_name": {"en": "Desio", "zh": "代西奥"}},
        "CITY::gn::3177610": {"display_name": {"en": "Desenzano del Garda", "zh": "加尔达湖畔代森扎诺"}},
        "CITY::gn::3177650": {"display_name": {"en": "Dalmine", "zh": "达尔米内"}},
        "CITY::gn::3177664": {"display_name": {"en": "Cusano", "zh": "库萨诺"}},
        "CITY::gn::3177700": {"display_name": {"en": "Cuneo", "zh": "库内奥"}},
        "CITY::gn::3177838": {"display_name": {"en": "Cremona", "zh": "克雷莫纳"}},
        "CITY::gn::3177841": {"display_name": {"en": "Crema", "zh": "克雷马"}},
        "CITY::gn::3178004": {"display_name": {"en": "Corsico", "zh": "科尔西科"}},
        "CITY::gn::3178019": {"display_name": {"en": "Correggio", "zh": "科雷焦"}},
        "CITY::gn::3178074": {"display_name": {"en": "Cornaredo", "zh": "科尔纳雷多"}},
        "CITY::gn::3178087": {"display_name": {"en": "Cormano", "zh": "科尔马诺"}},
        "CITY::gn::3178112": {"display_name": {"en": "Cordenons", "zh": "科尔代农斯"}},
        "CITY::gn::3178131": {"display_name": {"en": "Corato", "zh": "科拉托"}},
        "CITY::gn::3178141": {"display_name": {"en": "Copertino", "zh": "科佩尔蒂诺"}},
        "CITY::gn::3178147": {"display_name": {"en": "Conversano", "zh": "孔韦尔萨诺"}},
        "CITY::gn::3178197": {"display_name": {"en": "Conegliano", "zh": "科内利亚诺"}},
        "CITY::gn::3178283": {"display_name": {"en": "Cologno Monzese", "zh": "科洛尼奥蒙泽塞"}},
        "CITY::gn::3178388": {"display_name": {"en": "Collegno", "zh": "科莱尼奥"}},
        "CITY::gn::3178398": {"display_name": {"en": "Colleferro", "zh": "科莱费罗"}},
        "CITY::gn::3178402": {"display_name": {"en": "Colle di Val d'Elsa", "zh": "埃尔萨谷地科莱"}},
        "CITY::gn::3178619": {"display_name": {"en": "Citta di Castello", "zh": "卡斯泰洛城"}},
        "CITY::gn::3178631": {"display_name": {"en": "Cisterna di Littoria", "zh": "利托里亚奇斯泰尔纳"}},
        "CITY::gn::3178650": {"display_name": {"en": "Cirie", "zh": "奇列"}},
        "CITY::gn::3178671": {"display_name": {"en": "Cinisello Balsamo", "zh": "奇尼塞洛巴尔萨莫"}},
        "CITY::gn::3178738": {"display_name": {"en": "Ciampino", "zh": "钱皮诺"}},
        "CITY::gn::3178745": {"display_name": {"en": "Chivasso", "zh": "基瓦索"}},
        "CITY::gn::3178784": {"display_name": {"en": "Chioggia", "zh": "基奥贾"}},
        "CITY::gn::3178796": {"display_name": {"en": "Chieti", "zh": "基耶蒂"}},
        "CITY::gn::3178818": {"display_name": {"en": "Chieri", "zh": "基耶里"}},
        "CITY::gn::3178832": {"display_name": {"en": "Chiavari", "zh": "基亚瓦里"}},
        "CITY::gn::3178850": {"display_name": {"en": "Chiari", "zh": "基亚里"}},
        "CITY::gn::3178956": {"display_name": {"en": "Cesenatico", "zh": "切塞纳蒂科"}},
        "CITY::gn::3178957": {"display_name": {"en": "Cesena", "zh": "切塞纳"}},
        "CITY::gn::3178972": {"display_name": {"en": "Cesano Maderno", "zh": "切萨诺马代尔诺"}},
        "CITY::gn::3178998": {"display_name": {"en": "Cervia", "zh": "切尔维亚"}},
        "CITY::gn::3178999": {"display_name": {"en": "Cerveteri", "zh": "切尔韦泰里"}},
        "CITY::gn::3179066": {"display_name": {"en": "Cernusco sul Naviglio", "zh": "纳维廖河畔切尔努斯科"}},
        "CITY::gn::3179075": {"display_name": {"en": "Cerignola", "zh": "切里尼奥拉"}},
        "CITY::gn::3179109": {"display_name": {"en": "Cercola", "zh": "切尔科拉"}},
        "CITY::gn::3179162": {"display_name": {"en": "Cento", "zh": "琴托"}},
        "CITY::gn::3179218": {"display_name": {"en": "Ceglie Messapica", "zh": "切列梅萨皮卡"}},
        "CITY::gn::3179235": {"display_name": {"en": "Cecina", "zh": "切奇纳"}},
        "CITY::gn::3179337": {"display_name": {"en": "Cava De Tirreni", "zh": "卡瓦德蒂雷尼"}},
        "CITY::gn::3179347": {"display_name": {"en": "Cattolica", "zh": "卡托利卡"}},
        "CITY::gn::3179415": {"display_name": {"en": "Castiglione delle Stiviere", "zh": "斯蒂维耶雷堡"}},
        "CITY::gn::3179443": {"display_name": {"en": "Castel Volturno", "zh": "沃尔图诺堡"}},
        "CITY::gn::3179560": {"display_name": {"en": "Castel Maggiore", "zh": "马焦雷堡"}},
        "CITY::gn::3179661": {"display_name": {"en": "Castellammare di Stabia", "zh": "卡斯泰拉马雷迪斯塔比亚"}},
        "CITY::gn::3179684": {"display_name": {"en": "Castelfranco Veneto", "zh": "威尼托自由堡"}},
        "CITY::gn::3179686": {"display_name": {"en": "Castelfranco Emilia", "zh": "艾米利亚自由堡"}},
        "CITY::gn::3179781": {"display_name": {"en": "Cassino", "zh": "卡西诺"}},
        "CITY::gn::3179795": {"display_name": {"en": "Cassano d'Adda", "zh": "阿达河畔卡萨诺"}},
        "CITY::gn::3179806": {"display_name": {"en": "Casoria", "zh": "卡索里亚"}},
        "CITY::gn::3179977": {"display_name": {"en": "Cascina", "zh": "卡希纳"}},
        "CITY::gn::3180133": {"display_name": {"en": "Casamassima", "zh": "卡萨马西马"}},
        "CITY::gn::3180172": {"display_name": {"en": "Casalnuovo di Napoli", "zh": "卡萨尔诺沃-迪那波利"}},
        "CITY::gn::3180208": {"display_name": {"en": "Casale Monferrato", "zh": "卡萨莱蒙费拉托"}},
        "CITY::gn::3180224": {"display_name": {"en": "Casalecchio di Reno", "zh": "雷诺河畔卡萨莱基奥"}},
        "CITY::gn::3180240": {"display_name": {"en": "Casal di Principe", "zh": "卡萨尔-迪普林奇佩"}},
        "CITY::gn::3180389": {"display_name": {"en": "Carugate", "zh": "卡鲁加泰"}},
        "CITY::gn::3180423": {"display_name": {"en": "Carrara", "zh": "卡拉拉"}},
        "CITY::gn::3180445": {"display_name": {"en": "Carpi", "zh": "卡尔皮"}},
        "CITY::gn::3180496": {"display_name": {"en": "Carmagnola", "zh": "卡马尼奥拉"}},
        "CITY::gn::3180541": {"display_name": {"en": "Cardito", "zh": "卡尔迪托"}},
        "CITY::gn::3180581": {"display_name": {"en": "Carate Brianza", "zh": "卡拉泰布里安扎"}},
        "CITY::gn::3180601": {"display_name": {"en": "Capua", "zh": "卡普阿"}},
        "CITY::gn::3180733": {"display_name": {"en": "Capannori", "zh": "卡潘诺里"}},
        "CITY::gn::3180758": {"display_name": {"en": "Cantu", "zh": "坎图"}},
        "CITY::gn::3180792": {"display_name": {"en": "Canosa di Puglia", "zh": "卡诺萨-迪普利亚"}},
        "CITY::gn::3181018": {"display_name": {"en": "Campi Bisenzio", "zh": "坎皮比森齐奥"}},
        "CITY::gn::3181125": {"display_name": {"en": "Camaiore", "zh": "卡马约雷"}},
        "CITY::gn::3181258": {"display_name": {"en": "Caivano", "zh": "卡伊瓦诺"}},
        "CITY::gn::3181355": {"display_name": {"en": "Busto Arsizio", "zh": "布斯托-阿西齐奥"}},
        "CITY::gn::3181359": {"display_name": {"en": "Bussolengo", "zh": "布索伦戈"}},
        "CITY::gn::3181471": {"display_name": {"en": "Brusciano", "zh": "布鲁夏诺"}},
        "CITY::gn::3181495": {"display_name": {"en": "Brugherio", "zh": "布鲁盖里奥"}},
        "CITY::gn::3181548": {"display_name": {"en": "Bresso", "zh": "布雷索"}},
        "CITY::gn::3181550": {"display_name": {"en": "Bressanone", "zh": "布雷萨诺内"}},
        "CITY::gn::3181554": {"display_name": {"en": "Brescia", "zh": "布雷西亚"}},
        "CITY::gn::3181631": {"display_name": {"en": "Bra", "zh": "布拉"}},
        "CITY::gn::3181641": {"display_name": {"en": "Bovisio-Masciago", "zh": "博维西奥-马夏戈"}},
        "CITY::gn::3181683": {"display_name": {"en": "Boscoreale", "zh": "博斯科雷亚莱"}},
        "CITY::gn::3181790": {"display_name": {"en": "Borgomanero", "zh": "博尔戈马内罗"}},
        "CITY::gn::3181931": {"display_name": {"en": "Bollate", "zh": "博拉泰"}},
        "CITY::gn::3181995": {"display_name": {"en": "Bitonto", "zh": "比通托"}},
        "CITY::gn::3182007": {"display_name": {"en": "Bisceglie", "zh": "比谢列"}},
        "CITY::gn::3182043": {"display_name": {"en": "Biella", "zh": "比耶拉"}},
        "CITY::gn::3182210": {"display_name": {"en": "Belluno", "zh": "贝卢诺"}},
        "CITY::gn::3182272": {"display_name": {"en": "Battipaglia", "zh": "巴蒂帕利亚"}},
        "CITY::gn::3182289": {"display_name": {"en": "Bastia umbra", "zh": "巴斯蒂亚翁布拉"}},
        "CITY::gn::3182297": {"display_name": {"en": "Bassano del Grappa", "zh": "巴萨诺-德尔格拉帕"}},
        "CITY::gn::3182336": {"display_name": {"en": "Barra", "zh": "巴拉"}},
        "CITY::gn::3182361": {"display_name": {"en": "Bareggio", "zh": "巴雷焦"}},
        "CITY::gn::3182518": {"display_name": {"en": "Bagnoli", "zh": "巴尼奥利"}},
        "CITY::gn::3182599": {"display_name": {"en": "Bacoli", "zh": "巴科利"}},
        "CITY::gn::3182636": {"display_name": {"en": "Avezzano", "zh": "阿韦扎诺"}},
        "CITY::gn::3182640": {"display_name": {"en": "Aversa", "zh": "阿韦尔萨"}},
        "CITY::gn::3182650": {"display_name": {"en": "Avellino", "zh": "阿韦利诺"}},
        "CITY::gn::3182749": {"display_name": {"en": "Ascoli Piceno", "zh": "阿斯科利皮切诺"}},
        "CITY::gn::3182757": {"display_name": {"en": "Arzignano", "zh": "阿尔齐尼亚诺"}},
        "CITY::gn::3182765": {"display_name": {"en": "Arzano", "zh": "阿尔扎诺"}},
        "CITY::gn::3182851": {"display_name": {"en": "Ariccia", "zh": "阿里恰"}},
        "CITY::gn::3182886": {"display_name": {"en": "Arese", "zh": "阿雷塞"}},
        "CITY::gn::3182897": {"display_name": {"en": "Ardea", "zh": "阿尔代亚"}},
        "CITY::gn::3182904": {"display_name": {"en": "Arcore", "zh": "阿尔科雷"}},
        "CITY::gn::3182957": {"display_name": {"en": "Aprilia", "zh": "阿普里利亚"}},
        "CITY::gn::3183005": {"display_name": {"en": "Anzio", "zh": "安齐奥"}},
        "CITY::gn::3183063": {"display_name": {"en": "Angri", "zh": "安格里"}},
        "CITY::gn::3183072": {"display_name": {"en": "Andria", "zh": "安德里亚"}},
        "CITY::gn::3183178": {"display_name": {"en": "Altamura", "zh": "阿尔塔穆拉"}},
        "CITY::gn::3183187": {"display_name": {"en": "Alpignano", "zh": "阿尔皮尼亚诺"}},
        "CITY::gn::3183284": {"display_name": {"en": "Alghero", "zh": "阿尔盖罗"}},
        "CITY::gn::3183299": {"display_name": {"en": "Alessandria", "zh": "亚历山德里亚"}},
        "CITY::gn::3183319": {"display_name": {"en": "Albignasego", "zh": "阿尔比尼亚塞戈"}},
        "CITY::gn::3183343": {"display_name": {"en": "Albenga", "zh": "阿尔本加"}},
        "CITY::gn::3183356": {"display_name": {"en": "Albano Laziale", "zh": "阿尔巴诺拉齐亚莱"}},
        "CITY::gn::3183364": {"display_name": {"en": "Alba", "zh": "阿尔巴"}},
        "CITY::gn::3183412": {"display_name": {"en": "Agropoli", "zh": "阿格罗波利"}},
        "CITY::gn::3183455": {"display_name": {"en": "Afragola", "zh": "阿夫拉戈拉"}},
        "CITY::gn::3183472": {"display_name": {"en": "Adelfia", "zh": "阿德尔菲亚"}},
        "CITY::gn::3183490": {"display_name": {"en": "Acqui Terme", "zh": "阿奎泰尔梅"}},
        "CITY::gn::3183494": {"display_name": {"en": "Acquaviva delle Fonti", "zh": "阿夸维瓦-德莱丰蒂"}},
        "CITY::gn::3183539": {"display_name": {"en": "Acilia-Castel Fusano-Ostia Antica", "zh": "阿奇利亚-卡斯泰尔富萨诺-古奥斯蒂亚"}},
        "CITY::gn::3183541": {"display_name": {"en": "Acerra", "zh": "阿切拉"}},
        "CITY::gn::3183573": {"display_name": {"en": "Abbiategrasso", "zh": "阿比亚泰格拉索"}},
        "CITY::gn::3183587": {"display_name": {"en": "Abano Terme", "zh": "阿巴诺泰尔梅"}},
        "CITY::gn::3184497": {"display_name": {"en": "Peqin", "zh": "佩今"}},
        "CITY::gn::3184517": {"display_name": {"en": "Patos Fshat", "zh": "帕托斯村"}},
        "CITY::gn::3184518": {"display_name": {"en": "Patos", "zh": "帕图斯"}},
        "CITY::gn::3185060": {"display_name": {"en": "Kucove", "zh": "库乔韦"}},
        "CITY::gn::3185211": {"display_name": {"en": "Kavaje", "zh": "卡瓦亚"}},
        "CITY::gn::3185670": {"display_name": {"en": "Fier-Cifci", "zh": "菲耶尔奇夫奇"}},
        "CITY::gn::3186781": {"display_name": {"en": "Zapresic", "zh": "扎普雷希奇"}},
        "CITY::gn::3187047": {"display_name": {"en": "Vukovar", "zh": "武科瓦尔"}},
        "CITY::gn::3187609": {"display_name": {"en": "Visoko", "zh": "维索科"}},
        "CITY::gn::3187719": {"display_name": {"en": "Vinkovci", "zh": "温科夫齐"}},
        "CITY::gn::3188225": {"display_name": {"en": "Velika Kladusa", "zh": "大克拉杜沙"}},
        "CITY::gn::3188244": {"display_name": {"en": "Velika Gorica", "zh": "大戈里察"}},
        "CITY::gn::3188383": {"display_name": {"en": "Varaždin", "zh": "瓦拉日丁"}},
        "CITY::gn::3188402": {"display_name": {"en": "Valjevo", "zh": "瓦列沃"}},
        "CITY::gn::3188434": {"display_name": {"en": "Užice", "zh": "乌日策"}},
        "CITY::gn::3188893": {"display_name": {"en": "Trebinje", "zh": "特雷比涅"}},
        "CITY::gn::3188924": {"display_name": {"en": "Travnik", "zh": "特拉夫尼克"}},
        "CITY::gn::3190103": {"display_name": {"en": "Sremska Mitrovica", "zh": "斯雷姆斯卡米特罗维察"}},
        "CITY::gn::3190359": {"display_name": {"en": "Solin", "zh": "索林"}},
        "CITY::gn::3190589": {"display_name": {"en": "Pozega", "zh": "波热加"}},
        "CITY::gn::3190813": {"display_name": {"en": "Sisak", "zh": "西萨克"}},
        "CITY::gn::3190966": {"display_name": {"en": "Sesvete", "zh": "塞斯韦泰"}},
        "CITY::gn::3191316": {"display_name": {"en": "Samobor", "zh": "萨莫博尔"}},
        "CITY::gn::3191376": {"display_name": {"en": "Šabac", "zh": "沙巴茨"}},
        "CITY::gn::3191429": {"display_name": {"en": "Ruma", "zh": "鲁马"}},
        "CITY::gn::3193161": {"display_name": {"en": "Pljevlja", "zh": "普列夫利亚"}},
        "CITY::gn::3194494": {"display_name": {"en": "Niksic", "zh": "尼克希奇"}},
        "CITY::gn::3196079": {"display_name": {"en": "Lukavac", "zh": "卢卡瓦茨"}},
        "CITY::gn::3196153": {"display_name": {"en": "Loznica", "zh": "洛兹尼察"}},
        "CITY::gn::3197728": {"display_name": {"en": "Koprivnica", "zh": "科普里夫尼察"}},
        "CITY::gn::3197753": {"display_name": {"en": "Capodistria", "zh": "卡波迪斯特里亚"}},
        "CITY::gn::3199145": {"display_name": {"en": "Ilidza", "zh": "伊利扎"}},
        "CITY::gn::3199394": {"display_name": {"en": "Herceg Novi", "zh": "新海尔采格"}},
        "CITY::gn::3199744": {"display_name": {"en": "Gradacac", "zh": "格拉达查茨"}},
        "CITY::gn::3199779": {"display_name": {"en": "Gracanica", "zh": "格拉查尼察"}},
        "CITY::gn::3200396": {"display_name": {"en": "Gorazde", "zh": "戈拉日代"}},
        "CITY::gn::3201984": {"display_name": {"en": "Doboj", "zh": "多博伊"}},
        "CITY::gn::3202220": {"display_name": {"en": "GJakovo", "zh": "贾科沃"}},
        "CITY::gn::3202641": {"display_name": {"en": "Cetinje", "zh": "采蒂涅"}},
        "CITY::gn::3202822": {"display_name": {"en": "Cazin", "zh": "察津"}},
        "CITY::gn::3203099": {"display_name": {"en": "Bugojno", "zh": "布戈伊诺"}},
        "CITY::gn::3203106": {"display_name": {"en": "Budva", "zh": "布德瓦"}},
        "CITY::gn::3203521": {"display_name": {"en": "Brčko", "zh": "布尔奇科"}},
        "CITY::gn::3203653": {"display_name": {"en": "Bosanska Krupa", "zh": "波斯尼亚克鲁帕"}},
        "CITY::gn::3203982": {"display_name": {"en": "Bjelovar", "zh": "别洛瓦尔"}},
        "CITY::gn::3204176": {"display_name": {"en": "Bijelo Polje", "zh": "比耶洛波列"}},
        "CITY::gn::3204186": {"display_name": {"en": "Bijeljina", "zh": "比耶利纳"}},
        "CITY::gn::3204222": {"display_name": {"en": "Bihac", "zh": "比哈奇"}},
        "CITY::gn::3204509": {"display_name": {"en": "Bar", "zh": "巴尔"}},
        "CITY::gn::3219114": {"display_name": {"en": "Spinea-Orgnano", "zh": "斯皮内亚-奥尔尼亚诺"}},
        "CITY::gn::326282": {"display_name": {"en": "Warder", "zh": "瓦尔德尔"}},
        "CITY::gn::333373": {"display_name": {"en": "Kombolcha", "zh": "孔博勒查"}},
        "CITY::gn::3337476": {"display_name": {"en": "Konjic", "zh": "科尼茨"}},
        "CITY::gn::334609": {"display_name": {"en": "Hosa'ina", "zh": "霍萨埃纳"}},
        "CITY::gn::336760": {"display_name": {"en": "Gasuba", "zh": "加苏巴"}},
        "CITY::gn::337405": {"display_name": {"en": "Porto Villagio", "zh": "维拉焦港"}},
        "CITY::gn::339666": {"display_name": {"en": "Bishoftu", "zh": "比绍夫图"}},
        "CITY::gn::339686": {"display_name": {"en": "Debre Tabor", "zh": "德布雷塔博尔"}},
        "CITY::gn::339708": {"display_name": {"en": "Debre Mark'os", "zh": "德布雷马科斯"}},
        "CITY::gn::341742": {"display_name": {"en": "Bonga", "zh": "邦加"}},
        "CITY::gn::342445": {"display_name": {"en": "Bale Hawassa", "zh": "巴莱哈瓦萨"}},
        "CITY::gn::342711": {"display_name": {"en": "Barentú", "zh": "巴伦图"}},
        "CITY::gn::343749": {"display_name": {"en": "Arabi", "zh": "阿拉比"}},
        "CITY::gn::347634": {"display_name": {"en": "Tahta", "zh": "泰赫塔"}},
        "CITY::gn::347907": {"display_name": {"en": "Sinnuris", "zh": "辛努里斯"}},
        "CITY::gn::349076": {"display_name": {"en": "Shubra al Khaymah", "zh": "舒卜拉海迈"}},
        "CITY::gn::350350": {"display_name": {"en": "Rafah", "zh": "拉法"}},
        "CITY::gn::350789": {"display_name": {"en": "Qalyub", "zh": "盖勒尤卜"}},
        "CITY::gn::352181": {"display_name": {"en": "Mit Ghamr", "zh": "米特加穆尔"}},
        "CITY::gn::352354": {"display_name": {"en": "Munuf", "zh": "穆努夫"}},
        "CITY::gn::353219": {"display_name": {"en": "West Giza", "zh": "西吉萨"}},
        "CITY::gn::353225": {"display_name": {"en": "Madinat an Nasr", "zh": "胜利城"}},
        "CITY::gn::353229": {"display_name": {"en": "New Bilbeis", "zh": "新比勒拜斯"}},
        "CITY::gn::353471": {"display_name": {"en": "Ash Shaykh Zuwayd", "zh": "谢赫祖韦德"}},
        "CITY::gn::353492": {"display_name": {"en": "Kirdasah", "zh": "基尔达萨"}},
        "CITY::gn::354775": {"display_name": {"en": "Kafr ad Dawwar", "zh": "道瓦尔"}},
        "CITY::gn::355628": {"display_name": {"en": "Idku", "zh": "伊德库"}},
        "CITY::gn::355795": {"display_name": {"en": "Halwan", "zh": "赫勒万"}},
        "CITY::gn::356436": {"display_name": {"en": "Hada'iq al Qubbah", "zh": "库巴区"}},
        "CITY::gn::358108": {"display_name": {"en": "Disuq", "zh": "迪斯沃克"}},
        "CITY::gn::358600": {"display_name": {"en": "Bush", "zh": "布什"}},
        "CITY::gn::358821": {"display_name": {"en": "Bilqas", "zh": "比勒卡斯"}},
        "CITY::gn::358840": {"display_name": {"en": "Bilbeis", "zh": "比勒拜斯"}},
        "CITY::gn::359815": {"display_name": {"en": "As Sinbillawayn", "zh": "辛比拉韦恩"}},
        "CITY::gn::360048": {"display_name": {"en": "Ashmun", "zh": "阿什蒙"}},
        "CITY::gn::360716": {"display_name": {"en": "Al Matariyah", "zh": "马塔里亚"}},
        "CITY::gn::360754": {"display_name": {"en": "Al Manzalah", "zh": "曼宰莱"}},
        "CITY::gn::360829": {"display_name": {"en": "Al Mahallah al Kubra", "zh": "大迈哈莱"}},
        "CITY::gn::360890": {"display_name": {"en": "Al Khusus", "zh": "胡苏斯"}},
        "CITY::gn::361179": {"display_name": {"en": "Al Hawamidiyah", "zh": "哈瓦米迪亚"}},
        "CITY::gn::361661": {"display_name": {"en": "Akhmim", "zh": "艾赫米姆"}},
        "CITY::gn::362485": {"display_name": {"en": "Abu Kabir", "zh": "阿布·卡比尔"}},
        "CITY::gn::363533": {"display_name": {"en": "Zalinjay", "zh": "扎林盖"}},
        "CITY::gn::363807": {"display_name": {"en": "Winejok", "zh": "温乔克"}},
        "CITY::gn::365742": {"display_name": {"en": "Torit", "zh": "托里特"}},
        "CITY::gn::366847": {"display_name": {"en": "Singa", "zh": "辛加"}},
        "CITY::gn::368277": {"display_name": {"en": "Rabak", "zh": "拉巴克"}},
        "CITY::gn::371712": {"display_name": {"en": "Kuacjok", "zh": "夸乔克"}},
        "CITY::gn::377724": {"display_name": {"en": "Barah", "zh": "巴拉"}},
        "CITY::gn::379251": {"display_name": {"en": "Khartoum North", "zh": "北喀土穆"}},
        "CITY::gn::379302": {"display_name": {"en": "El Geneina Fort", "zh": "朱奈纳堡"}},
        "CITY::gn::380148": {"display_name": {"en": "El Daein", "zh": "杜艾因"}},
        "CITY::gn::383388": {"display_name": {"en": "Siaya", "zh": "夏亚"}},
        "CITY::gn::400769": {"display_name": {"en": "Laascaanood", "zh": "拉斯阿诺德"}},
        "CITY::gn::410142": {"display_name": {"en": "Bi'r al 'Abd", "zh": "比尔阿卜德"}},
        "CITY::gn::52407": {"display_name": {"en": "Ruqi", "zh": "鲁奇"}},
        "CITY::gn::52867": {"display_name": {"en": "Qoryooley", "zh": "戈里奥莱"}},
        "CITY::gn::57289": {"display_name": {"en": "Hargheisa", "zh": "哈尔格萨"}},
        "CITY::gn::60149": {"display_name": {"en": "El Dibir", "zh": "迪比尔"}},
        "CITY::gn::6324534": {"display_name": {"en": "Vrilissia", "zh": "弗里利夏"}},
        "CITY::gn::63400": {"display_name": {"en": "Cabudwaaq", "zh": "阿布德瓦克"}},
        "CITY::gn::63795": {"display_name": {"en": "Burao", "zh": "布拉奥"}},
        "CITY::gn::64021": {"display_name": {"en": "Borama", "zh": "博拉马"}},
        "CITY::gn::64435": {"display_name": {"en": "Berbera", "zh": "柏培拉"}},
        "CITY::gn::6457398": {"display_name": {"en": "Verbania", "zh": "韦尔巴尼亚"}},
        "CITY::gn::6534216": {"display_name": {"en": "Lumezzane", "zh": "卢梅扎内"}},
        "CITY::gn::6534228": {"display_name": {"en": "Guidonia Montecelio", "zh": "圭多尼亚-蒙特切利奥"}},
        "CITY::gn::6534232": {"display_name": {"en": "Lamezia Terme", "zh": "拉梅齐亚泰尔梅"}},
        "CITY::gn::6534234": {"display_name": {"en": "Caronno Pertusella", "zh": "卡龙诺佩尔图塞拉"}},
        "CITY::gn::6534235": {"display_name": {"en": "Cassano Magnago", "zh": "卡萨诺马尼亚戈"}},
        "CITY::gn::6534252": {"display_name": {"en": "San Felice A Cancello", "zh": "圣费利切-阿坎切洛"}},
        "CITY::gn::6534253": {"display_name": {"en": "San Nicola la Strada", "zh": "圣尼古拉-拉斯特拉达"}},
        "CITY::gn::6534256": {"display_name": {"en": "Quarto", "zh": "夸尔托"}},
        "CITY::gn::6534264": {"display_name": {"en": "Orta di Atella", "zh": "奥尔塔-迪阿泰拉"}},
        "CITY::gn::6534267": {"display_name": {"en": "Casavatore", "zh": "卡萨瓦托雷"}},
        "CITY::gn::6534268": {"display_name": {"en": "Volla", "zh": "沃拉"}},
        "CITY::gn::6534275": {"display_name": {"en": "Gravina di Catania", "zh": "格拉维纳-迪卡塔尼亚"}},
        "CITY::gn::6534280": {"display_name": {"en": "Cesano Boscone", "zh": "切萨诺博斯科内"}},
        "CITY::gn::6534284": {"display_name": {"en": "Tor Lupara", "zh": "托尔卢帕拉"}},
        "CITY::gn::65785": {"display_name": {"en": "Afgooye", "zh": "阿夫戈耶"}},
        "CITY::gn::6618983": {"display_name": {"en": "Centar", "zh": "中央区"}},
        "CITY::gn::6619277": {"display_name": {"en": "Knjazevac", "zh": "克尼亚热瓦茨"}},
        "CITY::gn::6620312": {"display_name": {"en": "Torvaianica", "zh": "托尔瓦亚尼卡"}},
        "CITY::gn::6692494": {"display_name": {"en": "Borj Cedria", "zh": "塞德里亚堡"}},
        "CITY::gn::6693840": {"display_name": {"en": "Quartiere Otto", "zh": "第八区"}},
        "CITY::gn::6698332": {"display_name": {"en": "Infernetto", "zh": "因费尔内托"}},
        "CITY::gn::6698333": {"display_name": {"en": "Casal Palocco", "zh": "卡萨尔帕洛科"}},
        "CITY::gn::6698360": {"display_name": {"en": "Babor", "zh": "巴博尔"}},
        "CITY::gn::6913519": {"display_name": {"en": "Samara", "zh": "萨马拉"}},
        "CITY::gn::6946409": {"display_name": {"en": "Al-Karak", "zh": "卡拉克"}},
        "CITY::gn::7303419": {"display_name": {"en": "East Jerusalem", "zh": "东耶路撒冷"}},
        "CITY::gn::733776": {"display_name": {"en": "Giannitsa", "zh": "亚尼察"}},
        "CITY::gn::733905": {"display_name": {"en": "Veroia", "zh": "韦里亚"}},
        "CITY::gn::734150": {"display_name": {"en": "Stavroupoli", "zh": "斯塔夫鲁波利斯"}},
        "CITY::gn::734301": {"display_name": {"en": "Sykies", "zh": "西基埃斯"}},
        "CITY::gn::734426": {"display_name": {"en": "Ptolemaida", "zh": "托勒迈达"}},
        "CITY::gn::734538": {"display_name": {"en": "Polichni", "zh": "波利赫尼"}},
        "CITY::gn::734643": {"display_name": {"en": "Pylaia", "zh": "皮莱亚"}},
        "CITY::gn::734712": {"display_name": {"en": "Peraia", "zh": "派雷阿"}},
        "CITY::gn::734771": {"display_name": {"en": "Panorama", "zh": "帕诺拉马"}},
        "CITY::gn::734883": {"display_name": {"en": "Oraiokastro", "zh": "奥雷奥卡斯特龙"}},
        "CITY::gn::735030": {"display_name": {"en": "Naousa", "zh": "纳乌萨"}},
        "CITY::gn::735215": {"display_name": {"en": "Menemeni", "zh": "梅内梅尼"}},
        "CITY::gn::735563": {"display_name": {"en": "Kozani", "zh": "科扎尼"}},
        "CITY::gn::735736": {"display_name": {"en": "Kilkis", "zh": "基尔基斯"}},
        "CITY::gn::736083": {"display_name": {"en": "Kalamaria", "zh": "卡拉马里亚"}},
        "CITY::gn::736229": {"display_name": {"en": "Florina", "zh": "弗洛里纳"}},
        "CITY::gn::736291": {"display_name": {"en": "Evosmos", "zh": "埃沃斯莫斯"}},
        "CITY::gn::736336": {"display_name": {"en": "Eleftherio - Kordelio", "zh": "埃莱夫塞里奥-科尔代利奥"}},
        "CITY::gn::736357": {"display_name": {"en": "Edessa", "zh": "埃泽萨"}},
        "CITY::gn::736621": {"display_name": {"en": "Agios Athanasios", "zh": "圣阿萨纳西奥斯"}},
        "CITY::gn::7498240": {"display_name": {"en": "West Jerusalem", "zh": "西耶路撒冷"}},
        "CITY::gn::7799991": {"display_name": {"en": "New Cairo", "zh": "新开罗"}},
        "CITY::gn::783508": {"display_name": {"en": "Bulqize", "zh": "布尔奇察"}},
        "CITY::gn::783770": {"display_name": {"en": "Zvecan", "zh": "兹韦钱"}},
        "CITY::gn::7838895": {"display_name": {"en": "Russeifa", "zh": "鲁赛法"}},
        "CITY::gn::783920": {"display_name": {"en": "Zemun", "zh": "泽蒙"}},
        "CITY::gn::784024": {"display_name": {"en": "Zaječar", "zh": "扎耶查尔"}},
        "CITY::gn::784097": {"display_name": {"en": "Vushtrri", "zh": "武契特尔恩"}},
        "CITY::gn::784136": {"display_name": {"en": "Vršac", "zh": "弗尔沙茨"}},
        "CITY::gn::784372": {"display_name": {"en": "Vitina", "zh": "维蒂纳"}},
        "CITY::gn::784759": {"display_name": {"en": "Ferizaj", "zh": "乌罗舍瓦茨"}},
        "CITY::gn::784873": {"display_name": {"en": "Trstenik", "zh": "特雷斯塔尼克"}},
        "CITY::gn::785238": {"display_name": {"en": "Suva Reka", "zh": "苏瓦雷卡"}},
        "CITY::gn::785485": {"display_name": {"en": "Shtime", "zh": "什蒂姆列"}},
        "CITY::gn::785559": {"display_name": {"en": "Stara Pazova", "zh": "旧帕佐瓦"}},
        "CITY::gn::785615": {"display_name": {"en": "Sremcica", "zh": "斯雷姆契察"}},
        "CITY::gn::785753": {"display_name": {"en": "Smederevska Palanka", "zh": "斯梅代雷沃帕兰卡"}},
        "CITY::gn::785756": {"display_name": {"en": "Smederevo", "zh": "斯梅代雷沃"}},
        "CITY::gn::785965": {"display_name": {"en": "Senta", "zh": "森塔"}},
        "CITY::gn::786690": {"display_name": {"en": "Prokuplje", "zh": "普罗库普列"}},
        "CITY::gn::786712": {"display_name": {"en": "Prizren", "zh": "普里兹伦"}},
        "CITY::gn::786714": {"display_name": {"en": "Pristina", "zh": "普里什蒂纳"}},
        "CITY::gn::786827": {"display_name": {"en": "Pozarevac", "zh": "波扎雷瓦茨"}},
        "CITY::gn::786950": {"display_name": {"en": "Podujeva", "zh": "波杜耶沃"}},
        "CITY::gn::7870039": {"display_name": {"en": "Ouerdanine", "zh": "韦尔达宁"}},
        "CITY::gn::7870240": {"display_name": {"en": "La Gazelle", "zh": "拉加泽勒"}},
        "CITY::gn::787157": {"display_name": {"en": "Peje", "zh": "佩奇"}},
        "CITY::gn::787237": {"display_name": {"en": "Pančevo", "zh": "潘切沃"}},
        "CITY::gn::787456": {"display_name": {"en": "Orahovac", "zh": "奥拉霍瓦茨"}},
        "CITY::gn::787516": {"display_name": {"en": "Obrenovac", "zh": "奥布雷诺瓦茨"}},
        "CITY::gn::787595": {"display_name": {"en": "Novi Pazar", "zh": "新帕扎尔"}},
        "CITY::gn::787615": {"display_name": {"en": "Nova Pazova", "zh": "新帕佐瓦"}},
        "CITY::gn::787718": {"display_name": {"en": "Negotin", "zh": "内戈廷"}},
        "CITY::gn::788470": {"display_name": {"en": "Llazice", "zh": "拉齐察"}},
        "CITY::gn::788709": {"display_name": {"en": "Leskovac", "zh": "莱斯科瓦茨"}},
        "CITY::gn::788731": {"display_name": {"en": "Leposaviq", "zh": "莱波萨维奇"}},
        "CITY::gn::788771": {"display_name": {"en": "Lazarevac", "zh": "拉扎雷瓦茨"}},
        "CITY::gn::788975": {"display_name": {"en": "Kruševac", "zh": "克鲁舍瓦茨"}},
        "CITY::gn::789107": {"display_name": {"en": "Kraljevo", "zh": "克拉列沃"}},
        "CITY::gn::789225": {"display_name": {"en": "Mitrovice", "zh": "米特罗维察"}},
        "CITY::gn::789228": {"display_name": {"en": "Kosovo Polje", "zh": "科索沃波列"}},
        "CITY::gn::789518": {"display_name": {"en": "Kikinda", "zh": "基金达"}},
        "CITY::gn::789923": {"display_name": {"en": "Jagodina", "zh": "雅戈丁那"}},
        "CITY::gn::789996": {"display_name": {"en": "Istok", "zh": "伊斯托克"}},
        "CITY::gn::790015": {"display_name": {"en": "Ingija", "zh": "因吉亚"}},
        "CITY::gn::790367": {"display_name": {"en": "Gornji Milanovac", "zh": "上米拉诺瓦茨"}},
        "CITY::gn::790674": {"display_name": {"en": "Gjilan", "zh": "格尼拉内"}},
        "CITY::gn::790701": {"display_name": {"en": "Glogovac", "zh": "格洛戈瓦茨"}},
        "CITY::gn::791580": {"display_name": {"en": "Decan", "zh": "代查尼"}},
        "CITY::gn::791646": {"display_name": {"en": "Gjakove", "zh": "贾科维察"}},
        "CITY::gn::791678": {"display_name": {"en": "Cuprija", "zh": "丘普里亚"}},
        "CITY::gn::792456": {"display_name": {"en": "Bor", "zh": "博尔"}},
        "CITY::gn::793111": {"display_name": {"en": "Arangelovac", "zh": "阿兰杰洛瓦茨"}},
        "CITY::gn::7931933": {"display_name": {"en": "Ol Kalou", "zh": "奥尔卡卢"}},
        "CITY::gn::7931934": {"display_name": {"en": "Kitengela", "zh": "基滕盖拉"}},
        "CITY::gn::8134081": {"display_name": {"en": "Al Qahirah al Jadidah", "zh": "新开罗"}},
        "CITY::gn::8199394": {"display_name": {"en": "Ariel", "zh": "阿里埃勒"}},
        "CITY::gn::8201845": {"display_name": {"en": "Gerakas", "zh": "耶拉卡斯"}},
        "CITY::gn::8224092": {"display_name": {"en": "Bellaria-Igea Marina", "zh": "贝拉里亚-伊贾马里纳"}},
        "CITY::gn::8299780": {"display_name": {"en": "Juja", "zh": "朱贾"}},
        "CITY::gn::8310138": {"display_name": {"en": "Ilioupoli", "zh": "伊利乌波利斯"}},
        "CITY::gn::8310183": {"display_name": {"en": "Korydallos", "zh": "科里达洛斯"}},
        "CITY::gn::8358544": {"display_name": {"en": "Zografos", "zh": "佐格拉富"}},
        "CITY::gn::8358562": {"display_name": {"en": "Pefki", "zh": "派夫基"}},
        "CITY::gn::8358563": {"display_name": {"en": "Agioi Anargyroi", "zh": "圣阿纳伊里"}},
        "CITY::gn::8378910": {"display_name": {"en": "Villanova", "zh": "维拉诺瓦"}},
        "CITY::gn::8394392": {"display_name": {"en": "Marina di Ardea-Tor San Lorenzo", "zh": "滨海阿尔代亚-托尔圣洛伦佐"}},
        "CITY::gn::8449763": {"display_name": {"en": "Lang'ata", "zh": "兰加塔"}},
        "CITY::gn::8478257": {"display_name": {"en": "Agios Ioannis Rentis", "zh": "圣约阿尼斯伦蒂"}},
        "CITY::gn::8504621": {"display_name": {"en": "Gereida", "zh": "盖雷达"}},
        "CITY::gn::8643798": {"display_name": {"en": "Arsi Negele", "zh": "阿尔西内格莱"}},
        "CITY::gn::89055": {"display_name": {"en": "Beda Littoria", "zh": "贝达利托里亚"}},
        "CITY::gn::8948703": {"display_name": {"en": "San Paolo", "zh": "圣保罗"}},
        "CITY::gn::8948704": {"display_name": {"en": "Monterusciello", "zh": "蒙泰鲁谢洛"}},
        "CITY::gn::8948705": {"display_name": {"en": "Romano Banco", "zh": "罗马诺班科"}},
        "CITY::gn::8948706": {"display_name": {"en": "Casa Santa", "zh": "卡萨圣塔"}},
        "CITY::gn::8948708": {"display_name": {"en": "Arpino", "zh": "阿尔皮诺"}},
        "CITY::gn::8948709": {"display_name": {"en": "Taranto Nord", "zh": "北塔兰托"}},
        "CITY::gn::9166066": {"display_name": {"en": "Mlolongo", "zh": "姆洛隆戈"}},
        "CITY::ne::1159112749": {"display_name": {"en": "Medenina", "zh": "梅代尼纳"}},
        "CITY::ne::1159112779": {"display_name": {"en": "Tatauine", "zh": "塔陶伊内"}},
        "CITY::ne::1159112811": {"display_name": {"en": "Libertina", "zh": "利贝尔蒂纳"}},
        "CITY::ne::1159112859": {"display_name": {"en": "Siliana", "zh": "锡勒亚奈"}},
        "CITY::ne::1159112873": {"display_name": {"en": "Madia", "zh": "马迪亚"}},
        "CITY::ne::1159116563": {"display_name": {"en": "Bu'ale", "zh": "布阿莱"}},
        "CITY::ne::1159116581": {"display_name": {"en": "Dusmareb", "zh": "杜萨马雷卜"}},
        "CITY::ne::1159118027": {"display_name": {"en": "Sebenico", "zh": "塞贝尼科"}},
        "CITY::ne::1159118087": {"display_name": {"en": "Shibin Al Kawm", "zh": "希宾库姆"}},
        "CITY::ne::1159118179": {"display_name": {"en": "Tagiura", "zh": "塔朱拉"}},
        "CITY::ne::1159119221": {"display_name": {"en": "Nabatieh", "zh": "纳巴提耶"}},
        "CITY::ne::1159120009": {"display_name": {"en": "Cuces", "zh": "库切斯"}},
        "CITY::ne::1159120029": {"display_name": {"en": "Porto Edda", "zh": "艾达港"}},
        "CITY::ne::1159120047": {"display_name": {"en": "Ersekë", "zh": "爱尔塞克"}},
        "CITY::ne::1159120077": {"display_name": {"en": "Coriza", "zh": "科里扎"}},
        "CITY::ne::1159120207": {"display_name": {"en": "Argirocastro", "zh": "阿尔吉罗卡斯特罗"}},
        "CITY::ne::1159120945": {"display_name": {"en": "Igilgili", "zh": "伊吉尔吉利"}},
        "CITY::ne::1159120991": {"display_name": {"en": "Tizi Uzu", "zh": "提济乌祖"}},
        "CITY::ne::1159121009": {"display_name": {"en": "Burj Bu Arrérigge", "zh": "阿雷里赫堡"}},
        "CITY::ne::1159121019": {"display_name": {"en": "Masila", "zh": "马西拉"}},
        "CITY::ne::1159121039": {"display_name": {"en": "Calama", "zh": "卡拉马"}},
        "CITY::ne::1159121947": {"display_name": {"en": "Ramalie", "zh": "拉马利埃"}},
        "CITY::ne::1159122273": {"display_name": {"en": "Bentiu", "zh": "本提乌"}},
        "CITY::ne::1159122553": {"display_name": {"en": "Auasa", "zh": "阿瓦萨"}},
        "CITY::ne::1159129477": {"display_name": {"en": "Sidone", "zh": "西多内"}},
        "CITY::ne::1159129715": {"display_name": {"en": "Reggio Calabria", "zh": "雷焦卡拉布里亚"}},
        "CITY::ne::1159129739": {"display_name": {"en": "Salt", "zh": "萨尔特"}},
        "CITY::ne::1159129743": {"display_name": {"en": "Zarca", "zh": "扎尔卡"}},
        "CITY::ne::1159129771": {"display_name": {"en": "Treviso", "zh": "特雷维索"}},
        "CITY::ne::1159129803": {"display_name": {"en": "Annesi", "zh": "安内西"}},
        "CITY::ne::1159130051": {"display_name": {"en": "Fiume", "zh": "阜姆"}},
        "CITY::ne::1159130717": {"display_name": {"en": "Bersabea", "zh": "贝尔谢巴"}},
        "CITY::ne::1159131625": {"display_name": {"en": "Bečkerek", "zh": "贝奇凯雷克"}},
        "CITY::ne::1159132141": {"display_name": {"en": "Valona", "zh": "瓦洛纳"}},
        "CITY::ne::1159132349": {"display_name": {"en": "Ebro", "zh": "埃布罗"}},
        "CITY::ne::1159133835": {"display_name": {"en": "Zarzis", "zh": "杰尔吉斯"}},
        "CITY::ne::1159133853": {"display_name": {"en": "Vaga", "zh": "瓦加"}},
        "CITY::ne::1159133857": {"display_name": {"en": "Biserta", "zh": "比塞大"}},
        "CITY::ne::1159133869": {"display_name": {"en": "Sicca Veneria", "zh": "西卡韦内里亚"}},
        "CITY::ne::1159133887": {"display_name": {"en": "Cairuan", "zh": "凯鲁安"}},
        "CITY::ne::1159133927": {"display_name": {"en": "Ad-Damazin", "zh": "达马津"}},
        "CITY::ne::1159134951": {"display_name": {"en": "Maridi", "zh": "迈里迪"}},
        "CITY::ne::1159134965": {"display_name": {"en": "Nasir", "zh": "纳西尔"}},
        "CITY::ne::1159134969": {"display_name": {"en": "Gogrial", "zh": "戈格里亚勒"}},
        "CITY::ne::1159134979": {"display_name": {"en": "Shendi", "zh": "尚迪"}},
        "CITY::ne::1159135019": {"display_name": {"en": "Ed Dueim", "zh": "杜韦姆"}},
        "CITY::ne::1159135023": {"display_name": {"en": "Umm Ruwaba", "zh": "乌姆鲁瓦拜"}},
        "CITY::ne::1159135743": {"display_name": {"en": "En Nahud", "zh": "努胡德"}},
        "CITY::ne::1159136229": {"display_name": {"en": "Mwingi", "zh": "姆温基"}},
        "CITY::ne::1159136243": {"display_name": {"en": "Nanyuki", "zh": "纳纽基"}},
        "CITY::ne::1159136283": {"display_name": {"en": "Kitale", "zh": "基塔莱"}},
        "CITY::ne::1159137877": {"display_name": {"en": "Villabruzzi", "zh": "阿布鲁齐村"}},
        "CITY::ne::1159137895": {"display_name": {"en": "Aluula", "zh": "阿卢拉"}},
        "CITY::ne::1159138965": {"display_name": {"en": "Homs", "zh": "霍姆斯"}},
        "CITY::ne::1159138975": {"display_name": {"en": "Umm al Ahrar", "zh": "乌姆阿赫拉尔"}},
        "CITY::ne::1159138981": {"display_name": {"en": "Zauia", "zh": "扎乌伊亚"}},
        "CITY::ne::1159138985": {"display_name": {"en": "Garian", "zh": "加里安"}},
        "CITY::ne::1159138997": {"display_name": {"en": "Beni Ulid", "zh": "贝尼乌利德"}},
        "CITY::ne::1159139001": {"display_name": {"en": "Barce", "zh": "巴尔切"}},
        "CITY::ne::1159139005": {"display_name": {"en": "Beda Littoria", "zh": "贝达利托里亚"}},
        "CITY::ne::1159139029": {"display_name": {"en": "Sidra", "zh": "锡德拉"}},
        "CITY::ne::1159139451": {"display_name": {"en": "Ravenna", "zh": "拉韦纳"}},
        "CITY::ne::1159139461": {"display_name": {"en": "Bologna", "zh": "博洛尼亚"}},
        "CITY::ne::1159139469": {"display_name": {"en": "Cagliari", "zh": "卡利亚里"}},
        "CITY::ne::1159139509": {"display_name": {"en": "Foggia", "zh": "福贾"}},
        "CITY::ne::1159139527": {"display_name": {"en": "Messina", "zh": "墨西拿"}},
        "CITY::ne::1159139537": {"display_name": {"en": "Siracusa", "zh": "锡拉库萨"}},
        "CITY::ne::1159139545": {"display_name": {"en": "L'Aquila", "zh": "拉奎拉"}},
        "CITY::ne::1159139555": {"display_name": {"en": "Ancona", "zh": "安科纳"}},
        "CITY::ne::1159139563": {"display_name": {"en": "Acaba", "zh": "亚喀巴"}},
        "CITY::ne::1159139569": {"display_name": {"en": "Al-Karak", "zh": "卡拉克"}},
        "CITY::ne::1159139581": {"display_name": {"en": "Bergamo", "zh": "贝加莫"}},
        "CITY::ne::1159139591": {"display_name": {"en": "Bolzano", "zh": "博尔扎诺"}},
        "CITY::ne::1159140363": {"display_name": {"en": "Spalato", "zh": "斯帕拉托"}},
        "CITY::ne::1159140367": {"display_name": {"en": "Zara", "zh": "扎拉"}},
        "CITY::ne::1159140381": {"display_name": {"en": "Mansoura", "zh": "曼索拉"}},
        "CITY::ne::1159140385": {"display_name": {"en": "Damietta", "zh": "达米埃塔"}},
        "CITY::ne::1159140521": {"display_name": {"en": "Teseney", "zh": "特瑟内"}},
        "CITY::ne::1159140525": {"display_name": {"en": "Agordat", "zh": "阿科达特"}},
        "CITY::ne::1159140529": {"display_name": {"en": "Massáua", "zh": "马萨瓦"}},
        "CITY::ne::1159140531": {"display_name": {"en": "Chéren", "zh": "克伦"}},
        "CITY::ne::1159140533": {"display_name": {"en": "Adi Ugri", "zh": "阿迪乌格里"}},
        "CITY::ne::1159140643": {"display_name": {"en": "Pola", "zh": "波拉"}},
        "CITY::ne::1159141961": {"display_name": {"en": "Aiaccio", "zh": "阿雅克肖"}},
        "CITY::ne::1159142179": {"display_name": {"en": "Corfu", "zh": "科孚"}},
        "CITY::ne::1159142191": {"display_name": {"en": "Agrinio", "zh": "阿格里尼奥"}},
        "CITY::ne::1159142281": {"display_name": {"en": "Caifa", "zh": "卡伊法"}},
        "CITY::ne::1159142287": {"display_name": {"en": "Nazaret", "zh": "拿撒勒"}},
        "CITY::ne::1159142295": {"display_name": {"en": "Debre Berhan", "zh": "德布莱贝尔汉"}},
        "CITY::ne::1159142309": {"display_name": {"en": "Axum", "zh": "阿克苏姆"}},
        "CITY::ne::1159142335": {"display_name": {"en": "Nekemte", "zh": "内凯姆特"}},
        "CITY::ne::1159142345": {"display_name": {"en": "Shashamane", "zh": "沙沙马内"}},
        "CITY::ne::1159142363": {"display_name": {"en": "Giggiga", "zh": "吉吉加"}},
        "CITY::ne::1159144543": {"display_name": {"en": "Durazzo", "zh": "杜拉佐"}},
        "CITY::ne::1159144547": {"display_name": {"en": "Scutari", "zh": "斯库塔里"}},
        "CITY::ne::1159144967": {"display_name": {"en": "Gianet", "zh": "贾奈特"}},
        "CITY::ne::1159144975": {"display_name": {"en": "In Amguel", "zh": "因阿姆盖勒"}},
        "CITY::ne::1159144985": {"display_name": {"en": "El Ued", "zh": "埃尔韦德"}},
        "CITY::ne::1159145015": {"display_name": {"en": "Saldae", "zh": "萨尔达埃"}},
        "CITY::ne::1159145025": {"display_name": {"en": "Buira", "zh": "布伊拉"}},
        "CITY::ne::1159145033": {"display_name": {"en": "Tagaste", "zh": "塔加斯泰"}},
        "CITY::ne::1159145039": {"display_name": {"en": "Theveste", "zh": "泰韦斯泰"}},
        "CITY::ne::1159146065": {"display_name": {"en": "Nàplusa", "zh": "纳普卢萨"}},
        "CITY::ne::1159146875": {"display_name": {"en": "Torino", "zh": "都灵"}},
        "CITY::ne::1159147221": {"display_name": {"en": "Nizza", "zh": "尼斯"}},
        "CITY::ne::1159147487": {"display_name": {"en": "Safasso", "zh": "萨法索"}},
        "CITY::ne::1159147873": {"display_name": {"en": "Aweil", "zh": "乌韦勒"}},
        "CITY::ne::1159147961": {"display_name": {"en": "Rumbek", "zh": "伦拜克"}},
        "CITY::ne::1159147965": {"display_name": {"en": "Bor", "zh": "博尔"}},
        "CITY::ne::1159147981": {"display_name": {"en": "Kosti", "zh": "库斯提"}},
        "CITY::ne::1159147983": {"display_name": {"en": "Sennar", "zh": "森纳尔"}},
        "CITY::ne::1159147995": {"display_name": {"en": "Nimule", "zh": "尼穆莱"}},
        "CITY::ne::1159148077": {"display_name": {"en": "Merca", "zh": "梅尔卡"}},
        "CITY::ne::1159148157": {"display_name": {"en": "Beledweyne", "zh": "贝莱德文"}},
        "CITY::ne::1159148159": {"display_name": {"en": "Bender Cassim", "zh": "本德尔卡西姆"}},
        "CITY::ne::1159148161": {"display_name": {"en": "Bayla", "zh": "贝拉"}},
        "CITY::ne::1159148163": {"display_name": {"en": "Rocca Littorio", "zh": "利托里奥堡"}},
        "CITY::ne::1159148165": {"display_name": {"en": "Eyl", "zh": "埃尔"}},
        "CITY::ne::1159148167": {"display_name": {"en": "Garoe", "zh": "加罗埃"}},
        "CITY::ne::1159148195": {"display_name": {"en": "Jamame", "zh": "贾马梅"}},
        "CITY::ne::1159148197": {"display_name": {"en": "Chisimaio", "zh": "基斯马尤"}},
        "CITY::ne::1159148297": {"display_name": {"en": "Genova", "zh": "热那亚"}},
        "CITY::ne::1159148305": {"display_name": {"en": "Nacùru", "zh": "纳库鲁"}},
        "CITY::ne::1159148593": {"display_name": {"en": "Gadames", "zh": "加达梅斯"}},
        "CITY::ne::1159148597": {"display_name": {"en": "Hon", "zh": "霍恩"}},
        "CITY::ne::1159148599": {"display_name": {"en": "Brach", "zh": "布拉克"}},
        "CITY::ne::1159148605": {"display_name": {"en": "Murzuch", "zh": "穆尔祖格"}},
        "CITY::ne::1159148607": {"display_name": {"en": "Agedabia", "zh": "艾季达比亚"}},
        "CITY::ne::1159148615": {"display_name": {"en": "Tobruch", "zh": "托布鲁克"}},
        "CITY::ne::1159148623": {"display_name": {"en": "Tripoli del Levante", "zh": "黎凡特的黎波里"}},
        "CITY::ne::1159148625": {"display_name": {"en": "Debre Marqos", "zh": "德布雷马科斯"}},
        "CITY::ne::1159148627": {"display_name": {"en": "Dessiè", "zh": "德西埃"}},
        "CITY::ne::1159148631": {"display_name": {"en": "Arba Minghi", "zh": "阿尔巴明吉"}},
        "CITY::ne::1159148633": {"display_name": {"en": "Harrar", "zh": "哈勒尔"}},
        "CITY::ne::1159148639": {"display_name": {"en": "Gimma", "zh": "吉马"}},
        "CITY::ne::1159148643": {"display_name": {"en": "Neghelli", "zh": "内盖利"}},
        "CITY::ne::1159149031": {"display_name": {"en": "In Sala", "zh": "因萨拉"}},
        "CITY::ne::1159149035": {"display_name": {"en": "El Menia", "zh": "梅尼亚"}},
        "CITY::ne::1159149037": {"display_name": {"en": "Laguat", "zh": "拉瓜特"}},
        "CITY::ne::1159149039": {"display_name": {"en": "Tuggurt", "zh": "图古尔特"}},
        "CITY::ne::1159149041": {"display_name": {"en": "Uargla", "zh": "瓦尔格拉"}},
        "CITY::ne::1159149043": {"display_name": {"en": "Vescera", "zh": "韦斯切拉"}},
        "CITY::ne::1159149045": {"display_name": {"en": "Fallaba", "zh": "法拉巴"}},
        "CITY::ne::1159149047": {"display_name": {"en": "Setifi", "zh": "塞蒂菲"}},
        "CITY::ne::1159149049": {"display_name": {"en": "Batina", "zh": "巴蒂纳"}},
        "CITY::ne::1159149451": {"display_name": {"en": "Malakal", "zh": "马拉卡勒"}},
        "CITY::ne::1159149453": {"display_name": {"en": "Omdurman", "zh": "乌姆杜尔曼"}},
        "CITY::ne::1159149751": {"display_name": {"en": "Firenze", "zh": "佛罗伦萨"}},
        "CITY::ne::1159149755": {"display_name": {"en": "Catania", "zh": "卡塔尼亚"}},
        "CITY::ne::1159149855": {"display_name": {"en": "Port-Saïd", "zh": "塞得港"}},
        "CITY::ne::1159149867": {"display_name": {"en": "Ássab", "zh": "阿萨布"}},
        "CITY::ne::1159149869": {"display_name": {"en": "Gibuti", "zh": "吉布提"}},
        "CITY::ne::1159150075": {"display_name": {"en": "El Giof", "zh": "焦夫"}},
        "CITY::ne::1159150081": {"display_name": {"en": "Misurata", "zh": "米苏拉塔"}},
        "CITY::ne::1159150083": {"display_name": {"en": "Zuara", "zh": "祖阿拉"}},
        "CITY::ne::1159150091": {"display_name": {"en": "Bahr dar Ghiorhis", "zh": "巴赫达尔吉奥里斯"}},
        "CITY::ne::1159150093": {"display_name": {"en": "Macallè", "zh": "马卡莱"}},
        "CITY::ne::1159150097": {"display_name": {"en": "Diredaua", "zh": "德雷达瓦"}},
        "CITY::ne::1159150277": {"display_name": {"en": "Venezia", "zh": "威尼斯"}},
        "CITY::ne::1159150341": {"display_name": {"en": "Ippona Regio", "zh": "伊波纳雷吉奥"}},
        "CITY::ne::1159150349": {"display_name": {"en": "Costantina", "zh": "君士坦丁纳"}},
        "CITY::ne::1159150445": {"display_name": {"en": "Gaza", "zh": "加沙"}},
        "CITY::ne::1159150537": {"display_name": {"en": "Tunisi", "zh": "突尼斯"}},
        "CITY::ne::1159150633": {"display_name": {"en": "Dongola", "zh": "栋古拉"}},
        "CITY::ne::1159150637": {"display_name": {"en": "Kassala", "zh": "卡萨拉"}},
        "CITY::ne::1159150715": {"display_name": {"en": "Mogadiscio", "zh": "摩加迪沙"}},
        "CITY::ne::1159150873": {"display_name": {"en": "Asmára", "zh": "阿斯马拉"}},
        "CITY::ne::1159150951": {"display_name": {"en": "Sebha", "zh": "塞卜哈"}},
        "CITY::ne::1159150953": {"display_name": {"en": "Bengasi", "zh": "班加西"}},
        "CITY::ne::1159150957": {"display_name": {"en": "Baruti", "zh": "巴鲁蒂"}},
        "CITY::ne::1159151145": {"display_name": {"en": "Gardaia", "zh": "加尔代亚"}},
        "CITY::ne::1159151191": {"display_name": {"en": "Victoria", "zh": "维多利亚"}},
        "CITY::ne::1159151199": {"display_name": {"en": "La Valletta", "zh": "拉瓦莱塔"}},
        "CITY::ne::1159151203": {"display_name": {"en": "Gerusalemme", "zh": "耶路撒冷"}},
        "CITY::ne::1159151313": {"display_name": {"en": "Napoli", "zh": "那不勒斯"}},
        "CITY::ne::1159151315": {"display_name": {"en": "Milano", "zh": "米兰"}},
        "CITY::ne::1159151549": {"display_name": {"en": "Addis Abeba", "zh": "亚的斯亚贝巴"}},
        "CITY::ne::1159151593": {"display_name": {"en": "Roma", "zh": "罗马"}},
        "CITY::ne::1159134071": {"display_name": {"en": "McKinley Park", "zh": "麦金利帕克"}},
        "CITY::gn::4038659": {"display_name": {"en": "Tamuning-Tumon-Harmon Village", "zh": "塔穆宁—杜梦—哈蒙"}},
        "CITY::gn::4038794": {"display_name": {"en": "Yigo Village", "zh": "伊果"}},
        "CITY::gn::4043909": {"display_name": {"en": "Dededo Village", "zh": "迪迪多"}},
        "CITY::gn::4057835": {"display_name": {"en": "Cullman", "zh": "卡尔曼"}},
        "CITY::gn::4058553": {"display_name": {"en": "Decatur", "zh": "迪凯特"}},
        "CITY::gn::4081644": {"display_name": {"en": "Opelika", "zh": "欧佩莱卡"}},
        "CITY::gn::4082866": {"display_name": {"en": "Phenix City", "zh": "菲尼克斯城"}},
        "CITY::gn::4084796": {"display_name": {"en": "Prattville", "zh": "普拉特维尔"}},
        "CITY::gn::4092788": {"display_name": {"en": "Talladega", "zh": "塔拉迪加"}},
        "CITY::gn::4094163": {"display_name": {"en": "Troy", "zh": "特洛伊"}},
        "CITY::gn::4101241": {"display_name": {"en": "Benton", "zh": "本顿"}},
        "CITY::gn::4101260": {"display_name": {"en": "Bentonville", "zh": "本顿维尔"}},
        "CITY::gn::4129397": {"display_name": {"en": "Russellville", "zh": "拉塞尔维尔"}},
        "CITY::gn::4130430": {"display_name": {"en": "Searcy", "zh": "瑟西"}},
        "CITY::gn::4134716": {"display_name": {"en": "Van Buren", "zh": "范布伦"}},
        "CITY::gn::4146723": {"display_name": {"en": "Bartow", "zh": "巴托"}},
        "CITY::gn::4148708": {"display_name": {"en": "Bradenton", "zh": "布雷登顿"}},
        "CITY::gn::4151316": {"display_name": {"en": "Clearwater", "zh": "克利尔沃特"}},
        "CITY::gn::4152890": {"display_name": {"en": "DeLand", "zh": "迪兰"}},
        "CITY::gn::4158476": {"display_name": {"en": "Hialeah", "zh": "海厄利亚"}},
        "CITY::gn::4158928": {"display_name": {"en": "Hollywood", "zh": "好莱坞"}},
        "CITY::gn::4164601": {"display_name": {"en": "Miramar", "zh": "米拉马尔"}},
        "CITY::gn::4168139": {"display_name": {"en": "Pembroke Pines", "zh": "彭布罗克派恩斯"}},
        "CITY::gn::4169171": {"display_name": {"en": "Port Saint Lucie", "zh": "圣露西港"}},
        "CITY::gn::4169452": {"display_name": {"en": "Punta Gorda", "zh": "蓬塔戈尔达"}},
        "CITY::gn::4174201": {"display_name": {"en": "Stuart", "zh": "斯图尔特"}},
        "CITY::gn::4174861": {"display_name": {"en": "Tavares", "zh": "塔瓦雷斯"}},
        "CITY::gn::4179667": {"display_name": {"en": "Americus", "zh": "阿梅里克斯"}},
        "CITY::gn::4185657": {"display_name": {"en": "Calhoun", "zh": "卡尔霍恩"}},
        "CITY::gn::4186213": {"display_name": {"en": "Canton", "zh": "坎顿"}},
        "CITY::gn::4186416": {"display_name": {"en": "Carrollton", "zh": "卡罗尔顿"}},
        "CITY::gn::4186531": {"display_name": {"en": "Cartersville", "zh": "卡特斯维尔"}},
        "CITY::gn::4189213": {"display_name": {"en": "Conyers", "zh": "科尼尔斯"}},
        "CITY::gn::4191124": {"display_name": {"en": "Decatur", "zh": "迪凯特"}},
        "CITY::gn::4191955": {"display_name": {"en": "Douglasville", "zh": "道格拉斯维尔"}},
        "CITY::gn::4194474": {"display_name": {"en": "Fayetteville", "zh": "费耶特维尔"}},
        "CITY::gn::4196586": {"display_name": {"en": "Gainesville", "zh": "盖恩斯维尔"}},
        "CITY::gn::4198322": {"display_name": {"en": "Griffin", "zh": "格里芬"}},
        "CITY::gn::4200671": {"display_name": {"en": "Hinesville", "zh": "海恩斯维尔"}},
        "CITY::gn::4205196": {"display_name": {"en": "Lawrenceville", "zh": "劳伦斯维尔"}},
        "CITY::gn::4208442": {"display_name": {"en": "McDonough", "zh": "麦克多诺"}},
        "CITY::gn::4209448": {"display_name": {"en": "Milledgeville", "zh": "米利奇维尔"}},
        "CITY::gn::4212684": {"display_name": {"en": "Newnan", "zh": "纽南"}},
        "CITY::gn::4215391": {"display_name": {"en": "Perry", "zh": "佩里"}},
        "CITY::gn::4219762": {"display_name": {"en": "Rome", "zh": "罗马"}},
        "CITY::gn::4224413": {"display_name": {"en": "Statesboro", "zh": "斯泰茨伯勒"}},
        "CITY::gn::4226348": {"display_name": {"en": "Thomasville", "zh": "托马斯维尔"}},
        "CITY::gn::4226552": {"display_name": {"en": "Tifton", "zh": "蒂夫顿"}},
        "CITY::gn::4231523": {"display_name": {"en": "Winder", "zh": "温德"}},
        "CITY::gn::4235668": {"display_name": {"en": "Charleston", "zh": "查尔斯顿"}},
        "CITY::gn::4237717": {"display_name": {"en": "Edwardsville", "zh": "爱德华兹维尔"}},
        "CITY::gn::4241704": {"display_name": {"en": "Jacksonville", "zh": "杰克逊维尔"}},
        "CITY::gn::4243899": {"display_name": {"en": "Marion", "zh": "马里昂"}},
        "CITY::gn::4245152": {"display_name": {"en": "Mount Vernon", "zh": "芒特弗农"}},
        "CITY::gn::4256038": {"display_name": {"en": "Columbus", "zh": "哥伦布"}},
        "CITY::gn::4258285": {"display_name": {"en": "Greenfield", "zh": "格林菲尔德"}},
        "CITY::gn::4259640": {"display_name": {"en": "Jasper", "zh": "贾斯珀"}},
        "CITY::gn::4259671": {"display_name": {"en": "Jeffersonville", "zh": "杰斐逊维尔"}},
        "CITY::gn::4262072": {"display_name": {"en": "New Castle", "zh": "纽卡斯尔"}},
        "CITY::gn::4264688": {"display_name": {"en": "Shelbyville", "zh": "谢尔比维尔"}},
        "CITY::gn::4266307": {"display_name": {"en": "Vincennes", "zh": "文森斯"}},
        "CITY::gn::4272340": {"display_name": {"en": "Great Bend", "zh": "格雷特本德"}},
        "CITY::gn::4273680": {"display_name": {"en": "Junction City", "zh": "章克申城"}},
        "CITY::gn::4274305": {"display_name": {"en": "Leavenworth", "zh": "莱文沃思"}},
        "CITY::gn::4276248": {"display_name": {"en": "Newton", "zh": "牛顿"}},
        "CITY::gn::4276614": {"display_name": {"en": "Olathe", "zh": "奥莱瑟"}},
        "CITY::gn::4276873": {"display_name": {"en": "Overland Park", "zh": "欧弗兰帕克"}},
        "CITY::gn::4286281": {"display_name": {"en": "Burlington", "zh": "伯灵顿"}},
        "CITY::gn::4289445": {"display_name": {"en": "Danville", "zh": "丹维尔"}},
        "CITY::gn::4290988": {"display_name": {"en": "Elizabethtown", "zh": "伊丽莎白敦"}},
        "CITY::gn::4292686": {"display_name": {"en": "Georgetown", "zh": "乔治敦"}},
        "CITY::gn::4294494": {"display_name": {"en": "Henderson", "zh": "亨德森"}},
        "CITY::gn::4300488": {"display_name": {"en": "Meads", "zh": "米兹"}},
        "CITY::gn::4302035": {"display_name": {"en": "Murray", "zh": "默里"}},
        "CITY::gn::4302529": {"display_name": {"en": "Newport", "zh": "纽波特"}},
        "CITY::gn::4302561": {"display_name": {"en": "Nicholasville", "zh": "尼古拉斯维尔"}},
        "CITY::gn::4305974": {"display_name": {"en": "Richmond", "zh": "里士满"}},
        "CITY::gn::4308122": {"display_name": {"en": "Shelbyville", "zh": "谢尔比维尔"}},
        "CITY::gn::4313697": {"display_name": {"en": "Winchester", "zh": "温切斯特"}},
        "CITY::gn::4319518": {"display_name": {"en": "Chalmette", "zh": "沙尔梅特"}},
        "CITY::gn::4326575": {"display_name": {"en": "Gretna", "zh": "格雷特纳"}},
        "CITY::gn::4333190": {"display_name": {"en": "Metairie Terrace", "zh": "梅泰里特勒斯"}},
        "CITY::gn::4334720": {"display_name": {"en": "Natchitoches", "zh": "纳基托什"}},
        "CITY::gn::4336153": {"display_name": {"en": "Opelousas", "zh": "欧佩卢萨斯"}},
        "CITY::gn::4339348": {"display_name": {"en": "Ruston", "zh": "拉斯顿"}},
        "CITY::gn::4353962": {"display_name": {"en": "Easton", "zh": "伊斯顿"}},
        "CITY::gn::4354234": {"display_name": {"en": "Elkton", "zh": "埃尔克顿"}},
        "CITY::gn::4354265": {"display_name": {"en": "Ellicott City", "zh": "埃利科特城"}},
        "CITY::gn::4355585": {"display_name": {"en": "Frederick", "zh": "弗雷德里克"}},
        "CITY::gn::4367175": {"display_name": {"en": "Rockville", "zh": "罗克维尔"}},
        "CITY::gn::4368711": {"display_name": {"en": "Salisbury", "zh": "索尔兹伯里"}},
        "CITY::gn::4371582": {"display_name": {"en": "Towson", "zh": "陶森"}},
        "CITY::gn::4373238": {"display_name": {"en": "Westminster", "zh": "威斯敏斯特"}},
        "CITY::gn::4381478": {"display_name": {"en": "Clayton", "zh": "克莱顿"}},
        "CITY::gn::4386289": {"display_name": {"en": "Farmington", "zh": "法明顿"}},
        "CITY::gn::4395052": {"display_name": {"en": "Liberty", "zh": "利伯蒂"}},
        "CITY::gn::4402245": {"display_name": {"en": "Ozark", "zh": "欧扎克"}},
        "CITY::gn::4406282": {"display_name": {"en": "Rolla", "zh": "罗拉"}},
        "CITY::gn::4408000": {"display_name": {"en": "Sedalia", "zh": "锡代利亚"}},
        "CITY::gn::4413595": {"display_name": {"en": "Warrensburg", "zh": "沃伦斯堡"}},
        "CITY::gn::4419290": {"display_name": {"en": "Brandon", "zh": "布兰登"}},
        "CITY::gn::4421935": {"display_name": {"en": "Clarksdale", "zh": "克拉克斯代尔"}},
        "CITY::gn::4422442": {"display_name": {"en": "Columbus", "zh": "哥伦布"}},
        "CITY::gn::4428495": {"display_name": {"en": "Greenwood", "zh": "格林伍德"}},
        "CITY::gn::4429589": {"display_name": {"en": "Hernando", "zh": "赫尔南多"}},
        "CITY::gn::4440076": {"display_name": {"en": "Oxford", "zh": "牛津"}},
        "CITY::gn::4440397": {"display_name": {"en": "Pascagoula", "zh": "帕斯卡古拉"}},
        "CITY::gn::4447161": {"display_name": {"en": "Starkville", "zh": "斯塔克维尔"}},
        "CITY::gn::4452303": {"display_name": {"en": "Albemarle", "zh": "阿尔伯马尔"}},
        "CITY::gn::4453035": {"display_name": {"en": "Asheboro", "zh": "阿什伯勒"}},
        "CITY::gn::4456703": {"display_name": {"en": "Boone", "zh": "布恩"}},
        "CITY::gn::4459467": {"display_name": {"en": "Cary", "zh": "卡里"}},
        "CITY::gn::4461574": {"display_name": {"en": "Concord", "zh": "康科德"}},
        "CITY::gn::4465088": {"display_name": {"en": "Elizabeth City", "zh": "伊丽莎白城"}},
        "CITY::gn::4467732": {"display_name": {"en": "Gastonia", "zh": "加斯托尼亚"}},
        "CITY::gn::4470566": {"display_name": {"en": "Henderson", "zh": "亨德森"}},
        "CITY::gn::4474436": {"display_name": {"en": "Kinston", "zh": "金斯顿"}},
        "CITY::gn::4475347": {"display_name": {"en": "Laurinburg", "zh": "劳林堡"}},
        "CITY::gn::4475640": {"display_name": {"en": "Lenoir", "zh": "勒努瓦"}},
        "CITY::gn::4475773": {"display_name": {"en": "Lexington", "zh": "列克星敦"}},
        "CITY::gn::4479946": {"display_name": {"en": "Monroe", "zh": "门罗"}},
        "CITY::gn::4480219": {"display_name": {"en": "Morganton", "zh": "摩根顿"}},
        "CITY::gn::4481682": {"display_name": {"en": "New Bern", "zh": "新伯尔尼"}},
        "CITY::gn::4490329": {"display_name": {"en": "Sanford", "zh": "桑福德"}},
        "CITY::gn::4491180": {"display_name": {"en": "Shelby", "zh": "谢尔比"}},
        "CITY::gn::4493316": {"display_name": {"en": "Statesville", "zh": "斯泰茨维尔"}},
        "CITY::gn::4498303": {"display_name": {"en": "West Raleigh", "zh": "西罗利"}},
        "CITY::gn::4499389": {"display_name": {"en": "Wilson", "zh": "威尔逊"}},
        "CITY::gn::4500942": {"display_name": {"en": "Bridgeton", "zh": "布里奇顿"}},
        "CITY::gn::4501018": {"display_name": {"en": "Camden", "zh": "卡姆登"}},
        "CITY::gn::4504476": {"display_name": {"en": "Toms River", "zh": "汤姆斯里弗"}},
        "CITY::gn::4505542": {"display_name": {"en": "Athens", "zh": "阿森斯"}},
        "CITY::gn::4513575": {"display_name": {"en": "Hamilton", "zh": "汉密尔顿"}},
        "CITY::gn::4516412": {"display_name": {"en": "Lebanon", "zh": "黎巴嫩"}},
        "CITY::gn::4521816": {"display_name": {"en": "Portsmouth", "zh": "朴次茅斯"}},
        "CITY::gn::4528810": {"display_name": {"en": "Xenia", "zh": "齐尼亚"}},
        "CITY::gn::4529096": {"display_name": {"en": "Ada", "zh": "埃达"}},
        "CITY::gn::4529292": {"display_name": {"en": "Altus", "zh": "阿尔特斯"}},
        "CITY::gn::4533029": {"display_name": {"en": "Chickasha", "zh": "奇克谢"}},
        "CITY::gn::4533580": {"display_name": {"en": "Claremore", "zh": "克莱尔莫尔"}},
        "CITY::gn::4535389": {"display_name": {"en": "Duncan", "zh": "邓肯"}},
        "CITY::gn::4535414": {"display_name": {"en": "Durant", "zh": "杜兰特"}},
        "CITY::gn::4535783": {"display_name": {"en": "El Reno", "zh": "埃尔里诺"}},
        "CITY::gn::4550881": {"display_name": {"en": "Sapulpa", "zh": "萨帕尔帕"}},
        "CITY::gn::4552707": {"display_name": {"en": "Tahlequah", "zh": "塔勒夸"}},
        "CITY::gn::4557109": {"display_name": {"en": "Chambersburg", "zh": "钱伯斯堡"}},
        "CITY::gn::4562144": {"display_name": {"en": "West Chester", "zh": "西切斯特"}},
        "CITY::gn::4562506": {"display_name": {"en": "Aguadilla", "zh": "阿瓜迪亚"}},
        "CITY::gn::4562768": {"display_name": {"en": "Barceloneta", "zh": "巴塞洛内塔"}},
        "CITY::gn::4562831": {"display_name": {"en": "Bayamon", "zh": "巴亚蒙"}},
        "CITY::gn::4563008": {"display_name": {"en": "Caguas", "zh": "卡瓜斯"}},
        "CITY::gn::4563243": {"display_name": {"en": "Carolina", "zh": "卡罗利纳"}},
        "CITY::gn::4563298": {"display_name": {"en": "Catano", "zh": "卡塔尼奥"}},
        "CITY::gn::4563308": {"display_name": {"en": "Cayey", "zh": "卡耶伊"}},
        "CITY::gn::4564946": {"display_name": {"en": "Fajardo", "zh": "法哈多"}},
        "CITY::gn::4565105": {"display_name": {"en": "Guayama", "zh": "瓜亚马"}},
        "CITY::gn::4565119": {"display_name": {"en": "Guaynabo", "zh": "瓜伊纳沃"}},
        "CITY::gn::4565564": {"display_name": {"en": "Humacao", "zh": "乌马考"}},
        "CITY::gn::4566137": {"display_name": {"en": "Manati", "zh": "马纳蒂"}},
        "CITY::gn::4568451": {"display_name": {"en": "Trujillo Alto", "zh": "上特鲁希略"}},
        "CITY::gn::4568533": {"display_name": {"en": "Vega Baja", "zh": "下维加"}},
        "CITY::gn::4568917": {"display_name": {"en": "Yauco", "zh": "尧科"}},
        "CITY::gn::4575461": {"display_name": {"en": "Conway", "zh": "康威"}},
        "CITY::gn::4580569": {"display_name": {"en": "Greenwood", "zh": "格林伍德"}},
        "CITY::gn::4585000": {"display_name": {"en": "Lexington", "zh": "列克星敦"}},
        "CITY::gn::4614088": {"display_name": {"en": "Cleveland", "zh": "克利夫兰"}},
        "CITY::gn::4615145": {"display_name": {"en": "Cookeville", "zh": "库克维尔"}},
        "CITY::gn::4619800": {"display_name": {"en": "Dyersburg", "zh": "戴尔斯堡"}},
        "CITY::gn::4619947": {"display_name": {"en": "East Chattanooga", "zh": "东查塔努加"}},
        "CITY::gn::4623560": {"display_name": {"en": "Franklin", "zh": "富兰克林"}},
        "CITY::gn::4624180": {"display_name": {"en": "Gallatin", "zh": "加拉廷"}},
        "CITY::gn::4626334": {"display_name": {"en": "Greeneville", "zh": "格林维尔"}},
        "CITY::gn::4636045": {"display_name": {"en": "Lebanon", "zh": "黎巴嫩"}},
        "CITY::gn::4639848": {"display_name": {"en": "Maryville", "zh": "马里维尔"}},
        "CITY::gn::4642938": {"display_name": {"en": "Morristown", "zh": "莫里斯敦"}},
        "CITY::gn::4645421": {"display_name": {"en": "New South Memphis", "zh": "新南孟菲斯"}},
        "CITY::gn::4656585": {"display_name": {"en": "Sevierville", "zh": "塞维尔维尔"}},
        "CITY::gn::4657077": {"display_name": {"en": "Shelbyville", "zh": "谢尔比维尔"}},
        "CITY::gn::4659557": {"display_name": {"en": "Springfield", "zh": "斯普林菲尔德"}},
        "CITY::gn::4670866": {"display_name": {"en": "Angleton", "zh": "安格尔顿"}},
        "CITY::gn::4673425": {"display_name": {"en": "Belton", "zh": "贝尔顿"}},
        "CITY::gn::4676206": {"display_name": {"en": "Brenham", "zh": "布伦纳姆"}},
        "CITY::gn::4679195": {"display_name": {"en": "Carrollton", "zh": "卡罗尔顿"}},
        "CITY::gn::4683462": {"display_name": {"en": "Corsicana", "zh": "科西卡纳"}},
        "CITY::gn::4684724": {"display_name": {"en": "Cypress", "zh": "赛普里斯"}},
        "CITY::gn::4692559": {"display_name": {"en": "Frisco", "zh": "弗里斯科"}},
        "CITY::gn::4692746": {"display_name": {"en": "Gainesville", "zh": "盖恩斯维尔"}},
        "CITY::gn::4693003": {"display_name": {"en": "Garland", "zh": "加兰"}},
        "CITY::gn::4693150": {"display_name": {"en": "Gatesville", "zh": "盖茨维尔"}},
        "CITY::gn::4693342": {"display_name": {"en": "Georgetown", "zh": "乔治敦"}},
        "CITY::gn::4694482": {"display_name": {"en": "Grand Prairie", "zh": "大草原城"}},
        "CITY::gn::4695066": {"display_name": {"en": "Greenville", "zh": "格林维尔"}},
        "CITY::gn::4700168": {"display_name": {"en": "Irving", "zh": "欧文"}},
        "CITY::gn::4703078": {"display_name": {"en": "Kerrville", "zh": "克尔维尔"}},
        "CITY::gn::4709272": {"display_name": {"en": "Marshall", "zh": "马歇尔"}},
        "CITY::gn::4710178": {"display_name": {"en": "McKinney", "zh": "麦金尼"}},
        "CITY::gn::4710826": {"display_name": {"en": "Mesquite", "zh": "梅斯基特"}},
        "CITY::gn::4712933": {"display_name": {"en": "Mount Pleasant", "zh": "芒特普莱森特"}},
        "CITY::gn::4716805": {"display_name": {"en": "Orange", "zh": "奥兰治"}},
        "CITY::gn::4717232": {"display_name": {"en": "Palestine", "zh": "巴勒斯坦"}},
        "CITY::gn::4717560": {"display_name": {"en": "Paris", "zh": "巴黎"}},
        "CITY::gn::4719457": {"display_name": {"en": "Plano", "zh": "普莱诺"}},
        "CITY::gn::4723406": {"display_name": {"en": "Rockwall", "zh": "罗克沃尔"}},
        "CITY::gn::4727756": {"display_name": {"en": "Seguin", "zh": "塞金"}},
        "CITY::gn::4734350": {"display_name": {"en": "Stephenville", "zh": "斯蒂芬维尔"}},
        "CITY::gn::4734909": {"display_name": {"en": "Sulphur Springs", "zh": "萨尔弗斯普林斯"}},
        "CITY::gn::4738721": {"display_name": {"en": "Uvalde", "zh": "尤瓦尔迪"}},
        "CITY::gn::4740328": {"display_name": {"en": "Waxahachie", "zh": "沃克萨哈奇"}},
        "CITY::gn::4740364": {"display_name": {"en": "Weatherford", "zh": "韦瑟福德"}},
        "CITY::gn::4744709": {"display_name": {"en": "Arlington", "zh": "阿灵顿"}},
        "CITY::gn::4752186": {"display_name": {"en": "Chesapeake", "zh": "切萨皮克"}},
        "CITY::gn::4752665": {"display_name": {"en": "Christiansburg", "zh": "克里斯琴斯堡"}},
        "CITY::gn::4753671": {"display_name": {"en": "Colonial Heights", "zh": "科洛尼尔海茨"}},
        "CITY::gn::4754966": {"display_name": {"en": "Culpeper", "zh": "卡尔佩珀"}},
        "CITY::gn::4756955": {"display_name": {"en": "East Hampton", "zh": "东汉普顿"}},
        "CITY::gn::4758023": {"display_name": {"en": "Fairfax", "zh": "费尔法克斯"}},
        "CITY::gn::4760232": {"display_name": {"en": "Front Royal", "zh": "弗朗特罗亚尔"}},
        "CITY::gn::4764826": {"display_name": {"en": "Hopewell", "zh": "霍普韦尔"}},
        "CITY::gn::4769125": {"display_name": {"en": "Leesburg", "zh": "利斯堡"}},
        "CITY::gn::4771401": {"display_name": {"en": "Manassas", "zh": "马纳萨斯"}},
        "CITY::gn::4771414": {"display_name": {"en": "Manassas Park", "zh": "马纳萨斯帕克"}},
        "CITY::gn::4776024": {"display_name": {"en": "Newport News", "zh": "纽波特纽斯"}},
        "CITY::gn::4779999": {"display_name": {"en": "Portsmouth", "zh": "朴次茅斯"}},
        "CITY::gn::4780837": {"display_name": {"en": "Radford", "zh": "拉德福德"}},
        "CITY::gn::4784112": {"display_name": {"en": "Salem", "zh": "塞勒姆"}},
        "CITY::gn::4787440": {"display_name": {"en": "Staunton", "zh": "斯汤顿"}},
        "CITY::gn::4788158": {"display_name": {"en": "Suffolk", "zh": "萨福克"}},
        "CITY::gn::4792522": {"display_name": {"en": "Waynesboro", "zh": "韦恩斯伯勒"}},
        "CITY::gn::4793846": {"display_name": {"en": "Williamsburg", "zh": "威廉斯堡"}},
        "CITY::gn::4795467": {"display_name": {"en": "Charlotte Amalie", "zh": "夏洛特阿马利亚"}},
        "CITY::gn::4796512": {"display_name": {"en": "Saint Croix", "zh": "圣克罗伊"}},
        "CITY::gn::4805404": {"display_name": {"en": "Fairmont", "zh": "费尔蒙特"}},
        "CITY::gn::4813878": {"display_name": {"en": "Martinsburg", "zh": "马丁斯堡"}},
        "CITY::gn::4828382": {"display_name": {"en": "Franklin", "zh": "富兰克林"}},
        "CITY::gn::4828890": {"display_name": {"en": "Chillicothe", "zh": "奇利科西"}},
        "CITY::gn::4830198": {"display_name": {"en": "Anniston", "zh": "安尼斯顿"}},
        "CITY::gn::4830668": {"display_name": {"en": "Athens", "zh": "阿森斯"}},
        "CITY::gn::4839745": {"display_name": {"en": "North Stamford", "zh": "北斯坦福"}},
        "CITY::gn::4852022": {"display_name": {"en": "Clinton", "zh": "克林顿"}},
        "CITY::gn::4861719": {"display_name": {"en": "Indianola", "zh": "印第安诺拉"}},
        "CITY::gn::4866371": {"display_name": {"en": "Marshalltown", "zh": "马歇尔敦"}},
        "CITY::gn::4868404": {"display_name": {"en": "Muscatine", "zh": "马斯卡廷"}},
        "CITY::gn::4868907": {"display_name": {"en": "Newton", "zh": "牛顿"}},
        "CITY::gn::4884453": {"display_name": {"en": "Belvidere", "zh": "贝尔维迪尔"}},
        "CITY::gn::4889426": {"display_name": {"en": "Danville", "zh": "丹维尔"}},
        "CITY::gn::4889959": {"display_name": {"en": "Dixon", "zh": "迪克森"}},
        "CITY::gn::4893171": {"display_name": {"en": "Freeport", "zh": "自由港"}},
        "CITY::gn::4893591": {"display_name": {"en": "Geneva", "zh": "日内瓦"}},
        "CITY::gn::4900817": {"display_name": {"en": "Macomb", "zh": "马科姆"}},
        "CITY::gn::4903279": {"display_name": {"en": "Naperville", "zh": "内珀维尔"}},
        "CITY::gn::4905006": {"display_name": {"en": "Ottawa", "zh": "渥太华"}},
        "CITY::gn::4905599": {"display_name": {"en": "Pekin", "zh": "佩金"}},
        "CITY::gn::4913110": {"display_name": {"en": "Sycamore", "zh": "西卡莫尔"}},
        "CITY::gn::4916288": {"display_name": {"en": "Wheaton", "zh": "惠顿"}},
        "CITY::gn::4917123": {"display_name": {"en": "Woodstock", "zh": "伍德斯托克"}},
        "CITY::gn::4917298": {"display_name": {"en": "Yorkville", "zh": "约克维尔"}},
        "CITY::gn::4917592": {"display_name": {"en": "Anderson", "zh": "安德森"}},
        "CITY::gn::4919381": {"display_name": {"en": "Crawfordsville", "zh": "克劳福兹维尔"}},
        "CITY::gn::4919451": {"display_name": {"en": "Crown Point", "zh": "克朗波因特"}},
        "CITY::gn::4920473": {"display_name": {"en": "Frankfort", "zh": "法兰克福"}},
        "CITY::gn::4920808": {"display_name": {"en": "Goshen", "zh": "戈申"}},
        "CITY::gn::4921725": {"display_name": {"en": "Huntington", "zh": "亨廷顿"}},
        "CITY::gn::4922673": {"display_name": {"en": "Lebanon", "zh": "黎巴嫩"}},
        "CITY::gn::4922968": {"display_name": {"en": "Logansport", "zh": "洛根斯波特"}},
        "CITY::gn::4924198": {"display_name": {"en": "Noblesville", "zh": "诺布尔斯维尔"}},
        "CITY::gn::4927537": {"display_name": {"en": "Valparaiso", "zh": "瓦尔帕莱索"}},
        "CITY::gn::4929771": {"display_name": {"en": "Barnstable", "zh": "巴恩斯特布尔"}},
        "CITY::gn::4934664": {"display_name": {"en": "Dedham", "zh": "戴德姆"}},
        "CITY::gn::4937829": {"display_name": {"en": "Gloucester", "zh": "格洛斯特"}},
        "CITY::gn::4951305": {"display_name": {"en": "South Boston", "zh": "南波士顿"}},
        "CITY::gn::4952629": {"display_name": {"en": "Taunton", "zh": "汤顿"}},
        "CITY::gn::4956335": {"display_name": {"en": "Yarmouth", "zh": "雅茅斯"}},
        "CITY::gn::4956976": {"display_name": {"en": "Auburn", "zh": "奥本"}},
        "CITY::gn::4983811": {"display_name": {"en": "Adrian", "zh": "阿德里安"}},
        "CITY::gn::4997384": {"display_name": {"en": "Jackson", "zh": "杰克逊"}},
        "CITY::gn::5001929": {"display_name": {"en": "Midland", "zh": "米德兰"}},
        "CITY::gn::5002344": {"display_name": {"en": "Monroe", "zh": "门罗"}},
        "CITY::gn::5002656": {"display_name": {"en": "Mount Clemens", "zh": "芒特克莱门斯"}},
        "CITY::gn::5002714": {"display_name": {"en": "Mount Pleasant", "zh": "芒特普莱森特"}},
        "CITY::gn::5006233": {"display_name": {"en": "Port Huron", "zh": "休伦港"}},
        "CITY::gn::5011148": {"display_name": {"en": "Sterling Heights", "zh": "斯特灵海茨"}},
        "CITY::gn::5014051": {"display_name": {"en": "Warren", "zh": "沃伦"}},
        "CITY::gn::5016450": {"display_name": {"en": "Anoka", "zh": "阿诺卡"}},
        "CITY::gn::5016884": {"display_name": {"en": "Austin", "zh": "奥斯汀"}},
        "CITY::gn::5019588": {"display_name": {"en": "Buffalo", "zh": "布法罗"}},
        "CITY::gn::5020938": {"display_name": {"en": "Chaska", "zh": "查斯卡"}},
        "CITY::gn::5025471": {"display_name": {"en": "Elk River", "zh": "埃尔克里弗"}},
        "CITY::gn::5029500": {"display_name": {"en": "Hastings", "zh": "黑斯廷斯"}},
        "CITY::gn::5040647": {"display_name": {"en": "Owatonna", "zh": "奥瓦通纳"}},
        "CITY::gn::5042773": {"display_name": {"en": "Red Wing", "zh": "雷德温"}},
        "CITY::gn::5046997": {"display_name": {"en": "Shakopee", "zh": "沙科皮"}},
        "CITY::gn::5048814": {"display_name": {"en": "Stillwater", "zh": "斯蒂尔沃特"}},
        "CITY::gn::5066001": {"display_name": {"en": "Columbus", "zh": "哥伦布"}},
        "CITY::gn::5068725": {"display_name": {"en": "Fremont", "zh": "弗里蒙特"}},
        "CITY::gn::5069802": {"display_name": {"en": "Hastings", "zh": "黑斯廷斯"}},
        "CITY::gn::5074792": {"display_name": {"en": "Papillion", "zh": "帕皮利恩"}},
        "CITY::gn::5085520": {"display_name": {"en": "Dover", "zh": "多佛"}},
        "CITY::gn::5088262": {"display_name": {"en": "Keene", "zh": "基恩"}},
        "CITY::gn::5088438": {"display_name": {"en": "Laconia", "zh": "拉科尼亚"}},
        "CITY::gn::5095549": {"display_name": {"en": "Belleville", "zh": "贝尔维尔"}},
        "CITY::gn::5095779": {"display_name": {"en": "Bloomfield", "zh": "布卢姆菲尔德"}},
        "CITY::gn::5097402": {"display_name": {"en": "East Brunswick", "zh": "东不伦瑞克"}},
        "CITY::gn::5097598": {"display_name": {"en": "Elizabeth", "zh": "伊丽莎白"}},
        "CITY::gn::5098706": {"display_name": {"en": "Hackensack", "zh": "哈肯萨克"}},
        "CITY::gn::5099836": {"display_name": {"en": "Jersey City", "zh": "泽西城"}},
        "CITY::gn::5101427": {"display_name": {"en": "Morristown", "zh": "莫里斯敦"}},
        "CITY::gn::5101717": {"display_name": {"en": "New Brunswick", "zh": "新不伦瑞克"}},
        "CITY::gn::5102076": {"display_name": {"en": "Nutley", "zh": "纳特利"}},
        "CITY::gn::5107129": {"display_name": {"en": "Amherst", "zh": "阿默斯特"}},
        "CITY::gn::5107464": {"display_name": {"en": "Astoria", "zh": "阿斯托里亚"}},
        "CITY::gn::5107505": {"display_name": {"en": "Auburn", "zh": "奥本"}},
        "CITY::gn::5108093": {"display_name": {"en": "Batavia", "zh": "巴达维亚"}},
        "CITY::gn::5109790": {"display_name": {"en": "Borough Park", "zh": "博罗公园"}},
        "CITY::gn::5110266": {"display_name": {"en": "The Bronx", "zh": "布朗克斯"}},
        "CITY::gn::5113790": {"display_name": {"en": "Cortland", "zh": "科特兰"}},
        "CITY::gn::5115843": {"display_name": {"en": "East Flatbush", "zh": "东弗拉特布什"}},
        "CITY::gn::5115985": {"display_name": {"en": "East New York", "zh": "东纽约"}},
        "CITY::gn::5122520": {"display_name": {"en": "Jamaica", "zh": "牙买加"}},
        "CITY::gn::5123477": {"display_name": {"en": "Kingston", "zh": "金斯顿"}},
        "CITY::gn::5125011": {"display_name": {"en": "Lockport", "zh": "洛克波特"}},
        "CITY::gn::5125771": {"display_name": {"en": "Manhattan", "zh": "曼哈顿"}},
        "CITY::gn::5127134": {"display_name": {"en": "Mineola", "zh": "米尼奥拉"}},
        "CITY::gn::5128481": {"display_name": {"en": "New City", "zh": "纽城"}},
        "CITY::gn::5130081": {"display_name": {"en": "Oswego", "zh": "奥斯威戈"}},
        "CITY::gn::5133279": {"display_name": {"en": "Queensbury", "zh": "昆斯伯里"}},
        "CITY::gn::5137849": {"display_name": {"en": "Sheepshead Bay", "zh": "羊头湾"}},
        "CITY::gn::5139568": {"display_name": {"en": "Staten Island", "zh": "斯塔滕岛"}},
        "CITY::gn::5141502": {"display_name": {"en": "Troy", "zh": "特洛伊"}},
        "CITY::gn::5142036": {"display_name": {"en": "Upper West Side", "zh": "上西区"}},
        "CITY::gn::5143307": {"display_name": {"en": "Washington Heights", "zh": "华盛顿高地"}},
        "CITY::gn::5144336": {"display_name": {"en": "White Plains", "zh": "怀特普莱恩斯"}},
        "CITY::gn::5145215": {"display_name": {"en": "Yonkers", "zh": "扬克斯"}},
        "CITY::gn::5146055": {"display_name": {"en": "Ashland", "zh": "阿什兰"}},
        "CITY::gn::5151861": {"display_name": {"en": "Defiance", "zh": "迪法恩斯"}},
        "CITY::gn::5151891": {"display_name": {"en": "Delaware", "zh": "特拉华"}},
        "CITY::gn::5153207": {"display_name": {"en": "Elyria", "zh": "伊利里亚"}},
        "CITY::gn::5153924": {"display_name": {"en": "Findlay", "zh": "芬德利"}},
        "CITY::gn::5155207": {"display_name": {"en": "Fremont", "zh": "弗里蒙特"}},
        "CITY::gn::5161902": {"display_name": {"en": "Marion", "zh": "马里昂"}},
        "CITY::gn::5162077": {"display_name": {"en": "Marysville", "zh": "马里斯维尔"}},
        "CITY::gn::5162512": {"display_name": {"en": "Medina", "zh": "梅迪纳"}},
        "CITY::gn::5163799": {"display_name": {"en": "Mount Vernon", "zh": "芒特弗农"}},
        "CITY::gn::5164390": {"display_name": {"en": "New Philadelphia", "zh": "新费城"}},
        "CITY::gn::5164466": {"display_name": {"en": "Newark", "zh": "纽瓦克"}},
        "CITY::gn::5165101": {"display_name": {"en": "Norwalk", "zh": "诺沃克"}},
        "CITY::gn::5166009": {"display_name": {"en": "Painesville", "zh": "佩恩斯维尔"}},
        "CITY::gn::5170691": {"display_name": {"en": "Sandusky", "zh": "桑达斯基"}},
        "CITY::gn::5172078": {"display_name": {"en": "Sidney", "zh": "悉尼"}},
        "CITY::gn::5173048": {"display_name": {"en": "Steubenville", "zh": "斯托本维尔"}},
        "CITY::gn::5173930": {"display_name": {"en": "Tiffin", "zh": "蒂芬"}},
        "CITY::gn::5174358": {"display_name": {"en": "Troy", "zh": "特洛伊"}},
        "CITY::gn::5175865": {"display_name": {"en": "Warren", "zh": "沃伦"}},
        "CITY::gn::5177358": {"display_name": {"en": "Wooster", "zh": "伍斯特"}},
        "CITY::gn::5183234": {"display_name": {"en": "Carlisle", "zh": "卡莱尔"}},
        "CITY::gn::5188140": {"display_name": {"en": "Easton", "zh": "伊斯顿"}},
        "CITY::gn::5197517": {"display_name": {"en": "Lebanon", "zh": "黎巴嫩"}},
        "CITY::gn::5203127": {"display_name": {"en": "New Castle", "zh": "纽卡斯尔"}},
        "CITY::gn::5203506": {"display_name": {"en": "Norristown", "zh": "诺里斯敦"}},
        "CITY::gn::5207728": {"display_name": {"en": "Reading", "zh": "雷丁"}},
        "CITY::gn::5220798": {"display_name": {"en": "Barrington", "zh": "巴灵顿"}},
        "CITY::gn::5221659": {"display_name": {"en": "Cranston", "zh": "克兰斯顿"}},
        "CITY::gn::5223681": {"display_name": {"en": "North Providence", "zh": "北普罗维登斯"}},
        "CITY::gn::5232741": {"display_name": {"en": "Watertown", "zh": "沃特敦"}},
        "CITY::gn::5240509": {"display_name": {"en": "Rutland", "zh": "拉特兰"}},
        "CITY::gn::5258393": {"display_name": {"en": "Kenosha", "zh": "基诺沙"}},
        "CITY::gn::5261585": {"display_name": {"en": "Manitowoc", "zh": "马尼托沃克"}},
        "CITY::gn::5274644": {"display_name": {"en": "Stevens Point", "zh": "史蒂文斯波因特"}},
        "CITY::gn::5279436": {"display_name": {"en": "Wisconsin Rapids", "zh": "威斯康星拉皮兹"}},
        "CITY::gn::5289282": {"display_name": {"en": "Chandler", "zh": "钱德勒"}},
        "CITY::gn::5292387": {"display_name": {"en": "Deer Valley", "zh": "迪尔瓦利"}},
        "CITY::gn::5294902": {"display_name": {"en": "Florence", "zh": "弗洛伦斯"}},
        "CITY::gn::5295903": {"display_name": {"en": "Gilbert", "zh": "吉尔伯特"}},
        "CITY::gn::5303929": {"display_name": {"en": "Maryvale", "zh": "马里韦尔"}},
        "CITY::gn::5306611": {"display_name": {"en": "Nogales", "zh": "诺加莱斯"}},
        "CITY::gn::5308480": {"display_name": {"en": "Peoria", "zh": "皮奥里亚"}},
        "CITY::gn::5316428": {"display_name": {"en": "Surprise", "zh": "瑟普赖斯"}},
        "CITY::gn::5317058": {"display_name": {"en": "Tempe", "zh": "坦佩"}},
        "CITY::gn::5317071": {"display_name": {"en": "Tempe Junction", "zh": "坦佩章克申"}},
        "CITY::gn::5323810": {"display_name": {"en": "Anaheim", "zh": "阿纳海姆"}},
        "CITY::gn::5336899": {"display_name": {"en": "Chula Vista", "zh": "丘拉维斯塔"}},
        "CITY::gn::5339111": {"display_name": {"en": "Concord", "zh": "康科德"}},
        "CITY::gn::5339631": {"display_name": {"en": "Corona", "zh": "科罗纳"}},
        "CITY::gn::5344994": {"display_name": {"en": "East Los Angeles", "zh": "东洛杉矶"}},
        "CITY::gn::5346111": {"display_name": {"en": "Elk Grove", "zh": "埃尔克格罗夫"}},
        "CITY::gn::5346827": {"display_name": {"en": "Escondido", "zh": "埃斯孔迪多"}},
        "CITY::gn::5347335": {"display_name": {"en": "Fairfield", "zh": "费尔菲尔德"}},
        "CITY::gn::5349755": {"display_name": {"en": "Fontana", "zh": "丰塔纳"}},
        "CITY::gn::5350734": {"display_name": {"en": "Fremont", "zh": "弗里蒙特"}},
        "CITY::gn::5351247": {"display_name": {"en": "Fullerton", "zh": "富勒顿"}},
        "CITY::gn::5351515": {"display_name": {"en": "Garden Grove", "zh": "加登格罗夫"}},
        "CITY::gn::5352423": {"display_name": {"en": "Glendale", "zh": "格兰岱尔"}},
        "CITY::gn::5355180": {"display_name": {"en": "Hanford", "zh": "汉福德"}},
        "CITY::gn::5355933": {"display_name": {"en": "Hayward", "zh": "海沃德"}},
        "CITY::gn::5357499": {"display_name": {"en": "Hollister", "zh": "霍利斯特"}},
        "CITY::gn::5357527": {"display_name": {"en": "Hollywood", "zh": "好莱坞"}},
        "CITY::gn::5358705": {"display_name": {"en": "Huntington Beach", "zh": "亨廷顿海滩"}},
        "CITY::gn::5363748": {"display_name": {"en": "Wilshire District", "zh": "威尔希尔区"}},
        "CITY::gn::5369568": {"display_name": {"en": "Madera", "zh": "马德拉"}},
        "CITY::gn::5370868": {"display_name": {"en": "Martinez", "zh": "马丁内斯"}},
        "CITY::gn::5374732": {"display_name": {"en": "Moreno Valley", "zh": "莫雷诺谷"}},
        "CITY::gn::5376095": {"display_name": {"en": "Napa", "zh": "纳帕"}},
        "CITY::gn::5379439": {"display_name": {"en": "Ontario", "zh": "安大略"}},
        "CITY::gn::5379513": {"display_name": {"en": "Orange", "zh": "奥兰治"}},
        "CITY::gn::5379759": {"display_name": {"en": "Oroville", "zh": "奥罗维尔"}},
        "CITY::gn::5380184": {"display_name": {"en": "Oxnard", "zh": "奥克斯纳德"}},
        "CITY::gn::5380698": {"display_name": {"en": "Palmdale", "zh": "帕姆代尔"}},
        "CITY::gn::5384170": {"display_name": {"en": "Pomona", "zh": "波莫纳"}},
        "CITY::gn::5385955": {"display_name": {"en": "Rancho Cucamonga", "zh": "兰乔库卡蒙加"}},
        "CITY::gn::5386834": {"display_name": {"en": "Redwood City", "zh": "雷德伍德城"}},
        "CITY::gn::5388881": {"display_name": {"en": "Roseville", "zh": "罗斯维尔"}},
        "CITY::gn::5392567": {"display_name": {"en": "San Rafael", "zh": "圣拉斐尔"}},
        "CITY::gn::5392900": {"display_name": {"en": "Santa Ana", "zh": "圣安娜"}},
        "CITY::gn::5393015": {"display_name": {"en": "Santa Clara", "zh": "圣克拉拉"}},
        "CITY::gn::5393049": {"display_name": {"en": "Santa Clarita", "zh": "圣克拉丽塔"}},
        "CITY::gn::5396003": {"display_name": {"en": "Simi Valley", "zh": "西米谷"}},
        "CITY::gn::5400075": {"display_name": {"en": "Sunnyvale", "zh": "森尼韦尔"}},
        "CITY::gn::5402405": {"display_name": {"en": "Thousand Oaks", "zh": "千橡城"}},
        "CITY::gn::5403022": {"display_name": {"en": "Torrance", "zh": "托伦斯"}},
        "CITY::gn::5405288": {"display_name": {"en": "Valencia", "zh": "瓦伦西亚"}},
        "CITY::gn::5405693": {"display_name": {"en": "Van Nuys", "zh": "范奈斯"}},
        "CITY::gn::5405878": {"display_name": {"en": "Ventura", "zh": "文图拉"}},
        "CITY::gn::5410430": {"display_name": {"en": "Woodland", "zh": "伍德兰"}},
        "CITY::gn::5414941": {"display_name": {"en": "Brighton", "zh": "布赖顿"}},
        "CITY::gn::5415035": {"display_name": {"en": "Broomfield", "zh": "布鲁姆菲尔德"}},
        "CITY::gn::5416329": {"display_name": {"en": "Castle Rock", "zh": "卡斯尔罗克"}},
        "CITY::gn::5423294": {"display_name": {"en": "Golden", "zh": "戈尔登"}},
        "CITY::gn::5427946": {"display_name": {"en": "Lakewood", "zh": "莱克伍德"}},
        "CITY::gn::5429032": {"display_name": {"en": "Littleton", "zh": "利特尔顿"}},
        "CITY::gn::5441492": {"display_name": {"en": "Thornton", "zh": "桑顿"}},
        "CITY::gn::5445820": {"display_name": {"en": "Liberal", "zh": "利伯勒尔"}},
        "CITY::gn::5476913": {"display_name": {"en": "Los Lunas", "zh": "洛斯卢纳斯"}},
        "CITY::gn::5505411": {"display_name": {"en": "Henderson", "zh": "亨德森"}},
        "CITY::gn::5509403": {"display_name": {"en": "North Las Vegas", "zh": "北拉斯维加斯"}},
        "CITY::gn::5509952": {"display_name": {"en": "Paradise", "zh": "帕拉代斯"}},
        "CITY::gn::5512909": {"display_name": {"en": "Spring Valley", "zh": "斯普林瓦利"}},
        "CITY::gn::5513343": {"display_name": {"en": "Sunrise Manor", "zh": "森赖斯马诺"}},
        "CITY::gn::5527953": {"display_name": {"en": "Pampa", "zh": "潘帕"}},
        "CITY::gn::5528450": {"display_name": {"en": "Plainview", "zh": "普莱恩维尤"}},
        "CITY::gn::5551123": {"display_name": {"en": "Alhambra", "zh": "阿尔罕布拉"}},
        "CITY::gn::5572400": {"display_name": {"en": "Susanville", "zh": "苏珊维尔"}},
        "CITY::gn::5601538": {"display_name": {"en": "Moscow", "zh": "莫斯科"}},
        "CITY::gn::5605242": {"display_name": {"en": "Rexburg", "zh": "雷克斯堡"}},
        "CITY::gn::5690366": {"display_name": {"en": "Mandan", "zh": "曼丹"}},
        "CITY::gn::5722064": {"display_name": {"en": "Dallas", "zh": "达拉斯"}},
        "CITY::gn::5731371": {"display_name": {"en": "Hillsboro", "zh": "希尔斯伯勒"}},
        "CITY::gn::5739936": {"display_name": {"en": "McMinnville", "zh": "麦克明维尔"}},
        "CITY::gn::5744253": {"display_name": {"en": "Oregon City", "zh": "俄勒冈城"}},
        "CITY::gn::5756304": {"display_name": {"en": "The Dalles", "zh": "达尔斯"}},
        "CITY::gn::5756758": {"display_name": {"en": "Tigard", "zh": "泰格德"}},
        "CITY::gn::5771960": {"display_name": {"en": "Brigham City", "zh": "布里格姆城"}},
        "CITY::gn::5774662": {"display_name": {"en": "Farmington", "zh": "法明顿"}},
        "CITY::gn::5783695": {"display_name": {"en": "Tooele", "zh": "图埃勒"}},
        "CITY::gn::5784607": {"display_name": {"en": "West Valley City", "zh": "西瓦利城"}},
        "CITY::gn::5786882": {"display_name": {"en": "Bellevue", "zh": "贝尔维尤"}},
        "CITY::gn::5793639": {"display_name": {"en": "Ellensburg", "zh": "埃伦斯堡"}},
        "CITY::gn::5799625": {"display_name": {"en": "Kent", "zh": "肯特"}},
        "CITY::gn::5804127": {"display_name": {"en": "Mount Vernon", "zh": "芒特弗农"}},
        "CITY::gn::5806298": {"display_name": {"en": "Pasco", "zh": "帕斯科"}},
        "CITY::gn::5807212": {"display_name": {"en": "Port Angeles", "zh": "安吉利斯港"}},
        "CITY::gn::5838198": {"display_name": {"en": "Sheridan", "zh": "谢里登"}},
        "CITY::gn::7257540": {"display_name": {"en": "Braintree", "zh": "布伦特里"}},
        "CITY::gn::7268049": {"display_name": {"en": "Mangilao Village", "zh": "曼吉罗"}},
        "CITY::gn::7289169": {"display_name": {"en": "Tri-Cities", "zh": "三城地区"}},
        "CITY::gn::7828758": {"display_name": {"en": "Saipan", "zh": "彩帆"}},
        "CITY::gn::8436486": {"display_name": {"en": "Sunset Park", "zh": "日落公园"}},
        "CITY::gn::8604682": {"display_name": {"en": "Johnston", "zh": "约翰斯顿"}},
        "CITY::ne::1159123133": {"display_name": {"en": "Mankato", "zh": "曼凯托"}},
        "CITY::ne::1159123173": {"display_name": {"en": "Brainerd", "zh": "布雷纳德"}},
        "CITY::ne::1159123391": {"display_name": {"en": "Mesa", "zh": "梅萨"}},
        "CITY::ne::1159123717": {"display_name": {"en": "La Grande", "zh": "拉格兰德"}},
        "CITY::ne::1159123893": {"display_name": {"en": "Lawrence", "zh": "劳伦斯"}},
        "CITY::ne::1159123969": {"display_name": {"en": "Kirksville", "zh": "柯克斯维尔"}},
        "CITY::ne::1159124073": {"display_name": {"en": "McAlester", "zh": "麦阿列斯特"}},
        "CITY::ne::1159124215": {"display_name": {"en": "Longview", "zh": "朗维尤"}},
        "CITY::ne::1159124367": {"display_name": {"en": "Vernon", "zh": "弗农"}},
        "CITY::ne::1159124395": {"display_name": {"en": "Hereford", "zh": "希尔福德"}},
        "CITY::ne::1159124667": {"display_name": {"en": "Auburn", "zh": "奥本"}},
        "CITY::ne::1159124793": {"display_name": {"en": "Port Charlotte", "zh": "夏洛特港"}},
        "CITY::ne::1159125159": {"display_name": {"en": "Lafayette", "zh": "拉法叶"}},
        "CITY::ne::1159125173": {"display_name": {"en": "Marion", "zh": "马里昂"}},
        "CITY::ne::1159125197": {"display_name": {"en": "New Albany", "zh": "新奥尔巴尼"}},
        "CITY::ne::1159125221": {"display_name": {"en": "Hopkinsville", "zh": "霍普金斯维尔"}},
        "CITY::ne::1159125281": {"display_name": {"en": "Durham", "zh": "达勒姆"}},
        "CITY::ne::1159125321": {"display_name": {"en": "Mansfield", "zh": "曼斯菲尔德"}},
        "CITY::ne::1159125361": {"display_name": {"en": "Lancaster", "zh": "兰開斯特"}},
        "CITY::ne::1159125539": {"display_name": {"en": "Tomah", "zh": "托马"}},
        "CITY::ne::1159125701": {"display_name": {"en": "Poughkeepsie", "zh": "波基普西"}},
        "CITY::ne::1159126051": {"display_name": {"en": "Ironwood", "zh": "艾恩伍德"}},
        "CITY::ne::1159126355": {"display_name": {"en": "Perryville", "zh": "佩里维尔"}},
        "CITY::ne::1159126413": {"display_name": {"en": "Tununak", "zh": "图努纳克"}},
        "CITY::ne::1159126565": {"display_name": {"en": "Lake Minchumina", "zh": "明丘米纳湖"}},
        "CITY::ne::1159126577": {"display_name": {"en": "Cantwell", "zh": "坎特威尔"}},
        "CITY::ne::1159126591": {"display_name": {"en": "Gulkana", "zh": "格尔卡纳"}},
        "CITY::ne::1159126629": {"display_name": {"en": "Big Delta", "zh": "大德尔塔"}},
        "CITY::ne::1159132441": {"display_name": {"en": "Virginia", "zh": "弗吉尼亚"}},
        "CITY::ne::1159132445": {"display_name": {"en": "Winona", "zh": "威诺纳"}},
        "CITY::ne::1159132449": {"display_name": {"en": "Rochester", "zh": "罗切斯特"}},
        "CITY::ne::1159132453": {"display_name": {"en": "Lakeville", "zh": "莱克维尔"}},
        "CITY::ne::1159132503": {"display_name": {"en": "Wahiawa", "zh": "瓦希阿瓦"}},
        "CITY::ne::1159132513": {"display_name": {"en": "Montpelier", "zh": "蒙彼利埃"}},
        "CITY::ne::1159132523": {"display_name": {"en": "Caldwell", "zh": "考德威尔"}},
        "CITY::ne::1159132547": {"display_name": {"en": "Longview", "zh": "朗维尤"}},
        "CITY::ne::1159132569": {"display_name": {"en": "Bullhead City", "zh": "布尔海德城"}},
        "CITY::ne::1159132591": {"display_name": {"en": "Scottsdale", "zh": "斯科茨代尔"}},
        "CITY::ne::1159132601": {"display_name": {"en": "Grand Canyon Village", "zh": "大峡谷村"}},
        "CITY::ne::1159132637": {"display_name": {"en": "San Luis Obispo", "zh": "圣路易斯-奥比斯波"}},
        "CITY::ne::1159132641": {"display_name": {"en": "Merced", "zh": "默塞德"}},
        "CITY::ne::1159132767": {"display_name": {"en": "Clovis", "zh": "克洛维斯"}},
        "CITY::ne::1159132785": {"display_name": {"en": "Gallup", "zh": "盖洛普"}},
        "CITY::ne::1159132793": {"display_name": {"en": "Tucumcari", "zh": "图克姆卡里"}},
        "CITY::ne::1159132885": {"display_name": {"en": "Fort Smith", "zh": "史密斯堡"}},
        "CITY::ne::1159132911": {"display_name": {"en": "Waterloo", "zh": "滑铁卢"}},
        "CITY::ne::1159132973": {"display_name": {"en": "McCook", "zh": "麦库克"}},
        "CITY::ne::1159133063": {"display_name": {"en": "Conroe", "zh": "康罗"}},
        "CITY::ne::1159133083": {"display_name": {"en": "Kingsville", "zh": "金斯维尔"}},
        "CITY::ne::1159133133": {"display_name": {"en": "Falfurrias", "zh": "法尔菲里厄斯"}},
        "CITY::ne::1159133137": {"display_name": {"en": "Beeville", "zh": "比维尔"}},
        "CITY::ne::1159133147": {"display_name": {"en": "Pecos", "zh": "贝可斯"}},
        "CITY::ne::1159133151": {"display_name": {"en": "Dumas", "zh": "杜马斯"}},
        "CITY::ne::1159133257": {"display_name": {"en": "Fort Pierce", "zh": "皮尔斯堡"}},
        "CITY::ne::1159133341": {"display_name": {"en": "Greenville", "zh": "格林维尔"}},
        "CITY::ne::1159133349": {"display_name": {"en": "Florence", "zh": "弗洛伦斯"}},
        "CITY::ne::1159133429": {"display_name": {"en": "Fort Wayne", "zh": "韦恩堡"}},
        "CITY::ne::1159133431": {"display_name": {"en": "Covington", "zh": "科温顿"}},
        "CITY::ne::1159133461": {"display_name": {"en": "Lima", "zh": "莱马"}},
        "CITY::ne::1159133531": {"display_name": {"en": "Rhinelander", "zh": "莱茵兰德"}},
        "CITY::ne::1159133579": {"display_name": {"en": "Newark", "zh": "纽瓦克"}},
        "CITY::ne::1159133593": {"display_name": {"en": "Utica", "zh": "尤蒂卡"}},
        "CITY::ne::1159133629": {"display_name": {"en": "State College", "zh": "斯泰特科利奇"}},
        "CITY::ne::1159133727": {"display_name": {"en": "Muskegon", "zh": "马斯基根"}},
        "CITY::ne::1159133991": {"display_name": {"en": "False Pass", "zh": "福尔斯帕斯"}},
        "CITY::ne::1159134011": {"display_name": {"en": "King Salmon", "zh": "金萨蒙"}},
        "CITY::ne::1159134067": {"display_name": {"en": "Circle", "zh": "瑟克尔"}},
        "CITY::ne::1159134085": {"display_name": {"en": "Tanacross", "zh": "塔纳克罗斯"}},
        "CITY::ne::1159134089": {"display_name": {"en": "Wiseman", "zh": "怀斯曼"}},
        "CITY::ne::1159146053": {"display_name": {"en": "Korōru", "zh": "科吕尔"}},
        "CITY::ne::1159146163": {"display_name": {"en": "Kailua-Kona", "zh": "凯卢阿科纳"}},
        "CITY::ne::1159146199": {"display_name": {"en": "Long Beach", "zh": "长滩"}},
        "CITY::ne::1159146219": {"display_name": {"en": "Provo", "zh": "普罗沃"}},
        "CITY::ne::1159146267": {"display_name": {"en": "St. Petersburg", "zh": "圣彼得斯堡"}},
        "CITY::ne::1159146281": {"display_name": {"en": "Virginia Beach", "zh": "弗吉尼亚海滩"}},
        "CITY::ne::1159147241": {"display_name": {"en": "Kulusuk", "zh": "库卢苏克"}},
        "CITY::ne::1159147253": {"display_name": {"en": "Kangerlussuaq", "zh": "康克鲁斯瓦格"}},
        "CITY::ne::1159147257": {"display_name": {"en": "Qeqertarsuaq", "zh": "凯凯塔苏瓦克"}},
        "CITY::ne::1159147421": {"display_name": {"en": "Fort Myers", "zh": "迈尔斯堡"}},
        "CITY::ne::1159147457": {"display_name": {"en": "Charlottesville", "zh": "夏洛茨维尔"}},
        "CITY::ne::1159147481": {"display_name": {"en": "Portland", "zh": "波特兰"}},
        "CITY::ne::1159147499": {"display_name": {"en": "Red Devil", "zh": "雷德德维尔"}},
        "CITY::ne::1159149065": {"display_name": {"en": "Akashi", "zh": "明石"}},
        "CITY::ne::1159149081": {"display_name": {"en": "Tasiilaq", "zh": "塔西拉克"}},
        "CITY::ne::1159149117": {"display_name": {"en": "Rochester", "zh": "罗切斯特"}},
        "CITY::ne::1159149209": {"display_name": {"en": "Hiro", "zh": "比吕"}},
        "CITY::ne::1159149233": {"display_name": {"en": "Reno", "zh": "雷诺"}},
        "CITY::ne::1159149255": {"display_name": {"en": "Baton Rouge", "zh": "巴吞鲁日"}},
        "CITY::ne::1159149273": {"display_name": {"en": "Burlington", "zh": "伯灵顿"}},
        "CITY::ne::1159150055": {"display_name": {"en": "Narsarsuaq", "zh": "纳尔萨尔苏阿克"}},
        "CITY::ne::1159150499": {"display_name": {"en": "Oklahoma City", "zh": "俄克拉荷马城"}},
        "CITY::ne::1159150523": {"display_name": {"en": "Norfolk", "zh": "诺福克"}},
        "CITY::ne::1159150549": {"display_name": {"en": "Barrow", "zh": "巴罗"}},
        "CITY::ne::1159150555": {"display_name": {"en": "Juneau", "zh": "朱诺"}},
        "CITY::ne::1159151221": {"display_name": {"en": "Tōkō", "zh": "东港"}},


        "CITY::gn::1485357": {"display_name": {"en": "Zavodoukovsk", "zh": "扎沃多乌科夫斯克"}},
        "CITY::gn::1485439": {"display_name": {"en": "Zarinsk", "zh": "扎林斯克"}},
        "CITY::gn::1485445": {"display_name": {"en": "Zarechnyy", "zh": "扎列奇内"}},
        "CITY::gn::1485634": {"display_name": {"en": "Yuzhnoural'sk", "zh": "南乌拉尔斯克"}},
        "CITY::gn::1486298": {"display_name": {"en": "Yashkino", "zh": "亚什基诺"}},
        "CITY::gn::1486340": {"display_name": {"en": "Yarovoye", "zh": "亚罗沃耶"}},
        "CITY::gn::1487281": {"display_name": {"en": "Verkhnyaya Pyshma", "zh": "上佩什马"}},
        "CITY::gn::1488253": {"display_name": {"en": "Zelenogorsk", "zh": "泽列诺戈尔斯克"}},
        "CITY::gn::1488933": {"display_name": {"en": "Turinsk", "zh": "图林斯克"}},
        "CITY::gn::1489907": {"display_name": {"en": "Tayga", "zh": "泰加"}},
        "CITY::gn::1490266": {"display_name": {"en": "Tal'menka", "zh": "塔利缅卡"}},
        "CITY::gn::1490281": {"display_name": {"en": "Talitsa", "zh": "塔利察"}},
        "CITY::gn::1490402": {"display_name": {"en": "Sysert'", "zh": "瑟谢尔季"}},
        "CITY::gn::1490551": {"display_name": {"en": "Suzun", "zh": "苏尊"}},
        "CITY::gn::1490686": {"display_name": {"en": "Sukhoy Log", "zh": "苏霍伊洛格"}},
        "CITY::gn::1491230": {"display_name": {"en": "Sovetskiy", "zh": "苏维埃茨基"}},
        "CITY::gn::1491291": {"display_name": {"en": "Sosnovoborsk", "zh": "索斯诺沃博尔斯克"}},
        "CITY::gn::1491953": {"display_name": {"en": "Shushenskoye", "zh": "舒申斯科耶"}},
        "CITY::gn::1491999": {"display_name": {"en": "Shumikha", "zh": "舒米哈"}},
        "CITY::gn::1492401": {"display_name": {"en": "Sharypovo", "zh": "沙雷波沃"}},
        "CITY::gn::1493648": {"display_name": {"en": "Rezh", "zh": "列日"}},
        "CITY::gn::1494091": {"display_name": {"en": "Promyshlennaya", "zh": "普罗梅什连纳亚"}},
        "CITY::gn::1494456": {"display_name": {"en": "Polysayevo", "zh": "波雷萨耶沃"}},
        "CITY::gn::1495974": {"display_name": {"en": "Osinniki", "zh": "奥辛尼基"}},
        "CITY::gn::1497393": {"display_name": {"en": "Nizhnyaya Salda", "zh": "下萨尔达"}},
        "CITY::gn::1497543": {"display_name": {"en": "Nizhnevartovsk", "zh": "下瓦尔托夫斯克"}},
        "CITY::gn::1497795": {"display_name": {"en": "Nev'yansk", "zh": "涅维扬斯克"}},
        "CITY::gn::1497951": {"display_name": {"en": "Nazarovo", "zh": "纳扎罗沃"}},
        "CITY::gn::1498129": {"display_name": {"en": "Myski", "zh": "梅斯基"}},
        "CITY::gn::1498693": {"display_name": {"en": "Minusinsk", "zh": "米努辛斯克"}},
        "CITY::gn::1498920": {"display_name": {"en": "Mezhdurechensk", "zh": "梅日杜列琴斯克"}},
        "CITY::gn::1499163": {"display_name": {"en": "Mayma", "zh": "迈马"}},
        "CITY::gn::1501141": {"display_name": {"en": "Kainsk", "zh": "卡因斯克"}},
        "CITY::gn::1501365": {"display_name": {"en": "Kupino", "zh": "库皮诺"}},
        "CITY::gn::1502536": {"display_name": {"en": "Korkino", "zh": "科尔基诺"}},
        "CITY::gn::1502603": {"display_name": {"en": "Kopeysk", "zh": "科佩伊斯克"}},
        "CITY::gn::1503082": {"display_name": {"en": "Kochenevo", "zh": "科切尼奥沃"}},
        "CITY::gn::1503335": {"display_name": {"en": "Kirovgrad", "zh": "基洛夫格勒"}},
        "CITY::gn::1504212": {"display_name": {"en": "Kataysk", "zh": "卡泰斯克"}},
        "CITY::gn::1504251": {"display_name": {"en": "Kasli", "zh": "卡斯利"}},
        "CITY::gn::1504636": {"display_name": {"en": "Karabash", "zh": "卡拉巴什"}},
        "CITY::gn::1504769": {"display_name": {"en": "Kamyshlov", "zh": "卡梅什洛夫"}},
        "CITY::gn::1504826": {"display_name": {"en": "Kamensk-Ural'skiy", "zh": "乌拉尔地区卡缅斯克"}},
        "CITY::gn::1504871": {"display_name": {"en": "Kamen'-na-Obi", "zh": "鄂毕河畔卡缅"}},
        "CITY::gn::1504972": {"display_name": {"en": "Kaltan", "zh": "卡尔坦"}},
        "CITY::gn::1505260": {"display_name": {"en": "Ivdel'", "zh": "伊夫杰利"}},
        "CITY::gn::1505438": {"display_name": {"en": "Isil'kul'", "zh": "伊西利库尔"}},
        "CITY::gn::1505526": {"display_name": {"en": "Irbit", "zh": "伊尔比特"}},
        "CITY::gn::1505933": {"display_name": {"en": "Ilanskiy", "zh": "伊兰斯基"}},
        "CITY::gn::1507379": {"display_name": {"en": "Divnogorsk", "zh": "季夫诺戈尔斯克"}},
        "CITY::gn::1507636": {"display_name": {"en": "Chunskiy", "zh": "丘恩斯基"}},
        "CITY::gn::1508350": {"display_name": {"en": "Chebarkul'", "zh": "切巴尔库尔"}},
        "CITY::gn::1508943": {"display_name": {"en": "Borodino", "zh": "博罗季诺"}},
        "CITY::gn::1509819": {"display_name": {"en": "Bolotnoye", "zh": "博洛特诺耶"}},
        "CITY::gn::1509888": {"display_name": {"en": "Bogdanovich", "zh": "波格丹诺维奇"}},
        "CITY::gn::1510205": {"display_name": {"en": "Berezovskiy", "zh": "别廖佐夫斯基"}},
        "CITY::gn::1510255": {"display_name": {"en": "Berezovka", "zh": "别廖佐夫卡"}},
        "CITY::gn::1510350": {"display_name": {"en": "Berdsk", "zh": "别尔茨克"}},
        "CITY::gn::1510450": {"display_name": {"en": "Beloyarskiy", "zh": "别洛亚尔斯基"}},
        "CITY::gn::1510469": {"display_name": {"en": "Belovo", "zh": "别洛沃"}},
        "CITY::gn::1536289": {"display_name": {"en": "Snezhinsk", "zh": "斯涅任斯克"}},
        "CITY::gn::1538635": {"display_name": {"en": "Zheleznogorsk", "zh": "热列兹诺戈尔斯克"}},
        "CITY::gn::1538636": {"display_name": {"en": "Novoural'sk", "zh": "新乌拉尔斯克"}},
        "CITY::gn::1538637": {"display_name": {"en": "Seversk", "zh": "谢韦尔斯克"}},
        "CITY::gn::2015310": {"display_name": {"en": "Promyslovka", "zh": "普罗梅斯洛夫卡"}},
        "CITY::gn::2016187": {"display_name": {"en": "Yiluhewei", "zh": "伊鲁河"}},
        "CITY::gn::2016764": {"display_name": {"en": "Shelekhov", "zh": "舍列霍夫"}},
        "CITY::gn::2017487": {"display_name": {"en": "Niuleimanho", "zh": "纽勒们河"}},
        "CITY::gn::2017945": {"display_name": {"en": "Petrovsk-Zabaykal'skiy", "zh": "外贝加尔彼得罗夫斯克"}},
        "CITY::gn::2020689": {"display_name": {"en": "Luchegorsk", "zh": "卢切戈尔斯克"}},
        "CITY::gn::2026303": {"display_name": {"en": "Bol'soj Kamen'", "zh": "大卡缅"}},
        "CITY::gn::2027456": {"display_name": {"en": "Maikha", "zh": "蚂蚁河"}},
        "CITY::gn::2027468": {"display_name": {"en": "Huangtukanzi", "zh": "黄土坎子"}},
        "CITY::gn::2055166": {"display_name": {"en": "Sayansk", "zh": "萨彦斯克"}},
        "CITY::gn::2056752": {"display_name": {"en": "Bohori II", "zh": "伯力第二城"}},
        "CITY::gn::2118647": {"display_name": {"en": "Vilyuchinsk", "zh": "维柳钦斯克"}},
        "CITY::gn::2119538": {"display_name": {"en": "Yelizovo", "zh": "叶利佐沃"}},
        "CITY::gn::2121052": {"display_name": {"en": "Yaozhi", "zh": "曜之"}},
        "CITY::gn::463082": {"display_name": {"en": "Zhigulevsk", "zh": "日古廖夫斯克"}},
        "CITY::gn::464790": {"display_name": {"en": "Zapolyarnyy", "zh": "扎波利亚尔内"}},
        "CITY::gn::467525": {"display_name": {"en": "Yemva", "zh": "叶姆瓦"}},
        "CITY::gn::468082": {"display_name": {"en": "Yelabuga", "zh": "叶拉布加"}},
        "CITY::gn::468657": {"display_name": {"en": "Yasnyy", "zh": "亚斯内"}},
        "CITY::gn::469005": {"display_name": {"en": "Yaransk", "zh": "亚兰斯克"}},
        "CITY::gn::469178": {"display_name": {"en": "Yanaul", "zh": "亚瑙尔"}},
        "CITY::gn::469707": {"display_name": {"en": "Yagry", "zh": "亚格雷"}},
        "CITY::gn::470734": {"display_name": {"en": "Vyatskiye Polyany", "zh": "维亚茨基耶波利亚内"}},
        "CITY::gn::472234": {"display_name": {"en": "Volzhsk", "zh": "沃尔日斯克"}},
        "CITY::gn::475777": {"display_name": {"en": "Vereshchagino", "zh": "韦列夏吉诺"}},
        "CITY::gn::477656": {"display_name": {"en": "Uva", "zh": "乌瓦"}},
        "CITY::gn::478071": {"display_name": {"en": "Ust'-Katav", "zh": "乌斯季卡塔夫"}},
        "CITY::gn::484856": {"display_name": {"en": "Agidel'", "zh": "阿吉代尔"}},
        "CITY::gn::490466": {"display_name": {"en": "Sortavala", "zh": "索尔塔瓦拉"}},
        "CITY::gn::490554": {"display_name": {"en": "Sorochinsk", "zh": "索罗钦斯克"}},
        "CITY::gn::491019": {"display_name": {"en": "Sol'-Iletsk", "zh": "索利伊列茨克"}},
        "CITY::gn::496012": {"display_name": {"en": "Shakhun'ya", "zh": "沙胡尼亚"}},
        "CITY::gn::496802": {"display_name": {"en": "Sergach", "zh": "谢尔加奇"}},
        "CITY::gn::497450": {"display_name": {"en": "Semenov", "zh": "谢苗诺夫"}},
        "CITY::gn::498418": {"display_name": {"en": "Satka", "zh": "萨特卡"}},
        "CITY::gn::498708": {"display_name": {"en": "Saraktash", "zh": "萨拉克塔什"}},
        "CITY::gn::502011": {"display_name": {"en": "Revda", "zh": "列夫达"}},
        "CITY::gn::505230": {"display_name": {"en": "Käkisalmi", "zh": "凯基萨尔米"}},
        "CITY::gn::514706": {"display_name": {"en": "Osa", "zh": "奥萨"}},
        "CITY::gn::515698": {"display_name": {"en": "Olenegorsk", "zh": "奥列涅戈尔斯克"}},
        "CITY::gn::516256": {"display_name": {"en": "Ocher", "zh": "奥乔尔"}},
        "CITY::gn::516576": {"display_name": {"en": "Nytva", "zh": "内特瓦"}},
        "CITY::gn::516647": {"display_name": {"en": "Nyandoma", "zh": "尼扬多马"}},
        "CITY::gn::516716": {"display_name": {"en": "Nurlat", "zh": "努尔拉特"}},
        "CITY::gn::518659": {"display_name": {"en": "Novosamarovsk", "zh": "新萨马罗夫斯克"}},
        "CITY::gn::522945": {"display_name": {"en": "Neftegorsk", "zh": "涅夫捷戈尔斯克"}},
        "CITY::gn::527529": {"display_name": {"en": "Menzelinsk", "zh": "门泽林斯克"}},
        "CITY::gn::527579": {"display_name": {"en": "Bondyuzhsky", "zh": "邦久日斯基"}},
        "CITY::gn::527888": {"display_name": {"en": "Karhumäki", "zh": "卡尔胡迈基"}},
        "CITY::gn::528056": {"display_name": {"en": "Medvedevo", "zh": "梅德韦杰沃"}},
        "CITY::gn::529505": {"display_name": {"en": "Manturovo", "zh": "曼图罗沃"}},
        "CITY::gn::532675": {"display_name": {"en": "Lys'va", "zh": "利西瓦"}},
        "CITY::gn::532715": {"display_name": {"en": "Lyskovo", "zh": "雷斯科沃"}},
        "CITY::gn::538138": {"display_name": {"en": "Kuvandyk", "zh": "库万德克"}},
        "CITY::gn::538340": {"display_name": {"en": "Kushva", "zh": "库什瓦"}},
        "CITY::gn::538442": {"display_name": {"en": "Kusa", "zh": "库萨"}},
        "CITY::gn::539689": {"display_name": {"en": "Kukmor", "zh": "库克莫尔"}},
        "CITY::gn::542184": {"display_name": {"en": "Krasnovishersk", "zh": "克拉斯诺维舍尔斯克"}},
        "CITY::gn::543018": {"display_name": {"en": "Koz'modem'yansk", "zh": "科兹莫杰米扬斯克"}},
        "CITY::gn::543508": {"display_name": {"en": "Koutero", "zh": "科乌泰罗"}},
        "CITY::gn::543737": {"display_name": {"en": "Kotel'nich", "zh": "科捷利尼奇"}},
        "CITY::gn::543899": {"display_name": {"en": "Kostamus", "zh": "科斯塔穆斯"}},
        "CITY::gn::544370": {"display_name": {"en": "Koryazhma", "zh": "科里亚日马"}},
        "CITY::gn::548622": {"display_name": {"en": "Kinel'-Cherkassy", "zh": "基涅利切尔卡瑟"}},
        "CITY::gn::548625": {"display_name": {"en": "Kinel'", "zh": "基涅利"}},
        "CITY::gn::551794": {"display_name": {"en": "Katav-Ivanovsk", "zh": "卡塔夫伊万诺夫斯克"}},
        "CITY::gn::554599": {"display_name": {"en": "Kachkanar", "zh": "卡奇卡纳尔"}},
        "CITY::gn::555980": {"display_name": {"en": "Ishimbay", "zh": "伊希姆拜"}},
        "CITY::gn::557469": {"display_name": {"en": "Igra", "zh": "伊格拉"}},
        "CITY::gn::563719": {"display_name": {"en": "Dyurtyuli", "zh": "久尔秋利"}},
        "CITY::gn::565778": {"display_name": {"en": "Dobryanka", "zh": "多布良卡"}},
        "CITY::gn::567006": {"display_name": {"en": "Davlekanovo", "zh": "达夫列卡诺沃"}},
        "CITY::gn::567990": {"display_name": {"en": "Chistopol'", "zh": "奇斯托波尔"}},
        "CITY::gn::568012": {"display_name": {"en": "Chishmy", "zh": "奇什梅"}},
        "CITY::gn::568608": {"display_name": {"en": "Chernushka", "zh": "切尔努什卡"}},
        "CITY::gn::569742": {"display_name": {"en": "Chaykovskiy", "zh": "柴可夫斯基"}},
        "CITY::gn::571155": {"display_name": {"en": "Buinsk", "zh": "布因斯克"}},
        "CITY::gn::572665": {"display_name": {"en": "Bor", "zh": "博尔"}},
        "CITY::gn::576116": {"display_name": {"en": "Blagoveshchensk", "zh": "布拉戈维申斯克"}},
        "CITY::gn::576590": {"display_name": {"en": "Bezenchuk", "zh": "别津丘克"}},
        "CITY::gn::577881": {"display_name": {"en": "Beloretsk", "zh": "别洛列茨克"}},
        "CITY::gn::578534": {"display_name": {"en": "Baymak", "zh": "拜马克"}},
        "CITY::gn::578638": {"display_name": {"en": "Bavly", "zh": "巴夫雷"}},
        "CITY::gn::579432": {"display_name": {"en": "Balezino", "zh": "巴列济诺"}},
        "CITY::gn::580062": {"display_name": {"en": "Aznakayevo", "zh": "阿兹纳卡耶沃"}},
        "CITY::gn::580850": {"display_name": {"en": "Arsk", "zh": "阿尔斯克"}},
        "CITY::gn::583041": {"display_name": {"en": "Aleksandrovsk", "zh": "亚历山德罗夫斯克"}},
        "CITY::gn::583983": {"display_name": {"en": "Agryz", "zh": "阿格雷兹"}},
        "CITY::gn::584471": {"display_name": {"en": "Abdulino", "zh": "阿卜杜利诺"}},
        "CITY::gn::6315399": {"display_name": {"en": "Isakogorka", "zh": "伊萨科戈尔卡"}},
        "CITY::gn::830844": {"display_name": {"en": "Trekhgornyy", "zh": "特廖赫戈尔内"}},
        "CITY::gn::831129": {"display_name": {"en": "Mirnyy", "zh": "米尔内"}},
        "CITY::ne::1159128525": {"display_name": {"en": "Severomorsk", "zh": "北莫尔斯克"}},
        "CITY::ne::1159128529": {"display_name": {"en": "Apatiitti", "zh": "阿帕蒂蒂"}},
        "CITY::ne::1159128535": {"display_name": {"en": "Polyarny", "zh": "波利亚尔内"}},
        "CITY::ne::1159128793": {"display_name": {"en": "Severny", "zh": "谢韦尔内"}},
        "CITY::ne::1159128797": {"display_name": {"en": "Ust-Cheptsa", "zh": "乌斯季切普察"}},
        "CITY::ne::1159128853": {"display_name": {"en": "Ivashchenkovo", "zh": "伊瓦申科沃"}},
        "CITY::ne::1159128869": {"display_name": {"en": "Novosamarovsk", "zh": "新萨马罗夫斯克"}},
        "CITY::ne::1159128887": {"display_name": {"en": "Novaya Pismyanka", "zh": "新皮斯米扬卡"}},
        "CITY::ne::1159128901": {"display_name": {"en": "Kolchugino", "zh": "科利丘吉诺"}},
        "CITY::ne::1159128915": {"display_name": {"en": "Mundybash", "zh": "蒙德巴什"}},
        "CITY::ne::1159128937": {"display_name": {"en": "Kupino", "zh": "库皮诺"}},
        "CITY::ne::1159128959": {"display_name": {"en": "Sherlovaya Gora", "zh": "舍尔洛瓦亚戈拉"}},
        "CITY::ne::1159129023": {"display_name": {"en": "Petrovsk-Zabaykalsky", "zh": "外贝加尔地区彼得罗夫斯克"}},
        "CITY::ne::1159129029": {"display_name": {"en": "Huangtukanzi", "zh": "黄土坎子"}},
        "CITY::ne::1159129037": {"display_name": {"en": "Suchan", "zh": "苏城"}},
        "CITY::ne::1159129043": {"display_name": {"en": "Yiman", "zh": "伊曼"}},
        "CITY::ne::1159129063": {"display_name": {"en": "Put’ Lenina", "zh": "列宁之路"}},
        "CITY::ne::1159129093": {"display_name": {"en": "Esutoru", "zh": "惠须取"}},
        "CITY::ne::1159129099": {"display_name": {"en": "Maoka", "zh": "真冈"}},
        "CITY::ne::1159137047": {"display_name": {"en": "Timiryazevskoe", "zh": "季米里亚泽夫斯科耶"}},
        "CITY::ne::1159137115": {"display_name": {"en": "Kolosjoki", "zh": "科洛斯约基"}},
        "CITY::ne::1159137125": {"display_name": {"en": "Hiipinä", "zh": "希皮奈"}},
        "CITY::ne::1159137147": {"display_name": {"en": "Enso", "zh": "恩索"}},
        "CITY::ne::1159137509": {"display_name": {"en": "Kurtamysh", "zh": "库尔塔梅什"}},
        "CITY::ne::1159137537": {"display_name": {"en": "Sosnogorsk", "zh": "索斯诺戈尔斯克"}},
        "CITY::ne::1159137551": {"display_name": {"en": "Kirs", "zh": "基尔斯"}},
        "CITY::ne::1159137651": {"display_name": {"en": "Dombarovsky", "zh": "栋巴罗夫斯基"}},
        "CITY::ne::1159137655": {"display_name": {"en": "Mednogorsk", "zh": "梅德诺戈尔斯克"}},
        "CITY::ne::1159137677": {"display_name": {"en": "Stavropol-na-Volge", "zh": "伏尔加河畔斯塔夫罗波尔"}},
        "CITY::ne::1159137709": {"display_name": {"en": "Çistay", "zh": "奇斯托波尔"}},
        "CITY::ne::1159137719": {"display_name": {"en": "Melekess", "zh": "梅列克斯"}},
        "CITY::ne::1159137805": {"display_name": {"en": "Gornyak", "zh": "戈尔尼亚克"}},
        "CITY::ne::1159137849": {"display_name": {"en": "Kargat", "zh": "卡尔加特"}},
        "CITY::ne::1159138025": {"display_name": {"en": "Vikhorevka", "zh": "维霍列夫卡"}},
        "CITY::ne::1159138049": {"display_name": {"en": "Artyomovsk", "zh": "阿尔乔莫夫斯克"}},
        "CITY::ne::1159138055": {"display_name": {"en": "Uyar", "zh": "乌亚尔"}},
        "CITY::ne::1159138059": {"display_name": {"en": "Uzhur", "zh": "乌茹尔"}},
        "CITY::ne::1159138129": {"display_name": {"en": "Kavalerovo", "zh": "卡瓦列罗沃"}},
        "CITY::ne::1159138133": {"display_name": {"en": "Yiluhewei", "zh": "伊鲁河"}},
        "CITY::ne::1159138147": {"display_name": {"en": "Ust-Kuyga", "zh": "乌斯季库伊加"}},
        "CITY::ne::1159138163": {"display_name": {"en": "Vitim", "zh": "维季姆"}},
        "CITY::ne::1159138175": {"display_name": {"en": "Natara", "zh": "纳塔拉"}},
        "CITY::ne::1159138227": {"display_name": {"en": "Kashiwabara", "zh": "柏原"}},
        "CITY::ne::1159138231": {"display_name": {"en": "Chinnai", "zh": "珍内"}},
        "CITY::ne::1159138237": {"display_name": {"en": "Shikuka", "zh": "敷香"}},
        "CITY::ne::1159138241": {"display_name": {"en": "Shiritoru", "zh": "知取"}},
        "CITY::ne::1159138245": {"display_name": {"en": "Ochiai", "zh": "落合"}},
        "CITY::ne::1159138249": {"display_name": {"en": "Honto", "zh": "本斗"}},
        "CITY::ne::1159146493": {"display_name": {"en": "Omolon", "zh": "奥莫隆"}},
        "CITY::ne::1159146507": {"display_name": {"en": "Sorokka", "zh": "索罗卡"}},
        "CITY::ne::1159146509": {"display_name": {"en": "Vienanlinna", "zh": "维耶南林纳"}},
        "CITY::ne::1159146545": {"display_name": {"en": "Nadym", "zh": "纳德姆"}},
        "CITY::ne::1159146551": {"display_name": {"en": "Syktyvkar", "zh": "瑟克特夫卡尔"}},
        "CITY::ne::1159146581": {"display_name": {"en": "Oyrot-Tura", "zh": "奥伊罗特-图拉"}},
        "CITY::ne::1159146651": {"display_name": {"en": "Starorybnoye", "zh": "斯塔罗雷布诺耶"}},
        "CITY::ne::1159146661": {"display_name": {"en": "Novy Uoyan", "zh": "新乌奥扬"}},
        "CITY::ne::1159146663": {"display_name": {"en": "Bagdarin", "zh": "巴格达林"}},
        "CITY::ne::1159146677": {"display_name": {"en": "Gondatti", "zh": "贡达季"}},
        "CITY::ne::1159146695": {"display_name": {"en": "Langouwai", "zh": "漤沟崴"}},
        "CITY::ne::1159146697": {"display_name": {"en": "Shuangchengzi", "zh": "双城子"}},
        "CITY::ne::1159146699": {"display_name": {"en": "Usuri Ula", "zh": "乌苏里"}},
        "CITY::ne::1159146701": {"display_name": {"en": "Kazachye", "zh": "卡扎奇耶"}},
        "CITY::ne::1159146705": {"display_name": {"en": "Chersky", "zh": "切尔斯基"}},
        "CITY::ne::1159146719": {"display_name": {"en": "Ust-Maya", "zh": "乌斯季马亚"}},
        "CITY::ne::1159146723": {"display_name": {"en": "Chernyshevsky", "zh": "车尔尼雪夫斯基"}},
        "CITY::ne::1159146743": {"display_name": {"en": "Suntar", "zh": "孙塔尔"}},
        "CITY::ne::1159146751": {"display_name": {"en": "Ch'imuniwochi", "zh": "奇穆尼窝集"}},
        "CITY::ne::1159146759": {"display_name": {"en": "Chumin", "zh": "诸民"}},
        "CITY::ne::1159146763": {"display_name": {"en": "Miaojie", "zh": "庙街"}},
        "CITY::ne::1159146767": {"display_name": {"en": "Yaozhi", "zh": "曜之"}},
        "CITY::ne::1159146779": {"display_name": {"en": "Ako", "zh": "亚港"}},
        "CITY::ne::1159146781": {"display_name": {"en": "Otomari", "zh": "大泊"}},
        "CITY::ne::1159148085": {"display_name": {"en": "Kantalahti", "zh": "坎塔拉赫蒂"}},
        "CITY::ne::1159148087": {"display_name": {"en": "Viipuri", "zh": "维普里"}},
        "CITY::ne::1159148089": {"display_name": {"en": "Kontupohja", "zh": "孔图波希亚"}},
        "CITY::ne::1159149535": {"display_name": {"en": "Äänislinna", "zh": "艾尼斯林纳"}},
        "CITY::ne::1159149565": {"display_name": {"en": "Vyatka", "zh": "维亚特卡"}},
        "CITY::ne::1159149631": {"display_name": {"en": "Yezhuhe", "zh": "野猪河"}},
        "CITY::ne::1159149635": {"display_name": {"en": "Batagay", "zh": "巴塔盖"}},
        "CITY::ne::1159149637": {"display_name": {"en": "Chokurdakh", "zh": "乔库尔達赫"}},
        "CITY::ne::1159149641": {"display_name": {"en": "Mukhtuya", "zh": "穆赫图亚"}},
        "CITY::ne::1159149653": {"display_name": {"en": "Bohori", "zh": "伯力"}},
        "CITY::ne::1159149657": {"display_name": {"en": "Toyohara", "zh": "丰原"}},
        "CITY::ne::1159150691": {"display_name": {"en": "Muurmanni", "zh": "穆尔曼尼"}},
        "CITY::ne::1159150701": {"display_name": {"en": "Sverdlovsk", "zh": "斯维尔德洛夫斯克"}},
        "CITY::ne::1159150739": {"display_name": {"en": "Haishenwai", "zh": "海参崴"}},
        "CITY::ne::1159150741": {"display_name": {"en": "Nizhneyansk", "zh": "下扬斯克"}},
        "CITY::gn::1024694": {"display_name": {"en": "Mocuba", "zh": "莫屈巴"}},
        "CITY::gn::1024699": {"display_name": {"en": "Mocímboa da Praia", "zh": "濱海莫辛布瓦區"}},
        "CITY::gn::1040989": {"display_name": {"en": "Manhica", "zh": "曼希萨"}},
        "CITY::gn::1045512": {"display_name": {"en": "Gurue", "zh": "古鲁埃"}},
        "CITY::gn::1048364": {"display_name": {"en": "Vila Trigo de Morais", "zh": "维拉·特里戈·德·莫赖斯"}},
        "CITY::gn::10627325": {"display_name": {"en": "Ingombota", "zh": "因贡博塔"}},
        "CITY::gn::1085510": {"display_name": {"en": "Epworth", "zh": "埃普沃思"}},
        "CITY::gn::11111027": {"display_name": {"en": "Shengavit", "zh": "Shengavit"}},
        "CITY::gn::11776362": {"display_name": {"en": "Demiyivka", "zh": "Demiyivka"}},
        "CITY::gn::11778464": {"display_name": {"en": "Borshchahivka", "zh": "Borshchahivka"}},
        "CITY::gn::12047617": {"display_name": {"en": "Osiedle Kosmonautow", "zh": "Osiedle Kosmonautow"}},
        "CITY::gn::12047623": {"display_name": {"en": "Rejon placu Grunwaldzkiego", "zh": "Rejon placu Grunwaldzkiego"}},
        "CITY::gn::12047628": {"display_name": {"en": "Rejon ulicy Traugutta", "zh": "Rejon ulicy Traugutta"}},
        "CITY::gn::12047636": {"display_name": {"en": "Kozanow", "zh": "Kozanow"}},
        "CITY::gn::12047644": {"display_name": {"en": "Rejon placu Swietego Macieja", "zh": "Rejon placu Swietego Macieja"}},
        "CITY::gn::12047651": {"display_name": {"en": "Rozanka-Polanka", "zh": "Rozanka-Polanka"}},
        "CITY::gn::12500938": {"display_name": {"en": "Oleksiyivka", "zh": "Oleksiyivka"}},
        "CITY::gn::13100477": {"display_name": {"en": "Orunia Gorna-Gdansk Poludnie", "zh": "Orunia Gorna-Gdansk Poludnie"}},
        "CITY::gn::13535745": {"display_name": {"en": "Pechersk", "zh": "Pechersk"}},
        "CITY::gn::13535747": {"display_name": {"en": "Svyatoshyn", "zh": "Svyatoshyn"}},
        "CITY::gn::13546341": {"display_name": {"en": "Rangel", "zh": "兰热尔"}},
        "CITY::gn::13546343": {"display_name": {"en": "Sambizanga", "zh": "桑比赞加"}},
        "CITY::gn::13546518": {"display_name": {"en": "Dniprovskyi", "zh": "Dniprovskyi"}},
        "CITY::gn::13546519": {"display_name": {"en": "Desna", "zh": "Desna"}},
        "CITY::gn::13546520": {"display_name": {"en": "Solomyansk", "zh": "Solomyansk"}},
        "CITY::gn::13546521": {"display_name": {"en": "Shevchenkivskyi", "zh": "Shevchenkivskyi"}},
        "CITY::gn::13546522": {"display_name": {"en": "Zhulyany", "zh": "Zhulyany"}},
        "CITY::gn::13561777": {"display_name": {"en": "Podil", "zh": "Podil"}},
        "CITY::gn::13561778": {"display_name": {"en": "Kyivskyi", "zh": "Kyivskyi"}},
        "CITY::gn::13561779": {"display_name": {"en": "Shevchenko", "zh": "Shevchenko"}},
        "CITY::gn::13561808": {"display_name": {"en": "Rayon KTZ", "zh": "Rayon KTZ"}},
        "CITY::gn::13562332": {"display_name": {"en": "Srodmiescie", "zh": "Srodmiescie"}},
        "CITY::gn::13562335": {"display_name": {"en": "Psie Pole", "zh": "Psie Pole"}},
        "CITY::gn::13580041": {"display_name": {"en": "Nyvky", "zh": "Nyvky"}},
        "CITY::gn::13580094": {"display_name": {"en": "Pozniaky", "zh": "Pozniaky"}},
        "CITY::gn::13580095": {"display_name": {"en": "Darnytsya", "zh": "Darnytsya"}},
        "CITY::gn::13580096": {"display_name": {"en": "Berezniaky", "zh": "Berezniaky"}},
        "CITY::gn::13580098": {"display_name": {"en": "Voskresenka", "zh": "Voskresenka"}},
        "CITY::gn::13580099": {"display_name": {"en": "Stare Misto", "zh": "Stare Misto"}},
        "CITY::gn::13580102": {"display_name": {"en": "Lypky", "zh": "Lypky"}},
        "CITY::gn::13580113": {"display_name": {"en": "Vidradnyi", "zh": "Vidradnyi"}},
        "CITY::gn::13580115": {"display_name": {"en": "Chokolivka", "zh": "Chokolivka"}},
        "CITY::gn::13580117": {"display_name": {"en": "Darnytskyi Masyv", "zh": "Darnytskyi Masyv"}},
        "CITY::gn::13580121": {"display_name": {"en": "Rayduzhnyi Masyv", "zh": "Rayduzhnyi Masyv"}},
        "CITY::gn::13580126": {"display_name": {"en": "Syrets", "zh": "Syrets"}},
        "CITY::gn::13580127": {"display_name": {"en": "Kurenivka", "zh": "Kurenivka"}},
        "CITY::gn::13580129": {"display_name": {"en": "Tatarka", "zh": "Tatarka"}},
        "CITY::gn::13580130": {"display_name": {"en": "Shulyavka", "zh": "Shulyavka"}},
        "CITY::gn::13580132": {"display_name": {"en": "Galagany", "zh": "Galagany"}},
        "CITY::gn::13580135": {"display_name": {"en": "Lukyanivka", "zh": "Lukyanivka"}},
        "CITY::gn::13580316": {"display_name": {"en": "Mykilska Borshchahivka", "zh": "Mykilska Borshchahivka"}},
        "CITY::gn::13580317": {"display_name": {"en": "Kharkivskyi Masyv", "zh": "Kharkivskyi Masyv"}},
        "CITY::gn::13580318": {"display_name": {"en": "Pivnichni Osokorky", "zh": "Pivnichni Osokorky"}},
        "CITY::gn::13580319": {"display_name": {"en": "Klov", "zh": "Klov"}},
        "CITY::gn::13580320": {"display_name": {"en": "Zvirynets", "zh": "Zvirynets"}},
        "CITY::gn::13580322": {"display_name": {"en": "Kybalchych", "zh": "Kybalchych"}},
        "CITY::gn::13580323": {"display_name": {"en": "Pivnichno-Brovarskyi Masyv", "zh": "Pivnichno-Brovarskyi Masyv"}},
        "CITY::gn::13580324": {"display_name": {"en": "Rusanivka", "zh": "Rusanivka"}},
        "CITY::gn::13589474": {"display_name": {"en": "Saperna Slobidka", "zh": "Saperna Slobidka"}},
        "CITY::gn::145778": {"display_name": {"en": "Chitato", "zh": "希塔托"}},
        "CITY::gn::148942": {"display_name": {"en": "Vwawa", "zh": "夫瓦瓦"}},
        "CITY::gn::149581": {"display_name": {"en": "Tarime", "zh": "塔里梅"}},
        "CITY::gn::160892": {"display_name": {"en": "Bunda", "zh": "本达"}},
        "CITY::gn::161218": {"display_name": {"en": "Bariadi", "zh": "巴里亚迪"}},
        "CITY::gn::174875": {"display_name": {"en": "Kapan", "zh": "卡潘"}},
        "CITY::gn::201463": {"display_name": {"en": "Rwamagana", "zh": "鲁瓦马加纳"}},
        "CITY::gn::2229798": {"display_name": {"en": "Kousseri", "zh": "库塞里"}},
        "CITY::gn::2239076": {"display_name": {"en": "N'dalatando", "zh": "恩达拉坦多"}},
        "CITY::gn::2239888": {"display_name": {"en": "Maianga", "zh": "迈安加"}},
        "CITY::gn::225835": {"display_name": {"en": "Yumbe", "zh": "永贝"}},
        "CITY::gn::225964": {"display_name": {"en": "Wakiso", "zh": "瓦基索"}},
        "CITY::gn::226600": {"display_name": {"en": "Rukungiri", "zh": "鲁昆吉里"}},
        "CITY::gn::226690": {"display_name": {"en": "Rubanda", "zh": "鲁班达"}},
        "CITY::gn::227843": {"display_name": {"en": "Ngora", "zh": "恩戈拉"}},
        "CITY::gn::228094": {"display_name": {"en": "Namutumba", "zh": "纳穆通巴"}},
        "CITY::gn::228853": {"display_name": {"en": "Mukono", "zh": "穆科诺"}},
        "CITY::gn::229292": {"display_name": {"en": "Mayuge", "zh": "马尤盖"}},
        "CITY::gn::229746": {"display_name": {"en": "Luwero", "zh": "卢韦罗"}},
        "CITY::gn::230299": {"display_name": {"en": "Kyenjojo", "zh": "基延乔乔"}},
        "CITY::gn::230331": {"display_name": {"en": "Kyegegwa", "zh": "基耶盖格瓦"}},
        "CITY::gn::230617": {"display_name": {"en": "Kotido", "zh": "科蒂多"}},
        "CITY::gn::230725": {"display_name": {"en": "Koboko", "zh": "科博科"}},
        "CITY::gn::2309332": {"display_name": {"en": "Ebebiyin", "zh": "埃贝比因"}},
        "CITY::gn::232235": {"display_name": {"en": "Kapchorwa", "zh": "卡普乔鲁瓦"}},
        "CITY::gn::232287": {"display_name": {"en": "Kanungu", "zh": "卡农古"}},
        "CITY::gn::232371": {"display_name": {"en": "Kamwenge", "zh": "卡姆文盖"}},
        "CITY::gn::232526": {"display_name": {"en": "Kaliro", "zh": "卡利罗"}},
        "CITY::gn::232619": {"display_name": {"en": "Kakumiro", "zh": "卡卡米罗"}},
        "CITY::gn::232834": {"display_name": {"en": "Kagadi", "zh": "卡加迪"}},
        "CITY::gn::233299": {"display_name": {"en": "Ibanda", "zh": "伊班达"}},
        "CITY::gn::233312": {"display_name": {"en": "Hoima", "zh": "霍伊马"}},
        "CITY::gn::233840": {"display_name": {"en": "Buyende", "zh": "布延德"}},
        "CITY::gn::234004": {"display_name": {"en": "Butaleja", "zh": "布塔莱贾"}},
        "CITY::gn::234178": {"display_name": {"en": "Bundibugyo", "zh": "本迪布焦"}},
        "CITY::gn::2342192": {"display_name": {"en": "Gamboru", "zh": "甘博鲁"}},
        "CITY::gn::234565": {"display_name": {"en": "Bugiri", "zh": "布吉里"}},
        "CITY::gn::234658": {"display_name": {"en": "Budaka", "zh": "布达卡"}},
        "CITY::gn::235130": {"display_name": {"en": "Apac", "zh": "阿帕克"}},
        "CITY::gn::2383523": {"display_name": {"en": "Paoua", "zh": "保阿"}},
        "CITY::gn::2388873": {"display_name": {"en": "Bimbo", "zh": "比姆博"}},
        "CITY::gn::2389422": {"display_name": {"en": "Begoua", "zh": "贝古阿"}},
        "CITY::gn::2389691": {"display_name": {"en": "Batangafo", "zh": "巴坦加福"}},
        "CITY::gn::2428228": {"display_name": {"en": "Massakory", "zh": "马萨科里"}},
        "CITY::gn::2429605": {"display_name": {"en": "Koumra", "zh": "库姆拉"}},
        "CITY::gn::243787": {"display_name": {"en": "Goz Beida", "zh": "戈兹贝达"}},
        "CITY::gn::2591949": {"display_name": {"en": "Cazenga", "zh": "卡曾加"}},
        "CITY::gn::2591976": {"display_name": {"en": "Talatona", "zh": "塔拉托纳"}},
        "CITY::gn::2593460": {"display_name": {"en": "Masina", "zh": "马西纳"}},
        "CITY::gn::2783081": {"display_name": {"en": "Zwijndrecht", "zh": "兹韦因德雷赫特"}},
        "CITY::gn::2783089": {"display_name": {"en": "Zwevegem", "zh": "兹韦海姆"}},
        "CITY::gn::2783175": {"display_name": {"en": "Zottegem", "zh": "佐特海姆"}},
        "CITY::gn::2783188": {"display_name": {"en": "Zonhoven", "zh": "宗霍芬"}},
        "CITY::gn::2783197": {"display_name": {"en": "Zolder", "zh": "佐尔德尔"}},
        "CITY::gn::2783274": {"display_name": {"en": "Zemst", "zh": "泽姆斯特"}},
        "CITY::gn::2783293": {"display_name": {"en": "Zele", "zh": "泽勒"}},
        "CITY::gn::2783308": {"display_name": {"en": "Zedelgem", "zh": "泽德尔海姆"}},
        "CITY::gn::2783310": {"display_name": {"en": "Zaventem", "zh": "扎芬特姆"}},
        "CITY::gn::2783456": {"display_name": {"en": "Wondelgem", "zh": "翁德尔海姆"}},
        "CITY::gn::2783476": {"display_name": {"en": "Woluwe-Saint-Lambert", "zh": "圣兰伯特-沃吕韦"}},
        "CITY::gn::2783615": {"display_name": {"en": "Wilrijk", "zh": "维尔赖克"}},
        "CITY::gn::2783632": {"display_name": {"en": "Willebroek", "zh": "威勒布鲁克"}},
        "CITY::gn::2783759": {"display_name": {"en": "Wevelgem", "zh": "韦弗海姆"}},
        "CITY::gn::2783763": {"display_name": {"en": "Wetteren", "zh": "韦特伦"}},
        "CITY::gn::2783801": {"display_name": {"en": "Westerlo", "zh": "韦斯特洛"}},
        "CITY::gn::2783820": {"display_name": {"en": "Wervik", "zh": "韦尔维克"}},
        "CITY::gn::2783941": {"display_name": {"en": "Wavre", "zh": "瓦夫尔"}},
        "CITY::gn::2783979": {"display_name": {"en": "Watermael-Boitsfort", "zh": "沃特马尔-博茨福特"}},
        "CITY::gn::2783985": {"display_name": {"en": "Waterloo", "zh": "滑铁卢"}},
        "CITY::gn::2784068": {"display_name": {"en": "Waregem", "zh": "瓦勒海姆"}},
        "CITY::gn::2784189": {"display_name": {"en": "Walcourt", "zh": "瓦尔库尔"}},
        "CITY::gn::2784548": {"display_name": {"en": "Vise", "zh": "维塞"}},
        "CITY::gn::2784604": {"display_name": {"en": "Vilvoorde", "zh": "维尔福德"}},
        "CITY::gn::2784821": {"display_name": {"en": "Velwisch", "zh": "费尔维施"}},
        "CITY::gn::2785123": {"display_name": {"en": "Uccle", "zh": "于克勒"}},
        "CITY::gn::2785141": {"display_name": {"en": "Turnhout", "zh": "图恩豪特"}},
        "CITY::gn::2785169": {"display_name": {"en": "Tubize", "zh": "蒂比兹"}},
        "CITY::gn::2785341": {"display_name": {"en": "Dornick", "zh": "多尔尼克"}},
        "CITY::gn::2785364": {"display_name": {"en": "Torhout", "zh": "托尔豪特"}},
        "CITY::gn::2785389": {"display_name": {"en": "Tongern", "zh": "通厄恩"}},
        "CITY::gn::2785470": {"display_name": {"en": "Tienen", "zh": "蒂嫩"}},
        "CITY::gn::2785476": {"display_name": {"en": "Thielt", "zh": "蒂尔特"}},
        "CITY::gn::2785612": {"display_name": {"en": "Tessenderlo", "zh": "泰森德洛"}},
        "CITY::gn::2785622": {"display_name": {"en": "Tervuren", "zh": "特尔菲伦"}},
        "CITY::gn::2785778": {"display_name": {"en": "Temse", "zh": "特姆瑟"}},
        "CITY::gn::2786087": {"display_name": {"en": "Stekene", "zh": "斯泰克内"}},
        "CITY::gn::2786229": {"display_name": {"en": "Stabroek", "zh": "斯塔布鲁克"}},
        "CITY::gn::2786344": {"display_name": {"en": "Soumagne", "zh": "苏马涅"}},
        "CITY::gn::2786420": {"display_name": {"en": "Zinnik", "zh": "济尼克"}},
        "CITY::gn::2786545": {"display_name": {"en": "Sint-Truiden", "zh": "圣特赖登"}},
        "CITY::gn::2786559": {"display_name": {"en": "Sint-Pieters-Leeuw", "zh": "圣彼得斯-吕乌"}},
        "CITY::gn::2786578": {"display_name": {"en": "Sankt Nikolaus", "zh": "圣尼古劳斯"}},
        "CITY::gn::2786634": {"display_name": {"en": "Sint-Kruis", "zh": "圣克吕伊斯"}},
        "CITY::gn::2786641": {"display_name": {"en": "Sint-Katelijne-Waver", "zh": "圣卡特莱讷-瓦弗尔"}},
        "CITY::gn::2786694": {"display_name": {"en": "Sint-Gillis-Waas", "zh": "圣希利斯-瓦斯"}},
        "CITY::gn::2786700": {"display_name": {"en": "Sint-Genesius-Rode", "zh": "圣赫内修斯-罗德"}},
        "CITY::gn::2786739": {"display_name": {"en": "Sint-Andries", "zh": "圣安德里斯"}},
        "CITY::gn::2786743": {"display_name": {"en": "Sint-Amandsberg", "zh": "圣阿曼兹贝赫"}},
        "CITY::gn::2786824": {"display_name": {"en": "Seraing", "zh": "瑟兰"}},
        "CITY::gn::2786963": {"display_name": {"en": "Schoten", "zh": "斯霍滕"}},
        "CITY::gn::2787048": {"display_name": {"en": "Schilde", "zh": "斯希尔德"}},
        "CITY::gn::2787149": {"display_name": {"en": "Schaerbeek", "zh": "斯哈尔贝克"}},
        "CITY::gn::2787356": {"display_name": {"en": "Saint-Nicolas", "zh": "圣尼古拉"}},
        "CITY::gn::2787387": {"display_name": {"en": "Saint-Josse-ten-Noode", "zh": "圣约斯-滕-诺德"}},
        "CITY::gn::2787413": {"display_name": {"en": "Saint-Gilles", "zh": "圣吉尔"}},
        "CITY::gn::2787416": {"display_name": {"en": "Saint-Ghislain", "zh": "圣吉斯兰"}},
        "CITY::gn::2787662": {"display_name": {"en": "Rotselaar", "zh": "罗特瑟拉尔"}},
        "CITY::gn::2787769": {"display_name": {"en": "Ronse", "zh": "龙瑟"}},
        "CITY::gn::2787889": {"display_name": {"en": "Russelaere", "zh": "吕瑟拉勒"}},
        "CITY::gn::2787989": {"display_name": {"en": "Rixensart", "zh": "里克桑萨尔"}},
        "CITY::gn::2788088": {"display_name": {"en": "Riemst", "zh": "里姆斯特"}},
        "CITY::gn::2788348": {"display_name": {"en": "Ranst", "zh": "兰斯特"}},
        "CITY::gn::2788499": {"display_name": {"en": "Quaregnon", "zh": "卡雷尼翁"}},
        "CITY::gn::2788506": {"display_name": {"en": "Puurs", "zh": "普尔斯"}},
        "CITY::gn::2788521": {"display_name": {"en": "Putte", "zh": "普特"}},
        "CITY::gn::2788726": {"display_name": {"en": "Poperinge", "zh": "波珀灵厄"}},
        "CITY::gn::2788765": {"display_name": {"en": "Pont-a-Celles", "zh": "蓬塔塞勒"}},
        "CITY::gn::2789162": {"display_name": {"en": "Peruwelz", "zh": "佩吕韦尔"}},
        "CITY::gn::2789232": {"display_name": {"en": "Peer", "zh": "佩尔"}},
        "CITY::gn::2789413": {"display_name": {"en": "Overijse", "zh": "奥弗赖瑟"}},
        "CITY::gn::2789471": {"display_name": {"en": "Oupeye", "zh": "乌佩耶"}},
        "CITY::gn::2789529": {"display_name": {"en": "Oudenaarde", "zh": "奥德纳尔德"}},
        "CITY::gn::2789751": {"display_name": {"en": "Oostkamp", "zh": "奥斯特坎普"}},
        "CITY::gn::2789786": {"display_name": {"en": "Ostend", "zh": "奥斯坦德"}},
        "CITY::gn::2790101": {"display_name": {"en": "Nivelles", "zh": "尼韦尔"}},
        "CITY::gn::2790114": {"display_name": {"en": "Ninove", "zh": "尼诺弗"}},
        "CITY::gn::2790135": {"display_name": {"en": "Nijlen", "zh": "奈伦"}},
        "CITY::gn::2790357": {"display_name": {"en": "Neerpelt", "zh": "尼尔佩尔特"}},
        "CITY::gn::2790595": {"display_name": {"en": "Mouscron", "zh": "穆斯克龙"}},
        "CITY::gn::2790676": {"display_name": {"en": "Mortsel", "zh": "莫尔特塞尔"}},
        "CITY::gn::2790697": {"display_name": {"en": "Morlanwelz-Mariemont", "zh": "莫尔朗韦尔-马里耶蒙"}},
        "CITY::gn::2790796": {"display_name": {"en": "Montignies-sur-Sambre", "zh": "桑布尔河畔蒙蒂尼"}},
        "CITY::gn::2791018": {"display_name": {"en": "Molenbeek-Saint-Jean", "zh": "圣扬斯-莫伦贝克"}},
        "CITY::gn::2791067": {"display_name": {"en": "Mol", "zh": "莫尔"}},
        "CITY::gn::2791194": {"display_name": {"en": "Middelkerke", "zh": "米德尔克尔克"}},
        "CITY::gn::2791301": {"display_name": {"en": "Merksem", "zh": "梅尔克瑟姆"}},
        "CITY::gn::2791315": {"display_name": {"en": "Merelbeke", "zh": "梅勒贝克"}},
        "CITY::gn::2791343": {"display_name": {"en": "Menen", "zh": "梅嫩"}},
        "CITY::gn::2791424": {"display_name": {"en": "Meise", "zh": "梅瑟"}},
        "CITY::gn::2791534": {"display_name": {"en": "Mechelen-aan-de-Maas", "zh": "默赫伦-安德马斯"}},
        "CITY::gn::2791537": {"display_name": {"en": "Mecheln", "zh": "梅赫伦"}},
        "CITY::gn::2791700": {"display_name": {"en": "Mariakerke", "zh": "马里亚克尔克"}},
        "CITY::gn::2791726": {"display_name": {"en": "Marcinelle", "zh": "马尔西内勒"}},
        "CITY::gn::2791735": {"display_name": {"en": "Marchienne-au-Pont", "zh": "桥畔马尔希耶讷"}},
        "CITY::gn::2791744": {"display_name": {"en": "Marche-en-Famenne", "zh": "马尔什昂法梅讷"}},
        "CITY::gn::2791814": {"display_name": {"en": "Manage", "zh": "马纳热"}},
        "CITY::gn::2791857": {"display_name": {"en": "Maldegem", "zh": "马尔德海姆"}},
        "CITY::gn::2791961": {"display_name": {"en": "Maasmechelen", "zh": "马斯梅赫伦"}},
        "CITY::gn::2791964": {"display_name": {"en": "Maaseik", "zh": "马瑟克"}},
        "CITY::gn::2792073": {"display_name": {"en": "Louvain-la-Neuve", "zh": "新鲁汶"}},
        "CITY::gn::2792179": {"display_name": {"en": "Lommel", "zh": "洛默尔"}},
        "CITY::gn::2792196": {"display_name": {"en": "Lokeren", "zh": "洛克伦"}},
        "CITY::gn::2792235": {"display_name": {"en": "Lochristi", "zh": "洛赫里斯蒂"}},
        "CITY::gn::2792360": {"display_name": {"en": "Lille", "zh": "里勒"}},
        "CITY::gn::2792397": {"display_name": {"en": "Lier", "zh": "利尔"}},
        "CITY::gn::2792482": {"display_name": {"en": "Löwen", "zh": "勒汶"}},
        "CITY::gn::2792567": {"display_name": {"en": "Lessines", "zh": "莱塞讷"}},
        "CITY::gn::2793077": {"display_name": {"en": "Lede", "zh": "莱德"}},
        "CITY::gn::2793144": {"display_name": {"en": "Lebbeke", "zh": "莱贝克"}},
        "CITY::gn::2793446": {"display_name": {"en": "Lanaken", "zh": "拉纳肯"}},
        "CITY::gn::2793508": {"display_name": {"en": "La Louviere", "zh": "拉卢维耶尔"}},
        "CITY::gn::2794055": {"display_name": {"en": "Kortreik", "zh": "科特赖克"}},
        "CITY::gn::2794070": {"display_name": {"en": "Kortenberg", "zh": "科滕贝赫"}},
        "CITY::gn::2794117": {"display_name": {"en": "Kontich", "zh": "孔蒂赫"}},
        "CITY::gn::2794166": {"display_name": {"en": "Koksijde", "zh": "科克赛德"}},
        "CITY::gn::2794179": {"display_name": {"en": "Koersel", "zh": "库尔瑟尔"}},
        "CITY::gn::2794190": {"display_name": {"en": "Koekelberg", "zh": "库克尔贝格"}},
        "CITY::gn::2794210": {"display_name": {"en": "Knokke-Heist", "zh": "克诺克-海斯特"}},
        "CITY::gn::2794507": {"display_name": {"en": "Kessel-Lo", "zh": "凯塞尔洛"}},
        "CITY::gn::2794663": {"display_name": {"en": "Kasterlee", "zh": "卡斯特莱"}},
        "CITY::gn::2794730": {"display_name": {"en": "Kapellen", "zh": "卡佩伦"}},
        "CITY::gn::2794788": {"display_name": {"en": "Kalmthout", "zh": "卡尔姆特豪特"}},
        "CITY::gn::2794860": {"display_name": {"en": "Jumet", "zh": "朱梅"}},
        "CITY::gn::2794914": {"display_name": {"en": "Jette", "zh": "热特"}},
        "CITY::gn::2794981": {"display_name": {"en": "Jambes", "zh": "雅姆布"}},
        "CITY::gn::2795009": {"display_name": {"en": "Izegem", "zh": "伊泽海姆"}},
        "CITY::gn::2795011": {"display_name": {"en": "Ixelles", "zh": "伊克塞尔"}},
        "CITY::gn::2795100": {"display_name": {"en": "Ypern", "zh": "伊珀恩"}},
        "CITY::gn::2795113": {"display_name": {"en": "Hoei", "zh": "胡伊"}},
        "CITY::gn::2795261": {"display_name": {"en": "Houthalen", "zh": "豪塔伦"}},
        "CITY::gn::2795398": {"display_name": {"en": "Hoogstraten", "zh": "霍赫斯特拉滕"}},
        "CITY::gn::2795730": {"display_name": {"en": "Hoboken", "zh": "霍博肯"}},
        "CITY::gn::2795783": {"display_name": {"en": "Heverlee", "zh": "海弗尔利"}},
        "CITY::gn::2795795": {"display_name": {"en": "Heusy", "zh": "赫西"}},
        "CITY::gn::2795800": {"display_name": {"en": "Heusden", "zh": "海斯登"}},
        "CITY::gn::2795908": {"display_name": {"en": "Herzele", "zh": "赫尔泽勒"}},
        "CITY::gn::2795912": {"display_name": {"en": "Herve", "zh": "埃尔弗"}},
        "CITY::gn::2795930": {"display_name": {"en": "Herstal", "zh": "赫尔斯塔尔"}},
        "CITY::gn::2796009": {"display_name": {"en": "Herentals", "zh": "赫伦塔尔斯"}},
        "CITY::gn::2796012": {"display_name": {"en": "Herent", "zh": "赫伦特"}},
        "CITY::gn::2796132": {"display_name": {"en": "Helchteren", "zh": "赫尔赫特伦"}},
        "CITY::gn::2796153": {"display_name": {"en": "Heist-op-den-Berg", "zh": "海斯特奥普登贝尔赫"}},
        "CITY::gn::2796542": {"display_name": {"en": "Harelbeke", "zh": "哈勒贝克"}},
        "CITY::gn::2796637": {"display_name": {"en": "Hamme", "zh": "哈默"}},
        "CITY::gn::2796696": {"display_name": {"en": "Halle", "zh": "哈勒"}},
        "CITY::gn::2796833": {"display_name": {"en": "Haaltert", "zh": "哈尔特尔特"}},
        "CITY::gn::2797096": {"display_name": {"en": "Grivegnee", "zh": "格里弗涅"}},
        "CITY::gn::2797114": {"display_name": {"en": "Grimbergen", "zh": "格里姆贝亨"}},
        "CITY::gn::2797532": {"display_name": {"en": "Gilly", "zh": "吉利"}},
        "CITY::gn::2797638": {"display_name": {"en": "Geraardsbergen", "zh": "赫拉尔兹贝亨"}},
        "CITY::gn::2797652": {"display_name": {"en": "Gentbrugge", "zh": "根特布鲁赫"}},
        "CITY::gn::2797670": {"display_name": {"en": "Genk", "zh": "亨克"}},
        "CITY::gn::2797713": {"display_name": {"en": "Gembloux", "zh": "热姆布卢"}},
        "CITY::gn::2797779": {"display_name": {"en": "Geel", "zh": "海尔"}},
        "CITY::gn::2797844": {"display_name": {"en": "Ganshoren", "zh": "甘肖伦"}},
        "CITY::gn::2798023": {"display_name": {"en": "Frameries", "zh": "弗拉梅里"}},
        "CITY::gn::2798139": {"display_name": {"en": "Forest", "zh": "福雷"}},
        "CITY::gn::2798297": {"display_name": {"en": "Fleurus", "zh": "弗勒吕斯"}},
        "CITY::gn::2798301": {"display_name": {"en": "Fleron", "zh": "弗莱龙"}},
        "CITY::gn::2798307": {"display_name": {"en": "Flemalle-Haute", "zh": "上弗莱马勒"}},
        "CITY::gn::2798551": {"display_name": {"en": "Evergem", "zh": "埃弗海姆"}},
        "CITY::gn::2798554": {"display_name": {"en": "Evere", "zh": "埃韦尔"}},
        "CITY::gn::2798573": {"display_name": {"en": "Eupen", "zh": "欧本"}},
        "CITY::gn::2798578": {"display_name": {"en": "Etterbeek", "zh": "埃特贝克"}},
        "CITY::gn::2798873": {"display_name": {"en": "Ekeren", "zh": "埃克伦"}},
        "CITY::gn::2798987": {"display_name": {"en": "Eeklo", "zh": "埃克洛"}},
        "CITY::gn::2799007": {"display_name": {"en": "Edegem", "zh": "埃德海姆"}},
        "CITY::gn::2799090": {"display_name": {"en": "Duffel", "zh": "达菲尔"}},
        "CITY::gn::2799226": {"display_name": {"en": "Dour", "zh": "杜尔"}},
        "CITY::gn::2799365": {"display_name": {"en": "Dilbeek", "zh": "迪尔贝克"}},
        "CITY::gn::2799369": {"display_name": {"en": "Diksmuide", "zh": "迪克斯迈德"}},
        "CITY::gn::2799397": {"display_name": {"en": "Diest", "zh": "迪斯特"}},
        "CITY::gn::2799412": {"display_name": {"en": "Diepenbeek", "zh": "迪彭贝克"}},
        "CITY::gn::2799478": {"display_name": {"en": "Deurne", "zh": "德尔讷"}},
        "CITY::gn::2799496": {"display_name": {"en": "Destelbergen", "zh": "德斯特尔贝亨"}},
        "CITY::gn::2799645": {"display_name": {"en": "Dendermünde", "zh": "登德明德"}},
        "CITY::gn::2799647": {"display_name": {"en": "Denderleeuw", "zh": "登德尔勒乌"}},
        "CITY::gn::2799746": {"display_name": {"en": "Deinze", "zh": "丹泽"}},
        "CITY::gn::2800063": {"display_name": {"en": "Courcelles", "zh": "库塞勒"}},
        "CITY::gn::2800220": {"display_name": {"en": "Colfontaine", "zh": "科尔丰丹"}},
        "CITY::gn::2800438": {"display_name": {"en": "Chaudfontaine", "zh": "肖德方丹"}},
        "CITY::gn::2800445": {"display_name": {"en": "Chatelineau", "zh": "沙泰利诺"}},
        "CITY::gn::2800448": {"display_name": {"en": "Chatelet", "zh": "沙特莱"}},
        "CITY::gn::2801117": {"display_name": {"en": "Brasschaat", "zh": "布拉斯哈特"}},
        "CITY::gn::2801150": {"display_name": {"en": "Braine-le-Comte", "zh": "布赖讷勒孔特"}},
        "CITY::gn::2801154": {"display_name": {"en": "Braine-l'Alleud", "zh": "布赖讷拉勒"}},
        "CITY::gn::2801226": {"display_name": {"en": "Boussu", "zh": "布苏"}},
        "CITY::gn::2801447": {"display_name": {"en": "Bornem", "zh": "博尔内姆"}},
        "CITY::gn::2801471": {"display_name": {"en": "Borgerhout", "zh": "博赫豪特"}},
        "CITY::gn::2801494": {"display_name": {"en": "Boom", "zh": "博姆"}},
        "CITY::gn::2801824": {"display_name": {"en": "Blauwput", "zh": "布劳普特"}},
        "CITY::gn::2801858": {"display_name": {"en": "Blankenberge", "zh": "布兰肯贝赫"}},
        "CITY::gn::2801922": {"display_name": {"en": "Binche", "zh": "宾什"}},
        "CITY::gn::2801924": {"display_name": {"en": "Bilzen", "zh": "比尔岑"}},
        "CITY::gn::2802031": {"display_name": {"en": "Beveren", "zh": "贝弗伦"}},
        "CITY::gn::2802039": {"display_name": {"en": "Bevere", "zh": "贝弗勒"}},
        "CITY::gn::2802170": {"display_name": {"en": "Beringen", "zh": "贝林根"}},
        "CITY::gn::2802247": {"display_name": {"en": "Berchem-Sainte-Agathe", "zh": "圣阿加特-贝尔赫姆"}},
        "CITY::gn::2802249": {"display_name": {"en": "Berchem", "zh": "贝尔赫姆"}},
        "CITY::gn::2802433": {"display_name": {"en": "Beersel", "zh": "贝尔瑟尔"}},
        "CITY::gn::2802435": {"display_name": {"en": "Beerse", "zh": "贝尔瑟"}},
        "CITY::gn::2802743": {"display_name": {"en": "Balen", "zh": "巴伦"}},
        "CITY::gn::2802960": {"display_name": {"en": "Auderghem", "zh": "奥德尔海姆"}},
        "CITY::gn::2803010": {"display_name": {"en": "Aat", "zh": "阿特"}},
        "CITY::gn::2803030": {"display_name": {"en": "Assebroek", "zh": "阿瑟布鲁克"}},
        "CITY::gn::2803033": {"display_name": {"en": "Asse", "zh": "阿瑟"}},
        "CITY::gn::2803160": {"display_name": {"en": "Ans", "zh": "安斯"}},
        "CITY::gn::2803201": {"display_name": {"en": "Anderlecht", "zh": "安德莱赫特"}},
        "CITY::gn::2803204": {"display_name": {"en": "Andenne", "zh": "安登"}},
        "CITY::gn::2803429": {"display_name": {"en": "Aarschot", "zh": "阿尔斯霍特"}},
        "CITY::gn::2803443": {"display_name": {"en": "Aalter", "zh": "阿尔特尔"}},
        "CITY::gn::2803448": {"display_name": {"en": "Aalst", "zh": "阿尔斯特"}},
        "CITY::gn::2967421": {"display_name": {"en": "Wattrelos", "zh": "瓦特勒洛"}},
        "CITY::gn::2967438": {"display_name": {"en": "Wasquehal", "zh": "瓦斯克哈尔"}},
        "CITY::gn::2967856": {"display_name": {"en": "Vitry-le-Francois", "zh": "维特里勒弗朗索瓦"}},
        "CITY::gn::2968368": {"display_name": {"en": "Villers-les-Nancy", "zh": "维莱莱南锡"}},
        "CITY::gn::2969562": {"display_name": {"en": "Vesoul", "zh": "维苏尔"}},
        "CITY::gn::2969958": {"display_name": {"en": "Verden an der Maas", "zh": "马斯河畔韦尔登"}},
        "CITY::gn::2970797": {"display_name": {"en": "Vandoeuvre-les-Nancy", "zh": "旺德夫尔莱南锡"}},
        "CITY::gn::2971041": {"display_name": {"en": "Schwanenthal", "zh": "施瓦嫩塔尔"}},
        "CITY::gn::2972284": {"display_name": {"en": "Tourcoing", "zh": "图尔宽"}},
        "CITY::gn::2972350": {"display_name": {"en": "Tull", "zh": "图尔"}},
        "CITY::gn::2973146": {"display_name": {"en": "Tergnier", "zh": "泰尔尼耶"}},
        "CITY::gn::2974494": {"display_name": {"en": "Sin-le-Noble", "zh": "锡南勒诺布勒"}},
        "CITY::gn::2975349": {"display_name": {"en": "Sedan", "zh": "色当"}},
        "CITY::gn::2977295": {"display_name": {"en": "Saint-Quentin", "zh": "圣康坦"}},
        "CITY::gn::2977388": {"display_name": {"en": "Saint-Pol-sur-Mer", "zh": "滨海圣波勒"}},
        "CITY::gn::2977845": {"display_name": {"en": "Sint-Omaars", "zh": "圣奥马尔斯"}},
        "CITY::gn::2980816": {"display_name": {"en": "Saint-Dizier", "zh": "圣迪济耶"}},
        "CITY::gn::2980827": {"display_name": {"en": "Saint-Die-des-Vosges", "zh": "孚日圣迪耶"}},
        "CITY::gn::2981839": {"display_name": {"en": "Saint-Amand-les-Eaux", "zh": "圣阿芒莱索"}},
        "CITY::gn::2982681": {"display_name": {"en": "Roubaix", "zh": "鲁贝"}},
        "CITY::gn::2982944": {"display_name": {"en": "Ronchin", "zh": "龙尚"}},
        "CITY::gn::2986302": {"display_name": {"en": "Pontarlier", "zh": "蓬塔利耶"}},
        "CITY::gn::2986306": {"display_name": {"en": "Pont-a-Mousson", "zh": "蓬塔穆松"}},
        "CITY::gn::2988936": {"display_name": {"en": "Outreau", "zh": "乌特罗"}},
        "CITY::gn::2992938": {"display_name": {"en": "Mömpelgard", "zh": "蒙佩尔加德"}},
        "CITY::gn::2993207": {"display_name": {"en": "Mons-en-Baroeul", "zh": "蒙桑巴勒"}},
        "CITY::gn::2995150": {"display_name": {"en": "Maubeuge", "zh": "莫伯日"}},
        "CITY::gn::2995908": {"display_name": {"en": "Marcq-en-Baroeul", "zh": "马克昂巴勒尔"}},
        "CITY::gn::2997110": {"display_name": {"en": "Luneville", "zh": "吕内维尔"}},
        "CITY::gn::2997620": {"display_name": {"en": "Loos", "zh": "洛斯"}},
        "CITY::gn::2997803": {"display_name": {"en": "Lomme", "zh": "洛姆"}},
        "CITY::gn::2998431": {"display_name": {"en": "Lievin", "zh": "列万"}},
        "CITY::gn::3003093": {"display_name": {"en": "Lens", "zh": "朗斯"}},
        "CITY::gn::3005417": {"display_name": {"en": "Laxou", "zh": "拉克苏"}},
        "CITY::gn::3007477": {"display_name": {"en": "Laon", "zh": "拉昂"}},
        "CITY::gn::3008218": {"display_name": {"en": "Lambersart", "zh": "兰贝萨尔"}},
        "CITY::gn::3008379": {"display_name": {"en": "La Madeleine", "zh": "拉马德莱娜"}},
        "CITY::gn::3013525": {"display_name": {"en": "Henin-Beaumont", "zh": "埃南-博蒙"}},
        "CITY::gn::3013549": {"display_name": {"en": "Hem", "zh": "埃姆"}},
        "CITY::gn::3013619": {"display_name": {"en": "Hazebrouck", "zh": "阿泽布鲁克"}},
        "CITY::gn::3013681": {"display_name": {"en": "Hautmont", "zh": "欧蒙"}},
        "CITY::gn::3013862": {"display_name": {"en": "Haubourdin", "zh": "奥布尔丹"}},
        "CITY::gn::3014034": {"display_name": {"en": "Halluin", "zh": "哈吕安"}},
        "CITY::gn::3015160": {"display_name": {"en": "Grande-Synthe", "zh": "大桑特"}},
        "CITY::gn::3019153": {"display_name": {"en": "Faches-Thumesnil", "zh": "法什-蒂梅尼勒"}},
        "CITY::gn::3020035": {"display_name": {"en": "Spinneln", "zh": "施平嫩"}},
        "CITY::gn::3020686": {"display_name": {"en": "Dünkirchen", "zh": "敦基兴"}},
        "CITY::gn::3021000": {"display_name": {"en": "Dowaai", "zh": "多瓦伊"}},
        "CITY::gn::3021605": {"display_name": {"en": "Denain", "zh": "德南"}},
        "CITY::gn::3022376": {"display_name": {"en": "Croix", "zh": "克鲁瓦"}},
        "CITY::gn::3023356": {"display_name": {"en": "Coudekerque-Branche", "zh": "古德凯尔克-布朗什"}},
        "CITY::gn::3025892": {"display_name": {"en": "Chaumont", "zh": "肖蒙"}},
        "CITY::gn::3026613": {"display_name": {"en": "Charleville-Mezieres", "zh": "沙勒维尔-梅济耶尔"}},
        "CITY::gn::3027487": {"display_name": {"en": "Chalons-en-Champagne", "zh": "香槟沙隆"}},
        "CITY::gn::3028486": {"display_name": {"en": "Carvin", "zh": "卡尔万"}},
        "CITY::gn::3029030": {"display_name": {"en": "Kamerich", "zh": "卡默里希"}},
        "CITY::gn::3029825": {"display_name": {"en": "Bruay-la-Buissiere", "zh": "布吕埃拉比西耶尔"}},
        "CITY::gn::3031133": {"display_name": {"en": "Bonen", "zh": "博嫩"}},
        "CITY::gn::3033002": {"display_name": {"en": "Betun", "zh": "贝蒂讷"}},
        "CITY::gn::3033415": {"display_name": {"en": "Berck", "zh": "贝尔克"}},
        "CITY::gn::3033416": {"display_name": {"en": "Berck-Plage", "zh": "贝尔克海滩"}},
        "CITY::gn::3034911": {"display_name": {"en": "Herzogenbar", "zh": "黑尔措根巴尔"}},
        "CITY::gn::3035667": {"display_name": {"en": "Avion", "zh": "阿维翁"}},
        "CITY::gn::3036240": {"display_name": {"en": "Audincourt", "zh": "欧丹库尔"}},
        "CITY::gn::3036903": {"display_name": {"en": "Armentieres", "zh": "阿尔芒蒂耶尔"}},
        "CITY::gn::3038789": {"display_name": {"en": "Abbeville", "zh": "阿布维尔"}},
        "CITY::gn::3080985": {"display_name": {"en": "Zabrze", "zh": "扎布热"}},
        "CITY::gn::3081318": {"display_name": {"en": "Wrzeszcz", "zh": "Wrzeszcz"}},
        "CITY::gn::3083271": {"display_name": {"en": "Thorn", "zh": "托恩"}},
        "CITY::gn::3085128": {"display_name": {"en": "Sosnowitz", "zh": "索斯诺维茨"}},
        "CITY::gn::3089823": {"display_name": {"en": "Osowa", "zh": "Osowa"}},
        "CITY::gn::3098171": {"display_name": {"en": "Grzegorzki", "zh": "Grzegorzki"}},
        "CITY::gn::3100946": {"display_name": {"en": "Tschenstochau", "zh": "琴斯托霍瓦"}},
        "CITY::gn::3103402": {"display_name": {"en": "Bielitz", "zh": "比利茨"}},
        "CITY::gn::3351500": {"display_name": {"en": "Caala", "zh": "卡阿拉"}},
        "CITY::gn::3354021": {"display_name": {"en": "Oshakati", "zh": "奥沙卡蒂"}},
        "CITY::gn::423549": {"display_name": {"en": "Rumonge", "zh": "鲁蒙盖"}},
        "CITY::gn::430021": {"display_name": {"en": "Cibitoke", "zh": "锡比托克"}},
        "CITY::gn::453754": {"display_name": {"en": "Wolmar", "zh": "沃尔马尔"}},
        "CITY::gn::457954": {"display_name": {"en": "Libau", "zh": "利包"}},
        "CITY::gn::459201": {"display_name": {"en": "Jurmala", "zh": "尤尔马拉"}},
        "CITY::gn::459283": {"display_name": {"en": "Jakobstadt", "zh": "雅各布施塔特"}},
        "CITY::gn::460570": {"display_name": {"en": "Cesis", "zh": "采西斯"}},
        "CITY::gn::584923": {"display_name": {"en": "Sumqayit", "zh": "苏姆盖特"}},
        "CITY::gn::585514": {"display_name": {"en": "Mingachevir", "zh": "明盖恰乌尔"}},
        "CITY::gn::585915": {"display_name": {"en": "Khirdalan", "zh": "Khirdalan"}},
        "CITY::gn::589947": {"display_name": {"en": "Nomme", "zh": "诺梅"}},
        "CITY::gn::590447": {"display_name": {"en": "Maardu", "zh": "马尔杜"}},
        "CITY::gn::593672": {"display_name": {"en": "Utena", "zh": "乌田纳"}},
        "CITY::gn::593926": {"display_name": {"en": "Telsiai", "zh": "特尔希艾"}},
        "CITY::gn::593959": {"display_name": {"en": "Taurage", "zh": "陶拉盖"}},
        "CITY::gn::597231": {"display_name": {"en": "Marijampole", "zh": "马里扬波莱"}},
        "CITY::gn::598272": {"display_name": {"en": "Kedainiai", "zh": "凯代尼艾"}},
        "CITY::gn::598818": {"display_name": {"en": "Jonava", "zh": "约纳瓦"}},
        "CITY::gn::601084": {"display_name": {"en": "Alytus", "zh": "阿利图斯"}},
        "CITY::gn::610824": {"display_name": {"en": "Zugdidi", "zh": "祖格迪迪"}},
        "CITY::gn::611694": {"display_name": {"en": "Telavi", "zh": "泰拉维"}},
        "CITY::gn::613988": {"display_name": {"en": "Khashuri", "zh": "哈舒里"}},
        "CITY::gn::614455": {"display_name": {"en": "Gori", "zh": "哥里"}},
        "CITY::gn::616062": {"display_name": {"en": "Vagharshapat", "zh": "瓦加尔沙帕特"}},
        "CITY::gn::616629": {"display_name": {"en": "Hrazdan", "zh": "赫拉兹丹"}},
        "CITY::gn::617026": {"display_name": {"en": "Abovyan", "zh": "阿博维扬"}},
        "CITY::gn::618800": {"display_name": {"en": "Horad Zhodzina", "zh": "若季诺"}},
        "CITY::gn::618806": {"display_name": {"en": "Zhlobin", "zh": "日洛宾"}},
        "CITY::gn::621074": {"display_name": {"en": "Svetlogorsk", "zh": "斯韦特洛戈尔斯克"}},
        "CITY::gn::621741": {"display_name": {"en": "Slutsk", "zh": "斯卢茨克"}},
        "CITY::gn::622428": {"display_name": {"en": "Soligorsk", "zh": "索利戈尔斯克"}},
        "CITY::gn::622794": {"display_name": {"en": "Retschiza", "zh": "雷奇察"}},
        "CITY::gn::624784": {"display_name": {"en": "Novopolotsk", "zh": "新波洛茨克"}},
        "CITY::gn::627145": {"display_name": {"en": "Kobryn", "zh": "科布林"}},
        "CITY::gn::6543862": {"display_name": {"en": "Villeneuve-d'Ascq", "zh": "阿斯克新城"}},
        "CITY::gn::6545326": {"display_name": {"en": "Ursynow", "zh": "Ursynow"}},
        "CITY::gn::6545347": {"display_name": {"en": "Praga Polnoc", "zh": "Praga Polnoc"}},
        "CITY::gn::6545348": {"display_name": {"en": "Praga Poludnie", "zh": "Praga Poludnie"}},
        "CITY::gn::6722148": {"display_name": {"en": "Saltivka", "zh": "Saltivka"}},
        "CITY::gn::6723020": {"display_name": {"en": "Zhuravlivka", "zh": "Zhuravlivka"}},
        "CITY::gn::6723024": {"display_name": {"en": "Pivnichna Saltivka", "zh": "Pivnichna Saltivka"}},
        "CITY::gn::687432": {"display_name": {"en": "Zdolbuniv", "zh": "Zdolbuniv"}},
        "CITY::gn::688758": {"display_name": {"en": "Vyhurivshchyna-Troieshchyna", "zh": "Vyhurivshchyna-Troieshchyna"}},
        "CITY::gn::691605": {"display_name": {"en": "Terny", "zh": "Terny"}},
        "CITY::gn::692909": {"display_name": {"en": "Stara Darnytsya", "zh": "Stara Darnytsya"}},
        "CITY::gn::693805": {"display_name": {"en": "Gotenburg", "zh": "哥滕堡"}},
        "CITY::gn::694423": {"display_name": {"en": "Theoderichshafen", "zh": "狄奥多里希港"}},
        "CITY::gn::697488": {"display_name": {"en": "Pisochyn", "zh": "Pisochyn"}},
        "CITY::gn::698709": {"display_name": {"en": "Ihren", "zh": "Ihren"}},
        "CITY::gn::699871": {"display_name": {"en": "Nova Darnytsya", "zh": "Nova Darnytsya"}},
        "CITY::gn::700022": {"display_name": {"en": "Nyzhnyodniprovsk", "zh": "Nyzhnyodniprovsk"}},
        "CITY::gn::704885": {"display_name": {"en": "Korostyshiv", "zh": "Korostyshiv"}},
        "CITY::gn::706369": {"display_name": {"en": "Khmelnytskyi", "zh": "Khmelnytskyi"}},
        "CITY::gn::707155": {"display_name": {"en": "Kalynivka", "zh": "Kalynivka"}},
        "CITY::gn::711562": {"display_name": {"en": "Bortnychi", "zh": "Bortnychi"}},
        "CITY::gn::712631": {"display_name": {"en": "Bilychi", "zh": "Bilychi"}},
        "CITY::gn::753142": {"display_name": {"en": "Zoliborz", "zh": "Zoliborz"}},
        "CITY::gn::755330": {"display_name": {"en": "Wola", "zh": "Wola"}},
        "CITY::gn::755475": {"display_name": {"en": "Wlochy", "zh": "Wlochy"}},
        "CITY::gn::756092": {"display_name": {"en": "Wawer", "zh": "Wawer"}},
        "CITY::gn::756320": {"display_name": {"en": "Ursus", "zh": "Ursus"}},
        "CITY::gn::757065": {"display_name": {"en": "Targowek", "zh": "Targowek"}},
        "CITY::gn::758470": {"display_name": {"en": "Srodmiescie", "zh": "Srodmiescie"}},
        "CITY::gn::760503": {"display_name": {"en": "Rembertow", "zh": "Rembertow"}},
        "CITY::gn::760778": {"display_name": {"en": "Radom", "zh": "拉多姆"}},
        "CITY::gn::763442": {"display_name": {"en": "Ochota", "zh": "Ochota"}},
        "CITY::gn::764484": {"display_name": {"en": "Mokotow", "zh": "Mokotow"}},
        "CITY::gn::7670934": {"display_name": {"en": "Malatia-Sebastia", "zh": "Malatia-Sebastia"}},
        "CITY::gn::7670941": {"display_name": {"en": "Kentron", "zh": "Kentron"}},
        "CITY::gn::769893": {"display_name": {"en": "Kabaty", "zh": "Kabaty"}},
        "CITY::gn::775984": {"display_name": {"en": "Bienczyce", "zh": "Bienczyce"}},
        "CITY::gn::776029": {"display_name": {"en": "Bielany", "zh": "Bielany"}},
        "CITY::gn::776103": {"display_name": {"en": "Bialoleka", "zh": "Bialoleka"}},
        "CITY::gn::776251": {"display_name": {"en": "Bemowo", "zh": "Bemowo"}},
        "CITY::gn::7911405": {"display_name": {"en": "Isingiro", "zh": "伊辛吉罗"}},
        "CITY::gn::7911406": {"display_name": {"en": "Manafwa", "zh": "马纳夫瓦"}},
        "CITY::gn::8425958": {"display_name": {"en": "Gajowice", "zh": "Gajowice"}},
        "CITY::gn::8425959": {"display_name": {"en": "Gadow-Popowice Poludniowe", "zh": "Gadow-Popowice Poludniowe"}},
        "CITY::gn::8425966": {"display_name": {"en": "Pilczyce-Kozanow-Popowice Polnocne", "zh": "Pilczyce-Kozanow-Popowice Polnocne"}},
        "CITY::gn::8425969": {"display_name": {"en": "Gaj", "zh": "Gaj"}},
        "CITY::gn::8425970": {"display_name": {"en": "Huby", "zh": "Huby"}},
        "CITY::gn::8425972": {"display_name": {"en": "Krzyki-Partynice", "zh": "Krzyki-Partynice"}},
        "CITY::gn::8425974": {"display_name": {"en": "Osiedle Powstancow Slaskich", "zh": "Osiedle Powstancow Slaskich"}},
        "CITY::gn::8425975": {"display_name": {"en": "Przedmiescie Olawskie", "zh": "Przedmiescie Olawskie"}},
        "CITY::gn::8425978": {"display_name": {"en": "Karlowice-Rozanka", "zh": "Karlowice-Rozanka"}},
        "CITY::gn::8425982": {"display_name": {"en": "Psie Pole Zawidawie", "zh": "Psie Pole Zawidawie"}},
        "CITY::gn::8425986": {"display_name": {"en": "Szczepin", "zh": "Szczepin"}},
        "CITY::gn::8425987": {"display_name": {"en": "Biskupin-Sepolno-Dabie-Bartoszowice", "zh": "Biskupin-Sepolno-Dabie-Bartoszowice"}},
        "CITY::gn::8425988": {"display_name": {"en": "Nadodrze", "zh": "Nadodrze"}},
        "CITY::gn::8425989": {"display_name": {"en": "Olbin", "zh": "Olbin"}},
        "CITY::gn::8426032": {"display_name": {"en": "Chelm", "zh": "Chelm"}},
        "CITY::gn::8426039": {"display_name": {"en": "Piecki-Migowo", "zh": "Piecki-Migowo"}},
        "CITY::gn::8426041": {"display_name": {"en": "Przymorze Wielkie", "zh": "Przymorze Wielkie"}},
        "CITY::gn::8426045": {"display_name": {"en": "Srodmiescie", "zh": "Srodmiescie"}},
        "CITY::gn::8426046": {"display_name": {"en": "Ujescisko-Lostowice", "zh": "Ujescisko-Lostowice"}},
        "CITY::gn::8426048": {"display_name": {"en": "Wrzeszcz Dolny", "zh": "Wrzeszcz Dolny"}},
        "CITY::gn::8426050": {"display_name": {"en": "Wrzeszcz Gorny", "zh": "Wrzeszcz Gorny"}},
        "CITY::gn::8426082": {"display_name": {"en": "Drzetowo-Grabowo", "zh": "Drzetowo-Grabowo"}},
        "CITY::gn::8426094": {"display_name": {"en": "Swierczewo", "zh": "Swierczewo"}},
        "CITY::gn::8461573": {"display_name": {"en": "Mwene", "zh": "姆韦内"}},
        "CITY::gn::8519916": {"display_name": {"en": "Obolon", "zh": "Obolon"}},
        "CITY::gn::8521334": {"display_name": {"en": "Nkayi", "zh": "恩卡伊"}},
        "CITY::gn::866152": {"display_name": {"en": "Erebuni", "zh": "Erebuni"}},
        "CITY::gn::866153": {"display_name": {"en": "Nor Nork", "zh": "Nor Nork"}},
        "CITY::gn::886990": {"display_name": {"en": "Marondera", "zh": "马龙德拉"}},
        "CITY::gn::895061": {"display_name": {"en": "Bindura", "zh": "宾杜拉"}},
        "CITY::gn::924102": {"display_name": {"en": "Rumphi", "zh": "伦菲"}},
        "CITY::gn::928534": {"display_name": {"en": "Kasungu", "zh": "卡松古"}},
        "CITY::gn::931865": {"display_name": {"en": "Balaka", "zh": "巴拉卡"}},
        "CITY::ne::1159113727": {"display_name": {"en": "Kumi Town", "zh": "库米"}},
        "CITY::ne::1159113745": {"display_name": {"en": "Kaberamaido", "zh": "卡贝拉马伊多"}},
        "CITY::ne::1159113777": {"display_name": {"en": "Iganga", "zh": "伊加加"}},
        "CITY::ne::1159113795": {"display_name": {"en": "Kamuli", "zh": "卡穆利"}},
        "CITY::ne::1159113815": {"display_name": {"en": "Pallisa", "zh": "帕利萨"}},
        "CITY::ne::1159113945": {"display_name": {"en": "Masindi", "zh": "马辛迪"}},
        "CITY::ne::1159113959": {"display_name": {"en": "Fort Portal", "zh": "波特爾堡"}},
        "CITY::ne::1159113985": {"display_name": {"en": "Kibaale", "zh": "基巴莱"}},
        "CITY::ne::1159114003": {"display_name": {"en": "Sironko", "zh": "錫龍科"}},
        "CITY::ne::1159114009": {"display_name": {"en": "Busia", "zh": "布西亚"}},
        "CITY::ne::1159114039": {"display_name": {"en": "Katakwi", "zh": "卡塔奎"}},
        "CITY::ne::1159114181": {"display_name": {"en": "Ntungamo", "zh": "恩通加莫"}},
        "CITY::ne::1159114209": {"display_name": {"en": "Kisoro", "zh": "基索罗"}},
        "CITY::ne::1159116779": {"display_name": {"en": "Omaruru", "zh": "奥马鲁鲁"}},
        "CITY::ne::1159116805": {"display_name": {"en": "Karibib", "zh": "卡里比布"}},
        "CITY::ne::1159116825": {"display_name": {"en": "Otavi", "zh": "奥塔维"}},
        "CITY::ne::1159116843": {"display_name": {"en": "Gobabis", "zh": "戈巴比斯"}},
        "CITY::ne::1159116863": {"display_name": {"en": "Wete", "zh": "韋提"}},
        "CITY::ne::1159116883": {"display_name": {"en": "Kibaha", "zh": "基巴哈"}},
        "CITY::ne::1159116901": {"display_name": {"en": "Mkokotoni", "zh": "姆科科托尼"}},
        "CITY::ne::1159118229": {"display_name": {"en": "Buluko", "zh": "布鲁科"}},
        "CITY::ne::1159118269": {"display_name": {"en": "Machinga", "zh": "马钦加"}},
        "CITY::ne::1159118337": {"display_name": {"en": "Chiradzulu", "zh": "奇拉祖卢"}},
        "CITY::ne::1159118357": {"display_name": {"en": "Nsanje", "zh": "恩桑杰"}},
        "CITY::ne::1159118375": {"display_name": {"en": "Mwanza", "zh": "姆万扎"}},
        "CITY::ne::1159118389": {"display_name": {"en": "Mulanje", "zh": "姆兰杰"}},
        "CITY::ne::1159119035": {"display_name": {"en": "Ebebiyín", "zh": "埃贝比因"}},
        "CITY::ne::1159119065": {"display_name": {"en": "Tchibanga", "zh": "奇班加"}},
        "CITY::ne::1159119097": {"display_name": {"en": "Madingou", "zh": "馬丁古"}},
        "CITY::ne::1159119899": {"display_name": {"en": "Buea", "zh": "布埃亚"}},
        "CITY::ne::1159120321": {"display_name": {"en": "Bergen", "zh": "贝亨"}},
        "CITY::ne::1159120339": {"display_name": {"en": "Hasselt", "zh": "哈瑟尔特"}},
        "CITY::ne::1159121119": {"display_name": {"en": "Arel", "zh": "阿雷尔"}},
        "CITY::ne::1159121233": {"display_name": {"en": "Cankuzo", "zh": "尚库佐"}},
        "CITY::ne::1159121251": {"display_name": {"en": "Karuzi", "zh": "卡鲁齐"}},
        "CITY::ne::1159121345": {"display_name": {"en": "Ngozi", "zh": "恩戈齊"}},
        "CITY::ne::1159122433": {"display_name": {"en": "Laï", "zh": "拉伊"}},
        "CITY::ne::1159122685": {"display_name": {"en": "Gustavstadt", "zh": "古斯塔夫城"}},
        "CITY::ne::1159126699": {"display_name": {"en": "Nikolajew", "zh": "尼古拉耶夫"}},
        "CITY::ne::1159126717": {"display_name": {"en": "Tschernigow", "zh": "切尔尼戈夫"}},
        "CITY::ne::1159126729": {"display_name": {"en": "Proskurow", "zh": "普罗斯库罗夫"}},
        "CITY::ne::1159126797": {"display_name": {"en": "Browary", "zh": "布罗瓦雷"}},
        "CITY::ne::1159126851": {"display_name": {"en": "Kriwoi Rog", "zh": "克里沃罗格"}},
        "CITY::ne::1159128255": {"display_name": {"en": "Schaulen", "zh": "绍伦"}},
        "CITY::ne::1159130525": {"display_name": {"en": "Atrecht", "zh": "阿特雷赫特"}},
        "CITY::ne::1159130531": {"display_name": {"en": "Bisanz", "zh": "比桑茨"}},
        "CITY::ne::1159130705": {"display_name": {"en": "Kutaissi", "zh": "库塔伊西"}},
        "CITY::ne::1159132155": {"display_name": {"en": "Gent", "zh": "根特"}},
        "CITY::ne::1159132163": {"display_name": {"en": "Gandscha", "zh": "甘贾"}},
        "CITY::ne::1159132305": {"display_name": {"en": "Polazk", "zh": "波洛茨克"}},
        "CITY::ne::1159132333": {"display_name": {"en": "Lüttich", "zh": "吕蒂希"}},
        "CITY::ne::1159134151": {"display_name": {"en": "Kertsch", "zh": "刻赤"}},
        "CITY::ne::1159134155": {"display_name": {"en": "Gotenburg", "zh": "哥滕堡"}},
        "CITY::ne::1159134159": {"display_name": {"en": "Cherson", "zh": "赫尔松"}},
        "CITY::ne::1159134173": {"display_name": {"en": "Rowno", "zh": "罗夫诺"}},
        "CITY::ne::1159134181": {"display_name": {"en": "Stanislau", "zh": "斯坦尼斯劳"}},
        "CITY::ne::1159134187": {"display_name": {"en": "Tarnopol", "zh": "塔尔诺波尔"}},
        "CITY::ne::1159134205": {"display_name": {"en": "Eichhornburg", "zh": "艾希霍恩堡"}},
        "CITY::ne::1159134213": {"display_name": {"en": "Winnizia", "zh": "文尼察"}},
        "CITY::ne::1159134241": {"display_name": {"en": "Lugansk", "zh": "卢甘斯克"}},
        "CITY::ne::1159134245": {"display_name": {"en": "Poltawa", "zh": "波尔塔瓦"}},
        "CITY::ne::1159134253": {"display_name": {"en": "Ost-Germania", "zh": "东日耳曼尼亚"}},
        "CITY::ne::1159134699": {"display_name": {"en": "Kawambwa", "zh": "卡萬布瓦"}},
        "CITY::ne::1159134703": {"display_name": {"en": "Nchelenge", "zh": "恩切倫戈"}},
        "CITY::ne::1159134709": {"display_name": {"en": "Chinsali", "zh": "欽薩利"}},
        "CITY::ne::1159134727": {"display_name": {"en": "Chingola", "zh": "欽戈拉"}},
        "CITY::ne::1159134731": {"display_name": {"en": "Chililabombwe", "zh": "奇利拉邦布韦"}},
        "CITY::ne::1159134749": {"display_name": {"en": "Mwinilunga", "zh": "姆維尼倫加"}},
        "CITY::ne::1159134753": {"display_name": {"en": "Kasempa", "zh": "卡森帕"}},
        "CITY::ne::1159134757": {"display_name": {"en": "Solwezi", "zh": "索卢韦齐"}},
        "CITY::ne::1159134775": {"display_name": {"en": "Sesheke", "zh": "塞謝凱"}},
        "CITY::ne::1159134793": {"display_name": {"en": "Mazowe", "zh": "马佐埃"}},
        "CITY::ne::1159134799": {"display_name": {"en": "Shamva", "zh": "沙姆瓦"}},
        "CITY::ne::1159134803": {"display_name": {"en": "Victoria Falls", "zh": "維多利亞瀑布（津巴布韋）"}},
        "CITY::ne::1159134807": {"display_name": {"en": "Shabani", "zh": "沙巴尼"}},
        "CITY::ne::1159134811": {"display_name": {"en": "Kwekwe", "zh": "奎奎"}},
        "CITY::ne::1159134817": {"display_name": {"en": "Plumtree", "zh": "普拉姆特里"}},
        "CITY::ne::1159134821": {"display_name": {"en": "Beitbridge", "zh": "貝特橋"}},
        "CITY::ne::1159134825": {"display_name": {"en": "Gwanda", "zh": "關達"}},
        "CITY::ne::1159134829": {"display_name": {"en": "Chiredzi", "zh": "奇雷济"}},
        "CITY::ne::1159134835": {"display_name": {"en": "Fort Victoria", "zh": "维多利亚堡"}},
        "CITY::ne::1159134841": {"display_name": {"en": "Karoi", "zh": "卡萊伊"}},
        "CITY::ne::1159134845": {"display_name": {"en": "Sinoia", "zh": "锡诺亚"}},
        "CITY::ne::1159134851": {"display_name": {"en": "Kariba", "zh": "卡里巴"}},
        "CITY::ne::1159135379": {"display_name": {"en": "Jinja", "zh": "金贾"}},
        "CITY::ne::1159135383": {"display_name": {"en": "Soroti", "zh": "索羅提"}},
        "CITY::ne::1159135399": {"display_name": {"en": "Böhmstadt", "zh": "贝姆城"}},
        "CITY::ne::1159135421": {"display_name": {"en": "Masindi Port", "zh": "马辛迪港"}},
        "CITY::ne::1159135427": {"display_name": {"en": "Mbale", "zh": "姆巴莱"}},
        "CITY::ne::1159135431": {"display_name": {"en": "Tororo", "zh": "托罗罗"}},
        "CITY::ne::1159135481": {"display_name": {"en": "Tunduma", "zh": "通杜马"}},
        "CITY::ne::1159135485": {"display_name": {"en": "Tukuyu", "zh": "图库尤"}},
        "CITY::ne::1159135489": {"display_name": {"en": "Sumbawanga", "zh": "鲁夸"}},
        "CITY::ne::1159135493": {"display_name": {"en": "Mpanda", "zh": "姆潘达"}},
        "CITY::ne::1159135499": {"display_name": {"en": "Kipili", "zh": "基皮利"}},
        "CITY::ne::1159135503": {"display_name": {"en": "Karema", "zh": "卡雷马"}},
        "CITY::ne::1159135511": {"display_name": {"en": "Nyahanga", "zh": "尼亚汉加"}},
        "CITY::ne::1159135517": {"display_name": {"en": "Kahama", "zh": "卡哈馬"}},
        "CITY::ne::1159135521": {"display_name": {"en": "Shinyanga", "zh": "欣延加"}},
        "CITY::ne::1159135525": {"display_name": {"en": "Nzega", "zh": "恩泽加"}},
        "CITY::ne::1159135529": {"display_name": {"en": "Sikonge", "zh": "锡孔盖"}},
        "CITY::ne::1159135535": {"display_name": {"en": "Biharamulo", "zh": "比哈拉穆洛"}},
        "CITY::ne::1159135539": {"display_name": {"en": "Bukoba", "zh": "布科巴"}},
        "CITY::ne::1159135543": {"display_name": {"en": "Ngara", "zh": "恩加拉"}},
        "CITY::ne::1159135553": {"display_name": {"en": "Kakonko", "zh": "卡孔科"}},
        "CITY::ne::1159135557": {"display_name": {"en": "Kasulu", "zh": "卡蘇盧"}},
        "CITY::ne::1159135561": {"display_name": {"en": "Kanyato", "zh": "卡尼亚托"}},
        "CITY::ne::1159135565": {"display_name": {"en": "Uvinza", "zh": "乌温扎"}},
        "CITY::ne::1159135575": {"display_name": {"en": "Katwe", "zh": "卡特威"}},
        "CITY::ne::1159135579": {"display_name": {"en": "Mbarara", "zh": "姆巴拉拉"}},
        "CITY::ne::1159135583": {"display_name": {"en": "Kabale", "zh": "卡巴莱"}},
        "CITY::ne::1159135589": {"display_name": {"en": "Mikumi", "zh": "米库米"}},
        "CITY::ne::1159135593": {"display_name": {"en": "Ifakara", "zh": "伊法卡拉"}},
        "CITY::ne::1159135597": {"display_name": {"en": "Kilosa", "zh": "基洛萨"}},
        "CITY::ne::1159135601": {"display_name": {"en": "Chake-Chake", "zh": "查凱查凱"}},
        "CITY::ne::1159135607": {"display_name": {"en": "Kibiti", "zh": "基比蒂"}},
        "CITY::ne::1159135611": {"display_name": {"en": "Bagamoyo", "zh": "巴加莫約"}},
        "CITY::ne::1159135615": {"display_name": {"en": "Kilindoni", "zh": "基林多尼"}},
        "CITY::ne::1159135619": {"display_name": {"en": "Mpwapwa", "zh": "姆普瓦普瓦"}},
        "CITY::ne::1159135625": {"display_name": {"en": "Njombe Mjini", "zh": "恩琼贝"}},
        "CITY::ne::1159135633": {"display_name": {"en": "Masasi", "zh": "马萨西"}},
        "CITY::ne::1159135643": {"display_name": {"en": "Tunduru", "zh": "通杜鲁"}},
        "CITY::ne::1159135647": {"display_name": {"en": "Mbamba Bay", "zh": "姆巴巴湾"}},
        "CITY::ne::1159135651": {"display_name": {"en": "Manyoni", "zh": "马尼奥尼"}},
        "CITY::ne::1159135655": {"display_name": {"en": "Itigi", "zh": "伊蒂吉"}},
        "CITY::ne::1159135661": {"display_name": {"en": "Singida", "zh": "辛吉達"}},
        "CITY::ne::1159135665": {"display_name": {"en": "Ngorongoro", "zh": "恩戈罗恩戈罗"}},
        "CITY::ne::1159135669": {"display_name": {"en": "Oldeani", "zh": "奥尔德阿尼"}},
        "CITY::ne::1159135673": {"display_name": {"en": "Mbulu", "zh": "姆布卢"}},
        "CITY::ne::1159135679": {"display_name": {"en": "Babati", "zh": "巴巴蒂"}},
        "CITY::ne::1159135683": {"display_name": {"en": "Same", "zh": "萨梅"}},
        "CITY::ne::1159135687": {"display_name": {"en": "Moshi", "zh": "莫希"}},
        "CITY::ne::1159135691": {"display_name": {"en": "Musoma", "zh": "穆索马"}},
        "CITY::ne::1159135697": {"display_name": {"en": "Korogwe", "zh": "科罗圭"}},
        "CITY::ne::1159136347": {"display_name": {"en": "Windau", "zh": "温道"}},
        "CITY::ne::1159136351": {"display_name": {"en": "Memel", "zh": "梅梅尔"}},
        "CITY::ne::1159136375": {"display_name": {"en": "Kauen", "zh": "考恩"}},
        "CITY::ne::1159136381": {"display_name": {"en": "Mitau", "zh": "米陶"}},
        "CITY::ne::1159136621": {"display_name": {"en": "Moatize", "zh": "莫阿蒂澤"}},
        "CITY::ne::1159136625": {"display_name": {"en": "Luangwa", "zh": "盧安戈瓦"}},
        "CITY::ne::1159136629": {"display_name": {"en": "Manica", "zh": "馬尼卡"}},
        "CITY::ne::1159136635": {"display_name": {"en": "Espungabera", "zh": "埃斯蓬加貝拉"}},
        "CITY::ne::1159136663": {"display_name": {"en": "Neu-Baden", "zh": "新巴登"}},
        "CITY::ne::1159136669": {"display_name": {"en": "Mocímboa da Praia", "zh": "濱海莫辛布瓦區"}},
        "CITY::ne::1159136673": {"display_name": {"en": "Marrupa", "zh": "馬魯帕"}},
        "CITY::ne::1159136677": {"display_name": {"en": "Neue Esche", "zh": "新白蜡树"}},
        "CITY::ne::1159136681": {"display_name": {"en": "Ligonha", "zh": "利戈尼亚"}},
        "CITY::ne::1159136709": {"display_name": {"en": "Macia", "zh": "馬希亞"}},
        "CITY::ne::1159136713": {"display_name": {"en": "Massangena", "zh": "马桑热纳"}},
        "CITY::ne::1159136717": {"display_name": {"en": "Mapai", "zh": "马帕伊"}},
        "CITY::ne::1159136959": {"display_name": {"en": "Dondo", "zh": "棟多"}},
        "CITY::ne::1159136963": {"display_name": {"en": "Chiramba", "zh": "希兰巴"}},
        "CITY::ne::1159136967": {"display_name": {"en": "Mocuba", "zh": "莫庫巴"}},
        "CITY::ne::1159136971": {"display_name": {"en": "Nicuadala", "zh": "尼夸达拉"}},
        "CITY::ne::1159136977": {"display_name": {"en": "Fort Johnston", "zh": "约翰斯顿堡"}},
        "CITY::ne::1159136985": {"display_name": {"en": "Maxixe", "zh": "馬希謝"}},
        "CITY::ne::1159136989": {"display_name": {"en": "Panda", "zh": "潘达"}},
        "CITY::ne::1159136995": {"display_name": {"en": "Zavala", "zh": "薩瓦拉"}},
        "CITY::ne::1159136999": {"display_name": {"en": "Vilankulo", "zh": "维兰库洛"}},
        "CITY::ne::1159139051": {"display_name": {"en": "Breslau", "zh": "布雷斯劳"}},
        "CITY::ne::1159139055": {"display_name": {"en": "Stettin", "zh": "斯德丁"}},
        "CITY::ne::1159139065": {"display_name": {"en": "Posen", "zh": "波森"}},
        "CITY::ne::1159139087": {"display_name": {"en": "Kieltz", "zh": "凯尔采"}},
        "CITY::ne::1159139101": {"display_name": {"en": "Reichshof", "zh": "赖希斯霍夫"}},
        "CITY::ne::1159139217": {"display_name": {"en": "Karasburg", "zh": "卡拉斯堡"}},
        "CITY::ne::1159139221": {"display_name": {"en": "Bethanie", "zh": "贝塔尼"}},
        "CITY::ne::1159139227": {"display_name": {"en": "Oranjemund", "zh": "奥兰治蒙德"}},
        "CITY::ne::1159139231": {"display_name": {"en": "Mariental", "zh": "马林塔尔"}},
        "CITY::ne::1159139235": {"display_name": {"en": "Rehoboth", "zh": "里霍博斯"}},
        "CITY::ne::1159139239": {"display_name": {"en": "Outjo", "zh": "奧喬"}},
        "CITY::ne::1159139245": {"display_name": {"en": "Ohopoho", "zh": "奥霍波霍"}},
        "CITY::ne::1159139249": {"display_name": {"en": "Usakos", "zh": "烏薩科斯"}},
        "CITY::ne::1159139253": {"display_name": {"en": "Okahandja", "zh": "奥卡汉贾"}},
        "CITY::ne::1159139257": {"display_name": {"en": "Otjiwarongo", "zh": "奥奇瓦龙戈"}},
        "CITY::ne::1159139263": {"display_name": {"en": "Oshikango", "zh": "奧希坎戈"}},
        "CITY::ne::1159139267": {"display_name": {"en": "Cuangar", "zh": "寬加爾"}},
        "CITY::ne::1159139271": {"display_name": {"en": "Katima Mulilo", "zh": "卡蒂马穆利洛"}},
        "CITY::ne::1159139275": {"display_name": {"en": "Mucusso", "zh": "穆库索"}},
        "CITY::ne::1159139429": {"display_name": {"en": "Mbaïki", "zh": "姆拜基"}},
        "CITY::ne::1159139433": {"display_name": {"en": "Carnot", "zh": "卡諾"}},
        "CITY::ne::1159139437": {"display_name": {"en": "Bozoum", "zh": "博祖姆"}},
        "CITY::ne::1159139443": {"display_name": {"en": "Kaga-Bandoro", "zh": "卡加班多罗"}},
        "CITY::ne::1159139573": {"display_name": {"en": "Zemio", "zh": "泽米奥"}},
        "CITY::ne::1159139577": {"display_name": {"en": "Yakossi", "zh": "亚科西"}},
        "CITY::ne::1159140335": {"display_name": {"en": "Mongo", "zh": "蒙戈"}},
        "CITY::ne::1159140341": {"display_name": {"en": "Doba", "zh": "多巴"}},
        "CITY::ne::1159140345": {"display_name": {"en": "Pala", "zh": "帕拉"}},
        "CITY::ne::1159140349": {"display_name": {"en": "Bongor", "zh": "邦戈爾"}},
        "CITY::ne::1159140353": {"display_name": {"en": "Kélo", "zh": "凯洛"}},
        "CITY::ne::1159140489": {"display_name": {"en": "Yangambi", "zh": "扬甘比"}},
        "CITY::ne::1159140493": {"display_name": {"en": "Aketi", "zh": "阿凱蒂"}},
        "CITY::ne::1159140497": {"display_name": {"en": "Mongbwalu", "zh": "蒙布瓦卢"}},
        "CITY::ne::1159140503": {"display_name": {"en": "Bafwasende", "zh": "巴富瓦森代"}},
        "CITY::ne::1159140507": {"display_name": {"en": "Bunia", "zh": "布尼亞"}},
        "CITY::ne::1159140511": {"display_name": {"en": "Wamba Territory", "zh": "万巴"}},
        "CITY::ne::1159140515": {"display_name": {"en": "Basoko", "zh": "巴索科"}},
        "CITY::ne::1159141409": {"display_name": {"en": "Moanda", "zh": "姆安达"}},
        "CITY::ne::1159141413": {"display_name": {"en": "Kimpese", "zh": "金佩塞"}},
        "CITY::ne::1159141417": {"display_name": {"en": "Kasangulu", "zh": "卡桑古卢"}},
        "CITY::ne::1159141423": {"display_name": {"en": "Nkamba", "zh": "姆班扎恩古恩古"}},
        "CITY::ne::1159141427": {"display_name": {"en": "Tshela", "zh": "特色拉"}},
        "CITY::ne::1159141433": {"display_name": {"en": "Mwenga", "zh": "姆文加"}},
        "CITY::ne::1159141439": {"display_name": {"en": "Kampene", "zh": "坎佩内"}},
        "CITY::ne::1159141443": {"display_name": {"en": "Kalima", "zh": "卡利马"}},
        "CITY::ne::1159141447": {"display_name": {"en": "Lubutu", "zh": "卢布图"}},
        "CITY::ne::1159141475": {"display_name": {"en": "Dilolo", "zh": "迪洛洛"}},
        "CITY::ne::1159141479": {"display_name": {"en": "Nyunzu", "zh": "尼温祖"}},
        "CITY::ne::1159141483": {"display_name": {"en": "Kasaji", "zh": "卡萨吉"}},
        "CITY::ne::1159141487": {"display_name": {"en": "Luanza", "zh": "卢安扎"}},
        "CITY::ne::1159141493": {"display_name": {"en": "Moba", "zh": "莫巴"}},
        "CITY::ne::1159141497": {"display_name": {"en": "Bukama", "zh": "布卡马"}},
        "CITY::ne::1159141501": {"display_name": {"en": "Kaniama", "zh": "卡尼亚马"}},
        "CITY::ne::1159141505": {"display_name": {"en": "Kipushi", "zh": "基普希"}},
        "CITY::ne::1159141511": {"display_name": {"en": "Kambove", "zh": "坎博韋"}},
        "CITY::ne::1159141515": {"display_name": {"en": "Kongolo", "zh": "孔戈洛"}},
        "CITY::ne::1159141519": {"display_name": {"en": "Kabalo", "zh": "卡巴洛"}},
        "CITY::ne::1159141523": {"display_name": {"en": "Erichsdorf", "zh": "埃里希斯多夫"}},
        "CITY::ne::1159141673": {"display_name": {"en": "Mékambo", "zh": "梅坎博"}},
        "CITY::ne::1159141677": {"display_name": {"en": "Makokou", "zh": "马科库"}},
        "CITY::ne::1159141681": {"display_name": {"en": "Mitzic", "zh": "米齐克"}},
        "CITY::ne::1159141685": {"display_name": {"en": "Bitam", "zh": "比塔姆"}},
        "CITY::ne::1159141891": {"display_name": {"en": "Lambaréné", "zh": "兰巴雷内"}},
        "CITY::ne::1159141895": {"display_name": {"en": "Bifoun", "zh": "比丰"}},
        "CITY::ne::1159141899": {"display_name": {"en": "Ndendé", "zh": "恩代恩代"}},
        "CITY::ne::1159141903": {"display_name": {"en": "Mouila", "zh": "穆伊拉"}},
        "CITY::ne::1159141909": {"display_name": {"en": "Omboué", "zh": "翁布埃"}},
        "CITY::ne::1159141913": {"display_name": {"en": "Moanda", "zh": "莫安达"}},
        "CITY::ne::1159141917": {"display_name": {"en": "Okondja", "zh": "奥孔贾"}},
        "CITY::ne::1159141921": {"display_name": {"en": "Koulamoutou", "zh": "库拉穆图"}},
        "CITY::ne::1159142047": {"display_name": {"en": "Kalen", "zh": "卡伦"}},
        "CITY::ne::1159142061": {"display_name": {"en": "Nanzig", "zh": "南齐希"}},
        "CITY::ne::1159142169": {"display_name": {"en": "Sembé", "zh": "森贝"}},
        "CITY::ne::1159142999": {"display_name": {"en": "Owando", "zh": "奥旺多"}},
        "CITY::ne::1159143005": {"display_name": {"en": "Makoua", "zh": "馬夸"}},
        "CITY::ne::1159143009": {"display_name": {"en": "Sibiti", "zh": "錫比提"}},
        "CITY::ne::1159143013": {"display_name": {"en": "Mossendjo", "zh": "莫森焦"}},
        "CITY::ne::1159143017": {"display_name": {"en": "Dolisie", "zh": "多利西"}},
        "CITY::ne::1159144005": {"display_name": {"en": "Kumba", "zh": "昆巴"}},
        "CITY::ne::1159144009": {"display_name": {"en": "Eyumodjock", "zh": "埃尤莫乔克"}},
        "CITY::ne::1159144015": {"display_name": {"en": "Limbe", "zh": "林贝"}},
        "CITY::ne::1159144019": {"display_name": {"en": "Beutlersstadt", "zh": "博伊特勒城"}},
        "CITY::ne::1159144027": {"display_name": {"en": "Sibut", "zh": "锡布"}},
        "CITY::ne::1159144033": {"display_name": {"en": "Bossangoa", "zh": "博桑戈阿"}},
        "CITY::ne::1159144037": {"display_name": {"en": "Birao", "zh": "比勞"}},
        "CITY::ne::1159144051": {"display_name": {"en": "Ouadda", "zh": "瓦达"}},
        "CITY::ne::1159144055": {"display_name": {"en": "Bangassou", "zh": "班加蘇"}},
        "CITY::ne::1159144463": {"display_name": {"en": "Bossembélé", "zh": "博森贝莱"}},
        "CITY::ne::1159144475": {"display_name": {"en": "Wum", "zh": "武姆"}},
        "CITY::ne::1159144481": {"display_name": {"en": "Kumbo", "zh": "昆博"}},
        "CITY::ne::1159144517": {"display_name": {"en": "Meiganga", "zh": "梅甘加"}},
        "CITY::ne::1159144521": {"display_name": {"en": "Ngaoundéré", "zh": "恩冈代雷"}},
        "CITY::ne::1159144525": {"display_name": {"en": "Tibati", "zh": "蒂巴蒂"}},
        "CITY::ne::1159144529": {"display_name": {"en": "Kontcha", "zh": "孔查"}},
        "CITY::ne::1159144553": {"display_name": {"en": "Brügge", "zh": "布吕格"}},
        "CITY::ne::1159144557": {"display_name": {"en": "Namen", "zh": "纳门"}},
        "CITY::ne::1159144561": {"display_name": {"en": "Karolingen", "zh": "卡罗林根"}},
        "CITY::ne::1159144685": {"display_name": {"en": "Lucapa", "zh": "卢卡帕"}},
        "CITY::ne::1159144687": {"display_name": {"en": "Capenda-Camulemba", "zh": "卡彭達-卡穆倫巴"}},
        "CITY::ne::1159144689": {"display_name": {"en": "Saurimo", "zh": "绍里莫"}},
        "CITY::ne::1159144691": {"display_name": {"en": "Muconda", "zh": "穆孔達"}},
        "CITY::ne::1159144693": {"display_name": {"en": "Cacolo", "zh": "卡科洛"}},
        "CITY::ne::1159144697": {"display_name": {"en": "Caxito", "zh": "卡西托"}},
        "CITY::ne::1159144699": {"display_name": {"en": "Ambaca", "zh": "安巴卡"}},
        "CITY::ne::1159144701": {"display_name": {"en": "N'dalatando", "zh": "恩达拉坦多"}},
        "CITY::ne::1159144703": {"display_name": {"en": "Quibala", "zh": "基巴拉"}},
        "CITY::ne::1159144705": {"display_name": {"en": "Calulo", "zh": "卡卢洛"}},
        "CITY::ne::1159144707": {"display_name": {"en": "Waku-Kungo", "zh": "瓦庫昆戈"}},
        "CITY::ne::1159144709": {"display_name": {"en": "Songo", "zh": "松戈"}},
        "CITY::ne::1159144711": {"display_name": {"en": "Sankt Salvador", "zh": "圣萨尔瓦多"}},
        "CITY::ne::1159144715": {"display_name": {"en": "N'zeto", "zh": "恩泽托"}},
        "CITY::ne::1159144719": {"display_name": {"en": "Soyo", "zh": "索约"}},
        "CITY::ne::1159144727": {"display_name": {"en": "Calucinga", "zh": "卡卢辛加"}},
        "CITY::ne::1159144733": {"display_name": {"en": "Camacupa", "zh": "卡馬庫帕"}},
        "CITY::ne::1159144737": {"display_name": {"en": "Cubal", "zh": "庫巴爾"}},
        "CITY::ne::1159144741": {"display_name": {"en": "Mavinga", "zh": "馬溫加"}},
        "CITY::ne::1159144745": {"display_name": {"en": "Cuito Cuanavale", "zh": "奎托誇納瓦萊"}},
        "CITY::ne::1159144751": {"display_name": {"en": "Luiana", "zh": "卢亚纳"}},
        "CITY::ne::1159144755": {"display_name": {"en": "Ondjiva", "zh": "翁吉瓦"}},
        "CITY::ne::1159144759": {"display_name": {"en": "Chitado", "zh": "希塔多"}},
        "CITY::ne::1159144763": {"display_name": {"en": "Chibemba", "zh": "希本巴"}},
        "CITY::ne::1159144769": {"display_name": {"en": "Chibia", "zh": "希比亞"}},
        "CITY::ne::1159144773": {"display_name": {"en": "Quipungo", "zh": "基蓬戈"}},
        "CITY::ne::1159144777": {"display_name": {"en": "Luau", "zh": "盧奧"}},
        "CITY::ne::1159144781": {"display_name": {"en": "Cangombe", "zh": "坎甘巴"}},
        "CITY::ne::1159144789": {"display_name": {"en": "Lumbala-Ngimbo", "zh": "隆巴拉"}},
        "CITY::ne::1159144793": {"display_name": {"en": "Cazombo", "zh": "卡宗博"}},
        "CITY::ne::1159145129": {"display_name": {"en": "Orscha", "zh": "奥尔沙"}},
        "CITY::ne::1159145137": {"display_name": {"en": "Garten", "zh": "加滕"}},
        "CITY::ne::1159146313": {"display_name": {"en": "Saparoshje", "zh": "扎波罗热"}},
        "CITY::ne::1159146391": {"display_name": {"en": "Kasese", "zh": "卡塞塞"}},
        "CITY::ne::1159146449": {"display_name": {"en": "Libau", "zh": "利包"}},
        "CITY::ne::1159147227": {"display_name": {"en": "Ryssel", "zh": "赖瑟尔"}},
        "CITY::ne::1159147265": {"display_name": {"en": "Batum", "zh": "巴统"}},
        "CITY::ne::1159147555": {"display_name": {"en": "Fort Rosebery", "zh": "罗斯贝里堡"}},
        "CITY::ne::1159147559": {"display_name": {"en": "Mpika", "zh": "姆皮卡"}},
        "CITY::ne::1159147563": {"display_name": {"en": "Luanshya", "zh": "卢安夏"}},
        "CITY::ne::1159147565": {"display_name": {"en": "Ndola", "zh": "恩多拉"}},
        "CITY::ne::1159147567": {"display_name": {"en": "Zambezi", "zh": "贊比西"}},
        "CITY::ne::1159147569": {"display_name": {"en": "Kafue", "zh": "喀辅埃河"}},
        "CITY::ne::1159147573": {"display_name": {"en": "Wankie", "zh": "万基"}},
        "CITY::ne::1159147577": {"display_name": {"en": "Gwelo", "zh": "圭洛"}},
        "CITY::ne::1159147579": {"display_name": {"en": "Umtali", "zh": "乌姆塔利"}},
        "CITY::ne::1159147581": {"display_name": {"en": "Gatooma", "zh": "加图马"}},
        "CITY::ne::1159147705": {"display_name": {"en": "Antwerpen", "zh": "安特卫普"}},
        "CITY::ne::1159147723": {"display_name": {"en": "Homel", "zh": "戈梅利"}},
        "CITY::ne::1159148021": {"display_name": {"en": "Peryberg", "zh": "佩里贝格"}},
        "CITY::ne::1159148023": {"display_name": {"en": "Kabraldorf", "zh": "卡布拉尔多夫"}},
        "CITY::ne::1159148027": {"display_name": {"en": "Angoche", "zh": "安戈謝"}},
        "CITY::ne::1159148029": {"display_name": {"en": "Island of Mozambique", "zh": "莫桑比克岛"}},
        "CITY::ne::1159148225": {"display_name": {"en": "Litzmannstadt", "zh": "利茨曼施塔特"}},
        "CITY::ne::1159148229": {"display_name": {"en": "Keetmanshoop", "zh": "基特曼斯胡普"}},
        "CITY::ne::1159148231": {"display_name": {"en": "Maltahöhe", "zh": "马尔塔赫厄"}},
        "CITY::ne::1159148233": {"display_name": {"en": "Swakopmund", "zh": "斯瓦科普蒙德"}},
        "CITY::ne::1159148235": {"display_name": {"en": "Ongwediva", "zh": "翁圭迪瓦"}},
        "CITY::ne::1159148237": {"display_name": {"en": "Rundu", "zh": "龙杜"}},
        "CITY::ne::1159148239": {"display_name": {"en": "Tsumeb", "zh": "楚梅布"}},
        "CITY::ne::1159148243": {"display_name": {"en": "Tabora", "zh": "塔波拉"}},
        "CITY::ne::1159148247": {"display_name": {"en": "Songea", "zh": "松盖阿"}},
        "CITY::ne::1159148293": {"display_name": {"en": "Berbérati", "zh": "貝貝拉蒂"}},
        "CITY::ne::1159148299": {"display_name": {"en": "Bria", "zh": "布里亞"}},
        "CITY::ne::1159148307": {"display_name": {"en": "Dünaburg", "zh": "杜纳堡"}},
        "CITY::ne::1159148427": {"display_name": {"en": "Sarh", "zh": "萨尔"}},
        "CITY::ne::1159148429": {"display_name": {"en": "Am Timan", "zh": "安提曼"}},
        "CITY::ne::1159148443": {"display_name": {"en": "Buta", "zh": "布塔"}},
        "CITY::ne::1159148445": {"display_name": {"en": "Watsa", "zh": "瓦斯塔"}},
        "CITY::ne::1159148447": {"display_name": {"en": "Dintersburg", "zh": "丁特斯堡"}},
        "CITY::ne::1159148449": {"display_name": {"en": "Bondo", "zh": "邦多"}},
        "CITY::ne::1159148453": {"display_name": {"en": "Dorpat", "zh": "多尔帕特"}},
        "CITY::ne::1159148479": {"display_name": {"en": "Boma", "zh": "博马"}},
        "CITY::ne::1159148481": {"display_name": {"en": "Costermansstadt", "zh": "科斯特曼斯城"}},
        "CITY::ne::1159148483": {"display_name": {"en": "Kurtsdorf", "zh": "库尔茨多夫"}},
        "CITY::ne::1159148485": {"display_name": {"en": "Empainhafen", "zh": "恩潘港"}},
        "CITY::ne::1159148489": {"display_name": {"en": "Likasi", "zh": "利卡西"}},
        "CITY::ne::1159148491": {"display_name": {"en": "Manono", "zh": "馬諾諾"}},
        "CITY::ne::1159148495": {"display_name": {"en": "Kamina", "zh": "卡米納"}},
        "CITY::ne::1159148497": {"display_name": {"en": "Chiromo", "zh": "奇罗莫"}},
        "CITY::ne::1159148499": {"display_name": {"en": "Zomba", "zh": "松巴"}},
        "CITY::ne::1159148513": {"display_name": {"en": "Oyem", "zh": "奥耶姆"}},
        "CITY::ne::1159148515": {"display_name": {"en": "Pernau", "zh": "佩尔瑙"}},
        "CITY::ne::1159148533": {"display_name": {"en": "Mayumba", "zh": "马永巴"}},
        "CITY::ne::1159148535": {"display_name": {"en": "Gamba", "zh": "甘巴"}},
        "CITY::ne::1159148591": {"display_name": {"en": "Ouésso", "zh": "韋索"}},
        "CITY::ne::1159148945": {"display_name": {"en": "Bouar", "zh": "布阿尔"}},
        "CITY::ne::1159148991": {"display_name": {"en": "Dundo", "zh": "敦多"}},
        "CITY::ne::1159148993": {"display_name": {"en": "Ambriz", "zh": "安布里什"}},
        "CITY::ne::1159148995": {"display_name": {"en": "Dondo", "zh": "栋多"}},
        "CITY::ne::1159148999": {"display_name": {"en": "Sumbe", "zh": "孫貝"}},
        "CITY::ne::1159149003": {"display_name": {"en": "Kuito", "zh": "奎托"}},
        "CITY::ne::1159149005": {"display_name": {"en": "Lobito", "zh": "洛比托"}},
        "CITY::ne::1159149007": {"display_name": {"en": "Xangongo", "zh": "桑貢戈"}},
        "CITY::ne::1159149009": {"display_name": {"en": "Luena", "zh": "卢埃纳"}},
        "CITY::ne::1159149011": {"display_name": {"en": "Tômbwa", "zh": "通布阿"}},
        "CITY::ne::1159149323": {"display_name": {"en": "Lemberg", "zh": "伦贝格"}},
        "CITY::ne::1159149327": {"display_name": {"en": "Shitomir", "zh": "日托米尔"}},
        "CITY::ne::1159149329": {"display_name": {"en": "Reichenaustadt", "zh": "赖歇瑙施塔特"}},
        "CITY::ne::1159149331": {"display_name": {"en": "Hughesdorf", "zh": "休斯多夫"}},
        "CITY::ne::1159149333": {"display_name": {"en": "Charkow", "zh": "哈尔科夫"}},
        "CITY::ne::1159149355": {"display_name": {"en": "Mufulira", "zh": "穆富利拉"}},
        "CITY::ne::1159149359": {"display_name": {"en": "Kitwe", "zh": "基特韦"}},
        "CITY::ne::1159149363": {"display_name": {"en": "Chitungwiza", "zh": "奇通圭扎"}},
        "CITY::ne::1159149385": {"display_name": {"en": "Barthstadt", "zh": "巴特城"}},
        "CITY::ne::1159149487": {"display_name": {"en": "Ameliahafen", "zh": "阿梅莉亚港"}},
        "CITY::ne::1159149493": {"display_name": {"en": "Vila de João Belo", "zh": "维拉·若昂·贝洛"}},
        "CITY::ne::1159149513": {"display_name": {"en": "Bouhlerstadt", "zh": "布勒城"}},
        "CITY::ne::1159149707": {"display_name": {"en": "Danzig", "zh": "但泽"}},
        "CITY::ne::1159149709": {"display_name": {"en": "Krakau", "zh": "克拉考"}},
        "CITY::ne::1159149723": {"display_name": {"en": "Lüderitz", "zh": "吕德里茨"}},
        "CITY::ne::1159149725": {"display_name": {"en": "Walfischbai", "zh": "鲸湾港"}},
        "CITY::ne::1159149731": {"display_name": {"en": "Dodoma", "zh": "多多马"}},
        "CITY::ne::1159149733": {"display_name": {"en": "Löweburg", "zh": "勒韦堡"}},
        "CITY::ne::1159149851": {"display_name": {"en": "Moundou", "zh": "蒙杜"}},
        "CITY::ne::1159149865": {"display_name": {"en": "Stanleystadt", "zh": "斯坦利城"}},
        "CITY::ne::1159149977": {"display_name": {"en": "Luluaburg", "zh": "卢卢阿堡"}},
        "CITY::ne::1159149979": {"display_name": {"en": "Kasongo", "zh": "卡松戈"}},
        "CITY::ne::1159149983": {"display_name": {"en": "Albertstadt", "zh": "阿尔贝特城"}},
        "CITY::ne::1159149985": {"display_name": {"en": "Butembo", "zh": "布滕博"}},
        "CITY::ne::1159149993": {"display_name": {"en": "Blantyre", "zh": "布兰太尔"}},
        "CITY::ne::1159150031": {"display_name": {"en": "Kayes", "zh": "卡耶斯"}},
        "CITY::ne::1159150033": {"display_name": {"en": "Franceville", "zh": "弗朗斯维尔"}},
        "CITY::ne::1159150171": {"display_name": {"en": "Schwarze-Spitze", "zh": "黑角"}},
        "CITY::ne::1159150273": {"display_name": {"en": "Bambari", "zh": "班巴里"}},
        "CITY::ne::1159150315": {"display_name": {"en": "Bamenda", "zh": "巴门达"}},
        "CITY::ne::1159150327": {"display_name": {"en": "Malanje", "zh": "马兰热"}},
        "CITY::ne::1159150333": {"display_name": {"en": "Lubango", "zh": "盧班戈"}},
        "CITY::ne::1159150335": {"display_name": {"en": "Moçâmedes", "zh": "莫桑梅德斯"}},
        "CITY::ne::1159150351": {"display_name": {"en": "Brest-Litowsk", "zh": "布列斯特-立托夫斯克"}},
        "CITY::ne::1159150427": {"display_name": {"en": "Usumbura", "zh": "乌松布拉"}},
        "CITY::ne::1159150561": {"display_name": {"en": "Theoderichshafen", "zh": "狄奥多里希港"}},
        "CITY::ne::1159150573": {"display_name": {"en": "Salisbury", "zh": "索尔兹伯里"}},
        "CITY::ne::1159150657": {"display_name": {"en": "Nacala", "zh": "纳卡拉"}},
        "CITY::ne::1159150679": {"display_name": {"en": "Beira", "zh": "贝拉"}},
        "CITY::ne::1159150683": {"display_name": {"en": "Lourenço Marques", "zh": "洛伦索·马贵斯"}},
        "CITY::ne::1159150785": {"display_name": {"en": "Windhuk", "zh": "温得和克"}},
        "CITY::ne::1159150787": {"display_name": {"en": "Grootfontein", "zh": "赫鲁特方丹"}},
        "CITY::ne::1159150789": {"display_name": {"en": "Sansibar", "zh": "桑给巴尔"}},
        "CITY::ne::1159150809": {"display_name": {"en": "Wilna", "zh": "维尔纳"}},
        "CITY::ne::1159150877": {"display_name": {"en": "Reval", "zh": "雷瓦尔"}},
        "CITY::ne::1159150899": {"display_name": {"en": "Matadi", "zh": "马塔迪"}},
        "CITY::ne::1159150901": {"display_name": {"en": "Kolwezi", "zh": "科卢韦齐"}},
        "CITY::ne::1159150903": {"display_name": {"en": "Elisabethstadt", "zh": "伊丽莎白城"}},
        "CITY::ne::1159150913": {"display_name": {"en": "Freistadt", "zh": "自由城"}},
        "CITY::ne::1159150919": {"display_name": {"en": "Gentilhafen", "zh": "让蒂尔港"}},
        "CITY::ne::1159150961": {"display_name": {"en": "Tiflis", "zh": "第比利斯"}},
        "CITY::ne::1159150993": {"display_name": {"en": "Brazzastadt", "zh": "布拉柴城"}},
        "CITY::ne::1159151077": {"display_name": {"en": "N'Délé", "zh": "恩代萊"}},
        "CITY::ne::1159151081": {"display_name": {"en": "Obo", "zh": "奥博"}},
        "CITY::ne::1159151113": {"display_name": {"en": "Maroua", "zh": "马鲁阿"}},
        "CITY::ne::1159151115": {"display_name": {"en": "Jaunde", "zh": "雅恩德"}},
        "CITY::ne::1159151119": {"display_name": {"en": "Yerevan", "zh": "埃里温"}},
        "CITY::ne::1159151123": {"display_name": {"en": "Baku", "zh": "巴库"}},
        "CITY::ne::1159151129": {"display_name": {"en": "Menongue", "zh": "梅农盖"}},
        "CITY::ne::1159151131": {"display_name": {"en": "Neu Lissabon", "zh": "新里斯本"}},
        "CITY::ne::1159151299": {"display_name": {"en": "Warschau", "zh": "华沙"}},
        "CITY::ne::1159151305": {"display_name": {"en": "Daressalam", "zh": "达累斯萨拉姆"}},
        "CITY::ne::1159151465": {"display_name": {"en": "Brüssel", "zh": "布鲁塞尔"}},
        "CITY::ne::1159151495": {"display_name": {"en": "Kiew", "zh": "基辅"}},
        "CITY::ne::1159151539": {"display_name": {"en": "Leopoldstadt", "zh": "利奥波德城"}},
        "CITY::gn::232146": {"display_name": {"en": "Kasaali", "zh": "卡萨利"}},
        "CITY::gn::235574": {"display_name": {"en": "Abim", "zh": "阿比姆"}},
        "CITY::gn::233563": {"display_name": {"en": "Dokolo", "zh": "多科洛"}},
        "CITY::gn::234480": {"display_name": {"en": "Buikwe", "zh": "布伊克韦"}},
        "CITY::gn::233382": {"display_name": {"en": "Gombe", "zh": "贡贝"}},
        "CITY::gn::229599": {"display_name": {"en": "Lyantonde", "zh": "利扬通德"}},
        "CITY::gn::229630": {"display_name": {"en": "Lwengo", "zh": "卢文戈"}},
        "CITY::gn::10943053": {"display_name": {"en": "Nansana", "zh": "南萨纳"}},
        "CITY::gn::231165": {"display_name": {"en": "Kira", "zh": "基拉"}},
        "CITY::gn::234179": {"display_name": {"en": "Bunamwaya", "zh": "布纳姆瓦亚"}},
        "CITY::gn::10858926": {"display_name": {"en": "Kyengera", "zh": "基延盖拉"}},
        "CITY::gn::232110": {"display_name": {"en": "Kasangati", "zh": "卡桑加蒂"}},
        "CITY::gn::227812": {"display_name": {"en": "Njeru", "zh": "恩杰鲁"}},
        "CITY::gn::231954": {"display_name": {"en": "Katabi", "zh": "卡塔比"}},
        "CITY::gn::232713": {"display_name": {"en": "Kajansi", "zh": "卡詹西"}},
        "CITY::gn::229911": {"display_name": {"en": "Lugazi", "zh": "卢加齐"}},
    },
    "hoi4_1936": SOVIET_ERA_CITY_RENAMES,
    "hoi4_1939": SOVIET_ERA_CITY_RENAMES,
}


def _build_default_capital_outputs(
    *,
    scenario_id: str,
    generated_at: str,
    accepted_capital_entries: dict[str, dict[str, object]],
    rejected_capital_entries: list[dict[str, object]],
    unresolved_capitals: list[dict[str, object]],
    featured_runtime_missing: list[str],
) -> tuple[dict[str, object], dict[str, object]]:
    accepted_tags = sorted(accepted_capital_entries)
    accepted_entries = [copy.deepcopy(accepted_capital_entries[tag]) for tag in accepted_tags]
    capitals_by_tag = {
        tag: _clean_text(accepted_capital_entries[tag].get("city_id"))
        for tag in accepted_tags
        if _clean_text(accepted_capital_entries[tag].get("city_id"))
    }
    capital_city_hints = {
        tag: copy.deepcopy(accepted_capital_entries[tag])
        for tag in accepted_tags
        if (_clean_text(accepted_capital_entries[tag].get("city_id"))
            or accepted_capital_entries[tag].get("resolution_method") == "no_capital")
    }

    capital_defaults_partial_payload = {
        "version": 1,
        "scenario_id": scenario_id,
        "generated_at": generated_at,
        "capitals_by_tag": capitals_by_tag,
        "capital_city_hints": capital_city_hints,
        "audit": {
            "default_capital_entry_count": len(capitals_by_tag),
            "default_capital_missing_tag_count": len(unresolved_capitals),
            "default_capital_missing_tags": [_clean_text(entry.get("tag")) for entry in unresolved_capitals],
            "default_rejected_candidate_count": len(rejected_capital_entries),
            "default_rejected_candidates": copy.deepcopy(rejected_capital_entries),
            "default_featured_runtime_missing_count": len(featured_runtime_missing),
            "default_featured_runtime_missing_tags": copy.deepcopy(featured_runtime_missing),
        },
    }
    capital_hints_payload = {
        "version": 1,
        "scenario_id": scenario_id,
        "generated_at": generated_at,
        "entry_count": len(accepted_entries),
        "missing_tag_count": len(unresolved_capitals),
        "missing_tags": [_clean_text(entry.get("tag")) for entry in unresolved_capitals],
        "entries": accepted_entries,
        "audit": {
            "rejected_candidate_count": len(rejected_capital_entries),
            "rejected_candidates": copy.deepcopy(rejected_capital_entries),
            "featured_runtime_missing_count": len(featured_runtime_missing),
            "featured_runtime_missing_tags": copy.deepcopy(featured_runtime_missing),
        },
    }
    return capital_defaults_partial_payload, capital_hints_payload


def _ensure_epsg4326(gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    if gdf.crs is None:
        return gdf.set_crs("EPSG:4326", allow_override=True)
    if gdf.crs.to_epsg() != 4326:
        return gdf.to_crs("EPSG:4326")
    return gdf


def _clean_text(value: object) -> str:
    if value is None:
        return ""
    try:
        if bool(pd.isna(value)):
            return ""
    except (TypeError, ValueError):
        pass
    return str(value or "").strip()


def _normalize_text(value: object) -> str:
    text = unicodedata.normalize("NFKD", _clean_text(value))
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.casefold()
    text = re.sub(r"[\u2018\u2019]", "'", text)
    text = re.sub(r"[^a-z0-9']+", " ", text)
    return " ".join(text.split())


def _split_alias_field(raw_value: object) -> list[str]:
    text = _clean_text(raw_value)
    if not text:
        return []
    parts = re.split(r"[|,;/]+", text)
    return [part.strip() for part in parts if part and part.strip()]


def _coerce_text_list(raw_value: object) -> list[str]:
    if raw_value is None:
        return []
    if isinstance(raw_value, str):
        return [raw_value]
    try:
        if bool(pd.isna(raw_value)):
            return []
    except (TypeError, ValueError):
        pass
    if isinstance(raw_value, (list, tuple, set)):
        return [_clean_text(value) for value in raw_value if _clean_text(value)]
    if hasattr(raw_value, "tolist"):
        converted = raw_value.tolist()
        if isinstance(converted, list):
            return [_clean_text(value) for value in converted if _clean_text(value)]
    clean = _clean_text(raw_value)
    return [clean] if clean else []


def _trim_aliases(values: list[str], primary_name: str, ascii_name: str) -> list[str]:
    prioritized = []
    if primary_name:
        prioritized.append(primary_name)
    if ascii_name and ascii_name != primary_name:
        prioritized.append(ascii_name)
    prioritized.extend(values)

    trimmed: list[str] = []
    normalized_seen: set[str] = set()
    for value in prioritized:
        clean = _clean_text(value)
        if not clean or len(clean) > 96:
            continue
        normalized = _normalize_text(clean)
        if not normalized or normalized in normalized_seen:
            continue
        normalized_seen.add(normalized)
        trimmed.append(clean)
        if len(trimmed) >= ALIAS_LIMIT:
            break
    return trimmed


def _capital_kind_from_geonames(feature_code: str) -> str:
    code = _clean_text(feature_code).upper()
    if code in COUNTRY_CAPITAL_CODES:
        return "country_capital"
    if code in ADMIN_CAPITAL_CODES:
        return "admin_capital"
    return "place"


def _capital_kind_from_natural_earth(featurecla: str) -> str:
    value = _clean_text(featurecla).casefold()
    if value in {"admin-0 capital", "admin-0 capital alt"}:
        return "country_capital"
    if "capital" in value:
        return "admin_capital"
    return "place"


def _capital_score(capital_kind: object) -> int:
    value = _clean_text(capital_kind)
    if value == "country_capital":
        return 3
    if value == "admin_capital":
        return 2
    return 1


def _guess_base_tier(
    *,
    population: int,
    capital_kind: object,
    is_world_city: bool,
) -> str:
    capital_score = _capital_score(capital_kind)
    if capital_score >= 3 or population >= 1_500_000 or is_world_city:
        return "major"
    if capital_score >= 2 or population >= 350_000:
        return "regional"
    return "minor"


def _guess_min_zoom(base_tier: str, capital_kind: object) -> float:
    if _capital_score(capital_kind) >= 3 or base_tier == "major":
        return 0.8
    if base_tier == "regional":
        return 1.6
    return 2.9


def _build_city_id(source: str, token: object) -> str:
    normalized_source = "gn" if _clean_text(source).lower().startswith("geo") else "ne"
    cleaned_token = _clean_text(token)
    return f"CITY::{normalized_source}::{cleaned_token}"


def _stable_key_for_city(city_id: str) -> str:
    return f"id::{city_id}"


def _pick_zh_name(*values: object) -> str:
    for value in values:
        text = _clean_text(value)
        if re.search(r"[\u3400-\u9fff]", text):
            return text
    return ""


def _safe_int(value: object) -> int:
    try:
        if value is None or value == "":
            return 0
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def _safe_float(value: object) -> float | None:
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _stable_hash(*values: object, length: int = 12) -> str:
    payload = "|".join(_clean_text(value) for value in values)
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()[:length].upper()


def _haversine_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    radius_km = 6371.0088
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * radius_km * math.asin(min(1.0, math.sqrt(a)))


def _record_name_keys(record: dict[str, object]) -> set[str]:
    keys: set[str] = set()
    for value in record.get("aliases", []):
        normalized = _normalize_text(value)
        if normalized:
            keys.add(normalized)
    return keys


def load_geonames_frame(zip_path: Path) -> pd.DataFrame:
    with zipfile.ZipFile(zip_path) as archive:
        member = next(
            (name for name in archive.namelist() if name.lower().endswith(".txt")),
            "",
        )
        if not member:
            raise ValueError(f"GeoNames archive missing text payload: {zip_path}")
        with archive.open(member) as handle:
            frame = pd.read_csv(
                handle,
                sep="\t",
                names=GEONAMES_COLUMNS,
                dtype=str,
                na_filter=False,
                low_memory=False,
            )
    return frame


def _load_geonames_source(zip_path: Path | None = None) -> pd.DataFrame:
    if zip_path is None:
        zip_path = fetch_or_cache_binary(
            cfg.GEONAMES_CITIES15000_URL,
            cfg.GEONAMES_CITIES15000_FILENAME,
            min_size_bytes=64 * 1024,
        )
    return load_geonames_frame(Path(zip_path))


# These island capitals are below the general population cut and have no
# matching national seat in the Natural Earth places used by the map.
SMALL_ISLAND_SEATS = {
    "AI": ("3573374", "瓦利"), "MF": ("3578851", "马里戈"),
    "MS": ("3578069", "普利茅斯"), "NU": ("4036284", "阿洛菲"),
    "PW": ("8063361", "恩吉鲁穆德"), "SX": ("3513392", "菲利普斯堡"),
    "VG": ("3577430", "罗德城"), "WF": ("4034821", "马塔乌图"),
    "BL": ("3579132", "古斯塔维亚"), "NR": ("7626461", "亚伦"),
}


def _normalize_geonames(frame: pd.DataFrame) -> gpd.GeoDataFrame:
    rows: list[dict[str, object]] = []
    for raw in frame.to_dict(orient="records"):
        country_code = _clean_text(raw.get("country_code")).upper()
        if not re.fullmatch(r"[A-Z]{2}", country_code):
            continue
        population = _safe_int(raw.get("population"))
        seat = SMALL_ISLAND_SEATS.get(country_code)
        is_seat = (seat and _clean_text(raw.get("geonameid")) == seat[0]
                   and _clean_text(raw.get("feature_code")) == "PPLC")
        if population < cfg.WORLD_CITY_MIN_POPULATION and not is_seat:
            continue
        lon = _safe_float(raw.get("longitude"))
        lat = _safe_float(raw.get("latitude"))
        if lon is None or lat is None:
            continue
        if is_seat and country_code == "NR" and (lon, lat) == (166.9252, -0.55085):
            # The GeoNames point is 176 m offshore at map precision. Use the
            # nearest point 90 m inside the Yaren administrative district
            # (Natural Earth NRU-4983), the island's seat of government.
            lon, lat = 166.92565, -0.54851
        primary_name = _clean_text(raw.get("name"))
        ascii_name = _clean_text(raw.get("asciiname")) or primary_name
        aliases = _trim_aliases(
            _split_alias_field(raw.get("alternatenames")),
            primary_name=primary_name,
            ascii_name=ascii_name,
        )
        capital_kind = _capital_kind_from_geonames(_clean_text(raw.get("feature_code")))
        city_id = _build_city_id("geonames", _clean_text(raw.get("geonameid")))
        stable_key = _stable_key_for_city(city_id)
        name_zh = seat[1] if is_seat else _pick_zh_name(*aliases)
        base_tier = _guess_base_tier(
            population=population,
            capital_kind=capital_kind,
            is_world_city=False,
        )
        rows.append(
            {
                "id": city_id,
                "city_id": city_id,
                "stable_key": stable_key,
                "name": primary_name,
                "name_ascii": ascii_name,
                "name_en": ascii_name or primary_name,
                "name_zh": name_zh or ascii_name or primary_name,
                "country_code": country_code,
                "admin1_code": _clean_text(raw.get("admin1_code")),
                "admin1_name": "",
                "population": population,
                "capital_kind": capital_kind,
                "is_country_capital": capital_kind == "country_capital",
                "is_admin_capital": capital_kind == "admin_capital",
                "is_world_city": False,
                "timezone": _clean_text(raw.get("timezone")),
                "wikidataid": "",
                "geonamesid": _clean_text(raw.get("geonameid")),
                "natural_earth_name": "",
                "source": "geonames",
                "sources": ["geonames"],
                "feature_code": _clean_text(raw.get("feature_code")).upper(),
                "feature_class": _clean_text(raw.get("feature_class")).upper(),
                "featurecla": _clean_text(raw.get("feature_code")).upper(),
                "base_tier": base_tier,
                "min_zoom": _guess_min_zoom(base_tier, capital_kind),
                "aliases": aliases,
                "lon": lon,
                "lat": lat,
                "geometry": Point(lon, lat),
            }
        )

    return gpd.GeoDataFrame(rows, crs="EPSG:4326")


def _normalize_natural_earth() -> gpd.GeoDataFrame:
    source = _ensure_epsg4326(load_populated_places())
    rows: list[dict[str, object]] = []
    allowed_feature_classes = {
        "admin-0 capital",
        "admin-0 capital alt",
        "admin-0 region capital",
        "admin-1 capital",
        "admin-1 region capital",
        "populated place",
    }
    for raw in source.to_dict(orient="records"):
        country_code = _clean_text(raw.get("ISO_A2")).upper()
        if not re.fullmatch(r"[A-Z]{2}", country_code):
            continue
        featurecla = _clean_text(raw.get("FEATURECLA"))
        if featurecla.casefold() not in allowed_feature_classes:
            continue
        lon = _safe_float(raw.get("LONGITUDE"))
        lat = _safe_float(raw.get("LATITUDE"))
        geometry = raw.get("geometry")
        if (lon is None or lat is None) and geometry is not None and not geometry.is_empty:
            lon = float(geometry.x)
            lat = float(geometry.y)
        if lon is None or lat is None:
            continue
        primary_name = _clean_text(raw.get("NAME"))
        ascii_name = _clean_text(raw.get("NAMEASCII")) or primary_name
        aliases = _trim_aliases(
            _split_alias_field(raw.get("NAMEPAR")) + _split_alias_field(raw.get("NAMEALT")),
            primary_name=primary_name,
            ascii_name=ascii_name,
        )
        capital_kind = _capital_kind_from_natural_earth(featurecla)
        ne_id = _safe_int(raw.get("NE_ID"))
        natural_earth_token = ne_id or _stable_hash(
            country_code,
            ascii_name or primary_name,
            f"{lon:.5f}",
            f"{lat:.5f}",
        )
        city_id = _build_city_id("natural_earth", natural_earth_token)
        stable_key = _stable_key_for_city(city_id)
        name_zh = _pick_zh_name(raw.get("NAME_ZH"), *aliases)
        is_world_city = _safe_int(raw.get("WORLDCITY")) > 0 or _safe_int(raw.get("MEGACITY")) > 0
        base_tier = _guess_base_tier(
            population=_safe_int(raw.get("POP_MAX")),
            capital_kind=capital_kind,
            is_world_city=is_world_city,
        )
        rows.append(
            {
                "id": city_id,
                "city_id": city_id,
                "stable_key": stable_key,
                "name": primary_name,
                "name_ascii": ascii_name,
                "name_en": _clean_text(raw.get("NAME_EN")) or ascii_name or primary_name,
                "name_zh": name_zh or ascii_name or primary_name,
                "country_code": country_code,
                "admin1_code": "",
                "admin1_name": _clean_text(raw.get("ADM1NAME")),
                "population": _safe_int(raw.get("POP_MAX")),
                "capital_kind": capital_kind,
                "is_country_capital": capital_kind == "country_capital",
                "is_admin_capital": capital_kind == "admin_capital",
                "is_world_city": is_world_city,
                "timezone": _clean_text(raw.get("TIMEZONE")),
                "wikidataid": _clean_text(raw.get("WIKIDATAID")),
                "geonamesid": "",
                "natural_earth_name": primary_name,
                "source": "natural_earth",
                "sources": ["natural_earth"],
                "feature_code": featurecla,
                "feature_class": featurecla,
                "featurecla": featurecla,
                "base_tier": base_tier,
                "min_zoom": _guess_min_zoom(base_tier, capital_kind),
                "aliases": aliases,
                "lon": lon,
                "lat": lat,
                "geometry": Point(lon, lat),
            }
        )

    return gpd.GeoDataFrame(rows, crs="EPSG:4326")


def _build_ne_candidate_index(ne_gdf: gpd.GeoDataFrame) -> dict[tuple[str, str], set[int]]:
    index: dict[tuple[str, str], set[int]] = {}
    for idx, row in ne_gdf.iterrows():
        country_code = _clean_text(row.get("country_code")).upper()
        aliases = _coerce_text_list(row.get("aliases"))
        for alias in aliases:
            key = _normalize_text(alias)
            if not key:
                continue
            index.setdefault((country_code, key), set()).add(int(idx))
    return index


def _merge_city_rows(geonames_row: dict[str, object], ne_row: dict[str, object] | None) -> dict[str, object]:
    merged = dict(geonames_row)
    if not ne_row:
        merged["sources"] = ["geonames"]
        return merged

    aliases = _trim_aliases(
        list(geonames_row.get("aliases", [])) + list(ne_row.get("aliases", [])),
        primary_name=_clean_text(geonames_row.get("name")) or _clean_text(ne_row.get("name")),
        ascii_name=_clean_text(geonames_row.get("name_ascii")) or _clean_text(ne_row.get("name_ascii")),
    )
    population = max(_safe_int(geonames_row.get("population")), _safe_int(ne_row.get("population")))
    capital_kind = geonames_row.get("capital_kind")
    if _capital_score(ne_row.get("capital_kind")) > _capital_score(capital_kind):
        capital_kind = ne_row.get("capital_kind")
    is_world_city = bool(geonames_row.get("is_world_city")) or bool(ne_row.get("is_world_city"))
    base_tier = _guess_base_tier(
        population=population,
        capital_kind=capital_kind,
        is_world_city=is_world_city,
    )

    merged.update(
        {
            "id": _clean_text(ne_row.get("id")) or _clean_text(geonames_row.get("id")),
            "city_id": _clean_text(ne_row.get("city_id")) or _clean_text(geonames_row.get("city_id")),
            "stable_key": _clean_text(ne_row.get("stable_key")) or _clean_text(geonames_row.get("stable_key")),
            "name": _clean_text(ne_row.get("name")) or _clean_text(geonames_row.get("name")),
            "name_ascii": _clean_text(geonames_row.get("name_ascii")) or _clean_text(ne_row.get("name_ascii")),
            "name_en": _clean_text(ne_row.get("name_en")) or _clean_text(geonames_row.get("name_en")),
            "name_zh": _clean_text(ne_row.get("name_zh")) or _clean_text(geonames_row.get("name_zh")),
            "admin1_name": _clean_text(ne_row.get("admin1_name")) or _clean_text(geonames_row.get("admin1_name")),
            "population": population,
            "capital_kind": capital_kind,
            "is_country_capital": bool(geonames_row.get("is_country_capital")) or bool(ne_row.get("is_country_capital")),
            "is_admin_capital": bool(geonames_row.get("is_admin_capital")) or bool(ne_row.get("is_admin_capital")),
            "is_world_city": is_world_city,
            "timezone": _clean_text(geonames_row.get("timezone")) or _clean_text(ne_row.get("timezone")),
            "wikidataid": _clean_text(ne_row.get("wikidataid")) or _clean_text(geonames_row.get("wikidataid")),
            "natural_earth_name": _clean_text(ne_row.get("name")),
            "source": "merged",
            "sources": ["geonames", "natural_earth"],
            "feature_code": _clean_text(geonames_row.get("feature_code")) or _clean_text(ne_row.get("feature_code")),
            "feature_class": _clean_text(ne_row.get("feature_class")) or _clean_text(geonames_row.get("feature_class")),
            "featurecla": _clean_text(ne_row.get("featurecla")) or _clean_text(geonames_row.get("featurecla")),
            "base_tier": base_tier,
            "min_zoom": _guess_min_zoom(base_tier, capital_kind),
            "aliases": aliases,
        }
    )
    return merged


def merge_world_cities(geonames_gdf: gpd.GeoDataFrame, natural_earth_gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    if geonames_gdf.empty and natural_earth_gdf.empty:
        return gpd.GeoDataFrame(columns=["id", "name", "country_code", "geometry"], crs="EPSG:4326")

    ne_index = _build_ne_candidate_index(natural_earth_gdf)
    used_ne_indices: set[int] = set()
    rows: list[dict[str, object]] = []
    matches: list[tuple[dict[str, object], int | None]] = []
    ne_identity_owners: dict[int, tuple[float, str]] = {}

    for geo_row in geonames_gdf.to_dict(orient="records"):
        country_code = _clean_text(geo_row.get("country_code")).upper()
        candidate_indices: set[int] = set()
        for key in _record_name_keys(geo_row):
            candidate_indices.update(ne_index.get((country_code, key), set()))
        best_idx: int | None = None
        best_score: tuple[float, int, int, str] | None = None
        for idx in candidate_indices:
            ne_row = natural_earth_gdf.iloc[idx]
            distance_km = _haversine_km(
                float(geo_row["lon"]),
                float(geo_row["lat"]),
                float(ne_row["lon"]),
                float(ne_row["lat"]),
            )
            if distance_km > cfg.WORLD_CITY_MATCH_MAX_DISTANCE_KM:
                continue
            score = (
                distance_km,
                -_capital_score(ne_row.get("capital_kind")),
                -_safe_int(ne_row.get("population")),
                _clean_text(ne_row.get("id")),
            )
            if best_score is None or score < best_score:
                best_score = score
                best_idx = idx

        matches.append((geo_row, best_idx))
        if best_idx is not None:
            owner_score = (best_score[0], _clean_text(geo_row.get("id")))
            if best_idx not in ne_identity_owners or owner_score < ne_identity_owners[best_idx]:
                ne_identity_owners[best_idx] = owner_score

    # A Natural Earth identity belongs to exactly one GeoNames point. Choosing
    # the nearest match first avoids assigning the identity by source row order.
    for geo_row, best_idx in matches:
        match_row = None
        if best_idx is not None and _clean_text(geo_row.get("id")) == ne_identity_owners[best_idx][1]:
            used_ne_indices.add(best_idx)
            match_row = natural_earth_gdf.iloc[best_idx].to_dict()
        rows.append(_merge_city_rows(geo_row, match_row))

    for idx, ne_row in natural_earth_gdf.iterrows():
        if int(idx) in used_ne_indices:
            continue
        rows.append(dict(ne_row))

    merged = gpd.GeoDataFrame(rows, crs="EPSG:4326")
    merged = merged.sort_values(
        by=["country_code", "name_ascii", "population", "id"],
        ascending=[True, True, False, True],
        kind="stable",
    ).reset_index(drop=True)
    return merged


def _city_source_priority(source: object) -> int:
    return CITY_SOURCE_PRIORITY.get(_clean_text(source).casefold(), 9)


def _country_city_name_dedupe_key(row: dict[str, object]) -> tuple[object, ...]:
    return (
        _city_source_priority(row.get("source")),
        -_safe_int(row.get("population")),
        -_capital_score(row.get("capital_kind")),
        _clean_text(row.get("name_ascii")) or _clean_text(row.get("name")) or _clean_text(row.get("id")),
        _clean_text(row.get("id")),
    )


def _country_city_rank_key(row: dict[str, object]) -> tuple[object, ...]:
    return (
        -_safe_int(row.get("population")),
        -_capital_score(row.get("capital_kind")),
        _clean_text(row.get("name")) or _clean_text(row.get("name_ascii")) or _clean_text(row.get("id")),
        _clean_text(row.get("id")),
    )


def build_merged_world_city_dataset(
    *,
    geonames_frame: pd.DataFrame | None = None,
    natural_earth_gdf: gpd.GeoDataFrame | None = None,
) -> gpd.GeoDataFrame:
    geonames = _normalize_geonames(geonames_frame if geonames_frame is not None else _load_geonames_source())
    natural_earth = _normalize_natural_earth() if natural_earth_gdf is None else _ensure_epsg4326(natural_earth_gdf)
    return merge_world_cities(geonames, natural_earth)


@lru_cache(maxsize=1)
def _load_merged_world_city_dataset() -> gpd.GeoDataFrame:
    return build_merged_world_city_dataset()


@lru_cache(maxsize=16)
def _build_country_city_catalog_cached(country_code: str) -> gpd.GeoDataFrame:
    normalized_country = _clean_text(country_code).upper()
    if not re.fullmatch(r"[A-Z]{2}", normalized_country):
        return gpd.GeoDataFrame(columns=["id", "name", "country_code", "geometry"], crs="EPSG:4326")

    merged = _load_merged_world_city_dataset()
    catalog = merged[
        merged["country_code"].fillna("").astype(str).str.upper() == normalized_country
    ].copy()
    if catalog.empty:
        return gpd.GeoDataFrame(columns=["id", "name", "country_code", "geometry"], crs="EPSG:4326")

    deduped_by_name: dict[str, dict[str, object]] = {}
    for row in catalog.to_dict(orient="records"):
        normalized_name = _normalize_text(row.get("name_ascii") or row.get("name"))
        if not normalized_name:
            continue
        incumbent = deduped_by_name.get(normalized_name)
        if incumbent is None or _country_city_name_dedupe_key(row) < _country_city_name_dedupe_key(incumbent):
            deduped_by_name[normalized_name] = row

    rows = sorted(deduped_by_name.values(), key=_country_city_rank_key)
    if not rows:
        return gpd.GeoDataFrame(columns=["id", "name", "country_code", "geometry"], crs="EPSG:4326")

    return gpd.GeoDataFrame(rows, geometry="geometry", crs="EPSG:4326").reset_index(drop=True)


def build_country_city_catalog(country_code: str, *, top_n: int | None = None) -> gpd.GeoDataFrame:
    """Return a reusable pre-attachment city catalog for one country."""
    catalog = _build_country_city_catalog_cached(country_code).copy()
    if top_n is not None:
        try:
            limit = max(0, int(top_n))
        except (TypeError, ValueError):
            limit = 0
        if limit:
            catalog = catalog.head(limit).copy()
        else:
            catalog = catalog.iloc[0:0].copy()
    return gpd.GeoDataFrame(catalog, geometry="geometry", crs="EPSG:4326")


def assign_stable_urban_area_ids(urban_gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    urban = _ensure_epsg4326(urban_gdf.copy())
    if urban.empty:
        if "id" not in urban.columns:
            urban["id"] = pd.Series(dtype=str)
        return urban

    ids: list[str] = []
    seen: dict[str, int] = {}
    for geom in urban.geometry:
        if geom is None or geom.is_empty:
            base_id = "UA_EMPTY"
        else:
            base_id = f"UA_{hashlib.sha1(geom.wkb).hexdigest()[:12].upper()}"
        duplicate_index = seen.get(base_id, 0)
        seen[base_id] = duplicate_index + 1
        if duplicate_index:
            base_id = f"{base_id}_{duplicate_index}"
        ids.append(base_id)
    urban["id"] = ids
    return urban


def assign_urban_country_owners(
    urban_gdf: gpd.GeoDataFrame,
    political_gdf: gpd.GeoDataFrame,
) -> gpd.GeoDataFrame:
    urban = _ensure_epsg4326(urban_gdf.copy())
    if "country_owner_id" not in urban.columns:
        urban["country_owner_id"] = pd.Series(dtype=str)
    if "country_owner_code" not in urban.columns:
        urban["country_owner_code"] = pd.Series(dtype=str)
    if "country_owner_method" not in urban.columns:
        urban["country_owner_method"] = pd.Series(dtype=str)
    urban["country_owner_id"] = urban["country_owner_id"].fillna("").astype(str)
    urban["country_owner_code"] = urban["country_owner_code"].fillna("").astype(str)
    urban["country_owner_method"] = urban["country_owner_method"].fillna("").astype(str)

    if urban.empty or political_gdf is None or political_gdf.empty:
        return urban

    political = _ensure_epsg4326(
        political_gdf[["id", "cntr_code", "geometry"]].copy()
    )
    political = political[political.geometry.notna() & ~political.geometry.is_empty].copy()
    if political.empty:
        return urban

    urban_valid = urban[urban.geometry.notna() & ~urban.geometry.is_empty].copy()
    if urban_valid.empty:
        return urban

    urban_projected = urban_valid.to_crs("EPSG:6933")
    political_projected = political.to_crs("EPSG:6933")
    political_sindex = political_projected.sindex

    for urban_idx, urban_row in urban_projected.iterrows():
        geom = urban_row.geometry
        if geom is None or geom.is_empty:
            continue
        candidate_positions = list(political_sindex.query(geom, predicate="intersects"))

        best_owner_id = ""
        best_owner_code = ""
        best_area = 0.0
        for candidate_position in candidate_positions:
            candidate = political_projected.iloc[int(candidate_position)]
            candidate_geom = candidate.geometry
            if candidate_geom is None or candidate_geom.is_empty:
                continue
            overlap = geom.intersection(candidate_geom)
            if overlap is None or overlap.is_empty:
                continue
            overlap_area = float(overlap.area or 0.0)
            if overlap_area <= best_area:
                continue
            best_area = overlap_area
            best_owner_id = str(candidate.get("id") or "").strip()
            best_owner_code = str(candidate.get("cntr_code") or "").strip().upper()

        if not best_owner_id:
            centroid = geom.centroid
            distances = political_projected.distance(centroid)
            if distances.empty:
                continue
            nearest_index = distances.sort_values().index[0]
            nearest = political_projected.loc[nearest_index]
            best_owner_id = str(nearest.get("id") or "").strip()
            best_owner_code = str(nearest.get("cntr_code") or "").strip().upper()
            urban.loc[urban_idx, "country_owner_method"] = "nearest_gap_fallback"

        if not best_owner_id:
            continue
        urban.loc[urban_idx, "country_owner_id"] = best_owner_id
        urban.loc[urban_idx, "country_owner_code"] = best_owner_code
        if not str(urban.loc[urban_idx, "country_owner_method"]).strip():
            urban.loc[urban_idx, "country_owner_method"] = "max_overlap"

    return urban


def _attach_within(
    points: gpd.GeoDataFrame,
    polygons: gpd.GeoDataFrame,
    target_id_col: str,
    target_name_col: str = "",
    target_country_col: str = "",
) -> pd.DataFrame:
    if points.empty or polygons.empty:
        return pd.DataFrame(columns=["id", target_id_col, target_name_col, target_country_col, "__distance_m"])

    join_columns = [target_id_col, "geometry"]
    for optional in (target_name_col, target_country_col):
        if optional and optional not in join_columns and optional in polygons.columns:
            join_columns.append(optional)

    joined = gpd.sjoin(
        points[["id", "geometry"]],
        polygons[join_columns],
        how="left",
        predicate="within",
    )
    joined["__distance_m"] = 0.0
    return joined.reset_index(drop=True)


def _attach_nearest(
    points: gpd.GeoDataFrame,
    polygons: gpd.GeoDataFrame,
    *,
    target_id_col: str,
    target_name_col: str = "",
    target_country_col: str = "",
    max_distance_km: float,
) -> pd.DataFrame:
    if points.empty or polygons.empty:
        return pd.DataFrame(columns=["id", target_id_col, target_name_col, target_country_col, "__distance_m"])

    join_columns = [target_id_col, "geometry"]
    for optional in (target_name_col, target_country_col):
        if optional and optional not in join_columns and optional in polygons.columns:
            join_columns.append(optional)

    points_projected = points[["id", "geometry"]].to_crs("EPSG:3857")
    polygons_projected = polygons[join_columns].to_crs("EPSG:3857")
    joined = gpd.sjoin_nearest(
        points_projected,
        polygons_projected,
        how="left",
        max_distance=max_distance_km * 1000.0,
        distance_col="__distance_m",
    )
    return joined.reset_index(drop=True)


def _attach_cities_to_political(cities: gpd.GeoDataFrame, political: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    attached = cities.copy()
    attached["political_feature_id"] = ""
    attached["political_feature_name"] = ""
    attached["political_match_method"] = ""

    if attached.empty or political.empty:
        return attached

    political_ref = _ensure_epsg4326(
        political[["id", "name", "cntr_code", "geometry"]].copy()
    )
    within = _attach_within(
        attached,
        political_ref,
        target_id_col="id",
        target_name_col="name",
        target_country_col="cntr_code",
    )
    within = within.rename(
        columns={
            "id_left": "city_id",
            "id_right": "political_feature_id",
            "name": "political_feature_name",
            "cntr_code": "political_country_code",
        }
    )
    if within.empty:
        within = pd.DataFrame(columns=["city_id", "political_feature_id", "political_feature_name", "political_country_code"])
    best_within = within.groupby("city_id", dropna=False).first()

    attached["__city_id"] = attached["id"]
    attached["political_feature_id"] = attached["__city_id"].map(best_within.get("political_feature_id", pd.Series(dtype=object))).fillna("")
    attached["political_feature_name"] = attached["__city_id"].map(best_within.get("political_feature_name", pd.Series(dtype=object))).fillna("")
    matched_mask = attached["political_feature_id"] != ""
    attached.loc[matched_mask, "political_match_method"] = "within"

    missing = attached.loc[~matched_mask].copy()
    if missing.empty:
        return attached.drop(columns="__city_id")

    fallback_frames: list[pd.DataFrame] = []
    for country_code, subset in missing.groupby(missing["country_code"].fillna("").astype(str).str.upper(), sort=False):
        candidate_polygons = political_ref
        match_method = "nearest_any"
        if re.fullmatch(r"[A-Z]{2}", country_code):
            country_polygons = political_ref[
                political_ref["cntr_code"].fillna("").astype(str).str.upper() == country_code
            ].copy()
            if not country_polygons.empty:
                candidate_polygons = country_polygons
                match_method = "nearest_same_country"
        nearest = _attach_nearest(
            subset,
            candidate_polygons,
            target_id_col="id",
            target_name_col="name",
            target_country_col="cntr_code",
            max_distance_km=cfg.WORLD_CITY_POLITICAL_ATTACH_MAX_DISTANCE_KM,
        )
        if nearest.empty:
            continue
        nearest = nearest.rename(
            columns={
                "id_left": "city_id",
                "id_right": "political_feature_id",
                "name": "political_feature_name",
                "cntr_code": "political_country_code",
            }
        )
        nearest["political_match_method"] = match_method
        fallback_frames.append(nearest)

    if fallback_frames:
        fallback = pd.concat(fallback_frames, ignore_index=True)
        fallback = fallback.groupby("city_id", dropna=False).first()
        fallback_ids = attached["__city_id"].map(fallback.get("political_feature_id", pd.Series(dtype=object))).fillna("")
        fallback_names = attached["__city_id"].map(fallback.get("political_feature_name", pd.Series(dtype=object))).fillna("")
        fallback_methods = attached["__city_id"].map(fallback.get("political_match_method", pd.Series(dtype=object))).fillna("")
        missing_mask = attached["political_feature_id"] == ""
        attached.loc[missing_mask, "political_feature_id"] = fallback_ids.loc[missing_mask]
        attached.loc[missing_mask, "political_feature_name"] = fallback_names.loc[missing_mask]
        attached.loc[missing_mask, "political_match_method"] = fallback_methods.loc[missing_mask]

    return attached.drop(columns="__city_id")


def _attach_cities_to_urban(cities: gpd.GeoDataFrame, urban: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    attached = cities.copy()
    attached["urban_area_id"] = ""
    attached["urban_match_method"] = ""

    if attached.empty or urban.empty:
        return attached

    urban_ref = _ensure_epsg4326(urban[["id", "area_sqkm", "geometry"]].copy())
    within = _attach_within(
        attached,
        urban_ref,
        target_id_col="id",
    )
    within = within.rename(columns={"id_left": "city_id", "id_right": "urban_area_id"})
    if not within.empty and "area_sqkm" in urban_ref.columns:
        area_lookup = urban_ref.set_index("id")["area_sqkm"]
        within["__area_sqkm"] = within["urban_area_id"].map(area_lookup).fillna(float("inf"))
        within = within.sort_values(
            by=["city_id", "__area_sqkm", "__distance_m"],
            ascending=[True, True, True],
            kind="stable",
        )
    best_within = within.groupby("city_id", dropna=False).first() if not within.empty else pd.DataFrame()

    attached["__city_id"] = attached["id"]
    attached["urban_area_id"] = attached["__city_id"].map(best_within.get("urban_area_id", pd.Series(dtype=object))).fillna("")
    matched_mask = attached["urban_area_id"] != ""
    attached.loc[matched_mask, "urban_match_method"] = "within"

    missing = attached.loc[~matched_mask].copy()
    if missing.empty:
        return attached.drop(columns="__city_id")

    nearest = _attach_nearest(
        missing,
        urban_ref,
        target_id_col="id",
        max_distance_km=cfg.WORLD_CITY_URBAN_ATTACH_MAX_DISTANCE_KM,
    )
    if not nearest.empty:
        nearest = nearest.rename(columns={"id_left": "city_id", "id_right": "urban_area_id"})
        nearest = nearest.groupby("city_id", dropna=False).first()
        fallback_ids = attached["__city_id"].map(nearest.get("urban_area_id", pd.Series(dtype=object))).fillna("")
        missing_mask = attached["urban_area_id"] == ""
        attached.loc[missing_mask, "urban_area_id"] = fallback_ids.loc[missing_mask]
        attached.loc[missing_mask & (fallback_ids != ""), "urban_match_method"] = "nearest"

    return attached.drop(columns="__city_id")


def apply_city_name_overrides(cities: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Apply reviewed base translations by city identity, never by ambiguous names.

    Scenario display names remain in the scenario override layer.
    """
    overrides_path = Path(__file__).resolve().parents[1] / "data" / "i18n" / "manual_geo_overrides.json"
    overrides = json.loads(overrides_path.read_text(encoding="utf-8"))
    result = cities.copy()
    for index, row in result.iterrows():
        stable_key = _clean_text(row.get("stable_key")) or _stable_key_for_city(_clean_text(row.get("id")))
        translated = overrides.get(stable_key)
        if stable_key.startswith("id::CITY::") and isinstance(translated, str) and translated.strip():
            result.at[index, "name_zh"] = translated.strip()
    return result


def build_world_cities(
    *,
    political: gpd.GeoDataFrame,
    urban: gpd.GeoDataFrame,
    merged_city_dataset: gpd.GeoDataFrame | None = None,
) -> gpd.GeoDataFrame:
    merged = (merged_city_dataset.copy() if merged_city_dataset is not None else _load_merged_world_city_dataset().copy())
    merged = _attach_cities_to_political(merged, political)
    merged = _attach_cities_to_urban(merged, urban)
    geonames_mask = merged["source"].fillna("").astype(str).str.casefold() == "geonames"
    urban_match_mask = merged["urban_area_id"].fillna("").astype(str) != ""
    capital_keep_mask = (
        merged["is_country_capital"].fillna(False)
        | merged["is_admin_capital"].fillna(False)
        | (merged["capital_kind"].fillna("").astype(str) != "place")
    )
    tier_keep_mask = merged["base_tier"].fillna("").astype(str).isin(["regional", "major"])
    population_keep_mask = merged["population"].apply(_safe_int) >= 120_000
    keep_mask = (~geonames_mask) | urban_match_mask | capital_keep_mask | tier_keep_mask | population_keep_mask
    merged = merged.loc[keep_mask].copy()
    merged["capital_score"] = merged["capital_kind"].apply(_capital_score)
    merged = merged.sort_values(
        by=["country_code", "capital_score", "population", "name_ascii", "id"],
        ascending=[True, False, False, True, True],
        kind="stable",
    ).reset_index(drop=True)
    merged = merged.drop(columns=["capital_score"], errors="ignore")
    merged["host_feature_id"] = merged["political_feature_id"].fillna("").astype(str)
    merged["urban_match_id"] = merged["urban_area_id"].fillna("").astype(str)
    merged["is_capital"] = merged["capital_kind"].fillna("").astype(str) != "place"
    result = apply_city_name_overrides(gpd.GeoDataFrame(merged, crs="EPSG:4326"))
    validate_city_features(result.iterfeatures(drop_id=True))
    return result


def build_city_aliases_payload(world_cities: gpd.GeoDataFrame) -> dict[str, object]:
    validate_city_features(world_cities.iterfeatures(drop_id=True))
    alias_to_city_ids: dict[str, set[str]] = {}
    alias_to_stable_keys: dict[str, set[str]] = {}
    entries: list[dict[str, object]] = []
    geo: dict[str, dict[str, str]] = {}

    for row in world_cities.to_dict(orient="records"):
        city_id = _clean_text(row.get("id"))
        stable_key = _clean_text(row.get("stable_key")) or _stable_key_for_city(city_id)
        country_code = _clean_text(row.get("country_code")).upper()
        primary_name = _clean_text(row.get("name"))
        ascii_name = _clean_text(row.get("name_ascii"))
        name_en = _clean_text(row.get("name_en")) or ascii_name or primary_name or city_id
        name_zh = _clean_text(row.get("name_zh")) or name_en
        aliases = _trim_aliases(
            [
                city_id,
                stable_key,
                *_coerce_text_list(row.get("aliases")),
            ],
            primary_name=primary_name,
            ascii_name=ascii_name,
        )
        if primary_name and country_code:
            aliases = _trim_aliases(
                aliases + [f"{primary_name} ({country_code})"],
                primary_name=primary_name,
                ascii_name=ascii_name,
            )
        for alias in aliases:
            alias_to_city_ids.setdefault(alias, set()).add(city_id)
            alias_to_stable_keys.setdefault(alias, set()).add(stable_key)

        geo[stable_key] = {
            "en": name_en,
            "zh": name_zh,
        }

        entries.append(
            {
                "city_id": city_id,
                "stable_key": stable_key,
                "country_code": country_code,
                "primary_name": primary_name,
                "name": primary_name,
                "name_ascii": ascii_name,
                "name_en": name_en,
                "name_zh": name_zh,
                "aliases": aliases,
            }
        )

    unique_aliases = {
        alias: next(iter(city_ids))
        for alias, city_ids in sorted(alias_to_city_ids.items())
        if len(city_ids) == 1
    }
    unique_stable_aliases = {
        alias: next(iter(stable_keys))
        for alias, stable_keys in sorted(alias_to_stable_keys.items())
        if len(stable_keys) == 1
    }
    ambiguous_aliases = [
        {
            "alias": alias,
            "city_ids": sorted(city_ids),
            "stable_keys": sorted(alias_to_stable_keys.get(alias, set())),
        }
        for alias, city_ids in sorted(alias_to_city_ids.items())
        if len(city_ids) > 1
    ]

    return {
        "version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "entry_count": len(entries),
        "alias_count": len(unique_aliases),
        "ambiguous_alias_count": len(ambiguous_aliases),
        "conflict_count": 0,
        "conflicts": [],
        "ambiguous_aliases_sample": ambiguous_aliases[:ALIAS_SAMPLE_LIMIT],
        "geo": geo,
        "entries": entries,
        "alias_to_city_id": unique_aliases,
        "alias_to_stable_key": unique_stable_aliases,
    }


def _build_capital_catalog(world_cities: gpd.GeoDataFrame) -> dict[str, dict[str, object]]:
    capitals = world_cities.copy()
    capitals = capitals[
        (capitals["country_code"].fillna("") != "")
        & (
            capitals["is_country_capital"].fillna(False)
            | capitals["is_admin_capital"].fillna(False)
            | (capitals["capital_kind"].fillna("") == "country_capital")
        )
    ].copy()
    if capitals.empty:
        return {}

    capitals["source_rank"] = capitals["source"].map({"merged": 0, "natural_earth": 1, "geonames": 2}).fillna(3)
    capitals["capital_score"] = capitals["capital_kind"].apply(_capital_score)
    capitals = capitals.sort_values(
        by=["country_code", "capital_score", "is_country_capital", "source_rank", "population", "id"],
        ascending=[True, False, False, True, False, True],
        kind="stable",
    )

    catalog: dict[str, dict[str, object]] = {}
    for row in capitals.to_dict(orient="records"):
        country_code = _clean_text(row.get("country_code")).upper()
        if country_code and country_code not in catalog:
            catalog[country_code] = row
    return catalog


def _city_resolution_sort_key(row: dict[str, object], preferred_country_codes: tuple[str, ...] = ()) -> tuple[object, ...]:
    preferred = tuple(code for code in preferred_country_codes if re.fullmatch(r"[A-Z]{2}", _clean_text(code).upper()))
    country_code = _clean_text(row.get("country_code")).upper()
    tier = _clean_text(row.get("base_tier")).lower()
    return (
        0 if (not preferred or country_code in preferred) else 1,
        -_capital_score(row.get("capital_kind")),
        -int(bool(row.get("is_country_capital"))),
        -int(bool(row.get("is_admin_capital"))),
        -CITY_TIER_WEIGHT.get(tier, 0),
        -_safe_int(row.get("population")),
        _clean_text(row.get("name_ascii")) or _clean_text(row.get("name")) or _clean_text(row.get("id")),
        _clean_text(row.get("id")),
    )


def _dedupe_city_rows(rows: list[dict[str, object]]) -> list[dict[str, object]]:
    deduped: dict[str, dict[str, object]] = {}
    for row in rows:
        city_id = _clean_text(row.get("id"))
        if city_id and city_id not in deduped:
            deduped[city_id] = row
    return list(deduped.values())


def _build_city_lookup(world_cities: gpd.GeoDataFrame) -> dict[str, object]:
    rows = world_cities.to_dict(orient="records")
    by_id: dict[str, dict[str, object]] = {}
    by_stable_key: dict[str, dict[str, object]] = {}
    by_alias: dict[str, list[dict[str, object]]] = {}
    by_country_alias: dict[tuple[str, str], list[dict[str, object]]] = {}

    for row in rows:
        city_id = _clean_text(row.get("id"))
        stable_key = _clean_text(row.get("stable_key"))
        country_code = _clean_text(row.get("country_code")).upper()
        if city_id:
            by_id[city_id] = row
        if stable_key:
            by_stable_key[stable_key] = row

        normalized_tokens: set[str] = set()
        for raw_value in [
            city_id,
            stable_key,
            row.get("name"),
            row.get("name_ascii"),
            row.get("name_en"),
            row.get("name_zh"),
            *_coerce_text_list(row.get("aliases")),
        ]:
            normalized = _normalize_text(raw_value)
            if normalized:
                normalized_tokens.add(normalized)

        for token in normalized_tokens:
            by_alias.setdefault(token, []).append(row)
            if country_code:
                by_country_alias.setdefault((country_code, token), []).append(row)

    return {
        "rows": rows,
        "by_id": by_id,
        "by_stable_key": by_stable_key,
        "by_alias": by_alias,
        "by_country_alias": by_country_alias,
    }


def _resolve_city_reference(
    reference: object,
    lookup: dict[str, object],
    *,
    preferred_country_codes: tuple[str, ...] = (),
) -> dict[str, object] | None:
    text = _clean_text(reference)
    if not text:
        return None
    direct = lookup["by_id"].get(text) or lookup["by_stable_key"].get(text)
    if direct:
        return direct

    normalized = _normalize_text(text)
    if not normalized:
        return None

    candidates: list[dict[str, object]] = []
    for country_code in preferred_country_codes:
        normalized_country = _clean_text(country_code).upper()
        if not normalized_country:
            continue
        candidates.extend(lookup["by_country_alias"].get((normalized_country, normalized), []))
    if not candidates:
        candidates.extend(lookup["by_alias"].get(normalized, []))
    if not candidates:
        return None

    deduped = _dedupe_city_rows(candidates)
    deduped.sort(key=lambda row: _city_resolution_sort_key(row, preferred_country_codes))
    return deduped[0] if deduped else None


def _read_json_payload(path: Path) -> dict[str, object]:
    payload = read_json_optional(path, default={})
    return payload if isinstance(payload, dict) else {}


def _extract_assignment_map(path: Path, primary_key: str) -> dict[str, str]:
    payload = _read_json_payload(path)
    candidate = payload.get(primary_key, payload)
    if not isinstance(candidate, dict):
        return {}
    extracted: dict[str, str] = {}
    for raw_feature_id, raw_tag in candidate.items():
        feature_id = _clean_text(raw_feature_id)
        tag = _clean_text(raw_tag).upper()
        if feature_id and tag:
            extracted[feature_id] = tag
    return extracted


def _build_tag_city_index(
    world_cities: gpd.GeoDataFrame,
    *,
    owners_by_feature: dict[str, str],
    controllers_by_feature: dict[str, str],
) -> dict[str, list[dict[str, object]]]:
    index: dict[str, list[dict[str, object]]] = {}
    for row in world_cities.to_dict(orient="records"):
        host_feature_id = _clean_text(row.get("host_feature_id") or row.get("political_feature_id"))
        if not host_feature_id:
            continue
        tag = _clean_text(controllers_by_feature.get(host_feature_id) or owners_by_feature.get(host_feature_id)).upper()
        if not tag:
            continue
        index.setdefault(tag, []).append(row)
    return index


def _capital_confidence(
    row: dict[str, object] | None,
    *,
    preferred_country_codes: tuple[str, ...],
    candidate_count: int,
) -> str:
    if not row:
        return ""
    capital_score = _capital_score(row.get("capital_kind"))
    tier = _clean_text(row.get("base_tier")).lower()
    country_code = _clean_text(row.get("country_code")).upper()
    preferred = {code for code in preferred_country_codes if re.fullmatch(r"[A-Z]{2}", _clean_text(code).upper())}
    country_match = not preferred or country_code in preferred
    if country_match and capital_score >= 3:
        return "high"
    if country_match and (capital_score >= 2 or tier == "major"):
        return "medium"
    if country_match and candidate_count == 1:
        return "medium"
    if country_match and tier == "regional":
        return "low"
    if capital_score >= 2 or tier == "major":
        return "low"
    return ""


def _build_capital_entry(
    *,
    tag: str,
    country_record: dict[str, object],
    city_row: dict[str, object],
    resolution_method: str,
    confidence: str,
    candidate_count: int = 0,
) -> dict[str, object]:
    return {
        "tag": tag,
        "display_name": _clean_text(country_record.get("display_name")),
        "lookup_iso2": _clean_text(country_record.get("lookup_iso2")).upper(),
        "base_iso2": _clean_text(country_record.get("base_iso2")).upper(),
        "capital_state_id": country_record.get("capital_state_id"),
        "city_id": _clean_text(city_row.get("id")),
        "stable_key": _clean_text(city_row.get("stable_key")),
        "city_name": _clean_text(city_row.get("name")),
        "name_ascii": _clean_text(city_row.get("name_ascii")),
        "capital_kind": _clean_text(city_row.get("capital_kind")),
        "base_tier": _clean_text(city_row.get("base_tier")),
        "population": _safe_int(city_row.get("population")),
        "country_code": _clean_text(city_row.get("country_code")).upper(),
        "host_feature_id": _clean_text(city_row.get("host_feature_id")),
        "urban_match_id": _clean_text(city_row.get("urban_match_id")),
        "lon": _safe_float(city_row.get("lon")),
        "lat": _safe_float(city_row.get("lat")),
        "source": _clean_text(city_row.get("source")),
        "resolution_method": resolution_method,
        "confidence": confidence,
        "candidate_count": candidate_count,
    }


def _append_unique_capital_entry(
    accepted_entries: dict[str, dict[str, object]],
    *,
    tag: str,
    entry: dict[str, object],
) -> None:
    if tag and tag not in accepted_entries:
        accepted_entries[tag] = entry


def emit_default_scenario_city_assets(output_dir: Path, world_cities: gpd.GeoDataFrame) -> None:
    scenarios_root = output_dir / "scenarios"
    if not scenarios_root.exists():
        return

    city_lookup = _build_city_lookup(world_cities)
    generated_at = datetime.now(timezone.utc).isoformat()

    for scenario_dir in sorted(
        path
        for path in scenarios_root.iterdir()
        if path.is_dir() and (path / "manifest.json").exists()
    ):
        scenario_id = scenario_dir.name
        manifest = _read_json_payload(scenario_dir / "manifest.json")
        countries_payload = _read_json_payload(scenario_dir / "countries.json")
        countries = countries_payload.get("countries", {}) if isinstance(countries_payload, dict) else {}
        if not isinstance(countries, dict):
            countries = {}
        featured_tags = {
            _clean_text(raw_tag).upper()
            for raw_tag in (manifest.get("featured_tags", []) if isinstance(manifest, dict) else [])
            if _clean_text(raw_tag)
        }

        owners_by_feature = _extract_assignment_map(scenario_dir / "owners.by_feature.json", "owners")
        controllers_by_feature = dict(owners_by_feature)
        tag_city_index = _build_tag_city_index(
            world_cities,
            owners_by_feature=owners_by_feature,
            controllers_by_feature=controllers_by_feature,
        )

        capitals_by_tag: dict[str, str] = {}
        capital_city_hints: dict[str, dict[str, object]] = {}
        city_overrides: dict[str, dict[str, object]] = {}
        accepted_capital_entries: dict[str, dict[str, object]] = {}
        rejected_capital_entries: list[dict[str, object]] = []
        unresolved_capitals: list[dict[str, object]] = []
        unresolved_manual_capitals: list[dict[str, object]] = []
        unresolved_city_renames: list[dict[str, object]] = []
        name_conflicts: list[dict[str, object]] = []

        manual_capitals = SCENARIO_MANUAL_CAPITALS.get(scenario_id, {})
        for raw_name, override in SCENARIO_CITY_RENAMES.get(scenario_id, {}).items():
            resolved = _resolve_city_reference(raw_name, city_lookup)
            if not resolved:
                unresolved_city_renames.append(
                    {
                        "reference": raw_name,
                        "reason": "city_not_found",
                    }
                )
                continue
            city_id = _clean_text(resolved.get("id"))
            if not city_id:
                continue
            stable_key = _clean_text(resolved.get("stable_key")) or _stable_key_for_city(city_id)
            existing_aliases = list(city_overrides.get(city_id, {}).get("aliases", []))
            override_aliases = _trim_aliases(
                existing_aliases + list(override.get("aliases", [])),
                primary_name=_clean_text(override.get("display_name", {}).get("en")) or _clean_text(resolved.get("name")),
                ascii_name=_clean_text(resolved.get("name_ascii")),
            )
            city_overrides[city_id] = {
                "stable_key": stable_key,
                "display_name": override.get("display_name", {}),
                "aliases": override_aliases,
                "tier": _clean_text(override.get("tier")) or _clean_text(resolved.get("base_tier")),
                "hidden": bool(override.get("hidden", False)),
            }
            base_name = _clean_text(resolved.get("name"))
            scenario_name_en = _clean_text(override.get("display_name", {}).get("en"))
            scenario_name_zh = _clean_text(override.get("display_name", {}).get("zh"))
            if scenario_name_en and scenario_name_en.casefold() != base_name.casefold():
                name_conflicts.append(
                    {
                        "city_id": city_id,
                        "host_feature_id": _clean_text(resolved.get("host_feature_id")),
                        "stable_key": stable_key,
                        "base_name": {
                            "en": base_name,
                            "zh": _clean_text(resolved.get("name_zh")) or base_name,
                        },
                        "scenario_name": {
                            "en": scenario_name_en,
                            "zh": scenario_name_zh or scenario_name_en,
                        },
                        "resolution": "scenario_city_override",
                    }
                )

        for raw_tag, raw_record in sorted(countries.items()):
            if not isinstance(raw_record, dict):
                continue
            tag = _clean_text(raw_tag).upper()
            if not tag:
                continue

            preferred_country_codes = tuple(
                code
                for code in [
                    _clean_text(raw_record.get("lookup_iso2")).upper(),
                    _clean_text(raw_record.get("base_iso2")).upper(),
                ]
                if re.fullmatch(r"[A-Z]{2}", code)
            )
            manual_reference = _clean_text(manual_capitals.get(tag))
            manual_city = _resolve_city_reference(
                manual_reference,
                city_lookup,
                preferred_country_codes=preferred_country_codes,
            ) if manual_reference else None
            if manual_reference and not manual_city:
                unresolved_manual_capitals.append(
                    {
                        "tag": tag,
                        "reference": manual_reference,
                        "display_name": _clean_text(raw_record.get("display_name")),
                    }
                )
            if manual_city:
                capitals_by_tag[tag] = _clean_text(manual_city.get("id"))
                manual_entry = _build_capital_entry(
                    tag=tag,
                    country_record=raw_record,
                    city_row=manual_city,
                    resolution_method="manual_override",
                    confidence="high",
                    candidate_count=1,
                )
                _append_unique_capital_entry(accepted_capital_entries, tag=tag, entry=manual_entry)
                capital_city_hints[tag] = manual_entry
                continue

            candidate_rows = _dedupe_city_rows(tag_city_index.get(tag, []))
            candidate_rows.sort(key=lambda row: _city_resolution_sort_key(row, preferred_country_codes))
            best_candidate = candidate_rows[0] if candidate_rows else None
            confidence = _capital_confidence(
                best_candidate,
                preferred_country_codes=preferred_country_codes,
                candidate_count=len(candidate_rows),
            )
            capital_state_id = raw_record.get("capital_state_id")
            has_capital_state_hint = capital_state_id not in (None, "", 0, "0")

            candidate_entry = None
            if best_candidate:
                candidate_entry = _build_capital_entry(
                    tag=tag,
                    country_record=raw_record,
                    city_row=best_candidate,
                    resolution_method="capital_state_fallback" if has_capital_state_hint else "controlled_city_fallback",
                    confidence=confidence or "low",
                    candidate_count=len(candidate_rows),
                )

            should_accept_candidate = bool(best_candidate) and (
                confidence in {"high", "medium"} or len(candidate_rows) == 1
            )
            accepted_resolution_method = (
                "capital_state_fallback" if has_capital_state_hint else "controlled_city_fallback"
            )
            if should_accept_candidate:
                accepted_entry = _build_capital_entry(
                    tag=tag,
                    country_record=raw_record,
                    city_row=best_candidate,
                    resolution_method=accepted_resolution_method,
                    confidence=confidence or "medium",
                    candidate_count=len(candidate_rows),
                )
                capital_city_hints[tag] = accepted_entry
                _append_unique_capital_entry(accepted_capital_entries, tag=tag, entry=accepted_entry)
            elif candidate_entry and tag not in accepted_capital_entries:
                rejected_capital_entries.append(candidate_entry)
            elif not manual_city and not best_candidate:
                unresolved_capitals.append(
                    {
                        "tag": tag,
                        "display_name": _clean_text(raw_record.get("display_name")),
                        "lookup_iso2": _clean_text(raw_record.get("lookup_iso2")).upper(),
                        "base_iso2": _clean_text(raw_record.get("base_iso2")).upper(),
                        "capital_state_id": capital_state_id,
                        "reason": "no_controlled_city_candidates",
                    }
                )
            elif not manual_city and best_candidate and confidence not in {"high", "medium"} and len(candidate_rows) > 1:
                unresolved_capitals.append(
                    {
                        "tag": tag,
                        "display_name": _clean_text(raw_record.get("display_name")),
                        "lookup_iso2": _clean_text(raw_record.get("lookup_iso2")).upper(),
                        "base_iso2": _clean_text(raw_record.get("base_iso2")).upper(),
                        "capital_state_id": capital_state_id,
                        "reason": (
                            "capital_hint_low_confidence"
                            if has_capital_state_hint
                            else "controlled_city_low_confidence"
                        ),
                        "candidate_city_id": _clean_text(best_candidate.get("id")),
                    }
                )

        featured_runtime_missing = [
            tag
            for tag in sorted(featured_tags)
            if tag not in capitals_by_tag and tag not in capital_city_hints
        ]
        city_assets_payload = {
            "version": 1,
            "scenario_id": scenario_id,
            "generated_at": generated_at,
            "cities": city_overrides,
            "audit": {
                "renamed_city_count": len(city_overrides),
                "name_conflict_count": len(name_conflicts),
                "unresolved_city_rename_count": len(unresolved_city_renames),
                "name_conflicts": name_conflicts,
                "unresolved_city_renames": unresolved_city_renames,
            },
        }
        capital_overrides_payload = {
            "version": 1,
            "scenario_id": scenario_id,
            "generated_at": generated_at,
            "capitals_by_tag": capitals_by_tag,
            "capital_city_hints": capital_city_hints,
            "audit": {
                "manual_capital_count": len(capitals_by_tag),
                "capital_hint_count": len(capital_city_hints),
                "unresolved_capital_count": len(unresolved_capitals),
                "unresolved_manual_capital_count": len(unresolved_manual_capitals),
                "featured_runtime_missing_count": len(featured_runtime_missing),
                "featured_runtime_missing_tags": featured_runtime_missing,
                "unresolved_capitals": unresolved_capitals,
                "unresolved_manual_capitals": unresolved_manual_capitals,
            },
        }
        overrides_payload = compose_city_overrides_payload(
            city_assets_payload,
            capital_overrides_payload,
            scenario_id=scenario_id,
            generated_at=generated_at,
        )
        overrides_payload = apply_reviewed_capitals(
            overrides_payload, countries,
            {_clean_text(row.get("id")): row for row in world_cities.to_dict(orient="records")},
            scenario_id=scenario_id,
            city_names=SCENARIO_CITY_RENAMES.get(scenario_id),
        )
        runtime_topology_path = scenario_dir / "runtime_topology.topo.json"
        resolved_runtime_topology_path = resolve_json_source_path(runtime_topology_path)
        if resolved_runtime_topology_path.exists() and owners_by_feature:
            topology = read_json_source(runtime_topology_path)
            from topojson.utils import serialize_as_geojson
            runtime_features = []
            for object_name in ("political", "scenario_atlantropa"):
                if object_name in topology.get("objects", {}):
                    collection = serialize_as_geojson(topology, objectname=object_name)
                    if isinstance(collection, str):
                        collection = json.loads(collection)
                    runtime_features.extend(collection.get("features", []))
            conflicts = place_capital_markers(
                overrides_payload, countries, owners_by_feature,
                runtime_features,
            )
            overrides_payload["audit"]["capital_territory_conflicts"] = conflicts
        reviewed_entries = {
            tag: entry for tag, entry in overrides_payload["capital_city_hints"].items()
            if entry.get("resolution_method") in {"reviewed_capital", "no_capital"}
        }
        accepted_capital_entries.update(reviewed_entries)
        # Keep placements in both the public hints and durable default inputs.
        for tag, entry in overrides_payload["capital_city_hints"].items():
            if tag in accepted_capital_entries and entry.get("city_id") == accepted_capital_entries[tag].get("city_id"):
                accepted_capital_entries[tag] = copy.deepcopy(entry)
        unresolved_capitals = [entry for entry in unresolved_capitals if entry.get("tag") not in reviewed_entries]
        rejected_capital_entries = [entry for entry in rejected_capital_entries if entry.get("tag") not in reviewed_entries]
        featured_runtime_missing = [tag for tag in featured_runtime_missing if tag not in reviewed_entries]
        city_assets_payload["cities"] = copy.deepcopy(overrides_payload["cities"])
        city_assets_partial_path = scenario_dir / cfg.SCENARIO_CITY_ASSETS_PARTIAL_FILENAME
        write_json_atomic(city_assets_partial_path, city_assets_payload, ensure_ascii=False, indent=2)

        capital_defaults_partial_payload, capital_hints_payload = _build_default_capital_outputs(
            scenario_id=scenario_id,
            generated_at=generated_at,
            accepted_capital_entries=accepted_capital_entries,
            rejected_capital_entries=rejected_capital_entries,
            unresolved_capitals=unresolved_capitals,
            featured_runtime_missing=featured_runtime_missing,
        )
        capital_defaults_partial_path = scenario_dir / cfg.SCENARIO_CAPITAL_DEFAULTS_PARTIAL_FILENAME
        write_json_atomic(capital_defaults_partial_path, capital_defaults_partial_payload, ensure_ascii=False, indent=2)
        capital_hints_path = scenario_dir / cfg.SCENARIO_CAPITAL_HINTS_FILENAME
        if scenario_id not in cfg.SCENARIO_IDS_WITHOUT_PUBLIC_CAPITAL_HINTS:
            write_json_atomic(capital_hints_path, capital_hints_payload, ensure_ascii=False, indent=2)
        elif capital_hints_path.exists():
            capital_hints_path.unlink()

        overrides_path = scenario_dir / cfg.SCENARIO_CITY_OVERRIDES_FILENAME
        write_json_atomic(overrides_path, overrides_payload, ensure_ascii=False, indent=2)

        manifest_path = scenario_dir / "manifest.json"
        if manifest_path.exists() and isinstance(manifest, dict):
            manifest["city_overrides_url"] = f"data/scenarios/{scenario_id}/{cfg.SCENARIO_CITY_OVERRIDES_FILENAME}"
            if scenario_id in cfg.SCENARIO_IDS_WITHOUT_PUBLIC_CAPITAL_HINTS:
                manifest.pop("capital_hints_url", None)
            else:
                manifest["capital_hints_url"] = f"data/scenarios/{scenario_id}/{cfg.SCENARIO_CAPITAL_HINTS_FILENAME}"
            write_json_atomic(manifest_path, manifest, ensure_ascii=False, indent=2)
