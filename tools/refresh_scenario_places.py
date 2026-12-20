"""Refresh reviewed places in published bundles, without any game installation."""
from __future__ import annotations

import argparse
from copy import deepcopy
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
DATA = ROOT / "data"

from map_builder.contracts import sha256_json_stable
from map_builder.scenario_city_overrides_composer import extract_city_assets_payload
from map_builder.scenario_parcel_names import HOI4, TNO, update_geo_names
from map_builder.scenario_place_rules import apply_place_rules, tno_places
from scenario_builder.hoi4.reviewed_districts import reviewed_assignments
from scenario_builder.hoi4.reviewed_locations import (
    refresh_anchor_metadata, refresh_state_links, review_victory_points, reviewed_state_id,
)
from scenario_builder.hoi4.strategic import load_world_city_index
from tools.apply_hoi4_era_city_names import apply_era_names, build_alias_index
from tools.check_scenario_contracts import _build_language_geo_locale_patch, apply_safe_scenario_contract_repairs
from tools.materialize_polar_scenarios import synchronize_scenario_snapshot
from tools.hoi4_geographic_districts import (
    apply_geographic_corrections, apply_restored_island_groups, group_index,
    load_restored_islands, validate_district_coverage,
)
from tools.reconcile_parcel_states import reconcile
from tools.repair_scenario_capitals import read, write_if_changed

SCENARIOS = (*HOI4, TNO, "rcw_1919", "modern_world", "blank_base")


def reviewed_states(scenario_id, directory, owners, properties):
    if scenario_id == TNO:
        tags = read(directory / "district_groups.manual.json")["tags"]
        specs = read(ROOT / "tools/district_specs/tno_1962.json")["tags"]
        # A few large states have smaller paint groups. Retain one strategic
        # bucket for all of their parts, without duplicating their resources.
        reviewed = {}
        for tag, spec in specs.items():
            if spec.get("source") not in ("tno_1962.urals", "tno_1962.vistula") and tag not in {"JTWN", "AMR"}:
                continue
            groups = tags[tag]["districts"]
            for definition in spec["districts"]:
                key = definition["id"]
                state_id = int(key[6:]) if key.startswith("state_") else definition.get("state_id")
                if state_id is not None:
                    reviewed.update(dict.fromkeys(groups[key]["feature_ids"], state_id))
        # A separate state for the port, even though its parent belonged
        # entirely to the Manchurian hinterland before the subdivision.
        changes = read(DATA / "scenario-rules/tno_1962.primorye.json")["opening_changes"]
        for fid, change in changes.items():
            if owners.get(fid) == change["owner"]:
                reviewed[fid] = change["state_id"]
        return reviewed
    # The detailed island restoration has its own reviewed historical source
    # state and district. Use exactly the same lineage-aware set as the
    # published HOI district builder before checking the old crosswalk.
    lineage = read(directory / "manifest.json").get("hierarchy_overrides", {})
    old_islands, highres_islands = load_restored_islands(DATA, owners, scenario_id, lineage)
    managed_islands = set(old_islands) | set(highres_islands)
    assignments = reviewed_assignments(
        owners, properties, DATA, excluded_feature_ids=managed_islands,
    )
    districts = read(directory / "district_groups.manual.json")
    validate_district_coverage(districts, owners)
    # Excluding independently managed islands is only valid when their
    # published district links agree with the same source review used by the
    # district builder. An unknown parcel or a stale island group still fails.
    if managed_islands:
        projected = deepcopy(districts)
        geographic_rules = read(DATA / "scenario-rules/hoi4_geographic_district_repair.json")
        explicit = apply_geographic_corrections(
            projected, owners, geographic_rules, hierarchy_overrides=lineage,
        )
        apply_restored_island_groups(
            projected, owners, old_islands, highres_islands,
            read(DATA / "scenario-rules/parcel_island_ownership.json"),
            hierarchy_overrides=lineage, explicit_geographic_groups=explicit,
        )
        validate_district_coverage(projected, owners)
        actual, expected = group_index(districts), group_index(projected)
        stale = sorted(fid for fid in managed_islands if actual.get(fid) != expected.get(fid))
        if stale:
            raise ValueError(f"{scenario_id}: restored island district links require review: {stale}")
    reviewed = {fid: reviewed_state_id(owners[fid], key) for fid, key in assignments.items()}
    for fid, tag in owners.items():
        if tag in {"KUT", "KPU"} and fid not in managed_islands:
            reviewed[fid] = reviewed_state_id(tag, None)
    # A Scottish filler inherited the erroneous Bermuda anchor too.
    for group in districts["tags"]["ENG"]["districts"].values():
        for fid in group["feature_ids"]:
            if fid.startswith("GB_SHELL_FB_") and fid not in managed_islands:
                reviewed[fid] = int(group["district_id"][6:])
    return reviewed


def reconciled_state_features(scenario_id, directory, owners, data):
    """Protect the exact source-state decisions already materialized in the bundle."""
    rules = read(DATA / "scenario-rules/parcel_state_attribution.json")
    config = rules["scenarios"][scenario_id]
    splits = read(directory / "manifest.json").get("hierarchy_overrides", {}).get("feature_splits", {})

    def require_state_reconciliation(_):
        raise ValueError(f"{scenario_id}: source state promotion must be reconciled before refreshing places")

    # The state reconciliation tool owns pool unpacking, source ownership,
    # subdivision and per-state totals. Refreshing a place cannot repeat or
    # silently undo a stale source-state decision.
    checked, _ = reconcile(data, owners, rules, require_state_reconciliation, splits=splits)
    if checked != data:
        raise ValueError(f"{scenario_id}: published economic state attribution requires reconciliation")

    reviewed = rules["reviews"][config["review"]].keys() | config.get("additional_reviews", {}).keys()
    protected = {fid for root in reviewed for fid in ([root] if root in owners else splits[root])}
    protected.update(config.get("unmodeled_islands", {}))
    return protected


def refresh_strategic(scenario_id, directory, owners, properties, city_index, overrides, outputs, data):
    review_victory_points(data["victory_points"], scenario_id=scenario_id, cities=city_index["cities"],
                          owners=owners, overrides=overrides["cities"])
    refresh_anchor_metadata(data)
    refresh_state_links(
        data, owners, reviewed_states(scenario_id, directory, owners, properties),
        protected_feature_ids=reconciled_state_features(scenario_id, directory, owners, data),
    )
    if set(data["bucket_by_feature"]) != owners.keys() or set(data["bucket_by_feature"].values()) - data["buckets"].keys():
        raise ValueError(f"{scenario_id}: invalid state links")
    outputs["strategic_values.by_feature.json"] = data
    if scenario_id in HOI4:
        for name in ("manifest.json", "audit.json"):
            doc = read(directory / name)
            for metric in ("vp_total", "vp_matched", "states_anchored", "states_pooled", "resource_point_count"):
                doc["summary"]["strategic_" + metric] = data["diagnostics"][metric]
            if name == "audit.json":
                doc["diagnostics"]["strategic_values"] = data["diagnostics"]
            outputs[name] = doc
    return data["diagnostics"]


def refresh(scenario_id, *, cities, alias_index, city_index, check=False):
    directory = DATA / "scenarios" / scenario_id
    ownership = read(directory / "owners.by_feature.json")
    owners = ownership["owners"]
    rows = read(directory / "runtime_topology.topo.json")["objects"]["political"]["geometries"]
    properties = {row["properties"]["id"]: row["properties"] for row in rows}
    overrides = read(directory / "city_overrides.json")
    outputs = {}
    if scenario_id in HOI4:
        result = apply_era_names(overrides, scenario_id, alias_index)
        if result["not_found"] or result["multiple_candidates"]:
            raise ValueError(f"{scenario_id}: historical cities require review")
    strategic = read(directory / "strategic_values.by_feature.json") if scenario_id in (*HOI4, TNO) else {}
    protected = {point.get("city_id") for point in strategic.get("victory_points", [])}
    # The TNO island overlay is stored separately from the mainland.
    features = properties.keys() | owners.keys()
    labels = apply_place_rules(overrides, cities, features, scenario_id=scenario_id, protected_cities=protected)
    outputs["city_overrides.json"] = overrides
    if scenario_id == TNO:
        labels.update({"id::" + cid: label for cid, label in tno_places()["cities"].items()})
        outputs["city_assets.partial.json"] = extract_city_assets_payload(overrides, scenario_id=scenario_id)
        for name, key in (("geo_name_overrides.manual.json", "geo"), ("scenario_mutations.json", "geo_locale")):
            doc = read(directory / name)
            update_geo_names(doc[key], labels, raw_keys=True)
            outputs[name] = doc
    summary = ""
    rebuild_chunks = False
    if strategic:
        # Detail chunks are partitioned by opening owner. An ownership change
        # can move a city to another file without moving a single vertex.
        baseline = sha256_json_stable(owners)
        if ownership.get("baseline_hash", baseline) != baseline or read(directory / "manifest.json")["baseline_hash"] != baseline:
            raise ValueError(f"{scenario_id}: inconsistent ownership baseline")
        rebuild_chunks = strategic.get("baseline_hash") != baseline
        strategic["baseline_hash"] = baseline
        stats = refresh_strategic(scenario_id, directory, owners, properties, city_index, overrides, outputs, strategic)
        summary = f" ({stats['vp_matched']}/{stats['vp_total']} VPs located)"
    geo = read(directory / "geo_locale_patch.json")
    update_geo_names(geo["geo"], labels, raw_keys=scenario_id == TNO)
    outputs["geo_locale_patch.json"] = geo
    for lang in ("en", "zh"):
        outputs[f"geo_locale_patch.{lang}.json"] = _build_language_geo_locale_patch(geo, lang)

    changed = [name for name, payload in outputs.items() if read(directory / name) != payload]
    if not check and changed:
        for name in changed:
            write_if_changed(directory / name, outputs[name])
        # The first frame reads an embedded, language-specific copy. Refresh
        # it together with the editable source so a reload cannot restore old names.
        apply_safe_scenario_contract_repairs(directory, rebuild_chunk_assets=rebuild_chunks)
        synchronize_scenario_snapshot(directory)
    print(f"{scenario_id}{summary}: {', '.join(changed) if changed else 'OK'}", flush=True)
    return bool(changed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", choices=SCENARIOS, action="append")
    parser.add_argument("--check", action="store_true")
    opts = parser.parse_args()
    world = read(DATA / "world_cities.geojson")
    cities = {row["properties"]["city_id"]: row["properties"] for row in world["features"]}
    alias_index = build_alias_index(world)
    city_index = load_world_city_index(payload=world)
    changed = False
    for sc in opts.scenario or SCENARIOS:
        changed |= refresh(sc, cities=cities, alias_index=alias_index, city_index=city_index, check=opts.check)
    return int(opts.check and changed)


if __name__ == "__main__":
    raise SystemExit(main())
