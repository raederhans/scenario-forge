import json
import re
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import build_country_leader_library as library
from country_story_sources import biography, story_for


def test_localised_text_keeps_paragraphs_and_skips_placeholder_keys():
    tables = {
        "zh": {"test": r"§Y党内选举§!的结果公布以后，报馆的电话便没有停过。\n\n新任代表已经启程前往首都。", "empty": "占位符"},
        "en": {"test": r"§YThe party election§! kept the phones ringing at the newspaper.\n\nA delegate left for the capital.", "empty": "Placeholder"},
    }
    assert biography(tables, ["empty", "test"])["zh"].endswith("。\n\n新任代表已经启程前往首都。")
    assert biography(tables, ["empty"]) is None
    assert biography(tables, ["missing"]) is None


def test_story_uses_the_right_year_and_keeps_mod_bookmarks_out_of_modern_openings():
    tables = {lang: {"USA_GATHERING_STORM_DESC": "1936", "USA_BLITZKRIEG_DESC": "1939"}
              for lang in ("zh", "en")}
    assert story_for("hoi4_1936", "USA", tables, None, None)["intro"]["en"] == "1936"
    assert story_for("hoi4_1939", "USA", tables, None, None)["intro"]["zh"] == "1939"
    assert not story_for("modern_world", "USA", tables, None, None)


def test_character_country_uses_longest_valid_tag_prefix():
    tags = {"US", "USA", "USC"}
    assert library.char_country("USC_John_Smith", tags) == "USC"
    assert library.char_country("USA_John_Smith", tags) == "USA"
    assert library.char_country("John_Smith", tags) is None


def test_opening_leader_name_aliases_match_candidate_names():
    assert library.canonical_name("Franklin D. Roosevelt") == library.canonical_name("Franklin Delano Roosevelt")
    assert library.canonical_name("Joseph Stalin") == library.canonical_name("Iosif Stalin")


def test_untranslated_names_are_humanized_and_placeholders_filtered():
    assert library.humanize_character_id("BYA_bidia_dandaron", "BYA") == "Bidia Dandaron"
    assert library.is_placeholder("GER_no_definite_leader", {"zh": "GER_no_definite_leader", "en": "GER_no_definite_leader"})


def test_role_entries_keep_valid_unique_ideologies():
    game = SimpleNamespace(roles=lambda character, role: [
        [("ideology", "democratic"), ("desc", "POLITICS_DESC")], [("ideology", "democratic")], [("ideology", "none")], [],
    ])
    assert library.role_entries(game, "USA_Test") == [{"ideology_key": "democratic", "desc_key": "POLITICS_DESC"}]


def test_generated_records_use_safe_ids_and_image_references():
    loaded = {}
    for scenario in library.SCENARIOS:
        path = library.OUTPUT / f"{scenario}.leaders.json"
        assert path.is_file()
        payload = json.loads(path.read_text(encoding="utf-8"))
        loaded[scenario] = payload
        assert {"countries", "openingBios", "stories"} <= payload.keys()
        profiles = json.loads((library.OUTPUT / f"{scenario}.json").read_text(encoding="utf-8"))
        if scenario == "modern_world":
            assert payload["stories"].keys() == payload["openingBios"].keys() == profiles["countries"].keys()
            assert all(story["intro"] for story in payload["stories"].values())
            assert all(story["name"]["en"] and re.search("[一-鿿]", story["name"]["zh"])
                       for story in payload["stories"].values())
            assert payload["stories"]["JE"]["name"]["zh"] == "泽西岛"
            assert payload["stories"]["GE"]["name"]["zh"] == "格鲁吉亚"
            assert payload["stories"]["RE"]["name"]["zh"] == "留尼汪"
            rows = [row for section in ("countries", "legacyLeaders") for group in payload[section].values()
                    for row in group]
            for row in rows:
                assert re.search("[一-鿿]", row["name"]["zh"]), row["id"]
                assert row["bio"]["zh"] and row["bio"]["en"], row["id"]
            for lang in ("zh", "en"):
                for section in (payload["openingBios"], {k: s["intro"] for k, s in payload["stories"].items()}):
                    assert len({pair[lang] for pair in section.values()}) == len(section)
            de_santis = next(row for row in payload["countries"]["US"] if row["id"] == "fla_ron_desantis_char")
            assert de_santis in payload["legacyLeaders"]["FLA"]
            assert not any(row["id"] == de_santis["id"] for row in payload["countries"]["FLA"])
            assert not any(row["id"] == "tat_ayman_alzawahiri" for row in payload["countries"]["TAT"])
        assert set(payload["stories"]) <= profiles["countries"].keys()
        assert set(payload["openingBios"]) <= profiles["countries"].keys()
        prose = list(payload["openingBios"].values())
        for tag, story in payload["stories"].items():
            if "intro" in story:
                prose.append(story["intro"])
            if "openingHistory" in story:
                assert tag in payload["openingBios"]
                prose.append(story["openingHistory"])
            for chapter in story.get("chapters", []):
                prose.extend([chapter["title"], chapter["body"]])
        prose.extend(r["bio"] for rows in payload["countries"].values() for r in rows if "bio" in r)
        for entry in prose:
            assert entry["en"].strip() and entry["zh"].strip()
            assert not re.search(r"§|£|占位符|PLACEHOLDER|\\n|\$\w+\$", entry["zh"] + entry["en"], re.I)
        image_folder = "hoi4" if scenario.startswith("hoi4_") else scenario
        for tag, records in payload["countries"].items():
            assert len(records) <= 100
            ids = set()
            for row in records:
                assert re.fullmatch(r"[A-Za-z0-9_-]+", row["id"])
                assert row["id"] not in ids
                ids.add(row["id"])
                assert re.fullmatch(r"(?:candidates/)?[A-Za-z0-9_/-]+", row["portrait"])
                assert "." not in row["portrait"]
                assert set(row["name"]) >= {"zh", "en"}
                assert (library.OUTPUT / image_folder / f"{row['portrait']}.webp").is_file()
            opening = profiles["countries"].get(tag, {}).get("leader", {}).get("name", {}).get("en")
            if opening:
                assert library.canonical_name(opening) not in {
                    library.canonical_name(row["name"].get("en", "")) for row in records
                }
        for bios in payload["openingBios"].values():
            assert set(bios) >= {"zh", "en"}
    if "hoi4_1936" in loaded and "hoi4_1939" in loaded:
        names_1936 = {row["name"]["en"] for row in loaded["hoi4_1936"]["countries"]["ENG"]}
        names_1939 = {row["name"]["en"] for row in loaded["hoi4_1939"]["countries"]["ENG"]}
        assert "Neville Chamberlain" in names_1936
        assert "Stanley Baldwin" in names_1939
        assert "PRC" in loaded["hoi4_1936"]["openingBios"]
    if "tno_1962" in loaded:
        guangdong = loaded["tno_1962"]["stories"]["GNG"]
        assert "珠江" in guangdong["intro"]["zh"]
        assert any("Sony" in ch["title"]["en"] for ch in guangdong["chapters"])
        assert "Suzuki" in guangdong["openingHistory"]["en"]
        assert any(row["name"]["en"] == "Li Ka-shing" for row in loaded["tno_1962"]["countries"]["GNG"])
    for scenario in ("hoi4_1936", "hoi4_1939"):
        assert any(row["id"] == "usa_alf_landon" for row in loaded[scenario]["countries"]["USA"])
    if "modern_world" in loaded:
        assert any(row["name"]["en"] == "Bernie Sanders" for row in loaded["modern_world"]["countries"]["US"])
    if "tno_1962" in loaded:
        assert not any(row["id"] == "ger_no_definite_leader" for rows in loaded["tno_1962"]["countries"].values() for row in rows)
