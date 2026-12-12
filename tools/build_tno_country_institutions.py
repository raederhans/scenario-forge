"""Publish short country institutions from reviewed TNO 1.10.0c sources.

The authored text is independent of the local mod installation. Current project
districts and capital anchors supply the map geometry used by the panel.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

if __package__:
    from .tno_panel_bounds import panel_bounds
else:
    from tno_panel_bounds import panel_bounds

ROOT = Path(__file__).resolve().parents[1]
SCENARIO = ROOT / "data/scenarios/tno_1962"
OUTPUT_NAME = "country_institutions.json"


def bilingual(zh: str, en: str) -> dict[str, str]:
    return {"zh": zh, "en": en}


def row(label, value, *, tag=None, ids=()):
    result = {"label": bilingual(*label), "value": bilingual(*value)}
    if tag:
        result["tag"] = tag
    if ids:
        result["ids"] = list(ids)
    return result


def seats(label, count):
    return row(label, (f"{count} 席", f"{count} seats"))


def section(label, summary, rows, source):
    return {"label": bilingual(*label), "summary": bilingual(*summary), "rows": rows, "source": source}


def country(title, *sections):
    return {"title": bilingual(*title), "sections": list(sections)}


def load(source: Path):
    return json.loads(source.read_text(encoding="utf-8-sig"))


def build_institutions(scenario_dir: Path = SCENARIO):
    districts = load(scenario_dir / "district_groups.manual.json")["tags"]
    city_assets = load(scenario_dir / "city_overrides.json")
    ownership = load(scenario_dir / "owners.by_feature.json")["owners"]

    def area(code, name):
        return districts[code]["districts"][name]["feature_ids"]

    def capital(code):
        city = city_assets["capitals_by_tag"].get(code)
        record = city_assets["cities"][city] if city else city_assets["capital_city_hints"][code]
        return [record["host_feature_id"]]

    def district_pieces(code, name, prefix):
        pieces = [feature for feature in area(code, name) if feature.startswith(prefix)]
        if not pieces:
            raise ValueError(f"Missing map anchor for {code}/{name}/{prefix}")
        return pieces

    by_tag = {
        "JAP": country(
            ("帝国政治结构", "Institutions of the Empire"),
            section(
                ("帝国议会", "Imperial Diet"),
                ("开局众议院共 465 席，分属四个派系和无党派议员。",
                 "The 465 opening seats in the House of Representatives are divided among four factions and independents."),
                [
                    seats(("保守派 · 井野硕哉", "Conservatives · Ino Hiroya"), 146),
                    seats(("无党派 · 三木武夫", "Independents · Miki Takeo"), 116),
                    seats(("技术官僚派 · 贺屋兴宣", "Technocrats · Kaya Okinori"), 93),
                    seats(("改革派 · 高木惣吉", "Reformists · Takagi Sōkichi"), 80),
                    seats(("尊皇派 · 木户幸一", "Royalists · Kido Kōichi"), 30),
                ],
                "common/scripted_effects/TNO_JAP_Diet_scripted_effects.txt#L2827",
            ),
            section(
                ("皇室与财阀", "Crown and conglomerates"),
                ("皇室代表帝国的延续。大型企业集团在国内经济与共荣圈贸易中握有重要权力。",
                 "The imperial household embodies the state's continuity. Large conglomerates wield influence at home and across the Sphere's trade network."),
                [
                    row(("皇居与中央政府", "Imperial household and central government"), ("东京", "Tōkyō"), ids=capital("JAP")),
                    row(("财阀问题", "The zaibatsu question"), ("安田等大型集团的影响力跨越本土与海外市场。", "Yasuda and other conglomerates operate across the home islands and overseas markets.")),
                    row(("企业主导属地", "Corporate dependency"), ("广东是由企业派系参与治理的属地。", "Corporate blocs participate in the government of Guangdong."), tag="GNG"),
                ],
                "history/countries/JAP - Japan.txt#L531 · localisation/english/TNO_Japan_l_english.yml#L1764 · city_overrides.json",
            ),
            section(
                ("本土以外的机构", "Institutions beyond the home islands"),
                ("项目在地图上分别呈现海外总督府、占领政府和日本直接控制的关东州。",
                 "The project maps overseas governorates and occupation governments separately from directly controlled Kwantung."),
                [
                    row(("台湾总督府", "Government-General of Taiwan"), ("殖民地行政机构", "Colonial administration"), tag="JTWN"),
                    row(("朝鲜总督府", "Government-General of Korea"), ("殖民地行政机构", "Colonial administration"), tag="KOR"),
                    row(("夏威夷占领政府", "Hawaii Occupation Government"), ("项目单列的日方占领政府", "Japanese occupation government represented separately in the project"), tag="JHAW"),
                    row(("关东州", "Kwantung Leased Territory"), ("大连及周边属日本直辖范围。", "Dalian and its surroundings fall under direct Japanese control."), ids=area("JAP", "kwantung")),
                ],
                "countries.json · district_groups.manual.json · history/states/810-Kanto-shu.txt",
            ),
        ),
        "CHI": country(
            ("南京政府的权力范围", "Authority of the Nanjing government"),
            section(
                ("南京中央政府", "Central government"),
                ("以南京为首都的改组政府在原作开局维持一党制。",
                 "The reorganized government in Nanjing opens as a one-party state in the mod."),
                [
                    row(("首都", "Capital"), ("南京", "Nanjing"), ids=capital("CHI")),
                    row(("总统府", "Presidency"), ("高宗武领导改组政府。", "Gao Zongwu leads the reorganized government.")),
                    row(("行政院", "Executive Yuan"), ("行政院院长周佛海主持政府行政。", "Zhou Fohai presides over the Executive Yuan.")),
                ],
                "history/countries/CHI - China.txt#L378 · localisation/english/TNO_China_l_english.yml#L186 · city_overrides.json",
            ),
            section(
                ("地方自治", "Regional autonomy"),
                ("TNO 1.10.0c 在南京之下设置军阀自治政权和西北军事政府。地图上的管辖关系沿用项目开局。",
                 "TNO 1.10.0c places several autonomous warlord governments and a northwestern military government under Nanjing. The map follows the project's opening administration."),
                [
                    row(("晋陕行政公署", "Shanxi"), ("原作军阀自治", "Warlord autonomy in the mod"), tag="SHX"),
                    row(("桂系", "Guangxi Clique"), ("原作军阀自治 · GUX", "Warlord autonomy in the mod · GUX"), tag="GXC"),
                    row(("贵州", "Guizhou"), ("原作军阀自治", "Warlord autonomy in the mod"), tag="GUZ"),
                    row(("云南", "Yunnan"), ("原作军阀自治", "Warlord autonomy in the mod"), tag="YUN"),
                    row(("蒙疆", "Mengjiang"), ("原作军阀自治", "Warlord autonomy in the mod"), tag="MEN"),
                    row(("西北绥靖公署", "Northwest Pacification Commission"), ("原作军事政府 · GAN", "Military government in the mod · GAN"), tag="GMA"),
                ],
                "history/countries/CHI - China.txt#L351 · scenario_builder/hoi4/politics.py · countries.json",
            ),
        ),
        "GNG": country(
            ("广东的企业政治", "Corporate politics in Guangdong"),
            section(
                ("立法会", "Legislative Council"),
                ("开局共有 100 席。民政府集团和四家企业在立法会各有席位。",
                 "The Civil Administration and four corporate blocs share the council's 100 opening seats."),
                [
                    seats(("民政府 · 铃木派", "Civil Administration · Suzuki bloc"), 30),
                    seats(("安田", "Yasuda"), 25),
                    seats(("松下", "Matsushita"), 20),
                    seats(("富士通", "Fujitsu"), 15),
                    seats(("索尼", "Sony"), 10),
                    seats(("长江实业", "Cheung Kong"), 0),
                    seats(("日立", "Hitachi"), 0),
                ],
                "common/on_actions/TNO_Guangdong_on_actions.txt#L133 · common/scripted_effects/TNO_Guangdong_scripted_effects.txt#L9690",
            ),
            section(
                ("三城社群", "Three urban communities"),
                ("原作开局比例按日本侨民、珠人、中国人排列，反映三城的游戏设定。",
                 "The mod's opening shares are listed in order for Japanese expatriates, Zhujin and Chinese residents."),
                [
                    row(("广州", "Guangzhou · Kōshū"), ("30% · 24% · 46%", "30% · 24% · 46%"), ids=capital("GNG")),
                    row(("香港", "Hong Kong"), ("29% · 23% · 48%", "29% · 23% · 48%"), ids=district_pieces("GNG", "hong_kong_macau", "HK_")),
                    row(("澳门", "Macao"), ("33% · 26% · 41%", "33% · 26% · 41%"), ids=district_pieces("GNG", "hong_kong_macau", "MO_")),
                ],
                "common/scripted_effects/TNO_Guangdong_scripted_effects.txt#L919 · city_overrides.json · district_groups.manual.json",
            ),
        ),
        "MAN": country(
            ("满洲的宫廷与军政", "Court and administration in Manchukuo"),
            section(
                ("宫廷与协和会", "Court and Concordia Association"),
                ("皇帝、内阁与协和会构成名义上的国家制度。",
                 "The emperor, cabinet and Concordia Association make up the formal political order."),
                [
                    row(("帝室", "Imperial household"), ("康德皇帝溥仪驻新京。", "Puyi, the Kangde Emperor, is based in Xinjing."), ids=capital("MAN")),
                    row(("政府首脑", "Head of government"), ("阮振铎主持政府。", "Ruan Zhenduo heads the government.")),
                    row(("协和会", "Concordia Association"), ("政权的主要政治组织，连接政府与社会团体。", "The regime's main political organization links the government to civic associations.")),
                ],
                "history/countries/MAN - Manchukuo.txt#L346 · localisation/english/TNO_Manchuria_l_english.yml#L51 · city_overrides.json",
            ),
            section(
                ("关东军与关东州", "Kwantung Army and Territory"),
                ("关东军在原作拥有东北军事指挥权。关东州是项目地图上由日本管辖的独立地段。",
                 "The Kwantung Army holds military command in the northeast in the mod. The project maps Kwantung separately under Japanese administration."),
                [
                    row(("关东军", "Kwantung Army"), ("日本陆军驻满部队，掌握原作的地区军事指挥链。", "The Japanese garrison commands the region's military forces in the mod."), tag="JAP"),
                    row(("关东州", "Kwantung Leased Territory"), ("定位大连及周边，项目将这两个日辖地块记作满洲核心。", "Locate Dalian and its surroundings. The project records these two Japanese-controlled parcels as Manchurian cores."), ids=area("JAP", "kwantung")),
                ],
                "localisation/english/TNO_Manchuria_l_english.yml#L95 · history/states/810-Kanto-shu.txt · cores.by_feature.json",
            ),
        ),
        "IBR": country(
            ("伊比利亚联盟的组成", "Institutions of the Iberian Union"),
            section(
                ("双领袖体制", "Dual leadership"),
                ("佛朗哥与萨拉查分别掌握西班牙和葡萄牙一侧的政治权力，共同维系伊比利亚联盟。",
                 "Franco and Salazar retain their respective Spanish and Portuguese power bases and jointly sustain the Union."),
                [
                    row(("弗朗西斯科·佛朗哥", "Francisco Franco"), ("西班牙领袖，政治中心在马德里。", "Spanish leader, with his political base in Madrid."), ids=capital("IBR")),
                    row(("安东尼奥·德·奥利维拉·萨拉查", "António de Oliveira Salazar"), ("葡萄牙领袖，政治中心在里斯本。", "Portuguese leader, with his political base in Lisbon."), ids=["PT170"]),
                    row(("伊比利亚委员会", "Iberian Council"), ("原作设定中，二人势均力敌时由委员会承担共同代表角色。", "In the mod, the council can represent the Union when the two leaders have equal standing.")),
                ],
                "history/countries/IBR - Iberia.txt#L28 · localisation/english/TNO_Iberia_l_english.yml#L270 · city_overrides.json · district_groups.manual.json",
            ),
            section(
                ("半岛与北非", "Peninsula and North Africa"),
                ("半岛分区与北非的行政安排从项目地图定位。摩洛哥和西属阿尔及利亚在原作使用不同自治等级。",
                 "The locations follow the project's opening map. Morocco and Spanish Algeria use distinct autonomy categories in the mod."),
                [
                    row(("葡萄牙本土", "Mainland Portugal"), ("联盟辖下的葡萄牙分区", "Portuguese district within the Union"), ids=area("IBR", "portugal")),
                    row(("北非直辖地", "Direct holdings in North Africa"), ("联盟直辖的摩洛哥与撒哈拉分区", "Moroccan and Saharan districts administered by the Union"), ids=area("IBR", "marruecos")),
                    row(("摩洛哥", "Morocco"), ("原作依附自治", "Reliant autonomy in the mod"), tag="MOR"),
                    row(("西属阿尔及利亚", "Spanish Algeria"), ("原作军事政府", "Military government in the mod"), tag="SLG"),
                ],
                "history/countries/IBR - Iberia.txt#L322 · district_groups.manual.json",
            ),
            section(
                ("葡萄牙海外省", "Portuguese overseas provinces"),
                ("项目将四个葡萄牙海外省作为伊比利亚联盟下属政权单列。",
                 "The project represents four Portuguese overseas provinces as separate administrations under the Union."),
                [
                    row(("佛得角", "Cape Verde"), ("大西洋海外省", "Atlantic overseas province"), tag="ICVE"),
                    row(("葡属几内亚", "Portuguese Guinea"), ("西非海外省", "West African overseas province"), tag="IGUI"),
                    row(("圣多美和普林西比", "São Tomé and Príncipe"), ("几内亚湾海外省", "Gulf of Guinea overseas province"), tag="ISTP"),
                    row(("葡属帝汶", "Portuguese Timor"), ("东南亚海外省", "Southeast Asian overseas province"), tag="ITIM"),
                ],
                "countries.json",
            ),
        ),
        "CAN": country(
            ("加拿大的自治领体制", "Institutions of the Canadian Dominion"),
            section(
                ("王室与联邦", "Crown and federation"),
                ("原作开局，英国本土的政局使加拿大王室地位与宪制安排相互牵连。",
                 "At the opening, the government in Britain complicates Canada's relationship with the Crown and its constitution."),
                [
                    row(("王室流亡", "Crown in exile"), ("加拿大承认流亡中的伊丽莎白二世。", "Canada recognizes Elizabeth II in exile.")),
                    row(("宪制僵局", "Constitutional impasse"), ("宪法仍由伦敦掌握，下议院与各省对新安排难以达成一致。", "The constitution remains in London. The Commons and the provinces struggle to agree on a settlement.")),
                    row(("魁北克", "Québec"), ("法语省份要求联邦平等看待其语言、文化与政治诉求。", "The francophone province presses Ottawa for equal recognition of its language, culture and political interests."), ids=area("CAN", "quebec")),
                ],
                "localisation/english/TNO_Canada_l_english.yml#L123 · district_groups.manual.json",
            ),
            section(
                ("接管的海外领地", "Overseas administrations"),
                ("英国失势后，加拿大接管若干加勒比和大西洋领地。项目将部分辖区单列为政府。",
                 "Canada takes responsibility for Caribbean and Atlantic territories after Britain's decline. The project represents some as separate administrations."),
                [
                    row(("牙买加", "Jamaica"), ("加勒比殖民地", "Caribbean colony"), tag="JAM"),
                    row(("巴哈马", "The Bahamas"), ("项目单列的殖民政府", "Separately mapped colonial government"), tag="BAH"),
                    row(("英属洪都拉斯", "British Honduras"), ("项目标签 BLZ，位于中美洲。", "Central American territory represented by the BLZ tag."), tag="BLZ"),
                    row(("英属圭亚那", "British Guiana"), ("南美洲北岸殖民地", "Colony on the northern coast of South America"), tag="GUY"),
                    row(("特立尼达和多巴哥", "Trinidad and Tobago"), ("加勒比殖民地", "Caribbean colony"), tag="TRI"),
                    row(("南大西洋", "South Atlantic"), ("福克兰群岛、南乔治亚岛和圣赫勒拿", "Falklands, South Georgia and Saint Helena"), ids=area("CAN", "south_atlantic")),
                ],
                "localisation/english/TNO_Canada_l_english.yml#L131 · countries.json · district_groups.manual.json",
            ),
        ),
        "BRA": country(
            ("巴西的政治结构", "Brazilian political institutions"),
            section(
                ("行政权力", "Executive power"),
                ("洛特和夸德罗斯分别担任总统和副总统，原作把二人的政治影响力设为独立变量。",
                 "Lott and Quadros hold the presidency and vice presidency. The mod tracks their political influence separately."),
                [
                    row(("总统洛特", "President Lott"), ("开局影响力 55% · 恩里克·特谢拉·洛特", "55% opening influence · Henrique Teixeira Lott")),
                    row(("副总统夸德罗斯", "Vice President Quadros"), ("开局影响力 45% · 雅尼奥·夸德罗斯", "45% opening influence · Jânio Quadros")),
                    row(("联邦首都", "Federal capital"), ("巴西利亚所在的项目地块", "Project parcel containing Brasília"), ids=capital("BRA")),
                ],
                "history/countries/BRA - Brazil.txt#L84 · localisation/english/TNO_Brazil_l_english.yml#L551 · city_overrides.json",
            ),
            section(
                ("卡宴军事行政区", "Military administration in Cayenne"),
                ("原作把卡宴列为巴西下属军事政府。项目以单独政权呈现这片管辖区。",
                 "The mod places Cayenne under a military government subordinate to Brazil. The project maps that administration separately."),
                [
                    row(("圭亚那—卡宴", "Guiana-Cayenne"), ("巴西军事行政区", "Brazilian military administration"), tag="GUC"),
                    row(("管理形式", "Administrative category"), ("原作自治类型为军事政府，由巴西担任上级。", "The opening military-government autonomy type names Brazil as the superior authority.")),
                ],
                "history/countries/BRA - Brazil.txt#L48 · countries.json",
            ),
        ),
        "SAF": country(
            ("南非的王室与保护地", "South Africa's Crown and protectorates"),
            section(
                ("王位与国内政治", "Throne and domestic politics"),
                ("开局保留君主制，王位自乔治六世去世后空悬。王位归属与冷战中立相互牵连。",
                 "The opening monarchy has had a vacant throne since George VI's death. The succession question is tied to Cold War neutrality."),
                [
                    row(("王位归属", "Succession question"), ("政府尚未承认伊丽莎白二世或爱德华八世。", "The government has recognized neither Elizabeth II nor Edward VIII.")),
                    row(("非洲人国民大会", "African National Congress"), ("要求平等权利与自决。", "Calls for equal rights and self-determination.")),
                    row(("国民党", "National Party"), ("布尔政治是国内反对力量的一支。", "Afrikaner politics is one of the domestic opposition currents.")),
                ],
                "history/countries/SAF - South Africa.txt#L62 · localisation/english/TNO_South_Africa_l_english.yml#L61",
            ),
            section(
                ("保护地", "Protectorates"),
                ("项目把南非本土以外的三个保护地分别表示为附属政权。",
                 "The project maps three protectorates outside South Africa proper as separate dependencies."),
                [
                    row(("贝专纳保护地", "Bechuanaland Protectorate"), ("南非保护地", "South African protectorate"), tag="BTS"),
                    row(("巴苏陀兰保护地", "Basutoland Protectorate"), ("南非保护地", "South African protectorate"), tag="LTH"),
                    row(("斯威士兰保护地", "Swaziland Protectorate"), ("南非保护地", "South African protectorate"), tag="SWZ"),
                ],
                "countries.json · district_groups.manual.json",
            ),
        ),
        "GER": country(
            ("德国的中央与殖民行政", "German central and colonial administration"),
            section(
                ("中央权力", "Central authorities"),
                ("开局以元首为核心。党务和内阁、经济与安全事务分属不同掌权者。",
                 "The opening regime centers on Hitler, with party and cabinet, economic and security portfolios held by different officials."),
                [
                    row(("党与内阁", "Party and cabinet"), ("马丁·鲍曼担任政府首脑。", "Martin Bormann is head of government.")),
                    row(("经济与安全", "Economics and security"), ("阿尔伯特·施佩尔负责经济，赫尔曼·戈林负责安全事务。", "Albert Speer holds the economic portfolio and Hermann Göring the security portfolio.")),
                    row(("中央政府驻地", "Seat of the central government"), ("日耳曼尼亚", "Germania"), ids=capital("GER")),
                ],
                "history/countries/GER - Germany.txt#L179 · city_overrides.json",
            ),
            section(
                ("东方行政层次", "Eastern administrations"),
                ("项目中的保护国分区、总督府与专员辖区，分别映射不同的帝国行政形式。",
                 "The protected district, General Government and commissariats represent distinct forms of imperial administration on the project map."),
                [
                    row(("波希米亚和摩拉维亚", "Bohemia and Moravia"), ("项目列为德国控制区内的保护国分区。", "Mapped as a protectorate district within German-controlled territory."), ids=area("GER", "protektorat_boehmen_maehren")),
                    row(("波兰总督府", "General Government"), ("原作归为一体化专员辖区。", "Classified as an integrated commissariat in the mod."), tag="RKP"),
                    row(("乌克兰专员辖区", "Reichskommissariat Ukraine"), ("原作归为自治专员辖区。", "Classified as an autonomous commissariat in the mod."), tag="RKU"),
                    row(("莫斯科维恩专员辖区", "Reichskommissariat Moskowien"), ("原作归为自治专员辖区。", "Classified as an autonomous commissariat in the mod."), tag="RKM"),
                ],
                "history/countries/GGN - General Gouvernment.txt · history/countries/UKR - Ukraine.txt · history/countries/MCW - Moskowien.txt · district_groups.manual.json",
            ),
        ),
        "USA": country(
            ("美国的联邦政治", "Federal politics of the United States"),
            section(
                ("联邦政府与联盟", "Federal government and coalitions"),
                ("开局总统与副总统分属不同党派，共民联盟和全国进步盟约构成两大政治阵线。",
                 "The opening president and vice president come from different parties. The RDC and NPP organize the main political blocs."),
                [
                    row(("白宫与国会", "White House and Congress"), ("共和党总统尼克松与民主党副总统肯尼迪在华盛顿共事。", "Republican President Richard Nixon and Democratic Vice President John F. Kennedy serve in Washington."), ids=area("USA", "federal_district")),
                    row(("共民联盟", "Republican–Democratic Coalition"), ("共和党与民主党组成的执政联盟。", "The governing coalition unites the Republicans and Democrats.")),
                    row(("全国进步盟约", "National Progressive Pact"), ("反对联盟包含进步派和民族主义派等派系。", "The opposition pact includes progressive and nationalist caucuses.")),
                ],
                "history/countries/USA - United States of America.txt#L479 · localisation/english/TNO_USA_loc_l_english.yml#L3967 · district_groups.manual.json",
            ),
            section(
                ("本土与海外管辖", "Domestic and overseas jurisdiction"),
                ("联邦首都、实行种族隔离的南部和海外属地在项目地图上各有独立的定位入口。",
                 "The federal capital, the segregated South and overseas territories each have separate locations on the project map."),
                [
                    row(("联邦首都", "Federal district"), ("哥伦比亚特区", "District of Columbia"), ids=area("USA", "federal_district")),
                    row(("南部腹地", "Deep South"), ("项目大区可用于定位吉姆·克劳制度的核心地区。", "The district locates a heartland of Jim Crow segregation."), ids=area("USA", "deep_south")),
                    row(("波多黎各", "Puerto Rico"), ("加勒比海外属地", "Overseas territory in the Caribbean"), tag="PUE"),
                    row(("巴拿马运河区", "Panama Canal Zone"), ("项目将美国管理区单列为海外领地。", "The project maps the US-administered zone as a separate overseas territory."), tag="PCZ"),
                ],
                "history/countries/USA - United States of America.txt#L599 · countries.json · district_groups.manual.json",
            ),
        ),
    }
    for entry in by_tag.values():
        for panel in entry["sections"]:
            for item in panel["rows"]:
                for feature in item.get("ids", []):
                    if feature not in ownership:
                        raise ValueError(f"Unknown map feature {feature}")
    rows = (item for entry in by_tag.values() for panel in entry["sections"] for item in panel["rows"])
    for item, bounds in panel_bounds(load(scenario_dir / "runtime_topology.topo.json"), rows):
        item["bounds"] = [round(x, 6) for x in bounds]
    return {"version": 1, "sourceVersion": "1.10.0c", "byTag": by_tag}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    output = SCENARIO / OUTPUT_NAME
    text = json.dumps(build_institutions(), ensure_ascii=False, separators=(",", ":")) + "\n"
    if args.check:
        if output.read_text(encoding="utf-8") != text:
            raise SystemExit(f"Outdated country institutions catalog at {output}")
    else:
        output.write_text(text, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
