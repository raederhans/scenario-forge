"""Exercise geographic and political projection through the real publication helpers."""
from copy import deepcopy

import pytest
from shapely import box, union_all

from map_builder.regional_geometry import _encode_exact_coverage
from tools import refine_world_parcels
from tools.cartographic_geometry import PoliticalCanvas, absorb_enclosed_fragments
from tools.complete_parcel_coverage import project_groups
from tools.recover_shell_islands import recovered_host
from tools.refine_world_parcels import refine
from tools.refresh_world_parcels import reconcile_coastal_names, reconcile_lineage
from tools.repair_island_openings import plan_openings
from tools.repair_nested_parcels import clip_municipality, merge_island_coverage


def topology(**shapes):
    payload = _encode_exact_coverage(list(shapes), list(shapes.values()))
    payload["objects"]["political"]["computed_neighbors"] = [[] for _ in shapes]
    return payload


def registry(**tags):
    return {"owners": tags, "controllers": dict(tags), "cores": {fid: [tag] for fid, tag in tags.items()}}


def test_town_clipping_removes_double_selection_without_dropping_land():
    town, whole = box(1, 1, 2, 2), box(0, 0, 4, 4)
    canvas = PoliticalCanvas(topology(A=town, B=whole))
    rule = {"specific": "A", "surrounding": "B"}
    rights = registry(A="X", B="X")
    report = clip_municipality(canvas, rule, rights)
    assert report["overlap_km2"] > 0
    assert canvas.shape("A").equals(town)
    assert canvas.shape("B").equals(whole.difference(town))
    assert not clip_municipality(canvas, rule, rights)


def test_reviewed_coastal_names_apply_to_preexisting_parcels_without_changing_land():
    source = topology(**{"JP_PRIMARY_GAP_2": box(1, 0, 2, 1), "HK_ADM1_HKG-5155": box(3, 2, 4, 3),
                         "HK_ADM1_HKG-5170": box(1, 2, 2, 3), "other": box(5, 0, 6, 1)})
    rows = source["objects"]["political"]["geometries"]
    for row, name in zip(rows, ["Japan", "Siu Ma Shan", "Lantau Island", "Unrelated"]):
        row["properties"]["name"] = name
    names = reconcile_coastal_names(source)
    assert names == {"JP_PRIMARY_GAP_2": {"en": "Hahajima", "zh": "母岛"},
                     "HK_ADM1_HKG-5155": {"en": "Eastern District", "zh": "东区"},
                     "HK_ADM1_HKG-5170": {"en": "Islands District", "zh": "离岛区"}}
    assert rows[1]["properties"]["aliases"] == ["Siu Ma Shan"]
    assert rows[3]["properties"]["name"] == "Unrelated"
    assert PoliticalCanvas(source).shape("JP_PRIMARY_GAP_2").equals(box(1, 0, 2, 1))
    assert reconcile_coastal_names(source) == {}


def test_no_implicit_municipal_transfer_with_incomplete_or_different_rights():
    for table in [registry(A="X", B="Y"), registry(A="X"), registry(Z="X")]:
        canvas = PoliticalCanvas(topology(A=box(1, 1, 2, 2), B=box(0, 0, 4, 4)))
        with pytest.raises(ValueError, match="rights"):
            clip_municipality(canvas, {"specific": "A", "surrounding": "B"}, table)
        assert not canvas.changed


def test_island_keeps_its_identity_and_optional_backing():
    base, island = box(0, 0, 3, 3), box(.1, 0, 3.3, 3)
    canvas = PoliticalCanvas(topology(A=island, B=base))
    result = merge_island_coverage(canvas, "A", "B")
    assert result["additional_km2"] > 0
    assert canvas.shape("A").equals(island.union(base))
    assert canvas.shape("B").equals(base)
    assert merge_island_coverage(canvas, "A", "B") is None


def archipelago():
    west = box(-3, -2, -2, -1)
    east = box(2, -2, 3, -1)
    islet = box(2.1, -3, 2.15, -2.9)
    source = topology(A=union_all([west, east, islet]))
    rule = {"parent": "A", "maps": ["demo"], "whole_components": True, "regions": [
        {"suffix": "WEST", "en": "West", "zh": "西", "component_anchors": [[-2.5, -1.5]],
         "area_range_km2": [12000, 13000]},
        {"suffix": "EAST", "en": "East", "zh": "东", "component_anchors": [[2.5, -1.5]],
         "keep_remaining": True, "area_range_km2": [12000, 13000]},
    ]}
    return rule, source, west, east.union(islet)


def test_archipelago_only_regroups_whole_existing_components():
    rule, data, west, east = archipelago()
    splits, _ = refine(data, "demo", {}, rules=[rule])
    assert splits == {"A": ["A__SPLIT_WEST", "A__SPLIT_EAST"]}
    canvas = PoliticalCanvas(data)
    assert canvas.shape("A__SPLIT_WEST").equals(west)
    assert canvas.shape("A__SPLIT_EAST").equals(east)
    assert refine(data, "demo", {}, rules=[rule]) == ({}, [])


def test_nested_subdivision_projects_only_final_leaves_and_retains_intermediate_alias(monkeypatch):
    rule, data, west, east = archipelago()
    inner = {"parent": "A__SPLIT_EAST", "maps": ["demo"], "whole_components": True, "regions": [
        {"suffix": "PORT", "en": "Port", "zh": "港口", "component_anchors": [[2.5, -1.5]],
         "area_range_km2": [12000, 13000]},
        {"suffix": "ISLE", "en": "Isle", "zh": "小岛", "component_anchors": [[2.12, -2.95]],
         "area_range_km2": [50, 70]},
    ]}
    monkeypatch.setattr(refine_world_parcels, "component_rules", lambda scope: [rule])
    monkeypatch.setattr(refine_world_parcels, "mainland_rules", lambda scope: [inner])
    active, aliases, changed = refine_world_parcels.split_components(data, "demo", {})
    leaves = ["A__SPLIT_WEST", "A__SPLIT_EAST__SPLIT_PORT", "A__SPLIT_EAST__SPLIT_ISLE"]
    assert active == {"A": leaves}
    assert aliases == {"A__SPLIT_EAST": leaves[1:]}
    assert changed == set(leaves)
    canvas = PoliticalCanvas(data)
    assert set(canvas.indices) == set(leaves)
    assert union_all([canvas.shape(key) for key in leaves]).equals(west.union(east))
    assert refine_world_parcels.split_components(data, "demo", {}) == ({}, {}, set())
    islet = box(2.11, -2.98, 2.14, -2.92)
    assert recovered_host("demo", "A", canvas.indices, islet, canvas.shape) == leaves[2]
    with pytest.raises(ValueError, match="Ambiguous"):
        recovered_host("demo", "A", canvas.indices, east, canvas.shape)
    with pytest.raises(ValueError, match="Incomplete"):
        recovered_host("demo", "A", leaves[1:], islet, canvas.shape)


def test_earlier_island_subdivision_resolves_a_retired_water_mask_host(tmp_path, monkeypatch):
    import json
    from tools import recover_shell_islands

    rule, data, _, east = archipelago()
    (tmp_path / "parcel_archipelagos.json").write_text(json.dumps({"entries": [rule]}), encoding="utf8")
    monkeypatch.setattr(recover_shell_islands, "RULE_PATH", tmp_path / "shell_islands.json")
    refine(data, "demo", {}, rules=[rule])
    canvas = PoliticalCanvas(data)
    assert recovered_host("demo", "A", canvas.indices, east, canvas.shape) == "A__SPLIT_EAST"


def test_fragment_joined_by_a_river_edit_must_be_connected_to_its_own_mainland():
    rule = {"maps": ["demo"], "source": "A", "target": "B", "anchor": [1.5, 1.5],
            "joined_source_anchor": [5, 2]}
    joined = PoliticalCanvas(topology(A=box(1, 0, 6, 4), B=box(0, 0, 1, 4)))
    absorb_enclosed_fragments(joined, [rule], "demo")
    assert not joined.changed
    with pytest.raises(ValueError, match="oversized"):
        absorb_enclosed_fragments(joined, [dict(rule, joined_source_anchor=[0.5, 1])], "demo")
    island = box(1.4, 1.4, 1.6, 1.6)
    split = PoliticalCanvas(topology(A=box(4, 0, 6, 4).union(island), B=box(0, 0, 4, 4).difference(island)))
    absorb_enclosed_fragments(split, [rule], "demo")
    assert split.shape("A").equals(box(4, 0, 6, 4))
    assert split.shape("B").equals(box(0, 0, 4, 4))


@pytest.mark.parametrize("change", ["lost", "duplicate", "oversize"])
def test_reject_changed_or_ambiguous_islands_before_retiring_parent(change):
    rule, data, *_ = archipelago()
    old = deepcopy(data)
    child = rule["regions"][1]
    if change == "lost":
        child.pop("keep_remaining")
    elif change == "duplicate":
        child["component_anchors"] = [[-2.5, -1.5]]
    else:
        child["area_range_km2"] = [50, 100]
    with pytest.raises(ValueError):
        refine(data, "demo", {}, rules=[rule])
    assert data == old


def test_redirect_retains_full_duplicate_parent_without_selecting_an_unrelated_single_sliver():
    overrides = {"feature_splits": {"P": ["a", "b"], "Q": ["c", "d"]}}
    reconcile_lineage({"hierarchy_overrides": overrides}, {"d": ["d1", "d2"]},
                      {"a": "center", "b": "center", "c": "other"})
    assert overrides["feature_splits"] == {"P": ["center"], "Q": ["d1", "d2"], "d": ["d1", "d2"]}
    assert overrides["feature_redirects"]["c"] == "other"


def test_group_projection_moves_only_reviewed_members_and_drops_empty_district():
    groups = {"tags": {"X": {"districts": {
        "old": {"feature_ids": ["retired", "B"]},
        "new": {"name_en": "Coast", "name_zh": "海岸", "feature_ids": ["A"]},
    }}}}
    plan = {"B": ("X", "new")}
    assert project_groups(groups, ["retired"], plan, {"A": "X", "B": "X"}) == {"X": {"old", "new"}}
    assert list(groups["tags"]["X"]["districts"]) == ["new"]
    assert groups["tags"]["X"]["districts"]["new"]["feature_ids"] == ["A", "B"]
    assert not project_groups(groups, [], plan, {"A": "X", "B": "X"})
    with pytest.raises(ValueError, match="Wrong owner"):
        project_groups(groups, [], plan, {"A": "X", "B": "Y"})


def test_opening_rejects_changed_core_and_preserves_reviewed_parent_alliance():
    countries = {"countries": {"F": {"alliance": "pack"}}, "alliances": {"pack": {"member_count": 1}}}
    rule = {"opening_corrections": {"isle": {"owner": "I", "source_owner": "I", "previous_owner": "F",
                                              "evidence": "state 1"}},
            "country_metadata": {"I": {"tag": "I", "alliance": "pack", "parent_owner_tag": "F"}}}
    identity = {"I": {"default_project_tag": "I"}}
    rights = registry(isle="F")
    result, decisions, previous, _ = plan_openings(rule, identity, rights, countries)
    assert result["alliances"]["pack"]["member_count"] == 2
    assert previous == {"isle": "F"} and decisions["isle"]["cores"] == ["I"]
    assert "I" not in countries["countries"] and not plan_openings(rule, identity, registry(isle="I"), result)[1]
    rights["cores"]["isle"].append("X")
    with pytest.raises(ValueError, match="rights"):
        plan_openings(rule, identity, rights, countries)
