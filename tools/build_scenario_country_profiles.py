"""Build the country dossier data and images of a scenario from local game files.

Usage: python tools/build_scenario_country_profiles.py
Writes data/country_profiles/v1/. The game and its mods are only needed here, never at runtime.
"""
from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import re
import sys

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scenario_builder.hoi4.politics import DATE_RE, GAME_TAG_ALIASES, _date, _parse, read_histories

GAME = Path("C:/Program Files (x86)/Steam/steamapps/common/Hearts of Iron IV")
WORKSHOP = Path("C:/Program Files (x86)/Steam/steamapps/workshop/content/394360")
TNO = WORKSHOP / "2438003901"
TNO_ZH = WORKSHOP / "2243912940"
OUTPUT = ROOT / "data/country_profiles/v1"
SCENARIO, CUTOFF, AS_OF = "tno_1962", "1962.1.1", "1962-01-01"
SKIP = {"AQ", "ATL", "XSM"}

POLICY_GROUPS = {
    "political": "political_parties vote_franchise press_rights public_meetings religious_rights security immigration refugees",
    "social": "health_care education penal_system gender_rights minorities racial_integration women lgbt_rights",
    "labour": "trade_unions minimum_wage max_workhours unemployment pensions safety child_labor slavery",
    "economy": "trade_laws income_taxation regulations pollution",
    "military": "conscription training draft_exemptions military_supervision",
    "development": "army_professionalism industrial_expertise industrial_equipment agriculture "
                   "research_facilities academic_base healthcare_quality admin_efficiency",
}
POLICY_GROUPS = {group: [f"tno_{item}" for item in items.split()] for group, items in POLICY_GROUPS.items()}
CATEGORY_NAMES = {"tno_healthcare_quality": ("医疗水平", "Healthcare Quality")}
CABINET = ("head_of_government", "foreign_minister", "economy_minister", "security_minister")
MILITARY = ("army_chief", "navy_chief", "air_chief", "theorist", "high_command")
ICON_SIZE = 64
ICON_COLUMNS = 20


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig", errors="replace")


def first(entries: list | None, key: str):
    return next((value for name, value in entries or [] if name == key), None)


def localisation(*roots: Path) -> dict[str, str]:
    result = {}
    for root in roots:
        for path in sorted(root.rglob("*.yml")):
            for match in re.finditer(r'^\s*([^\s:#]+):\d*\s*"(.*)"', read(path), re.M):
                result.setdefault(match[1], match[2])
    return result


class Text:
    """Resolve localisation keys in both languages."""

    def __init__(self, zh: dict, en: dict):
        self.tables = {"zh": zh, "en": en}

    def _resolve(self, lang: str, key: str, depth: int = 0) -> str:
        table = self.tables[lang]
        if key not in table:
            return ""
        text = re.sub(r"\$([^$|]+)[^$]*\$", lambda m: self._resolve(lang, m[1], depth + 1) if depth < 5 else "", table[key])
        return re.sub(r"§.|£\S+\s?|\[[^\]]*\]", "", text).replace("\\n", " ").strip()

    def get(self, *keys: str) -> dict | None:
        zh = next((v for k in keys if (v := self._resolve("zh", k))), "")
        en = next((v for k in keys if (v := self._resolve("en", k))), "")
        return {"zh": zh or en, "en": en or zh} if zh or en else None


def opening_entries(text: str, cutoff: str = CUTOFF) -> list:
    """Flatten a country history up to the scenario date, assuming every expansion is owned."""
    entries = _parse(text)
    result = []

    def walk(items):
        for key, value in items:
            if key.lower() in ("limit", "else"):
                continue
            if key.lower() == "if" and isinstance(value, list):
                if any(first(test, "has_dlc") for name, test in first(value, "limit") or [] if name == "NOT"):
                    value = first(value, "else") or []
                walk(value)
            else:
                result.append((key, value))

    walk([entry for entry in entries if not DATE_RE.fullmatch(entry[0])])
    for date, items in sorted((e for e in entries if DATE_RE.fullmatch(e[0])), key=lambda e: _date(e[0])):
        if _date(date) <= _date(cutoff):
            walk(items)
    return result


def names_of(value) -> list[str]:
    return [value] if isinstance(value, str) else [name for name, _ in value]


class GameFiles:
    def __init__(self, mod: Path = TNO, chinese: Path = TNO_ZH / "localisation"):
        print(f"读取游戏文件 {mod.name}…")
        roots = (GAME, mod) if mod != GAME else (GAME,)
        self.text = Text(
            localisation(chinese, GAME / "localisation/simp_chinese"),
            localisation(mod / "localisation/english", GAME / "localisation/english", mod / "localisation/replace"),
        )
        self.histories = read_histories(mod / "history/countries")
        self.ideas, self.categories = {}, defaultdict(list)
        for root in roots:
            for path in sorted((root / "common/ideas").glob("*.txt")):
                for key, blocks in _parse(read(path)):
                    if key != "ideas" or not isinstance(blocks, list):
                        continue
                    for category, items in blocks:
                        for idea, body in items if isinstance(items, list) else []:
                            if isinstance(body, list):
                                self.ideas[idea] = (category, first(body, "picture"), first(body, "name"))
                                if idea not in self.categories[category]:
                                    self.categories[category].append(idea)
        self.characters, self.advisors = {}, {}
        for path in sorted((mod / "common/characters").rglob("*.txt")):
            for key, blocks in _parse(read(path)):
                for character, body in blocks if key == "characters" and isinstance(blocks, list) else []:
                    if isinstance(body, list):
                        self.characters[character] = body
                        for role in self.roles(character, "advisor"):
                            self.advisors[first(role, "idea_token") or character] = (character, first(role, "slot"))
        self.ideologies, self.subtypes = {}, {}
        for path in sorted((mod / "common/ideologies").glob("*.txt")):
            for key, blocks in _parse(read(path)):
                for ideology, body in blocks if key == "ideologies" and isinstance(blocks, list) else []:
                    self.ideologies[ideology] = [int(v) for v, _ in first(body, "color") or []]
                    for subtype, _ in first(body, "types") or []:
                        self.subtypes[subtype] = ideology
        self.sprites = {}
        for root in roots:
            for path in (root / "interface").rglob("*.gfx"):
                for match in re.finditer(r'name\s*=\s*"?([^"\s}]+)"?[^{}]*?texturefile\s*=\s*"?([^"\s}]+)"?', read(path), re.I | re.S):
                    self.sprites[match[1]] = match[2].replace("//", "/").replace("\\", "/")
        self.images = {}
        for root in roots:
            for path in (root / "gfx").rglob("*"):
                self.images[path.relative_to(root).as_posix().lower()] = path
        self.gdp = {}
        if mod == TNO:
            self._read_gdp(_parse(read(TNO / "common/on_actions/ZZZ_economy_definitions.txt")), None)

    def _read_gdp(self, entries, tag):
        for key, value in entries:
            if not isinstance(value, list):
                continue
            if key == "set_variable":
                if tag and first(value, "GDP"):
                    self.gdp[tag] = float(first(value, "GDP"))
            else:
                self._read_gdp(value, key if re.fullmatch(r"[A-Z][A-Z0-9]{2}", key) else tag)

    def roles(self, character: str, role: str) -> list:
        """A character lists its roles directly or inside `instance` blocks."""
        body = self.characters.get(character, [])
        blocks = [body] + [value for key, value in body if key == "instance" and isinstance(value, list)]
        return [value for block in blocks for key, value in block if key == role and isinstance(value, list)]

    def sprite(self, *names: str | None) -> Path | None:
        for name in names:
            path = self.images.get((self.sprites.get(name) or name or "").lower())
            if path and path.is_file():
                return path
        return None

    def portrait(self, character: str, size: str) -> Path | None:
        for block in self.roles(character, "portraits"):
            for _, kinds in block:
                if isinstance(kinds, list) and first(kinds, size):
                    path = self.sprite(first(kinds, size))
                    if path and "unknown" not in path.name:
                        return path
        return None


def open_image(path: Path) -> Image.Image:
    try:
        return Image.open(path).convert("RGBA")
    except NotImplementedError:
        # Pillow cannot read DXGI format 91: uncompressed BGRA after a 148-byte header.
        data = path.read_bytes()
        height, width = (int.from_bytes(data[offset:offset + 4], "little") for offset in (12, 16))
        return Image.frombytes("RGBA", (width, height), data[148:148 + width * height * 4], "raw", "BGRA")


def flag_colors(pixels: np.ndarray) -> np.ndarray:
    """Dominant colours of the flat areas, so blended edge pixels never become colours of their own."""
    flat = np.ones(pixels.shape[:2], bool)
    for axis in (0, 1):
        for shift in (1, -1):
            flat &= np.abs(pixels - np.roll(pixels, shift, axis)).sum(2) < 24
    rest = pixels[flat] if flat.sum() > 200 else pixels.reshape(-1, 3)
    colors = []
    while len(rest) > 6 and len(colors) < 10:
        buckets = (rest // 16).astype(int) @ (4096, 64, 1)
        values, counts = np.unique(buckets, return_counts=True)
        center = rest[buckets == values[counts.argmax()]].mean(0)
        near = np.abs(rest - center).sum(1) < 60
        colors.append(rest[near].mean(0))
        rest = rest[~near]
    return np.array(colors)


def enlarge_flag(image: Image.Image, scale: int = 4) -> Image.Image:
    """Enlarge an 82x52 game flag: redraw flat fields with sharp edges, keep emblems as smooth pixels."""
    width, height = image.size
    large = (width * scale, height * scale)
    pixels = np.asarray(image).astype(float)
    colors = flag_colors(pixels)
    detail = np.asarray(image.resize((large[0] * 3, large[1] * 3), Image.Resampling.BICUBIC)).astype(np.float32)
    nearest = ((detail[:, :, None, :] - colors[None, None]) ** 2).sum(3).argmin(2)
    sharp = Image.fromarray(colors[nearest].clip(0, 255).astype("uint8")).resize(large, Image.Resampling.BOX)
    error = np.abs(np.asarray(sharp.resize(image.size, Image.Resampling.BOX)).astype(float) - pixels).max(2)
    emblem = Image.fromarray(((error > 38) * 255).astype("uint8")).filter(ImageFilter.MaxFilter(5))
    emblem = emblem.resize(large, Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(2))
    smooth = image.resize(large, Image.Resampling.LANCZOS).filter(ImageFilter.UnsharpMask(3, 90, 2))
    return Image.composite(smooth, sharp, emblem)


class Assets:
    """Collect images once, under stable ids."""

    def __init__(self, folder: str = SCENARIO):
        self.folder = OUTPUT / folder
        self.files: dict[str, Path] = {}
        self.icons: list[Path] = []

    def image(self, path: Path | None, size: str) -> str | None:
        if not path:
            return None
        key = f"{size[0]}_{re.sub(r'[^a-z0-9]+', '_', path.stem.lower()).strip('_')}"
        while self.files.get(key, path) != path:
            key += "_2"
        self.files[key] = path
        return key

    def icon(self, path: Path | None) -> int | None:
        if not path:
            return None
        if path not in self.icons:
            self.icons.append(path)
        return self.icons.index(path)

    def write(self, used: str):
        folder = self.folder
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("*.webp"):
            old.unlink()
        for key, path in sorted(self.files.items()):
            if f'"{key}"' not in used:
                continue
            image = open_image(path)
            if key.startswith("f_"):
                image = enlarge_flag(image.convert("RGB"))
            elif key.startswith("s_") and image.height > 120:
                image = image.crop((0, 0, image.width, image.width)).resize((96, 96), Image.Resampling.LANCZOS)
            image.save(folder / f"{key}.webp", quality=82, alpha_quality=80, method=6)
        rows = -(-len(self.icons) // ICON_COLUMNS)
        sheet = Image.new("RGBA", (ICON_COLUMNS * ICON_SIZE, rows * ICON_SIZE))
        for index, path in enumerate(self.icons):
            image = open_image(path)
            image.thumbnail((ICON_SIZE, ICON_SIZE), Image.Resampling.LANCZOS)
            left = index % ICON_COLUMNS * ICON_SIZE + (ICON_SIZE - image.width) // 2
            top = index // ICON_COLUMNS * ICON_SIZE + (ICON_SIZE - image.height) // 2
            sheet.paste(image, (left, top))
        sheet.save(folder / "icons.webp", quality=78, alpha_quality=60, method=6)


def readable_color(color: list[int]) -> str:
    """Lighten dark ideology colours until they read on the dossier's dark background."""
    rgb = [float(value) for value in color]
    while 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] < 78:
        rgb = [value + (255 - value) * 0.08 for value in rgb]
    return "#" + "".join(f"{round(value):02x}" for value in rgb)


def exclusive_opening_population(strategic: dict, owners: dict, tag: str) -> int | None:
    """Sum original state population only if every state has one verified opening owner."""
    buckets = strategic["buckets"]
    states = {
        bid: row for bid, row in buckets.items()
        if row["owner_tag"] == tag and row.get("state_id") is not None
    }
    if not states or len({row["state_id"] for row in states.values()}) != len(states):
        return None
    hosts = defaultdict(set)
    for fid, bid in strategic["bucket_by_feature"].items():
        owner = owners.get(fid)
        if bid in states:
            hosts[bid].add(owner)
        elif owner == tag and buckets[bid]["manpower"]:
            return None
    if any(hosts[bid] != {tag} for bid in states):
        return None
    total = sum(row["manpower"] for row in states.values())
    return round(total) if total > 0 else None


class ProfileBuilder:
    def __init__(self):
        self.game = GameFiles()
        self.assets = Assets()
        self.rules = json.loads(read(ROOT / f"data/scenario-rules/{SCENARIO}.country_profiles.json"))
        self.countries = json.loads(read(ROOT / f"data/scenarios/{SCENARIO}/countries.json"))["countries"]
        stats = json.loads(read(ROOT / f"data/thematic_layers/scenario/country_stats_v1/{SCENARIO}.json"))["countries"]
        self.population = {tag: row.get("scenario_population") for tag, row in stats.items()}
        if "AAF" in self.countries and self.population.get("AAF") is None:
            # The French Southern and Antarctic Lands have no positive 2020
            # GHSL weights. Their opening states nevertheless have explicit
            # TNO manpower and exclusively AAF-controlled parcel membership.
            scenario = ROOT / "data/scenarios" / SCENARIO
            strategic = json.loads(read(scenario / "strategic_values.by_feature.json"))
            owners = json.loads(read(scenario / "owners.by_feature.json"))["owners"]
            self.population["AAF"] = exclusive_opening_population(strategic, owners, "AAF")
        self.ideologies, self.subtypes, self.spirits, self.policies = {}, {}, {}, {}
        self.game_tags = GAME_TAG_ALIASES[SCENARIO]
        # Suzerains dress their subjects: `NOR = { set_cosmetic_tag = NOR_GER }` sits in the German history.
        self.cosmetics = {
            subject: first(block, "set_cosmetic_tag")
            for history in self.game.histories.values() for subject, block in opening_entries(history)
            if subject in self.game.histories and isinstance(block, list) and first(block, "set_cosmetic_tag")
        }

    def policy_category(self, category: str) -> list[str]:
        game = self.game
        options = game.categories[category]
        if category not in self.policies:
            name = CATEGORY_NAMES.get(category)
            self.policies[category] = {
                "name": {"zh": name[0], "en": name[1]} if name else game.text.get(category),
                "options": [
                    {"name": game.text.get(idea), "icon": self.assets.icon(self.idea_icon(idea))} for idea in options
                ],
            }
        return options

    def idea_icon(self, idea: str, game: GameFiles | None = None) -> Path | None:
        game = game or self.game
        picture = game.ideas[idea][1]
        return game.sprite(*([f"GFX_idea_{picture}", picture] if picture else []), f"GFX_idea_{idea}")

    def ideology(self, ideology: str) -> str:
        if ideology not in self.ideologies:
            group = re.sub(r"_\d$", "", ideology)
            icon = self.game.images.get(f"gfx/interface/ideologies/{group}_group.dds")
            self.ideologies[ideology] = {
                "name": self.game.text.get(ideology),
                "color": readable_color(self.game.ideologies[ideology]),
                "icon": self.assets.icon(icon),
            }
        return ideology

    def subtype(self, subtype: str, fallback_ideology: str | None = None) -> dict:
        name = self.game.text.get(subtype)
        if not name:
            return {}
        if subtype not in self.subtypes:
            icon = (self.ideologies[fallback_ideology]["icon"] if fallback_ideology else
                    self.assets.icon(self.game.sprite(f"GFX_ideology_{subtype}")))
            self.subtypes[subtype] = {"name": name, "icon": icon}
        return {"subtype": subtype}

    def person(self, character: str, size: str, include_portrait: bool = True) -> dict:
        body = self.game.characters[character]
        name = self.game.text.get(first(body, "name") or character, character)
        person = {"name": name or {"zh": character, "en": character}}
        portrait = self.assets.image(self.game.portrait(character, size), size) if include_portrait else None
        return {**person, "portrait": portrait} if portrait else person

    def flag(self, *names: str) -> dict:
        path = next((p for name in names if (p := self.game.images.get(f"gfx/flags/{name}.tga".lower()))), None)
        return {"flag": self.assets.image(path, "flag")} if path else {}

    def rule_person(self, rule: dict, size: str) -> dict:
        if "character" in rule:
            return self.person(rule["character"], size)
        person = {"name": {"zh": rule["zh"], "en": rule["en"]}}
        if "portrait" in rule:
            path = self.game.images[f"gfx/leaders/{rule['portrait']}".lower()]
            person["portrait"] = self.assets.image(path, size)
        return person

    def opening_leader(self, entries: list, ruling: str, opening_only: bool = False) -> dict | None:
        """The first recruited leader of the ruling ideology, unless the history then appoints another one."""
        game, leader = self.game, None
        for key, value in entries:
            if key == "create_country_leader":
                subtype = first(value, "ideology")
                if game.subtypes.get(subtype) == ruling:
                    name = first(value, "name")
                    leader = {"name": game.text.get(name) or {"zh": name, "en": name},
                              **self.subtype(subtype, ruling if opening_only else None)}
                    if not opening_only and (path := self.game.sprite(first(value, "picture"))):
                        leader["portrait"] = self.assets.image(path, "large")
            elif key == "promote_character" or (key == "recruit_character" and not leader):
                character, chosen = (first(value, "character"), first(value, "ideology")) if isinstance(value, list) else (value, None)
                subtypes = [chosen] if chosen else [first(role, "ideology") for role in game.roles(character, "country_leader")]
                subtype = next((item for item in subtypes if game.subtypes.get(item) == ruling), None)
                if subtype:
                    leader = {**self.person(character, "large", not opening_only),
                              **self.subtype(subtype, ruling if opening_only else None)}
        return leader

    def from_game(self, game_tag: str, *, opening_only: bool = False) -> dict:
        game = self.game
        entries = opening_entries(game.histories[game_tag])
        profile: dict = {}
        ruling = next(
            (value for key, block in entries if key == "set_politics" for field, value in block if field == "ruling_party"), "")
        if ruling:
            profile["ideology"] = self.ideology(ruling)
        cosmetic = [value for key, value in entries if key == "set_cosmetic_tag"]
        flag_tags = [tag for tag in (self.cosmetics.get(game_tag), *cosmetic[-1:], game_tag) if tag]
        if not opening_only:
            profile.update(self.flag(*(name for tag in flag_tags for name in (f"{tag}_{ruling}", tag))))
        elif reviewed_flag := getattr(self, "rules", {}).get("opening_data_flags", {}).get(game_tag):
            asset = reviewed_flag["asset"]
            if not re.fullmatch(r"flags/[a-z0-9_]+", asset):
                raise ValueError(asset)
            if not (OUTPUT / SCENARIO / f"{asset}.webp").is_file():
                raise FileNotFoundError(asset)
            profile.update(flag=asset, flag_credits=reviewed_flag["credits"])
        if ruling and (leader := self.opening_leader(entries, ruling, opening_only)):
            profile["leader"] = leader
        popularity = [value for key, value in entries if key == "set_popularities"]
        if popularity:
            renamed = {first(value, "ideology"): first(value, "name") for key, value in entries if key == "set_party_name"}
            # A government may rule without any support of its own, so it is always listed.
            shares = {**({ruling: 0} if ruling else {}), **dict(popularity[-1])}
            profile["parties"] = [
                {"ideology": self.ideology(ideology), "share": float(share),
                 "name": game.text.get(*filter(None, [renamed.get(ideology)]), f"{game_tag}_{ideology}_party", ideology)}
                for ideology, share in shares.items() if float(share) > 0 or ideology == ruling
            ]
        variables = {name: value for key, block in entries if key == "set_variable" and isinstance(block, list)
                     for name, value in block if isinstance(value, str)}
        economy = {field: text for field in ("type", "subtype")
                   if (text := game.text.get(variables.get(f"TNO_economy_{field}", "").removeprefix("token:")))}
        if game_tag in game.gdp:
            economy["gdp"] = round(game.gdp[game_tag], 3)
        if economy:
            profile["economy"] = economy
        self.add_ideas(profile, entries, variables, opening_only=opening_only)
        return profile

    def add_ideas(self, profile: dict, entries: list, variables: dict, *, opening_only: bool = False):
        game = self.game
        ideas: dict[str, None] = {}
        for key, value in entries:
            for idea in names_of(value) if key in ("add_ideas", "remove_ideas") and value else []:
                if key == "add_ideas":
                    ideas[idea] = None
                else:
                    ideas.pop(idea, None)
        policies, spirits, posts = {}, [], defaultdict(list)
        for idea in ideas:
            if idea in game.advisors:
                character, slot = game.advisors[idea]
                if slot in CABINET + MILITARY:
                    posts[slot].append(self.person(character, "small", not opening_only))
                continue
            category = game.ideas.get(idea, ("", None))[0]
            if category == "country":
                name = game.text.get(idea)
                if name and (not opening_only or idea in self.spirits):
                    if idea not in self.spirits:
                        self.spirits[idea] = {"name": name, "image": self.assets.image(self.idea_icon(idea), "icon")}
                    spirits.append(idea)
            elif any(category in items for items in POLICY_GROUPS.values()):
                effect = variables.get(f"{category}_effectiveness")
                policies[category] = [self.policy_category(category).index(idea)] + ([round(float(effect))] if effect else [])
        for field, slots in (("cabinet", CABINET), ("military", MILITARY)):
            people = [{"post": slot, **person} for slot in slots for person in posts[slot]]
            if people:
                profile[field] = people
        if spirits:
            profile["spirits"] = spirits
        if policies:
            profile["policies"] = policies

    def custom(self, rule: dict, base: dict) -> dict:
        """A country the game does not have: inherit the stance of its base, never its people or size."""
        profile = {key: base[key] for key in ("ideology", "parties", "policies") if key in base}
        economy = {key: value for key, value in base.get("economy", {}).items() if key != "gdp"}
        if economy:
            profile["economy"] = economy
        profile.update(self.flag(rule["flag"]) if "flag" in rule else {"flag": base["flag"]} if "flag" in base else {})
        profile["leader"] = self.rule_person(rule["leader"], "large")
        if "party" in rule and "ideology" in profile:
            # The balance of power carries over; the base country's other party names do not.
            profile["parties"] = [
                {**party, "name": rule["party"] if party["ideology"] == profile["ideology"] else self.ideologies[party["ideology"]]["name"]}
                for party in profile["parties"]
            ]
        if "cabinet" in rule:
            profile["cabinet"] = [{"post": slot, **self.rule_person(person, "small")} for slot, person in rule["cabinet"].items()]
        if "based_on" in rule:
            profile["based_on"] = rule["based_on"]
        return profile

    def estimate_gdp(self, tag: str, profile: dict, profiles: dict):
        """Fill a missing GDP from the per-capita level of the suzerain or the base country."""
        population = self.population.get(tag)
        for donor in (self.rules["gdp_like"].get(tag), profile.get("based_on"), self.countries[tag].get("parent_owner_tag")):
            source = profiles.get(donor, {}).get("economy", {})
            # A container such as Italian East Africa holds no land itself; its people live in its governorates.
            people = self.population.get(donor) or sum(
                self.population.get(child) or 0 for child, row in self.countries.items() if row.get("parent_owner_tag") == donor)
            if population and people and source.get("gdp") and not source.get("gdp_estimated"):
                value = source["gdp"] * population / people
                profile.setdefault("economy", {}).update(gdp=round(value, 3), gdp_estimated=True)
                return

    def build(self) -> dict:
        profiles, missing = {}, []
        opening_only = set(self.rules.get("opening_data_only", ()))
        for tag in self.countries:
            if (tag in SKIP or tag in self.rules["custom"] or tag in opening_only
                    or (tag in self.rules.get("unprofiled_core_tags", ())
                        and not self.countries[tag].get("feature_count"))):
                continue
            game_tag = self.game_tags.get(tag, tag)
            if game_tag in self.game.histories:
                profiles[tag] = self.from_game(game_tag)
            else:
                missing.append(tag)
        for tag in sorted(opening_only & self.countries.keys()):
            game_tag = self.game_tags.get(tag, tag)
            if game_tag in self.game.histories:
                profiles[tag] = self.from_game(game_tag, opening_only=True)
                profiles[tag]["source"] = self.rules["opening_data_only"][tag]
            else:
                missing.append(tag)
        if missing:
            raise ValueError(f"这些国家没有档案来源，请在规则文件中补充：{missing}")
        for tag, rule in self.rules["custom"].items():
            profiles[tag] = self.custom(rule, profiles.get(rule.get("based_on"), {}))
        for tag, rule in self.rules["leaders"].items():
            profiles[tag]["leader"] = self.rule_person(rule, "large")
            for party in profiles[tag].get("parties", []):
                if "party" in rule and party["ideology"] == profiles[tag]["ideology"]:
                    party["name"] = rule["party"]
        for tag, name in self.rules["flags"].items():
            profiles[tag].update(self.flag(name))
        for tag, profile in profiles.items():
            if self.population.get(tag):
                profile["population"] = self.population[tag]
            if ("gdp" not in profile.get("economy", {})
                    and tag not in self.rules.get("no_estimated_gdp", ())):
                self.estimate_gdp(tag, profile, profiles)
        return {
            "schema_version": 1, "scenario_id": SCENARIO, "as_of": AS_OF,
            "icon_sheet": {"columns": ICON_COLUMNS, "size": ICON_SIZE, "count": len(self.assets.icons)},
            "ideologies": self.ideologies, "subtypes": self.subtypes, "spirits": self.spirits,
            "policy_groups": POLICY_GROUPS, "policies": self.policies,
            "countries": {tag: profiles[tag] for tag in sorted(profiles)},
        }


def main():
    builder = ProfileBuilder()
    payload = builder.build()
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    builder.assets.write(text)
    (OUTPUT / f"{SCENARIO}.json").write_text(text, encoding="utf-8", newline="\n")
    countries = payload["countries"].values()
    coverage = {field: sum(field in item for item in countries)
                for field in ("leader", "parties", "cabinet", "military", "spirits", "policies")}
    print(f"{len(payload['countries'])} 国", coverage, f"图标 {len(builder.assets.icons)}")


if __name__ == "__main__":
    main()
