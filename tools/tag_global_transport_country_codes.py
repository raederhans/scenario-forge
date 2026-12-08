from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

import geopandas as gpd
from shapely import get_coordinates, prepare
from shapely.geometry import LineString, Point, box

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from map_builder.processors.contour_lod import decode_topology

LAYERS = ROOT / "data/transport_layers"
COUNTRIES = {"china": "CN", "france": "FR", "germany": "DE", "india": "IN",
             "japan": "JP", "russia": "RU", "uk": "GB", "usa": "US"}
SPARSE = {"china_road", "france_road", "india_road", "russia_road",
          "china_rail", "india_rail", "russia_rail", "uk_rail"}


def read_json(path):
    return json.loads(path.read_bytes())


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def build_coverage():
    countries = gpd.read_file(ROOT / "data/ne_50m_admin_0_countries.zip").set_index("ISO_A2_EH")
    catalog = {}
    coverage = {"rail": {}, "road": {}}
    for country, iso in COUNTRIES.items():
        polygon = countries.loc[iso, "geometry"]
        for family in ("rail", "road", "airport", "port"):
            if country == "japan" and family in ("airport", "port"):
                continue
            pack = f"{country}_{family}"
            bbox = read_json(LAYERS / pack / "manifest.json").get("clip_bbox") or list(polygon.bounds)
            area = polygon.intersection(box(*bbox))
            parts = area.geoms if hasattr(area, "geoms") else [area]
            bounds = sorted(list(part.bounds) for part in parts if part.area >= 0.02)
            catalog[pack] = {"iso2": iso, "family": family, "completeness": "sparse" if pack in SPARSE else "complete",
                             "coverage_bbox": bbox, "coverage_bboxes": bounds}
            if family in coverage:
                prepare(area)
                coverage[family][iso] = area
    return catalog, coverage


def split_line(line, coverage):
    candidates = {iso: area for iso, area in coverage.items() if area.intersects(line)}
    for iso, area in candidates.items():
        if area.covers(line):
            return [(iso, line.coords)]
    if not candidates:
        return [(None, line.coords)]

    boundaries = [area.boundary for area in candidates.values()]
    parts = []
    for start, end in zip(line.coords, list(line.coords)[1:]):
        if start == end:
            continue
        edge = LineString([start, end])
        cuts = {0.0: start, edge.length: end}
        for boundary in boundaries:
            for x, y in get_coordinates(edge.intersection(boundary)):
                cuts[edge.project(Point(x, y))] = (x, y)
        distances = sorted(cuts)
        for left, right in zip(distances, distances[1:]):
            midpoint = edge.interpolate((left + right) / 2)
            iso = next((iso for iso, area in candidates.items() if area.covers(midpoint)), None)
            if parts and parts[-1][0] == iso:
                parts[-1][1].append(cuts[right])
            else:
                parts.append((iso, [cuts[left], cuts[right]]))
    return parts or [(None, line.coords)]


def encode_arc(points, transform):
    sx, sy = transform["scale"]
    tx, ty = transform["translate"]
    arc = []
    prev = (0, 0)
    for x, y in points:
        point = round((x - tx) / sx), round((y - ty) / sy)
        if not arc or point != prev:
            arc.append([point[0] - prev[0], point[1] - prev[1]])
            prev = point
    return arc


def tag_topology(topo, name, coverage):
    geometries = topo["objects"][name]["geometries"]
    if all("segment" in g["properties"] for g in geometries):
        return
    arcs = []
    original_refs = {}
    result = []
    lines = decode_topology(topo, name).geometry
    for g, line in zip(geometries, lines):
        parts = split_line(line, coverage)
        segment = 0
        for iso, coords in parts:
            if len(parts) == 1:
                refs = []
                for ref in g["arcs"]:
                    index = ref if ref >= 0 else ~ref
                    if index not in original_refs:
                        original_refs[index] = len(arcs)
                        arcs.append(topo["arcs"][index])
                    new_ref = original_refs[index]
                    refs.append(new_ref if ref >= 0 else ~new_ref)
            else:
                arc = encode_arc(coords, topo["transform"])
                if len(arc) < 2:
                    continue
                refs = [len(arcs)]
                arcs.append(arc)
            props = {**g["properties"], "segment": segment}
            if iso:
                props["country_iso"] = iso
            result.append({**g, "properties": props, "arcs": refs})
            segment += 1
    topo["arcs"] = arcs
    topo["objects"][name]["geometries"] = result


def write_corridor_tables(packs):
    jobs = []
    for family, key in (("rail", "railways"), ("road", "roads")):
        catalog = read_json(LAYERS / f"global_{family}/catalog.json")
        manifests = [ROOT / entry["manifest_path"] for entry in catalog["entries"]]
        manifests += [LAYERS / pack / "manifest.json" for pack, item in packs.items() if item["family"] == family]
        for manifest_path in manifests:
            manifest = read_json(manifest_path)
            jobs.append({"family": family, "key": key, "path": manifest["paths"]["preview"][key],
                         "manifest": str(manifest_path),
                         "stations": manifest["paths"]["preview"].get("rail_stations_major")
                         if manifest_path.parent.name in packs else None})
    result = subprocess.run(["node", str(ROOT / "tools/build_transport_corridor_tables.mjs")], cwd=ROOT,
                            input=json.dumps(jobs), capture_output=True, text=True, check=True)
    for job, built in zip(jobs, json.loads(result.stdout), strict=True):
        table = built["table"]
        path = ROOT / job["path"]
        topo = read_json(path)
        layer = topo["objects"][job["key"]]
        if any(layer.get(key) != value for key, value in table.items()):
            layer.update(table)
            path.write_bytes(json.dumps(topo, ensure_ascii=False, separators=(",", ":")).encode())
        manifest_path = Path(job["manifest"])
        manifest = read_json(manifest_path)
        key = job["key"]
        count = len(layer["geometries"])
        manifest["feature_counts"]["preview"][key] = count
        manifest["variants"]["default"]["feature_counts"]["preview"][key] = count
        audit_path = ROOT / manifest["paths"]["build_audit"]
        audit = read_json(audit_path)
        if "feature_counts" in audit:
            audit["feature_counts"]["preview"][key] = count
        else:
            audit["preview_line_count" if key == "railways" else "preview_feature_count"] = count
        if "output_size_bytes" in audit:
            audit["output_size_bytes"][key + "_preview"] = path.stat().st_size
        if audit != read_json(audit_path):
            write_json(audit_path, audit)
        if manifest_path.parent.name in packs:
            payload = path.read_bytes()
            metadata = {"size_bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest(),
                        "feature_count": len(layer["geometries"])}
            artifacts = manifest.setdefault("preview_artifacts", {})
            artifacts[job["key"]] = metadata
            if job["stations"]:
                stations = (ROOT / job["stations"]).read_bytes()
                artifacts["rail_stations_major"] = {
                    "size_bytes": len(stations), "sha256": hashlib.sha256(stations).hexdigest(),
                    "feature_count": len(json.loads(stations)["features"]),
                    "interchange_indices": built["interchanges"],
                }
        if manifest != read_json(manifest_path):
            write_json(manifest_path, manifest)


def main():
    packs, coverage = build_coverage()
    totals = Counter()
    tagged = Counter()
    for family, areas in coverage.items():
        key = {"rail": "railways", "road": "roads"}[family]
        catalog_path = LAYERS / f"global_{family}/catalog.json"
        catalog = read_json(catalog_path)
        for entry in catalog["entries"]:
            manifest_path = ROOT / entry["manifest_path"]
            manifest = read_json(manifest_path)
            path = ROOT / manifest["paths"]["preview"][key]
            raw = path.read_bytes()
            topo = json.loads(raw)
            totals["features_before"] += len(topo["objects"][key]["geometries"])
            tag_topology(topo, key, areas)
            geometries = topo["objects"][key]["geometries"]
            count = len(geometries)
            tagged.update(g["properties"]["country_iso"] for g in geometries if "country_iso" in g["properties"])
            output = json.dumps(topo, ensure_ascii=False, separators=(",", ":")).encode()
            if json.loads(raw) != topo:
                path.write_bytes(output)
            totals["bytes_before"] += len(raw)
            totals["bytes_after"] += path.stat().st_size
            totals["features_after"] += count
            entry["feature_counts"]["preview"][key] = count
        if catalog != read_json(catalog_path):
            write_json(catalog_path, catalog)
    write_json(LAYERS / "country_coverage.json", packs)
    write_corridor_tables(packs)
    print(dict(totals), dict(sorted(tagged.items())))


if __name__ == "__main__":
    main()
