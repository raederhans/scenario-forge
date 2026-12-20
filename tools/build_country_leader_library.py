"""Build reusable country leader choices from installed HOI4 scenario files.

Usage: python tools/build_country_leader_library.py
The original game and the installed TNO/TFR workshop mods are build-time sources.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

from build_scenario_country_profiles import (  # noqa: E402
    GAME, OUTPUT, TNO, TNO_ZH, WORKSHOP, GameFiles, first, open_image, read,
)
from scenario_builder.hoi4.politics import GAME_TAG_ALIASES  # noqa: E402
from country_story_sources import apply_candidate_notes, biography, load_notes, story_for  # noqa: E402

TFR = WORKSHOP / "3350890356"
SCENARIOS = ("hoi4_1936", "hoi4_1939", "tno_1962", "modern_world")


# Short opening descriptions provide useful context even before the user selects a replacement.
OPENING_BIOS = {
    "Franklin D. Roosevelt": ("美国总统，新政改革与战时动员塑造了美国的国内转型和国际角色。", "U.S. president whose New Deal reforms and wartime mobilization reshaped the country at home and abroad."),
    "Mao Zedong": ("中国共产党领导人，长征后在陕北巩固了党的根据地，并继续与国民政府争夺全国政治主导权。", "Leader of the Chinese Communist Party who consolidated its base in Shaanxi after the Long March while continuing its struggle with the Nationalist government."),
    "Stanley Baldwin": ("英国保守党领袖，曾三度出任首相，在战前主导英国的重整军备与政治应对。", "A Conservative leader who served three terms as prime minister and guided Britain through prewar rearmament and political crises."),
    "Neville Chamberlain": ("英国首相，任内试图以谈判避免欧洲战争，最终在德国入侵波兰后带领英国参战。", "British prime minister who pursued a negotiated settlement in Europe before leading Britain into war after Germany invaded Poland."),
    "Pierre Laval": ("法国政治家，曾任总理并以务实外交著称；其政治生涯横跨第三共和国的危机年代。", "A French politician and former prime minister known for pragmatic diplomacy, active through the crises of the Third Republic."),
    "Édouard Daladier": ("法国激进党政治家，曾任总理并参与慕尼黑协定谈判，战时法国崩溃后遭到拘押。", "A Radical politician who served as prime minister and negotiated the Munich Agreement before France's wartime collapse."),
    "Joseph Stalin": ("苏联共产党最高领导人，主导快速工业化与集体化，并以高度集中的统治体系维持政权。", "The Soviet leader who drove rapid industrialization and collectivization through a highly centralized political system."),
    "Chiang Kai-shek": ("国民政府军事委员会委员长，领导国民党政权并在长期内战与对日战争中争夺中国统一。", "Chairman of the National Military Affairs Commission, leading the Nationalist government through civil conflict and war with Japan."),
    "Keisuke Okada": ("日本海军将领与政治家，曾任首相，任职期间面对军方势力上升和国内政治暴力。", "A Japanese admiral and politician who served as prime minister amid rising military influence and domestic political violence."),
    "Kiichirō Hiranuma": ("日本法学家与政治家，出任首相时间短暂，其内阁在战前外交与军政压力下迅速瓦解。", "A Japanese jurist and politician whose brief premiership ended amid mounting diplomatic and military pressures."),
    "Gao Zongwu": ("中国政治人物与外交官，在复杂的对日关系中活动，试图为政权争取外交空间。", "A Chinese politician and diplomat navigating a fraught relationship with Japan while seeking room for maneuver."),
    "Suzuki Teiichi": ("日本陆军将领与官僚，在广东的日本主导政权中代表军方和国家统制体系。", "A Japanese army officer and bureaucrat representing military influence and state direction in Guangdong's Japanese-backed government."),
}

SCENARIO_OPENING_BIOS = {
    (scenario, name): bio
    for scenario, names in {
        "hoi4_1936": {
            "Adolf Hitler": ("纳粹德国元首，1933年起掌握国家政权，其扩张政策将欧洲推入全面战争。", "Leader of Nazi Germany from 1933, whose expansionist policies brought Europe into a general war."),
            "Franklin D. Roosevelt": OPENING_BIOS["Franklin D. Roosevelt"],
            "Mao Zedong": OPENING_BIOS["Mao Zedong"],
            "Joseph Stalin": OPENING_BIOS["Joseph Stalin"],
            "Chiang Kai-shek": OPENING_BIOS["Chiang Kai-shek"],
            "Keisuke Okada": OPENING_BIOS["Keisuke Okada"],
        },
        "hoi4_1939": {
            "Adolf Hitler": ("纳粹德国元首，已将奥地利并入德国并吞并苏台德地区，欧洲正逼近全面战争。", "Leader of Nazi Germany after annexing Austria and the Sudetenland, with Europe nearing general war."),
            "Franklin D. Roosevelt": OPENING_BIOS["Franklin D. Roosevelt"],
            "Mao Zedong": OPENING_BIOS["Mao Zedong"],
            "Joseph Stalin": OPENING_BIOS["Joseph Stalin"],
            "Chiang Kai-shek": OPENING_BIOS["Chiang Kai-shek"],
            "Kiichirō Hiranuma": OPENING_BIOS["Kiichirō Hiranuma"],
        },
        "tno_1962": {
            "Adolf Hitler": ("德国元首，赢得第二次世界大战后建立了德国主导的欧洲秩序。健康与继承危机让他的统治走到关键时刻。", "German Führer who built a German-led European order after victory in the Second World War. His declining health and succession crisis place the regime at a turning point."),
            "Richard Nixon": ("美国总统，在轴心国获胜后的冷战格局中寻求重建美国的国际地位。", "U.S. president seeking to restore American influence in a Cold War shaped by the Axis victory."),
            "Gao Zongwu": OPENING_BIOS["Gao Zongwu"],
            "Suzuki Teiichi": OPENING_BIOS["Suzuki Teiichi"],
            "Ino Hiroya": ("日本首相，曾任农林大臣，在帝国官僚与军方影响深重的秩序中维持政府运作。", "Japan's prime minister and a former agriculture minister, administering a state shaped by imperial bureaucracy and military influence."),
            "Nikolai Voznesensky": ("苏联经济学家与政治人物，在科米的社会主义政权中代表改革派路线，试图以重建国家经济确立合法性。", "A Soviet economist and politician representing Komi's reformist socialist current, seeking legitimacy through economic reconstruction."),
        },
    }.items()
    for name, bio in names.items()
}
CURATED_BIOS: dict[str, dict[str, str]] = {}
PERSON_CANONICAL = {
    "franklin_d_roosevelt": "franklin_roosevelt",
    "franklin_delano_roosevelt": "franklin_roosevelt",
    "iosif_stalin": "stalin",
    "joseph_stalin": "stalin",
}


def normalize_name(value: str) -> str:
    value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "_", value).strip("_")


def canonical_name(value: str) -> str:
    normalized = normalize_name(value)
    return PERSON_CANONICAL.get(normalized, normalized)


def humanize_character_id(character: str, tag: str) -> str:
    value = character
    if value.upper().startswith(tag.upper() + "_"):
        value = value[len(tag) + 1:]
    value = re.sub(r"_(?:char|character)$", "", value, flags=re.I)
    return " ".join(part[:1].upper() + part[1:] for part in value.replace("_", " ").replace("-", " ").split())


def is_placeholder(character: str, name: dict[str, str]) -> bool:
    text = " ".join((character, name.get("en", ""), name.get("zh", ""))).casefold().replace("_", " ")
    return any(term in text for term in ("no definite leader", "placeholder", "unknown leader", "vacant"))


def curated_bio(*ids: str | None) -> dict[str, str] | None:
    for key in ids:
        if key and (bio := CURATED_BIOS.get(key)):
            return bio
    return None


def char_country(character: str, tags: set[str]) -> str | None:
    """Associate tag-prefixed character IDs with a country in this scenario."""
    for tag in sorted(tags, key=len, reverse=True):
        if character.startswith(tag + "_"):
            return tag
    return None


def role_entries(game: GameFiles, character: str) -> list[dict]:
    rows = []
    for role in game.roles(character, "country_leader"):
        ideology = first(role, "ideology")
        if ideology and ideology not in ("unknown", "none"):
            rows.append({"ideology_key": ideology, "desc_key": first(role, "desc")})
    # Identical ideology roles can be repeated inside character instances. Keep the role with a bio key.
    unique = {}
    for row in rows:
        previous = unique.get(row["ideology_key"])
        if previous is None or (not previous["desc_key"] and row["desc_key"]):
            unique[row["ideology_key"]] = row
    return list(unique.values())


def portrait_for(game: GameFiles, character: str, name: dict[str, str], tag: str) -> Path | None:
    portrait = game.portrait(character, "large")
    if portrait:
        return portrait
    # A few character definitions point at missing, renamed files. Match the localized
    # person's name against the installed leader images before falling back to a small icon.
    display = name.get("en") or name.get("zh") or character
    words = {part for part in normalize_name(display).split("_") if len(part) > 1}
    possible = []
    for key, path in game.images.items():
        if not key.startswith("gfx/leaders/") or path.suffix.lower() not in (".png", ".dds", ".tga"):
            continue
        stem = normalize_name(path.stem)
        if not words or not words.issubset(set(stem.split("_"))) or "generic" in stem or "small" in stem:
            continue
        tag_rank = 0 if f"gfx/leaders/{tag.lower()}/" in key else 1
        possible.append((tag_rank, len(stem), path.name.casefold(), path))
    if possible:
        return min(possible)[-1]
    return game.portrait(character, "small")


def opening_names(profile: dict) -> dict[str, set[str]]:
    result = {}
    for tag, country in profile.get("countries", {}).items():
        name = country.get("leader", {}).get("name", {}).get("en")
        if name:
            result[tag] = {normalize_name(name)}
    return result


def build_scenario(scenario: str, game: GameFiles, folder: str, source_tags: dict[str, str] | None = None,
                   opening_only_tags: frozenset[str] = frozenset()) -> tuple[dict, dict[str, Path]]:
    profile = json.loads(read(OUTPUT / f"{scenario}.json"))
    countries = profile["countries"]
    tags = set(countries)
    source_to_scenario = {source: scenario_tag for scenario_tag, source in (source_tags or {}).items()
                          if source and scenario_tag not in opening_only_tags}
    source_tags_available = (tags - opening_only_tags) | set(source_to_scenario)
    openings = opening_names(profile)

    candidates: dict[str, list[dict]] = {tag: [] for tag in sorted(tags)}
    original_bios = {}
    images: dict[str, Path] = {}
    identity_seen: dict[str, set[str]] = {tag: set() for tag in tags}
    for character in sorted(game.characters):
        source_tag = char_country(character, source_tags_available)
        tag = source_to_scenario.get(source_tag, source_tag)
        if not tag or tag in opening_only_tags:
            continue
        roles = role_entries(game, character)
        if not roles:
            continue
        body = game.characters[character]
        name_key = first(body, "name") or character
        name = game.text.get(name_key, character)
        if not name or name.get("en") == character:
            fallback = humanize_character_id(character, source_tag or tag)
            name = {"zh": fallback, "en": fallback}
        if is_placeholder(character, name):
            continue
        en = name.get("en") or name.get("zh") or character
        stable = normalize_name(character)
        identity = canonical_name(en)
        current_names = {canonical_name(name) for name in openings.get(tag, set())}
        if not stable or not identity or identity in identity_seen[tag]:
            continue
        keys = [role["desc_key"] for role in roles] + [f"{character}_desc", f"{name_key}_desc"]
        if scenario == "tno_1962":
            keys.append(f"POLITICS_{identity.upper()}_DESC")
        if scenario == "modern_world":
            keys.append(stable.removesuffix("_char").upper() + "_DESC")
        bio = biography(game.text.tables, keys)
        if identity in current_names:
            # TFR's starting year differs from the modern editor, so its alternate timeline
            # belongs to candidates only. Match TNO by tag and name before attaching prose.
            if scenario == "tno_1962" and bio:
                for opening_tag in {tag, source_tag} & tags:
                    if identity in {canonical_name(n) for n in openings.get(opening_tag, set())}:
                        original_bios[opening_tag] = bio
            continue
        portrait = portrait_for(game, character, name, (source_tags or {}).get(tag) or tag)
        if not portrait:
            continue
        identity_seen[tag].add(identity)
        image_id = "candidates/l_" + stable
        images[image_id] = portrait
        bio = bio or curated_bio(stable, normalize_name(str(name_key)), identity)
        item = {
            "id": stable,
            "name": name,
            "portrait": image_id,
        }
        if bio:
            item["bio"] = bio
        roles_out = []
        for role in roles:
            ideology = game.text.get(role["ideology_key"])
            if ideology and ideology not in roles_out:
                roles_out.append(ideology)
        if roles_out:
            item["ideology"] = roles_out[0]
        candidates[tag].append(item)

    if scenario in ("hoi4_1936", "hoi4_1939"):
        landon = game.sprite("GFX_portrait_Alf_Landon")
        if landon and not any(row["id"] == "usa_alf_landon" for row in candidates.get("USA", [])):
            bio = curated_bio("usa_alf_landon", "alf_landon")
            item = {
                "id": "usa_alf_landon",
                "name": {"zh": "阿尔夫·兰登", "en": "Alf Landon"},
                "portrait": "candidates/l_usa_alf_landon",
            }
            if bio:
                item["bio"] = bio
            ideology = game.text.get("conservatism")
            if ideology:
                item["ideology"] = ideology
            candidates.setdefault("USA", []).append(item)
            images[item["portrait"]] = landon

    # Stable, human-friendly order and a practical bound for countries with huge event rosters.
    for tag, entries in candidates.items():
        entries.sort(key=lambda row: (not row.get("bio"), row["name"].get("en", "").casefold(), row["id"]))
        if len(entries) > 100:
            candidates[tag] = entries[:100]
    keep = {row["portrait"] for entries in candidates.values() for row in entries}
    images = {key: path for key, path in images.items() if key in keep}

    opening_bios = {}
    for tag, country in countries.items():
        if tag in opening_only_tags:
            continue
        name = country.get("leader", {}).get("name", {}).get("en")
        matching_name = next((key for key in (*OPENING_BIOS, *(name for sc, name in SCENARIO_OPENING_BIOS if sc == scenario))
                              if canonical_name(key) == canonical_name(name or "")), None)
        if (scenario, matching_name) in SCENARIO_OPENING_BIOS or matching_name in OPENING_BIOS:
            zh, en = (SCENARIO_OPENING_BIOS[(scenario, matching_name)] if (scenario, matching_name) in SCENARIO_OPENING_BIOS
                      else OPENING_BIOS[matching_name])
            opening_bios[tag] = {"zh": zh, "en": en}
        elif name:
            person = country.get("leader", {})
            portrait_id = normalize_name(person.get("portrait", ""))
            portrait_base = re.sub(r"\d+$", "", portrait_id.removeprefix("l_"))
            source_tag = (source_tags or {}).get(tag) or tag
            bio = curated_bio(
                normalize_name(name), normalize_name(tag + "_" + name), normalize_name(source_tag + "_" + name),
                portrait_id, portrait_id.removeprefix("l_"), portrait_base,
            )
            if bio:
                opening_bios[tag] = bio
    notes = load_notes(scenario, countries, candidates)
    legacy = apply_candidate_notes(candidates, notes)
    stories = {}
    for tag, country in countries.items():
        if scenario == "tno_1962" and tag in opening_only_tags:
            # Reviewed opening-only entries use independently written prose.
            # Keep original mod descriptions and portraits out of that path.
            if intro := notes["countries"].get(tag):
                stories[tag] = {"intro": intro}
            continue
        source = (source_tags or {}).get(tag) or tag
        story = story_for(scenario, source, game.text.tables, notes["countries"].get(tag), country.get("summary"))
        if story:
            stories[tag] = story
    if scenario == "modern_world":
        # The full geographic dictionary may still be loading when the dossier opens.
        records = json.loads(read(ROOT / "data/scenarios/modern_world/countries.json"))["countries"]
        geo = json.loads(read(ROOT / "data/locales.json"))["geo"]
        for tag, story in stories.items():
            record = records[tag]
            name = record.get("display_name_en") or record["display_name"]
            zh = (notes["countryNameZh"].get(tag) or record.get("display_name_zh")
                  or geo.get(name, {}).get("zh"))
            if not zh:
                raise ValueError(f"Missing modern country name: {tag}")
            story["name"] = {"en": name, "zh": zh}
    opening_bios.update(notes["openingBios"])
    # Preserve a short introduction alongside the longer character history where both exist.
    for tag, bio in original_bios.items():
        if tag in notes["openingBios"]:
            stories.setdefault(tag, {})["openingHistory"] = bio
        else:
            opening_bios[tag] = bio
    payload = {"countries": candidates, "openingBios": opening_bios, "stories": stories}
    if legacy:
        payload["legacyLeaders"] = legacy
    return payload, images


def save_images(folder: str, images: dict[str, Path]) -> int:
    target = OUTPUT / folder / "candidates"
    target.mkdir(parents=True, exist_ok=True)
    for key, source in images.items():
        image = open_image(source)
        image.thumbnail((256, 320))
        image.save(target / f"{Path(key).name}.webp", quality=78, alpha_quality=75, method=6)
    return sum((target / f"{Path(key).name}.webp").stat().st_size for key in images)


def write_json(scenario: str, payload: dict) -> None:
    path = OUTPUT / f"{scenario}.leaders.json"
    path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")


def main() -> None:
    global CURATED_BIOS
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--text-only", action="store_true", help="Refresh dossier text without re-encoding portraits.")
    args = parser.parse_args()
    bios_path = ROOT / "data/scenario-rules/country_leader_bios.json"
    if bios_path.is_file():
        loaded = json.loads(read(bios_path))
        CURATED_BIOS = {key: value for key, value in loaded.items()
                        if isinstance(key, str) and isinstance(value, dict)
                        and isinstance(value.get("zh"), str) and isinstance(value.get("en"), str)}
    base_game = GameFiles(GAME, GAME / "localisation/simp_chinese")
    tno = GameFiles(TNO, TNO_ZH / "localisation")
    tfr = GameFiles(TFR, TFR / "localisation/simp_chinese")
    modern_rules = json.loads(read(ROOT / "data/scenario-rules/modern_world.country_profiles.json"))
    tno_rules = json.loads(read(ROOT / "data/scenario-rules/tno_1962.country_profiles.json"))
    modern_tags = modern_rules["tags"]
    opening_only = {
        "modern_world": frozenset(tag for tag, row in modern_rules["countries"].items()
                                  if row.get("reviewed_island_profile")),
        "tno_1962": frozenset(tno_rules.get("opening_data_only", ())),
    }
    scenarios = {
        "hoi4_1936": (base_game, "hoi4", None),
        "hoi4_1939": (base_game, "hoi4", None),
        "tno_1962": (tno, "tno_1962", GAME_TAG_ALIASES.get("tno_1962", {})),
        "modern_world": (tfr, "modern_world", modern_tags),
    }
    built = {}
    for scenario, (game, folder, aliases) in scenarios.items():
        built[scenario] = build_scenario(scenario, game, folder, aliases, opening_only.get(scenario, frozenset()))
    if args.text_only:
        for scenario, (payload, images) in built.items():
            folder = scenarios[scenario][1]
            for key in images:
                if not (OUTPUT / folder / f"{key}.webp").is_file():
                    raise FileNotFoundError(f"Run the full portrait build first: {key}")
            write_json(scenario, payload)
            print(f"{scenario}: {len(payload['stories'])} stories, {len(payload['openingBios'])} opening bios")
        return
    vanilla_images = {}
    for scenario in ("hoi4_1936", "hoi4_1939"):
        payload, images = built[scenario]
        vanilla_images.update(images)
        write_json(scenario, payload)
    total = save_images("hoi4", vanilla_images)
    print(f"hoi4 shared candidate images {len(vanilla_images)} files, {total / 1_000_000:.1f} MB")
    for scenario in ("tno_1962", "modern_world"):
        payload, images = built[scenario]
        write_json(scenario, payload)
        total = save_images(scenario, images)
        print(f"{scenario} {sum(map(len, payload['countries'].values()))} entries, {len(images)} portraits, {total / 1_000_000:.1f} MB")
    for scenario in ("hoi4_1936", "hoi4_1939"):
        payload = built[scenario][0]
        print(f"{scenario} {sum(map(len, payload['countries'].values()))} entries")


if __name__ == "__main__":
    main()
