"""Reviewed northern urban footprints shared between multiple source vintages.

Masks select land, they are never pasted on the map. A donor retains every
piece outside the mask. Other towns, other banks, coastlines, water and
foreign territory are excluded. Retain thin gaps and holes in the original
coverage, even when the source city and its region originally overlapped.
"""
from __future__ import annotations

import shapely as sh

from tools.fill_political_coverage_gaps import AREA_TOLERANCE, area_km2


def expand_city(city, donor, mask):
    """Exchange land with one rural neighbor, preserving the old city."""
    contact = donor.intersection(mask)
    # Avoid unrelated islands on the far side of an estuary or river.
    adjacent = [
        part for part in sh.get_parts(contact)
        if part.geom_type == "Polygon" and part.intersection(city).length > 1e-8
    ]
    if not adjacent:
        return city, donor
    expanded = sh.union_all([city, *adjacent])
    # Discard detached parts of the proposal, never pre-existing islands.
    if expanded.geom_type == "MultiPolygon":
        expanded = sh.union_all([
            part for part in expanded.geoms if part.intersection(city).area > 0
        ])
    if expanded.difference(city).area < AREA_TOLERANCE:
        return city, donor
    # Cut both sides against the same original line. Subtracting an already
    # clipped face a second time can leave hairline spikes along a diagonal.
    untouched = [part for part in sh.get_parts(contact)
                 if part.geom_type == "Polygon" and part not in adjacent]
    remainder = sh.union_all([donor.difference(mask.union(city)), *untouched])
    if sh.get_num_geometries(remainder) > sh.get_num_geometries(donor):
        # At the corner of a fjord a cut can leave a tiny peninsula orphaned.
        # Only absorb fragments that shared a real edge with the new city.
        peninsulas = [
            p for p in sh.get_parts(remainder)
            if p.intersects(mask) and p.boundary.intersection(expanded.boundary).length > 1e-7
            and area_km2(p) < 8
        ]
        if peninsulas:
            expanded = sh.union_all([expanded, *peninsulas])
            remainder = sh.union_all([p for p in sh.get_parts(remainder) if p not in peninsulas])
    if remainder.area < donor.area * .83:
        raise ValueError("Expansion would occupy too much of the neighboring district")
    return expanded, remainder


def partition_estuary(original, masks):
    """Replace overlapping municipal outlines by a continuous, shared edge."""
    footprint = sh.union_all(original)
    land = footprint
    towns = []
    for mask in masks:
        section = land.intersection(sh.Polygon(mask))
        main = max((p for p in sh.get_parts(section) if p.geom_type == "Polygon"), key=lambda q: q.area)
        towns.append(main)
        land = land.difference(main)
    for part in sh.get_parts(land):
        if part.area >= .003:
            continue
        contact = [town.intersection(part).length for town in towns]
        if max(contact) > 0:
            i = contact.index(max(contact))
            towns[i] = towns[i].union(part)
    return [*towns, footprint.difference(sh.union_all(towns))]


def apply_northern_cities(canvas, rules, scope, *, owners=None, controllers=None, cores=None):
    def check_group(keys):
        for registry in (owners, controllers, cores):
            if registry and any(registry[key] != registry[keys[0]] for key in keys):
                raise ValueError(f"Political boundary at {scope}/{keys}")

    for entry in rules["estuaries"]:
        if scope not in entry["maps"]:
            continue
        keys = [*entry["towns"], entry["donor"]]
        check_group(keys)
        outlines = [rules["estuary_outlines"][name] for name in entry["towns"].values()]
        result = partition_estuary([canvas.shape(key) for key in keys], outlines)
        canvas.replace(keys, result)

    for rule in rules["cities"]:
        city = rule["city"]
        mask = sh.Polygon(rule["outline"])
        for record in rule["sources"]:
            if scope not in record["maps"]:
                continue
            if record.get("joint"):
                keys = [city, *record["donors"]]
                check_group(keys)
                canvas.replace(keys, expand_between_districts(
                    canvas.shape(city), [canvas.shape(k) for k in keys[1:]], mask,
                ))
                continue
            for donor in record["donors"]:
                check_group((city, donor))
                try:
                    updated = expand_city(canvas.shape(city), canvas.shape(donor), mask)
                    canvas.replace((city, donor), updated)
                except (ValueError, KeyError, sh.errors.GEOSException) as exc:
                    raise ValueError(f"{scope} / {city} from {donor}: {exc}") from exc


def expand_between_districts(city, donors, mask):
    """Open a town at the junction of two or more old district outlines."""
    band = city.union(mask)
    land = sh.union_all([city, *donors])
    result = land.intersection(band)
    if result.geom_type == "MultiPolygon":
        result = sh.union_all([part for part in result.geoms if part.intersection(city).area > 0])
    remaining = [d.difference(band) for d in donors]
    if any(new.area < old.area * .83 for new, old in zip(remaining, donors)):
        raise ValueError("Junction would use too much of the district")
    return [result, *remaining]
