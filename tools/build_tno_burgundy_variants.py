"""Resolve the Burgundy inspector's alternative borders against the 1962 map.

The live country, source and two release catalogs must agree. Resolving
against actual opening owners avoids playing the old Alsace/Lorraine IDs
over German territory. This step never changes a scenario assignment.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.build_hoi4_releasable_catalog import normalize_preset_source
from tools.repair_scenario_capitals import read, write_if_changed

DATA = ROOT / "data"
DIRECTORY = DATA / "scenarios/tno_1962"
RULES = DATA / "scenario-rules/tno_1962.burgundy.json"
SOURCE = DATA / "releasables/tno_1962.internal.phase1.source.json"
CATALOG = DATA / "releasables/tno_1962.internal.phase1.catalog.json"


def resolve_variants(rules, owners, districts):
    footprints = {}
    result = []
    for record in rules["variants"]:
        spec = deepcopy(record)
        key = spec["id"]
        base = spec.pop("extends", None)
        ids = set(footprints[base]) if base else set()
        for tag in spec.pop("owners", []):
            ids.update(fid for fid, owner in owners.items() if owner == tag)
        for tag, groups in spec.pop("districts", {}).items():
            for group in groups:
                ids.update(districts[tag]["districts"][group]["feature_ids"])
        ids.update(spec.pop("features", []))
        illegal = [fid for fid in ids if owners.get(fid) not in {"BRG", rules["boundary_remainder_tag"]}]
        if illegal:
            raise ValueError(f"{key}: unavailable or third-country parcels {sorted(illegal)}")
        if not ids or key in footprints or ids in footprints.values():
            raise ValueError(f"{key}: empty or duplicate border")
        footprints[key] = ids
        result.append({**spec, "preset_source": {"type": "feature_ids", "feature_ids": sorted(ids)}})
    if footprints[rules["default_boundary_variant_id"]] != {fid for fid, owner in owners.items() if owner == "BRG"}:
        raise ValueError("Burgundy's default variant must match its starting owner set")
    if not (footprints["current_tno_initial"] < footprints["tno_1962_opening"]
            < footprints["fbw_expanded"] < footprints["early_maximum"]):
        raise ValueError("Unexpected Burgundy border progression")
    return result


def apply_variants(*, check=False):
    rules = read(RULES)
    variants = resolve_variants(rules, read(DIRECTORY / "owners.by_feature.json")["owners"],
                                read(DIRECTORY / "district_groups.manual.json")["tags"])
    default_id = rules["default_boundary_variant_id"]
    default = next(v for v in variants if v["id"] == default_id)
    print(", ".join(f"{v['id']} {len(v['preset_source']['feature_ids'])}" for v in variants))
    changed = []
    for path in (SOURCE, CATALOG, DIRECTORY / "releasable_catalog.manual.json", DIRECTORY / "countries.json"):
        payload = read(path)
        is_country = "countries" in payload
        row = (payload["countries"]["BRG"] if is_country else
               next(entry for entry in payload["entries"] if entry["tag"] == "BRG"))
        row.update(default_boundary_variant_id=default_id, boundary_variants=deepcopy(variants),
                   boundary_remainder_tag=rules["boundary_remainder_tag"])
        if is_country:
            row.update(selected_boundary_variant_id=default_id, selected_boundary_variant_label=default["label"],
                       selected_boundary_variant_description=default["description"])
        else:
            row.update(notes=rules["notes"], preset_source=deepcopy(default["preset_source"]))
            if path != SOURCE:
                for target in [row, *row["boundary_variants"]]:
                    target["preset_source"] = normalize_preset_source(target["preset_source"])
                    target["resolved_feature_count_hint"] = len(target["preset_source"]["feature_ids"])
                payload["summary"]["entry_count"] = len(payload["entries"])
        if read(path) != payload:
            changed.append(path)
            if not check:
                write_if_changed(path, payload)
    return changed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    changes = apply_variants(check=args.check)
    print(", ".join(p.name for p in changes) or "OK")
    raise SystemExit(int(args.check and bool(changes)))
