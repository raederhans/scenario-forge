"""Restore reviewed, physically corroborated land from non-editable fallback coverage."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path

import shapely as sh
from shapely.geometry import GeometryCollection, mapping, shape

from map_builder.regional_geometry import _encode_exact_coverage, _offset_arcs, _decode_geometry
from tools.fill_political_coverage_gaps import area_km2, boundary_length, decode_political, polygons
from tools.recover_shell_islands import arc_parts, remap_rows, replace_row_parts, rights_for
from tools.restore_parcel_islands import polygonal

ROOT = Path(__file__).resolve().parents[1]
RULE_PATH = ROOT / "data/scenario-rules/fallback_parcels.chukotka.geojson"


def load_fallback_rules(path=RULE_PATH):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def eligible(row):
    props = row["properties"]
    fid = props["id"]
    return not (props.get("scenario_helper_kind") == "shell_fallback"
                or fid.startswith("RU_ARCTIC_FB_") or "_SHELL_FB_" in fid
                or "shell fallback" in str(props.get("name", "")).lower()
                or props.get("interactive") is False
                or props.get("render_as_base_geography") is True)


def partition_missing_land(missing, municipalities, physical_land):
    """Partition only evidenced missing land; leave ambiguous coast and islands in the shell."""
    assigned = {}
    for fid, source in municipalities.items():
        piece = polygonal(missing.intersection(source))
        occupied = polygonal(sh.union_all(list(assigned.values())))
        if area_km2(piece.intersection(occupied)) > .1:
            raise ValueError(f"Overlapping independent administrative sources at {fid}")
        assigned[fid] = polygonal(piece.difference(occupied))
    covered = polygonal(sh.union_all(list(assigned.values())))
    residual = polygonal(missing.difference(covered).intersection(physical_land))
    # Both land sources support these coast fragments. Assign only fragments
    # attached to one unambiguous administrative seam, never isolated islands.
    for part in polygons(residual):
        contacts = [(boundary_length(part.boundary.intersection(geo.boundary)), fid)
                    for fid, geo in assigned.items() if not geo.is_empty]
        contacts = sorted(((value, fid) for value, fid in contacts if value > 1), reverse=True)
        if len(contacts) == 1 or (contacts and contacts[0][0] > 50 * sum(n for n, _ in contacts[1:])):
            fid = contacts[0][1]
            assigned[fid] = polygonal(assigned[fid].union(part))
    return {fid: geo for fid, geo in assigned.items() if not geo.is_empty}


def _encode_group(topology, geometries):
    if not geometries:
        return {}
    encoded = _encode_exact_coverage(list(geometries), list(geometries.values()))
    offset = len(topology["arcs"])
    topology["arcs"].extend(encoded["arcs"])
    return {row["properties"]["id"]: _offset_arcs(arc_parts(row), offset)
            for row in encoded["objects"]["political"]["geometries"]}


def _set_parts(row, refs):
    row["type"] = "Polygon" if len(refs) == 1 else "MultiPolygon"
    row["arcs"] = refs[0] if len(refs) == 1 else refs


def recover_fallback_coverage(topology, scope, registry=None, *, rules=None, water_geometries=()):
    """Return a new topology and migration report. Never write scenario data."""
    rules = load_fallback_rules() if rules is None else rules
    cfg = rules["scopes"].get(scope)
    report = {"scope": scope, "changed_ids": [], "redirects": {}, "splits": {}, "new_features": {},
              "recovered": [], "added_physical_land": mapping(GeometryCollection()),
              "selectable_footprint": mapping(GeometryCollection())}
    if cfg is None:
        return topology, report
    if topology.get("transform"):
        raise ValueError("Fallback repair requires decoded absolute topology")
    political = topology["objects"]["political"]
    original_rows = {row["properties"]["id"]: row for row in political["geometries"]}
    mother_id = cfg["mother_id"]
    source_rows = {row["properties"]["id"]: row for row in rules["features"]
                   if row["properties"]["role"] == "municipality"}

    def all_recipients_present():
        from tools.refine_world_parcels import component_lineage
        # Iultinsky's date-line mainland and Wrangel are now separate leaves.
        lineage = component_lineage(scope)
        return all(fid in original_rows or (
            lineage.get(fid) and all(child in original_rows for child in lineage[fid])
        ) for fid in source_rows)

    if mother_id not in original_rows:
        if all_recipients_present():
            return topology, report
        raise ValueError(f"{scope}: missing reviewed fallback mother {mother_id}")
    mother_row = original_rows[mother_id]
    if eligible(mother_row):
        raise ValueError(f"{scope}: mother is already interactive")
    mother = polygonal(decode_political(topology, mother_row)[0])
    if not cfg["expected_mother_area_km2"][0] <= area_km2(mother) <= cfg["expected_mother_area_km2"][1]:
        # A successful retry leaves just the small unverified coastal remainder.
        if all_recipients_present() and area_km2(mother) < cfg["expected_mother_area_km2"][0] * .02:
            return topology, report
        raise ValueError(f"{scope}: fallback mother footprint differs from reviewed source")

    source = {fid: polygonal(shape(row["geometry"])) for fid, row in source_rows.items()}
    physical = polygonal(sh.union_all([shape(row["geometry"]) for row in rules["features"]
                                      if row["properties"]["role"] == "physical_land"]))
    expected = cfg["expected_rights"]
    donors = [fid for fid in cfg["donor_ids"] if fid in original_rows]
    for fid in {*donors, *(source.keys() & original_rows.keys())}:
        if registry is not None and rights_for(registry, fid) != expected:
            raise ValueError(f"{scope}: reviewed political rights changed for {fid}")
    if any(eligible(original_rows[fid]) for fid in donors):
        raise ValueError(f"{scope}: reviewed donor is now editable")

    blockers = []
    existing = {}
    for fid, row in original_rows.items():
        if not eligible(row):
            continue
        geometry = polygonal(decode_political(topology, row)[0])
        if fid in source:
            existing[fid] = geometry
        if geometry.intersects(mother):
            blockers.append(geometry.intersection(mother))
    # Scenario water layers and explicitly supplied reviewed physical water masks.
    for row in topology["objects"].get("scenario_water", {}).get("geometries", []):
        if row.get("type") in {"Polygon", "MultiPolygon"}:
            geometry = polygonal(_decode_geometry(topology, row))
            if geometry.intersects(mother):
                blockers.append(geometry.intersection(mother))
    blockers.extend(geometry.intersection(mother) for geometry in water_geometries if geometry.intersects(mother))
    missing = polygonal(mother.difference(sh.union_all(blockers)))
    additions = partition_missing_land(missing, source, physical)
    if set(additions) != set(source):
        raise ValueError(f"{scope}: missing confirmed recipient geometry")
    footprint = polygonal(sh.union_all(list(additions.values())))
    if footprint.difference(missing).area > 1e-9:
        raise ValueError(f"{scope}: recovery exceeds reviewed missing land")
    remainder = polygonal(mother.difference(footprint))
    if area_km2(remainder) > area_km2(mother) * .02:
        raise ValueError(f"{scope}: unexplained fallback remainder exceeds 2%")

    result = deepcopy(topology)
    rows = {row["properties"]["id"]: row for row in result["objects"]["political"]["geometries"]}
    changed, removed, added = set(), {}, []
    faces = {**additions, **({mother_id: remainder} if not remainder.is_empty else {})}
    encoded = _encode_group(result, faces)
    if remainder.is_empty:
        removed[mother_id] = None
    else:
        _set_parts(rows[mother_id], encoded[mother_id])
        changed.add(mother_id)

    for fid, geometry in additions.items():
        props = source_rows[fid]["properties"]
        if fid in rows:
            row = rows[fid]
            # Opposite date-line hemispheres remain distinct planar parts. Do
            # not redraw the existing western municipality or its shared arcs.
            old = existing[fid]
            if old.intersection(geometry).area > 1e-9 or old.boundary.intersection(geometry.boundary).length > 1e-9:
                raise ValueError(f"{scope}: reviewed recipient is not a separate planar component: {fid}")
            _set_parts(row, arc_parts(row) + encoded[fid])
        else:
            row = {"properties": {**props, "cntr_code": mother_row["properties"].get("cntr_code", "RU"),
                                  "__source": "detail", "interactive": True, "detail_tier": "source_recovery"}}
            for key in ("role", "source_id"):
                row["properties"].pop(key, None)
            row["properties"]["name_en"] = props["name"]
            if scope == "blank_base":
                row["properties"].pop("cntr_code", None)
            _set_parts(row, encoded[fid])
            rows[fid] = row
            added.append(row)
            report["new_features"][fid] = {
                "rights_source_id": mother_id, "expected_rights": expected,
                "source_geo_iso2": props["source_geo_iso2"], "name": props["name"], "name_zh": props["name_zh"],
                "source_parent_group": cfg.get("source_parent_group"),
                "strategic_bucket": cfg.get("source_strategic_by_feature", {}).get(fid),
            }
        decoded = polygonal(decode_political(result, row)[0])
        expected_shape = polygonal(existing.get(fid, GeometryCollection()).union(geometry))
        if decoded.symmetric_difference(expected_shape).area > 1e-9:
            raise ValueError(f"{scope}: encoding changed recipient {fid}")
        changed.add(fid)
        report["recovered"].append({"target_id": fid, "newly_selectable_km2": area_km2(geometry),
                                     "source_parent_group": cfg.get("source_parent_group"),
                                     "strategic_bucket": cfg.get("source_strategic_by_feature", {}).get(fid)})

    retained_shells = {}
    duplicate_remnants = {}
    for fid in donors:
        if fid == mother_id:
            continue
        old = polygonal(decode_political(topology, original_rows[fid])[0])
        overlap = polygonal(old.intersection(footprint))
        residual = polygonal(old.difference(footprint))
        if residual.is_empty or residual.area <= 1e-12:
            targets = [target for target, geo in additions.items() if old.intersection(geo).area > 1e-12]
            if len(targets) == 1:
                removed[fid] = targets[0]
            elif targets:
                removed[fid] = None
                report["splits"][fid] = sorted(targets)
        else:
            # Exact duplicated remnants have no distinct footprint. Keep the
            # first reviewed same-rights shell without claiming uncertain coast.
            candidates = retained_shells.setdefault(tuple(residual.bounds), [])
            keeper = next((other for other, geo in candidates if geo.equals(residual)), None)
            if keeper:
                removed[fid] = keeper
                duplicate_remnants[fid] = keeper
                continue
            candidates.append((fid, residual))
            if not overlap.is_empty and overlap.area > 1e-12:
                if not replace_row_parts(result, rows[fid], footprint):
                    raise ValueError(f"{scope}: unexpectedly lost shell remnant {fid}")
                changed.add(fid)
    report["duplicate_remnants"] = duplicate_remnants
    if mother_id in removed:
        report["splits"][mother_id] = sorted(additions)
    remap_rows(result, removed, added, changed)
    report["removed_ids"] = sorted(removed)
    report["redirects"] = {fid: target for fid, target in removed.items() if target}
    report["changed_ids"] = sorted(changed - removed.keys())
    report["selectable_footprint"] = mapping(footprint)
    report["unresolved_mother_km2"] = area_km2(remainder)
    return result, report
