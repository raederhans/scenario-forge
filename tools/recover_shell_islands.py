"""Recover reviewed independent islands from non-interactive political shells."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path

import shapely as sh
from shapely.geometry import GeometryCollection, mapping, shape

from map_builder.regional_geometry import _decode_geometry, _encode_exact_coverage, _offset_arcs
from tools.cartographic_geometry import PoliticalCanvas
from tools.fill_political_coverage_gaps import area_km2, decode_political, polygons
from tools.restore_parcel_islands import polygonal

ROOT = Path(__file__).resolve().parents[1]
RULE_PATH = ROOT / "data/scenario-rules/shell_islands.json"
TOLERANCE = 1e-11


def load_shell_island_rules(path=RULE_PATH):
    return json.loads(Path(path).read_text(encoding="utf-8"))["entries"]


def rights_for(registry, fid):
    return {key: registry.get(key, {}).get(fid) for key in ("owners", "controllers", "cores")}


def same_geometry(a, b):
    return a.equals(b) or a.symmetric_difference(b).area <= TOLERANCE


def recovered_host(scope, fid, rows, island, geometry):
    """Find a retired source's unique island-bearing descendant on replay."""
    if fid in rows:
        return fid
    from tools.refine_political_boundaries import flattened_splits
    from tools.refine_world_parcels import child_ids, component_lineage
    scenario = "modern_world" if scope == "primary" else scope
    lineage = component_lineage(scenario)
    if fid not in lineage:
        archipelagos = json.loads(RULE_PATH.with_name("parcel_archipelagos.json").read_text(encoding="utf-8"))
        early = {r.get("parents_by_map", {}).get(scenario, r["parent"]): child_ids(r)
                 for r in archipelagos["entries"] if scenario in r["maps"]}
        lineage = flattened_splits(early, lineage)
    if fid not in lineage:
        return fid
    children = lineage[fid]
    if not all(child in rows for child in children):
        raise ValueError(f"Incomplete island lineage for {scope}/{fid}")
    matches = [child for child in children if geometry(child).intersection(island).area > TOLERANCE]
    if len(matches) != 1:
        raise ValueError(f"Ambiguous recovered host for {scope}/{fid}: {matches}")
    return matches[0]


def arc_parts(row):
    return [row["arcs"]] if row["type"] == "Polygon" else list(row["arcs"])


def decode_part(topology, rings):
    return polygonal(decode_political(topology, {"type": "Polygon", "arcs": rings})[0])


def encode_parts(topology, fid, geometry):
    if geometry.is_empty:
        return []
    encoded = _encode_exact_coverage([fid], [geometry])
    row = encoded["objects"]["political"]["geometries"][0]
    offset = len(topology["arcs"])
    topology["arcs"].extend(encoded["arcs"])
    return [_offset_arcs(part, offset) for part in arc_parts(row)]


def replace_row_parts(topology, row, region, *, add=False):
    """Keep unrelated component arcs byte-stable while editing the local island."""
    refs, affected = [], []
    for rings in arc_parts(row):
        piece = decode_part(topology, rings)
        if not piece.intersects(region):
            refs.append(rings)
        else:
            affected.append(piece)
    local = polygonal(sh.union_all(affected))
    revised = polygonal(local.union(region) if add else local.difference(region))
    refs.extend(encode_parts(topology, row["properties"]["id"], revised))
    if not refs:
        return False
    row["type"] = "Polygon" if len(refs) == 1 else "MultiPolygon"
    row["arcs"] = refs[0] if len(refs) == 1 else refs
    return True


def donor_land(geometry, island):
    """Claim entire detached source-island components, never adjoining mainland."""
    parts = []
    for component in polygons(geometry):
        overlap = polygonal(component.intersection(island))
        if overlap.area <= TOLERANCE:
            continue
        if (island.covers(component.representative_point())
                and overlap.area >= .5 * component.area):
            parts.append(component)
        else:
            parts.append(overlap)
    return polygonal(sh.union_all(parts))


def new_island_row(topology, fid, geometry, template, rule):
    properties = dict(template["properties"])
    for key in ("scenario_helper_kind", "render_as_base_geography"):
        properties.pop(key, None)
    properties.update(
        id=fid, name=rule["name"], name_en=rule["name"], name_zh=rule["name_zh"],
        source_geo_iso2=rule["source_geo_iso2"], detail_tier="source_recovery",
        interactive=True, __source="reviewed_shell_island_recovery",
    )
    refs = encode_parts(topology, fid, geometry)
    return {
        "type": "Polygon" if len(refs) == 1 else "MultiPolygon",
        "properties": properties,
        "arcs": refs[0] if len(refs) == 1 else refs,
    }


def remap_rows(topology, removed, added, changed):
    political = topology["objects"]["political"]
    old_rows = political["geometries"]
    old_ids = [r["properties"]["id"] for r in old_rows]
    rows = [r for r in old_rows if r["properties"]["id"] not in removed] + added
    political["geometries"] = rows
    if "computed_neighbors" in political:
        old_graph = political["computed_neighbors"]
        index = {r["properties"]["id"]: i for i, r in enumerate(rows)}
        active = set(index)
        political["computed_neighbors"] = [
            sorted(index[old_ids[j]] for j in old_graph[i] if old_ids[j] in active)
            for i, fid in enumerate(old_ids) if fid in active
        ] + [[] for _ in added]
    if "political_precision_feature_ids" in topology:
        topology["political_precision_feature_ids"] = [
            fid for fid in topology["political_precision_feature_ids"] if fid not in removed
        ]
    canvas = PoliticalCanvas(topology)
    canvas.changed = {canvas.indices[fid] for fid in changed if fid in canvas.indices}
    canvas.update_neighbors()


def recover_shell_islands(topology, scope, registry=None, *, rules=None):
    """Return a new topology and reviewed host/retired/new feature diagnostics.

    All recovery is constrained to frozen, independently verified island
    footprints and listed old shell IDs. Other editable coverage is retained.
    Fully consumed shells are retired with explicit redirects. Newly selectable
    historical leaves inherit their listed shell's rights, not the nearby
    editable host's potentially different cores.
    """
    if topology.get("transform"):
        raise ValueError("Shell recovery expects absolute topology coordinates")
    registry = {} if registry is None else registry
    rules = load_shell_island_rules() if rules is None else rules
    result = deepcopy(topology)
    political = result["objects"]["political"]
    rows = {row["properties"]["id"]: row for row in political["geometries"]}
    ids = list(rows)
    geoms = [polygonal(decode_political(result, rows[fid])[0]) for fid in ids]
    tree = sh.STRtree(geoms)
    geometry_by_id = dict(zip(ids, geoms))
    changed, removed, added = set(), {}, []
    updates, new_features, footprints, selectable_footprints = [], {}, [], []

    for rule in rules:
        config = rule["scopes"].get(scope)
        if config is None:
            continue
        island = shape(rule["geometry"])
        target = recovered_host(scope, config["target_id"], rows, island, geometry_by_id.__getitem__)
        independent = config["mode"] == "independent"
        target_exists = target in rows
        shell_ids = [fid for fid in config["donor_ids"] if fid in rows and fid not in removed]
        if not target_exists and not independent:
            raise ValueError(f"Missing editable shell-island host {scope}/{target}")
        if not target_exists and not shell_ids:
            raise ValueError(f"No reviewed shell source for {scope}/{target}")
        source_rights = config["expected_rights"]
        rights_id = target if target_exists else config["rights_source_id"]
        if rights_for(registry, rights_id) != source_rights:
            raise ValueError(f"Review changed shell-island rights: {scope}/{rights_id}")
        for fid in shell_ids:
            rights = rights_for(registry, fid)
            if rights != config["expected_donor_rights"][fid]:
                raise ValueError(f"Review changed shell donor rights: {scope}/{fid}")
            if rights != source_rights and not independent and not config.get("ownerless_shell_support"):
                raise ValueError(f"Cannot absorb different active rights: {scope}/{fid}")

        old_target = geometry_by_id.get(target, GeometryCollection())
        shell_land = [donor_land(geometry_by_id[fid], island) for fid in shell_ids]
        if independent and not any(not g.is_empty for g in shell_land):
            continue
        candidate = polygonal(sh.union_all([
            *shell_land, *( [] if independent else [island] )
        ]))
        if candidate.is_empty:
            continue

        # Preserve all non-reviewed features, including legitimate alternate
        # rights on part of an island. The nearby editable host is a blocker
        # for independent leaves whose old shell had different cores.
        excluded = set(shell_ids) | {target}
        neighbor_ids = {ids[int(j)] for j in tree.query(candidate)}
        neighbor_ids.update(changed)
        blockers = []
        for fid in sorted(neighbor_ids - excluded - removed.keys()):
            geom = geometry_by_id[fid]
            if not geom.is_empty and geom.intersects(candidate):
                overlap = geom.intersection(candidate)
                if overlap.area > TOLERANCE:
                    blockers.append(overlap)
        if blockers:
            candidate = polygonal(candidate.difference(sh.union_all(blockers)))
        if candidate.is_empty:
            # A previous recovery can leave a tiny shell remainder already
            # covered by a separate existing political parcel. Preserve that
            # original rights boundary and treat replay as complete.
            if target_exists:
                continue
            raise ValueError(f"Reviewed island has no recoverable room: {scope}/{target}")

        revised_target = polygonal(old_target.union(candidate))
        old_shell = polygonal(sh.union_all([geometry_by_id[fid] for fid in shell_ids]))
        fresh_land = polygonal(candidate.difference(sh.union_all([old_target, old_shell])))
        touched = []
        for fid in shell_ids:
            before = geometry_by_id[fid]
            after = polygonal(before.difference(candidate))
            if same_geometry(before, after):
                continue
            retained = replace_row_parts(result, rows[fid], candidate)
            if retained:
                decoded = polygonal(decode_political(result, rows[fid])[0])
                if not same_geometry(after, decoded):
                    raise ValueError(f"Shell coast changed unexpectedly: {scope}/{fid}")
                geometry_by_id[fid] = decoded
                changed.add(fid)
            elif after.is_empty:
                removed[fid] = target
                geometry_by_id[fid] = GeometryCollection()
            else:
                raise ValueError(f"Shell remainder unexpectedly vanished: {scope}/{fid}")
            touched.append(fid)
        if not same_geometry(old_target, revised_target):
            if target_exists:
                if not replace_row_parts(result, rows[target], candidate, add=True):
                    raise ValueError(f"Failed to update island host {scope}/{target}")
                row = rows[target]
            else:
                template = rows[config["rights_source_id"]]
                row = new_island_row(result, target, revised_target, template, rule)
                rows[target] = row
                added.append(row)
                new_features[target] = {
                    "rights_source_id": config["rights_source_id"],
                    "geographic_host_id": config["geographic_host_id"],
                    "expected_rights": source_rights,
                    "source_parent_group": config.get("source_parent_group"),
                    "source_geo_iso2": rule["source_geo_iso2"],
                    "name": rule["name"],
                }
            actual = polygonal(decode_political(result, row)[0])
            if not same_geometry(actual, revised_target):
                raise ValueError(f"Recovery did not preserve the reviewed island: {scope}/{target}")
            geometry_by_id[target] = actual
            changed.add(target)
            touched.append(target)
        if touched:
            if not fresh_land.is_empty:
                footprints.append(fresh_land)
            newly_selectable = polygonal(candidate.difference(old_target))
            if not newly_selectable.is_empty:
                selectable_footprints.append(newly_selectable)
            updates.append({
                "key": rule["key"], "name": rule["name"], "target_id": target,
                "mode": config["mode"], "donor_ids": shell_ids,
                "retired_ids": [fid for fid in shell_ids if fid in removed],
                "source_area_km2": rule["source_area_km2"],
                "added_physical_land_km2": area_km2(fresh_land),
                "newly_selectable_km2": area_km2(newly_selectable),
                "source_target_coverage_before": old_target.intersection(island).area / island.area,
                "source_target_coverage_after": geometry_by_id[target].intersection(island).area / island.area,
                "geographic_host_id": config["geographic_host_id"],
            })

    if changed or removed:
        remap_rows(result, removed, added, changed)
    footprint = polygonal(sh.union_all(footprints))
    selectable = polygonal(sh.union_all(selectable_footprints))
    return result if changed or removed else topology, {
        "scope": scope, "changed_ids": sorted(changed - removed.keys()),
        "redirects": removed, "new_features": new_features, "recovered": updates,
        "added_physical_land": mapping(footprint),
        "selectable_footprint": mapping(selectable),
    }
