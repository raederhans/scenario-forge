import json
import re
import subprocess

import pytest

from tools import build_scenario_annotation_packs as builder
from tools.build_scenario_annotation_packs import (
    PACKS, ROOT, SCENARIOS, Cluster, cluster_divisions, echelon, opening_oob,
    parse_oob, select_clusters,
)


def test_bookmark_oob():
    history = '''
        OOB = "GER_1936"
        # set_oob = "ignored"
        1940.1.1 = { set_oob = "future" }
        1939.8.14 = {
            if = { limit = { has_dlc = "No Step Back" } set_oob = "GER_1939_nsb" }
            else = { set_oob = "GER_1939" }
        }
        1939.8.15 = { capital = 10 }
    '''
    assert opening_oob(history, "1936.1.1") == "GER_1936"
    assert opening_oob(history, "1939.8.14.12") == "GER_1939"
    assert opening_oob(history, "1939.9.1") == "GER_1939"


def test_template_battalions_and_deployment():
    text = '''
        units = {
            division = { division_name = { name = "1st" } location = "123" division_template = "Armor" }
            division = { location = 321 division_template = "Guards" }
        }
        division_template = {
            name = "Armor"
            regiments = { light_armor = {} motorized = {} medium_armor = {} motorized = {} MBT = {} }
            support = { motorized = {} motorized = {} }
        }
        division_template = { name = "Guards" regiments = { local_rifles = {} } }
    '''
    assert parse_oob(text) == [(123, "arm"), (321, "inf")]


def test_cluster_uses_nearest_member_and_majority():
    positions = {1: (179, 0), 2: (-179, 0), 3: (179.8, 0), 4: (170, 0)}
    divisions = [(1, "inf"), (2, "mot"), (3, "mot"), (4, "cav")]
    assert cluster_divisions("GER", divisions, positions) == [
        Cluster("GER", 3, "mot", 3), Cluster("GER", 4, "cav", 1),
    ]
    assert [echelon(n) for n in (1, 2, 3, 8, 9)] == ["div", "div", "corps", "corps", "army"]


def test_cap_reserves_each_countrys_largest_cluster():
    large = [Cluster("AAA", i, "inf", i) for i in range(1, 155)]
    small = [Cluster("BBB", 1, "inf", 1), Cluster("BBB", 2, "inf", 2)]
    assert select_clusters(large + small) == list(reversed(large[-149:])) + [small[1]]


def test_labels_and_skipped_countries(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(builder, "SCENARIOS", tmp_path)
    monkeypatch.setattr(builder, "PACKS", tmp_path / "packs")
    scenario = tmp_path / "fixture"
    scenario.mkdir()
    (scenario / "manifest.json").write_text('{"bookmark_date":"1936.1.1"}')
    (scenario / "countries.json").write_text(json.dumps({
        "countries": dict.fromkeys(["AAA", "BBB", "EMPTY", "MISSING", "UNSET"], {}),
    }))
    histories = tmp_path / "history/countries"
    units = tmp_path / "history/units"
    histories.mkdir(parents=True)
    units.mkdir()
    for tag in ("AAA", "BBB", "EMPTY", "MISSING", "UNKNOWN", "UNSET"):
        (histories / f"{tag} - Country.txt").write_text(f'oob = "{tag}"' if tag != "UNSET" else "")
    for tag, provinces in (("AAA", [1, 2, 3, 4]), ("BBB", [1]), ("EMPTY", [])):
        (units / f"{tag}.txt").write_text("\n".join(
            f'division = {{ location = {pid} division_template = "Infantry" }}' for pid in provinces
        ))

    regions = {1: "north", 2: "north", 3: "west"}
    names = {"english": {"north": "Northern France"}, "simp_chinese": {"north": "北法兰西", "west": "西部"}}
    builder.build_pack("fixture", tmp_path, {pid: (pid * 10, 0) for pid in range(1, 5)}, (regions, names))
    counters = json.loads((builder.PACKS / "fixture.json").read_bytes())["counters"]
    assert [(c["label_en"], c["label_zh"]) for c in counters] == [
        ("Northern France Group 1", "北法兰西集团 1"), ("Northern France Group 2", "北法兰西集团 2"),
        ("Group 3", "西部集团"), ("Group 4", "第4集团"), ("Northern France Group", "北法兰西集团"),
    ]
    report = capsys.readouterr().out.splitlines()
    assert report[-2].endswith("（countries.json 中不存在）：UNKNOWN")
    assert report[-1].endswith("（缺少 OOB 或没有陆军师）：EMPTY, MISSING, UNSET")


@pytest.fixture(scope="module")
def counter_catalog():
    script = """
        import {UNIT_COUNTER_PRESETS, UNIT_COUNTER_ECHELONS} from './js/core/unit_counter_presets.js';
        console.log(JSON.stringify([UNIT_COUNTER_PRESETS.map(p => p.id), UNIT_COUNTER_ECHELONS.map(e => e[0])]));
    """
    return json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script], cwd=ROOT))


@pytest.mark.parametrize("scenario", ["hoi4_1936", "hoi4_1939", "tno_1962"])
def test_pack_contract(scenario, counter_catalog):
    raw = (PACKS / f"{scenario}.json").read_bytes()
    assert raw.endswith(b"\n") and b"\r" not in raw
    pack = json.loads(raw.decode("utf-8"))
    counters = pack["counters"]
    assert pack == {"version": 1, "scenarioId": scenario, "lines": [], "graphics": [], "counters": counters}
    assert 0 < len(counters) <= 150
    assert len({c["id"] for c in counters}) == len(counters)
    for field in ("label_en", "label_zh"):
        assert len({(c["nationTag"], c[field]) for c in counters}) == len(counters)
    countries = json.loads((SCENARIOS / scenario / "countries.json").read_text(encoding="utf-8"))["countries"]
    presets, echelons = counter_catalog
    for c in counters:
        assert set(c) == {"id", "nationTag", "presetId", "echelon", "label_en", "label_zh", "strengthText", "lon", "lat"}
        assert c["nationTag"] in countries
        assert re.fullmatch(r"[a-z0-9]+_\d+", c["id"])
        assert c["label_en"].strip() and c["label_zh"].strip()
        assert c["presetId"] in presets and c["echelon"] in echelons
        assert re.fullmatch(r"×[1-9]\d*", c["strengthText"])
        assert c["echelon"] == echelon(int(c["strengthText"][1:]))
        assert -180 <= c["lon"] <= 180 and -90 <= c["lat"] <= 90
        assert all(c[key] == round(c[key], 3) for key in ("lon", "lat"))
