"""Materialize reviewed high-resolution source islands and geographic host evidence."""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import geopandas as gpd
from pyproj import Geod
import shapely
from shapely.geometry import Point, shape, box
from shapely.ops import nearest_points
from shapely.strtree import STRtree

from map_builder.regional_geometry import _decode_geometry
from tools.fill_political_coverage_gaps import area_km2, decode_political
from tools.restore_parcel_islands import (
    DATA, GLOBAL_SCOPES, OMITTED_ISLAND_COUNTRIES, polygonal, read, source_feature,
)

GEOD = Geod(ellps="WGS84")
ANTARCTIC_SECTORS = [
    ("AQ_QML", -20, 45), ("AQ_AAT_WEST", 45, 136), ("AQ_ADELIE", 136, 142),
    ("AQ_AAT_EAST", 142, 160), ("AQ_ROSS", 160, -150), ("AQ_MARIE_BYRD", -150, -90),
    ("AQ_PEN_WEST", -90, -80), ("AQ_PEN_OVERLAP_WEST", -80, -74),
    ("AQ_PEN_OVERLAP_CORE", -74, -53), ("AQ_PEN_OVERLAP_EAST", -53, -25),
    ("AQ_PEN_EAST", -25, -20),
]
HISTORIC = {"hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919"}


def nearest_host(point, candidates, geometries, props):
    def distance(i):
        geom = geometries[i]
        candidates = []
        for shift in (-360, 0, 360):
            p = Point(point.x + shift, point.y)
            nearest = nearest_points(p, geom)[1]
            _, _, distance_m = GEOD.inv(point.x, point.y, nearest.x, nearest.y)
            candidates.append(abs(distance_m))
        return min(candidates), props[i]["id"]
    return props[min(candidates, key=distance)]["id"]


def sector_host(geometry):
    longitudes = [geometry.bounds[0], geometry.bounds[2], geometry.representative_point().x]
    def locate(lon):
        for fid, start, end in ANTARCTIC_SECTORS:
            if start <= end and start <= lon < end or start > end and (lon >= start or lon < end):
                return fid
        return None
    values = {locate(lon) for lon in longitudes}
    return values.pop() if len(values) == 1 else None


class HostInventory:
    def __init__(self, scope, topology, source_units, maps):
        self.scope = scope
        self.source_units = source_units
        rows = topology["objects"]["political"]["geometries"]
        self.props = [row.get("properties", {}) for row in rows]
        self.ids = {p["id"]: i for i, p in enumerate(self.props)}
        self.geometries = [polygonal(decode_political(topology, row)[0]) for row in rows]
        self.by_country = defaultdict(list)
        for i, p in enumerate(self.props):
            code = p.get("cntr_code")
            if code and not self.geometries[i].is_empty:
                self.by_country[code].append(i)
        self.maps = maps
        self.source_cache = {}
        self.atlantropa = None
        if scope == "tno_1962":
            self.atlantropa = shapely.union_all([
                polygonal(_decode_geometry(topology, row))
                for row in topology["objects"]["scenario_atlantropa"]["geometries"]
                if row["type"] in {"Polygon", "MultiPolygon"}
            ])

    def source_matches(self, code, ids):
        key = (code, tuple(ids))
        if key in self.source_cache:
            return self.source_cache[key]
        allowed = [i for i in self.by_country[code]
                   if self.scope not in HISTORIC or self.props[i]["id"] in self.maps["owners"]]
        units = shapely.union_all([self.source_units[source_id] for source_id in ids])
        support = []
        for i in allowed:
            geom = self.geometries[i]
            if geom.intersects(units):
                area = geom.intersection(units).area
                if area >= geom.area * 0.05:
                    support.append(i)
        self.source_cache[key] = support, allowed
        return support, allowed

    def signature(self, i):
        fid = self.props[i]["id"]
        owner = self.maps["owners"].get(fid)
        return (owner, self.maps["controllers"].get(fid) or owner,
                tuple(sorted(self.maps["cores"].get(fid, []))))

    def resolve(self, code, ids, geometry):
        if self.scope == "rcw_1919" and code not in {"RU", "UA"}:
            return None, "outside regional scenario"
        if self.scope == "tno_1962":
            if geometry.intersects(self.atlantropa) or (code in {"RU", "UA"} and geometry.intersects(box(28, 35, 56, 48))):
                return None, "modified scenario coast or water"
        if code == "AQ":
            if self.scope == "rcw_1919":
                return None, "outside regional scenario"
            host = "AQ" if self.scope == "tno_1962" else sector_host(geometry)
            if host and host in self.ids:
                return {"feature_id": host, "basis": "existing_claim_meridian_or_neutral_region"}, None
            if self.scope in HISTORIC:
                return None, "island spans multiple existing Antarctic claim sectors"
        support, country = self.source_matches(code, ids)
        if not country:
            return None, "country outside scenario"
        basis = "same_source_admin1"
        pool = support
        if not pool:
            if self.scope == "rcw_1919":
                return None, "source administrative unit absent from regional scenario"
            basis = "unanimous_existing_country"
            pool = country
        if self.scope in HISTORIC:
            signatures = {self.signature(i) for i in pool}
            if len(signatures) != 1 or not next(iter(signatures))[0]:
                return None, f"{len(signatures)} different owner/controller/core combinations"
        host = nearest_host(geometry.representative_point(), pool, self.geometries, self.props)
        return {"feature_id": host, "basis": basis}, None


def load_maps(scenario):
    result = {}
    for key in ("owners", "controllers", "cores"):
        path = DATA / f"scenarios/{scenario}/{key}.by_feature.json"
        result[key] = read(path).get(key, {}) if path.is_file() else {}
    return result


def build_inventory(confirmed, previous, topology_paths, source_units):
    previous_geometry = polygonal(shapely.union_all([shape(f["geometry"]) for f in previous["features"]]))
    candidates = []
    skipped = []
    for feature in confirmed["features"]:
        p = feature["properties"]
        geom = shape(feature["geometry"])
        if not geom.is_valid or p["code"] in OMITTED_ISLAND_COUNTRIES or p["physical_support"] < 0.85:
            raise ValueError(f"Invalid high-resolution candidate: {p}")
        overlap = geom.intersection(previous_geometry).area / geom.area
        if overlap > 0.05:
            skipped.append({"code": p["code"], "anchor": p["anchor"], "reason": "already in reviewed island inventory",
                            "overlap": overlap})
            continue
        if overlap > 0:
            geom = polygonal(geom.difference(previous_geometry))
        if geom.is_empty or area_km2(geom) < 50:
            skipped.append({"code": p["code"], "anchor": p["anchor"], "reason": "remaining source area below threshold"})
            continue
        source = p["source_adm1"][0]
        key = re.sub(r"[^A-Z0-9]+", "_", source["id"].upper()).strip("_")
        token = hashlib.sha256(f"{source['id']}|{p['anchor'][0]:.6f}|{p['anchor'][1]:.6f}".encode()).hexdigest()[:12]
        fid = f"ISLAND_NE_{key}_{token}"
        name = source["name"]
        if name in {"nan", "None"}:
            name = "Antarctica" if p["code"] == "AQ" else p["code"]
        restored = source_feature(fid, geom, p["code"], name + " · Island",
                                  {"full", "base", "blank_base", "modern_world"},
                                  "natural_earth_10m_admin1_and_land", source_id=source["id"],
                                  source_admin1_ids=[row["id"] for row in p["source_adm1"]],
                                  anchor=p["anchor"], physical_support=p["physical_support"],
                                  host_evidence={}, withheld={})
        candidates.append(restored)

    for scope, path in topology_paths.items():
        print(f"Matching source administrative hosts for {scope}", flush=True)
        index = HostInventory(scope, read(path), source_units, load_maps(scope) if scope in HISTORIC else {})
        for feature in candidates:
            p = feature["properties"]
            host, reason = index.resolve(p["cntr_code"], p["source_admin1_ids"], shape(feature["geometry"]))
            if host:
                p["host_evidence"][scope] = host
                if scope in HISTORIC:
                    p["scopes"].append(scope)
            elif scope in HISTORIC:
                p["withheld"][scope] = reason
        del index
    for feature in candidates:
        p = feature["properties"]
        # Blank has the same source geometry IDs as the modern donor in normal
        # cases, but deliberately strips country identity.
        if "modern_world" in p["host_evidence"]:
            p["host_evidence"]["blank_base"] = p["host_evidence"]["modern_world"]
        p["scopes"] = sorted(set(p["scopes"]))
    return {
        "type": "FeatureCollection",
        "source_provenance": {
            "physical_source": "https://naturalearth.s3.amazonaws.com/10m_physical/ne_10m_land.zip",
            "physical_source_sha256": "e547d749445eaa0964aba76738090ec88f5e63c4585122170f98c67a7ea922dc",
            "administrative_source": "data/ne_10m_admin_1_states_provinces.shp",
            "minimum_island_area_km2": 50,
            "minimum_physical_island_coverage": 0.85,
        },
        "features": candidates, "skipped": skipped,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--confirmed", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    source = gpd.read_file(DATA / "ne_10m_admin_1_states_provinces.shp",
                           columns=["adm1_code"])
    units = {str(row.adm1_code): polygonal(row.geometry) for row in source.itertuples()}
    paths = {
        "full": DATA / "europe_topology.na_v2.json",
        "base": DATA / "europe_topology.runtime_political_v1.json",
        **{sid: DATA / f"scenarios/{sid}/runtime_topology.topo.json"
           for sid in ("modern_world", "hoi4_1936", "hoi4_1939", "tno_1962", "rcw_1919")},
    }
    result = build_inventory(read(args.confirmed), read(DATA / "scenario-rules/parcel_islands.sources.geojson"), paths, units)
    args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
