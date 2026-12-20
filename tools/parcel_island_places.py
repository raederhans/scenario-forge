"""Restore missing island seats and bind city markers to actual land."""

from pathlib import Path

import geopandas as gpd
import shapely as sh

from map_builder.cities import (
    SMALL_ISLAND_SEATS, _build_capital_catalog, _normalize_geonames,
    build_city_aliases_payload, load_geonames_frame,
)
from map_builder.city_contract import validate_city_features
from map_builder.json_source import read_json_source
from map_builder.scenario_capital_placement import place_capital_markers
from map_builder.scenario_city_overrides_composer import extract_city_assets_payload
from tools.apply_political_feature_merges import feature_id, write_compact, write_like
from tools.fill_political_coverage_gaps import decode_political
from tools.repair_scenario_capitals import write_if_changed
from tools.scenario_topology_decode import topology_object_to_geojson

DATA = Path(__file__).resolve().parents[1] / "data"

# Match the opening capital states in the historical assignment tables.
TNO_SEATS = {
    "BRB": "CITY::ne::1159150339", "FIJ": "CITY::ne::1159150917",
    "FWI": "CITY::ne::1159143181", "SKN": "CITY::ne::1159150457", "SVI": "CITY::ne::1159150431",
}


def include_small_capitals(collection, data_dir=DATA):
    """Keep existing IDs. Natural Earth and GeoNames have different cutoffs."""
    features = collection["features"]
    by_id = {feature["properties"]["id"] for feature in features}
    source = load_geonames_frame(data_dir / "cities15000.zip")
    wanted = {key for key, _ in SMALL_ISLAND_SEATS.values()}
    frame = _normalize_geonames(source[source.geonameid.astype(str).isin(wanted)])
    if set(frame.geonamesid) != wanted:
        raise ValueError("Incomplete small island capital source")
    added = []
    for feature in frame.iterfeatures(drop_id=True):
        props = feature["properties"]
        if props["id"] in by_id:
            continue
        props.update(is_capital=True, urban_area_id="", urban_match_id="", urban_match_method="",
                     political_feature_id="", political_feature_name="", political_match_method="",
                     host_feature_id="")
        feature["geometry"]["coordinates"] = [round(props[k], 4) for k in ("lon", "lat")]
        features.append(feature)
        added.append(props["id"])
    return added


def update_island_city_hosts(collection, topology, island_ids):
    """Assign only same-country exact hits. Leave off-shore snaps to each scenario."""
    rows = [row for row in topology["objects"]["political"]["geometries"] if feature_id(row) in island_ids]
    surfaces = [decode_political(topology, row)[0] for row in rows]
    tree = sh.STRtree(surfaces)
    updated = {}
    for city in collection["features"]:
        p = city["properties"]
        point = sh.Point(p["lon"], p["lat"])
        choices = [i for i in tree.query(point, predicate="intersects")
                   if (rows[i]["properties"].get("source_geo_iso2")
                       or rows[i]["properties"].get("cntr_code")) == p["country_code"]]
        if not choices:
            continue
        i = min(choices, key=lambda index: (surfaces[index].area, feature_id(rows[index])))
        fid = feature_id(rows[i])
        if p.get("host_feature_id") != fid:
            updated[p["id"]] = fid
            p.update(host_feature_id=fid, political_feature_id=fid, political_match_method="within",
                     political_feature_name=rows[i]["properties"]["name"])
    return updated


def publish_world_places(topology, report, data_dir=DATA):
    path = data_dir / "world_cities.geojson"
    world = read_json_source(path)
    added = include_small_capitals(world, data_dir)
    updated = update_island_city_hosts(world, topology, set(report["changed_ids"]))
    validate_city_features(world["features"])
    if set(added) - updated.keys():
        raise ValueError(f"Island seats without a host: {sorted(set(added) - updated.keys())}")
    if added:
        aliases_path = data_dir / "city_aliases.json"
        aliases = build_city_aliases_payload(gpd.GeoDataFrame.from_features(world["features"]))
        write_like(aliases_path, aliases, aliases_path.read_bytes())
    if added or updated:
        write_compact(path, world)
    return world


def make_capitals(scope, tags, countries, world, owners, topology):
    cities = world["features"]
    by_id = {f["properties"]["id"]: f["properties"] for f in cities}
    catalog = _build_capital_catalog(gpd.GeoDataFrame.from_features(cities))
    capitals = {"capital_city_hints": {}, "capitals_by_tag": {}, "cities": {}}
    for tag in sorted(tags):
        if not countries[tag].get("feature_count"):
            continue
        if scope == "tno_1962":
            if tag == "AAF":
                # Port-aux-Français is a scenario-only seat on Kerguelen.
                # Place it after the French island transfer has been applied.
                continue
            city = by_id[TNO_SEATS[tag]]
        elif tag in SMALL_ISLAND_SEATS:
            city = by_id["CITY::gn::" + SMALL_ISLAND_SEATS[tag][0]]
        else:
            city = catalog[tag]
        entry = {k: city.get(k) for k in (
            "country_code", "host_feature_id", "urban_match_id", "lon", "lat", "population",
            "base_tier", "source", "capital_kind", "name_ascii",
        )}
        entry.update(tag=tag, display_name=countries[tag]["display_name"], city_id=city["id"],
                     stable_key=city["stable_key"], city_name=city["name"],
                     lookup_iso2=countries[tag].get("lookup_iso2"), base_iso2=countries[tag].get("base_iso2"),
                     capital_state_id=countries[tag].get("capital_state_id"),
                     resolution_method="controlled_city_fallback", confidence="high", candidate_count=1)
        capitals["capitals_by_tag"][tag] = city["id"]
        capitals["capital_city_hints"][tag] = entry
    if capitals["capitals_by_tag"]:
        features = topology_object_to_geojson(topology, "political")["features"]
        conflicts = place_capital_markers(capitals, countries, owners, features)
        if conflicts:
            raise ValueError(f"{scope}: island seats outside territory: {conflicts}")
    return capitals


def publish_scenario_places(directory, topology, report, additions, world):
    # New exact hits can replace stale hosts from other countries even when the
    # old ID was not touched. Honor scenario-specific coordinates first.
    path = directory / "city_overrides.json"
    overrides = read_json_source(path)
    features = []
    for row in world["features"]:
        city = row["properties"]
        overlay = overrides["cities"].get(city["id"], {})
        features.append({"properties": {**city, **overlay}})
    hosts = update_island_city_hosts({"features": features}, topology, set(report["changed_ids"]))
    for cid, host in sorted(hosts.items()):
        overrides["cities"].setdefault(cid, {"city_id": cid, "stable_key": f"id::{cid}"})["host_feature_id"] = host
    for cid, fields in additions["cities"].items():
        overrides["cities"].setdefault(cid, {"city_id": cid, "stable_key": f"id::{cid}"}).update(fields)
    if additions["capitals_by_tag"]:
        for key in ("capitals_by_tag", "capital_city_hints"):
            overrides.setdefault(key, {}).update(additions[key])
        audit = overrides.setdefault("audit", {})
        audit["capital_hint_count"] = len(overrides["capital_city_hints"])
        audit["default_capital_entry_count"] = len(overrides["capitals_by_tag"])
        hint_path = directory / "capital_hints.json"
        if hint_path.exists():
            hints = read_json_source(hint_path)
            hints_by_tag = {row["tag"]: row for row in hints["entries"]}
            hints_by_tag.update(additions["capital_city_hints"])
            hints["entries"] = list(hints_by_tag.values())
            hints["entry_count"] = len(hints_by_tag)
            hints["missing_tags"] = [t for t in hints.get("missing_tags", []) if t not in hints_by_tag]
            hints["missing_tag_count"] = len(hints["missing_tags"])
            write_if_changed(hint_path, hints)
        defaults_path = directory / "capital_defaults.partial.json"
        if defaults_path.exists():
            defaults = read_json_source(defaults_path)
            for key in ("capitals_by_tag", "capital_city_hints"):
                defaults[key].update(additions[key])
            defaults["audit"].update(entry_count=len(defaults["capital_city_hints"]),
                                     default_capital_entry_count=len(defaults["capitals_by_tag"]))
            write_if_changed(defaults_path, defaults)
    write_if_changed(path, overrides)
    partial = directory / "city_assets.partial.json"
    if partial.exists():
        write_if_changed(partial, extract_city_assets_payload(overrides, scenario_id=directory.name))
