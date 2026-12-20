"""Restore missing physical land of reviewed, already selectable maritime islands."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path

import shapely as sh
from shapely.affinity import affine_transform
from shapely.geometry import GeometryCollection, mapping, shape
from shapely.strtree import STRtree

from map_builder.regional_geometry import _absolute_topology
from tools.fill_political_coverage_gaps import area_km2, decode_political, polygons
from tools.reconcile_parcel_island_masks import reconcile_island_masks, snap_to_grid
from tools.recover_shell_islands import recovered_host, remap_rows, replace_row_parts, rights_for, same_geometry
from tools.restore_parcel_islands import polygonal

ROOT = Path(__file__).resolve().parents[1]
RULE_PATH = ROOT / "data/scenario-rules/partial_island_coasts.geojson"
MASK_RULE_PATH = ROOT / "data/scenario-rules/partial_island_masks.geojson"
MARINE_WATER_TYPES = frozenset({"sea", "ocean", "bay", "gulf", "strait", "channel", "sound", "inlet"})
TOLERANCE = 1e-11


def load_partial_island_rules(path=RULE_PATH):
    return json.loads(Path(path).read_text(encoding="utf-8"))["features"]


def repair_partial_islands(topology, scope, registry=None, *, rules=None):
    """Extend existing editable island hosts using fixed physical land evidence.

    The supplied scenario rights and unique source assignment constrain every
    operation. All original IDs, political properties, unrelated component arcs
    and water layers are retained. Other occupied areas are never absorbed.
    """
    if topology.get("transform"):
        raise ValueError("Partial island repair expects absolute coordinates")
    registry = {} if registry is None else registry
    rules = load_partial_island_rules() if rules is None else rules
    rows = {}
    for layer in ("political", "scenario_atlantropa"):
        for row in topology["objects"].get(layer, {}).get("geometries", []):
            if row.get("type") not in ("Polygon", "MultiPolygon"):
                continue
            props = row["properties"]
            if layer == "scenario_atlantropa" and props.get("atl_render_layer") == "water":
                continue
            fid = props["id"]
            if fid in rows:
                raise ValueError(f"Duplicate island-repair political feature ID: {fid}")
            rows[fid] = row
    ids = list(rows)
    geoms = [polygonal(decode_political(topology, rows[fid])[0]) for fid in ids]
    tree = STRtree(geoms)
    by_id = dict(zip(ids, geoms))
    additions, footprints, restored, skipped = {}, [], [], []
    seen = set()
    for candidate in rules:
        props = candidate["properties"]
        review = props["scopes"].get(scope)
        if review is None:
            continue
        key, host = props["source_island_key"], review["host_feature_id"]
        if key in seen:
            raise ValueError(f"Duplicate reviewed partial island: {key}")
        seen.add(key)
        source = shape(candidate["geometry"])
        if source.is_empty or not source.is_valid or source.geom_type not in ("Polygon", "MultiPolygon"):
            raise ValueError(f"Invalid reviewed partial island source {key}")
        host = recovered_host(scope, host, rows, source, by_id.__getitem__)
        old = by_id.get(host)
        if old is None:
            skipped.append({"key": key, "id": host, "reason": "missing_reviewed_host"})
            continue
        current = polygonal(old.union(additions.get(host, GeometryCollection())))
        missing = polygonal(source.difference(current))
        if missing.is_empty or missing.area <= TOLERANCE:
            continue
        if rows[host]["properties"].get("interactive") is False or rows[host]["properties"].get("scenario_helper_kind") == "shell_fallback":
            skipped.append({"key": key, "id": host, "reason": "host_no_longer_editable"})
            continue
        if rights_for(registry, host) != review["expected_rights"]:
            skipped.append({"key": key, "id": host, "reason": "reviewed_host_rights_changed",
                            "actual_rights": rights_for(registry, host)})
            continue
        if source.intersection(current).area <= TOLERANCE:
            skipped.append({"key": key, "id": host, "reason": "no_existing_island_support"})
            continue
        # Query each date-line component separately. No geometry can cross an
        # existing selectable face or hidden shell, including another accepted
        # addition in this same pass.
        blockers = set()
        for part in polygons(missing):
            for index in tree.query(part, predicate="intersects"):
                other = ids[int(index)]
                if other != host and geoms[int(index)].intersection(part).area > TOLERANCE:
                    blockers.add(other)
            for other, already_added in additions.items():
                if other != host and already_added.intersection(part).area > TOLERANCE:
                    blockers.add(other)
        if blockers:
            skipped.append({"key": key, "id": host, "reason": "occupied_by_other_political_geometry",
                            "blocking_ids": sorted(blockers)})
            continue
        additions[host] = polygonal(sh.union_all([additions.get(host, GeometryCollection()), missing]))
        footprints.append(source)
        restored.append({
            "key": key, "id": host, "country_code": props["source_geo_iso2"],
            "source_admin1_id": props["source_admin1_id"], "source_anchor": props["source_anchor"],
            "restored_km2": area_km2(missing), "source_area_km2": area_km2(source),
            "source_coverage_before": area_km2(source.intersection(current)) / area_km2(source),
            "rights": rights_for(registry, host),
        })

    footprint = polygonal(sh.union_all(footprints))
    report = {"scope": scope, "changed_ids": list(additions), "restored": restored, "skipped": skipped,
              "selectable_footprint": mapping(footprint),
              "added_physical_land": mapping(polygonal(sh.union_all(list(additions.values()))))}
    if not additions:
        return topology, report

    result = deepcopy(topology)
    output_rows = {row["properties"]["id"]: row for row in result["objects"]["political"]["geometries"]}
    for fid, region in additions.items():
        target = output_rows.get(fid)
        if target is None:
            raise ValueError(f"Reviewed partial island host is not a political row: {fid}")
        expected = polygonal(by_id[fid].union(region))
        if not replace_row_parts(result, target, region, add=True):
            raise ValueError(f"Failed to append reviewed island coastline: {scope}/{fid}")
        actual = polygonal(decode_political(result, target)[0])
        if not same_geometry(expected, actual):
            raise ValueError(f"Repaired island altered unrelated political land: {scope}/{fid}")
    remap_rows(result, {}, [], additions)
    return result, report


def load_partial_island_mask_rules(path=MASK_RULE_PATH):
    return json.loads(Path(path).read_text(encoding="utf-8"))["features"]


def resolvable_on_mask_grid(geometry, transform):
    """Ignore only edge remnants narrower than the native quantization cells."""
    if geometry.is_empty or geometry.area <= TOLERANCE:
        return False
    if transform is None:
        return True
    sx, sy = transform["scale"]
    tx, ty = transform["translate"]
    grid = affine_transform(geometry, [1 / sx, 0, 0, 1 / sy, -tx / sx, -ty / sy])
    return not grid.buffer(-1).is_empty


def mask_only_island_footprint(mask_topology, scope, registry=None, *,
                               political_topology=None, selectable_ids=None, rules=None):
    """Return the live physical/political/marine intersection and a review report.

    This operation never changes political geometry. The primary coast is
    separate from the fine political source, so pass the Modern World topology
    used by its reviewed assignments. On replay, successfully removed water
    has no residual intersection at the water mask's actual precision.
    """
    if scope not in {"primary", "full", "tno_1962"}:
        return GeometryCollection(), {"scope": scope, "mask_only_footprint": mapping(GeometryCollection()),
                                      "changed_water_ids": [], "reviewed": [], "skipped": []}
    if scope == "primary" and political_topology is None:
        raise ValueError("Primary mask-only repair requires the active fine political topology")
    rules = load_partial_island_mask_rules() if rules is None else rules
    political_topology = mask_topology if political_topology is None else political_topology
    political = _absolute_topology(political_topology) if political_topology.get("transform") else political_topology
    masks = _absolute_topology(mask_topology) if mask_topology.get("transform") else mask_topology
    transform = mask_topology.get("transform")
    active = None if selectable_ids is None else set(selectable_ids)
    rows = {row["properties"]["id"]: row for row in political["objects"]["political"]["geometries"]}
    layer = "scenario_water" if "scenario_water" in masks["objects"] else "water_regions"
    water, protected_rows = {}, []
    for row in masks["objects"].get(layer, {}).get("geometries", []):
        props = row["properties"]
        water_type = props.get("water_type")
        marine = water_type in MARINE_WATER_TYPES
        renderable = (props.get("interactive") is not False or water_type == "ocean"
                      or props.get("render_as_base_geography") is True)
        if marine and renderable:
            water[props["id"]] = row
        else:
            protected_rows.append(row)
    protected_rows.extend(row for row in masks["objects"].get("scenario_atlantropa", {}).get("geometries", [])
                          if row["properties"].get("atl_render_layer") == "water")
    protected = [polygonal(decode_political(masks, row)[0]) for row in protected_rows
                 if row.get("type") in ("Polygon", "MultiPolygon")]
    protected_tree = STRtree(protected)
    decoded_hosts, decoded_water = {}, {}

    def host_geometry(fid):
        if fid not in decoded_hosts:
            decoded_hosts[fid] = polygonal(decode_political(political, rows[fid])[0])
        return decoded_hosts[fid]

    parts, records, skipped = [], [], []
    changed_water = set()
    precision_slivers = []
    for feature in rules:
        props = feature["properties"]
        review = props["scopes"].get(scope)
        if review is None:
            continue
        key, fid = props["source_island_key"], review["host_feature_id"]
        source = shape(feature["geometry"])
        if source.is_empty or not source.is_valid:
            raise ValueError(f"Invalid mask-only island physical source {key}")
        fid = recovered_host(scope, fid, rows, source, host_geometry)
        row = rows.get(fid)
        if row is None:
            skipped.append({"key": key, "id": fid, "reason": "missing_reviewed_selectable_host"})
            continue
        if registry and registry.get("owners") and fid not in registry["owners"]:
            skipped.append({"key": key, "id": fid, "reason": "host_opening_owner_missing"})
            continue
        row_props = row["properties"]
        if ((active is not None and fid not in active) or row_props.get("interactive") is False
                or row_props.get("scenario_helper_kind") == "shell_fallback" or "_FB_" in fid):
            skipped.append({"key": key, "id": fid, "reason": "host_no_longer_selectable"})
            continue
        dry = polygonal(source.intersection(host_geometry(fid)))
        if dry.is_empty:
            continue
        # Intersect on the same coordinate grid the mask publisher uses.
        # Tiny overlay artifacts here should not trigger repeat edits.
        if transform:
            dry = snap_to_grid(dry, transform)
        # The downstream mask editor clips every named water shape it meets.
        # Explicitly protect inland waters, estuaries and alternate scenario
        # waters even if the independent land and political sources overlap.
        banks = polygonal(sh.union_all([protected[int(j)] for part in polygons(dry)
                                        for j in protected_tree.query(part, predicate="intersects")]))
        if not banks.is_empty:
            dry = polygonal(dry.difference(banks))
        touched = []
        names = []
        for wid in review["water_ids"]:
            if wid not in water:
                continue
            if wid not in decoded_water:
                decoded_water[wid] = polygonal(decode_political(masks, water[wid])[0])
            wet = decoded_water[wid]
            for island_part in polygons(dry):
                if not island_part.intersects(wet):
                    continue
                overlap = polygonal(island_part.intersection(wet))
                if transform:
                    overlap = snap_to_grid(overlap, transform)
                if not banks.is_empty:
                    overlap = polygonal(overlap.difference(banks))
                if resolvable_on_mask_grid(overlap, transform):
                    touched.append(overlap)
                    names.append(wid)
                elif overlap.area > TOLERANCE:
                    precision_slivers.append(overlap)
        if not touched:
            continue
        footprint = polygonal(sh.union_all(touched))
        parts.append(footprint)
        changed_water.update(names)
        records.append({"key": key, "id": fid, "water_ids": sorted(set(names)),
                        "masked_land_km2": area_km2(footprint), "anchor": list(footprint.representative_point().coords[0])})
    footprint = polygonal(sh.union_all(parts))
    return footprint, {"scope": scope, "mask_only_footprint": mapping(footprint),
                       "changed_water_ids": sorted(changed_water), "reviewed": records, "skipped": skipped,
                       "ignored_grid_edge_residual_km2": area_km2(polygonal(sh.union_all(precision_slivers)))}


def apply_mask_only_island_masks(topology, scope, registry=None, *, political_topology=None,
                                 selectable_ids=None, external_water=None, rules=None):
    """Apply live intersections and settle any mask-grid topology in one call.

    A quantized primary marine polygon can reconnect a narrow water component
    during its first grid snap. Re-read its actual remaining intersection and
    clip again before returning. The caller gets a stable result and the
    individual mask compilation reports, without any political edits.
    """
    if scope == "primary" and political_topology is None:
        raise ValueError("Primary mask-only repair requires the active fine political topology")
    political = topology if political_topology is None else political_topology
    active = None if selectable_ids is None else set(selectable_ids)
    inventory = load_partial_island_mask_rules() if rules is None else rules
    current, water = topology, external_water
    footprints, passes = [], []
    changed_water = set()
    # Only quantized topology needs a possible closure pass. Three iterations
    # allow precision-induced components to settle without an unbounded loop.
    for attempt in range(4):
        footprint, audit = mask_only_island_footprint(
            current, scope, registry, political_topology=political,
            selectable_ids=active, rules=inventory,
        )
        if footprint.is_empty:
            combined = polygonal(sh.union_all(footprints))
            return current, water, {"scope": scope, "mask_only_footprint": mapping(combined),
                                    "changed_water_ids": sorted(changed_water), "passes": passes,
                                    "remaining": audit, "converged": True}
        if attempt == 3:
            raise ValueError(f"Mask-only marine overlap persisted in {scope} after three passes")
        current, water, compiled = reconcile_island_masks(current, footprint, external_water=water)
        changed_water.update(audit["changed_water_ids"])
        footprints.append(footprint)
        passes.append({"review": audit, "mask": compiled})
