import json
from pathlib import Path
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from build_scenario_country_profiles import ProfileBuilder, Text
import build_country_leader_library as library


def test_historical_opening_data_can_use_existing_ideology_art_without_importing_new_images():
    builder = ProfileBuilder.__new__(ProfileBuilder)
    builder.ideologies = {"liberalism": {"icon": 4}}
    builder.subtypes = {}
    builder.spirits = {}
    builder.cosmetics = {}
    builder.game = SimpleNamespace(
        histories={"BRB": """set_politics = { ruling_party = liberalism }
            set_popularities = { liberalism = 100 }
            create_country_leader = {
                name = Adams
                ideology = liberalism_social_liberalism_subtype
                picture = NEW_PORTRAIT
            }
        """},
        subtypes={"liberalism_social_liberalism_subtype": "liberalism"},
        text=Text({"Adams": "亚当斯", "liberalism_social_liberalism_subtype": "社会自由主义"},
                  {"Adams": "Adams", "liberalism_social_liberalism_subtype": "Social Liberalism"}),
        gdp={"BRB": 0.105},
    )
    # No assets or game sprites exist on this fixture. Opening-only extraction must
    # rely on the existing ideology art rather than attempting to load new images.
    profile = builder.from_game("BRB", opening_only=True)
    assert profile["leader"] == {"name": {"zh": "亚当斯", "en": "Adams"},
                                 "subtype": "liberalism_social_liberalism_subtype"}
    assert profile.get("flag") is None
    assert profile["economy"]["gdp"] == 0.105
    assert builder.subtypes["liberalism_social_liberalism_subtype"]["icon"] == 4


def test_new_tno_archipelago_profiles_have_source_opening_politics():
    dossier = json.loads((ROOT / "data/country_profiles/v1/tno_1962.json").read_bytes())
    profiles = dossier["countries"]
    expected = {
        "BRB": ("Grantley Herbert Adams", "liberalism"),
        "FIJ": ("A. D. Patel", "progressivism"),
        "FWI": ("Lyman Lemnitzer", "despotism"),
        "SKN": ("Kenneth Blackburne", "despotism"),
        "SVI": ("Hector Allard", "despotism"),
    }
    for tag, (name, ideology) in expected.items():
        profile = profiles[tag]
        assert profile["leader"]["name"]["en"] == name
        assert profile["source"].startswith("workshop/2438003901/history/countries/")
        assert profile["ideology"] == ideology
        assert any(p["ideology"] == ideology for p in profile["parties"])
        assert profile["policies"] and profile["economy"]["gdp"] > 0
        assert profile["leader"]["subtype"] in dossier["subtypes"]
        assert all(s in dossier["spirits"] for s in profile.get("spirits", ()))


def test_reviewed_opening_only_country_does_not_import_candidate_art_or_game_story(tmp_path, monkeypatch):
    (tmp_path / "tno_1962.json").write_text(
        json.dumps({"countries": {"BRB": {"leader": {"name": {"en": "Adams", "zh": "亚当斯"}}}}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(library, "OUTPUT", tmp_path)
    monkeypatch.setattr(library, "load_notes", lambda *_: {
        "countries": {}, "openingBios": {}, "candidates": {},
    })
    # If the original game's candidate path were used, the incomplete game fixture
    # would attempt to resolve portraits, roles and story localization.
    game = SimpleNamespace(characters={"BRB_other_character": {}})
    payload, images = library.build_scenario("tno_1962", game, "tno_1962",
                                            opening_only_tags=frozenset({"BRB"}))
    assert payload == {"countries": {"BRB": []}, "openingBios": {}, "stories": {}}
    assert images == {}

def test_aaf_opening_profile_uses_reviewed_historical_flag_and_source_people():
    from PIL import Image

    dossier = json.loads((ROOT / "data/country_profiles/v1/tno_1962.json").read_bytes())
    profile = dossier["countries"]["AAF"]
    assert profile["source"].endswith("/AAF - French Antartica.txt")
    assert profile["ideology"] == "despotism"
    assert profile["leader"]["name"] == {
        "zh": "格扎维埃·里歇尔", "en": "Xavier Richert",
    }
    assert "portrait" not in profile["leader"]
    assert profile["leader"]["subtype"] in dossier["subtypes"]
    assert {person["name"]["en"] for person in profile["cabinet"]} == {
        "Jacques Dequecker", "Jacques-Yves Cousteau",
        "Jean Sapin-Jaloustre", "Pierre-Antoine Cousteau",
    }
    assert all("portrait" not in person for person in profile["cabinet"])
    assert "gdp" not in profile.get("economy", {})
    assert profile["flag"] == "flags/aaf"
    assert profile["flag_credits"]["license"] == "Public domain"
    assert profile["flag_credits"]["source"].startswith("https://commons.wikimedia.org/")
    flag = ROOT / "data/country_profiles/v1/tno_1962/flags/aaf.webp"
    with Image.open(flag) as image:
        assert image.format == "WEBP"
        assert image.size == (330, 220)
    notes = json.loads((ROOT / "data/scenario-rules/country_stories/tno_1962.json").read_bytes())
    generated = json.loads((ROOT / "data/country_profiles/v1/tno_1962.leaders.json").read_bytes())
    assert generated["countries"]["AAF"] == []
    assert generated["stories"]["AAF"]["intro"] == notes["countries"]["AAF"]
    assert generated["openingBios"]["AAF"] == notes["openingBios"]["AAF"]


def test_opening_only_country_can_have_independent_reviewed_story(tmp_path, monkeypatch):
    (tmp_path / "tno_1962.json").write_text(
        json.dumps({"countries": {"AAF": {"leader": {"name": {"en": "Richert", "zh": "里歇尔"}}}}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(library, "OUTPUT", tmp_path)
    intro = {"zh": "由法兰西国管理。", "en": "A French State dependency."}
    bio = {"zh": "开局由里歇尔领导。", "en": "Richert is the opening leader."}
    monkeypatch.setattr(library, "load_notes", lambda *_: {
        "countries": {"AAF": intro}, "openingBios": {"AAF": bio}, "candidates": {},
    })
    game = SimpleNamespace(characters={})
    payload, images = library.build_scenario("tno_1962", game, "tno_1962",
                                            opening_only_tags=frozenset({"AAF"}))
    assert payload == {"countries": {"AAF": []}, "openingBios": {"AAF": bio},
                       "stories": {"AAF": {"intro": intro}}}
    assert images == {}


def test_restored_tno_opening_population_matches_scenario_aggregation():
    from build_scenario_country_profiles import exclusive_opening_population

    profiles = json.loads((ROOT / "data/country_profiles/v1/tno_1962.json").read_bytes())["countries"]
    stats = json.loads((
        ROOT / "data/thematic_layers/scenario/country_stats_v1/tno_1962.json"
    ).read_bytes())["countries"]
    scenario = ROOT / "data/scenarios/tno_1962"
    strategic = json.loads((scenario / "strategic_values.by_feature.json").read_bytes())
    owners = json.loads((scenario / "owners.by_feature.json").read_bytes())["owners"]
    for tag in ("BRB", "FIJ", "FWI", "SKN", "SVI"):
        population = stats[tag]["scenario_population"]
        assert population > 0
        assert profiles[tag]["population"] == population

    # The uninhabited French Southern and Antarctic Lands have no 2020
    # GHSL population weights, but the original states assign opening staff.
    assert stats["AAF"]["scenario_population"] is None
    assert exclusive_opening_population(strategic, owners, "AAF") == 152
    assert profiles["AAF"]["population"] == 152
    weights = json.loads((ROOT / "data/country_profiles/v1/tno_1962.weights.json").read_bytes())
    aaf_weights = sum(weights["population"].get(fid, 0) for fid, tag in owners.items() if tag == "AAF")
    assert aaf_weights == 152


def test_opening_population_fallback_needs_exclusive_unique_state_hosts():
    from copy import deepcopy

    from build_scenario_country_profiles import exclusive_opening_population

    strategic = {
        "buckets": {
            "s1": {"owner_tag": "AAF", "state_id": 1, "manpower": 130},
            "s2": {"owner_tag": "AAF", "state_id": 2, "manpower": 15},
            "s3": {"owner_tag": "FRA", "state_id": 3, "manpower": 5},
        },
        "bucket_by_feature": {"A": "s1", "B": "s2", "C": "s3"},
    }
    owners = {"A": "AAF", "B": "AAF", "C": "FRA"}
    assert exclusive_opening_population(strategic, owners, "AAF") == 145

    assert exclusive_opening_population(strategic, {**owners, "B": "FRA"}, "AAF") is None
    assert exclusive_opening_population(strategic, {**owners, "C": "AAF"}, "AAF") is None

    shared = deepcopy(strategic)
    shared["bucket_by_feature"]["D"] = "s1"
    assert exclusive_opening_population(shared, {**owners, "D": "FRA"}, "AAF") is None

    duplicate = deepcopy(strategic)
    duplicate["buckets"]["s2"]["state_id"] = 1
    assert exclusive_opening_population(duplicate, owners, "AAF") is None
