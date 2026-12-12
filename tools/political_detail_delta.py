"""Store identical TNO detail geometry as references to the published global base."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from tools.scenario_chunk_format import decode_political_chunk


def _feature_id(feature):
    properties = feature.get("properties") or {}
    for value in (properties.get("id"), properties.get("NUTS_ID"), feature.get("id")):
        if value is not None and str(value).strip():
            return str(value).strip()
    return ""


def _encode(payload):
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def pack_political_detail_deltas(app_root: Path, manifest_path: Path, manifest: dict, excluded=()):
    """Run after winding/rounding and before wire encoding, on a copied artifact only."""
    if manifest_path.parent.name != "tno_1962" or manifest_path in excluded:
        return
    political = [chunk for chunk in manifest.get("chunks", []) if chunk.get("layer") == "political"]
    bases = [c for c in political if c.get("lod") == "coarse" and c.get("global_coverage")]
    details = [c for c in political if c.get("lod") == "detail"]
    if len(bases) != 1 or not details:
        return
    base = bases[0]
    folder = (manifest_path.parent / "chunks").resolve()
    if not folder.is_relative_to((app_root / "data").resolve()):
        raise ValueError("Political chunk directory escapes app/data")

    def chunk_path(chunk):
        path = (app_root / chunk["url"]).resolve()
        if not path.is_relative_to(folder):
            raise ValueError(f"Political chunk outside its scenario directory: {path}")
        return path

    base_path = chunk_path(base)
    if base_path in excluded or base_path.suffix != ".json" or base.get("geometry_set_id"):
        return
    raw = base_path.read_bytes()
    topology = json.loads(raw)
    if topology.get("type") != "Topology" or "transform" in topology:
        return
    # The digest is the identity of the exact, normalized base before any
    # transport encoding. Both GeoJSON and binary loaders preserve it.
    set_id = hashlib.sha256(raw).hexdigest()
    del raw
    features = decode_political_chunk(topology)["features"]
    by_id = {_feature_id(feature): index for index, feature in enumerate(features)}
    if "" in by_id or len(by_id) != len(features):
        raise ValueError("Missing or duplicate political base feature IDs")

    references = packed = saved = 0
    for chunk in details:
        path = chunk_path(chunk)
        if path in excluded or path.suffix != ".json":
            continue
        raw = path.read_bytes()
        collection = json.loads(raw)
        if collection.get("type") != "FeatureCollection":
            continue
        count = 0
        for feature in collection["features"]:
            index = by_id.get(_feature_id(feature))
            geometry = feature.get("geometry")
            if index is not None and geometry and geometry == features[index]["geometry"]:
                # Only replace the geometry member. The detail ID, properties,
                # feature order and collection-level metadata remain independent.
                feature["geometry"] = index
                count += 1
        if not count:
            continue
        encoded = _encode({
            "type": "PoliticalDetailDelta", "version": 1, "chunk_id": chunk["id"],
            "base_id": base["id"], "geometry_set_id": set_id, "collection": collection,
        })
        if len(encoded) >= len(raw):
            continue
        path.write_bytes(encoded)
        chunk.update(delta_base_id=base["id"], geometry_set_id=set_id, data_format="political-detail-delta-v1")
        references += count
        packed += 1
        saved += len(raw) - len(encoded)

    if packed:
        topology["geometry_set_id"] = set_id
        base_path.write_bytes(_encode(topology))
        base["geometry_set_id"] = set_id
        return {"scenario_id": manifest_path.parent.name, "delta_chunks": packed,
                "referenced_geometries": references, "detail_decoded_saved_bytes": saved}
