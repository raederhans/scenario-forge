import json
from pathlib import Path
import sys

from PIL import Image
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from build_modern_country_profiles import allocate, merge_reviewed_islands, statistics


@pytest.fixture(scope="module")
def dossier():
    return json.loads((ROOT / "data/country_profiles/v1/modern_world.json").read_bytes())


def test_scenario_coverage(dossier):
    countries = json.loads((ROOT / "data/scenarios/modern_world/countries.json").read_bytes())["countries"]
    assert len(countries) == 297
    assert set(dossier["countries"]) == countries.keys() - {"AQ", "HM"}
    assert dossier["scenario_id"] == "modern_world" and dossier["as_of"] == "2026-01-01"
    g20 = set("AR AU BR CA CN DE FR GB ID IN IT JP KR MX RU SA TR US ZA".split())
    assert {code for code, p in dossier["countries"].items() if "summary" in p} == g20
    for code in g20:
        assert all(dossier["countries"][code]["summary"].get(lang) for lang in ("en", "zh"))


def test_opening_leadership_and_politics(dossier):
    countries = dossier["countries"]
    expected = {"US": "Donald Trump", "DE": "Friedrich Merz", "GB": "Keir Starmer",
                "JP": "Sanae Takaichi", "SY": "Ahmed al-Sharaa", "FLA": "Matthias Diependaele",
                "ABK": "Badra Gunba", "TUV": "Vladislav Khovalyg", "STC": "Aidarus al-Zoubaidi"}
    assert {code: countries[code]["leader"]["name"]["en"] for code in expected} == expected
    assert countries["FLA"]["flag"] != "f_fla"
    for code, profile in countries.items():
        assert profile["ideology"] in dossier["ideologies"], code
        for lang in ("en", "zh"):
            assert profile["leader"]["name"][lang].strip(), code
        if parties := profile.get("parties"):
            assert sum(party.get("ruling", False) for party in parties) == 1, code
            for party in parties:
                assert 0 <= party["share"] <= 100
                assert party["ideology"] == dossier["party_subtypes"][party["subtype"]]["ideology"]
                assert party["name"]["en"] and party["name"]["zh"]
        assert set(profile.get("spirits", ())) <= dossier["spirits"].keys()


def test_policy_and_image_references(dossier):
    groups = dossier["policy_groups"]
    assert groups.keys() == {"development", "political", "social", "labour", "economy", "military"}
    categories = [category for group in groups.values() for category in group]
    assert len(categories) == len(set(categories)) == len(dossier["policies"]) == 24
    assert set(categories) == dossier["policies"].keys()
    assert sum(len(p["options"]) for p in dossier["policies"].values()) == 210
    assert dossier["countries"]["US"]["policies"]["industry_development"] == [4]
    assert dossier["countries"]["US"]["policies"]["draft_exemption_laws"] == [4]
    assert dossier["ideologies"].keys() == {"democratic", "communism", "neutrality", "fascism"}

    images = ROOT / "data/country_profiles/v1/modern_world"
    sheet = dossier["icon_sheet"]
    rows = (sheet["count"] + sheet["columns"] - 1) // sheet["columns"]
    with Image.open(images / "icons.webp") as atlas:
        assert atlas.format == "WEBP"
        assert atlas.size == (sheet["columns"] * sheet["size"], rows * sheet["size"])
    icons = [row for category in dossier["policies"].values() for row in category["options"]]
    for row in [*dossier["ideologies"].values(), *icons]:
        assert 0 <= row["icon"] < sheet["count"]
        assert row["name"]["zh"] and row["name"]["en"]

    files = {spirit["image"] for spirit in dossier["spirits"].values()}
    for code, profile in dossier["countries"].items():
        if "flag" in profile:
            files.add(profile["flag"])
        assert all(m["post"] in {"head_of_state", "deputy", "head_of_government", "foreign_minister",
                                 "economy_minister", "security_minister"} for m in profile.get("cabinet", []))
        assert all(m["post"] in {"army_chief", "navy_chief", "air_chief", "high_command"}
                   for m in profile.get("military", []))
        for person in [profile["leader"], *profile.get("cabinet", []), *profile.get("military", [])]:
            if not person.get("portrait"):
                assert person is profile["leader"] and person.get("sources"), (code, person["name"])
                assert all(url.startswith("https://") for url in person["sources"])
                assert profile.get("flag") and profile.get("flag_credits"), code
                continue
            files.add(person["portrait"])
            if person["portrait"].startswith("portraits/"):
                assert person["portrait_credits"]
                for credit in person["portrait_credits"]:
                    assert credit["source"].startswith(("https://", "data/", "workshop/"))
                    if credit["source"].startswith("https://") and not credit.get("illustration"):
                        assert credit["author"] and credit["license"]
                    if credit.get("license", "").startswith("CC"):
                        assert credit["license_url"].startswith("https://creativecommons.org/")
            if "subtype" in person:
                assert person["subtype"] in dossier["subtypes"]
        for category, positions in profile.get("policies", {}).items():
            assert len(positions) == 1 and 0 <= positions[0] < len(dossier["policies"][category]["options"]), code
    packaged = {p.stem for p in images.glob("*.webp")}
    packaged.update(f"portraits/{p.stem}" for p in (images / "portraits").glob("*.webp"))
    packaged.update(f"flags/{p.stem}" for p in (images / "flags").glob("*.webp"))
    assert packaged == {"icons", *files}
    for name in files:
        with Image.open(images / f"{name}.webp") as image:
            assert image.format == "WEBP"
            image.load()


def test_economic_allocation(dossier):
    amounts, estimated = allocate({"AA": {"A": 1, "B": 3}, "BB": {"A": 4}, "CC": {"C": 5}},
                                 {"AA": 120, "BB": 200, "CC": 400})
    assert amounts == {"A": 230, "B": 90, "C": 400}
    assert estimated == {"A", "B"}
    us = dossier["countries"]["US"]
    assert 330_000_000 <= us["population"] <= 350_000_000
    assert 27_000 <= us["economy"]["gdp"] <= 31_000
    assert "gdp_estimated" not in us["economy"]
    for code in ("RSF", "M23", "ABK", "PMR", "CA", "QUE"):
        profile = dossier["countries"][code]
        assert profile["economy"]["gdp_estimated"] and profile["population"] > 0


def test_prior_year_gdp_uses_the_same_scenario_boundaries(tmp_path):
    for file, values in {
        "NY.GDP.MKTP.CD.2023": {"SY": 100, "IL": 10},
        "NY.GDP.MKTP.CD.2024": {"SY": None, "IL": 200},
        "SP.POP.TOTL.2024": {"SY": 1000, "IL": 2000},
    }.items():
        rows = [{"country": {"id": iso}, "value": value} for iso, value in values.items()]
        (tmp_path / f"{file}.json").write_text(json.dumps([{}, rows]))
    population, gdp, estimated = statistics(tmp_path, {}, {})
    assert gdp.keys() == population.keys() == {"SY", "SDF", "SWD", "IL"}
    assert sum(gdp.values()) == pytest.approx(300)
    assert sum(population.values()) == pytest.approx(3000)
    assert gdp["IL"] > 200 and estimated == gdp.keys()


def test_reviewed_island_profiles_are_replayable(dossier):
    rules = json.loads((ROOT / "data/scenario-rules/modern_world.country_profiles.json").read_bytes())
    images = ROOT / "data/country_profiles/v1/modern_world"
    generated = merge_reviewed_islands({"countries": {}}, rules, images)["countries"]
    expected = set("AG AI AS AW BB BL BM CK CW DM FJ FM GD GU KI KN KY LC MF MH MP MS NC NR NU PF PW SB SX TC TO TV VC VG VI VU WF WS".split())
    assert set(generated) == expected
    assert generated == {tag: dossier["countries"][tag] for tag in expected}
    for tag, profile in generated.items():
        assert profile["leader"]["name"]["zh"] and profile["leader"]["title"]["en"], tag
        assert profile["leader"]["sources"] and profile["population"] > 0, tag
        assert profile["economy"]["gdp"] > 0, tag
        assert set(profile["statistics_sources"]) == {"population", "gdp_usd"}, tag
        for row in profile["statistics_sources"].values():
            assert row["year"] <= 2024 and row["source"].startswith("https://"), tag
    assert generated["BL"]["leader"]["name"]["en"] == "Xavier Lédée"
    assert generated["BL"]["flag"] == "f_fra"
    assert generated["NR"]["leader"]["name"]["en"] == "David Adeang"
    assert generated["TV"]["leader"]["name"]["en"] == "Feleti Teo"
    assert generated["MP"]["leader"]["name"]["en"] == "David M. Apatang"
    assert generated["TO"]["leader"]["name"]["en"] == "Lord Fakafanua"
    assert generated["VC"]["leader"]["name"]["en"] == "Godwin Friday"
