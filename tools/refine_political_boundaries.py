"""Refine the published political coverage after the last feature merge plan.

The drawings are in data/scenario-rules. Changes never replace the working
geometry by a coarser source. Run apply_tno_ural_review.py first. See the
cartography notes for the dependent place, district and raster refreshes.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import shapely as sh

from map_builder.scenario_city_overrides_composer import extract_city_assets_payload
from tools.fill_political_coverage_gaps import decode_political
from map_builder.json_source import read_json_source, write_runtime_topology_source
from map_builder.regional_geometry import _compact_arcs
from tools.apply_political_feature_merges import (
    BASE_TOPOLOGIES, feature_id, manifest_in_sync, refresh_manifest, write_compact, write_like,
)
from tools.apply_river_boundary_transfers import SCENARIOS
from tools.cartographic_geometry import PoliticalCanvas, absorb_enclosed_fragments, apply_edges, apply_neighborhoods
from tools.cartographic_seams import stitch_counties
from tools.cartographic_north import apply_northern_cities
from tools.cartographic_sectors import apply_sectors, enlarge_minsk
from tools.materialize_polar_scenarios import refresh_scenario
from tools.repair_scenario_capitals import read, write_if_changed

DATA = ROOT / "data"
RULES = DATA / "scenario-rules"
BASE = dict(zip(("full", "base"), BASE_TOPOLOGIES))
TNO = "tno_1962"


def topology_path(scope):
    return DATA / BASE[scope] if scope in BASE else DATA / "scenarios" / scope / "runtime_topology.topo.json"


def registries(scope):
    if scope in BASE:
        return {}
    directory = DATA / "scenarios" / scope
    return {key: read(path)[key] for key in ("owners", "controllers", "cores")
            if (path := directory / f"{key}.by_feature.json").exists()}


def sector_rules():
    names = ("cartographic_sectors.json", "northern_sectors.json", "tno_1962.primorye.json")
    return [row for name in names for row in read(RULES / name)["entries"]]


def sector_lineage(scope, sectors):
    return {
        rule["parent"]: [rule["parent"] + "__SPLIT_" + region["suffix"] for region in rule["regions"]]
        for rule in sectors if scope in rule["maps"]
    }


def refine(topology, scope, registry):
    canvas = PoliticalCanvas(topology)
    sectors = sector_rules()
    expected = sector_lineage(scope, sectors)
    pending = {key: ids for key, ids in expected.items() if key in canvas.indices}
    enlarge_minsk(canvas)
    if scope == TNO:
        canvas.apply_frontiers(read(RULES / "tno_1962.urals.json")["frontiers"], expected)
        apply_edges(canvas, read(RULES / "tno_1962.vistula.json")["frontiers"], expected)
    urban = read(RULES / "urban_boundaries.json")
    apply_neighborhoods(canvas, urban["openings"], scope, **registry)
    north = read(RULES / "northern_cities.json")
    # Edits clipped against an adjacent town must only be painted once.
    # A scenario derived from a base map has its own donor list and revision.
    edition = {"scope": scope, "version": north["version"]}
    if topology.get("northern_city_revision") != edition:
        apply_northern_cities(canvas, north, scope, **registry)
        topology["northern_city_revision"] = edition
    splits = apply_sectors(canvas, sectors, scope)
    if splits != expected:
        raise ValueError(f"{scope}: incomplete replacement hierarchy")
    absorb_enclosed_fragments(canvas, urban["fragments"], scope, **registry)
    stitch_counties(canvas)
    if "political_precision_feature_ids" in topology:
        topology["political_precision_feature_ids"] = [
            child for parent in topology["political_precision_feature_ids"]
            for child in splits.get(parent, [parent])
        ]
    changed = [feature_id(canvas.rows[i]) for i in sorted(canvas.changed)]
    if changed:
        canvas.update_neighbors()
        _compact_arcs(topology)
    # A later boundary-only edit may run on an already subdivided map.
    # Only parents still present on input have assignments to distribute.
    return pending, changed


def flattened_splits(previous, changes):
    """Record the intermediate parent too, so projects from either vintage load."""
    combined = {**previous, **changes}

    def leaves(key, chain):
        if key in chain:
            raise ValueError(f"Cycle in split history at {key}")
        if key not in combined:
            return [key]
        return [fid for child in combined[key] for fid in leaves(child, chain | {key})]

    return {fid: leaves(fid, set()) for fid in sorted(combined)}


def expand_members(value, splits):
    """Expand exact IDs in lists only. Never substring-replace nested split IDs."""
    if isinstance(value, list):
        result = []
        for item in value:
            if isinstance(item, str) and item in splits:
                result.extend(splits[item])
            else:
                result.append(expand_members(item, splits))
        return result
    if isinstance(value, dict):
        return {k: expand_members(v, splits) for k, v in value.items()}
    return value


def project_memberships(directory, splits):
    children = {fid for group in splits.values() for fid in group}
    files = ["district_groups.manual.json", "countries.json", "scenario_manual_overrides.json",
             "scenario_mutations.json", "special_zone_layers.json"]
    paths = [directory / name for name in files]
    if directory.name in (TNO, "rcw_1919"):
        paths.append(ROOT / "tools/district_specs" / (directory.name + ".json"))
    for path in paths:
        if not path.exists():
            continue
        doc = expand_members(read(path), splits)
        if path.name == "special_zone_layers.json":
            for layer in doc["layers"]:
                layer["memberFeatureIds"] = sorted(set(layer["memberFeatureIds"]))
        if path.name == "district_groups.manual.json":
            for tag in doc["tags"].values():
                for district in tag["districts"].values():
                    members = district["feature_ids"]
                    if children.intersection(members):
                        members.sort()
        write_if_changed(path, doc)


def rename_children(directory, splits, names):
    def update(entries, prefix):
        for fid in splits:
            entries.pop(fid, None)
            entries.pop("id::" + fid, None)
        entries.update({prefix + fid: title for fid, title in names.items()})

    patch_path = directory / "geo_locale_patch.json"
    patch = read(patch_path)
    tno = directory.name == TNO
    update(patch["geo"], "" if tno else "id::")
    write_if_changed(patch_path, patch)
    if tno:
        for file, key in (("geo_name_overrides.manual.json", "geo"), ("scenario_mutations.json", "geo_locale")):
            doc = read(directory / file)
            update(doc[key], "")
            write_if_changed(directory / file, doc)
        path = directory / "geo_locale_reviewed_exceptions.json"
        doc = read(path)
        doc["reviewed_collision_feature_ids"] = [
            fid for fid in doc["reviewed_collision_feature_ids"] if fid not in splits
        ]
        write_if_changed(path, doc)


def changed_faces(topology, changed):
    changed = set(changed)
    return {feature_id(row): decode_political(topology, row)[0]
            for row in topology["objects"]["political"]["geometries"] if feature_id(row) in changed}


def rebind_roster_anchors(payload, shapes, splits):
    """Leave deployment coordinates and foreign garrisons in place.

    A redrawn internal frontier can put a point outside its original
    parent. Only exact containment can override a previous assignment.
    """
    ids = sorted(shapes)
    tree = sh.STRtree([shapes[fid] for fid in ids])
    count = 0
    for unit in payload["divisions"] + payload["headquarters"]:
        anchor = unit.get("anchor")
        if not anchor:
            continue
        old = anchor["featureId"]
        if old not in shapes and old not in splits:
            continue
        point = sh.Point(anchor["lon"], anchor["lat"])
        hits = [ids[i] for i in tree.query(point, predicate="intersects")]
        if old in hits or (not hits and old not in splits):
            continue
        if not hits:
            raise ValueError(f"Review deployment {unit['id']} outside the new faces of {old}")
        descendants = splits.get(old, ())
        anchor["featureId"] = min(hits, key=lambda fid: (fid not in descendants, shapes[fid].area, fid))
        count += 1
    return count


def rebind_rosters(scope, shapes, splits):
    for path in sorted((DATA / "operational_presets/divisions").glob(f"{scope}.*json")):
        doc = read(path)
        if doc["scenarioId"] != scope:
            raise ValueError(f"Unexpected scenario in {path}")
        count = rebind_roster_anchors(doc, shapes, splits)
        if count:
            write_like(path, doc, path.read_bytes())
            print(f"{path.name}: {count} deployment anchors updated", flush=True)


def rebind_affected_cities(directory, shapes, splits):
    """Recheck cities whose IDs still exist but where the shared edge has moved."""
    ids = sorted(shapes)
    tree = sh.STRtree([shapes[fid] for fid in ids])
    path = directory / "city_overrides.json"
    doc = read(path)
    overrides = doc["cities"]
    world = {row["properties"]["city_id"]: row["properties"]
             for row in read(DATA / "world_cities.geojson")["features"]}
    rebound = {}
    for cid in sorted(world.keys() | overrides.keys()):
        row = {**world.get(cid, {}), **overrides.get(cid, {})}
        old = row.get("host_feature_id")
        if old not in shapes and old not in splits:
            continue
        point = sh.Point(row["lon"], row["lat"])
        if old in shapes and shapes[old].covers(point):
            continue
        hits = [ids[i] for i in tree.query(point, predicate="intersects")]
        children = splits.get(old, [])
        if hits:
            new = min(hits, key=lambda fid: (fid not in children, shapes[fid].area, fid))
        elif children:
            # A point in an estuary, lake or pre-existing gap must retain its
            # district. Never snap it to a different country across the water.
            new = min(children, key=lambda fid: shapes[fid].distance(point))
        else:
            continue
        overrides.setdefault(cid, {"city_id": cid, "stable_key": row["stable_key"]})["host_feature_id"] = new
        rebound[cid] = new
    write_if_changed(path, doc)
    partial = directory / "city_assets.partial.json"
    if partial.exists():
        write_if_changed(partial, extract_city_assets_payload(doc, scenario_id=directory.name))
    return rebound


def split_assignments(children, registry, changes):
    """Inherit parent rights except for a specifically named opening territory."""
    owners = registry["owners"]
    controllers = registry.get("controllers", owners)
    assignments = {}
    for fid, parent in children.items():
        override = changes.get(fid)
        if override:
            previous, tag = override["previous"], override["owner"]
            if (owners[parent], controllers[parent], registry["cores"][parent]) != (previous, previous, [previous]):
                raise ValueError(f"Unexpected rights on {parent}, review {fid} before splitting")
            assignments[fid] = dict(parent_id=parent, owner=tag, controller=tag, cores=[tag])
        else:
            assignments[fid] = dict(parent_id=parent, owner=owners[parent],
                                    controller=controllers[parent], cores=registry["cores"][parent])
    return assignments


def publish(scope, topology, registry, splits, changed):
    if scope in BASE:
        if splits:
            raise ValueError("The shared hierarchy must retain the base IDs")
        write_compact(topology_path(scope), topology)
        return
    directory = topology_path(scope).parent
    manifest_path = directory / "manifest.json"
    manifest = read(manifest_path)
    overrides = manifest.setdefault("hierarchy_overrides", {})
    overrides["feature_splits"] = flattened_splits(overrides.get("feature_splits", {}), splits)
    children = {fid: parent for parent, ids in splits.items() for fid in ids}
    changes = read(RULES / "tno_1962.primorye.json")["opening_changes"] if scope == TNO else {}
    assignments = {} if scope == "blank_base" else split_assignments(children, registry, changes)
    rows = topology["objects"]["political"]["geometries"]
    names = {feature_id(row): {lang: row["properties"]["name_" + lang] for lang in ("en", "zh")}
             for row in rows if feature_id(row) in children}
    if names.keys() != children.keys():
        raise ValueError(f"Missing split names in {scope}")
    write_runtime_topology_source(directory, topology)
    write_if_changed(manifest_path, manifest)
    project_memberships(directory, splits)
    rename_children(directory, splits, names)
    shapes = changed_faces(topology, changed)
    rebind_rosters(scope, shapes, splits)
    rebound = rebind_affected_cities(directory, shapes, splits)
    print(f"{scope}: {len(rebound)} city hosts updated", flush=True)
    refresh_scenario(directory, assignments, removed_ids=list(splits))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scope", action="append", choices=[*BASE, *SCENARIOS])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="Publish geometry, inheritance and scenario assets")
    mode.add_argument("--check", action="store_true", help="Fail if any map still needs to be redrawn")
    args = parser.parse_args()
    scopes = args.scope or [*BASE, *SCENARIOS]
    changed_any = False
    for scope in dict.fromkeys(scopes):
        registry = registries(scope)
        topology = read_json_source(topology_path(scope))
        splits, changed = refine(topology, scope, registry)
        print(f"{scope}: {len(splits)} pending subdivisions, {len(changed)} faces to update", flush=True)
        if changed:
            changed_any = True
            if args.write:
                publish(scope, topology, registry, splits, changed)
        del topology
    if args.write and set(scopes).intersection(BASE):
        refresh_manifest(manifest_in_sync())
    return int(args.check and changed_any)


if __name__ == "__main__":
    raise SystemExit(main())
