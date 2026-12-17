"""Behavior at the boundary between the drawing map and scenario metadata."""
import json
from math import fsum
from pathlib import Path

import pytest
import shapely as sh

from map_builder.scenario_parcel_names import reviewed_labels, update_geo_names
from map_builder.scenario_place_rules import apply_place_rules
from scenario_builder.hoi4.reviewed_locations import review_victory_points
from tools.apply_tno_ural_review import reviewed_assignments
from tools.apportion_subdivided_population import split_observations
from tools.cartographic_geometry import (
    apply_neighborhoods, open_neighborhood, split_frontier, validate_partition,
)
from tools.cartographic_north import expand_city
from tools.cartographic_sectors import sectors
from tools.refine_political_boundaries import expand_members, flattened_splits


def test_neighborhood_opens_a_city_ring_and_replays_without_moving_the_outline():
    outer = sh.Polygon([(0, 0), (4, 0), (6, 0), (10, 0), (10, 10), (0, 10)])
    city = sh.box(4, 2, 6, 4)
    donor = outer.difference(city)
    rule = {"outer": [[4, 0], [6, 0]], "inland": [[6, 3], [4, 3]]}
    rest, grown = open_neighborhood(donor, city, rule)
    validate_partition([donor, city], [rest, grown])
    assert grown.covers(city)
    assert grown.boundary.intersection(outer.boundary).length == 2
    assert not rest.interiors
    assert open_neighborhood(rest, grown, rule) == (rest, grown)


@pytest.mark.parametrize("registry", ["owners", "controllers", "cores"])
def test_a_cosmetic_opening_cannot_cross_political_boundaries(registry):
    rule = {"maps": ["test"], "donor": "county", "city": "town"}
    with pytest.raises(ValueError, match="political boundary"):
        apply_neighborhoods(None, [rule], "test", **{registry: {"county": "A", "town": "B"}})


def test_city_has_independent_sides_and_the_lake_is_not_filled():
    city = sh.box(4, 4, 6, 6)
    lake = sh.box(1, 3, 2, 4)
    parent = sh.box(0, 0, 10, 10).difference(city).difference(lake)
    rule = {
        "city": "Capital",
        "lines": [
            [[4, 4], [2, 2], [0, 0]], [[6, 4], [8, 2], [10, 0]],
            [[6, 6], [8, 8], [10, 10]], [[4, 6], [2, 8], [0, 10]],
        ],
        "regions": [
            {"suffix": "south", "anchor": [5, 2]}, {"suffix": "east", "anchor": [8, 5]},
            {"suffix": "north", "anchor": [5, 8]}, {"suffix": "west", "anchor": [3, 5]},
        ],
    }
    children = sectors(parent, rule)
    assert len(children) == 4
    assert sh.union_all(children).equals(parent)
    for child in children:
        assert child.disjoint(lake.centroid)
        assert child.boundary.intersection(city.boundary).length == 2
    rule["regions"][0]["anchor"] = [4.5, 5]
    with pytest.raises(ValueError, match="anchor"):
        sectors(parent, rule)


def test_northern_expansion_preserves_islands_and_distant_riverbank():
    city = sh.box(0.25, 69, 0.35, 69.1)
    coast = sh.box(0, 68, 2, 69.2)
    island = sh.box(0.3, 69.25, 0.4, 69.3)
    donor = coast.difference(city).union(island)
    grown, rest = expand_city(city, donor, sh.box(0.1, 68.9, 0.5, 69.35))
    validate_partition([city, donor], [grown, rest])
    assert grown.covers(city) and grown.area > city.area
    assert rest.covers(island) and coast.covers(grown)
    assert expand_city(city, donor, island) == (city, donor)
    with pytest.raises(ValueError, match="too much"):
        expand_city(city, donor, coast)


def test_corrected_frontier_must_respect_the_coast_and_lakes():
    lake = sh.box(1, 3, 2, 4)
    west = sh.box(0, 0, 5, 10).difference(lake)
    east = sh.box(5, 0, 10, 10)
    seam = [(5, 0), (6, 4), (6, 7), (5, 10)]
    result = split_frontier(west, east, [2, 1], seam)
    validate_partition([west, east], result)
    assert result[0].contains(sh.Point(5.5, 5))
    assert split_frontier(*result, [2, 1], seam) == result
    with pytest.raises(ValueError, match="hole"):
        split_frontier(west, east, [2, 1], [(5, 0), (1.5, 3), (1.5, 4), (5, 10)])


def test_old_and_intermediate_projects_resolve_to_exact_leaf_ids():
    splits = flattened_splits({"A": ["A1", "A2"]}, {"A2": ["B", "C"]})
    assert splits == {"A": ["A1", "B", "C"], "A2": ["B", "C"]}
    records = {"collection": [{"name": "A2", "feature_ids": ["A", "A21"]}]}
    result = expand_members(records, splits)
    assert result == {"collection": [{"name": "A2", "feature_ids": ["A1", "B", "C", "A21"]}]}
    assert expand_members(result, splits) == result
    with pytest.raises(ValueError, match="Cycle"):
        flattened_splits({"A": ["B"]}, {"B": ["A"]})


def test_subdivision_conserves_measured_population_land_and_missingness():
    source = {"population": 1234.56, "land_area_km2": 36.2,
              "status": "ok", "source_epoch": 2020, "coverage_fraction": 1}
    children = ["west", "east", "island"]
    result = split_observations("county", source, children, [2, 8, 0], [1, 2, 1])
    assert fsum(row["population"] for row in result.values()) == pytest.approx(1234.56)
    assert fsum(row["land_area_km2"] for row in result.values()) == pytest.approx(36.2)
    assert result["island"]["density"] == 0
    assert result["east"]["density"] == pytest.approx(2 * result["west"]["density"])
    partial = dict(source, status="partial_coverage", coverage_fraction=.8)
    record = split_observations("county", partial, ["west"], [1], [1])["west"]
    assert record["density"] is None and record["statistical_parent_id"] == "county"
    with pytest.raises(ValueError, match="subdivision IDs"):
        split_observations("county", source, ["west", "west"], [1, 2], [2, 1])
    with pytest.raises(ValueError, match="nonzero"):
        split_observations("county", source, children, [0] * 3, [1] * 3)


def test_ural_assignments_expand_children_and_refuse_unexpected_claims():
    rules = {"owner_changes": [{"owner": "URL", "previous": "OUR", "feature_ids": ["old"]}],
             "replace_legacy_cores": {"ORN": ["OUR"]}}
    owners = {"A": "OUR", "B": "URL", "C": "ORN", "D": "ORN"}
    cores = {"A": ["OUR"], "B": ["URL"], "C": ["OUR"], "D": ["ORN", "BKR"]}
    lineage = {"old": ["A", "B"]}
    result = reviewed_assignments(owners, cores, rules, lineage)
    assert result["A"] == result["B"] == {"owner": "URL", "controller": "URL", "cores": ["URL"]}
    assert result["C"]["cores"] == ["ORN"]
    assert "D" not in result
    with pytest.raises(ValueError, match="owner"):
        reviewed_assignments(dict(owners, A="BKR"), cores, rules, lineage)
    with pytest.raises(ValueError, match="claims"):
        reviewed_assignments(owners, dict(cores, B=["URL", "ORN"]), rules, lineage)


def test_only_known_banks_inherit_period_town_names_and_aliases():
    rules = {"P": {"default": {"en": "New", "zh": "新名"}, "city_id": "C",
                   "through_1939": {"en": "Old", "zh": "旧名"}}}
    ids = ["P__SPLIT_EAST", "P__SPLIT_LAKE", "P__SPLIT_EAST__SPLIT_FAR"]
    labels, towns, _ = reviewed_labels("hoi4_1939", ids, rules=rules)
    assert labels == {ids[0]: {"en": "Old · East bank", "zh": "旧名 · 东岸"}}
    assert towns["C"]["zh"] == "旧名"
    assert reviewed_labels("tno_1962", ids, rules=rules)[1]["C"]["zh"] == "新名"
    geo = {"id::" + ids[0]: {"zh": "过时"}}
    update_geo_names(geo, labels, raw_keys=True)
    assert geo["id::" + ids[0]] == geo[ids[0]] == labels[ids[0]]


def test_duplicate_markers_require_a_replacement_and_preserve_ranked_sites():
    duplicate, kept = "CITY::gn::2016187", "CITY::ne::1159138133"
    rows = {cid: {"stable_key": f"id::{cid}", "name_en": "Town"} for cid in (duplicate, kept)}
    def is_hidden(cities, *, protected=(), capitals=None):
        doc = {"cities": {}, "capitals_by_tag": capitals or {}}
        apply_place_rules(doc, cities, set(), scenario_id="rcw_1919", protected_cities=protected)
        return doc["cities"].get(duplicate, {}).get("hidden", False)
    assert is_hidden(rows)
    assert not is_hidden({duplicate: rows[duplicate]})
    assert not is_hidden(rows, protected=[duplicate])
    assert not is_hidden(rows, capitals={"TAG": duplicate})


def test_a_tno_point_requires_the_right_edition_name_and_host():
    base = {"name": "Gisors", "state_id": 15, "province_id": 6569, "value": 7}
    point = dict(base, city_id="wrong", host_feature_id="wrong")
    review_victory_points([point], scenario_id="tno_1962", cities=[], owners={})
    assert point["match_method"] == "unmatched" and "city_id" not in point
    assert point["value"] == 7
    point = dict(base, name="Other")
    review_victory_points([point], scenario_id="tno_1962", cities=[], owners={})
    assert "city_id" not in point


def test_published_ural_capitals_and_minsk_districts_belong_to_the_opening_countries():
    root = Path(__file__).resolve().parents[1] / "data/scenarios/tno_1962"
    def read(name):
        return json.loads((root / (name + ".json")).read_text(encoding="utf-8"))
    owners = read("owners.by_feature")["owners"]
    markers = read("city_overrides")
    assert "OUR" not in owners.values()
    for tag, name in {"BKR": "Ufa", "URL": "Beloretsk", "ORN": "Orenburg", "GAY": "Gayny",
                      "ZLT": "Zlatoust", "TYM": "Tyumen"}.items():
        marker = markers["cities"][markers["capitals_by_tag"][tag]]
        assert marker["display_name"]["en"] == name
        assert owners[marker["host_feature_id"]] == tag
    for side in ("N", "S"):
        assert owners[f"RU_MRG_d7ef4389d36f__SPLIT_{side}"] == "TYM"
    children = read("manifest")["hierarchy_overrides"]["feature_splits"]["BY_INT_MINSK"]
    districts = read("district_groups.manual")["tags"]["OE03"]["districts"]
    assert len(children) >= 5 and "BY_INT_MINSK" not in owners
    for fid in [*children, "BY_CITY_MINSK"]:
        assert owners[fid] == "OE03"
        assert sum(fid in row["feature_ids"] for row in districts.values()) == 1


def test_later_oil_towns_are_scoped_and_explicit_alternate_history_survives():
    urengoy = "RU_RAY_50074027B17917543280875"
    lesosibirsk = "RU_RAY_50074027B42769338425370"
    ids = [urengoy, lesosibirsk]
    cid = "CITY::ne::1159146543"
    labels, towns, hidden = reviewed_labels("tno_1962", ids)
    assert labels[urengoy]["zh"] == "叶沃亚哈河流域" and cid in hidden
    assert labels[lesosibirsk]["en"] == "Lesosibirsk"
    assert towns["CITY::ne::1159146645"] == labels[lesosibirsk]
    assert reviewed_labels("hoi4_1936", ids)[0][lesosibirsk]["en"] == "Maklakovo"
    modern, cities, hidden = reviewed_labels("modern_world", ids)
    assert modern[urengoy]["en"] == "Novy Urengoy" and cid in cities and cid not in hidden


def test_subdivisions_reuse_the_first_statistical_baseline_and_reject_partial_migrations():
    from tools.apportion_subdivided_population import pending_splits
    lineage = {"bay": ["port", "coast"], "inland": ["north", "south"]}
    rows = {"bay": {}, "north": {"statistical_parent_id": "inland"}, "south": {"statistical_parent_id": "inland"}}
    prior = {"inland": {"children": ["north", "south"]}}
    assert pending_splits(lineage, rows, prior) == {"bay": ["port", "coast"]}
    for partial in ({**rows, "port": {}}, {**rows, "inland": {}}, {**rows, "north": {}}):
        with pytest.raises(ValueError, match="Incomplete"):
            pending_splits(lineage, partial, prior)


def test_subdivision_keeps_rights_except_for_the_reviewed_port():
    from tools.refine_political_boundaries import split_assignments
    parents = {"port": "bay", "town": "bay"}
    registry = {"owners": {"bay": "MAN"}, "cores": {"bay": ["MAN"]}}
    exceptions = {"port": {"previous": "MAN", "owner": "JAP"}}
    chosen = split_assignments(parents, registry, exceptions)
    assert chosen["port"] == {"parent_id": "bay", "owner": "JAP", "controller": "JAP", "cores": ["JAP"]}
    assert chosen["town"] == {"parent_id": "bay", "owner": "MAN", "controller": "MAN", "cores": ["MAN"]}
    registry["controllers"] = {"bay": "OTHER"}
    with pytest.raises(ValueError, match="Unexpected rights"):
        split_assignments(parents, registry, exceptions)


def test_anchor_rebind_uses_position_even_when_troops_are_abroad():
    from tools.refine_political_boundaries import rebind_roster_anchors
    anchor = {"lon": 1.2, "lat": 0.4, "featureId": "bay"}
    unit = {"id": "landing", "nationTag": "A", "anchor": anchor}
    roster = {"divisions": [unit, {"anchor": None}], "headquarters": [{}]}
    shapes = {"inland": sh.box(0, 0, 1, 1), "port": sh.box(1, 0, 2, 1)}
    splits = {"bay": ["inland", "port"]}
    assert rebind_roster_anchors(roster, shapes, splits) == 1
    assert anchor == {"lon": 1.2, "lat": 0.4, "featureId": "port"}
    assert rebind_roster_anchors(roster, shapes, splits) == 0
    anchor.update(lon=4, featureId="bay")
    with pytest.raises(ValueError, match="landing"):
        rebind_roster_anchors(roster, shapes, splits)


def test_published_primorye_towns_opening_states_and_landing_are_in_sync():
    data = Path(__file__).resolve().parents[1] / "data"
    root = data / "scenarios/tno_1962"

    def read(name):
        return json.loads((root / (name + ".json")).read_bytes())

    splits = read("manifest")["hierarchy_overrides"]["feature_splits"]
    coast = "RU_MRG_79a4de3821cf"
    parents = [coast, "RU_MRG_6b6c39533363", "RU_MRG_54f19a93b9db"]
    owners = read("owners.by_feature")["owners"]
    assert not owners.keys() & set(parents)
    assert [len(splits[parent]) for parent in parents] == [5, 3, 2]
    port = coast + "__SPLIT_URAJIO"
    inland = {fid for parent in parents for fid in splits[parent]} - {port}
    strategic = read("strategic_values.by_feature")
    assert len(inland) == 9
    assert {(owners[fid], strategic["bucket_by_feature"][fid]) for fid in inland} == {("MAN", "s408")}
    assert owners[port] == "JAP" and strategic["bucket_by_feature"][port] == "s809"
    groups = read("district_groups.manual")["tags"]
    south = groups["MAN"]["districts"]["southern_primorye"]["feature_ids"]
    assert set(south) == set(splits[coast]) - {port} | {"RU_RAY_50074027B15761543307374"}
    assert groups["JAP"]["districts"]["urajio"]["feature_ids"] == [port]
    cities = read("city_overrides")["cities"]
    vps = {p["province_id"]: p for p in strategic["victory_points"] if p["state_id"] in (809, 408)}
    for province, suffix in [(957, "URAJIO"), (3977, "SHUANGCHENGZI"), (6961, "LANGOUWAI"), (9926, "SUCHAN")]:
        vp = vps[province]
        city = cities[vp["city_id"]]
        assert city["host_feature_id"] == vp["host_feature_id"] == coast + "__SPLIT_" + suffix
        assert owners[city["host_feature_id"]] == vp["owner_tag"] and not city.get("hidden")
    marker = cities[vps[957]["city_id"]]
    assert marker["display_name"] == {"en": "Urajio", "zh": "海参崴"}
    assert {"Vladivostok", "符拉迪沃斯托克", "Haishenwai"} <= set(marker["aliases"])
    roster = json.loads((data / "operational_presets/divisions/tno_1962.json").read_bytes())
    landing = [u["anchor"]["featureId"] for u in roster["divisions"] if u["origin"]["provinceId"] == 957]
    assert set(landing) == {port}
