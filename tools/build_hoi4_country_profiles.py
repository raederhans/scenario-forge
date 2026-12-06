"""Build the country dossiers of the HOI4 1936 and 1939 scenarios from local game files.

Usage: python tools/build_hoi4_country_profiles.py
Both scenarios share the images in data/country_profiles/v1/hoi4/.
"""
from __future__ import annotations

import json
import re
import unicodedata
import zlib
from collections import Counter
from pathlib import Path

from PIL import ImageStat

from build_scenario_country_profiles import (
    GAME, ICON_COLUMNS, ICON_SIZE, OUTPUT, ROOT, WORKSHOP, Assets, GameFiles, ProfileBuilder, first, names_of, open_image,
    opening_entries, read,
)

IMAGES = "hoi4"
SCENARIOS = {"hoi4_1936": ("1936.1.1", "1936-01-01"), "hoi4_1939": ("1939.8.14", "1939-08-14")}
SKIP = {"ATA", "EDN", "WDN"}
WORLD_ABLAZE = WORKSHOP / "2149567872"
GDP_RULES = ROOT / "data/scenario-rules/hoi4.gdp_per_capita.json"
# 剧本条目的 base_iso2 不指向本国经济体时手工指定；Maddison 战前只有苏联、捷克斯洛伐克、南斯拉夫整体序列。
SOVIET_TAGS = ("SOV", "UKR", "BLR", "CRM", "KAZ", "KYR", "KKP", "TAJ", "TMS", "TSC", "UZB")
GDP_ISO3_OVERRIDES = {"AST": "AUS", "SAF": "ZAF", "MUR": "MUS", "CZE": "CSK", "YUG": "YUG", **{tag: "SUN" for tag in SOVIET_TAGS}}
WORLD_ABLAZE_ZH = WORKSHOP / "1700440588"
HGO_FLAGS = ROOT / "historic geographic overhaul/gfx/flags"
RULES = ROOT / "data/scenario-rules"
# Portraits are found by name, first in the game itself, then in mods set ever further from 1936.
PORTRAIT_ROOTS = [GAME] + [WORKSHOP / mod for mod in (
    "2149567872", "3607150697", "2828712151", "2789362885", "3070639276", "1521695605", "3780154583", "2815832636", "2438003901")]
GENERIC_PORTRAITS = WORKSHOP / "1521695605/gfx/leaders/Generic"
GENERIC_FACES = {
    "europe": "European/*Generic_new_*", "east_asia": "Asian/*Generic_new_*", "south_asia": "Indian/*Generic_new_*",
    "arab": "Arabian/*Generic_[0-9]*", "africa": "African/*Generic_new_*", "latin": "South_American/*Generic_new_*",
}
# Colonial governors come from the officers of the country that appoints them as well as from its civilians.
GENERIC_OFFICERS = {"ENG": "British", "FRA": "French", "ITA": "Italian", "GER": "German", "USA": "USA", "JAP": "Japanese"}
# Countries that share their code with a different country in the games.
NAMESAKES = "BAH BAS CHU FRO PAP RCG RHO ROS RUA SHA SPM".split()
CABINET = ("head_of_government", "foreign_minister", "economy_minister", "security_minister")
MILITARY = ("army_chief", "navy_chief", "air_chief")
LAWS = {
    "mobilization_laws": "disarmed_nation volunteer_only limited_conscription extensive_conscription "
                         "service_by_requirement all_adults_serve scraping_the_barrel",
    "economy": "undisturbed_isolation isolation civilian_economy low_economic_mobilisation "
               "partial_economic_mobilisation war_economy tot_economic_mobilisation",
    "trade_laws": "free_trade export_focus limited_exports closed_economy",
}
LAWS = {category: ideas.split() for category, ideas in LAWS.items()}
DEFAULT_LAWS = ("volunteer_only", "civilian_economy", "export_focus")
# National variants of a law stand at the level of the common law they replace.
LAW_VARIANTS = {
    "ETH_chitet_law": "all_adults_serve", "ETH_chitet_law_peace_time": "all_adults_serve", "SWI_citizen_militia_1": "extensive_conscription",
    "autarkic_economy": "closed_economy", "SPR_collectivized_society": "war_economy",
}

COLONIAL_POWERS = {
    "ENG": "colony_british", "FRA": "colony_french", "POR": "colony_portuguese", "BEL": "colony_belgian",
    "JAP": "colony_japanese", "HOL": "colony", "ITA": "colony", "SPR": "colony", "DEN": "colony", "USA": "colony",
}
COLONIAL_KINDS = set("colony colonial_government protectorate mandate concession federation condominium raj "
                     "crown_dependency territory administrative_region military_administration autonomous_region".split())
DOMINION_PARENTS = {"USA", "CAN", "NZL", "AST", "AUS", "SAF"}
TRADITIONAL_PROTECTORATES = set("ABD ABY AJM BAH BEI BHU CAM DUB HDM JOH KED KEL KRN KUW LAO LHJ MAL MHA MOR "
                                "PLS QAT RAK SHA SHJ SHW SKM SRW SWZ TGA TRU TUN UAQ ZAN".split())
TRADITIONAL_MONARCHIES = set("AFA AFG BHU ETH FUJ NEP OMA SAU TIB YEM".split())
WARLORDS = set("GMA GXC HBC HNN KHM LUQ MEN QMA SHX SIK XSM YUE YUN".split())
CHINESE_PARENTS = WARLORDS | {"CHI", "PRC"}
SOVEREIGN_ARCHETYPES = {"democratic": "parliamentary", "neutrality": "authoritarian_conservative",
                        "fascism": "fascist", "communism": "soviet"}


def infer_archetype(tag: str, countries: dict) -> str:
    country = countries[tag]
    parent, kind = country.get("parent_owner_tag"), country.get("subject_kind")
    if parent:
        if kind == "dominion" or (kind in ("territory", "commonwealth") and parent in DOMINION_PARENTS and tag != "PCZ"):
            return "dominion"
        if kind in ("princely_state", "tusi") or kind == "protectorate" and tag in TRADITIONAL_PROTECTORATES:
            return "protectorate_traditional"
        chain = [parent]
        while ancestor := countries[chain[-1]].get("parent_owner_tag"):
            chain.append(ancestor)
        root = chain[-1]
        if kind == "military_administration" and root == "CHI":
            return "warlord"
        if kind == "autonomous_region" and (parent == "OMA" or not CHINESE_PARENTS.isdisjoint(chain)):
            return "protectorate_traditional"
        if root == "SOV" and kind in ("autonomous_republic", "union_republic", "autonomous_oblast"):
            return "soviet_republic"
        if kind in COLONIAL_KINDS and root in COLONIAL_POWERS:
            return COLONIAL_POWERS[root]
        return "puppet_regime"
    ideology = country["ruling_ideology"]
    if ideology == "neutrality":
        if tag in WARLORDS:
            return "warlord"
        if tag in TRADITIONAL_MONARCHIES:
            return "traditional_monarchy"
    if ideology == "democratic" and (country["subregion_id"] in ("subregion_south_america", "subregion_central_america")
                                     or tag in ("MEX", "CUB", "DOM", "HAI")):
        return "presidential_republic_latin"
    return SOVEREIGN_ARCHETYPES[ideology]


def load_dossiers(folder: Path, scenario: str, countries: dict) -> dict:
    dossiers, sources = {}, {}
    for path in sorted(folder.glob("*.json")):
        entries = json.loads(read(path))
        entries.pop("comment", None)
        for tag, entry in entries.items():
            if tag in sources:
                raise ValueError(f"{tag}/{scenario}/tag: duplicate in {sources[tag]} and {path.name}")
            sources[tag] = path.name
            if tag not in countries:
                if scenario in entry or not SCENARIOS.keys() & entry.keys():
                    raise ValueError(f"{tag}/{scenario}/tag: absent from scenario ({path.name})")
                continue
            dossiers[tag] = entry
    return dossiers


def resolve_archetype(archetypes: dict, key: str) -> tuple[dict, str]:
    entry = archetypes[key]
    inherited, default = resolve_archetype(archetypes, entry["base"]) if "base" in entry else ({}, None)
    return inherited | entry.get("policies", {}), entry.get("enforcement", default)


def bilingual(zh, en):
    return {"zh": zh, "en": en}


def words(text: str) -> list[str]:
    plain = unicodedata.normalize("NFKD", text.translate(str.maketrans("øłđð", "oldd"))).encode("ascii", "ignore").decode()
    return [word for word in re.split(r"[^a-z]+", re.sub(r"'", "", plain.lower())) if len(word) > 1 or word in ("i", "v", "x")]


class Portraits:
    """Find a person's portrait by the words of the English name in the file name."""

    def __init__(self):
        self.files = []
        for root in PORTRAIT_ROOTS:
            for path in sorted((root / "gfx/leaders").rglob("*")):
                if path.suffix.lower() in (".dds", ".png", ".tga") and "generic" not in path.name.lower():
                    self.files.append((frozenset(words(path.stem)) - {"small"}, path))
        self.found: dict[str, Path | None] = {}
        self.stand_ins: dict[str, Path] = {}

    def find(self, name: str) -> Path | None:
        if name not in self.found:
            parts = [word for word in words(name) if word not in "von van de der den al el of sir jr sr ibn bin".split()]
            known = len(parts) > 1 or parts and len(parts[0]) > 4 and "." not in name
            attempts = (set(parts), {parts[0], parts[-1]}) if known else ()
            self.found[name] = next((path for wanted in attempts for have, path in self.files
                                     if wanted <= have and not self.censored(path)), None)
        return self.found[name]

    def stand_in(self, name: str, patterns: list[str]) -> Path:
        """The generic face fewest people have so far; a person keeps it in every scenario."""
        if name not in self.stand_ins:
            used = Counter(self.stand_ins.values())
            faces = sorted(file for pattern in patterns for file in GENERIC_PORTRAITS.glob(pattern))
            self.stand_ins[name] = min(faces, key=lambda face: (used[face], zlib.crc32(face.name.encode())))
        return self.stand_ins[name]

    @staticmethod
    def censored(path: Path) -> bool:
        """Some editions of the game ship black silhouettes for German leaders."""
        return "GER" in path.parts and ImageStat.Stat(open_image(path).convert("L").crop((40, 20, 116, 110))).mean[0] < 25


class Hoi4Profiles(ProfileBuilder):
    def __init__(self, scenario: str, game: GameFiles, ablaze: GameFiles, tno: GameFiles, assets: Assets, portraits: Portraits):
        self.scenario, self.game, self.ablaze, self.assets, self.portraits = scenario, game, ablaze, assets, portraits
        self.cutoff, self.as_of = SCENARIOS[scenario]
        self.countries = json.loads(read(ROOT / f"data/scenarios/{scenario}/countries.json"))["countries"]
        self.stats = json.loads(read(ROOT / f"data/thematic_layers/scenario/country_stats_v1/{scenario}.json"))["countries"]
        self.rules = json.loads(read(RULES / "hoi4.country_profiles.json"))
        for field, values in self.rules[scenario].items():
            self.rules[field].update(values)
        self.people = {}
        for path in sorted((ROOT / "data/scenario-rules/hoi4_people").glob("*.json")):
            self.people.update(json.loads(read(path)))
        self.ideologies, self.subtypes, self.spirits, self.policies = {}, {}, {}, {}
        self.dossiers = load_dossiers(RULES / "hoi4_dossier", scenario, self.countries)
        self.catalog = json.loads(read(RULES / "hoi4.policies.json"))
        self.archetypes = json.loads(read(RULES / "hoi4.policy_archetypes.json"))["archetypes"]
        subtypes = json.loads(read(RULES / "hoi4.party_subtypes.json"))["subtypes"]
        self.party_subtypes = {key: {"ideology": ideology, "name": bilingual(zh, en)}
                               for key, (ideology, zh, en) in subtypes.items()}
        self.option_ids = {}
        for key, category in self.catalog["categories"].items():
            if category.get("game_law"):
                options = [{"name": game.text.get(idea), "icon": assets.icon(self.idea_icon(idea, game))}
                           for idea in LAWS[key]]
            else:
                self.option_ids[key] = [option[0] for option in category["options"]]
                options = [{"name": bilingual(zh, en), "icon": assets.icon(self.idea_icon(f"tno_{icon}", tno))}
                           for _, zh, en, icon in category["options"]]
            self.policies[key] = {"name": bilingual(*category["name"]), "options": options}

    def holder(self, tag: str, post: str) -> tuple[str, str] | None:
        terms = self.people.get(tag, {}).get(post, [])
        if terms and isinstance(terms[0], str):
            return tuple(terms)
        # 人名留空的任期表示这段时间该职位还不存在或空缺。
        current = next(((en, zh) for until, en, zh in terms if not until or until > self.as_of), None)
        return current if current and current[0] else None

    def own_holder(self, tag: str, post: str) -> bool:
        """Skip the suzerain's ministers, a person holding more posts, and a deputy already listed as minister."""
        holder, suzerain = self.holder(tag, post), self.countries[tag].get("parent_owner_tag")
        if post == "head_of_government" and self.second_post(tag) == "deputy" and holder in [self.holder(tag, item) for item in CABINET[1:]]:
            return False
        if post in MILITARY and holder in [self.holder(tag, item) for item in MILITARY[:MILITARY.index(post)]]:
            return False
        return bool(holder) and not (suzerain and holder in (self.holder(tag, "leader"), self.holder(suzerain, post)))

    def second_post(self, tag: str) -> str:
        """Where the leader already heads the government, the second person is the head of state or a deputy."""
        for post, tags in self.rules["second_posts"].items():
            if tag in tags.split():
                return post
        heads_government = re.search(r"Prime Minister|Premier|Chancellor|Minister of State|President of the Council|Head of Government",
                                     self.holder(tag, "title")[0])
        return "head_of_state" if heads_government else "head_of_government"

    def portrait(self, tag: str, name: str, size: str) -> dict:
        path = self.portraits.find(self.rules["portraits"].get(name, name))
        if not path and size == "large":
            look = self.people[tag]["look"]
            officers = next((GENERIC_OFFICERS[item] for item in self.lineage(tag) if item in GENERIC_OFFICERS), None)
            patterns = [GENERIC_FACES[look]]
            if officers and (look == "europe" or officers == "Japanese"):
                patterns.append(f"{officers}/*Generic_land_*")
            path = self.portraits.stand_in(name, patterns)
        return {"portrait": self.assets.image(path, size)} if path else {}

    def appointee(self, tag: str, post: str, size: str) -> dict:
        holder = self.holder(tag, post)
        return {"name": {"en": holder[0], "zh": holder[1]}, **self.portrait(tag, holder[0], size)}

    def ruling(self, tag: str) -> str:
        return self.countries[tag]["ruling_ideology"]

    def opening_ideas(self, game: GameFiles, tag: str) -> list[str]:
        ideas: dict[str, None] = {}
        for key, value in opening_entries(game.histories.get(tag, ""), self.cutoff):
            if key == "swap_ideas":
                ideas.pop(first(value, "remove_idea"), None)
                ideas[first(value, "add_idea")] = None
            for idea in names_of(value) if key in ("add_ideas", "remove_ideas") and value else []:
                ideas.pop(idea, None)
                if key == "add_ideas":
                    ideas[idea] = None
        return list(ideas)

    def lineage(self, tag: str):
        while tag:
            yield tag
            tag = self.countries.get(tag, {}).get("parent_owner_tag")

    def party_list(self, tag: str, ruling: str) -> tuple[list[dict], str]:
        if tag in self.rules["parties"]:
            return [{"ideology": self.ideology(ideology), "share": share, "name": {"en": en, "zh": zh}}
                    for ideology, share, en, zh in self.rules["parties"][tag]], "manual"
        game, text = self.game, self.game.text
        source = next((item for item in self.lineage(tag) if "set_popularities" in game.histories.get(item, "")), None)
        shares, renamed = {ruling: 0 if source else 100}, {}
        if source:
            entries = opening_entries(game.histories[source], self.cutoff)
            variables = dict(item for key, value in entries if key == "set_variable" for item in value)
            shares.update((ideology, variables.get(share, share))
                          for ideology, share in [value for key, value in entries if key == "set_popularities"][-1])
            if source != tag:
                # A dependency with a different government keeps the proportions, led by its own ruling party.
                strongest = max(shares, key=lambda ideology: float(shares[ideology]))
                shares[ruling], shares[strongest] = shares[strongest], shares[ruling]
            else:
                renamed = {first(value, "ideology"): first(value, "name") for key, value in entries if key == "set_party_name"}
        own = source == tag
        parties = []
        for ideology, share in shares.items():
            keys = [renamed.get(ideology), f"{tag}_{ideology}_party_long", f"{tag}_{ideology}_party"] if own else []
            name = text.get(*filter(None, keys), ideology)
            if ideology == ruling and "party" in self.people.get(tag, {}) and (
                    self.countries[tag].get("parent_owner_tag") or not own or name == text.get(ideology)):
                name = dict(zip(("en", "zh"), self.holder(tag, "party")))
            if float(share) > 0 or ideology == ruling:
                parties.append({"ideology": self.ideology(ideology), "share": float(share), "name": name})
        return parties, "own" if own else "parent" if source else "default"

    def laws(self, tag: str) -> dict:
        chosen = {}
        for item in self.lineage(tag):
            for game in (self.game, self.ablaze):
                ideas = [LAW_VARIANTS.get(idea, idea) for idea in self.opening_ideas(game, item)]
                latest = {category: idea for idea in ideas for category, options in LAWS.items() if idea in options}
                chosen = latest | chosen
            if item == tag and item in self.game.histories:
                break
        for category, idea in zip(LAWS, DEFAULT_LAWS):
            chosen.setdefault(category, idea)
        return {category: [options.index(chosen[category])] for category, options in LAWS.items()}

    def opening_policies(self, tag: str, entry: dict, bookmark: dict) -> tuple[dict, dict]:
        key = bookmark.get("archetype") or entry.get("archetype") or self.rules["archetypes"].get(tag)
        key = key or infer_archetype(tag, self.countries)
        if key not in self.archetypes:
            raise ValueError(f"{tag}/{self.scenario}/archetype: {key}")
        defaults, enforcement = resolve_archetype(self.archetypes, key)
        policies = self.laws(tag)
        for field, values in (("archetype", defaults), ("policies", bookmark.get("policies", {})),
                              ("development", bookmark.get("development", {}))):
            for category, value in values.items():
                location = f"{tag}/{self.scenario}/{field}.{category}"
                if category in LAWS:
                    raise ValueError(f"{location}: game_law")
                development = category in self.catalog["groups"]["development"]
                if category not in self.option_ids or field != "archetype" and development != (field == "development"):
                    raise ValueError(f"{location}: unknown or misplaced category")
                if isinstance(value, list):
                    if len(value) != 2:
                        raise ValueError(f"{location}: expected [option, enforcement]")
                    option, level = value
                else:
                    option, level = value, enforcement
                if option not in self.option_ids[category]:
                    raise ValueError(f"{location}: unknown option {option}")
                if level not in self.catalog["enforcement"]:
                    raise ValueError(f"{location}: unknown enforcement {level}")
                index = self.option_ids[category].index(option)
                policies[category] = [index] if development else [index, level]
        written = bookmark.get("policies", {}).keys() | bookmark.get("development", {}).keys()
        if not written:
            return policies, {"kind": "archetype", "archetype": key}
        source = {"kind": "manual"}
        if inferred := [category for category in defaults if category not in written]:
            source.update(archetype=key, inferred=inferred)
        return policies, source

    def manual_parties(self, tag: str, data: dict) -> list[dict]:
        parties, shares = [], Counter()
        location = f"{tag}/{self.scenario}/parties.items"
        for index, (ideology, subtype, share, en, zh) in enumerate(data["items"]):
            if type(share) not in (int, float) or not 0 <= share <= 100:
                raise ValueError(f"{location}[{index}].share: expected a number from 0 to 100, got {share!r}")
            if subtype not in self.party_subtypes or self.party_subtypes[subtype]["ideology"] != ideology:
                raise ValueError(f"{location}.subtype: {subtype} ({ideology})")
            parties.append({"ideology": self.ideology(ideology), "subtype": subtype, "share": share, "name": bilingual(zh, en)})
            shares[ideology] += share
        total = sum(shares.values())
        if not 99 <= total <= 101:
            raise ValueError(f"{location}.share: total {total}")
        ruling = self.ruling(tag)
        if "ruling" in data:
            index = data["ruling"]
            if type(index) is not int or not 0 <= index < len(parties):
                raise ValueError(f"{tag}/{self.scenario}/parties.ruling: invalid index {index!r}")
            parties[index]["ruling"] = True
        else:
            candidates = (party for party in parties if party["ideology"] == ruling)
            if winner := max(candidates, key=lambda party: party["share"], default=None):
                winner["ruling"] = True
        if shares[ruling] < max(shares.values()):
            print(f"警告 {location}: {max(shares, key=shares.get)} 份额最高，剧本执政意识形态为 {ruling}")
        return parties

    def national_spirits(self, tag: str) -> list[str]:
        result = []
        for game in (self.game, self.ablaze):
            for idea in self.opening_ideas(game, tag):
                if game.ideas.get(idea, ("",))[0] != "country" or idea in self.rules["hidden_spirits"]:
                    continue
                name, image = game.text.get(idea, game.ideas[idea][2] or idea), self.idea_icon(idea, game)
                if name and image and name not in [self.spirits[item]["name"] for item in result]:
                    self.spirits[idea] = {"name": name, "image": self.assets.image(image, "icon")}
                    result.append(idea)
            if len(result) > 1:
                break
        return result[:8]

    def economy(self, tag: str) -> dict:
        economy = {}
        for item in self.lineage(tag):
            system = next((idea for idea in self.opening_ideas(self.ablaze, item)
                           if self.ablaze.ideas.get(idea, ("",))[0] == "ministry_of_business"), None)
            if system in self.rules["economies"]:
                economy["type"] = self.rules["economies"][system]
                break
        economy.setdefault("type", self.rules["economies"][self.rules["systems"].get(tag, "agrarian_economy")])
        row = self.stats.get(tag, {})
        for field in ("civilian", "military"):
            if (value := row.get(f"scenario_{field}_factories")) is not None:
                economy[f"{field}_factories"] = round(value)
        return economy

    def flag_of(self, tag: str, ruling: str) -> dict:
        rule = self.rules["flags"].get(tag, "")
        if rule.startswith("HGO:"):
            return {"flag": self.assets.image(HGO_FLAGS / f"{rule[4:]}.tga", "flag")}
        suzerain = self.countries[tag].get("parent_owner_tag")
        if suzerain and not rule:
            return self.flag_of(suzerain, self.ruling(suzerain))
        name = rule if rule and rule != "own" else tag
        return self.flag(f"{name}_{ruling}", name)

    def profile(self, tag: str) -> dict:
        ruling = self.ruling(tag)
        profile = {"ideology": self.ideology(ruling), **self.flag_of(tag, ruling)}
        governor = next(item for item in self.lineage(tag) if item in self.people)
        profile["leader"] = self.appointee(governor, "leader", "large")
        profile["leader"]["title"] = dict(zip(("en", "zh"), self.holder(governor, "title")))
        entry = self.dossiers.get(tag, {})
        bookmark = entry.get(self.scenario, {})
        if "summary" in bookmark:
            profile["summary"] = bookmark["summary"]
        if "parties" in bookmark:
            profile["parties"] = self.manual_parties(tag, bookmark["parties"])
            profile["parties_source"] = "manual"
            basis = bookmark["parties"]["basis"]
            profile["parties_basis"] = {"kind": basis["kind"], "text": bilingual(basis["zh"], basis["en"])}
        else:
            profile["parties"], profile["parties_source"] = self.party_list(tag, ruling)
        for field, posts in (("cabinet", CABINET), ("military", MILITARY)):
            people = [{"post": self.second_post(tag) if post == "head_of_government" else post, **self.appointee(tag, post, "small")}
                      for post in posts if self.own_holder(tag, post)]
            if people:
                profile[field] = people
        if spirits := self.national_spirits(tag):
            profile["spirits"] = spirits
        profile["policies"], profile["policies_source"] = self.opening_policies(tag, entry, bookmark)
        profile["economy"] = self.economy(tag)
        if population := self.stats.get(tag, {}).get("scenario_population"):
            profile["population"] = population
        return profile

    def add_gdp(self, profiles: dict):
        """按 Maddison 人均 GDP × 剧本人口近似 GDP，再用美国名义 GDP 校准成当年美元（十亿）。"""
        rules = json.loads(GDP_RULES.read_bytes())
        year = self.as_of[:4]
        table = rules["years"][year]

        def per_capita(tag: str):
            iso3 = GDP_ISO3_OVERRIDES.get(tag) or rules["iso2_to_iso3"].get(self.countries[tag].get("base_iso2", ""))
            return table["countries"].get(iso3) or table["regions"].get(rules["region_of"].get(iso3, ""))

        factor = rules["us_nominal_gdp_billion"][year] / (per_capita("USA") * profiles["USA"]["population"])
        for tag, profile in profiles.items():
            value = per_capita(tag)
            if profile.get("population") and value:
                profile["economy"]["gdp"] = float(f"{value * profile['population'] * factor:.3g}")
                profile["economy"]["gdp_estimated"] = True

    def build(self) -> dict:
        profiles = {tag: self.profile(tag) for tag in sorted(self.countries) if tag not in SKIP}
        self.add_gdp(profiles)
        return {
            "schema_version": 1, "scenario_id": self.scenario, "as_of": self.as_of,
            "icon_sheet": {"columns": ICON_COLUMNS, "size": ICON_SIZE},
            "ideologies": self.ideologies, "subtypes": {}, "spirits": self.spirits,
            "party_subtypes": self.party_subtypes,
            "archetypes": {key: {"name": bilingual(*value["name"])} for key, value in self.archetypes.items()},
            "enforcement": {key: bilingual(*name) for key, name in self.catalog["enforcement"].items()},
            "policy_groups": self.catalog["groups"], "policies": self.policies, "countries": profiles,
        }


def main():
    game = GameFiles(GAME, GAME / "localisation/simp_chinese")
    ablaze = GameFiles(WORLD_ABLAZE, WORLD_ABLAZE_ZH / "localisation")
    for tag in NAMESAKES:
        game.histories.pop(tag, None)
        ablaze.histories.pop(tag, None)
    assets, portraits, tno = Assets(IMAGES), Portraits(), GameFiles()
    haven_texture = tno.sprites["GFX_idea_tno_refugees_give_me_your_poor"]
    tno.images.setdefault(haven_texture.lower(), WORKSHOP / "3583339918" / haven_texture)
    payloads = {scenario: Hoi4Profiles(scenario, game, ablaze, tno, assets, portraits).build() for scenario in SCENARIOS}
    texts = {}
    for scenario, payload in payloads.items():
        payload["icon_sheet"]["count"] = len(assets.icons)
        texts[scenario] = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        countries = payload["countries"].values()
        print(scenario, len(countries), {field: sum(field in item for item in countries) for field in ("flag", "cabinet", "military", "spirits")})
    assets.write("".join(texts.values()))
    for scenario, text in texts.items():
        (OUTPUT / f"{scenario}.json").write_text(text, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
