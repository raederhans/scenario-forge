"""Apply reviewed TNO island openings only after each archipelago has its own land IDs."""
from __future__ import annotations

from collections import Counter
from copy import deepcopy

from map_builder.json_source import read_json_source
from tools.apply_political_feature_merges import feature_id
from tools.materialize_polar_scenarios import update_scenario_assignments
from tools.refine_political_boundaries import DATA, TNO, registries
from tools.repair_historical_parent_regions import apply_tno_parent_repairs, membership_index
from tools.repair_parcel_fragments import political_key
from tools.repair_scenario_capitals import write_if_changed


def plan_openings(config, identity, registry, countries_payload):
    """Resolve only source states with the same confirmed owner, controller and core."""
    assignments, before, evidence = {}, {}, {}
    payload = deepcopy(countries_payload)
    countries = payload["countries"]
    for fid, rule in config.get("opening_corrections", {}).items():
        old, tag = rule["previous_owner"], rule["owner"]
        if identity[rule["source_owner"]]["default_project_tag"] != tag:
            raise ValueError(f"Island source tag mapping changed for {fid}")
        actual = political_key(registry, fid)
        if actual == (tag, tag, {tag}):
            if tag not in countries:
                raise ValueError(f"Missing existing island polity {tag}")
            continue
        if actual != (old, old, {old}):
            raise ValueError(f"Island rights changed for {fid}")
        if tag not in countries:
            meta = config["country_metadata"][tag]
            if (meta["tag"] != tag or (meta.get("parent_owner_tag") and meta["parent_owner_tag"] not in countries)
                    or (meta.get("alliance") and meta["alliance"] not in payload.get("alliances", {}))):
                raise ValueError(f"Review island country metadata for {tag}")
            countries[tag] = deepcopy(meta)
        assignments[fid] = dict(owner=tag, controller=tag, cores=[tag], parent_id=fid)
        before[fid] = old
        evidence[fid] = dict(rule_id="reviewed_island_opening", source_owner=old, evidence=rule["evidence"])
    if assignments:
        membership = Counter(row["alliance"] for row in countries.values() if row.get("alliance"))
        for key, alliance in payload.get("alliances", {}).items():
            alliance["member_count"] = membership[key]
    return payload, assignments, before, evidence


def publish_island_openings(*, write=False):
    """Preflight every affected district, including its source authoring group."""
    from tools.complete_parcel_coverage import project_district_sources
    directory = DATA / "scenarios" / TNO
    rules_dir = DATA / "scenario-rules"
    config = read_json_source(rules_dir / "parcel_island_ownership.json")["scenarios"][TNO]
    identity = read_json_source(rules_dir / "tno_1962.identity_map.json")["original_to_project"]
    registry = registries(TNO)
    payload, assignments, before, evidence = plan_openings(
        config, identity, registry, read_json_source(directory / "countries.json"))
    if not assignments:
        return []
    owners = {**registry["owners"], **{fid: row["owner"] for fid, row in assignments.items()}}
    topology = read_json_source(directory / "runtime_topology.topo.json")
    properties = {feature_id(row): row["properties"] for row in topology["objects"]["political"]["geometries"]}
    labels = {fid: {"en": properties[fid].get("name_en") or properties[fid]["name"],
                    "zh": properties[fid].get("name_zh")} for fid in assignments}
    codes = {fid: properties[fid].get("source_geo_iso2") or properties[fid]["cntr_code"] for fid in assignments}
    recovery = dict(labels=labels, codes=codes, previous_owners=before, evidence=evidence)
    manifest = read_json_source(directory / "manifest.json")
    rules = read_json_source(rules_dir / "historical_parent_region_repairs.json")[TNO]
    groups, affected, _ = apply_tno_parent_repairs(
        read_json_source(directory / "district_groups.manual.json"), owners, rules=rules,
        splits=manifest["hierarchy_overrides"]["feature_splits"])
    index = membership_index(groups["tags"])
    for fid, rule in config["opening_corrections"].items():
        if index.get(fid) != (rule["owner"], f"state_{rule['state_id']}"):
            raise ValueError(f"Missing island district for {fid}")
    if write:
        write_if_changed(directory / "countries.json", payload)
        update_scenario_assignments(directory, assignments, [], recovery=recovery)
        project_district_sources(directory, groups, affected)
    return sorted(assignments)
