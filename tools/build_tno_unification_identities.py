"""Build the 1962 unification identity menu from the local TNO installation.

Only the names and keys of political entities come from the mod. The small
vector ensigns below are independent map symbols, not exported game images.
Run with --mod-root PATH if the 1.10.0c workshop folder is elsewhere.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCENARIO = ROOT / "data/scenarios/tno_1962"
MOD = Path("C:/Program Files (x86)/Steam/steamapps/workshop/content/394360/2438003901")
VERSION = "1.10.0c"
STAGES = ("regional", "superregional", "national")

# Project tags are on the left. KEM and ORE are called RUR and ORN on this map.
# Each tuple carries the bilingual route label, a flag design and the actual
# localization keys selected by TNO_RUS_scripted_effects or the Ural decision.
# A missing stage means there is no corresponding named outcome.
ROUTES = {
    "WRS": [
        ("革命阵线", "Revolutionary Front", "front", "WRS_regional_unifier"),
        ("朱可夫", "Zhukov", "soviet", None, "WRS_RUS", "WRS_USSR_zhukov"),
        ("图哈切夫斯基", "Tukhachevsky", "front", None, "WRS_RUS_tukha", "WRS_USSR_tukha"),
    ],
    "KOM": [
        ("议会共和派", "Parliamentary republic", "republic", "KOM_REGIONAL_REPUBLIC", "KOM_RUSSIA_REPUBLIC", "KOM_RUSSIA_REPUBLIC"),
        ("苏斯洛夫", "Suslov", "soviet", "KOM_REGIONAL_SUSLOV", "KOM_RUSSIA_SUSLOV", "KOM_RUSSIA_SUSLOV"),
        ("布哈林娜", "Bukharina", "socialist", "KOM_REGIONAL_BUKHARINA", "KOM_RUSSIA_BUKHARINA", "KOM_RUSSIA_BUKHARINA"),
        ("日丹诺夫", "Zhdanov", "federation", "KOM_REGIONAL_ZHDANOV", "KOM_RUSSIA_ZHDANOV", "KOM_RUSSIA_ZHDANOV"),
        ("斯大林娜", "Stalina", "reconstruction", "KOM_REGIONAL_STALINA", "KOM_RUSSIA_STALINA", "KOM_RUSSIA_STALINA"),
        ("谢罗夫", "Serov", "national-soviet", "KOM_REGIONAL_SEROV", "KOM_RUSSIA_SEROV", "KOM_RUSSIA_SEROV"),
        ("沙法列维奇", "Shafarevich", "republic", "KOM_REGIONAL_SHAFAREVICH", "KOM_RUSSIA_SHAFAREVICH", "KOM_RUSSIA_SHAFAREVICH"),
        ("古米廖夫", "Gumilyov", "eurasia", "KOM_REGIONAL_GUMILYOV", "KOM_RUSSIA_GUMILYOV", "KOM_RUSSIA_GUMILYOV"),
        ("塔博里茨基", "Taboritsky", "regency", "KOM_REGIONAL_TABORITSKY", "KOM_RUSSIA_TABORITSKY", "KOM_RUSSIA_TABORITSKY"),
    ],
    "VYT": [("罗曼诺夫复辟", "Romanov restoration", "empire", "VYT_regional_unifier", "VYT_RUS", "VYT_RUS")],
    "SAM": [
        ("临时委员会", "Provisional commissariat", "saltire", "SAM_regional_unifier"),
        ("共和派", "Republic", "republic", None, "SAM_RUS", "SAM_RUS"),
        ("国家派", "Russian State", "saltire", None, "SAM_RUS_fascism", "SAM_RUS_fascism"),
    ],
    "GAY": [("圣乔治骑士团", "Order of Saint George", "order", "GAY_regional_unifier", "GAY_RUS", "GAY_RUS")],
    "PRM": [
        ("瓦格纳", "Vagner", "perm", "PRM_regional_unifier", "PRM_RUS", "PRM_RUS"),
        ("韦利米尔", "Velimir", "boreal", "PRM_hyperborea_regional", "PRM_hyperborea_RUS", "PRM_hyperborea_RUS"),
    ],
    "VOL": [("中立区", "Neutral zone", "neutral", "VOL_regional_unifier")],
    "OMS": [("鄂木斯克临时政府", "Omsk authority", "omsk", "OMS_regional_unifier", "OMS_POTEMKIN_RUS", "OMS_POTEMKIN_RUS")],
    "TYM": [("秋明苏维埃", "Tyumen Soviet", "soviet", "TYM_regional_unifier", "TYM_RUS", "TYM_RUS")],
    "SVR": [
        ("乌拉尔军区", "Ural Military District", "urals", "SVR_regional_unifier", "SVR_RUS", "SVR_RUS"),
        ("叶利钦", "Yeltsin", "republic", "SVR_republic", "SVR_RUS_YELTSIN", "SVR_RUS_YELTSIN"),
    ],
    "TOM": [
        ("十二月党人", "Decembrists", "siberia", "TOM_regional_unifier", "TOM_SIB", "TOM_RUS"),
        ("人文主义者", "Humanists", "commonwealth", "TOM_HUM_regional_unifier", "TOM_HUM_SIB", "TOM_RUS_HUMANIST"),
        ("现代主义者", "Modernists", "modernist", "TOM_MOD_regional_unifier", "TOM_MOD_SIB", "TOM_RUS_MODERNIST"),
        ("巴士底派", "Bastillards", "bastillard", "TOM_BAS_regional_unifier", "TOM_BAS_SIB", "TOM_RUS_BASTILLARD"),
    ],
    "NOV": [("新西伯利亚联邦", "Novosibirsk federation", "federal", "NOV_regional_unifier", "NOV_SIB", "NOV_RUS")],
    "RUR": [("留里克王朝", "Rurik dynasty", "kingdom", "KEM_regional_unifier", "KEM_SIB", "KEM_RUS")],
    "KRS": [("西伯利亚共和派", "Siberian republic", "siberia", "KRS_regional_unifier")],
    "SBA": [("自由地区", "Free Territory", "free", "SBA_regional_unifier", "SBA_SIB", "SBA_RUS")],
    "PRC": [("人民革命委员会", "People’s Revolutionary Council", "front", "PRC_regional_unifier", "PRC_SIB", "PRC_RUS")],
    "IRK": [("伊尔库茨克苏维埃", "Irkutsk Soviet", "soviet", "IRK_regional_unifier", "IRK_SIB", "IRK_RUS")],
    "BRY": [("萨布林", "Sablin", "socialist", "BRY_regional_unifier", "BRY_SIB", "BRY_RUS")],
    "CHT": [("赤塔皇室", "Imperial Chita", "empire", "CHT_regional_unifier", "CHT_SIB", "CHT_RUS")],
    "AMR": [("阿穆尔国民派", "Amur nationalists", "amur", "AMR_regional_unifier", "AMR_SIB", "AMR_RUS")],
    "MAG": [
        ("民族共和派", "National republic", "pacific", "MAG_regional_unifier", "MAG_SIB", "MAG_RUS"),
        ("韦贝尔", "WerBell", "states", "MAG_WA_regional_unifier", "MAG_WA_SIB", "MAG_WA_RUS"),
    ],
    "OMO": [("亚历山大·缅", "Alexander Men", "mandate", "OMO_regional_unifier", "OMO_SIB", "OMO_RUS")],
    "ORN": [
        ("联合公社", "United communes", "communes", "ORE_regional_unifier_socialist"),
        ("自治苏维埃", "Autonomous Soviet", "socialist", "ORE_regional_unifier_communist"),
        ("共和国", "Republic", "urals", "ORE_regional_unifier_paternalism"),
    ],
    "MGN": [("南乌拉尔自治州", "Autonomous oblast", "urals", "MGN_regional_unifier")],
    "ORS": [("奥尔斯克", "Orsk", "orsk", "DIR_BEST")],
}

CHINESE_NAMES = {
    "West Russian Revolutionary Front": "西俄罗斯革命阵线",
    "West Russian Republic": "西俄罗斯共和国",
    "West Russian Soviet Republic": "西俄罗斯苏维埃共和国",
    "West Russian Soviet Federation": "西俄罗斯苏维埃联邦",
    "West Russian Reconstruction Government": "西俄罗斯重建政府",
    "West Russian National Soviet Republic": "西俄罗斯民族苏维埃共和国",
    "Eurasian Provisional Authority": "欧亚临时政府",
    "Imperial Regency of Western Russia": "西俄罗斯帝国摄政政府",
    "Sovereignty of Western Russia": "西俄罗斯君主国",
    "Provisional Commissariat of Western Russia": "西俄罗斯临时委员会",
    "State of the Order of Saint George": "圣乔治骑士团国",
    "Purified Aryan Brotherhood": "纯化雅利安兄弟会",
    "Neutral Zone of Western Russia": "西俄罗斯中立区",
    "West Siberian Provisional Authority": "西西伯利亚临时政府",
    "West Siberian People's Republic": "西西伯利亚人民共和国",
    "Ural Military District": "乌拉尔军区",
    "West Siberian Republic": "西西伯利亚共和国",
    "Central Siberian Republic": "中西伯利亚共和国",
    "Commonwealth of Siberia": "西伯利亚邦联",
    "Central Siberian Federation": "中西伯利亚联邦",
    "Grand Principality of Central Siberia": "中西伯利亚大公国",
    "Republic of Siberia": "西伯利亚共和国",
    "Siberian Free Territory": "西伯利亚自由地区",
    "Provisionary Central Siberian Revolutionary Council": "中西伯利亚临时革命委员会",
    "Far Eastern Soviet Socialist Republic": "远东苏维埃社会主义共和国",
    "Far Eastern Soviet Republic": "远东苏维埃共和国",
    "Far Eastern Imperial Realm": "远东帝国",
    "All-Russian Government of the Far East": "远东全俄政府",
    "Siberian National Republic": "西伯利亚民族共和国",
    "United States of Siberia": "西伯利亚合众国",
    "Divine Mandate of Siberia": "西伯利亚神授领",
    "United Communes of Orenburg and the Southern Urals": "奥伦堡与南乌拉尔联合公社",
    "Orenburg Autonomous Soviet Socialist Republic": "奥伦堡苏维埃社会主义自治共和国",
    "Republic of Orenburg": "奥伦堡共和国",
    "The Southern Ural Autonomous Oblast": "南乌拉尔自治州",
    "Dirlewanger's Realm": "迪尔旺格领地",
    "Siberian Republic": "西伯利亚共和国",
    "Siberian Federation": "西伯利亚联邦",
    "Kingdom of Siberia": "西伯利亚王国",
    "Siberian Revolutionary Command": "西伯利亚革命司令部",
    "Siberian Soviet Socialist Republic": "西伯利亚苏维埃社会主义共和国",
    "Siberian Socialist Republic": "西伯利亚社会主义共和国",
    "Siberian Empire": "西伯利亚帝国",
    "Siberian National State": "西伯利亚民族国",
    "Union of Soviet Socialist Republics": "苏维埃社会主义共和国联盟",
    "Federation of Soviet Socialist Republics": "苏维埃社会主义共和国联邦",
    "Russian Republic": "俄罗斯共和国",
    "Russian Reconstruction Government": "俄罗斯重建政府",
    "Russian National Soviet Republic": "俄罗斯民族苏维埃共和国",
    "State of Eurasia": "欧亚国",
    "Holy Russian Empire": "神圣俄罗斯帝国",
    "Russian Empire": "俄罗斯帝国",
    "Russian State": "俄罗斯国",
    "Holy State of Russia": "俄罗斯圣国",
    "Russkiy Reykh": "罗斯国",
    "Hyperborea": "海波瑞尔",
    "Russian National Reclamation Government": "俄罗斯民族复兴政府",
    "Russian People's Union": "俄罗斯人民联盟",
    "Russian Federative Republic": "俄罗斯联邦共和国",
    "Republic of Russia": "俄罗斯共和国",
    "Commonwealth of Russia": "俄罗斯邦联",
    "Russian Federation": "俄罗斯联邦",
    "Kingdom of Rus": "罗斯王国",
    "Russian Free Territory": "俄罗斯自由地区",
    "Russian National State": "俄罗斯民族国",
    "Russian National Republic": "俄罗斯民族共和国",
    "United States of Russia": "俄罗斯合众国",
    "Divine Mandate of Russia": "俄罗斯神授领",
}

# Capital choices are editorial alternatives from the same region. In
# zhukov.27, states 214, 397 and 400 correspond to WRS, KOM and VYT.
CAPITAL_POOLS = (
    ("WRS KOM VYT SAM GAY VOL PRM", "WRS KOM VYT"),
    ("TYM OMS SVR", "OMS SVR TYM"),
    ("TOM NOV SBA PRC RUR KRS", "TOM NOV KRS"),
    ("IRK AMR BRY CHT MAG OMO", "IRK CHT BRY"),
    ("MGN ORN ORS", "ORN MGN ORS"),
)

WHITE, BLUE, RED, GOLD = "#fcf9ec", "#1e4d91", "#c62535", "#f5c83d"
NAVY, BLACK, GREEN = "#122840", "#161a20", "#128153"


def bands(*colors):
    step = 60 // len(colors)
    return "".join(
        f'<rect y="{i * step}" width="100" height="{step}" fill="{color}"/>'
        for i, color in enumerate(colors)
    )


def star(x=18, y=16, color=GOLD, size=1):
    return (
        f'<path transform="translate({x} {y}) scale({size})" fill="{color}" '
        'd="M0 -11 2.6 -3.6 10.5 -3.4 4.2 1.4 6.5 8.9 0 4.5 -6.5 8.9 -4.2 1.4 -10.5 -3.4 -2.6 -3.6Z"/>'
    )


def disc(color, radius=14):
    return f'<circle cx="50" cy="30" r="{radius}" fill="{color}"/>'


def cross(color):
    return f'<path fill="{color}" d="M43 5h14v16h14v13H57v21H43V34H29V21h14Z"/>'


def pennant(color):
    return f'<path fill="{color}" d="M0 0 43 30 0 60Z"/>'


def crown(color):
    return f'<path fill="{color}" d="M32 20 43 28 50 16 57 28 68 20 63 38H37ZM37 40H63V44H37Z"/>'


FLAGS = {
    "front": bands(RED) + '<path fill="#732134" d="M0 43H100V56H0Z"/>' + star(),
    "soviet": (
        bands(RED) + star(19, 8, size=.48) + star(19, 8, RED, .26)
        + f'<path fill="{GOLD}" d="M20 13Q35 25 24 32Q18 36 12 31L8 35L6 33L11 28L13 27Q21 34 26 26Q29 21 20 13Z"/>'
        + f'<path fill="{GOLD}" d="M9 21L16 14L22 15L18 19L31 32L28 35L15 22L12 25Z"/>'
    ),
    "socialist": bands(RED) + '<path fill="#60bbe0" d="M0 42H100V51H0Z"/>' + star(),
    "republic": bands(WHITE, BLUE, RED),
    "federation": bands(RED) + disc(GOLD) + star(50, 30, RED),
    "reconstruction": bands(WHITE, NAVY, RED) + disc(GOLD, 11) + star(50, 30, NAVY, .75),
    "national-soviet": bands(RED, WHITE, RED) + disc(BLACK, 13) + star(50, 30),
    "eurasia": bands("#284e42") + disc(GOLD, 18) + disc("#284e42", 14) + star(50, 30),
    "regency": bands("#4b2a60") + cross(GOLD),
    "empire": bands(BLACK, GOLD, WHITE) + crown(BLACK),
    "saltire": bands(WHITE) + f'<path d="M0 0 100 60M0 60 100 0" stroke="{BLUE}" stroke-width="10"/>',
    "order": bands(WHITE) + cross(RED),
    "perm": bands(BLACK, WHITE, RED),
    "boreal": bands("#37778d", WHITE) + '<path fill="#234663" d="M16 45 39 17 50 30 60 20 84 45Z"/>',
    "neutral": bands(WHITE, "#4e94b0", WHITE),
    "omsk": bands(BLACK) + '<path fill="#d8a944" d="M0 4H100V9H0ZM0 51H100V56H0Z"/>' + star(50, 30, WHITE, 1.45),
    "urals": bands(NAVY, WHITE, "#13896e") + pennant(BLUE) + star(16, 30, WHITE, .8),
    "siberia": bands(WHITE, GREEN),
    "commonwealth": bands(WHITE, "#158364", WHITE) + disc("#158364", 16) + star(50, 30, WHITE),
    "modernist": bands(WHITE, BLUE, GREEN) + pennant(NAVY),
    "bastillard": bands(GREEN, WHITE, GREEN) + disc(NAVY) + star(50, 30, WHITE),
    "federal": bands(WHITE, BLUE, RED) + pennant(NAVY) + star(16, 30, WHITE, .8),
    "kingdom": bands("#123c60") + crown(GOLD),
    "free": bands(BLACK) + '<path fill="#9b1932" d="M0 0H100L0 60Z"/>',
    "amur": bands(GOLD, BLACK, WHITE),
    "pacific": bands(WHITE, BLUE, RED) + pennant(WHITE) + star(14, 30, BLUE, .8),
    "states": bands(*([RED, WHITE] * 5)) + f'<rect width="43" height="30" fill="{NAVY}"/>' + star(21, 15, WHITE),
    "mandate": bands("#145982") + cross(WHITE),
    "communes": bands(RED, BLACK) + star(50, 30),
    "orsk": bands("#533b39", WHITE, BLACK),
}


def read_names(mod_root):
    if f'version="{VERSION}"' not in (mod_root / "descriptor.mod").read_text(encoding="utf-8-sig"):
        raise ValueError(f"Expected TNO {VERSION}. Review the identity keys before updating.")
    localization = mod_root / "localisation/english/TNO_Russia_cosmetic_l_english.yml"
    entries = re.findall(r'^\s*(\w+):\d*\s*"([^"]*)"', localization.read_text(encoding="utf-8-sig"), re.M)
    return dict(entries)


def capital_choices(tag, overrides, base_cities, owners):
    pool = next(names.split() for group, names in CAPITAL_POOLS if tag in group.split())
    capitals = []
    for origin in dict.fromkeys([tag, *pool]):
        city_id = overrides["capitals_by_tag"][origin]
        entry = overrides["cities"][city_id]
        feature_id = entry["host_feature_id"]
        if owners.get(feature_id) != origin or entry.get("hidden"):
            raise ValueError(f"Invalid opening capital of {origin}: {city_id} / {feature_id}")
        name = entry.get("display_name")
        if not name:
            city = base_cities[city_id]
            name = {"zh": city["name_zh"], "en": city["name_en"]}
        if tag == "WRS" and origin == "VYT":
            name = {"zh": "雷科夫（维亚特卡）", "en": "Rykov (Vyatka)"}
        capitals.append({"cityId": city_id, "name": name, "featureId": feature_id})
    return capitals


def build_catalog(names):
    def read(path):
        return json.loads(path.read_text(encoding="utf-8-sig"))

    overrides = read(SCENARIO / "city_overrides.json")
    owners = read(SCENARIO / "owners.by_feature.json")["owners"]
    cities = {
        item["properties"]["city_id"]: item["properties"]
        for item in read(ROOT / "data/world_cities.geojson")["features"]
    }
    by_tag = {}
    for tag, routes in ROUTES.items():
        capitals = capital_choices(tag, overrides, cities, owners)
        records = []
        for route_zh, route_en, flag, *keys in routes:
            for stage, key in zip(STAGES, keys):
                if not key:
                    continue
                name = names[key]
                records.append({
                    "id": f"{stage}-{key.lower()}",
                    "stage": stage,
                    "cosmeticTag": key,
                    "route": {"zh": route_zh, "en": route_en},
                    "name": {"zh": CHINESE_NAMES[name], "en": name},
                    "flag": f"data/scenarios/tno_1962/unification_flags/{flag}.svg",
                    "capitals": capitals,
                })
        by_tag[tag] = sorted(records, key=lambda item: STAGES.index(item["stage"]))
    return {"version": 1, "sourceVersion": VERSION, "byTag": by_tag}


def render_flag(body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="100" height="60">{body}</svg>\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mod-root", type=Path, default=MOD)
    args = parser.parse_args()
    catalog = build_catalog(read_names(args.mod_root))
    output = SCENARIO / "unification_flags"
    output.mkdir(exist_ok=True)
    for key, body in FLAGS.items():
        (output / f"{key}.svg").write_text(render_flag(body), encoding="utf-8", newline="\n")
    (SCENARIO / "unification_identities.json").write_text(
        json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n"
    )
    print(f"{len(catalog['byTag'])} starting tags, {sum(map(len, catalog['byTag'].values()))} identities, {len(FLAGS)} flags")


if __name__ == "__main__":
    main()
