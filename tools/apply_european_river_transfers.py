"""Align additional European parcel boundaries to mapped rivers without moving cities."""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from shapely import STRtree
from shapely.geometry import Point
from shapely.ops import unary_union

from map_builder.json_source import read_json_source
from tools.absorb_shell_fragments import geographic_country
from tools.apply_hoi4_geometry_splits import entry_child_ids
from tools.apply_political_feature_merges import feature_id
from tools.apply_river_boundary_transfers import (
    SCENARIOS, load_rivers, scenario_groups, transfer_topology,
)
from tools.fill_political_coverage_gaps import area_km2, boundary_length

DATA = ROOT / "data"
RULE_NAME = "river_boundary_transfers_europe.json"
PREVIOUS_RULE_NAME = "river_boundary_transfers.json"
# This is a floating-point tolerance for intersections, not a river-width buffer.
RIVER_EPSILON = 1e-7


def point_rows(data_dir, directory):
    """Use scenario-adjusted city coordinates and all deployed starting anchors."""
    cities = {
        f["properties"]["id"]: dict(f["properties"], lon=f["geometry"]["coordinates"][0],
                                    lat=f["geometry"]["coordinates"][1])
        for f in read_json_source(data_dir / "world_cities.geojson")["features"]
    }
    capital_hints = []
    if directory is not None:
        payload = read_json_source(directory / "city_overrides.json")
        for key, row in payload["cities"].items():
            cities[key] = {**cities.get(key, {}), **row}
        capital_hints = list(payload.get("capital_city_hints", {}).values())
        for path in sorted((data_dir / "operational_presets/divisions").glob(f"{directory.name}*.json")):
            preset = read_json_source(path)
            for unit in preset["divisions"] + preset["headquarters"]:
                if unit.get("anchor"):
                    capital_hints.append(unit["anchor"])
    rows = list(cities.values()) + capital_hints
    return sorted({(row["lon"], row["lat"]) for row in rows
                   if not row.get("hidden") and isinstance(row.get("lon"), (int, float))
                   and isinstance(row.get("lat"), (int, float))})


def protected_ids(data_dir, scope, rows):
    rules = data_dir / "scenario-rules"
    prior = read_json_source(rules / PREVIOUS_RULE_NAME)
    excluded = set(prior.get("excluded_feature_ids", ()))
    for name in prior.get("excluded_split_rules", ()):
        for entry in read_json_source(rules / name)["entries"]:
            for parent in entry["feature_ids"]:
                excluded.add(parent)
                excluded.update(entry_child_ids(entry, parent))
    scopes = {scope} if scope not in ("base", "full") else {"base", "full"}
    # Recently reviewed urban/peripheral sectors and historical frontiers have
    # their own detailed source drawings. Preserve them and existing city cuts.
    for name in ("cartographic_sectors.json", "northern_sectors.json", "tno_1962.primorye.json"):
        entries = read_json_source(data_dir / "scenario-rules" / name)["entries"]
        for row in entries:
            if scopes.intersection(row["maps"]):
                excluded.add(row["parent"])
                excluded.update(row["parent"] + "__SPLIT_" + item["suffix"] for item in row["regions"])
    urban = read_json_source(data_dir / "scenario-rules/urban_boundaries.json")
    for row in urban["openings"]:
        if scopes.intersection(row["maps"]):
            excluded.update((row["city"], row["donor"]))
    for row in rows:
        p = row["properties"]
        key = feature_id(row)
        if (p.get("interactive") is False or p.get("render_as_base_geography") is True
                or p.get("detail_tier") in ("city_override", "scenario_runtime_shell")
                or "_CITY_" in key):
            excluded.add(key)
    return excluded


def river_border_km(a, b, river):
    return boundary_length(a.boundary.intersection(b.boundary).intersection(river)) / 1000


def compactness(shape):
    perimeter = boundary_length(shape.boundary) / 1000
    return area_km2(shape) / (perimeter * perimeter) if perimeter else 0


def make_assessor(points, countries, buckets, prior_lines, settings):
    city_points = [Point(x, y) for x, y in points]
    city_tree = STRtree(city_points)
    prior_tree = STRtree(prior_lines)

    def assess(source_id, receiver_id, source, receiver, face, water):
        if not countries.get(source_id) or countries.get(source_id) != countries.get(receiver_id):
            raise ValueError("geographic_country")
        if buckets is not None and (source_id not in buckets or buckets[source_id] != buckets.get(receiver_id)):
            raise ValueError("strategic_state")
        if not source.covers(face):
            raise ValueError("stale_face")
        new_source = source.difference(face)
        new_receiver = receiver.union(face)
        if any(g.is_empty or g.geom_type not in ("Polygon", "MultiPolygon") or not g.is_valid
               for g in (new_source, new_receiver)):
            raise ValueError("invalid_geometry")
        for i in city_tree.query(face, predicate="intersects"):
            if not new_source.covers(city_points[i]):
                raise ValueError("protected_point")
        if any(compactness(after) < compactness(before) * settings["min_compactness_ratio"]
               for before, after in ((source, new_source), (receiver, new_receiver))):
            raise ValueError("compactness")
        river = water.buffer(RIVER_EPSILON)
        gained = (river_border_km(new_source, new_receiver, river)
                  - river_border_km(source, receiver, river))
        if gained < settings["min_river_gain_km"]:
            raise ValueError("river_border_gain")
        nearby = prior_tree.query(face, predicate="dwithin", distance=RIVER_EPSILON)
        if len(nearby):
            protected = unary_union([prior_lines[i] for i in nearby]).buffer(RIVER_EPSILON)
            lost = (river_border_km(source, receiver, protected)
                    - river_border_km(new_source, new_receiver, protected))
            if lost > settings["max_prior_river_loss_km"]:
                raise ValueError("previous_river_alignment")
        return {"river_border_gain_km": gained}

    return assess


def apply_european_rivers(topology, directory=None, config=None, *, data_dir=DATA):
    """Mutate the supplied political topology only and return moves plus audit metrics.

    Pass a scenario directory for its ownership, grouping and city rules. A base map
    can be passed with directory=None and uses geographic country and shared hierarchy.
    The caller owns saving, city refresh and publication of the resulting data.
    """
    data_dir = Path(data_dir)
    directory = Path(directory) if directory is not None else None
    rules = data_dir / "scenario-rules"
    config = config or read_json_source(rules / RULE_NAME)
    previous = read_json_source(rules / PREVIOUS_RULE_NAME)
    settings = config["settings"]
    scope = directory.name if directory is not None else "base"
    rivers = load_rivers(data_dir / "europe_topology.json", config["rivers"])
    prior_lines = [line for _, line in load_rivers(data_dir / "europe_topology.json", previous["rivers"])]
    missing = {row["name"] for row in config["rivers"]} - {name for name, _ in rivers}
    if missing:
        raise ValueError("Missing river lines: " + ", ".join(sorted(missing)))

    assignments = {}
    buckets = None
    if directory is not None and scope != "blank_base":
        for field in ("owners", "controllers", "cores"):
            path = directory / f"{field}.by_feature.json"
            if path.exists():
                assignments[field] = read_json_source(path)[field]
        strategic = directory / "strategic_values.by_feature.json"
        if strategic.exists():
            buckets = read_json_source(strategic)["bucket_by_feature"]
    groups = (scenario_groups(directory) if directory is not None
              else [read_json_source(data_dir / "hierarchy.json")["groups"]])
    rows = topology["objects"]["political"]["geometries"]
    excluded = protected_ids(data_dir, scope, rows)
    countries = {feature_id(row): geographic_country(row) for row in rows}
    assessor = make_assessor(point_rows(data_dir, directory), countries, buckets, prior_lines, settings)
    transfers, report = transfer_topology(topology, rivers, **assignments, groups=groups,
                                          excluded=excluded, settings=settings, assess_transfer=assessor)
    if report["skipped"].get("unconverged_after_max_passes"):
        raise RuntimeError(f"{scope}: river transfers did not converge")
    by_river = defaultdict(lambda: {"transfer_count": 0, "km2": 0.0, "river_border_gain_km": 0.0})
    for move in transfers:
        row = by_river[move["river"]]
        row["transfer_count"] += 1
        row["km2"] += move["km2"]
        row["river_border_gain_km"] += move["river_border_gain_km"]
    report["scenario"] = scope
    report["river_border_gain_km"] = sum(move["river_border_gain_km"] for move in transfers)
    report["by_river"] = dict(sorted(by_river.items()))
    return transfers, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scenario", action="extend", nargs="+", choices=SCENARIOS)
    parser.add_argument("--config", type=Path, default=DATA / "scenario-rules" / RULE_NAME)
    parser.add_argument("--check-idempotence", action="store_true")
    args = parser.parse_args()
    config = read_json_source(args.config)
    out = ROOT / ".runtime/tmp/rivers"
    out.mkdir(parents=True, exist_ok=True)
    for scope in args.scenario or SCENARIOS:
        directory = DATA / "scenarios" / scope
        topology = read_json_source(directory / "runtime_topology.topo.json")
        transfers, report = apply_european_rivers(topology, directory, config)
        if args.check_idempotence:
            second, _ = apply_european_rivers(topology, directory, config)
            report["idempotent"] = not second
            if second:
                raise RuntimeError(f"{scope}: rerun changes {len(second)} more faces")
        (out / f"{scope}.json").write_text(json.dumps(dict(report, transfers=transfers), ensure_ascii=False, indent=2)
                                          + "\n", encoding="utf-8")
        print(json.dumps(report, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
