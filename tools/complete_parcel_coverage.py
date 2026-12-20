"""Resolve duplicate coverage and make reviewed islands selectable after the parcel refresh.

Run via refresh_world_parcels.py after projecting source assignments and districts.
Retire only reviewed duplicates and consumed support shells. Preserve every
surviving island's political identity when extending its physical coastline.
"""
from __future__ import annotations

from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import sys

import shapely as sh

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.json_source import read_json_source, write_runtime_topology_source
from map_builder.regional_geometry import _compact_arcs
from tools.apply_political_feature_merges import feature_id, write_compact
from tools.extract_scenario_atlantropa import (
    ATLANTROPA_OBJECT_NAME, ATLANTROPA_TOPOLOGY_FILENAME, build_single_object_topology,
)
from tools.materialize_polar_scenarios import update_scenario_assignments
from tools.parcel_island_places import publish_scenario_places, publish_world_places
from tools.reconcile_parcel_island_masks import reconcile_island_masks
from tools.recover_shell_islands import load_shell_island_rules, recover_shell_islands
from tools.refine_political_boundaries import (
    BASE, DATA, SCENARIOS, TNO, changed_faces, project_memberships, rebind_affected_cities,
    rebind_rosters, registries, rename_children, topology_path,
)
from tools.refresh_world_parcels import (
    REPORTS, STAGING, STATE_SCOPES, reconcile_lineage, water_path,
)
from tools.repair_atlantropa_duplicates import repair_atlantropa_duplicates
from tools.repair_duplicate_parcel_coverage import apply_duplicate_repairs
from tools.repair_fallback_coverage import recover_fallback_coverage
from tools.repair_historical_parent_regions import (
    add_member, membership_index, normalize_groups, project_tno_specs,
)
from tools.repair_inland_split_artifacts import repair_inland_split_artifacts
from tools.repair_nested_parcels import repair_nested_parcels
from tools.repair_partial_islands import apply_mask_only_island_masks, repair_partial_islands
from tools.repair_pearl_delta_coast import HK_FALLBACK, repair_pearl_delta_coast
from tools.repair_scenario_capitals import write_if_changed

IULTINSKY = "RU_RAY_50074027B76144209526439"


def staged(scope, item="topology"):
    return STAGING / "coverage" / f"{scope}.{item}.json"


def report_path(scope):
    return REPORTS / "coverage" / f"{scope}.json"


def stage_water(scope, topology, footprint):
    path = water_path(scope)
    topology, water, report = reconcile_island_masks(
        topology, footprint, external_water=read_json_source(path) if path else None)
    if water is not None:
        write_compact(staged(scope, "water"), water)
    return topology, report


def stage_primary(scopes=(*BASE, *SCENARIOS)):
    # Quantize whole, reviewed island outlines. Quantizing the small differences
    # between the new coastline and an old shell can create self-touching rings.
    full = read_json_source(report_path("full"))
    keys = {item["key"] for item in full["shells"]["recovered"]}
    pearl = full["pearl_delta"]
    parts = [sh.geometry.shape(rule["geometry"]) for rule in load_shell_island_rules() if rule["key"] in keys]
    if pearl["changed_ids"]:
        parts.append(sh.geometry.shape(pearl["reviewed_physical_footprint"]))
    for scope in scopes:
        if scope in (TNO, "rcw_1919"):
            continue
        partial = (full if scope == "full" else read_json_source(report_path(scope)))["partial"]
        if partial["changed_ids"]:
            parts.append(sh.geometry.shape(partial["selectable_footprint"]))
    if not parts:
        return False
    footprint = sh.union_all(parts)
    primary, diagnostics = stage_water("primary", read_json_source(DATA / "europe_topology.json"), footprint)
    write_compact(staged("primary"), primary)
    write_compact(report_path("primary"), diagnostics)
    return True


def stage(scope):
    registry = registries(scope)
    original = read_json_source(topology_path(scope))
    ids = {feature_id(row) for row in original["objects"]["political"]["geometries"]}
    nested = repair_nested_parcels(original, scope, registry)
    duplicate = apply_duplicate_repairs(original, scope, registry)
    if duplicate["skipped"]:
        raise ValueError(f"Unresolved duplicate in {scope}: {duplicate['skipped']}")
    topology, shells = recover_shell_islands(original, scope, registry)
    topology, pearl = repair_pearl_delta_coast(topology, scope, registry)
    topology, far_east = recover_fallback_coverage(topology, scope, registry)
    topology, atlas = repair_atlantropa_duplicates(topology, scope, registry)
    topology, inland = repair_inland_split_artifacts(topology, scope, registry)
    topology, partial = repair_partial_islands(topology, scope, registry)
    if partial["skipped"]:
        raise ValueError(f"Review changed island coverage in {scope}: {partial['skipped']}")
    if far_east["splits"]:
        raise ValueError(f"New fallback parent requires a one-to-many review in {scope}")
    redirects = {**duplicate["redirects"], **shells["redirects"], **pearl["redirects"], **far_east["redirects"]}
    added = {**nested["new_features"], **shells["new_features"], **far_east["new_features"]}
    after = {feature_id(row) for row in topology["objects"]["political"]["geometries"]}
    if (ids - after != redirects.keys() or after - ids != added.keys()
            or set(redirects.values()) - after or len(after) != len(topology["objects"]["political"]["geometries"])):
        raise ValueError(f"Unprojected feature change in {scope}")
    if scope in BASE and (duplicate["redirects"] or added.keys() != far_east["new_features"].keys()):
        raise ValueError("Unexpected change to the shared political baseline")
    changed = set(redirects.values()) | set(added)
    for delta in (nested, duplicate, shells, pearl, far_east, atlas, inland, partial):
        changed.update(delta["changed_ids"])
    changed.difference_update(redirects)
    masks = {}
    if (shells["recovered"] or pearl["changed_ids"] or partial["changed_ids"]) and scope in ("full", TNO):
        water_footprints = [sh.geometry.shape(shells["selectable_footprint"])]
        if partial["changed_ids"]:
            water_footprints.append(sh.geometry.shape(partial["selectable_footprint"]))
        if pearl["changed_ids"]:
            water_footprints.append(sh.geometry.shape(pearl["reviewed_physical_footprint"]))
        topology, masks = stage_water(scope, topology, sh.union_all(water_footprints))
    if changed:
        _compact_arcs(topology)
        write_compact(staged(scope), topology)
    report = dict(scope=scope, changed=sorted(changed), redirects=redirects, new_features=added,
                  nested=nested, duplicates=duplicate, shells=shells, pearl_delta=pearl,
                  far_east=far_east, atlantropa=atlas, inland=inland, partial=partial, masks=masks)
    if changed and scope in STATE_SCOPES:
        history_plan(scope, topology_path(scope).parent, topology, report)
    write_compact(report_path(scope), report)
    print(f"{scope}: {len(changed)} edits, {len(redirects)} redirects, {len(added)} restored", flush=True)
    return scope, bool(changed)


def project_groups(payload, removals, destinations, owners):
    """Apply reviewed district decisions once, including edits to existing survivors."""
    tags = payload["tags"]
    index = membership_index(tags)
    affected = defaultdict(set)
    for fid in sorted(set(removals) | destinations.keys()):
        if fid not in index or destinations.get(fid) == index[fid]:
            continue
        tag, gid = index.pop(fid)
        tags[tag]["districts"][gid]["feature_ids"].remove(fid)
        affected[tag].add(gid)
    for fid, (tag, gid) in sorted(destinations.items()):
        if owners.get(fid) != tag:
            raise ValueError(f"Wrong owner for {tag}/{gid}/{fid}")
        if index.get(fid) == (tag, gid):
            continue
        group = tags[tag]["districts"].get(gid)
        if group:
            en, zh = group["name_en"], group["name_zh"]
        elif (tag, gid) == ("HUN", "state_1288"):
            en, zh = "Maramureș", "马拉穆列什"
        else:
            raise ValueError(f"Unknown parent district for {fid}: {tag}/{gid}")
        add_member(tags, index, tag, gid, en, zh, fid)
        affected[tag].add(gid)
    normalize_groups(tags)
    if membership_index(tags) != index or any(owners.get(fid) != tag for fid, (tag, _) in index.items()):
        raise ValueError("Stale or duplicate membership after coverage repair")
    return affected


def history_plan(scope, directory, topology, report):
    """Plan original shell rights, surviving duplicate rights and their economic parents together."""
    registry = registries(scope)
    owners = registry["owners"]
    properties = {feature_id(row): row["properties"] for row in topology["objects"]["political"]["geometries"]}
    groups = read_json_source(directory / "district_groups.manual.json")
    index = membership_index(groups["tags"])
    strategic = read_json_source(directory / "strategic_values.by_feature.json")
    links = strategic["bucket_by_feature"]
    before = set(links.values())
    redirects = report["redirects"]
    original = {fid: owners[fid] for fid in redirects if fid in owners}
    assignments, destinations, evidence = {}, {}, {}
    for fid, row in report["new_features"].items():
        source = row["rights_source_id"]
        host = IULTINSKY if fid in report["far_east"]["new_features"] else row["geographic_host_id"]
        owner = owners[source]
        tag, gid = index[host]
        if tag != owner or (row.get("source_parent_group") and host != IULTINSKY and gid != row["source_parent_group"]):
            raise ValueError(f"Unreviewed geographic parent for {fid}: {index[host]}")
        destinations[fid] = tag, gid
        links[fid] = row.get("strategic_bucket") or links[host]
        assignments[fid] = dict(owner=owner, controller=registry.get("controllers", {}).get(source, owner),
                                cores=list(registry["cores"][source]), parent_id=source, bucket_id=links[fid])
        evidence[fid] = dict(source_owner=owner, rule_id="reviewed_coverage_recovery",
                             evidence=f"Restore missing coverage with rights from {source} and district of {host}.")
    notes = {row["survivor"]: row for row in report["duplicates"]["notes"] if row.get("target_bucket")}
    for fid, row in notes.items():
        links[fid] = row["target_bucket"]
        dst = row["target_district"]
        destinations[fid] = dst["tag"], dst["district_id"]
    for move in report["duplicates"]["moves"]:
        fid = move["id"]
        original[fid] = owners[fid]
        assignments[fid] = dict(**move["after"], parent_id=fid, bucket_id=links[fid])
        evidence[fid] = dict(source_owner=owners[fid], rule_id="reviewed_duplicate_coverage",
                             evidence=notes[fid]["source"] + ". " + notes[fid]["basis"])
    owners = {key: tag for key, tag in owners.items() if key not in redirects}
    owners.update({fid: entry["owner"] for fid, entry in assignments.items()})
    for key in redirects:
        links.pop(key, None)
    if before != set(links.values()) or set(links) != set(owners):
        raise ValueError(f"Unaccounted economic state or political parcel in {scope}")
    strategic["diagnostics"]["feature_centroid_count"] += len(owners) - len(registry["owners"])
    affected = project_groups(groups, redirects, destinations, owners)
    labels = {fid: {"en": properties[fid].get("name_en") or properties[fid]["name"],
                    "zh": properties[fid].get("name_zh")} for fid in assignments}
    if any(not labels[fid]["zh"] for fid in report["new_features"]):
        raise ValueError(f"Missing historical place name for {scope}")
    recovery = dict(labels=labels, redirects=redirects, previous_owners=original, evidence=evidence,
                    codes={fid: properties[fid].get("source_geo_iso2") or properties[fid]["cntr_code"]
                           for fid in assignments})
    return assignments, recovery, strategic, groups, affected


def project_district_sources(directory, groups, affected):
    path = directory / "district_groups.manual.json"
    write_if_changed(path, groups)
    if directory.name == TNO:
        spec_path = ROOT / "tools/district_specs" / (TNO + ".json")
        write_if_changed(spec_path, project_tno_specs(read_json_source(spec_path), groups, affected))
        path = directory / "scenario_mutations.json"
        mutations = read_json_source(path)
        for tag in sorted(affected):
            if tag in groups["tags"]:
                mutations["district_groups"][tag] = groups["tags"][tag]
            else:
                mutations["district_groups"].pop(tag, None)
        write_if_changed(path, mutations)


def publish_scope(scope, world):
    report = read_json_source(report_path(scope))
    topology = read_json_source(staged(scope))
    if scope in BASE:
        write_compact(topology_path(scope), topology)
        if scope == "base":
            publish_world_places(topology, {"changed_ids": active_recoveries(report)})
        return
    directory = topology_path(scope).parent
    redirects = report["redirects"]
    manifest = read_json_source(directory / "manifest.json")
    reconcile_lineage(manifest, {}, redirects)
    removals = {fid: [] for fid in redirects}
    labels, assignments, recovery = {}, {}, None
    if scope in STATE_SCOPES:
        assignments, recovery, strategic, groups, affected = history_plan(scope, directory, topology, report)
        labels = {fid: recovery["labels"][fid] for fid in report["new_features"]}
        write_if_changed(directory / "strategic_values.by_feature.json", strategic)
    else:
        reg = registries(scope)
        for fid, row in report["far_east"]["new_features"].items():
            labels[fid] = {"en": row["name"], "zh": row["name_zh"]}
            if scope != "blank_base":
                source = row["rights_source_id"]
                tag = reg["owners"][source]
                assignments[fid] = {"parent_id": source, "owner": tag,
                                    "controller": reg.get("controllers", {}).get(source, tag),
                                    "cores": reg["cores"][source]}
    if scope in ("modern_world", "blank_base") and any(
            feature_id(row) == "UA_PRIMARY_GAP_1" for row in topology["objects"]["political"]["geometries"]):
        # This peninsula was formerly labelled with just its country name.
        place = read_json_source(DATA / "scenario-rules/parcel_island_labels.json")["names"]["UA_PRIMARY_GAP_1"]
        labels["UA_PRIMARY_GAP_1"] = {key: place[key] for key in ("en", "zh")}
    if removals:
        project_memberships(directory, removals)
    if removals or labels:
        rename_children(directory, removals, labels)
    if scope in STATE_SCOPES:
        project_district_sources(directory, groups, affected)
    elif scope == "rcw_1919" and assignments:
        path = directory / "district_groups.manual.json"
        groups = read_json_source(path)
        parent = membership_index(groups["tags"])[IULTINSKY]
        owners = {**reg["owners"], **{k: v["owner"] for k, v in assignments.items()}}
        project_groups(groups, redirects, dict.fromkeys(assignments, parent), owners)
        write_if_changed(path, groups)
    write_runtime_topology_source(directory, topology)
    if report["atlantropa"]["changed_ids"]:
        write_compact(directory / ATLANTROPA_TOPOLOGY_FILENAME,
                      build_single_object_topology(topology, ATLANTROPA_OBJECT_NAME))
    if report["masks"] and water_path(scope):
        write_compact(water_path(scope), read_json_source(staged(scope, "water")))
    write_if_changed(directory / "manifest.json", manifest)
    shapes = changed_faces(topology, report["changed"])
    successors = {k: [v] for k, v in redirects.items()}
    rebind_rosters(scope, shapes, successors)
    rebound = rebind_affected_cities(directory, shapes, successors)
    if active := active_recoveries(report):
        publish_scenario_places(directory, topology, {"changed_ids": active},
                                {"cities": {}, "capitals_by_tag": {}}, world)
    if redirects or assignments:
        update_scenario_assignments(directory, assignments, list(redirects), recovery=recovery)
    print(f"{scope}: {len(assignments)} assignments, {len(rebound)} updated city anchors", flush=True)


def active_recoveries(report):
    """Only actual districts may claim cities, never their backup silhouette."""
    ids = set(report["new_features"]) | set(report["pearl_delta"]["changed_ids"])
    ids.update(report["partial"]["changed_ids"])
    ids.update(row["target_id"] for row in report["far_east"]["recovered"])
    ids.update(row["target_id"] for row in report["shells"]["recovered"])
    ids.discard(HK_FALLBACK)
    return sorted(ids - report["redirects"].keys())


def stage_island_masks(scope):
    """Reconcile marine picking after the final political coast has been published."""
    primary = scope == "primary"
    path = DATA / "europe_topology.json" if primary else topology_path(scope)
    water = water_path(scope)
    topology, external, report = apply_mask_only_island_masks(
        read_json_source(path), scope, registries("modern_world" if primary else scope),
        political_topology=read_json_source(topology_path("modern_world")) if primary else None,
        external_water=read_json_source(water) if water else None,
    )
    write_compact(report_path(scope + ".marine"), report)
    if report["remaining"]["skipped"]:
        raise ValueError(f"Stale coastal anchors in {scope}: {report['remaining']['skipped']}")
    if report["passes"]:
        write_compact(staged(scope, "marine"), topology)
        if water:
            write_compact(staged(scope, "marine-water"), external)
    print(f"{scope}: {len(report['changed_water_ids'])} marine masks corrected", flush=True)
    return scope, bool(report["passes"])


def repair_all_island_masks(scopes, jobs, *, write=False):
    targets = [key for key in ("full", TNO) if key in scopes]
    if "modern_world" in scopes:
        targets.append("primary")
    if not targets:
        return False
    if jobs > 1:
        with ProcessPoolExecutor(max_workers=min(jobs, len(targets))) as pool:
            changed = dict(pool.map(stage_island_masks, targets))
    else:
        changed = dict(stage_island_masks(scope) for scope in targets)
    if write:
        for scope in targets:
            if not changed[scope]:
                continue
            topology = read_json_source(staged(scope, "marine"))
            if scope == TNO:
                write_runtime_topology_source(topology_path(scope).parent, topology)
            else:
                path = DATA / "europe_topology.json" if scope == "primary" else topology_path(scope)
                write_compact(path, topology)
            if water := water_path(scope):
                write_compact(water, read_json_source(staged(scope, "marine-water")))
    return any(changed.values())


def complete_coverage(scopes, jobs, *, write=False):
    staged("full").parent.mkdir(exist_ok=True, parents=True)
    report_path("full").parent.mkdir(exist_ok=True, parents=True)
    if jobs > 1:
        with ProcessPoolExecutor(max_workers=min(len(scopes), jobs)) as pool:
            ready = dict(pool.map(stage, scopes))
    else:
        ready = dict(stage(scope) for scope in scopes)
    if not any(ready.values()):
        return repair_all_island_masks(scopes, jobs, write=write)
    primary = "full" in ready and stage_primary(scopes)
    if write:
        if ready.keys() != {*BASE, *SCENARIOS}:
            raise ValueError("Coverage must be published for all maps together")
        world = read_json_source(DATA / "world_cities.geojson")
        if primary:
            write_compact(DATA / "europe_topology.json", read_json_source(staged("primary")))
            write_compact(water_path("primary"), read_json_source(staged("primary", "water")))
        for scope in [*BASE, *SCENARIOS]:
            if ready[scope]:
                publish_scope(scope, world)
                if scope == "base":
                    world = read_json_source(DATA / "world_cities.geojson")
        repair_all_island_masks(scopes, jobs, write=True)
    return True
