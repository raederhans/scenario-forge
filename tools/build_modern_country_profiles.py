"""Build the modern_world dossier from local TFR installations and WDI snapshots."""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
from pathlib import Path
import re

from build_scenario_country_profiles import (
    Assets, DATE_RE, GAME, ICON_COLUMNS, ICON_SIZE, OUTPUT, ROOT, Text, WORKSHOP,
    _date, _parse, first, localisation, names_of, read,
)

SCENARIO = "modern_world"
DATA = ROOT / "data"
SCENARIO_DIR = DATA / "scenarios" / SCENARIO
WDI = Path("C:/Users/raede/Desktop/dev/mapcreator/.runtime/source-cache/thematic/wdi-gdp")
HGO_FLAGS = Path("C:/Users/raede/Desktop/dev/mapcreator/historic geographic overhaul/gfx/flags")
TFR, ASIA, TAIWAN, KOREA, KOREA_ZH = (
    WORKSHOP / mod for mod in ("3350890356", "3717668738", "3609728809", "3617039195", "3618034079")
)
MODS = (TFR, ASIA, TAIWAN, KOREA, KOREA_ZH)
GROUPS = {
    "development": ["academic_development", "farming_development", "poverty_development", "industry_development",
                    "military_development", "society_development"],
    "political": ["police_laws", "immigration_laws", "supervision_laws"],
    "social": ["education_laws", "race_laws", "female_laws", "prison_laws"],
    "labour": ["welfare_laws", "safety_laws"],
    "economy": ["economy", "trade_laws", "tax_laws", "interest_rate_laws"],
    "military": ["mobilization_laws", "training_laws", "female_service_laws", "military_racial_integration_laws",
                 "draft_exemption_laws"],
}
FAMILIES = {
    "democratic": ("social_democrat", "social_liberal", "market_liberal", "conservative"),
    "communism": ("totalitarian_socialist", "communist", "libertarian_socialist"),
    "neutrality": ("authoritarian_democrat", "nationalist"),
    "fascism": ("fascist", "national_socialist"),
}
FOLD = {family: group for group, families in FAMILIES.items() for family in families}
REPRESENTATIVE_SUBTYPES = {
    "totalitarian_socialist": "totalism", "communist": "marxism_leninism",
    "libertarian_socialist": "reformist_socialism", "social_democrat": "social_democracy",
    "social_liberal": "centrist_pluralism", "market_liberal": "classical_liberalism",
    "conservative": "classical_conservatism", "authoritarian_democrat": "hybrid_regime",
    "nationalist": "autocrat", "fascist": "classical_fascism", "national_socialist": "neonazism",
}


def load(path):
    return json.loads(path.read_bytes())


def wdi_values(path):
    raw = path.read_bytes()
    if raw.lstrip().startswith(b"<") and path.name == "NY.GDP.MKTP.CD.2023.json":
        print(f"2023 GDP snapshot contains HTML: {path}")
        return {}
    return {row["country"]["id"]: row["value"] for row in json.loads(raw)[1] if row["value"] is not None}


# 缺统计的来源国只占条目人口的一小部分时（例如以色列条目里的戈兰高地），用其余来源估算。
MISSING_SOURCE_TOLERANCE = 0.1


def allocate(weights, totals):
    result = defaultdict(float)
    estimated = set()
    sources = defaultdict(set)
    owner_weight = defaultdict(float)
    missing_weight = defaultdict(float)
    for iso, owners in weights.items():
        for owner, weight in owners.items():
            owner_weight[owner] += weight
            if iso not in totals:
                missing_weight[owner] += weight
        if iso not in totals:
            continue
        population = sum(owners.values())
        for owner, weight in owners.items():
            if weight:
                result[owner] += totals[iso] * (weight / population)
                sources[owner].add(iso)
                if weight != population:
                    estimated.add(owner)
    estimated.update(owner for owner, countries in sources.items() if len(countries) > 1)
    for owner, missing in missing_weight.items():
        if not missing:
            continue
        if missing > owner_weight[owner] * MISSING_SOURCE_TOLERANCE:
            result.pop(owner, None)
        else:
            estimated.add(owner)
    return result, estimated


def statistics(cache, overrides, included_territories):
    gdp = wdi_values(cache / "NY.GDP.MKTP.CD.2023.json") | wdi_values(cache / "NY.GDP.MKTP.CD.2024.json")
    pop = wdi_values(cache / "SP.POP.TOTL.2024.json")
    for iso, row in overrides.items():
        if "gdp_usd" in row:
            gdp.setdefault(iso, row["gdp_usd"])
        if "population" in row:
            pop.setdefault(iso, row["population"])
    for iso, territories in included_territories.items():
        for territory in territories:
            pop[iso] -= pop[territory]
            gdp[iso] -= gdp[territory]
    owners = load(SCENARIO_DIR / "owners.by_feature.json")["owners"]
    features = load(DATA / "thematic_layers/population/ghsl_population_2020_v1/features/modern_world.json")["features"]
    geometry = load(SCENARIO_DIR / "runtime_topology.topo.json")["objects"]["political"]["geometries"]
    weights = defaultdict(lambda: defaultdict(float))
    for feature in geometry:
        props = feature["properties"]
        fid = props["id"]
        if fid in owners:
            weights[props["cntr_code"]][owners[fid]] += features[fid]["population"] or 0
    dollars, estimated = allocate(weights, gdp)
    population, _ = allocate(weights, pop)
    return population, dollars, estimated | set(included_territories)


def history_entries(paths):
    entries = []
    dated = []
    for path in paths:
        for key, value in _parse(read(path)):
            if DATE_RE.fullmatch(key):
                if _date(key) <= _date("2020.1.1"):
                    dated.append((_date(key), value))
            else:
                entries.append((key, value))
    for _, values in sorted(dated, key=lambda item: item[0]):
        entries.extend(values)
    return entries


def opening_ideas(entries):
    ideas = {}
    for key, value in entries:
        if key == "add_ideas":
            ideas.update(dict.fromkeys(names_of(value)))
        elif key == "remove_ideas":
            for idea in names_of(value):
                ideas.pop(idea, None)
        elif key == "swap_ideas":
            ideas.pop(first(value, "remove_idea"), None)
            ideas[first(value, "add_idea")] = None
    return ideas


def economic_system(tag, family, ideas):
    # The assignments in 00_TFR_on_actions_ZZZ_startup run in this order.
    system = "capitalist_economy"
    if family in FAMILIES["communism"] or tag == "BLR":
        system = "planned_economy"
    if family == "social_democrat" or tag == "ICE":
        system = "welfare_capitalism"
    if tag == "JAP":
        system = "collective_capitalism"
    if tag in ("UKR", "SOV", "KAZ", "TUR"):
        system = "oligopolistic_capitalism"
    if tag == "PER":
        system = "mixed_economy"
    if tag == "SHB":
        system = "chaostic_economy"
    if "EU_euro_idea" in ideas:
        system = "inclusive_capitalism"
    return "ZZZ_" + {"USA": "american_capitalism", "PRC": "socialist_market"}.get(tag, system)


def reviewed_island_profile(rule, images):
    # These geographic entries have independent contemporary leadership and statistics.
    # They do not have opening TFR political or policy histories.
    flag = rule["flag_asset"]
    if not re.fullmatch(r"(?:flags/[a-z0-9_]+|f_fra)", flag):
        raise ValueError(flag)
    if flag.startswith("flags/") and not (images / f"{flag}.webp").is_file():
        raise FileNotFoundError(flag)
    profile = {
        "leader": rule["leader"],
        "flag": flag,
        "flag_credits": rule["flag_credits"],
        "ideology": rule["ideology"],
    }
    stats = rule["statistics"]
    profile["statistics_sources"] = {
        key: {name: value for name, value in row.items() if name != "value"}
        for key, row in stats.items()
    }
    if "population" in stats:
        profile["population"] = round(stats["population"]["value"])
    if "gdp_usd" in stats:
        profile["economy"] = {"gdp": round(stats["gdp_usd"]["value"] / 1e9, 6)}
        if "note" in stats["gdp_usd"]:
            profile["economy"]["gdp_estimated"] = True
    return profile


def merge_reviewed_islands(dossier, rules, images):
    for code, rule in rules["countries"].items():
        if rule.get("reviewed_island_profile"):
            dossier["countries"][code] = reviewed_island_profile(rule, images)
    return dossier


class ModernProfiles:
    def __init__(self, rules, cache):
        self.rules = rules
        self.assets = Assets(SCENARIO)
        self.pop, self.gdp, self.estimated = statistics(cache, rules["statistics_2024"], rules["included_territories"])
        translations = []
        for language in ("simp_chinese", "english"):
            directories = []
            for mod in reversed(MODS):
                directory = mod / "localisation" / language
                directories.extend((directory / "replace", directory))
            translations.append(localisation(*directories, GAME / "localisation" / language))
        self.text = Text(*translations)
        self.histories = defaultdict(dict)
        self.ideas = {}
        self.options = {}
        self.defaults = {}
        self.sprites = {}
        self.character_subtypes = {}
        self.subtype_families = {}
        for mod in MODS:
            for path in sorted((mod / "history/countries").glob("*.txt")):
                self.histories[path.name.split(" - ")[0]][path.name] = path
            for path in sorted((mod / "common/ideas").glob("*.txt")):
                for category, body in first(_parse(read(path)), "ideas") or []:
                    options = []
                    for key, item in body if isinstance(body, list) else []:
                        if isinstance(item, list):
                            options.append(key)
                            self.ideas[key] = (category, first(item, "picture") or key, first(item, "name") or key)
                    if mod == TFR and path.name.startswith("00_TFR_laws_"):
                        self.options[category] = options
                        defaults = [key for key, item in body if isinstance(item, list) and first(item, "default") == "yes"]
                        if len(defaults) == 1:
                            self.defaults[category] = options.index(defaults[0])
            for path in sorted((mod / "common/characters").glob("*.txt")):
                for character, body in first(_parse(read(path)), "characters") or []:
                    if isinstance(body, list):
                        self.character_subtypes[character] = [first(role, "ideology") for key, role in body
                                                             if key == "country_leader" and isinstance(role, list)]
            for path in sorted((mod / "common/ideologies").glob("*.txt")):
                for family, body in first(_parse(read(path)), "ideologies") or []:
                    if family in FOLD:
                        for key, _ in first(body, "types") or []:
                            self.subtype_families[key] = family
            for path in sorted((mod / "interface").rglob("*.gfx")):
                for name, texture in re.findall(r'name\s*=\s*"?([^"\s}]+)"?[^{}]*?texturefile\s*=\s*"?([^"\s}]+)', read(path), re.I):
                    self.sprites[name.lower()] = texture.replace("\\", "/")
        self.subtypes = {k: {"name": name, "ideology": FOLD[family]} for k, family in self.subtype_families.items()
                         if (name := self.text.get(k))}
        self.spirits = {}

    def image_path(self, path):
        return next((mod / path for mod in reversed(MODS) if (mod / path).is_file()), None)

    def idea_icon(self, idea):
        picture = self.ideas[idea][1]
        for key in (picture, idea):
            if texture := self.sprites.get(f"gfx_idea_{key}".lower()):
                if path := self.image_path(texture):
                    return path
        return None

    def person(self, row, size):
        result = {"name": row["name"]}
        if "title" in row:
            result["title"] = row["title"]
        # Curated portraits live alongside the candidate library, outside the regenerated mod images.
        if "portrait_asset" in row:
            asset = row["portrait_asset"]
            if not re.fullmatch(r"portraits/[a-z0-9_]+", asset):
                raise ValueError(asset)
            if not (OUTPUT / SCENARIO / f"{asset}.webp").is_file():
                raise FileNotFoundError(asset)
            result["portrait"] = asset
            result["portrait_credits"] = row["portrait_credits"]
        elif "portrait" in row:
            path = self.image_path(row["portrait"])
            if path is None:
                raise FileNotFoundError(row["portrait"])
            result["portrait"] = self.assets.image(path, size)
        return result

    def parties(self, tag, entries, ruling, rule):
        if "parties" in rule:
            parties = [{**row, "ideology": self.subtypes[row["subtype"]]["ideology"]} for row in rule["parties"]]
            return parties, rule.get("parties_basis")
        shares = dict(next((v for k, v in reversed(entries) if k == "set_popularities"), []))
        if not ruling or not shares:
            return [], None
        shares.setdefault(ruling, 0)
        renamed = {first(v, "ideology"): (first(v, "long_name"), first(v, "name"))
                   for k, v in entries if k == "set_party_name"}
        subtypes = {}
        for key, character in entries:
            if key in ("recruit_character", "promote_character") and isinstance(character, str):
                for subtype in self.character_subtypes.get(character, ()):
                    if subtype in self.subtype_families and subtype in self.subtypes:
                        family = self.subtype_families[subtype]
                        if key == "promote_character" or family not in subtypes:
                            subtypes[family] = subtype
        parties = []
        for family, share in shares.items():
            if family not in FOLD or not (float(share) or family == ruling):
                continue
            keys = [*renamed.get(family, ()), f"{tag}_{family}_party_long", f"{tag}_{family}_party", family]
            party = {"ideology": FOLD[family], "subtype": subtypes.get(family, REPRESENTATIVE_SUBTYPES[family]),
                     "share": float(share),
                     "name": self.text.get(*filter(None, keys))}
            if family == ruling:
                party["ruling"] = True
                if "ruling_subtype" in rule:
                    party["subtype"] = rule["ruling_subtype"]
            parties.append(party)
        return parties, {"kind": "scenario", "text": {"zh": "TFR 2020 年开局派系份额。", "en": "TFR faction shares at the 2020 start."}}

    def profile(self, code):
        rule = self.rules["countries"][code]
        if rule.get("reviewed_island_profile"):
            return reviewed_island_profile(rule, OUTPUT / SCENARIO)
        tag = self.rules["tags"][code]
        entries = history_entries(self.histories[tag].values())
        ideas = opening_ideas(entries)
        ruling = next((v for k, block in reversed(entries) if k == "set_politics"
                       for field, v in block if field == "ruling_party"), None)
        profile = {"leader": self.person(rule["leader"], "large")}
        for field in ("cabinet", "military"):
            if field in rule:
                profile[field] = [{"post": post, **self.person(person, "small")} for post, person in rule[field].items()]
        if "summary" in rule:
            profile["summary"] = rule["summary"]
        if flag := rule.get("flag", tag):
            if flag.startswith("hgo:"):
                path = HGO_FLAGS / f"{flag[4:]}.tga"
            elif flag.startswith("base:"):
                path = GAME / "gfx/flags" / f"{flag[5:]}.tga"
            else:
                path = self.image_path(f"gfx/flags/{flag}.tga")
            if path:
                profile["flag"] = self.assets.image(path, "flag")
        parties, basis = self.parties(tag, entries, ruling, rule)
        if parties:
            profile.update(parties=parties, parties_basis=basis)
            profile["ideology"] = next(row["ideology"] for row in parties if row.get("ruling"))
        if "ideology" in rule:
            profile["ideology"] = rule["ideology"]
        policies = {key: [position] for key, position in self.defaults.items()} if entries else {}
        spirits = []
        for idea in ideas:
            if idea not in self.ideas:
                continue
            category, _, name_key = self.ideas[idea]
            if idea in self.options.get(category, ()):
                policies[category] = [self.options[category].index(idea)]
            elif category == "country":
                name = self.text.get(name_key, idea)
                if name and (image := self.idea_icon(idea)):
                    self.spirits[idea] = {"name": name, "image": self.assets.image(image, "icon")}
                    spirits.append(idea)
        if spirits:
            profile["spirits"] = spirits
        if policies:
            profile["policies"] = policies
        economy = {}
        if entries:
            economy["type"] = self.text.get(economic_system(tag, ruling, ideas))
        if code in self.gdp:
            economy["gdp"] = round(self.gdp[code] / 1e9, 6)
            if code in self.estimated:
                economy["gdp_estimated"] = True
        if economy:
            profile["economy"] = economy
        if code in self.pop:
            profile["population"] = round(self.pop[code])
        return profile

    def build(self):
        ideologies = {}
        for key, color in zip(FAMILIES, ("#3b6fb6", "#c0392b", "#8f8a6a", "#7a4a26")):
            icon = GAME / "gfx/interface/ideologies" / f"{key}_group.dds"
            ideologies[key] = {"name": self.text.get(key), "color": color, "icon": self.assets.icon(icon)}
        policies = {k: {"name": self.text.get(k), "options": [
            {"name": self.text.get(self.ideas[idea][2], idea), "icon": self.assets.icon(self.idea_icon(idea))} for idea in options
        ]} for k, options in self.options.items()}
        countries = {code: self.profile(code) for code in load(SCENARIO_DIR / "countries.json")["countries"]
                     if code not in self.rules["uninhabited"]}
        return {"schema_version": 1, "scenario_id": SCENARIO, "as_of": "2026-01-01",
                "icon_sheet": {"columns": ICON_COLUMNS, "size": ICON_SIZE, "count": len(self.assets.icons)},
                "ideologies": ideologies, "subtypes": {}, "party_subtypes": self.subtypes, "spirits": self.spirits,
                "archetypes": {}, "enforcement": None, "policy_groups": GROUPS, "policies": policies, "countries": countries}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wdi-cache", type=Path, default=WDI)
    parser.add_argument("--merge-reviewed-islands", action="store_true",
                        help="Refresh reviewed island entries without opening local game files.")
    options = parser.parse_args()
    rules = load(DATA / "scenario-rules/modern_world.country_profiles.json")
    if options.merge_reviewed_islands:
        destination = OUTPUT / f"{SCENARIO}.json"
        dossier = merge_reviewed_islands(load(destination), rules, OUTPUT / SCENARIO)
        destination.write_text(json.dumps(dossier, ensure_ascii=False, separators=(",", ":")) + "\n",
                               encoding="utf-8", newline="\n")
        return
    builder = ModernProfiles(rules, options.wdi_cache)
    text = json.dumps(builder.build(), ensure_ascii=False, separators=(",", ":")) + "\n"
    builder.assets.write(text)
    (OUTPUT / f"{SCENARIO}.json").write_text(text, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
