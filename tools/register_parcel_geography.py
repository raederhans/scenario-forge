#!/usr/bin/env python3
"""Register reviewed geographic parent/country supplements after parcel publication."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.json_source import read_json_source
from map_builder.quick_fill_hierarchy import build_quick_fill_metadata, load_crosswalk, load_feature_merge_members
from map_builder.quick_fill_supplements import (
    build_scope_geography_metadata, repair_macao_geographic_parent, repair_russian_groups,
    repair_shared_parents, russian_parent_rule, topology_properties,
)
from map_builder.quick_fill_country_groups import known_source_properties, update_country_catalogs
from map_builder.scenario_context import write_json_transaction


def register(data_dir):
    hierarchy_path = data_dir / "hierarchy.json"
    blank_path = data_dir / "scenarios" / "blank_base" / "countries.json"
    modern_path = data_dir / "scenarios" / "modern_world" / "countries.json"
    hierarchy = read_json_source(hierarchy_path)
    blank = read_json_source(blank_path)
    modern = read_json_source(modern_path)
    repair_russian_groups(hierarchy, russian_parent_rule(data_dir))
    repair_shared_parents(hierarchy)
    base = topology_properties(data_dir / "europe_topology.runtime_political_v1.json")
    repair_macao_geographic_parent(hierarchy, base)
    metadata = build_quick_fill_metadata(hierarchy, list(base.values()), load_crosswalk(data_dir),
                                         load_feature_merge_members(data_dir), data_dir=data_dir)
    scopes = build_scope_geography_metadata(hierarchy, metadata, data_dir)
    if scopes:
        metadata["scope_groups"] = scopes
    hierarchy["quick_fill"] = metadata
    blank_properties = topology_properties(data_dir / "scenarios" / "blank_base" / "runtime_topology.topo.json")
    report = update_country_catalogs(hierarchy, blank, modern, blank_properties,
                                     known_source_properties(data_dir), data_dir)
    report["scope_groups"] = {scope: {"parents": len(record.get("groups", {})),
                                      "parent_members": sum(len(row["feature_ids"]) for row in record.get("groups", {}).values()),
                                      "levels": len(record.get("levels", {})),
                                      "removed": len(record.get("remove_ids", [])),
                                      "no_parent_codes": record.get("no_parent_codes", [])}
                              for scope, record in scopes.items()}
    return [(hierarchy_path, hierarchy), (blank_path, blank), (modern_path, modern)], report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args()
    payloads, report = register(args.root / "data")
    if args.write:
        write_json_transaction(payloads)
    if args.check:
        stale = [str(path) for path, payload in payloads if read_json_source(path) != payload]
        if stale:
            raise SystemExit("Stale parcel geographic registration: " + ", ".join(stale))
    if args.output_dir:
        for path, payload in payloads:
            target = args.output_dir / path.relative_to(args.root / "data")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
