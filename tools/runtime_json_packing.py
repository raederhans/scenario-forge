"""Lossless encoding at the Pages artifact boundary; source data stays untouched."""
from __future__ import annotations

import gzip
import hashlib
import json
import re
from pathlib import Path

from map_builder.json_source import portable_gzip_bytes
from tools.published_geometry_normalization import normalize_published_geometry, round_published_political_chunks
from tools.scenario_chunk_format import decode_political_chunk
from tools.political_chunk_binary import (
    SHARED_TOPOLOGIES, pack_political_base_chunks, pack_shared_topologies, pack_standalone_political_topologies,
)
from tools.political_detail_delta import pack_political_detail_deltas
from tools.political_detail_partition import (
    feature_bounds, geometry_coordinates, geometry_part_count,
    partition_political_detail_features, political_detail_chunk_ids,
)

_JSON_TOKEN_OR_SPACE = re.compile(rb'("(?:\\.|[^"\\])*")|[ \t\r\n]+')
_JSON_SUFFIXES = {".json", ".geojson", ".topojson"}


def compact_json_bytes(raw: bytes) -> bytes:
    # Keep number spelling, escapes, Unicode and whitespace inside strings exact.
    return _JSON_TOKEN_OR_SPACE.sub(lambda match: match[1] or b"", raw)


def _compact_json_file(path: Path) -> tuple[int, int]:
    """Use the same token rule without building a second whole-file byte string."""
    raw = path.read_bytes()
    matches = _JSON_TOKEN_OR_SPACE.finditer(raw)
    first_space = next((match for match in matches if match.start(1) < 0), None)
    if first_space is None:
        return len(raw), len(raw)
    view = memoryview(raw)
    removed = first_space.end() - first_space.start()
    cursor = first_space.end()
    with path.open("wb") as output:
        output.write(view[:first_space.start()])
        for match in matches:
            if match.start(1) >= 0:
                continue
            output.write(view[cursor:match.start()])
            removed += match.end() - match.start()
            cursor = match.end()
        output.write(view[cursor:])
    return len(raw), len(raw) - removed


def _write_json(path: Path, payload: object) -> None:
    path.write_bytes(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _local_data_path(app_root: Path, url: str) -> Path:
    path = (app_root / url).resolve()
    if not path.is_relative_to((app_root / "data").resolve()):
        raise ValueError(f"Published data URL escapes app/data: {url}")
    return path


def gzip_published_json(path: Path) -> tuple[int, bytes]:
    decoded = path.read_bytes()
    encoded = portable_gzip_bytes(decoded)
    path.with_suffix(path.suffix + ".gz").write_bytes(encoded)
    path.unlink()
    return len(decoded), encoded


def _pack_population_data(app_root: Path) -> set[str]:
    layer = app_root / "data/thematic_layers/population/ghsl_population_2020_v1"
    manifest_path = layer / "manifest.json"
    if not manifest_path.is_file():
        return set()
    manifest = json.loads(manifest_path.read_bytes())
    packed_urls = set()
    def pack_document(descriptor, key, expected):
        url = descriptor[key]
        path = _local_data_path(app_root, url)
        if path not in (expected, expected.with_suffix(".json.gz")):
            raise ValueError(f"Unexpected population layer document: {url}")
        if path.suffix != ".gz":
            gzip_published_json(path)
            descriptor[key] = url + ".gz"
            packed_urls.add(url)

    if "overview_url" in manifest["raster"]:
        pack_document(manifest["raster"], "overview_url", layer / "overview.json")
    for scenario, descriptor in manifest.get("scenarios", {}).items():
        if not re.fullmatch(r"[a-z0-9_]+", scenario):
            raise ValueError(f"Unexpected population scenario: {scenario}")
        pack_document(descriptor, "features_url", layer / "features" / (scenario + ".json"))
    for tile in manifest["raster"]["detail_tiles"]:
        url = tile["url"]
        path = _local_data_path(app_root, url)
        if path.parent != layer / "tiles":
            raise ValueError(f"Population detail URL is outside its tiles directory: {url}")
        if path.suffix == ".gz":
            continue
        _, encoded = gzip_published_json(path)
        tile.update(url=url + ".gz", byte_size=len(encoded), sha256=hashlib.sha256(encoded).hexdigest())
        packed_urls.add(url)
    if packed_urls:
        _write_json(manifest_path, manifest)
    return packed_urls


# Only loaders that can decode both transparent HTTP gzip and a gzip file.
# Keep the standard JSON form of the political layers as an independent
# fallback for legacy/corrupt binary variants, with no second plain copy.
SHARED_JSON_URLS = (
    *SHARED_TOPOLOGIES, "data/europe_topology.json", "data/world_cities.geojson",
    "data/city_aliases.json", "data/geo_aliases.json", "data/locales.json",
    "data/global_rivers.geojson", "data/europe_urban.geojson", "data/world_urban_lights.geojson",
    "data/global_contours.major.topo.json", "data/global_contours.minor.topo.json",
    "data/global_contours.low.major.topo.json", "data/global_contours.mid.major.topo.json",
    "data/global_contours.mid.minor.topo.json", "data/global_physical_semantics.topo.json",
    "data/global_physical_semantics.detail.topo.json",
)


def pack_shared_json(app_root: Path, excluded: set[Path]) -> set[str]:
    packed = set()
    for url in SHARED_JSON_URLS:
        source = _local_data_path(app_root, url)
        target = source.with_suffix(source.suffix + ".gz")
        if source in excluded or not source.is_file():
            continue
        if target.is_symlink() or target.resolve() in excluded:
            raise ValueError(f"Cannot replace protected JSON delivery file: {target}")
        gzip_published_json(source)
        packed.add(url)
    return packed


def _update_registry_urls(registry: dict, packed_urls: set[str]) -> None:
    shared = packed_urls.intersection(SHARED_JSON_URLS)
    if shared:
        registry["gzip_json_urls"] = sorted(shared)
    for asset in registry.get("assets", {}).values():
        if asset.get("url") in packed_urls:
            asset["url"] += ".gz"


def _raw_feature_tokens(raw: bytes) -> list[bytes]:
    """Extract original JSON feature tokens without rewriting coordinate numbers."""
    text = raw.decode("utf-8")
    decoder = json.JSONDecoder()
    cursor = 1  # compact top-level object
    while cursor < len(text):
        key, cursor = decoder.raw_decode(text, cursor)
        cursor += 1  # colon
        if key == "features":
            cursor += 1  # opening array
            tokens = []
            while text[cursor] != "]":
                _feature, end = decoder.raw_decode(text, cursor)
                tokens.append(text[cursor:end].encode("utf-8"))
                cursor = end + (text[end] == ",")
            return tokens
        _value, cursor = decoder.raw_decode(text, cursor)
        if text[cursor] == "}":
            break
        cursor += 1
    raise ValueError("Political detail payload is missing features")


def _folded_layer_attributes(base: Path, details: list[Path]) -> dict | None:
    """Prove exact coverage by ID before dropping an inactive layer's geometry."""
    def feature_id(feature):
        value = (feature.get("properties") or {}).get("id")
        if value is None:
            value = feature.get("id")
        return str(value).strip() if value is not None else ""

    payload = json.loads(base.read_bytes())
    if payload.get("type") == "Topology" and "transform" not in payload:
        payload = decode_political_chunk(payload)
    if payload.get("type") != "FeatureCollection":
        return None
    by_id = {feature_id(f): f for f in payload["features"]}
    if not by_id or "" in by_id or len(by_id) != len(payload["features"]):
        return None
    seen = set()
    attributes = {}
    for path in details:
        collection = json.loads(path.read_bytes())
        if collection.get("type") != "FeatureCollection" or set(collection) != {"type", "features"}:
            return None
        for feature in collection["features"]:
            key = feature_id(feature)
            original = by_id.get(key)
            if not original or not feature.get("geometry") or feature["geometry"] != original.get("geometry"):
                return None
            # A feature can straddle multiple cells. Preserve any detail-only
            # metadata without changing which properties are visible at startup.
            if feature != original:
                values = {k: v for k, v in feature.items() if k != "geometry"}
                if key in seen and attributes.get(key) != values:
                    return None
                attributes[key] = values
            elif key in attributes:
                return None
            seen.add(key)
    return attributes if seen == by_id.keys() else None


def _prune_folded_details(app_root: Path, manifest_path: Path, excluded: set[Path]) -> int:
    folder = manifest_path.parent
    context_path = folder / "context_lod.manifest.json"
    if excluded.intersection({manifest_path, context_path, folder / "runtime_meta.json"}):
        return 0
    manifest = json.loads(manifest_path.read_bytes())
    chunks = manifest.get("chunks", [])
    context = json.loads(context_path.read_bytes()) if context_path.is_file() else {}
    active = {cid for entries in context.get("layers", {}).values() for entry in entries
              if entry.get("min_zoom") != 99 or entry.get("max_zoom") != 99
              for cid in entry.get("chunk_ids", [])}
    dropped = {}
    attributes = {}
    for layer in sorted({c["layer"] for c in chunks if c.get("layer")}):
        entries = [c for c in chunks if c.get("layer") == layer]
        bases = [c for c in entries if c.get("lod") == "coarse" and c.get("global_coverage")
                 and c.get("min_zoom") == 0 and c.get("max_zoom") == 99]
        details = [c for c in entries if c.get("lod") == "detail"]
        if len(bases) != 1 or not details or any(c.get("lod_group_id") for c in entries):
            continue
        if any(c.get("min_zoom") != 99 or c.get("max_zoom") != 99 or c["id"] in active for c in details):
            continue
        paths = [_local_data_path(app_root, c["url"]) for c in [*bases, *details]]
        if any(not path.is_relative_to((folder / "chunks").resolve()) for path in paths):
            raise ValueError("Folded chunk escapes its scenario chunks directory")
        if any(path in excluded or path.suffix not in _JSON_SUFFIXES for path in paths):
            continue
        extra = _folded_layer_attributes(paths[0], paths[1:])
        if extra is None:
            continue
        if extra:
            attributes[layer] = extra
        dropped.update({c["id"]: [] for c in details})
    if dropped:
        manifest["chunks"] = [c for c in chunks if c["id"] not in dropped]
        if attributes:
            path = folder / "detail_attributes.json.gz"
            if path in excluded or path.is_symlink() or path.with_suffix("").exists() or path.exists():
                raise ValueError(f"Cannot overwrite an existing or protected detail attribute file: {path}")
            encoded = portable_gzip_bytes(json.dumps(attributes, separators=(",", ":"), ensure_ascii=False).encode())
            path.write_bytes(encoded)
            manifest["detail_attributes"] = {
                "url": path.relative_to(app_root).as_posix(), "encoding": "gzip",
                "byte_size": len(encoded), "sha256": hashlib.sha256(encoded).hexdigest(),
            }
        _write_json(manifest_path, manifest)
        _update_chunk_references(folder, manifest["chunks"], dropped)
    return len(dropped)


def _partition_published_details(app_root: Path, manifest_path: Path, manifest: dict, source_sizes: dict) -> None:
    """Apply the source generator's shard policy to existing whole-owner assets."""
    chunks = []
    replacements = {}
    for chunk in manifest.get("chunks", []):
        # Already partitioned source chunks use their canonical grouping.
        if chunk.get("layer") != "political" or chunk.get("lod") != "detail" or ".part." in chunk.get("id", ""):
            chunks.append(chunk)
            continue
        path = _local_data_path(app_root, str(chunk.get("url") or ""))
        if not path.is_relative_to((manifest_path.parent / "chunks").resolve()):
            raise ValueError("Political detail chunk escapes its scenario chunks directory")
        if path.suffix == ".gz":
            chunks.append(chunk)
            continue
        raw = path.read_bytes()
        payload = json.loads(raw)
        # Preserve additional collection metadata by retaining such a collection
        # intact; canonical political detail collections have only these keys.
        if payload.get("type") != "FeatureCollection" or set(payload) != {"type", "features"}:
            chunks.append(chunk)
            continue
        entries = [(str((feature.get("properties") or {}).get("id") or feature.get("id") or ""),
                    feature, feature_bounds(feature)) for feature in payload["features"]]
        if any(not entry[0] for entry in entries) or len({entry[0] for entry in entries}) != len(entries):
            raise ValueError(f"Political detail feature IDs are missing or duplicate: {path}")
        tokens = dict(zip((entry[0] for entry in entries), _raw_feature_tokens(raw), strict=True))
        shards = partition_political_detail_features(entries,
            feature_compact_sizes={fid: len(token) for fid, token in tokens.items()}, prevalidated_json=True)
        if len(shards) <= 1:
            chunks.append(chunk)
            continue
        owner = chunk.get("owner_code") or (chunk.get("country_codes") or [""])[0]
        if not owner:
            raise ValueError(f"Political detail owner is missing: {path}")
        ids = political_detail_chunk_ids(owner, len(shards))
        replacements[chunk["id"]] = ids
        for chunk_id, shard in zip(ids, shards, strict=True):
            shard_path = path.with_name(chunk_id + ".json")
            # Keep source ordering inside each shard as well as exact tokens.
            selected = {entry[0] for entry in shard}
            shard = [entry for entry in entries if entry[0] in selected]
            shard_raw = b'{"type":"FeatureCollection","features":[' + b','.join(tokens[entry[0]] for entry in shard) + b']}'
            shard_path.write_bytes(shard_raw)
            old_weight = max(int(chunk.get("cache_byte_size") or 0), source_sizes.get(path, len(raw)))
            source_sizes[shard_path.resolve()] = max(len(shard_raw), round(old_weight * len(shard_raw) / len(raw)))
            coord_count = sum(sum(1 for _ in geometry_coordinates(entry[1].get("geometry"))) for entry in shard)
            part_count = sum(geometry_part_count(entry[1].get("geometry")) for entry in shard)
            metadata = dict(chunk)
            metadata.update(id=chunk_id, url=shard_path.relative_to(app_root).as_posix(), owner_code=owner,
                            country_codes=[owner], feature_count=len(shard), coord_count=coord_count, part_count=part_count,
                            estimated_path_cost=coord_count + 8 * part_count + 3 * len(shard),
                            bounds=[min(entry[2][0] for entry in shard), min(entry[2][1] for entry in shard),
                                    max(entry[2][2] for entry in shard), max(entry[2][3] for entry in shard)],
                            feature_bounds=[entry[2] for entry in shard])
            metadata.pop("cache_byte_size", None)
            chunks.append(metadata)
    manifest["chunks"] = chunks
    if replacements:
        _update_chunk_references(manifest_path.parent, chunks, replacements)


def _update_chunk_references(folder: Path, chunks: list[dict], replacements: dict) -> None:
    meta_path = folder / "runtime_meta.json"
    if meta_path.is_file():
        meta = json.loads(meta_path.read_bytes())
        counts = {}
        for chunk in chunks:
            layer = chunk.get("layer", "")
            counts[layer] = counts.get(layer, 0) + 1
        meta.update(total_chunk_count=len(chunks), political_chunk_count=counts.get("political", 0), layer_chunk_counts=counts)
        if "scenario_atlantropa_chunk_count" in meta:
            meta["scenario_atlantropa_chunk_count"] = counts.get("scenario_atlantropa", 0)
        _write_json(meta_path, meta)
    context_path = folder / "context_lod.manifest.json"
    if context_path.is_file():
        context = json.loads(context_path.read_bytes())
        for entries in context.get("layers", {}).values():
            for entry in entries:
                entry["chunk_ids"] = [new for old in entry.get("chunk_ids", []) for new in replacements.get(old, [old])]
            entries[:] = [entry for entry in entries if entry["chunk_ids"]]
        _write_json(context_path, context)


def _pack_scenario_support(app_root: Path, excluded: set[Path]) -> tuple[int, int]:
    """Compress only chunked scenarios' registered, gzip-aware JSON inputs."""
    files = {
        "mesh_pack_url": "mesh_pack.json",
        "detail_chunk_manifest_url": "detail_chunks.manifest.json",
        "runtime_bootstrap_topology_url": "runtime_topology.bootstrap.topo.json",
        "startup_topology_url": "runtime_topology.bootstrap.topo.json",
    }
    count = savings = 0
    for manifest_path in sorted((app_root / "data/scenarios").glob("*/manifest.json")):
        manifest = json.loads(manifest_path.read_bytes())
        if not manifest.get("detail_chunk_manifest_url"):
            continue
        folder = manifest_path.parent
        references = [manifest_path, *sorted(folder.glob("startup.bundle.*.json"))]
        if any(path.resolve() in excluded for path in references):
            continue
        replacements = {}
        for field, filename in files.items():
            path = folder / filename
            url = path.relative_to(app_root).as_posix()
            if manifest.get(field) != url or not path.is_file() or path.resolve() in excluded:
                continue
            decoded_size, encoded = gzip_published_json(path)
            count += 1
            savings += decoded_size - len(encoded)
            replacements[json.dumps(url).encode()] = json.dumps(url + ".gz").encode()
        # Both languages embed the same manifest subset. Only replace complete
        # URL tokens, retaining the original coordinate and source numbers.
        if replacements:
            for path in references:
                raw = path.read_bytes()
                for original, packed in replacements.items():
                    raw = raw.replace(original, packed)
                path.write_bytes(raw)
    return count, savings


def _refresh_scenario_source_hashes(app_root: Path) -> None:
    for manifest_path in sorted((app_root / "data/scenarios").glob("*/manifest.json")):
        manifest = json.loads(manifest_path.read_bytes())
        source = manifest.get("source")
        if not isinstance(source, dict):
            continue
        paths = {
            "base_topology_sha256": app_root / "data/europe_topology.json",
            "runtime_bootstrap_topology_sha256": manifest_path.parent / "runtime_topology.bootstrap.topo.json",
            "detail_chunk_manifest_sha256": manifest_path.parent / "detail_chunks.manifest.json",
            "countries_sha256": manifest_path.parent / "countries.json",
            "owners_sha256": manifest_path.parent / "owners.by_feature.json",
            "cores_sha256": manifest_path.parent / "cores.by_feature.json",
        }
        for field, key in [
            ("detail_chunk_manifest_url", "detail_chunk_manifest_sha256"),
            ("runtime_bootstrap_topology_url", "runtime_bootstrap_topology_sha256"),
            ("startup_topology_url", "runtime_bootstrap_topology_sha256"),
        ]:
            url = str(manifest.get(field) or "")
            if url.endswith(".json.gz") and url.removesuffix(".gz") == paths[key].relative_to(app_root).as_posix():
                paths[key] = _local_data_path(app_root, url)
        runtime_url = str(manifest.get("runtime_topology_url") or "").strip()
        if runtime_url and not runtime_url.endswith(".pgeom.gz"):
            paths["runtime_topology_sha256"] = _local_data_path(app_root, runtime_url)
        hashes = {key: hashlib.sha256(path.read_bytes()).hexdigest() for key, path in paths.items() if path.is_file()}
        # Replace only digest string tokens. Geometry and numeric tokens in the
        # startup bundle stay byte exact, including beyond float precision.
        for path in [manifest_path, *sorted(manifest_path.parent.glob("startup.bundle.*.json"))]:
            raw = path.read_bytes()
            for key, digest in hashes.items():
                pattern = rb'("' + key.encode('ascii') + rb'":")[a-fA-F0-9]{64}(")'
                raw = re.sub(pattern, lambda match: match[1] + digest.encode('ascii') + match[2], raw)
            path.write_bytes(raw)


def pack_published_runtime_data(app_root: Path, *, byte_exact_paths=()) -> dict:
    """Compact JSON, gzip registered chunks, and refresh delivery integrity records.

    This operates only on a freshly copied artifact. Source provenance fields in
    catalogs/build snapshots are intentionally retained; delivery manifests are
    refreshed. Cache weights retain the pre-encoding source size, which was the
    existing retention policy, independently of the new transfer size.
    """
    app_root = app_root.resolve()
    data_root = app_root / "data"
    excluded = {(app_root / path).resolve() for path in byte_exact_paths}
    source_sizes = {}
    compacted_count = 0
    whitespace_saved = 0
    for path in sorted(data_root.rglob("*")):
        if not path.is_file() or path.suffix not in _JSON_SUFFIXES or path.resolve() in excluded:
            continue
        source_size, compact_size = _compact_json_file(path)
        source_sizes[path.resolve()] = source_size
        if compact_size != source_size:
            compacted_count += 1
            whitespace_saved += source_size - compact_size

    manifests = sorted((data_root / "scenarios").glob("*/detail_chunks.manifest.json"))
    folded_count = sum(_prune_folded_details(app_root, path, excluded) for path in manifests)
    geometry_normalization = normalize_published_geometry(app_root, byte_exact_paths=excluded)
    chunk_count = 0
    gzip_saved = 0
    delta_stats = []
    for manifest_path in manifests:
        manifest = json.loads(manifest_path.read_bytes())
        _partition_published_details(app_root, manifest_path, manifest, source_sizes)
        rounding = round_published_political_chunks(app_root, manifest_path, manifest, excluded)
        if rounding:
            geometry_normalization.append(rounding)
        delta = pack_political_detail_deltas(app_root, manifest_path, manifest, excluded)
        if delta:
            delta_stats.append(delta)
        binary = pack_political_base_chunks(app_root, manifest_path, manifest, excluded)
        chunk_count += binary["gzip_chunk_count"]
        gzip_saved += binary["gzip_saved_bytes"]
        chunks_dir = (manifest_path.parent / "chunks").resolve()
        referenced_paths = set()
        for chunk in manifest.get("chunks", []):
            url = str(chunk.get("url") or "")
            path = _local_data_path(app_root, url)
            # Only registered scenario chunks are migrated. Unrelated resource
            # contracts and author-side manifests retain their current URLs.
            if not path.is_relative_to(chunks_dir):
                raise ValueError(f"Chunk URL is outside its scenario chunks directory: {url}")
            if path.suffix == ".gz":
                referenced_paths.add(path)
                continue
            if path.suffix not in _JSON_SUFFIXES or not path.is_file():
                raise ValueError(f"Missing or unsupported published chunk: {url}")
            decoded_size, encoded = gzip_published_json(path)
            encoded_path = path.with_name(path.name + ".gz")
            chunk.update(
                url=url + ".gz", encoding="gzip", byte_size=len(encoded),
                decoded_byte_size=decoded_size,
                cache_byte_size=max(int(chunk.get("cache_byte_size") or 0), source_sizes.get(path, decoded_size)),
                sha256=hashlib.sha256(encoded).hexdigest(),
            )
            referenced_paths.add(encoded_path)
            chunk_count += 1
            gzip_saved += decoded_size - len(encoded)
        _write_json(manifest_path, manifest)
        # Old whole-owner files may remain after a scoped source rebuild. Only
        # copied generated chunks are pruned, never anything in source data/.
        for path in chunks_dir.glob("*"):
            if path.is_file() and path.resolve() not in referenced_paths and (
                path.suffix in _JSON_SUFFIXES or path.name.endswith(".json.gz")
            ):
                path.unlink()

    standalone = pack_standalone_political_topologies(app_root, excluded)
    support_count, support_saved = _pack_scenario_support(app_root, excluded)
    _refresh_scenario_source_hashes(app_root)

    # Existing startup sidecars must exactly match any newly compacted plain
    # payload. Keep the plain startup fallback until its contract is migrated.
    for path in sorted(data_root.rglob("*.json.gz")):
        # A compressed canonical runtime is a source, not a regenerated sidecar.
        if path.name == "runtime_topology.topo.json.gz":
            continue
        plain = path.with_suffix("")
        if plain.is_file() and plain.resolve() not in excluded:
            path.write_bytes(portable_gzip_bytes(plain.read_bytes()))

    packed_urls = _pack_population_data(app_root)
    registry_path = data_root / "runtime_asset_registry.json"
    shared = pack_shared_topologies(app_root, excluded) if registry_path.is_file() else {}
    if registry_path.is_file():
        packed_urls.update(pack_shared_json(app_root, excluded))
    if (packed_urls or shared) and registry_path.is_file():
        registry = json.loads(registry_path.read_bytes())
        if shared:
            registry["topology_delivery_v2"] = shared
        if packed_urls:
            _update_registry_urls(registry, packed_urls)
        _write_json(registry_path, registry)

    catalog_path = data_root / "CATALOG.json"
    if packed_urls and catalog_path.is_file():
        catalog = json.loads(catalog_path.read_bytes())
        for entry in catalog["entries"]:
            if entry["url"] in packed_urls:
                entry["url"] += ".gz"
                output_key = entry["url"].removeprefix("data/")
                if not entry.get("key") or entry["key"].startswith("manifest_output:"):
                    entry["key"] = f"manifest_output:{output_key}"
                entry["hashRef"] = f"data/manifest.json::outputs::{output_key}::sha256"
        _write_json(catalog_path, catalog)

    manifest_path = data_root / "manifest.json"
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_bytes())
        if shared:
            manifest.setdefault("runtime_asset_registry", {})["topology_delivery_v2"] = shared
            for variant in shared.values():
                manifest.setdefault("outputs", {})[variant["url"].removeprefix("data/")] = {
                    "type": "topology", "role": "shared_topology_delivery", "encoding": "gzip",
                    "data_format": variant["data_format"],
                }
        if packed_urls:
            _update_registry_urls(manifest.setdefault("runtime_asset_registry", {}), packed_urls)
            outputs = manifest.get("outputs", {})
            for url in sorted(packed_urls):
                key = url.removeprefix("data/")
                if key in outputs:
                    outputs[key + ".gz"] = outputs.pop(key)
        for name, record in manifest.get("outputs", {}).items():
            path = _local_data_path(app_root, "data/" + name)
            if not path.is_file() or not isinstance(record, dict):
                continue
            raw = path.read_bytes()
            record.update(size_bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest())
        _write_json(manifest_path, manifest)
    return {"compacted_files": compacted_count, "whitespace_saved_bytes": whitespace_saved,
            "gzip_support_count": support_count, "gzip_support_saved_bytes": support_saved,
            "gzip_chunk_count": chunk_count, "gzip_saved_bytes": gzip_saved,
            "geometry_normalization": geometry_normalization,
            "folded_chunk_count": folded_count, "political_detail_deltas": delta_stats,
            "standalone_political_topologies": standalone, "shared_topologies": shared}
