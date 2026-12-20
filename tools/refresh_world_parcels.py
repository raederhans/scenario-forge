"""Reconcile current parcel topology, island coverage and scenario assignments.

Run without --write to stage and inspect every change under .runtime. The two
shared layers retain the IDs used to expand regional and scenario overrides.
"""
from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.json_source import read_json_source, write_runtime_topology_source
from map_builder.regional_geometry import _compact_arcs
from map_builder.parcel_attribution import parcel_attribution
from map_builder.quick_fill_supplements import repair_topology_parents
from map_builder.scenario_context import write_json_transaction
from tools.apply_european_river_transfers import apply_european_rivers
from tools.apply_political_feature_merges import feature_id, write_compact, write_like, refresh_manifest
from tools.cartographic_geometry import PoliticalCanvas
from tools.fill_political_coverage_gaps import AREA_TOLERANCE
from tools.reconcile_parcel_island_masks import reconcile_island_masks, restored_footprint, footprint_from_inventory
from tools.refine_political_boundaries import (
    BASE, DATA, SCENARIOS, TNO, changed_faces, flattened_splits, project_memberships,
    rebind_affected_cities, rebind_rosters, registries, rename_children, split_assignments, topology_path,
)
from tools.repair_scenario_capitals import REVIEWED_CAPITALS, repair_scenario, write_if_changed
from tools.check_scenario_contracts import apply_safe_scenario_contract_repairs
from tools.materialize_polar_scenarios import update_scenario_assignments, synchronize_scenario_snapshot
from tools.parcel_island_history import prepare_island_history
from tools.parcel_island_modern import prepare_island_modern
from tools.parcel_island_places import make_capitals, publish_scenario_places, publish_world_places
from tools.repair_historical_parent_regions import prepare_historical_parent_repairs
from tools.repair_island_openings import publish_island_openings
from tools.reconcile_parcel_states import SCOPES as STATE_SCOPES, publish_states
from tools.refine_world_parcels import component_lineage, refine, split_components
from tools.repair_mexico_parcels import repair_mexico_parcels
from tools.repair_myanmar_parcels import repair_myanmar_parcels
from tools.repair_belarus_overlap import repair_overlaps
from tools.repair_degenerate_parcel_rings import fix_degenerate_rings
from tools.repair_parcel_fragments import apply_fragments, political_key
from tools.restore_parcel_islands import restore_islands


STAGING = ROOT / ".runtime/tmp/world-parcels"
REPORTS = ROOT / ".runtime/reports/generated/continuity"
MONACO = "MC_ADMIN0_PASSTHROUGH"
NICE = "FR_ARR_06002__SPLIT_REST__SPLIT_NICE"
POVENETS = "RU_RAY_50074027B51176471238152__RCW_Olonets_governorate_Povenetskii"
POVENETS_HOST = "RU_RAY_50074027B87140445206542__RCW_Olonets_governorate_Povenetskii"
CHRISTMAS = "AU_REMOTE_INDIAN_OCEAN_TERRITORIES"
COCOS = "ISLAND_AU_COCOS"
CHRISTMAS_NAME = {"en": "Christmas Island", "zh": "圣诞岛"}


def name_christmas_island(topology, labels):
    """The existing leaf covers only Christmas Island. Keep its stable ID."""
    if COCOS not in labels:
        return
    face = changed_faces(topology, [CHRISTMAS])[CHRISTMAS]
    west, south, east, north = face.bounds
    if not (105.5 < west < east < 105.8 and -10.6 < south < north < -10.3):
        raise ValueError("Review revised Australian Indian Ocean islands")
    row = next(r for r in topology["objects"]["political"]["geometries"] if feature_id(r) == CHRISTMAS)
    row["properties"].update(name=CHRISTMAS_NAME["en"], name_en=CHRISTMAS_NAME["en"],
                             name_zh=CHRISTMAS_NAME["zh"])


def resolve_pick_overlaps(topology, scope, registry):
    """Retain the city-state, retire a fully duplicated 1919 district fragment."""
    if scope in BASE or scope == "modern_world":
        return [], {}
    canvas = PoliticalCanvas(topology)
    if scope != "rcw_1919":
        enclave, surround = canvas.shape(MONACO), canvas.shape(NICE)
        if enclave.intersection(surround).area <= AREA_TOLERANCE:
            return [], {}
        if not surround.covers(enclave):
            raise ValueError("Review changed Monaco coastline before clipping Nice")
        canvas.replace((MONACO, NICE), (enclave, surround.difference(enclave)))
        canvas.update_neighbors()
        return [MONACO, NICE], {}

    # An intersection of the same historical district was published twice
    # under different split parents. Removing just this redundant child keeps
    # the outer district intact and avoids cutting a new enclave inside it.
    if POVENETS not in canvas.indices:
        return [], {}
    rights = political_key(registry, POVENETS)
    if (not rights or rights != political_key(registry, POVENETS_HOST)
            or not canvas.shape(POVENETS_HOST).covers(canvas.shape(POVENETS))):
        raise ValueError("Povenets district coverage or political rights have changed")
    dropped = canvas.indices[POVENETS]
    canvas.rows.pop(dropped)
    if (neighbors := canvas.political.get("computed_neighbors")) is not None:
        neighbors.pop(dropped)
        for links in neighbors:
            links[:] = [i - int(i > dropped) for i in links if i != dropped]
    precision = topology.get("political_precision_feature_ids", [])
    if POVENETS in precision:
        precision.remove(POVENETS)
    return [POVENETS_HOST], {POVENETS: POVENETS_HOST}


def water_path(scope):
    if scope == "primary":
        return DATA / "water_regions.geojson"
    if scope in BASE:
        return None
    path = topology_path(scope).parent / "water_regions.geojson"
    return path if path.exists() else None


def staged_path(scope, item="topology"):
    return STAGING / f"{scope}.{item}.json"


def stage(scope):
    STAGING.mkdir(exist_ok=True, parents=True)
    REPORTS.mkdir(exist_ok=True, parents=True)
    registry = registries(scope)
    directory = None if scope in BASE else topology_path(scope).parent
    topology = read_json_source(topology_path(scope))
    corrected_parents = repair_topology_parents(topology)
    rings = fix_degenerate_rings(topology, scope)
    fragments = apply_fragments(topology, scope)
    changed, redirects = resolve_pick_overlaps(topology, scope, registry)
    rivers, river_report = apply_european_rivers(topology, directory)
    splits, children = refine(topology, scope, registry, later_splits=component_lineage(scope))
    topology, islands = restore_islands(topology, scope)
    touched = set(changed + children + islands["changed_ids"])
    for move in [*fragments["moves"], *rivers]:
        touched.update((move["from"], move["to"]))
    mask_report = {}
    if islands["changed_ids"] and set(topology["objects"]).intersection(
            ("land", "ocean", "land_mask", "context_land_mask", "scenario_coastline", "scenario_water", "water_regions")):
        path = water_path(scope)
        footprint = restored_footprint(topology, islands)
        topology, water, mask_report = reconcile_island_masks(
            topology, footprint, external_water=read_json_source(path) if path else None)
        if water is not None:
            write_compact(staged_path(scope, "water"), water)
    if touched or rings["changed_ids"] or corrected_parents:
        _compact_arcs(topology)
        write_compact(staged_path(scope), topology)
    report = dict(scenario=scope, changed=sorted(touched | set(rings["changed_ids"]) | set(corrected_parents)),
                  corrected_parents=corrected_parents,
                  moved_faces=sorted(touched), splits=splits, redirects=redirects,
                  pick_repairs=changed, rings=rings, fragments=fragments, islands=islands, masks=mask_report,
                  rivers=river_report, transfers=rivers)
    write_report(scope, report)
    print(f"{scope}: {len(fragments['moves'])} fragments, {len(changed)} overlap edits, "
          f"{len(rivers)} river transfers, {len(splits)} subdivisions, "
          f"{len(islands['changed_ids'])} island changes", flush=True)
    return scope, bool(touched or rings["changed_ids"] or corrected_parents)


def write_report(scope, report):
    (REPORTS / f"{scope}.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf8")


def stage_primary(scopes):
    """Keep physical land, water hit-testing and the shared ocean mask aligned."""
    ids = set()
    for scope in scopes:
        report = read_json_source(REPORTS / f"{scope}.json")
        ids.update(report["islands"]["changed_ids"])
    if not ids:
        return False
    footprint = footprint_from_inventory({"changed_ids": sorted(ids)})
    topology, water, report = reconcile_island_masks(
        read_json_source(DATA / "europe_topology.json"), footprint,
        external_water=read_json_source(water_path("primary")))
    write_compact(staged_path("primary"), topology)
    write_compact(staged_path("primary", "water"), water)
    write_report("primary", report)
    return True


def label_islands(topology, report):
    """Use confirmed names only for newly introduced IDs, never rename existing territories."""
    reviewed = read_json_source(DATA / "scenario-rules/parcel_island_labels.json")["names"]
    added = {item["id"]: item for item in report["restored"] if item["action"] == "append"}
    labels = {}
    for row in topology["objects"]["political"]["geometries"]:
        fid = feature_id(row)
        if fid not in added:
            continue
        entry = added[fid]
        props = row["properties"]
        if fid in reviewed:
            en, zh = reviewed[fid]["en"], reviewed[fid]["zh"]
        else:
            en, zh = props["name"], props.get("name_zh")
            if entry["batch"] == "highres":
                # Avoid inventing names or multiple indistinguishable island rows.
                x, y = entry["anchor"]
                suffix = f" ({abs(y):.2f}°{'N' if y >= 0 else 'S'}, {abs(x):.2f}°{'E' if x >= 0 else 'W'})"
                en, zh = en + suffix, (zh or props["name"]) + suffix
        if not en or not zh:
            raise ValueError(f"Missing bilingual name for {fid}")
        props.update(name=en, name_zh=zh)
        labels[fid] = dict(en=en, zh=zh)
        entry["name"] = en
    if labels.keys() != added.keys():
        raise ValueError(f"Island report does not match topology: {added.keys() - labels.keys()}")
    return labels


def reconcile_coastal_names(topology, data=DATA):
    """Use one spelling for a recovered island and its existing unlabelled copies.

    A country label on an older gap-fill leaf must not override the reviewed
    island name. Retain unrelated historical names and the old label as a
    search alias. The Hong Kong leaves now follow complete district boundaries.
    """
    rules = data / "scenario-rules"
    names = read_json_source(rules / "parcel_island_labels.json")["names"].copy()
    districts = read_json_source(rules / "pearl_delta_coast.geojson")["features"]
    simplified = str.maketrans("區灣東離島觀龍黃葵門貢", "区湾东离岛观龙黄葵门贡")
    for feature in districts:
        props = feature["properties"]
        if props["role"] == "administrative_land" and props["source_geo_iso2"] == "HK":
            names[props["id"]] = {"en": props["source_name"], "zh": props["district_zh"].translate(simplified)}

    updates = {}
    for row in topology["objects"]["political"]["geometries"]:
        fid = feature_id(row)
        if fid not in names:
            continue
        label = {k: names[fid][k] for k in ("en", "zh")}
        p = row["properties"]
        if p.get("name") == label["en"] and p.get("name_en", label["en"]) == label["en"] and p.get("name_zh") == label["zh"]:
            continue
        old_name = p.get("name")
        if old_name and old_name != label["en"] and fid.startswith("HK_ADM1_"):
            p["aliases"] = list(dict.fromkeys([*p.get("aliases", []), old_name]))
        p.update(name=label["en"], name_en=label["en"], name_zh=label["zh"])
        updates[fid] = label
    return updates


def reconcile_lineage(manifest, splits, redirects):
    overrides = manifest.setdefault("hierarchy_overrides", {})
    lineage = overrides.get("feature_splits", {})
    if redirects:
        overrides.setdefault("feature_redirects", {}).update(redirects)
        # A retired sliver is omitted if the parent still has real children.
        # If the complete split was duplicated (both Volgograd banks), retain
        # a usable parent for projects saved before the original split.
        lineage = {k: ([fid for fid in ids if fid not in redirects]
                       or list(dict.fromkeys(redirects[fid] for fid in ids)))
                   for k, ids in lineage.items()}
        if any(not ids for ids in lineage.values()):
            raise ValueError("A retired fragment would leave a split without a successor")
    overrides["feature_splits"] = flattened_splits(lineage, splits)


def plan_assignments(directory, topology, report, labels, world):
    """Preflight the full political, economic and capital projection before any writes."""
    scope = directory.name
    registry = registries(scope)
    splits, redirects = report["splits"], report["redirects"]
    children = {fid: parent for parent, ids in splits.items() for fid in ids}
    rows = topology["objects"]["political"]["geometries"]
    for row in rows:
        fid = feature_id(row)
        if fid in children:
            labels[fid] = {lang: row["properties"]["name_" + lang] for lang in ("en", "zh")}
    added = [item for item in report["islands"]["restored"] if item["action"] == "append"]
    hosts = {item["id"]: item["host_feature_id"] for item in added if item.get("host_feature_id")}
    ordinary = [item for item in added if item["id"] not in hosts]
    countries_payload = read_json_source(directory / "countries.json")
    countries, assignments, strategic, recovery = {}, {}, None, None
    if scope == "modern_world":
        countries, assignments = prepare_island_modern(countries_payload, {"restored": ordinary})
    elif scope in ("hoi4_1936", "hoi4_1939", TNO):
        result = prepare_island_history(directory, ordinary)
        countries_payload, countries = result["countries_payload"], result["countries"]
        assignments, strategic = result["assignments"], result["strategic"]
        for fid, assignment in assignments.items():
            assignment["bucket_id"] = strategic["bucket_by_feature"][fid]
        recovery = dict(evidence=result["evidence"], labels=labels,
                        codes={item["id"]: item["country_code"] for item in added})
        write_report(scope + ".states", result["report"])
    elif scope != "blank_base" and ordinary:
        raise ValueError(f"Missing historical assignment rules in {scope}")
    if scope != "blank_base":
        assignments.update(split_assignments({**children, **hosts}, registry, {}))
        if assignments.keys() != labels.keys():
            raise ValueError(f"Incomplete assignments in {scope}: {assignments.keys() ^ labels.keys()}")
    if COCOS in labels:
        labels[CHRISTMAS] = CHRISTMAS_NAME.copy()
        if scope == TNO:
            # The two islands have distinct source polities in this scenario.
            # Do not project the modern Australian parent across both islands.
            if political_key(registry, CHRISTMAS) != ("AST", "AST", {"AST"}):
                raise ValueError("Review changed Christmas Island opening rights")
            assignments[CHRISTMAS] = dict(owner="INS", controller="INS", cores=["INS"], parent_id=CHRISTMAS)
            recovery["previous_owners"] = {CHRISTMAS: "AST"}
            recovery["codes"][CHRISTMAS] = "AU"
            recovery["evidence"][CHRISTMAS] = dict(source_owner="AST", rule_id="christmas_island",
                evidence="TNO history/states/711-Christmas Island.txt, province 13005. State 712 covers Cocos.")
    owners = {k: v for k, v in registry["owners"].items() if k not in splits and k not in redirects}
    owners.update({k: row["owner"] for k, row in assignments.items()})
    counts = Counter(owners.values())
    for tag, row in countries_payload["countries"].items():
        if scope != "blank_base":
            row["feature_count"] = counts[tag]
    capitals = make_capitals(scope, countries, countries_payload["countries"], world, owners, topology)
    if strategic:
        counts = strategic["diagnostics"]
        promoted = len(result["report"]["promoted_state_ids"])
        counts["states_anchored"] += promoted
        counts["states_pooled"] -= promoted
        counts["feature_centroid_count"] += len(hosts) + len(children) - len(splits)
        if counts["states_pooled"] < 0:
            raise ValueError("Restored more states than originally pooled")
    return countries_payload, assignments, strategic, recovery, capitals


def publish_sources(scope, world, *, batch=None):
    directory = topology_path(scope).parent
    key = batch or scope
    report = read_json_source(REPORTS / f"{key}.json")
    topology = read_json_source(staged_path(key))
    labels = label_islands(topology, report["islands"])
    name_christmas_island(topology, labels)
    if scope in BASE:
        if report["splits"] or report["redirects"]:
            raise ValueError("Shared topology must retain all original IDs")
        write_compact(topology_path(scope), topology)
        if scope == "base":
            shared_names = dict(report.get("coastal_names", {}))
            if COCOS in labels:
                shared_names[CHRISTMAS] = CHRISTMAS_NAME.copy()
            if shared_names:
                path = DATA / "locales.json"
                locales = read_json_source(path)
                locales["geo"].update({"id::" + fid: name for fid, name in shared_names.items()})
                write_like(path, locales, path.read_bytes())
            return publish_world_places(topology, {"changed_ids": report["islands"]["changed_ids"]
                                                  + report.get("mexico", {}).get("changed_ids", [])})
        return world

    splits, redirects = report["splits"], report["redirects"]
    manifest = read_json_source(directory / "manifest.json")
    reconcile_lineage(manifest, {**splits, **report.get("intermediate", {})}, redirects)
    countries, assignments, strategic, recovery, capitals = plan_assignments(
        directory, topology, report, labels, world)
    removals = {**splits, **{key: [] for key in redirects}}
    # An old saved feature should resolve to the surviving overlapping district,
    # but the latter is already a member of its group. Do not duplicate it.
    if redirects:
        audit_path = directory / "audit.json"
        audit = read_json_source(audit_path)
        lineage = audit["geometry_splits"]["children_by_parent"]
        for values in lineage.values():
            values[:] = [fid for fid in values if fid not in redirects]
        write_if_changed(audit_path, audit)
    write_runtime_topology_source(directory, topology)
    if report["masks"] and water_path(scope) and staged_path(scope, "water").exists():
        write_compact(water_path(scope), read_json_source(staged_path(scope, "water")))
    write_if_changed(directory / "manifest.json", manifest)
    write_if_changed(directory / "countries.json", countries)
    if strategic:
        write_if_changed(directory / "strategic_values.by_feature.json", strategic)
    project_memberships(directory, removals)
    rename_children(directory, removals, {**labels, **report.get("coastal_names", {})})
    shapes = changed_faces(topology, report["moved_faces"])
    successors = {**splits, **{k: [v] for k, v in redirects.items()}}
    rebind_rosters(scope, shapes, successors)
    rebound = rebind_affected_cities(directory, shapes, successors)
    publish_scenario_places(directory, topology, report["islands"], capitals, world)
    update_scenario_assignments(directory, assignments, list(removals), recovery=recovery)
    print(f"{scope}: published {len(assignments)} assignments, {len(rebound)} city changes, "
          f"{len(capitals['capitals_by_tag'])} new seats", flush=True)
    return world


def publish_districts(scope, *, batch=None, write=True):
    directory = topology_path(scope).parent
    if scope in (TNO, "rcw_1919"):
        report = read_json_source(REPORTS / f"{batch or scope}.json")
        updates, diagnostics = prepare_historical_parent_repairs(directory, restoration_report=report["islands"])
        write_report(scope + ".districts", diagnostics)
    elif scope.startswith("hoi4_"):
        from tools.build_hoi4_state_districts import refine_published_districts
        path = directory / "district_groups.manual.json"
        updates = {path: refine_published_districts(directory, read_json_source(path))}
    else:
        return False
    pending = {path: payload for path, payload in updates.items() if read_json_source(path) != payload}
    if write:
        for path, payload in pending.items():
            write_if_changed(path, payload)
    return bool(pending)


def stage_components(scope):
    """Repair disconnected parcels and expose islands on the recovered coastline."""
    registry = registries(scope)
    key = scope + ".components"
    topology, mexico = repair_mexico_parcels(read_json_source(topology_path(scope)), scope, registry)
    topology, myanmar = repair_myanmar_parcels(topology, scope, registry)
    splits, intermediate, children = split_components(topology, scope, registry)
    labels = reconcile_coastal_names(topology)
    touched = sorted((set(mexico["changed_ids"]) | set(myanmar["changed_ids"])
                      | set(children)) - splits.keys())
    if touched or labels:
        _compact_arcs(topology)
        write_compact(staged_path(key), topology)
    write_report(key, dict(scenario=scope, changed=touched, moved_faces=touched, mexico=mexico, myanmar=myanmar,
                           splits=splits, intermediate=intermediate, redirects={}, masks={}, coastal_names=labels,
                           islands={"changed_ids": [], "restored": []}))
    print(f"{scope}: {len(mexico['repairs'])} municipal transfers, "
          f"{len(myanmar['repairs'])} township transfers, {len(splits)} multipart subdivisions, "
          f"{len(labels)} updated coastal names",
          flush=True)
    return scope, bool(touched or labels)


def complete_components(scopes, jobs, *, write=False):
    """Keep new districts and their old save IDs on the same lineage as the main pass."""
    if jobs > 1:
        with ProcessPoolExecutor(max_workers=min(jobs, len(scopes))) as pool:
            ready = dict(pool.map(stage_components, scopes))
    else:
        ready = dict(stage_components(scope) for scope in scopes)
    if write and any(ready.values()):
        world = read_json_source(DATA / "world_cities.geojson")
        for scope in [*BASE, *SCENARIOS]:
            if ready.get(scope):
                world = publish_sources(scope, world, batch=scope + ".components")
        for scope in SCENARIOS:
            if ready.get(scope):
                publish_districts(scope, batch=scope + ".components")
        for scope in STATE_SCOPES:
            if ready.get(scope):
                write_report(scope + ".components.attribution",
                             publish_states(topology_path(scope).parent, write=True))
    return any(ready.values())


def write_geometry_changes(scope, topology, moves):
    """Persist a second pass with the same IDs and no changes in sovereignty."""
    _compact_arcs(topology)
    if scope in BASE:
        write_compact(topology_path(scope), topology)
        return
    directory = topology_path(scope).parent
    if moves:
        affected = {move[key] for move in moves for key in ("from", "to")}
        shapes = changed_faces(topology, affected)
        rebind_rosters(scope, shapes, {})
        rebind_affected_cities(directory, shapes, {})
    write_runtime_topology_source(directory, topology)


def reviewed_border_cuts(scope, topology):
    overlaps = repair_overlaps(topology, scope, registries(scope))
    write_report(scope + ".border", overlaps)
    if overlaps["skipped"]:
        raise ValueError(f"Review revised border coverage in {scope}: {overlaps['skipped'][0]}")
    return overlaps


def border_cuts_pending(scopes):
    # Reviewed masks are valid only on the final, already subdivided parcels.
    return any(reviewed_border_cuts(scope, read_json_source(topology_path(scope)))["changed_ids"]
               for scope in scopes if scope not in BASE)


def settle_projected_parcels(scope):
    """A split or corrected economic parent can safely admit new fragment moves.

    Use the fully projected memberships and final arc users for this pass.
    A previously blocked support ring may be recoverable after another ring
    stops referring to a ghost edge. Recheck until no more references change.
    """
    topology = read_json_source(topology_path(scope))
    fragments = apply_fragments(topology, scope)
    overlaps = reviewed_border_cuts(scope, topology)
    # Removing duplicate coverage can expose the real shared edge of a
    # detached part. A reviewed economic correction may also make two banks
    # eligible for the first time. Use the final political/state memberships.
    followup = apply_fragments(topology, scope) if overlaps["changed_ids"] else None
    transfers = []
    if scope in STATE_SCOPES:
        transfers, _ = apply_european_rivers(topology, topology_path(scope).parent)
    moves = [*fragments["moves"], *(followup["moves"] if followup else []), *transfers]
    changed = set()
    for _ in range(12):
        rings = fix_degenerate_rings(topology, scope)
        if not rings["changed_ids"]:
            break
        changed.update(rings["changed_ids"])
        _compact_arcs(topology)
    else:
        raise ValueError(f"Support ring repairs did not converge in {scope}")
    if changed or moves or overlaps["changed_ids"]:
        write_geometry_changes(scope, topology, moves)
    write_report(scope + ".settled", dict(fragments=fragments, border_fragments=followup,
                                          transfers=transfers, rings_changed=sorted(changed),
                                          remaining_invalid=rings["invalid_after"]))
    print(f"{scope}: {len(moves)} further transfers, "
          f"{len(overlaps['repairs'])} border overlaps, {len(changed)} support edits", flush=True)


def update_capital_hosts(world):
    cities = {feature["properties"]["id"]: feature["properties"] for feature in world["features"]}
    for scope in REVIEWED_CAPITALS:
        write_report(scope + ".capitals", repair_scenario(scope, cities))


def finalize_scenario(scope):
    directory = topology_path(scope).parent
    fixes = apply_safe_scenario_contract_repairs(directory)
    synchronize_scenario_snapshot(directory)
    print(scope, ", ".join(fixes), flush=True)


def publish_shared_manifest():
    # Other manifest outputs have independent producers. In particular, their
    # recorded LF bytes can differ from a local Windows checkout.
    changed = refresh_manifest([*BASE.values(), "europe_topology.json", "hierarchy.json", "locales.json",
                                "world_cities.geojson", "city_aliases.json",
                                "quick_fill/china_prefecture_crosswalk.v1.json"])
    path = DATA / "manifest.json"
    manifest = read_json_source(path)
    manifest["parcel_attribution"] = parcel_attribution(DATA)
    write_if_changed(path, manifest)
    return changed


def publish(ready, primary, jobs):
    from tools.complete_parcel_coverage import complete_coverage
    if primary:
        write_compact(DATA / "europe_topology.json", read_json_source(staged_path("primary")))
        write_compact(water_path("primary"), read_json_source(staged_path("primary", "water")))
    world = read_json_source(DATA / "world_cities.geojson")
    for scope in [*BASE, *SCENARIOS]:
        if ready.get(scope):
            world = publish_sources(scope, world)
    districts_changed = False
    for scope in SCENARIOS:
        districts_changed |= publish_districts(scope)
    coverage_changed = complete_coverage(list(ready), jobs, write=True)
    islands_changed = publish_island_openings(write=True)
    states_changed = False
    for scope in STATE_SCOPES:
        report = publish_states(topology_path(scope).parent, write=True,
                                pending_splits=component_lineage(scope))
        states_changed |= bool(report["changed_files"])
        write_report(scope + ".attribution", report)
    components_changed = complete_components(list(ready), jobs, write=True)
    if not (coverage_changed or islands_changed or states_changed or components_changed or districts_changed
            or any(ready.values()) or border_cuts_pending(ready)):
        return
    from tools.register_parcel_geography import register
    from tools.build_modern_world_district_groups import main as publish_modern_districts
    payloads, report = register(DATA)
    write_json_transaction(payloads)
    write_report("geography", report)
    publish_modern_districts()
    if jobs > 1:
        with ProcessPoolExecutor(max_workers=min(jobs, len(ready))) as pool:
            list(pool.map(settle_projected_parcels, ready))
    else:
        for scope in ready:
            settle_projected_parcels(scope)
    update_capital_hosts(read_json_source(DATA / "world_cities.geojson"))
    publish_shared_manifest()
    if jobs > 1:
        with ProcessPoolExecutor(max_workers=min(jobs, len(SCENARIOS))) as pool:
            list(pool.map(finalize_scenario, SCENARIOS))
    else:
        for scope in SCENARIOS:
            finalize_scenario(scope)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", action="append", choices=[*BASE, *SCENARIOS])
    parser.add_argument("--jobs", type=int, default=1)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--write", action="store_true")
    args = parser.parse_args()
    if args.scope and args.write:
        parser.error("Use --scope only for local previews. Shared assets require the complete set.")
    scopes = list(dict.fromkeys(args.scope or [*BASE, *SCENARIOS]))
    if args.jobs > 1:
        with ProcessPoolExecutor(max_workers=min(len(scopes), args.jobs)) as pool:
            ready = dict(pool.map(stage, scopes))
    else:
        ready = dict(stage(scope) for scope in scopes)
    primary = any(ready.values()) and stage_primary(scopes)
    if args.write:
        publish(ready, primary, args.jobs)
        return 0
    # The second pass depends on fully projected source districts, including
    # newly added islands. Do not preview it against stale ownership tables.
    if any(ready.values()):
        return int(args.check)
    from tools.complete_parcel_coverage import complete_coverage
    pending = complete_coverage(scopes, args.jobs)
    if TNO in scopes and publish_island_openings():
        pending = True
    if not pending:
        for scope in STATE_SCOPES:
            if scope in scopes and publish_states(topology_path(scope).parent, write=False)["changed_files"]:
                print(f"{scope}: reviewed state attribution pending")
                pending = True
    if not pending:
        pending = complete_components(scopes, args.jobs)
    if not pending:
        for scope in scopes:
            if scope not in BASE and publish_districts(scope, write=False):
                print(f"{scope}: reviewed parent districts pending")
                pending = True
    if not pending:
        pending = border_cuts_pending(scopes)
    return int(pending and args.check)


if __name__ == "__main__":
    raise SystemExit(main())
