import json
import subprocess
import sys

from shapely.geometry import LineString

from tools.build_rcw_annotation_pack import OUTPUT, ROOT, SCENARIO, join_segments, regional_lines, shared_fronts


def test_shared_fronts():
    arcs = []
    arc_ids = {}
    geometries = []
    owners = {}

    def square(x, y, height, owner):
        corners = [(x, y), (x + 1, y), (x + 1, y + height), (x, y + height)]
        ring = []
        for a, b in zip(corners, corners[1:] + corners[:1]):
            if (b, a) in arc_ids:
                ring.append(~arc_ids[b, a])
            else:
                arc_ids[a, b] = len(arcs)
                ring.append(len(arcs))
                arcs.append([a, b])
        feature = str(len(geometries))
        owners[feature] = owner
        geometries.append({"type": "Polygon", "properties": {"id": feature}, "arcs": [ring]})

    for y, height, right in [(0, 1, "white"), (1, 1, "white"), (2.1, 1, "white"),
                             (4, 0.1, "white"), (5, 1, "neutral")]:
        square(0, y, height, "red" if y != 1 else "red_ally")
        square(1, y, height, right)
    topology = {"arcs": arcs, "objects": {"political": {"geometries": geometries}}}
    fronts = shared_fronts(topology, owners, {"red": "rcw_red", "red_ally": "rcw_red",
                                              "white": "rcw_white", "neutral": "rcw_national"})
    assert sorted(sorted(line) for line in fronts) == [
        [(1, 0), (1, 1), (1, 2)], [(1, 2.1), (1, 3.1)], [(1, 4), (1, 4.1)]
    ]


def test_join_segments():
    # Two short pieces with a 189 km gap survive together. The next gap is 211 km.
    parts = [[(0, 0.5), (0, 0)], [(0, 2.2), (0, 2.7)], [(0, 5.6), (0, 4.6)],
             [(0, 10), (0, 10.1)]]
    assert sorted(join_segments(parts, axis=1)) == [[[0, 0], [0, 2.7]], [[0, 4.6], [0, 5.6]]]


def test_regional_selection():
    parts = [[(x, 50), (x + span, 50)] for x, span in [(16, 6), (26, 7), (37, 8)]]
    lines = regional_lines(parts)
    assert [line["label_zh"] for line in lines] == ["南方战线（西段）", "南方战线（东段）"]
    assert [line["points"][0][0] for line in lines] == [26, 37]
    lines = regional_lines([parts[-1], [(16, 50), (18, 50)]])
    assert [line["label_zh"] for line in lines] == ["南方战线"]


def test_pack_contract():
    pack = json.loads(OUTPUT.read_bytes())
    assert set(pack) == {"version", "scenarioId", "lines", "graphics", "counters"}
    assert pack["version"] == 1 and pack["scenarioId"] == "rcw_1919"
    assert 4 <= len(pack["lines"]) <= 7
    assert any(line["label_zh"] == "外里海战线" for line in pack["lines"])
    assert 3 <= len(pack["graphics"]) <= 6
    assert 8 <= len(pack["counters"]) <= 14
    manifest = json.loads((SCENARIO / "manifest.json").read_bytes())
    west, south, east, north = manifest["region"]["bounds"]
    countries = json.loads((SCENARIO / "countries.json").read_bytes())["countries"]

    def check_point(lon, lat):
        assert -180 <= lon <= 180 and south <= lat <= north
        assert (lon - west) % 360 <= (east - west) % 360
        assert (round(lon, 3), round(lat, 3)) == (lon, lat)

    ids = set()
    for group in ("lines", "graphics", "counters"):
        for item in pack[group]:
            assert item["id"] and item["id"] not in ids
            ids.add(item["id"])
            assert item["label_en"] and item["label_zh"]
            if group == "counters":
                assert item["nationTag"] in countries
                assert item["presetId"] in {"inf", "hq", "cav"} and item["echelon"] == "army"
                assert item["strengthText"] == ""
                check_point(item["lon"], item["lat"])
            else:
                if group == "lines":
                    assert item["kind"] in {"frontline", "offensive_line", "spearhead_line", "defensive_line"}
                    assert 2 <= len(item["points"]) <= 60
                    assert LineString(item["points"]).is_simple
                else:
                    assert item["kind"] in {"attack", "retreat", "supply", "naval", "encirclement", "theater"}
                    assert 3 <= len(item["points"]) <= 5
                for lon, lat in item["points"]:
                    check_point(lon, lat)


def test_check():
    subprocess.run([sys.executable, "tools/build_rcw_annotation_pack.py", "--check"], cwd=ROOT, check=True)
