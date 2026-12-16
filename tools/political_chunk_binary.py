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
# The common source grid is a predictor, never a snapping target. Store its
# actual binary64 transform in the stream so the decoder needs no map constants.
_GRID = struct.Struct("<dd")
_GRID_INTERVALS = 99_999
_LONGITUDE_GRID = (-180.0, 360.0 / _GRID_INTERVALS)
_LATITUDE_GRID = (-89.9825, (83.5996 + 89.9825) / _GRID_INTERVALS)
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


def _axis(out: bytearray, values: dict) -> None:
    previous = 0
    for value in values:
        scaled = round(value * 1_000_000)
        if scaled / 1_000_000 == value:
            _varint(out, _zigzag(scaled - previous) + 1)
            previous = scaled
        else:
            out.append(0)
            out.extend(_F64.pack(value))


def _grid_axis(out: bytearray, values: dict, origin: float, step: float) -> None:
    """PGT2: even tokens advance the grid, odd tokens advance decimal degrees.

    Each predictor has its own monotone cursor. Zero escapes to a literal
    double, including for decimal deltas too large for the uint32 token.
    """
    out.extend(_GRID.pack(origin, step))
    grid = 0
    decimal = -1_800_000_000
    for value in values:
        index = round((value - origin) / step)
        if 0 <= index <= _GRID_INTERVALS and origin + step * index == value:
            _varint(out, (index - grid) * 2 + 2)
            grid = index
            continue
        scaled = round(value * 10_000_000)
        if 0 <= scaled - decimal < 2**31 and scaled / 10_000_000 == value:
            _varint(out, (scaled - decimal) * 2 + 1)
            decimal = scaled
        else:
            out.append(0)
            out.extend(_F64.pack(value))


def _encode_versions(topology: dict) -> tuple[bytes, bytes | None] | None:
    """Return None for shapes outside the 2D absolute political topology contract."""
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

    xi = {value: index for index, value in enumerate(sorted(xs))}
    yi = {value: index for index, value in enumerate(sorted(ys))}
    out = bytearray(_HEADER.size)
    _axis(out, xi)
    _axis(out, yi)
    candidate = bytearray(_HEADER.size)
    _grid_axis(candidate, xi, *_LONGITUDE_GRID)
    _grid_axis(candidate, yi, *_LATITUDE_GRID)
    # Arc order, index deltas and metadata are identical for both deliveries.
    # Build them once, keeping the original PGT1 bytes for cached clients.
    arc_start = len(out)
    previous_x = previous_y = 0
    for arc in arcs:
        _varint(out, len(arc))
        for x, y in arc:
            u, v = xi[x], yi[y]
            _varint(out, _zigzag(u - previous_x))
            _varint(out, _zigzag(v - previous_y))
            previous_x, previous_y = u, v
    _HEADER.pack_into(out, 0, b"PGT1", len(xs), len(ys), len(arcs), count, len(out))
    use_grid = len(candidate) < arc_start
    if use_grid:
        _HEADER.pack_into(candidate, 0, b"PGT2", len(xs), len(ys), len(arcs), count, len(candidate) + len(out) - arc_start)
    meta = {key: value for key, value in topology.items() if key != "arcs"}
    out.extend(json.dumps(meta, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8"))
    if use_grid:
        candidate.extend(memoryview(out)[arc_start:])
    return bytes(out), bytes(candidate) if use_grid else None


def encode_political_topology(topology: dict) -> bytes | None:
    """Keep the standalone encoder's PGT1 contract."""
    versions = _encode_versions(topology)
    return versions[0] if versions else None


SHARED_TOPOLOGIES = ("data/europe_topology.na_v2.json", "data/europe_topology.runtime_political_v1.json")


def pack_shared_topologies(app_root: Path, excluded: set[Path]) -> dict:
    """Optional PGT2 sidecars. JSON remains canonical for old clients and tools."""
    variants = {}
    for url in SHARED_TOPOLOGIES:
        path = app_root / url
        if not path.is_file() or path.is_symlink() or path.resolve() in excluded:
            continue
        raw = path.read_bytes()
        topology = json.loads(raw, parse_int=lambda s: -0.0 if s == "-0" else int(s))
        political = topology.get("objects", {}).get("political", {})
        if political.get("type") != "GeometryCollection" or not political.get("geometries"):
            continue
        versions = _encode_versions(topology)
        del topology, political
        if not versions or not versions[1]:
            continue
        grid = versions[1]
        del versions
        compressed = portable_gzip_bytes(grid)
        if len(compressed) >= len(portable_gzip_bytes(raw)):
            continue
        # Address the decoded bytes, so transparent HTTP gzip and ordinary .gz
        # responses can be checked against exactly the same identity in JS.
        digest = hashlib.sha256(grid).hexdigest()
        target = path.with_suffix(f".{digest}.v2.pgeom.gz")
        if target.is_symlink() or target.resolve() in excluded:
            raise ValueError(f"Cannot replace protected shared topology: {target}")
        target.write_bytes(compressed)
        variants[url] = {
            "url": target.relative_to(app_root).as_posix(), "encoding": "gzip",
            "data_format": "political-topology-v2", "sha256": hashlib.sha256(compressed).hexdigest(),
            "decoded_sha256": digest, "base_sha256": hashlib.sha256(raw).hexdigest(),
            "byte_size": len(compressed), "decoded_byte_size": len(grid),
        }
    return variants


def _publish_if_smaller(path: Path, excluded, app_root: Path, entry: dict):
    raw = path.read_bytes()
    # Preserve the sign of an integer -0, which JSON.parse also retains.
    topology = json.loads(raw, parse_int=lambda s: -0.0 if s == "-0" else int(s))
    political = (topology.get("objects") or {}).get("political") or {}
    if political.get("type") != "GeometryCollection" or not isinstance(political.get("geometries"), list):
        return None
    versions = _encode_versions(topology)
    if versions is None:
        return None
    binary, grid = versions
    encoded = portable_gzip_bytes(binary)
    if len(encoded) >= len(portable_gzip_bytes(raw)):
        return None
    target = path.with_suffix(".pgeom.gz")
    if target.is_symlink() or target in excluded:
        raise ValueError(f"Cannot replace protected political topology: {target}")
    alternative = None
    if grid is not None:
        compressed = portable_gzip_bytes(grid)
        if len(compressed) < len(encoded):
            digest = hashlib.sha256(compressed).hexdigest()
            variant = path.with_suffix(f".{digest[:16]}.v2.pgeom.gz")
            if variant.is_symlink() or variant in excluded:
                raise ValueError(f"Cannot replace protected political topology: {variant}")
            variant.write_bytes(compressed)
            alternative = {
                "url": variant.relative_to(app_root).as_posix(), "encoding": "gzip",
                "data_format": "political-topology-v2", "sha256": digest,
                "byte_size": len(compressed), "decoded_byte_size": len(grid),
                "base_sha256": hashlib.sha256(encoded).hexdigest(),
            }
            if entry.get("geometry_set_id"):
                if topology.get("geometry_set_id") != entry["geometry_set_id"]:
                    raise ValueError(f"Political geometry set mismatch: {path}")
                alternative["geometry_set_id"] = entry["geometry_set_id"]
    target.write_bytes(encoded)
    return target, len(raw), len(binary), encoded, alternative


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
        packed = _publish_if_smaller(path, excluded, app_root, manifest)
        if packed is None:
            continue
        target, original_size, _, encoded, alternative = packed
        if alternative:
            manifest["political_topology_v2"] = alternative
        manifest["runtime_topology_url"] = target.relative_to(app_root).as_posix()
        # Population and special zones use the original geometry version across encodings.
        manifest["runtime_topology_delivery_sha256"] = hashlib.sha256(encoded).hexdigest()
        manifest_path.write_bytes(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode())
        path.unlink()
        stats[scenario] = {"source_bytes": original_size, "published_bytes": len(encoded) + (alternative or {}).get("byte_size", 0)}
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
        packed = _publish_if_smaller(path, excluded, app_root, chunk)
        if packed is None:
            continue
        target, original_size, decoded_size, encoded, alternative = packed
        if alternative:
            chunk["political_topology_v2"] = alternative
        chunk.update(
            url=target.relative_to(app_root).as_posix(), encoding="gzip",
            data_format="political-topology-v1",
            byte_size=len(encoded),
            decoded_byte_size=decoded_size, sha256=hashlib.sha256(encoded).hexdigest(),
            cache_byte_size=max(int(chunk.get("cache_byte_size") or 0), original_size),
        )
        stats["gzip_chunk_count"] += 1
        stats["gzip_saved_bytes"] += original_size - len(encoded) - (alternative or {}).get("byte_size", 0)
    return stats
