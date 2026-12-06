import json
import sys
from collections import defaultdict
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from build_hoi4_country_profiles import Assets, Hoi4Profiles, infer_archetype, load_dossiers


@pytest.fixture
def builder():
    game = SimpleNamespace(histories={}, ideas=defaultdict(lambda: ("", None, None)), sprite=lambda *names: None,
                           text={"democratic": {"zh": "民主", "en": "Democratic"}}, images={},
                           ideologies={"democratic": [30, 90, 150]})
    return Hoi4Profiles("hoi4_1939", game, game, game, Assets(), None)


def test_bookmark_overrides_country_and_inherits_policies(builder):
    builder.archetypes = {
        "base": {"enforcement": "general", "policies": {"press": "free", "assembly": ["free", "strict"]}},
        "middle": {"base": "base", "enforcement": "partial", "policies": {"press": "censored"}},
        "last": {"base": "middle", "policies": {"wages": "none"}},
    }
    country = {"archetype": "base"}
    bookmark = {"archetype": "last"}
    policies, source = builder.opening_policies("SPR", country, bookmark)
    assert source == {"kind": "archetype", "archetype": "last"}
    assert policies["press"] == [builder.option_ids["press"].index("censored"), "partial"]
    assert policies["assembly"] == [builder.option_ids["assembly"].index("free"), "strict"]
    assert policies["wages"] == [builder.option_ids["wages"].index("none"), "partial"]
    assert "refugees" not in policies
    assert len(policies["economy"]) == 1

    bookmark.update(policies={"press": "official"}, development={"literacy": "tertiary"})
    manual, source = builder.opening_policies("SPR", country, bookmark)
    assert source == {"kind": "manual", "archetype": "last", "inferred": ["assembly", "wages"]}
    assert manual["press"] == [builder.option_ids["press"].index("official"), "partial"]
    assert manual["literacy"] == [builder.option_ids["literacy"].index("tertiary")]
    assert manual["assembly"] == policies["assembly"]
    bookmark["policies"].update(assembly="free", wages="none")
    assert builder.opening_policies("SPR", country, bookmark)[1] == {"kind": "manual"}


@pytest.mark.parametrize(("tag", "expected"), [
    ("AST", "dominion"), ("HYD", "protectorate_traditional"), ("KOR", "colony_japanese"),
    ("KKP", "soviet_republic"), ("MAN", "puppet_regime"), ("SHX", "warlord"),
    ("SAU", "traditional_monarchy"), ("COL", "presidential_republic_latin"),
])
def test_scenario_archetypes(builder, tag, expected):
    assert infer_archetype(tag, builder.countries) == expected


@pytest.mark.parametrize(("tag", "kind", "parents", "expected"), [
    ("YUN", "military_administration", ["CHI"], "warlord"),
    ("CDX", "military_administration", ["SIC", "CHI"], "warlord"),
    ("CIH", "tusi", ["YUN", "CHI"], "protectorate_traditional"),
    ("GLG", "autonomous_region", ["QMA"], "protectorate_traditional"),
    ("LOL", "autonomous_region", ["CHU", "CHI"], "protectorate_traditional"),
    ("IMO", "autonomous_region", ["OMA"], "protectorate_traditional"),
    ("ALG", "military_administration", ["FRA"], "colony_french"),
    ("ALW", "autonomous_region", ["FRA"], "colony_french"),
    ("IFN", "colony", ["SPR"], "colony"), ("GRN", "colony", ["DEN"], "colony"),
    ("PHI", "commonwealth", ["USA"], "dominion"), ("ALK", "territory", ["USA"], "dominion"),
    ("NWT", "territory", ["CAN"], "dominion"), ("ROS", "territory", ["NZL"], "dominion"),
    ("PAP", "territory", ["AST", "ENG"], "dominion"), ("TST", "territory", ["AUS"], "dominion"),
    ("TST", "territory", ["SAF", "ENG"], "dominion"),
    ("PCZ", "territory", ["USA"], "colony"), ("SUB", "military_administration", ["USA"], "colony"),
])
def test_subject_archetype(tag, kind, parents, expected):
    countries = {parents[-1]: {}}
    for child, parent in zip([tag, *parents], parents):
        countries[child] = {"parent_owner_tag": parent}
    countries[tag]["subject_kind"] = kind
    assert infer_archetype(tag, countries) == expected


@pytest.mark.parametrize(("tag", "expected"), [
    ("EGY", "parliamentary"), ("LIE", "parliamentary"),
    ("MCO", "authoritarian_conservative"), ("FRO", "dominion"),
])
def test_country_archetype_override(builder, tag, expected):
    _, source = builder.opening_policies(tag, {}, {})
    assert source == {"kind": "archetype", "archetype": expected}


@pytest.mark.parametrize(("category", "value", "error"), [
    ("economy", "war_economy", "game_law"),
    ("press", "unknown", "option"),
    ("press", ["free", "sometimes"], "enforcement"),
])
def test_invalid_manual_policy(builder, category, value, error):
    with pytest.raises(ValueError, match=rf"GER/hoi4_1939/policies\.{category}:.*{error}"):
        builder.opening_policies("GER", {"archetype": "fascist"}, {"policies": {category: value}})


@pytest.mark.parametrize(("subtype", "share", "error"), [
    ("missing", 100, "subtype"), ("stalinism", 100, "subtype"), ("conservatism", 98, "share"),
])
def test_invalid_manual_party(builder, subtype, share, error):
    with pytest.raises(ValueError, match=rf"GER/hoi4_1939/parties\.items\.{error}"):
        builder.manual_parties("GER", {"items": [["democratic", subtype, share, "Party", "政党"]]})


@pytest.mark.parametrize("share", [-1, 101, float("inf"), float("-inf"), float("nan"), True, "5"])
def test_invalid_individual_share(builder, share):
    items = [["democratic", "conservatism", 100, "First", "甲"], ["democratic", "liberalism", share, "Second", "乙"]]
    with pytest.raises(ValueError, match=r"ENG/hoi4_1939/parties\.items\[1\]\.share"):
        builder.manual_parties("ENG", {"items": items})


@pytest.mark.parametrize("index", [-1, 1, 0.5, False, None])
def test_invalid_ruling_index(builder, index):
    with pytest.raises(ValueError, match=r"ENG/hoi4_1939/parties\.ruling"):
        builder.manual_parties("ENG", {"items": [["democratic", "conservatism", 100, "Party", "党"]], "ruling": index})


def test_manual_ruling_party(builder):
    builder.game.ideologies["fascism"] = [80, 60, 40]
    data = {"items": [["fascism", "falangism", 60, "First", "甲"], ["democratic", "liberalism", 0, "Second", "乙"],
                      ["democratic", "conservatism", 40, "Third", "丙"]]}
    parties = builder.manual_parties("ENG", data)
    assert [p["name"]["en"] for p in parties if p.get("ruling")] == ["Third"]
    parties = builder.manual_parties("ENG", {**data, "ruling": 0})
    assert [p["name"]["en"] for p in parties if p.get("ruling")] == ["First"]


def test_dossier_tags_and_duplicates(tmp_path):
    entry = json.dumps({"GER": {"hoi4_1936": {}}})
    (tmp_path / "one.json").write_text(entry)
    with pytest.raises(ValueError, match="GER/hoi4_1936/tag"):
        load_dossiers(tmp_path, "hoi4_1936", {})
    assert load_dossiers(tmp_path, "hoi4_1939", {}) == {}
    (tmp_path / "two.json").write_text(entry)
    with pytest.raises(ValueError, match="GER/hoi4_1936/tag: duplicate.*one.json.*two.json"):
        load_dossiers(tmp_path, "hoi4_1936", {"GER": {}})


@pytest.mark.parametrize("as_of, expected", [("1936-01-01", None), ("1939-08-14", ("Kidispei Choodu", "基季斯佩·乔杜"))])
def test_blank_term_marks_post_not_yet_created(builder, as_of, expected):
    builder.as_of = as_of
    builder.people = {"TAN": {"air_chief": [["1937-01-01", "", ""], ["", "Kidispei Choodu", "基季斯佩·乔杜"]]}}
    assert builder.holder("TAN", "air_chief") == expected


@pytest.mark.parametrize(("scenario", "us_gdp"), [("hoi4_1936", 84.9), ("hoi4_1939", 92.2)])
def test_gdp_estimates_are_calibrated_to_us_nominal_gdp(scenario, us_gdp):
    path = Path(__file__).resolve().parents[1] / "data/country_profiles/v1" / f"{scenario}.json"
    countries = json.loads(path.read_text(encoding="utf-8"))["countries"]
    assert countries["USA"]["economy"]["gdp"] == us_gdp
    with_population = [tag for tag, profile in countries.items() if profile.get("population")]
    with_gdp = [tag for tag in with_population if countries[tag]["economy"].get("gdp")]
    assert len(with_gdp) / len(with_population) > 0.9
    assert all(countries[tag]["economy"]["gdp_estimated"] is True for tag in with_gdp)
    assert countries["GER"]["economy"]["gdp"] > countries["ITA"]["economy"]["gdp"]
