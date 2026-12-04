"""Build the country dossiers of the HOI4 1936 and 1939 scenarios from local game files.

Usage: python tools/build_hoi4_country_profiles.py
People come from data/scenario-rules/hoi4_people/, everything else from the game and its mods.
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
WORLD_ABLAZE_ZH = WORKSHOP / "1700440588"
HGO_FLAGS = ROOT / "historic geographic overhaul/gfx/flags"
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
    "ministry_of_culture": "women_at_home women_in_the_workplace women_in_the_workforce women_in_the_army women_in_the_frontlines",
}
LAWS = {category: ideas.split() for category, ideas in LAWS.items()}
LAW_NAMES = {
    "ministry_of_culture": {"zh": "妇女地位", "en": "Role of Women"}, "women_at_home": {"zh": "女性居家", "en": "Women at Home"},
    "women_in_the_workplace": {"zh": "女性就业", "en": "Women in the Workplace"},
    "women_in_the_workforce": {"zh": "女性投入生产", "en": "Women in the Workforce"},
}
DEFAULT_LAWS = ("volunteer_only", "civilian_economy", "export_focus", "women_at_home")
# National variants of a law stand at the level of the common law they replace.
LAW_VARIANTS = {
    "ETH_chitet_law": "all_adults_serve", "ETH_chitet_law_peace_time": "all_adults_serve", "SWI_citizen_militia_1": "extensive_conscription",
    "autarkic_economy": "closed_economy", "SPR_collectivized_society": "war_economy",
}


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
    def __init__(self, scenario: str, game: GameFiles, ablaze: GameFiles, assets: Assets, portraits: Portraits):
        self.scenario, self.game, self.ablaze, self.assets, self.portraits = scenario, game, ablaze, assets, portraits
        self.cutoff, self.as_of = SCENARIOS[scenario]
        self.countries = json.loads(read(ROOT / f"data/scenarios/{scenario}/countries.json"))["countries"]
        self.stats = json.loads(read(ROOT / f"data/thematic_layers/scenario/country_stats_v1/{scenario}.json"))["countries"]
        self.rules = json.loads(read(ROOT / "data/scenario-rules/hoi4.country_profiles.json"))
        for field, values in self.rules[scenario].items():
            self.rules[field].update(values)
        self.people = {}
        for path in sorted((ROOT / "data/scenario-rules/hoi4_people").glob("*.json")):
            self.people.update(json.loads(read(path)))
        self.ideologies, self.subtypes, self.spirits, self.policies = {}, {}, {}, {}

    def holder(self, tag: str, post: str) -> tuple[str, str] | None:
        terms = self.people.get(tag, {}).get(post, [])
        if terms and isinstance(terms[0], str):
            return tuple(terms)
        return next(((en, zh) for until, en, zh in terms if not until or until > self.as_of), None)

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
        row = self.countries[tag]
        return row.get("ruling_ideology") or (self.ruling(row["parent_owner_tag"]) if row.get("parent_owner_tag") else "neutrality")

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

    def party_list(self, tag: str, ruling: str) -> list[dict]:
        if tag in self.rules["parties"]:
            return [{"ideology": self.ideology(ideology), "share": share, "name": {"en": en, "zh": zh}}
                    for ideology, share, en, zh in self.rules["parties"][tag]]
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
        return parties

    def law(self, category: str, idea: str) -> list[int]:
        options = LAWS[category]
        if category not in self.policies:
            game = self.ablaze if category == "ministry_of_culture" else self.game
            self.policies[category] = {
                "name": LAW_NAMES.get(category) or game.text.get(category),
                "options": [{"name": LAW_NAMES.get(option) or game.text.get(option),
                             "icon": self.assets.icon(self.idea_icon(option, game))} for option in options],
            }
        return [options.index(idea)]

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
        return {category: self.law(category, chosen[category]) for category in LAWS}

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
        profile["parties"] = self.party_list(tag, ruling)
        for field, posts in (("cabinet", CABINET), ("military", MILITARY)):
            people = [{"post": self.second_post(tag) if post == "head_of_government" else post, **self.appointee(tag, post, "small")}
                      for post in posts if self.own_holder(tag, post)]
            if people:
                profile[field] = people
        if spirits := self.national_spirits(tag):
            profile["spirits"] = spirits
        profile["policies"] = self.laws(tag)
        profile["economy"] = self.economy(tag)
        if population := self.stats.get(tag, {}).get("scenario_population"):
            profile["population"] = population
        return profile

    def build(self) -> dict:
        profiles = {tag: self.profile(tag) for tag in sorted(self.countries) if tag not in SKIP}
        return {
            "schema_version": 1, "scenario_id": self.scenario, "as_of": self.as_of,
            "icon_sheet": {"columns": ICON_COLUMNS, "size": ICON_SIZE},
            "ideologies": self.ideologies, "subtypes": {}, "spirits": self.spirits,
            "policy_groups": {"laws": list(LAWS)}, "policies": self.policies, "countries": profiles,
        }


def main():
    game = GameFiles(GAME, GAME / "localisation/simp_chinese")
    ablaze = GameFiles(WORLD_ABLAZE, WORLD_ABLAZE_ZH / "localisation")
    for tag in NAMESAKES:
        game.histories.pop(tag, None)
        ablaze.histories.pop(tag, None)
    assets, portraits = Assets(IMAGES), Portraits()
    payloads = {scenario: Hoi4Profiles(scenario, game, ablaze, assets, portraits).build() for scenario in SCENARIOS}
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
