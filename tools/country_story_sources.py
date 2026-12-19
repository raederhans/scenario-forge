"""Bilingual scenario background and biographies from local game text and editorial notes."""
import json
import re
from pathlib import Path


STORY_ROOT = Path(__file__).resolve().parents[1] / "data/scenario-rules/country_stories"
BOOKMARK = {"hoi4_1936": "GATHERING_STORM", "hoi4_1939": "BLITZKRIEG", "tno_1962": "THENEWORDER"}
# The remaining sections in these files are instructions for the original game UI.
LAST_HISTORY_CHAPTER = {"BRG": 3, "CHI": 3, "YUN": 6}


def clean_prose(value):
    value = re.sub(r"§.", "", value).replace(r"\"", '"').replace(r"\n", "\n")
    value = re.sub(r"[ \t]+", " ", value)
    return "\n\n".join(p.strip() for p in value.splitlines() if p.strip())


def bilingual(tables, key):
    pair = {lang: clean_prose(tables[lang].get(key, "")) for lang in ("zh", "en")}
    if any(not s or re.search(r"£|\[[^\]]+\]|\$[\w.]+\$|PLACEHOLDER|占位符", s, re.I) for s in pair.values()):
        return None
    return pair


def biography(tables, keys):
    for key in filter(None, keys):
        bio = bilingual(tables, key)
        if bio and len(bio["zh"]) >= 25 and len(bio["en"]) >= 55 and re.search("[一-鿿]", bio["zh"]):
            return bio
    return None


def story_for(scenario, source, tables, intro, summary):
    chapters = []
    bookmark = bilingual(tables, f"{source}_{BOOKMARK[scenario]}_DESC") if scenario in BOOKMARK else None
    if scenario == "tno_1962":
        for index in range(1, LAST_HISTORY_CHAPTER.get(source, 20) + 1):
            key = f"{source}_CountryInfo_Content"
            title = bilingual(tables, f"{key}.{index}")
            body = bilingual(tables, f"{key}_desc.{index}")
            if title and body:
                chapters.append({"title": title, "body": body})
    if bookmark and not (intro or summary):
        # Keep the lead visible without making the reader scroll past a whole chapter.
        parts = {lang: text.partition("\n\n") for lang, text in bookmark.items()}
        if all(p[2] and len(p[0]) >= 25 for p in parts.values()):
            intro = {lang: p[0] for lang, p in parts.items()}
            bookmark = {lang: p[2] for lang, p in parts.items()}
        else:
            intro, bookmark = bookmark, None
    if bookmark:
        chapters.insert(0, {"title": {"zh": "开局背景", "en": "Opening background"}, "body": bookmark})
    story = {}
    if intro:
        story["intro"] = intro
    if chapters:
        story["chapters"] = chapters
    return story


def load_notes(scenario, countries, candidates):
    notes = json.loads((STORY_ROOT / f"{scenario}.json").read_text(encoding="utf-8-sig"))
    candidate_ids = {r["id"] for rows in candidates.values() for r in rows}
    for section in ("countries", "openingBios", "candidates"):
        known = candidate_ids if section == "candidates" else countries
        for key, entry in notes[section].items():
            if key not in known or not all(entry.get(lang, "").strip() for lang in ("zh", "en")):
                raise ValueError(f"Invalid {scenario} {section} entry: {key}")
    for tag, places in notes.get("places", {}).items():
        if tag not in countries or not isinstance(places, list) or not places:
            raise ValueError(f"Invalid {scenario} story locations: {tag}")
        for place in places:
            if not (all(isinstance(place.get(lang), str) and place[lang].strip() for lang in ("zh", "en"))
                    and type(place.get("lon")) in (int, float) and -180 <= place["lon"] <= 180
                    and type(place.get("lat")) in (int, float) and -90 <= place["lat"] <= 90):
                raise ValueError(f"Invalid {scenario} story location for {tag}: {place}")
    return notes


def apply_candidate_notes(candidates, notes):
    """Correct workshop tag collisions while retaining the original IDs for saved projects."""
    names = notes.get("candidateNames", {})
    destinations = notes.get("candidateMoves", {})
    known_ids = {row["id"] for rows in candidates.values() for row in rows}
    unknown = (names.keys() | destinations.keys()) - known_ids
    if unknown:
        raise ValueError(f"Unknown candidates in story corrections: {sorted(unknown)}")
    legacy = {}
    moved = []
    for tag, rows in candidates.items():
        active = []
        for row in rows:
            key = row["id"]
            if key in names:
                row["name"] = {**row["name"], **names[key]}
            if key in notes["candidates"]:
                row["bio"] = notes["candidates"][key]
            if key not in destinations:
                active.append(row)
                continue
            previous, destination = destinations[key]
            if previous != tag or (destination is not None and destination not in candidates):
                raise ValueError(f"Invalid candidate move for {tag}/{key}")
            legacy.setdefault(tag, []).append(row)
            if destination:
                moved.append((destination, row))
        candidates[tag] = active
    for destination, row in moved:
        candidates[destination].append(row)
    return legacy
