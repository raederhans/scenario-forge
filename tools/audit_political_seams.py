"""Measure enclosed gaps in published political coverage.

Run python tools/audit_political_seams.py to scan the scenario index and both
base topologies. Use --scenario modern_world --country RU --country US to
filter. Add --topology modern_world=.runtime/tmp/runtime_topology.topo.json
and --output .runtime/tmp/seams-after.json to check a staged replacement.
The resulting candidates are for review. The tool only writes its report.
"""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from shapely import STRtree, maximum_inscribed_circle, segmentize, union_all
from shapely.affinity import scale
from shapely.geometry import LineString, Polygon, box, shape

from map_builder.io.writers import write_json_atomic
from map_builder.json_source import read_json_source, resolve_json_source_path
from map_builder.regional_geometry import _absolute_topology
from tools.absorb_shell_fragments import geographic_country
from tools.apply_political_feature_merges import BASE_TOPOLOGIES, feature_id
from tools.fill_political_coverage_gaps import (
    AREA_TOLERANCE, DATA, GEOD, boundary_length, decode_political,
    effective_water, physical_land, polygonal, polygons,
)

DEFAULT_OUTPUT = ROOT / ".runtime/reports/generated/political-seams.json"
CONTACT_TOLERANCE_DEGREES = 1e-7
MIN_CONTACT_METRES = 0.05
MIN_GAP_AREA_KM2 = 0.0001
MIN_DRY_LAND_FRACTION = 0.99
MIN_BOUNDARY_CONTACT_FRACTION = 0.99
MAX_WATER_FRACTION_FOR_CANDIDATE = 0.001
MAX_CANDIDATE_WIDTH_M = 1000
MIN_CORRIDOR_ASPECT_RATIO = 4


def absolute(topology):
    return _absolute_topology(topology) if "transform" in topology else topology


def geographic_area(geometry):
    # Densify before geodesic measurement. Otherwise nearly parallel straight
    # lines of longitude/latitude can bow differently across a long corridor.
    # GEOS can re-polygonize a densified polygon and drop a thin face when
    # almost collinear edges round across each other. Integrate each ring as
    # linework so inserting points cannot discard a piece of the surface.
    def ring_area(ring):
        line = segmentize(LineString(ring.coords), 0.05)
        return abs(GEOD.polygon_area_perimeter(*line.xy)[0])

    return sum(ring_area(p.exterior) - sum(ring_area(r) for r in p.interiors)
               for p in polygons(geometry)) / 1e6


def overlap(geometry, surfaces, tree):
    parts = [geometry.intersection(surfaces[i]) for i in tree.query(geometry, predicate="intersects")]
    return union_all(parts)


def enclosed_gaps(geometries):
    occupied = union_all(geometries)
    parts = list(polygons(occupied))
    tree = STRtree(parts)
    for i, part in enumerate(parts):
        for ring in part.interiors:
            enclosure = Polygon(ring)
            if enclosure.area <= AREA_TOLERANCE:
                continue
            # Islands inside a hole contribute land. Exclude their full shells
            # here so holes within those islands are visited exactly once.
            islands = [Polygon(parts[j].exterior)
                       for j in tree.query(enclosure, predicate="intersects") if j != i]
            remaining = enclosure.difference(union_all(islands)) if islands else enclosure
            yield from (gap for gap in polygons(remaining) if gap.area > AREA_TOLERANCE)


def corridor_dimensions(gap, point):
    lon, lat = point.coords[0]
    other_lat = lat - 0.01 if lat >= 0 else lat + 0.01
    metres_lon = GEOD.inv(lon - 0.005, lat, lon + 0.005, lat)[2] * 100
    metres_lat = GEOD.inv(lon, lat, lon, other_lat)[2] * 100
    local = scale(gap, metres_lon, metres_lat, origin=(lon, lat))
    width = 2 * maximum_inscribed_circle(local, tolerance=0.5).length
    return width, local.length / (2 * width) if width > 0 else None


def adjoining_parcels(gap, features, tree):
    boundary = gap.boundary
    window = box(*gap.bounds).buffer(CONTACT_TOLERANCE_DEGREES * 2)
    contacts, supported = [], []
    for i in tree.query(window):
        geometry, identity = features[i]
        # GEOS overlay can shift an intersection by roundoff. Buffered local
        # contacts also recover unmatched vertices on long shared edges.
        edge = geometry.boundary.intersection(window)
        line = boundary.intersection(edge.buffer(CONTACT_TOLERANCE_DEGREES))
        length = boundary_length(line)
        if length >= MIN_CONTACT_METRES:
            contacts.append({**identity, "boundary_contact_m": length})
            supported.append(line)
    ratio = boundary_length(union_all(supported)) / boundary_length(boundary)
    return sorted(contacts, key=lambda row: (-row["boundary_contact_m"], row["feature_id"])), min(ratio, 1.0)


def audit_topology(topology, *, land, water, owners=None, controllers=None, cores=None, countries=()):
    """Scan the canonical polygon union using the supplied masks and assignments."""
    topology = absolute(topology)
    rows = topology["objects"]["political"]["geometries"]
    owners = owners or {}
    controllers = controllers or {}
    cores = cores or {}
    features, invalid_ids, empty_ids = [], [], []
    skipped_rings = 0
    for row in rows:
        fid = feature_id(row)
        geometry, dropped = decode_political(topology, row)
        skipped_rings += dropped
        invalid = not geometry.is_valid
        if invalid:
            invalid_ids.append(fid)
            geometry = polygonal(geometry)
        if geometry.is_empty:
            empty_ids.append(fid)
            continue
        features.append((geometry, {
            "feature_id": fid,
            "country": geographic_country(row) or None,
            "owner": owners.get(fid),
            "controller": controllers.get(fid, owners.get(fid)),
            "cores": sorted(set(cores.get(fid, ()))),
            "invalid_source": invalid,
        }))
    geometries = [geometry for geometry, _ in features]
    feature_tree, land_tree, water_tree = map(STRtree, (geometries, land, water))
    gaps = []
    scanned_gap_count = 0
    for gap in enclosed_gaps(geometries):
        area = geographic_area(gap)
        if area < MIN_GAP_AREA_KM2:
            continue
        scanned_gap_count += 1
        contacts, supported = adjoining_parcels(gap, features, feature_tree)
        if countries and not countries.intersection(contact["country"] for contact in contacts):
            continue
        wet = overlap(gap, water, water_tree)
        dry = gap.difference(wet)
        dry_area = geographic_area(dry)
        dry_land = overlap(dry, land, land_tree)
        dry_land_area = geographic_area(dry_land)
        wet_fraction = min(1.0, geographic_area(wet) / area)
        land_fraction = min(1.0, dry_land_area / dry_area) if dry_area else 0.0
        point = gap.representative_point()
        width, aspect = corridor_dimensions(gap, point)
        identities = {(c["country"], c["owner"], c["controller"], tuple(c["cores"])) for c in contacts}
        if len(identities) > 1:
            jurisdiction = "mixed"
        elif (len(identities) == 1 and supported >= MIN_BOUNDARY_CONTACT_FRACTION
              and contacts[0]["country"] and (not owners or contacts[0]["owner"])):
            jurisdiction = "same"
        else:
            jurisdiction = "unresolved"

        if dry_area < MIN_GAP_AREA_KM2:
            status = "water"
        elif wet_fraction > MAX_WATER_FRACTION_FOR_CANDIDATE:
            status = "mixed_land_water"
        elif land_fraction < MIN_DRY_LAND_FRACTION:
            status = "insufficient_land_evidence"
        elif jurisdiction != "same":
            status = "mixed_jurisdiction" if jurisdiction == "mixed" else "unresolved_boundary"
        elif any(c["invalid_source"] for c in contacts):
            status = "invalid_neighbor"
        elif 0 < width <= MAX_CANDIDATE_WIDTH_M and aspect is not None and aspect >= MIN_CORRIDOR_ASPECT_RATIO:
            status = "narrow_dry_candidate"
        else:
            status = "other_dry_gap"
        gaps.append({
            "status": status, "jurisdiction": jurisdiction,
            "point": list(point.coords[0]), "bounds": list(gap.bounds),
            "area_km2": area, "dry_land_km2": dry_land_area,
            "water_fraction": wet_fraction, "dry_land_fraction": land_fraction,
            "maximum_width_m": width, "aspect_ratio": aspect,
            "boundary_contact_fraction": supported, "contacts": contacts,
        })

    gaps.sort(key=lambda gap: (-gap["area_km2"], gap["point"]))
    return {
        "feature_count": len(rows), "invalid_feature_ids": sorted(invalid_ids),
        "empty_feature_ids": sorted(empty_ids), "skipped_degenerate_rings": skipped_rings,
        "scanned_gap_count": scanned_gap_count, "reported_gap_count": len(gaps),
        "counts": dict(sorted(Counter(gap["status"] for gap in gaps).items())),
        "gaps": gaps,
    }


def display_path(path):
    path = path.resolve()
    return (path.relative_to(ROOT) if path.is_relative_to(ROOT) else path).as_posix()


def read_assignments(manifest_location, manifest, field):
    url = manifest.get(f"{field}_url")
    path = ROOT / url if url else manifest_location.parent / f"{field}.by_feature.json"
    if not url and not path.is_file():
        return {}
    return read_json_source(path)[field]


def load_shared_inputs():
    return (
        physical_land(absolute(read_json_source(DATA / "europe_topology.json")), False),
        read_json_source(DATA / "global_lakes.geojson"),
        read_json_source(DATA / "water_regions.geojson")["features"],
    )


def load_source_inputs(name, manifest_location, replacement_path, shared_inputs):
    """Return the absolute topology, applicable masks and identity sidecars."""
    fallback_land, lakes, base_water = shared_inputs
    manifest = read_json_source(manifest_location) if manifest_location else {}
    basename = ROOT / manifest["runtime_topology_url"] if manifest_location else DATA / name
    path = resolve_json_source_path(replacement_path or basename)
    topology = absolute(read_json_source(path))
    scenario_id = name if manifest_location else ""
    land = physical_land(topology, bool(scenario_id))
    water = effective_water(topology, lakes, scenario_id, manifest, base_water)
    sources = ["data/global_lakes.geojson"]
    mode = manifest.get("water_regions_mode", "").strip().lower()
    exclusive = mode == "exclusive" if mode else manifest.get("presentation_features", {}).get("atlantropa_relief") is True
    if not exclusive:
        sources.append("data/water_regions.geojson")
    scenario_water = topology["objects"].get("scenario_water", {}).get("geometries")
    if scenario_water or "scenario_atlantropa" in topology["objects"]:
        sources.append(display_path(path))
    if (sidecar := manifest.get("water_regions_url")) and not scenario_water:
        # Also account for external overlays such as the RCW inland sea.
        sources.append(sidecar)
        water.extend(shape(f["geometry"]) for f in read_json_source(ROOT / sidecar)["features"])
    water = [part for g in water for part in polygons(g if g.is_valid else polygonal(g))]
    assignments = {
        field: read_assignments(manifest_location, manifest, field)
        for field in ("owners", "controllers", "cores")
    } if manifest_location else {}
    return path, topology, land or fallback_land, water, assignments, sources


def audit_source(name, manifest_location, replacement_path, shared_inputs, countries):
    path, topology, land, water, assignments, sources = load_source_inputs(
        name, manifest_location, replacement_path, shared_inputs,
    )
    return {
        "topology": display_path(path),
        "land_mask": "data/europe_topology.json" if land is shared_inputs[0] else display_path(path),
        "water_sources": sources,
        **audit_topology(topology, land=land, water=water, countries=countries, **assignments),
    }


def main():
    scenarios = {entry["scenario_id"]: ROOT / entry["manifest_url"]
                 for entry in read_json_source(DATA / "scenarios/index.json")["scenarios"]}
    sources = {**scenarios, **dict.fromkeys(BASE_TOPOLOGIES)}
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--scenario", action="append", choices=scenarios)
    parser.add_argument("--base", action="append", choices=BASE_TOPOLOGIES)
    parser.add_argument("--country", action="append", default=[], help="Geographic country code. Repeat to include more countries.")
    parser.add_argument("--topology", action="append", default=[], metavar="NAME=PATH", help="Read a staged topology with the named source's masks and sidecars.")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="Report path within .runtime.")
    args = parser.parse_args()
    overrides = {}
    for override in args.topology:
        name, separator, path = override.partition("=")
        if not separator or name not in sources or not path or name in overrides:
            parser.error(f"Expected a unique known source and path for --topology, got {override!r}")
        overrides[name] = Path(path)
    output = args.output.resolve()
    if not output.is_relative_to((ROOT / ".runtime").resolve()):
        parser.error("--output must be under .runtime")
    if any(resolve_json_source_path(path).resolve() == output for path in overrides.values()):
        parser.error("--output must differ from each input topology")
    countries = {code.strip().upper() for code in args.country}
    if "" in countries:
        parser.error("--country requires a nonempty country code")
    targets = list(dict.fromkeys([*(args.scenario or []), *(args.base or []), *overrides])) or list(sources)
    shared_inputs = load_shared_inputs()
    report = {
        "schema_version": 1,
        "country_filter": sorted(countries),
        "thresholds": {
            "min_gap_area_km2": MIN_GAP_AREA_KM2,
            "min_dry_land_fraction": MIN_DRY_LAND_FRACTION,
            "min_boundary_contact_fraction": MIN_BOUNDARY_CONTACT_FRACTION,
            "max_candidate_water_fraction": MAX_WATER_FRACTION_FOR_CANDIDATE,
            "max_candidate_width_m": MAX_CANDIDATE_WIDTH_M,
            "min_corridor_aspect_ratio": MIN_CORRIDOR_ASPECT_RATIO,
            "boundary_contact_tolerance_degrees": CONTACT_TOLERANCE_DEGREES,
            "min_boundary_contact_m": MIN_CONTACT_METRES,
        },
        "coordinates": "WGS84 degrees in longitude, latitude order.",
        "area_method": "WGS84 geodesic area after subdividing straight longitude/latitude edges to at most 0.05 degrees.",
        "width_method": "Local metric maximum inscribed circle diameter. Aspect is half the perimeter divided by the diameter.",
        "topologies": {},
    }
    for name in targets:
        entry = audit_source(name, sources[name], overrides.get(name), shared_inputs, countries)
        report["topologies"][name] = entry
        print(name, entry["reported_gap_count"], entry["counts"], flush=True)
    write_json_atomic(output, report, allow_nan=False, trailing_newline=True)
    print(output)


if __name__ == "__main__":
    main()
