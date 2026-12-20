"""Reviewed city-to-parcel links for the published political detail layers.

The Natural Earth and GeoNames keys identify specific places, even when two
sources use the same name. Do not infer a host from the nearest *owner*.
"""
from __future__ import annotations

from functools import lru_cache
import json
from pathlib import Path

from .scenario_parcel_names import HOI4, RCW, TNO, reviewed_labels


@lru_cache(maxsize=1)
def tno_places():
    path = Path(__file__).resolve().parents[1] / "data/scenario-rules/tno_1962.places.json"
    return json.loads(path.read_text(encoding="utf-8"))


def tno_urals():
    path = Path(__file__).resolve().parents[1] / "data/scenario-rules/tno_1962.urals.json"
    return json.loads(path.read_text(encoding="utf-8"))


def city_hosts(scenario_id):
    if scenario_id == TNO:
        anchors = {cid: point["host_feature_id"] for cid, point in tno_places()["land_points"].items()}
        # The southern shore and the island of Kotlin are generalized away
        # in the detail layer. Bind to the adjacent interactive district
        # without moving a port several kilometres inland.
        return {**CITY_HOSTS, **tno_urals()["city_hosts"], **anchors,
                ne(1159150561): "UA_RAY_74538382B3276437105714",
                gn(709161): "UA_RAY_74538382B85800934600856",
                gn(692315): "UA_RAY_74538382B85800934600856"}
    if scenario_id == RCW:
        return NORTHERN_HOSTS
    return {**CITY_HOSTS, gn(2885679): "DE138"}


def ne(key: int) -> str:
    return f"CITY::ne::{key}"


def gn(key: int) -> str:
    return f"CITY::gn::{key}"


# Some source cities still point at the coarser, overlapping CN_CITY layer.
# This is a map of physical hosts, independent of who owns them in a bookmark.
DETAIL_CITIES = {
    "TWN-1156": (ne(1159151213), gn(1673816)),
    "TWN-1158": (ne(1159146179), gn(1676242)),
    "TWN-1160": (ne(1159149109), gn(1668353), gn(1665221)),
    "TWN-1161": (ne(1159146175),),
    "TWN-1162": (ne(1159122859),),
    "TWN-1163": (ne(1159122837),),
    "TWN-1164": (ne(1159132393),),
    "TWN-1165": (ne(1159146177),),
    "TWN-1166": (ne(1159151567), gn(1671467)),
    "TWN-1167": (ne(1159149107), gn(12908892), gn(1675393), gn(1667982), gn(1668875)),
    "TWN-1168": (ne(1159122805), gn(6696918), ne(1159132389), ne(1159122761),
                 ne(1159122779), ne(1159122823)),
    "TWN-1169": (ne(1159146169), gn(1679136), gn(1665443)),
    "TWN-1170": (ne(1159122791), ne(1159132403)),
    "TWN-1171": (ne(1159146173),),
    "TWN-1172": (ne(1159149103),),
    "TWN-1173": (ne(1159132397), gn(7601921)),
    "TWN-1174": (ne(1159150461),),
    "TWN-1176": (ne(1159132385),),
    "TWN-1177": (ne(1159149111),),
    "HK_ADM1_HKG-5153": (gn(1931681),),
    "HK_ADM1_HKG-5154": (ne(1159151629), gn(12747064), gn(1818379)),
    "HK_ADM1_HKG-5156": (gn(1819757),),
    "HK_ADM1_HKG-5157": (gn(1819353),),
    "HK_ADM1_HKG-5158": (gn(1819609), gn(1819607), gn(13308632)),
    "HK_ADM1_HKG-5159": (gn(1818953),),
    "HK_ADM1_HKG-5160": (gn(1818304),),
    "HK_ADM1_HKG-5161": (gn(1819577),),
    "HK_ADM1_HKG-5162": (gn(1819050), gn(1818506)),
    "HK_ADM1_HKG-5163": (gn(1818920), gn(1819400)),
    "HK_ADM1_HKG-5164": (gn(1819595),),
    "HK_ADM1_HKG-5165": (gn(1818209), gn(1818483)),
    "HK_ADM1_HKG-5166": (gn(1818446),),
    "HK_ADM1_HKG-5167": (gn(1818225), gn(1818222), gn(1818223), gn(1818558)),
    "HK_ADM1_HKG-5168": (gn(1819873),),
    "MO_ADMIN0_PASSTHROUGH": (gn(13527317),),
    "DE138__SPLIT_REST": (gn(2885679),),  # Konstanz proper, outside Büsingen
    "HR033__SPLIT_ZARA": (ne(1159140367),),
    "LT023__SPLIT_REST": (gn(596238),),
    "TR100__SPLIT_EUROPE": (ne(1159151579),),
    "KOR-2500": (ne(1159149597),),  # Gwangju
    "PL_POW_3262": (ne(1159139055),),  # Stettin, not Pölitz
    "PL_POW_1661": (ne(1159129511),),  # Opole city
    "CN_CITY_17275852B48557917794925": (ne(1159147103),),  # Nantong
    "CN_CITY_17275852B29365851049062": (ne(1159149923),),  # Wenzhou
    "CN_CITY_17275852B60855200621799": (ne(1159146997),),  # Xiantao
    "RU_CITY_ARKHANGELSK": (ne(1159150693),),
    "RU_RAY_50074027B78297177563949": (ne(1159149563),),  # Vorkuta
}
NORTHERN_HOSTS = {
    gn(540771): "RU_CITY_SAINT_PETERSBURG__SPLIT_REST",  # Kronstadt on Kotlin
    ne(1159148127): "RU_RAY_50074027B96103137717036__SPLIT_E",  # Amderma
    ne(1159150687): "RU_RAY_50074027B679557218720",  # Anadyr
    ne(1159138113): "RU_RAY_50074027B81556625456237",  # Belogorsk
    ne(1159137853): "RU_RAY_50074027B29341937409288",  # Ob
    gn(1494456): "RU_RAY_50074027B1492213945391",  # Polysayevo
}
CITY_HOSTS = {key: fid for fid, keys in DETAIL_CITIES.items() for key in keys}
CITY_HOSTS.update(NORTHERN_HOSTS)

# The simplified shoreline at Anadyr and Konstanz falls inland of the city
# marker. Polysayevo falls on the neighbouring mine district on older maps.
# Only move the displayed point, and only on the affected political faces.
LAND_POINTS = {
    ne(1159151629): (114.17109072836105, 22.274587651474373),  # Hong Kong, HKG capital point
    ne(1159150687): (177.455, 64.731),
    ne(1159139055): (14.572, 53.42894),
    gn(2885679): (9.17, 47.68),
    gn(1494456): (86.276, 54.595),
}


def marker_point(city_id, scenario_id):
    if scenario_id == TNO:
        anchor = tno_places()["land_points"].get(city_id)
        if anchor:
            return anchor["lon"], anchor["lat"]
        if city_id in (gn(2885679), gn(1494456)):
            return None
    return LAND_POINTS.get(city_id)

# Use the spellings of the corresponding TNO Taiwan VPs. The Chinese column
# names the period settlement, without a modern administrative suffix.
TAIWAN_NAMES = {
    ne(1159151567): ("Taihoku", "台北"),
    ne(1159149107): ("Itabashi", "板桥"),
    ne(1159132393): ("Kīrun", "基隆"),
    ne(1159122837): ("Giran", "宜兰"),
    ne(1159122805): ("Tōen", "桃园"),
    ne(1159146175): ("Shinchiku", "新竹"),
    ne(1159146177): ("Byōritsu", "苗栗"),
    ne(1159150461): ("Taichū", "台中"),
    ne(1159146169): ("Shōka", "彰化"),
    ne(1159132397): ("Nantō", "南投"),
    ne(1159132385): ("Toroku", "斗六"),
    ne(1159146173): ("Kagi", "嘉义"),
    ne(1159149109): ("Tainan", "台南"),
    ne(1159151213): ("Takao", "高雄"),
    ne(1159146179): ("Heitō", "屏东"),
    ne(1159149103): ("Karenkō", "花莲港"),
    ne(1159149111): ("Taitō", "台东"),
    ne(1159150459): ("Makō", "马公"),
}

# Live duplicates from two gazetteers should not result in two labels.
NORTHERN_DUPLICATES = {
    gn(2016187): ne(1159138133),  # Spassk-Dalny
    ne(1159129029): gn(2027468),  # Arsenyev
    ne(1159146571): gn(1497543),  # Nizhnevartovsk
}

DUPLICATES = {
    **NORTHERN_DUPLICATES,
    gn(12747064): ne(1159151629),  # Hong Kong
    gn(12908892): ne(1159149107),  # New Taipei
    gn(1679136): ne(1159146169),  # Changhua
    gn(6696918): ne(1159122805),  # Taoyuan
}


# Fixed points are used only where the world gazetteer has no entry at
# this site. No historical population is inferred from a modern municipality.
EXTRA_TOWNS = {
    "petsamo": ("Petsamo", "佩察莫", "FI", 31.1667, 69.55, "RU_RAY_50074027B59329255842991",
                ("Pechenga", "Печенга")),
    "port_arthur": ("Port Arthur", "旅顺", "CN", 121.25, 38.8,
                    "CN_CITY_17275852B83272093468807__SPLIT_KWANTUNG", ("Lüshun", "Lüshunkou", "Ryojun", "旅顺口")),
    "wuchang": ("Wuchang", "武昌", "CN", 114.306, 30.55,
                "CN_CITY_17275852B52250123531455__SPLIT_EAST", ("Wu-ch'ang",)),
    "hanyang": ("Hanyang", "汉阳", "CN", 114.26, 30.55,
                "CN_CITY_17275852B52250123531455__SPLIT_WEST", ("Han-yang",)),
    "mienyang": ("Mienyang", "沔阳", "CN", 113.23, 30.2,
                 "CN_CITY_17275852B60855200621799", ("Miancheng", "沔城")),
    "haichow": ("Haichow", "海州", "CN", 119.16, 34.57,
                "CN_CITY_17275852B45836875085514", ("Haizhou", "Donghai", "东海县")),
}


def town_id(key):
    return f"CITY::historical::{key}"


def additional_towns(scenario_id):
    records = {}
    for key, (en, zh, country, lon, lat, host, aliases) in EXTRA_TOWNS.items():
        if scenario_id not in HOI4 and not (scenario_id == TNO and key == "petsamo"):
            continue
        cid = town_id(key)
        records[cid] = {
            "city_id": cid, "stable_key": f"id::{cid}", "add_city": True,
            "name_en": en, "name_zh": zh, "display_name": {"en": en, "zh": zh},
            "country_code": country, "lon": lon, "lat": lat, "host_feature_id": host,
            "base_tier": "regional" if key in {"wuchang", "port_arthur"} else "minor",
            "aliases": [en, zh, *aliases],
        }
    if scenario_id == TNO:
        for cid, site in tno_places()["additional_towns"].items():
            en, zh = site["en"], site["zh"]
            records[cid] = {
                "city_id": cid, "stable_key": f"id::{cid}", "add_city": True,
                "name_en": en, "name_zh": zh, "display_name": {"en": en, "zh": zh},
                "country_code": site["country_code"], "lon": site["lon"], "lat": site["lat"],
                "host_feature_id": site["host_feature_id"], "base_tier": "minor", "aliases": [en, zh],
            }
    return records


def place_labels(scenario_id, feature_ids=()):
    """One source of period labels for both capital repair and city refresh."""
    parcel_labels, town_labels, hidden = reviewed_labels(scenario_id, feature_ids)
    names = {cid: (label["en"], label["zh"]) for cid, label in town_labels.items()}
    names[gn(540771)] = ("Kronstadt", "喀琅施塔得")
    if scenario_id == RCW:
        hidden.add(ne(1159148127))  # Amderma was founded in 1933.
    else:
        names[ne(1159148127)] = ("Amderma", "阿姆杰尔马")
    if scenario_id in (*HOI4, TNO):
        names.update(TAIWAN_NAMES)
    if scenario_id == TNO:
        reviewed = tno_places()
        # Suppress only the reviewed neighbourhoods and later towns in this
        # edition. Praga retains a marker on the opposite bank of Warsaw.
        hidden.update(reviewed["hidden_cities"])
        parcel_labels.update({fid: label for fid, label in reviewed["parcels"].items() if fid in feature_ids})
        names.update({cid: (label["en"], label["zh"]) for cid, label in reviewed["cities"].items()})
        names.update({
            gn(1538636): ("Novouralsk", "新乌拉尔斯克"),
            gn(463082): ("Zhigulyovsk", "日古廖夫斯克"),
            ne(1159128877): ("Naberezhnye Chelny", "卡马河畔切尔尼"),
            ne(1159137677): ("Stavropol-na-Volge", "伏尔加河畔斯塔夫罗波尔"),
            ne(1159128869): ("Novosamarovsk", "新萨马拉夫斯克"),
            ne(1159139117): ("Krasnokamsk", "克拉斯诺卡姆斯克"),
            ne(1159137545): ("Slobodskoy", "斯洛博茨科伊"),
            ne(1159148123): ("Birsk", "比尔斯克"),
            gn(468082): ("Yelabuga", "叶拉布加"),
            ne(1159137497): ("Asha", "阿沙"),
            gn(478071): ("Ust-Katav", "乌斯季卡塔夫"),
        })
    return parcel_labels, names, hidden


def apply_place_rules(payload, cities, feature_ids, *, scenario_id, protected_cities=()):
    """Patch existing city records without changing capital choice."""
    entries = payload["cities"]
    for cid, entry in additional_towns(scenario_id).items():
        if entry["host_feature_id"] in feature_ids:
            entries[cid] = entry
    capitals = set(payload.get("capitals_by_tag", {}).values())
    parcel_labels, names, hidden = place_labels(scenario_id, feature_ids)
    duplicates = NORTHERN_DUPLICATES if scenario_id == RCW else DUPLICATES
    if scenario_id == TNO:
        # The reviewed capital and the VP already use the second source.
        duplicates = {**duplicates, ne(1159150561): gn(694423), gn(2121052): ne(1159146767)}
    hidden.update(duplicate for duplicate, keep in duplicates.items() if keep in cities)
    protected = capitals | set(protected_cities)
    if scenario_id in HOI4:
        hidden.add(gn(7601921))  # Zhongxing New Village, founded in the 1950s
    if scenario_id in (*HOI4, TNO):
        hidden.add(gn(12747063))  # New Territories is a region, not a city
    vp_aliases = {
        vp["city_id"]: vp["name"] for vp in tno_places()["victory_points"]
    } if scenario_id == TNO else {}
    extra_aliases = tno_places()["city_aliases"] if scenario_id == TNO else {}
    hosts = city_hosts(scenario_id)
    for city_id in sorted(hosts.keys() | names.keys() | hidden | vp_aliases.keys()):
        if city_id not in cities:
            continue
        city = cities[city_id]
        existing = entries.get(city_id)
        entry = dict(existing or {"city_id": city_id, "stable_key": city["stable_key"]})
        host = hosts.get(city_id)
        if host in feature_ids and host != (entry.get("host_feature_id") or city.get("host_feature_id")):
            entry["host_feature_id"] = host
        point = marker_point(city_id, scenario_id)
        if point and host in feature_ids:
            entry["host_feature_id"] = host
            entry["lon"], entry["lat"] = point
        if city_id in names:
            en, zh = names[city_id]
            previous = entry.get("display_name") or {}
            entry["display_name"] = {"en": en, "zh": zh}
            aliases = [en, zh, city["name_en"], city.get("name_zh"), *previous.values(), *entry.get("aliases", [])]
            aliases.extend(extra_aliases.get(city_id, ()))
            entry["aliases"] = list(dict.fromkeys(alias for alias in aliases if alias))
        if city_id in vp_aliases:
            entry["aliases"] = list(dict.fromkeys([*entry.get("aliases", []), vp_aliases[city_id]]))
        if city_id in hidden and city_id not in protected:
            entry["hidden"] = True
        if existing or len(entry) > 2:
            entries[city_id] = entry
    # An earlier, simplified coastline may have forced a city label inland.
    # After the coast is repaired, an explicit override must use the same
    # point as the territory-checked capital, including when no snap remains.
    for tag, hint in payload.get("capital_city_hints", {}).items():
        city_id = hint.get("city_id")
        entry = entries.get(city_id)
        if (hint.get("resolution_method") == "reviewed_capital"
                and payload.get("capitals_by_tag", {}).get(tag) == city_id
                and entry and ("lon" in entry or "lat" in entry)
                and hint.get("host_feature_id") in feature_ids
                and hint.get("lon") is not None and hint.get("lat") is not None):
            entry.update(host_feature_id=hint["host_feature_id"], lon=hint["lon"], lat=hint["lat"])
    return parcel_labels
