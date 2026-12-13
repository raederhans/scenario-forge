"""Build editable country-spirit catalogues from the four scenario dossiers.

The source dossiers are generated from the installed game and mod files. This
small final step preserves their IDs, names and icon references while adding
descriptions, scenario-specific progressions and a reusable generic catalogue.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data/country_profiles/v1"
SCENARIOS = ("hoi4_1936", "hoi4_1939", "tno_1962", "modern_world")
MANUAL_DESCRIPTIONS = ROOT / "data/scenario-rules/country_spirit_descriptions.json"

# These progressions are intentionally broad, so they are useful as selectable
# scenario-building material without implying they are canonical country data.
GENERIC_GROUPS = {
    "political_order": [
        ("pluralist_institutions", "多元政治制度", "Pluralist Institutions", "Political competition is organized through recognized parties, public institutions, and regular transfers of authority."),
        ("managed_democracy", "受管理的民主", "Managed Democracy", "Elections provide a channel for participation while incumbents retain strong influence over who may compete and which questions may be debated."),
        ("dominant_party_state", "优势党国", "Dominant-Party State", "A single political organization anchors government and draws local institutions into a national structure."),
        ("personal_rule", "个人统治", "Personal Rule", "Formal institutions remain in place, but major decisions increasingly depend on the ruler and a narrow circle of loyalists."),
    ],
    "civil_liberties": [
        ("protected_civil_liberties", "公民自由受保障", "Protected Civil Liberties", "Courts and public institutions offer meaningful protection for speech, association, and private life."),
        ("selective_restrictions", "选择性限制", "Selective Restrictions", "Authorities restrict specific organizations and publications while leaving much daily civic life intact."),
        ("expanding_surveillance", "监控持续扩张", "Expanding Surveillance", "Security agencies collect broader information and use it to discourage organized opposition."),
        ("emergency_repression", "紧急状态镇压", "Emergency Repression", "Emergency powers normalize detention, censorship, and the suppression of political opponents."),
    ],
    "economic_coordination": [
        ("open_market", "开放市场", "Open Market", "Private firms and open competition direct most production, investment, and exchange."),
        ("guided_market", "引导型市场", "Guided Market", "Markets remain central while the state steers investment toward selected industries and national priorities."),
        ("state_led_development", "国家主导发展", "State-Led Development", "Public institutions coordinate credit, infrastructure, and industrial expansion across the economy."),
        ("command_economy", "指令型经济", "Command Economy", "Production targets and administrative allocation take precedence over market signals."),
    ],
    "social_provision": [
        ("limited_public_services", "有限公共服务", "Limited Public Services", "Public provision concentrates on basic services, leaving households and local communities to cover many needs."),
        ("targeted_welfare", "定向福利", "Targeted Welfare", "Assistance is directed toward selected groups and strategic goals, with coverage varying by region."),
        ("broad_social_insurance", "广泛社会保障", "Broad Social Insurance", "National programs share the costs of illness, unemployment, and old age across a broad population."),
        ("universal_provision", "普遍公共保障", "Universal Provision", "Public institutions aim to provide reliable education, health care, and income security to all residents."),
    ],
    "labor_relations": [
        ("employer_flexibility", "雇主主导用工", "Employer-Led Labor", "Employers retain wide discretion over hiring and working conditions, while collective bargaining remains limited."),
        ("regulated_workplace", "受监管的劳动关系", "Regulated Workplace", "Labor law sets minimum standards, although enforcement and worker representation vary between sectors."),
        ("collective_bargaining", "集体协商制度", "Collective Bargaining", "Recognized unions negotiate wages and conditions through established sectoral or workplace agreements."),
        ("worker_participation", "工人参与治理", "Worker Participation", "Workers exercise formal influence over workplace decisions through unions, councils, or cooperative ownership."),
    ],
    "military_posture": [
        ("limited_defense_force", "有限防卫力量", "Limited Defense Force", "A modest force prioritizes territorial protection and relies on diplomacy to manage external threats."),
        ("professional_defense", "职业防卫军", "Professional Defense Force", "A trained standing force emphasizes readiness, modern equipment, and a clearly defined defensive mission."),
        ("mass_mobilization", "全民动员体系", "Mass Mobilization", "Conscription and reserve institutions allow the state to expand its forces rapidly during a crisis."),
        ("militarized_society", "军事化社会", "Militarized Society", "Military institutions shape public life and absorb a growing share of national resources."),
    ],
    "industrial_development": [
        ("agrarian_economy", "农业型经济", "Agrarian Economy", "Agriculture and small-scale production employ much of the population, while modern industry remains concentrated in a few centers."),
        ("early_industrialization", "工业化起步", "Early Industrialization", "New factories and transport links are expanding, though capital, skills, and infrastructure remain scarce."),
        ("diversified_industry", "多元工业体系", "Diversified Industry", "A broad manufacturing base supports domestic demand and reduces reliance on a narrow set of exports."),
        ("advanced_industrial_base", "先进工业基础", "Advanced Industrial Base", "Deep technical expertise and integrated supply chains sustain high-value production and research."),
    ],
    "national_cohesion": [
        ("local_pluralism", "地方多元共存", "Local Pluralism", "Regional and cultural communities retain substantial space to organize and maintain their own institutions."),
        ("shared_civic_identity", "共同公民认同", "Shared Civic Identity", "Schools and public institutions promote a common civic identity while accommodating local traditions."),
        ("centralized_nationalism", "中央集权民族主义", "Centralized Nationalism", "The government emphasizes a unified national culture and expects regional institutions to follow central policy."),
        ("coercive_assimilation", "强制同化政策", "Coercive Assimilation", "Authorities pressure minority communities to abandon languages and institutions in the name of national unity."),
    ],
}

GENERIC_ZH = {
    "Pluralist Institutions": "政党竞争受到制度保障，公共机构承担治理职责，执政权也能通过定期程序和平交接。",
    "Managed Democracy": "选举保留公众参与渠道，但现任执政者仍能影响竞争者范围与公开讨论的议题。",
    "Dominant-Party State": "单一政治组织成为政府核心，并将地方机构纳入全国性的治理体系。",
    "Personal Rule": "正式机构继续运作，但重大决策日益依赖统治者及其身边的小圈子。",
    "Protected Civil Liberties": "法院与公共机构切实保护言论、结社和私人生活方面的权利。",
    "Selective Restrictions": "政府限制特定组织与出版物，同时保留大部分日常社会活动空间。",
    "Expanding Surveillance": "安全机构扩大信息收集范围，以此遏制有组织的反对力量。",
    "Emergency Repression": "紧急权力逐渐常态化，拘押、审查和压制政治反对者随之扩大。",
    "Open Market": "私人企业与市场竞争主导生产、投资和商品流通。",
    "Guided Market": "市场仍是经济主体，政府则引导资本投向重点产业与国家目标。",
    "State-Led Development": "公共机构统筹信贷、基础设施和产业扩张，推动经济发展。",
    "Command Economy": "生产指标与行政分配优先于市场信号，经济资源由国家集中调度。",
    "Limited Public Services": "公共资源主要用于基础服务，许多社会需求仍由家庭和地方社区承担。",
    "Targeted Welfare": "福利面向特定群体和发展目标，各地实际覆盖程度并不相同。",
    "Broad Social Insurance": "全国性制度共同分担疾病、失业和养老带来的风险。",
    "Universal Provision": "公共机构力求让所有居民都能获得可靠的教育、医疗和收入保障。",
    "Employer-Led Labor": "雇主拥有较大的招聘与用工自主权，集体谈判的覆盖面有限。",
    "Regulated Workplace": "劳动法规设定最低标准，但执法力度和工人代表权因行业而异。",
    "Collective Bargaining": "获得认可的工会通过行业或工作场所协定协商薪酬与劳动条件。",
    "Worker Participation": "工人通过工会、职工委员会或合作社参与工作场所治理。",
    "Limited Defense Force": "规模有限的军队侧重国土防卫，并依靠外交处理外部威胁。",
    "Professional Defense Force": "常备军重视训练、装备更新与明确的防御任务。",
    "Mass Mobilization": "征兵和预备役制度使国家能够在危机时期迅速扩充军力。",
    "Militarized Society": "军事机构影响公共生活，并占用越来越多的国家资源。",
    "Agrarian Economy": "农业和小规模生产吸纳大部分劳动力，现代工业仍集中在少数地区。",
    "Early Industrialization": "新工厂和交通网络逐步扩展，但资本、技术和基础设施仍然不足。",
    "Diversified Industry": "多元制造业支撑国内需求，并降低经济对少数出口品的依赖。",
    "Advanced Industrial Base": "深厚的技术积累与完整的供应链支撑高附加值制造和研究活动。",
    "Local Pluralism": "地区与文化社群保有组织空间，并能维持自身的地方机构。",
    "Shared Civic Identity": "学校和公共机构倡导共同公民身份，同时容纳地方传统。",
    "Centralized Nationalism": "政府强调统一的国家文化，并要求地方机构遵循中央政策。",
    "Coercive Assimilation": "政府以国家统一为由，迫使少数族群放弃语言和社会机构。",
}

# The same emblem across a progression makes its stages recognizable.
GROUP_IMAGES = {
    "hoi4": ["idea_pol_april_constitution", "idea_generic_oppression", "idea_generic_economic_recovery",
             "idea_swe_hungershield", "fra_factory_strikes", "idea_tfv_can_conscription_crisis",
             "generic_shackled_industry", "idea_chi_warlord_integration"],
    "tno_1962": ["idea_generic_relative_democracy", "idea_can_the_constitution_issue", "idea_alb_an_economy_in_two_steps",
                 "idea_chl_social_question", "fra_factory_strikes", "idea_bra_overbearing_military",
                 "idea_generic_breakneck_industrialization", "idea_nzl_social_fabric"],
    "modern_world": ["swi_political_system", "cub_island_of_freedom", "gre_recovering_economy",
                     "arg_bloated_social_welfare", "chl_estallido_social", "mol_underdeveloped_army",
                     "kor_dominance_of_chaebols", "cog_tenous_social_contract"],
}


TNO_STAGE_IMAGES = {
    "political_order": ["relative_democracy", "gridlocked_politics", "socdem_government", "benevolent_dictatorship"],
    "civil_liberties": ["constitutional_monarchy", "classified_files", "the_underground_state", "chained_minds"],
    "economic_coordination": ["german_trade", "gold_standard", "breakneck_industrialization", "rations"],
    "military_posture": ["underfunded_army", "army_good", "soldiers_of_the_long_war", "military_guided_democracy"],
    "industrial_development": ["agrarian_society", "coal_income", "breakneck_industrialization", "constructive_science"],
    "national_cohesion": ["isolated_villages", "shining_city", "stabilization_regime", "chained_minds"],
}

TNO_VARIANTS = {
    "GNG_corruption": {
        "group": "scenario_gng_corruption",
        "entries": [
            ("GNG_corruption_the_finest_money_can_buy_dummy", "腐败无孔不入", "The Finest Money Can Buy", "i_idea_gng_corruption_the_finest_money_can_buy", 0,
             "广东的商业活力与政治关系网紧密交织，权钱交易已渗入重要决策。地方利益集团能够借助人脉左右公共事务。"),
            ("GNG_corruption_corrupt_dummy", "腐败盛行", "Corrupt", "i_idea_gng_corruption_the_finest_money_can_buy", 1,
             "行政部门和商业精英之间的利益交换削弱了规则执行，公共资源经常被用于巩固私人关系。"),
            ("GNG_corruption_passable_dummy", "腐败尚可控制", "Passable", "i_idea_gng_corruption_the_finest_money_can_buy", 2,
             "监督与治理改革开始限制寻租空间，但关系网络仍在影响政策落实和资源分配。"),
            ("GNG_corruption_asias_finest_dummy", "亚洲最佳治理", "Asia's Finest", "i_idea_gng_corruption_the_finest_money_can_buy", 3,
             "强有力的问责机制降低了权钱交易，广东的行政体系正逐步赢得商界和民众信任。"),
        ],
    },
    "GNG_fiscal": {
        "group": "scenario_gng_fiscal",
        "entries": [
            ("GNG_fiscal_sound_dummy", "财政稳健", "Sound", "i_idea_gng_fiscal_sound", 0, "税收和支出大致平衡，政府仍有余力维护基础设施并应对经济波动。"),
            ("GNG_fiscal_caution_dummy", "财政承压", "Caution", "i_idea_gng_fiscal_sound", 1, "收入增长跟不上公共支出，财政部门开始收紧预算并谨慎安排新投资。"),
            ("GNG_fiscal_warning_dummy", "财政警报", "Warning", "i_idea_gng_fiscal_sound", 2, "赤字和债务压力已经限制政府行动，任何新的承诺都需要艰难取舍。"),
            ("GNG_fiscal_problematic_dummy", "财政困境", "Problematic", "i_idea_gng_fiscal_sound", 3, "持续的资金缺口迫使政府拖欠支出、削减项目，并依赖临时融资维持运作。"),
            ("GNG_fiscal_emergency_dummy", "财政紧急状态", "Emergency", "i_idea_gng_fiscal_sound", 4, "财政体系已逼近失灵，政府必须在债务处置、紧缩和政治稳定之间作出紧急选择。"),
        ],
    },
    "USA_OFN_Buffs": {
        "group": "scenario_usa_ofn_unity",
        "entries": [
            (f"USA_OFN_Buffs_{stage}", zh, en, "i_idea_usa_ofn_strength_4", stage - 1, desc)
            for stage, (zh, en, desc) in enumerate([
                ("组织瓦解", "Defunct", "联盟已失去协调能力，成员国不再响应美国的共同倡议。"),
                ("团结极低", "Very Low", "成员之间缺乏互信，联合行动往往停留在纸面。"),
                ("团结偏低", "Low", "联盟仍能维持基本联系，但成员对共同目标的支持有限。"),
                ("团结普通", "Middling", "跨国合作保持运作，成员对联盟的投入程度仍有明显差异。"),
                ("团结尚可", "Somewhat", "成员国开始更稳定地参与共同事务，联盟凝聚力有所改善。"),
                ("团结较高", "Somewhat High", "政治协作与安全承诺更为可靠，联盟能在多项事务上统一立场。"),
                ("团结高", "High", "主要成员积极响应共同倡议，联盟内部的协调效率持续提升。"),
                ("团结很高", "Very High", "广泛的成员支持使联盟能够迅速组织政治与经济合作。"),
                ("团结极高", "Extremely High", "成员间的互信和承诺都处于高位，联盟在国际事务中行动一致。"),
                ("坚不可摧", "Unbreakable", "联盟形成高度稳固的共同体，成员团结足以经受严重的外部压力。"),
            ], start=1)
        ],
    },
    "USA_depression": {
        "group": "scenario_usa_economic_malaise",
        "entries": [
            (f"USA_the_american_depression_{stage}", zh, en, "i_idea_usa_the_american_depression", stage - 1, desc)
            for stage, (zh, en, desc) in enumerate([
                ("经济复苏", "Recovery", "就业和生产逐步回升，但经济创伤仍影响家庭生活与政府信心。"),
                ("低迷减退", "Easing", "经济停滞有所缓解，复苏仍脆弱，社会对政策成效保持怀疑。"),
                ("持续低迷", "Persistent Malaise", "长期增长乏力和政治失望情绪限制了公众对政府的信任。"),
                ("美式忧愁", "The American Malaise", "社会焦虑与经济困境交织，美国对自身未来方向产生广泛疑问。"),
                ("国家危机", "National Crisis", "经济与政治体系同时承受巨大压力，社会对现行秩序的信心不断动摇。"),
            ], start=1)
        ],
    },
}
TNO_ENGLISH_DESCRIPTIONS = {
    "scenario_gng_corruption": [
        "Commercial energy and political patronage are tightly linked in Guangdong. Private networks exert influence over public decisions and administrative appointments.",
        "Exchange between officials and commercial elites weakens the consistent application of rules, while public resources reinforce private connections.",
        "Oversight and administrative reforms are beginning to limit rent-seeking, though patronage still shapes policy and resource allocation.",
        "Stronger accountability has curbed bribery and improved confidence in Guangdong's administration among merchants and residents.",
    ],
    "scenario_gng_fiscal": [
        "Revenue and expenditure remain broadly balanced, leaving the government room to maintain infrastructure and respond to economic shocks.",
        "Public spending is growing faster than revenue, prompting cautious budgets and tighter scrutiny of new investment.",
        "Deficits and debt now restrict government action, forcing difficult choices whenever new commitments are proposed.",
        "Persistent shortfalls are delaying payments and projects, leaving the government dependent on temporary financing.",
        "The fiscal system is nearing failure. The government must urgently weigh debt relief, austerity, and political stability.",
    ],
    "scenario_usa_ofn_unity": [
        "The alliance has lost its ability to coordinate, and members no longer respond to shared American initiatives.",
        "Members lack mutual trust, and joint action rarely advances beyond declarations.",
        "The alliance maintains basic contact, but support for shared goals remains limited.",
        "Cross-border cooperation continues, though members contribute at notably different levels.",
        "Member states are participating more consistently in common affairs, improving the alliance's cohesion.",
        "Political cooperation and security commitments are becoming more reliable, allowing members to align on more issues.",
        "Major members respond actively to shared initiatives, and coordination continues to improve.",
        "Broad support allows the alliance to organize political and economic cooperation quickly.",
        "Mutual trust and commitment are high, enabling the alliance to act with a common purpose internationally.",
        "The alliance has become a durable community whose unity can withstand severe external pressure.",
    ],
    "scenario_usa_economic_malaise": [
        "Employment and production are recovering, but the economic shock still weighs on households and confidence in government.",
        "Stagnation is easing, though the recovery remains fragile and the public remains skeptical of policy results.",
        "Weak long-term growth and political disappointment continue to erode public trust in government.",
        "Social anxiety and economic strain combine to raise broad doubts about America's future direction.",
        "Economic and political institutions are under simultaneous pressure, unsettling confidence in the existing order.",
    ],
}

MODERN_SPIRITS = {
    "Modern_Digital_Economy": ("数字经济", "Digital Economy", "i_sig_economic_titan",
        "在线支付和跨境电商让小企业接触到海外客户。数字基础设施已经成为商业活动的日常依托。",
        "Online payments and cross-border retail bring small businesses within reach of overseas customers. Everyday commerce depends on digital infrastructure."),
    "Modern_Aging_Population": ("人口老龄化", "An Aging Population", "i_jap_declining_population",
        "出生人口减少，退休人口增加，地方政府需要在学校、养老服务和医疗设施之间重新分配预算。",
        "Fewer births and more retirees force local governments to reconsider spending on schools, elder care and health services."),
}
GAME = Path("C:/Program Files (x86)/Steam/steamapps/common/Hearts of Iron IV")
WORKSHOP = Path("C:/Program Files (x86)/Steam/steamapps/workshop/content/394360")
LOCALISATION_ROOTS = {
    "hoi4_1936": (GAME / "localisation",),
    "hoi4_1939": (GAME / "localisation",),
    "tno_1962": (WORKSHOP / "2438003901/localisation", WORKSHOP / "2243912940/localisation",
                 GAME / "localisation"),
    "modern_world": (WORKSHOP / "3350890356/localisation", WORKSHOP / "3717668738/localisation",
                     WORKSHOP / "3609728809/localisation", WORKSHOP / "3617039195/localisation",
                     GAME / "localisation"),
}


def valid_id(value: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9_-]+", value))


def clean_text(value: str) -> str:
    value = re.sub(r"\[[^\]]*\]|\$[^$]*\$|§.|£\S+|\\n", " ", value)
    # Scripted tooltips often precede the narrative with a divider and live statistics.
    sections = [part.strip() for part in re.split(r"-{5,}", value) if part.strip()]
    return re.sub(r"\s+", " ", sections[-1] if sections else "").strip()


def source_descriptions(scenario: str) -> dict[str, dict[str, str]]:
    """Read native idea descriptions when the corresponding game install exists."""
    result: dict[str, dict[str, str]] = {}
    for root in LOCALISATION_ROOTS[scenario]:
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*.yml")):
            path_lower = path.as_posix().lower()
            language = "zh" if "simp_chinese" in path_lower else "en"
            if language == "en" and "english" not in path_lower:
                continue
            try:
                text = path.read_text(encoding="utf-8-sig", errors="replace")
            except OSError:
                continue
            for match in re.finditer(r'^\s*([^\s:#]+)_desc:\d*\s*"(.*)"\s*$', text, re.M):
                key, value = match.group(1), match.group(2)
                value = clean_text(value)
                if value:
                    result.setdefault(key, {}).setdefault(language, value)
    return result


def build(scenario: str) -> dict:
    profile = json.loads((DATA / f"{scenario}.json").read_text(encoding="utf-8"))
    image_dir = DATA / ("hoi4" if scenario in ("hoi4_1936", "hoi4_1939") else scenario)
    spirits = {}
    manual = json.loads(MANUAL_DESCRIPTIONS.read_text(encoding="utf-8"))
    if scenario == "modern_world":
        extra = MANUAL_DESCRIPTIONS.with_name("modern_spirit_notes.json")
        manual.update(json.loads(extra.read_text(encoding="utf-8")))
    native_descriptions = source_descriptions(scenario)
    for spirit_id, source in profile["spirits"].items():
        if not valid_id(spirit_id):
            raise ValueError(spirit_id)
        description = manual.get(spirit_id) or native_descriptions.get(spirit_id, {})
        if not all(description.get(lang) for lang in ("zh", "en")):
            raise ValueError(f"{scenario}/{spirit_id} lacks a description. Check local game files and curated notes.")
        spirits[spirit_id] = {**source, "description": description, "group": f"existing_{spirit_id}",
                              "stage": 0, "generic": False}
    icons = dict(zip(GENERIC_GROUPS, GROUP_IMAGES[image_dir.name], strict=True))
    for group, stages in GENERIC_GROUPS.items():
        for stage, (slug, zh, en, description) in enumerate(stages):
            icon = icons[group]
            if scenario == "tno_1962" and group in TNO_STAGE_IMAGES:
                icon = "idea_generic_" + TNO_STAGE_IMAGES[group][stage]
            spirits[f"generic_{group}_{slug}"] = {
                "name": {"zh": zh, "en": en},
                "description": {"zh": GENERIC_ZH[en], "en": description},
                "group": f"generic_{group}", "stage": stage, "generic": True,
                "image": "i_" + icon,
            }
    if scenario == "tno_1962":
        for _, group_data in TNO_VARIANTS.items():
            for spirit_id, zh, en, image, stage, zh_desc in group_data["entries"]:
                # English descriptions are sourced from TNO localisation when
                # available, with scenario-authored text otherwise.
                native = native_descriptions.get(spirit_id, {}).get("en")
                en_desc = TNO_ENGLISH_DESCRIPTIONS[group_data["group"]][stage]
                entry = {
                    "name": {"zh": zh, "en": en},
                    "description": {"zh": zh_desc, "en": native or en_desc},
                    "image": image,
                    "group": group_data["group"],
                    "stage": stage,
                    "generic": False,
                }
                if spirit_id in spirits:
                    # Preserve the scenario's own opening labels, art and original narrative.
                    entry.update({key: spirits[spirit_id][key] for key in ("name", "image", "description")})
                elif group_data["group"] == "scenario_usa_ofn_unity":
                    entry["name"] = {"zh": "OFN团结度 · " + zh, "en": "OFN unity · " + en}
                spirits[spirit_id] = entry
    if scenario == "modern_world":
        for key, (zh, en, image, zh_desc, en_desc) in MODERN_SPIRITS.items():
            spirits[key] = {"name": {"zh": zh, "en": en}, "image": image, "group": key, "stage": 0,
                            "generic": False, "description": {"zh": zh_desc, "en": en_desc}}
    if scenario.startswith("hoi4_"):
        # Both starts use the same art and may switch between the American recovery stages.
        other = "hoi4_1939" if scenario == "hoi4_1936" else "hoi4_1936"
        alternate = json.loads((DATA / f"{other}.json").read_text(encoding="utf-8"))["spirits"]
        for stage, key in enumerate(("great_depression", "great_depression_3")):
            item = spirits.get(key) or alternate[key]
            spirits[key] = {**item, "description": manual.get(key) or native_descriptions[key],
                            "group": "usa_depression", "stage": stage, "generic": False}
    for row in spirits.values():
        if not (image_dir / (row["image"] + ".webp")).is_file():
            raise FileNotFoundError(row["image"])
    return {"spirits": spirits}


def main() -> None:
    for scenario in SCENARIOS:
        payload = build(scenario)
        path = DATA / f"{scenario}.spirits.json"
        path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        print(f"{scenario}: {len(payload['spirits'])} spirits -> {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
