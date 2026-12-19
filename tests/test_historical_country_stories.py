"""Ensure the historical dossiers publish the scenario-specific editorial text."""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from country_story_sources import load_notes, story_for


def _read(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8-sig"))


@pytest.mark.parametrize("scenario", ["hoi4_1936", "hoi4_1939", "tno_1962", "modern_world"])
def test_every_intro_power_leads_to_a_dossier_with_map_locations(scenario):
    entry = next(item for item in _read("data/scenarios/index.json")["scenarios"] if item["scenario_id"] == scenario)
    library = _read(f"data/country_profiles/v1/{scenario}.leaders.json")
    # Candidate IDs can move or retire during generation. Compare the published
    # map links to their source directly, independently of candidate migration.
    notes = _read(f"data/scenario-rules/country_stories/{scenario}.json")
    assert set(entry["presentation"]["powers"]) <= notes["places"].keys()
    for tag, locations in notes["places"].items():
        assert library["stories"][tag]["places"] == locations
        assert len({(place["lon"], place["lat"]) for place in locations}) >= 2
        assert all(place["en"].strip() and place["zh"].strip() for place in locations)


@pytest.mark.parametrize(
    "scenario, countries, bios",
    [
        ("hoi4_1936", {"CHU", "YUN", "YUE", "SHX", "HBC", "EHC", "NEA"}, {"CHU", "YUN", "YUE", "SHX"}),
        ("hoi4_1939", {"YUN", "SHX", "NCP", "RGC", "JSC", "JCC", "JCJ", "THG"}, {"NCP", "RGC", "YUN", "SHX"}),
        ("tno_1962", {"NCP", "SHX", "ROM", "INS", "GMA", "OE03", "KRS", "VOL"}, {"NCP", "GMA", "OE03"}),
    ],
)
def test_historical_dossiers_publish_all_editorial_entries(scenario, countries, bios):
    profiles = _read(f"data/country_profiles/v1/{scenario}.json")["countries"]
    library = _read(f"data/country_profiles/v1/{scenario}.leaders.json")
    map_owners = _read(f"data/scenarios/{scenario}/owners.by_feature.json")["owners"]
    notes = load_notes(scenario, profiles, library["countries"])

    assert countries <= notes["countries"].keys()
    assert bios <= notes["openingBios"].keys()
    assert countries <= set(map_owners.values())
    for tag, text in notes["countries"].items():
        assert library["stories"][tag]["intro"] == text
    for tag, text in notes["openingBios"].items():
        assert library["openingBios"][tag] == text
    assert countries <= notes["places"].keys()


@pytest.mark.parametrize("tag", ["YUN", "SHX", "SIK", "GXC", "MEN", "MAN", "MON", "ROM", "MEX"])
def test_two_historical_dates_have_distinct_opening_dossiers(tag):
    old = _read("data/country_profiles/v1/hoi4_1936.leaders.json")
    new = _read("data/country_profiles/v1/hoi4_1939.leaders.json")
    for lang in ("zh", "en"):
        assert old["stories"][tag]["intro"][lang] != new["stories"][tag]["intro"][lang]
        assert old["openingBios"][tag][lang] != new["openingBios"][tag][lang]


def test_editorial_intro_preserves_existing_bookmark_and_story_chapters():
    intro = {"zh": "新的开局背景。", "en": "New opening overview."}
    tables = {
        lang: {
            "SHX_THENEWORDER_DESC": f"{lang} original bookmark",
            "SHX_CountryInfo_Content.1": f"{lang} chapter title",
            "SHX_CountryInfo_Content_desc.1": f"{lang} chapter body",
        }
        for lang in ("zh", "en")
    }
    story = story_for("tno_1962", "SHX", tables, intro, None)
    assert story["intro"] == intro
    assert story["chapters"] == [
        {
            "title": {"zh": "开局背景", "en": "Opening background"},
            "body": {"zh": "zh original bookmark", "en": "en original bookmark"},
        },
        {
            "title": {"zh": "zh chapter title", "en": "en chapter title"},
            "body": {"zh": "zh chapter body", "en": "en chapter body"},
        },
    ]
