"""Build the TNO territorial questions from the published opening map."""

from __future__ import annotations

import argparse
import json
from math import ceil, floor
from pathlib import Path

if __package__:
    from .tno_panel_bounds import panel_bounds
else:
    from tno_panel_bounds import panel_bounds


SCENARIO = Path(__file__).resolve().parents[1] / "data/scenarios/tno_1962"
OUTPUT = SCENARIO / "territorial_questions.json"


def read(name):
    return json.loads((SCENARIO / f"{name}.json").read_text(encoding="utf-8"))


def text(zh, en):
    return {"zh": zh, "en": en}


def build():
    owners = read("owners.by_feature")["owners"]
    cores = read("cores.by_feature")["cores"]
    countries = read("countries")["countries"]
    districts = read("district_groups.manual")["tags"]
    questions = []

    def owned(tag):
        return [feature_id for feature_id, owner in owners.items() if owner == tag]

    def district(tag, key):
        return districts[tag]["districts"][key]["feature_ids"]

    def add(key, group, title, description, tags, ids, source, *, transfer=None):
        if not ids or any(feature_id not in owners or feature_id not in cores for feature_id in ids):
            raise ValueError(f"{key}: missing opening map features")
        if len(set(ids)) != len(ids) or any(tag not in countries for tag in tags):
            raise ValueError(f"{key}: duplicate features or unknown panel tag")
        entry = {
            "id": key,
            "group": group,
            "title": text(*title),
            "description": text(*description),
            "tags": tags,
            "ids": sorted(ids),
            "source": source,
        }
        if transfer:
            origin, target, action = transfer
            if origin not in tags or target not in tags or any(owners[feature_id] != origin for feature_id in ids):
                raise ValueError(f"{key}: transfer does not match opening map")
            entry.update({"from": origin, "target": target, "action": text(*action)})
        questions.append(entry)

    add(
        "panama_canal", "panama", ("巴拿马运河区", "Panama Canal Zone"),
        (
            "开局由美国下属的运河区管理。原作谈判允许将运河移交给巴拿马。本方案涵盖项目中运河区的全部两块地。",
            "The US-administered Canal Zone holds the canal at the opening. The mod's negotiation can hand it to Panama. The option covers both Canal Zone parcels on this map.",
        ),
        ["USA", "PAN", "PCZ"], owned("PCZ"),
        "TNO 1.10.0c · history/states/685-Panama Canal.txt · events/TNO_Panama.txt (PAN_forpol.4)",
        transfer=("PCZ", "PAN", ("移交巴拿马", "Transfer to Panama")),
    )
    add(
        "kwantung", "kwantung", ("关东州与大连", "Kwantung and Dalian"),
        (
            "日本直接控制关东州，项目将两块地列为满洲核心。原作第 810 州还列有日本核心。",
            "Japan administers Kwantung directly and both map parcels are Manchukuo cores. The mod also lists Japan as a core of state 810.",
        ),
        ["JAP", "MAN"], district("JAP", "kwantung"),
        "TNO 1.10.0c · history/states/810-Kanto-shu.txt · district_groups.manual.json",
    )
    add(
        "hawaii_accords", "pacific", ("夏威夷与檀香山谈判", "Hawaii and the Honolulu Accords"),
        (
            "开局由日本属下的夏威夷占领政府管理。原作协议可将夏威夷交回美国。这里仅移交项目中的五块夏威夷地块。",
            "Japan’s occupation government administers Hawaii at the opening. A mod agreement can return Hawaii to the US. The option covers the five Hawaiian parcels on this map.",
        ),
        ["JAP", "USA", "JHAW"], owned("JHAW"),
        "TNO 1.10.0c · history/states/629-Hawaii.txt · events/TNO_America_NPP.txt (USA.hawaiinegot.12)",
        transfer=("JHAW", "USA", ("移交美国", "Transfer to the United States")),
    )
    add(
        "nordic_frontier", "nordic", ("挪威北部与芬兰北境", "Northern Norway and the Finnish frontier"),
        (
            "挪威北部归德国下属的挪威专员辖区，芬兰掌管拉普兰与穆尔曼尼。原作开局的芬兰具有统一条约组织观察员身份。",
            "Germany's Norwegian administration holds northern Norway. Finland governs Lapland and Muurmanni and has Pakt observer status in the mod at the opening.",
        ),
        ["GER", "FIN", "RKNO"], [
            *district("RKNO", "nordnorge"), *district("FIN", "state_148"), *district("FIN", "state_1359"),
        ],
        "TNO 1.10.0c · history/countries/{GER,FIN} · history/states/{896,1359} · district_groups.manual.json",
    )

    canadian_dependencies = (
        ("BAH", "巴哈马", "Bahamas", "殖民政府", "colonial government"),
        ("BLZ", "伯利兹", "Belize", "殖民地", "colony"),
        ("GUY", "英属圭亚那", "British Guiana", "殖民地", "colony"),
        ("JAM", "牙买加", "Jamaica", "殖民地", "colony"),
        ("TRI", "特立尼达和多巴哥", "Trinidad and Tobago", "殖民地", "colony"),
    )
    for tag, zh, en, zh_kind, en_kind in canadian_dependencies:
        if countries[tag]["parent_owner_tag"] != "CAN":
            raise ValueError(f"{tag}: expected a Canadian dependency")
        add(
            f"canada_{tag.lower()}", "caribbean", (zh, en),
            (
                f"{zh}由当地{zh_kind}管理，开局行政上隶属加拿大。",
                f"The local {en_kind} of {en} answers to Canada at the opening.",
            ),
            ["CAN", tag], owned(tag), "TNO 1.10.0c · history/countries/CAN - Canada.txt · countries.json",
        )

    add(
        "iberia_portugal", "iberia", ("葡萄牙本土", "Mainland Portugal"),
        (
            "开局作为伊比利亚联盟的一部分。这里定位项目定义的葡萄牙本土范围。",
            "Part of the Iberian Union at the opening. The map selection covers the project's mainland Portugal district.",
        ),
        ["IBR", "POR"], district("IBR", "portugal"), "district_groups.manual.json · cores.by_feature.json",
    )
    add(
        "iberia_north_africa", "iberia", ("伊比利亚在北非的直辖地", "Iberian direct rule in North Africa"),
        (
            "摩洛哥与撒哈拉分区由联盟直接管辖。另设政权的摩洛哥和西属阿尔及利亚可以独立查看。",
            "The Union directly administers the Morocco and Sahara district. Morocco and Iberian Algeria have their own separate government entries.",
        ),
        ["IBR"], district("IBR", "marruecos"), "district_groups.manual.json · owners.by_feature.json",
    )
    add(
        "iberia_morocco", "iberia", ("摩洛哥政府", "Moroccan government"),
        (
            "在项目中单列为伊比利亚附属政府。原作将它列为依附国。",
            "The project maps Morocco as a separate government under Iberia. The mod uses the reliant-state level of autonomy.",
        ),
        ["IBR", "MOR"], owned("MOR"), "TNO 1.10.0c · history/countries/IBR - Iberia.txt · countries.json",
    )
    add(
        "iberia_algeria", "iberia", ("西属阿尔及利亚", "Iberian Algeria"),
        (
            "开局为伊比利亚下属的军事政府。",
            "Administered by a military government under Iberia at the opening.",
        ),
        ["IBR", "SLG"], owned("SLG"), "TNO 1.10.0c · history/countries/IBR - Iberia.txt · countries.json",
    )
    iberian_provinces = (
        ("ICVE", "佛得角海外省", "Cape Verde Overseas Province"),
        ("IGUI", "葡属几内亚海外省", "Portuguese Guinea Overseas Province"),
        ("ISTP", "圣多美和普林西比海外省", "São Tomé and Príncipe Overseas Province"),
        ("ITIM", "葡属帝汶海外省", "Portuguese Timor Overseas Province"),
    )
    for tag, zh, en in iberian_provinces:
        if countries[tag]["parent_owner_tag"] != "IBR":
            raise ValueError(f"{tag}: expected an Iberian overseas province")
        add(
            f"iberia_{tag.lower()}", "iberia", (zh, en),
            (
                "项目将此地绘为伊比利亚联盟下属海外省，并同时记录葡萄牙和伊比利亚核心。",
                "The project maps this overseas province under the Iberian Union and records both Portuguese and Iberian cores.",
            ),
            ["IBR", "POR", tag], owned(tag),
            "data/scenario-rules/tno_1962.split_overlay.json · cores.by_feature.json",
        )
    for item, (west, south, east, north) in panel_bounds(read("runtime_topology.topo"), questions):
        unit = 10000
        item["bounds"] = [floor(west * unit) / unit, floor(south * unit) / unit,
                          ceil(east * unit) / unit, ceil(north * unit) / unit]
    return {"version": 1, "questions": questions}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare with the checked-in catalog")
    args = parser.parse_args()
    contents = json.dumps(build(), ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if OUTPUT.read_text(encoding="utf-8") != contents:
            raise SystemExit("TNO territorial questions need regeneration.")
    else:
        OUTPUT.write_text(contents, encoding="utf-8", newline="\n")
    print(f"TNO territorial questions ready: {OUTPUT.name}")


if __name__ == "__main__":
    main()
