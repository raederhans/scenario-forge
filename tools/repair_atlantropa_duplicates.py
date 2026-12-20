"""Remove reviewed overlaps between TNO's existing land and selectable Atlantropa overlays.

Keep historical administrative parcels, owners, cores, and strategic membership.
Only the overlay's footprint over already represented land is subtracted.
"""
from __future__ import annotations

from copy import deepcopy

from map_builder.regional_geometry import _decode_geometry
from tools.fill_political_coverage_gaps import area_km2, polygons
from tools.recover_shell_islands import replace_row_parts
from tools.restore_parcel_islands import polygonal

# The geodesic area bounds distinguish the reviewed intersections from a
# changed coastline. None of these administrative parcels is fully covered.
RULES = (
    ("ES533", "ATLISL_west_med_balearics", "IBR", "land", (650, 750)),
    ("EL642", "ATLISL_aegean_GRE_5", "GRE", "land", (170, 220)),
    ("HR031__SPLIT_CHERSO", "ATLSHL_adriatica_6", "ITA", "shoal", (20, 45)),
)
TOLERANCE = 1e-10


def _geometry(topology, row):
    return polygonal(_decode_geometry(topology, row))


def repair_atlantropa_duplicates(topology, scope, registry=None, *, rules=RULES):
    """Return repaired topology and diagnostics; the caller owns publication.

    The existing political layer is deliberately untouched so toggling the
    optional Atlantropa presentation off never loses original island land.
    """
    report = {"scope": scope, "changed_ids": [], "repairs": []}
    if scope != "tno_1962":
        return topology, report
    if topology.get("transform"):
        raise ValueError("Atlantropa duplicate repair requires absolute topology coordinates")
    political = {row["properties"]["id"]: row for row in topology["objects"]["political"]["geometries"]}
    overlays = {row["properties"]["id"]: row for row in topology["objects"]["scenario_atlantropa"]["geometries"]}
    planned = []
    for base_id, overlay_id, owner, layer, area_range in rules:
        if base_id not in political or overlay_id not in overlays:
            raise ValueError(f"Missing reviewed Atlantropa pair: {base_id}, {overlay_id}")
        base_row, overlay_row = political[base_id], overlays[overlay_id]
        props = overlay_row["properties"]
        if props.get("atl_render_layer") != layer or props.get("atl_interactive") is not True:
            raise ValueError(f"Review changed Atlantropa overlay role: {overlay_id}")
        if base_row["properties"].get("interactive") is False or props.get("interactive") is False:
            raise ValueError(f"Review changed selectable coverage: {base_id}, {overlay_id}")
        if registry is not None:
            owners = registry.get("owners", {})
            if owners.get(base_id) != owner or owners.get(overlay_id) != owner or props.get("owner_tag") != owner:
                raise ValueError(f"Review changed opening owner: {base_id}, {overlay_id}")
        base = _geometry(topology, base_row)
        overlay = _geometry(topology, overlay_row)
        overlap = polygonal(base.intersection(overlay))
        if overlap.area <= TOLERANCE:
            continue
        overlap_area = area_km2(overlap)
        if not area_range[0] <= overlap_area <= area_range[1]:
            raise ValueError(f"Review changed overlap for {overlay_id}: {overlap_area:.4f} km²")
        revised = polygonal(overlay.difference(base))
        if revised.is_empty or area_km2(revised) < 1:
            raise ValueError(f"Cannot retire or trivialize Atlantropa parcel {overlay_id}")
        original_parts = list(polygons(overlay))
        new_parts = list(polygons(revised))
        if len(new_parts) > len(original_parts):
            raise ValueError(f"Review newly fragmented Atlantropa parcel {overlay_id}")
        if not revised.is_valid or revised.intersection(base).area > TOLERANCE:
            raise ValueError(f"Overlapping or invalid Atlantropa remainder {overlay_id}")
        if overlay.union(base).symmetric_difference(revised.union(base)).area > TOLERANCE:
            raise ValueError(f"Repair changes the combined land footprint: {overlay_id}")
        planned.append((base_id, overlay_id, owner, layer, base, overlay, revised, overlap_area))

    if not planned:
        return topology, report
    result = deepcopy(topology)
    result_overlays = {row["properties"]["id"]: row
                       for row in result["objects"]["scenario_atlantropa"]["geometries"]}
    for base_id, overlay_id, owner, layer, base, overlay, revised, overlap_area in planned:
        row = result_overlays[overlay_id]
        # The existing helper preserves untouched component arc references,
        # including the Mallorca/Ibiza components of the three-island donor.
        if not replace_row_parts(result, row, base):
            raise ValueError(f"Atlantropa overlay unexpectedly disappeared: {overlay_id}")
        decoded = _geometry(result, row)
        if not decoded.is_valid or decoded.symmetric_difference(revised).area > TOLERANCE:
            raise ValueError(f"Encoding changed clipped Atlantropa footprint: {overlay_id}")
        if decoded.intersection(base).area > TOLERANCE:
            raise ValueError(f"Encoding reintroduced Atlantropa overlap: {overlay_id}")
        report["changed_ids"].append(overlay_id)
        report["repairs"].append({
            "base_id": base_id, "overlay_id": overlay_id, "owner": owner, "overlay_layer": layer,
            "overlap_removed_km2": overlap_area, "base_area_km2": area_km2(base),
            "overlay_before_km2": area_km2(overlay), "overlay_after_km2": area_km2(decoded),
            "overlay_components_before": len(list(polygons(overlay))),
            "overlay_components_after": len(list(polygons(decoded))),
        })
    return result, report
