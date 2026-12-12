"""Lossless wire format for published, absolute-coordinate political topologies."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import struct

from map_builder.json_source import portable_gzip_bytes


# Little-endian header, two sorted axis dictionaries, arc lengths and paired
# index deltas, then the original TopoJSON object without its arcs as UTF-8.
_HEADER = struct.Struct("<4sIIIII")
_F64 = struct.Struct("<d")
_SCENARIOS = {"hoi4_1936", "hoi4_1939", "tno_1962"}
_STANDALONE = ("modern_world", "blank_base", "rcw_1919")
_MAX_POINTS = 4_194_304


def _varint(out: bytearray, value: int) -> None:
    while value >= 128:
        out.append((value & 127) | 128)
        value >>= 7
    out.append(value)


def _zigzag(value: int) -> int:
    return (value << 1) ^ (value >> 31)


def _axis(out: bytearray, values: set) -> dict:
    indexes = {}
    previous = 0
    for index, value in enumerate(sorted(values)):
        indexes[value] = index
        scaled = round(value * 1_000_000)
        # Only use microdegrees when the inverse is bit-exact. Preserve all
        # other coordinates, including protected sub-grid points, as doubles.
        if scaled / 1_000_000 == value:
            _varint(out, _zigzag(scaled - previous) + 1)
            previous = scaled
        else:
            out.append(0)
            out.extend(_F64.pack(value))
    return indexes


def encode_political_topology(topology: dict) -> bytes | None:
    """Return None for shapes outside the 2D absolute PGT1 contract."""
    if topology.get("type") != "Topology" or "transform" in topology:
        return None
    arcs = topology.get("arcs")
    if not isinstance(arcs, list) or not arcs:
        return None
    xs, ys = set(), set()
    count = 0
    for arc in arcs:
        if not isinstance(arc, list) or len(arc) < 2:
            return None
        count += len(arc)
        if count > _MAX_POINTS:
            return None
        for point in arc:
            if not isinstance(point, list) or len(point) != 2:
                return None
            x, y = point
            # Python numeric keys coalesce signed zero. Keep that case in JSON.
            for value in point:
                if (type(value) not in (int, float) or not -360 <= value <= 360
                        or (value == 0 and math.copysign(1, value) < 0)):
                    return None
            xs.add(x)
            ys.add(y)

    out = bytearray(_HEADER.size)
    xi = _axis(out, xs)
    yi = _axis(out, ys)
    previous_x = previous_y = 0
    for arc in arcs:
        _varint(out, len(arc))
        for x, y in arc:
            u, v = xi[x], yi[y]
            _varint(out, _zigzag(u - previous_x))
            _varint(out, _zigzag(v - previous_y))
            previous_x, previous_y = u, v
    _HEADER.pack_into(out, 0, b"PGT1", len(xs), len(ys), len(arcs), count, len(out))
    meta = {key: value for key, value in topology.items() if key != "arcs"}
    out.extend(json.dumps(meta, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8"))
    return bytes(out)


def _publish_if_smaller(path: Path, excluded):
    raw = path.read_bytes()
    # Preserve the sign of an integer -0, which JSON.parse also retains.
    topology = json.loads(raw, parse_int=lambda s: -0.0 if s == "-0" else int(s))
    political = (topology.get("objects") or {}).get("political") or {}
    if political.get("type") != "GeometryCollection" or not isinstance(political.get("geometries"), list):
        return None
    binary = encode_political_topology(topology)
    if binary is None:
        return None
    encoded = portable_gzip_bytes(binary)
    if len(encoded) >= len(portable_gzip_bytes(raw)):
        return None
    target = path.with_suffix(".pgeom.gz")
    if target.is_symlink() or target in excluded:
        raise ValueError(f"Cannot replace protected political topology: {target}")
    target.write_bytes(encoded)
    return target, len(raw), len(binary), encoded


def pack_standalone_political_topologies(app_root: Path, excluded=()) -> dict:
    """Change the delivery URL only for independent, single-manifest topologies."""
    stats = {}
    for scenario in _STANDALONE:
        folder = app_root / "data/scenarios" / scenario
        manifest_path = folder / "manifest.json"
        path = folder / "runtime_topology.topo.json"
        if not manifest_path.is_file() or manifest_path in excluded or path in excluded:
            continue
        if manifest_path.resolve() != manifest_path or path.resolve() != path:
            raise ValueError(f"Standalone topology must stay in its scenario directory: {scenario}")
        manifest = json.loads(manifest_path.read_bytes())
        if (manifest.get("runtime_topology_url") != path.relative_to(app_root).as_posix()
                or manifest.get("detail_chunk_manifest_url") or any(folder.glob("startup.bundle.*"))):
            continue
        packed = _publish_if_smaller(path, excluded)
        if packed is None:
            continue
        target, original_size, _, encoded = packed
        manifest["runtime_topology_url"] = target.relative_to(app_root).as_posix()
        # Population and special zones use the original geometry version across encodings.
        manifest["runtime_topology_delivery_sha256"] = hashlib.sha256(encoded).hexdigest()
        manifest_path.write_bytes(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode())
        path.unlink()
        stats[scenario] = {"source_bytes": original_size, "published_bytes": len(encoded)}
    return stats


def pack_political_base_chunks(app_root: Path, manifest_path: Path, manifest: dict, excluded=()) -> dict:
    stats = {"gzip_chunk_count": 0, "gzip_saved_bytes": 0}
    if manifest_path.parent.name not in _SCENARIOS or manifest_path in excluded:
        return stats
    chunks_dir = (manifest_path.parent / "chunks").resolve()
    if not chunks_dir.is_relative_to((app_root / "data").resolve()):
        raise ValueError("Political chunk directory escapes app/data")
    for chunk in manifest.get("chunks", []):
        if (chunk.get("layer") != "political" or chunk.get("lod") != "coarse"
                or not chunk.get("global_coverage") or chunk.get("data_format") != "topojson"):
            continue
        path = (app_root / chunk["url"]).resolve()
        if not path.is_relative_to(chunks_dir):
            raise ValueError("Political base chunk escapes its scenario chunks directory")
        if path in excluded or path.suffix not in {".json", ".topojson"}:
            continue
        packed = _publish_if_smaller(path, excluded)
        if packed is None:
            continue
        target, original_size, decoded_size, encoded = packed
        chunk.update(
            url=target.relative_to(app_root).as_posix(), encoding="gzip",
            data_format="political-topology-v1", byte_size=len(encoded),
            decoded_byte_size=decoded_size, sha256=hashlib.sha256(encoded).hexdigest(),
            cache_byte_size=max(int(chunk.get("cache_byte_size") or 0), original_size),
        )
        stats["gzip_chunk_count"] += 1
        stats["gzip_saved_bytes"] += original_size - len(encoded)
    return stats
