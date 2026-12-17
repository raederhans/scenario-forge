"""Replay the reviewed 1962 assignments on the published, merged feature IDs.

Run before refining the political topology and rebuilding the districts,
capital markers, strategic layer and unification menus. Does not need a local
copy of the mod. Never resolve unknown owners by nearest distance.
"""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.contracts import sha256_json_stable
from map_builder.scenario_context import write_json_transaction
from tools.repair_scenario_capitals import read

DIRECTORY = ROOT / "data/scenarios/tno_1962"
RULES = ROOT / "data/scenario-rules/tno_1962.urals.json"


def reviewed_assignments(owners, cores, rules, splits=None):
    splits = splits or {}
    assignments = {}

    def assign(fid, tag):
        assignments[fid] = {"owner": tag, "controller": tag, "cores": [tag]}

    for change in rules["owner_changes"]:
        target = change["owner"]
        for fid in (child for key in change["feature_ids"] for child in splits.get(key, [key])):
            if fid in assignments or owners.get(fid) not in {change["previous"], target}:
                raise ValueError(f"Unexpected opening owner or duplicate assignment for {fid}: {owners.get(fid)}")
            if len(cores[fid]) != 1:
                raise ValueError(f"Multiple or missing claims on {fid}, review before changing")
            assign(fid, target)
    for fid, owner in owners.items():
        retired = rules["replace_legacy_cores"].get(owner, [])
        if fid not in assignments and len(cores[fid]) == 1 and cores[fid][0] in retired:
            assign(fid, owner)
    return assignments


def apply_review(*, check=False):
    names = ("owners.by_feature", "cores.by_feature", "scenario_manual_overrides",
             "scenario_mutations", "countries", "manifest")
    paths = {name: DIRECTORY / (name + ".json") for name in names}
    docs = {key: read(path) for key, path in paths.items()}
    rules = read(RULES)
    owners, cores = docs["owners.by_feature"]["owners"], docs["cores.by_feature"]["cores"]
    countries = docs["countries"]["countries"]
    manifest = docs["manifest"]
    splits = manifest.get("hierarchy_overrides", {}).get("feature_splits", {})
    assignments = reviewed_assignments(owners, cores, rules, splits)
    manual = docs["scenario_manual_overrides"]["assignments"]
    editor = docs["scenario_mutations"]["assignments_by_feature_id"]
    for fid, row in assignments.items():
        if row["owner"] not in countries:
            raise ValueError(f"Undeclared tag {row['owner']}")
        owners[fid], cores[fid] = row["owner"], row["cores"]
        manual[fid] = editor[fid] = row
    # Retire an old membership even if that tag has hand-edited districts.
    # The reviewed district build adds each changed ID to its new group.
    for tag, group in docs["scenario_mutations"]["district_groups"].items():
        for district in group["districts"].values():
            district["feature_ids"] = [
                fid for fid in district["feature_ids"]
                if fid not in assignments or owners[fid] == tag
            ]
    if "OUR" in owners.values() or any("OUR" in claims for claims in cores.values()):
        raise ValueError("The Orenburg–Ural Union is a possible union, not an opening participant")
    # Keep the old country tag for artwork, projects and a selectable union.
    countries["OUR"]["allow_zero_feature"] = True
    countries["OUR"]["notes"] = "Optional Orenburg–Ural Union. Orenburg and the Ural League start separately."
    for tag, state in rules["capital_states"].items():
        countries[tag]["capital_state_id"] = state
    counts = Counter(owners.values())
    for tag, record in countries.items():
        record["feature_count"] = counts[tag]
        if "controller_feature_count" in record:
            record["controller_feature_count"] = counts[tag]
    manifest["summary"].update(owner_count=len(counts), controller_count=len(counts))
    manifest["baseline_hash"] = sha256_json_stable(owners)
    for key in ("owners.by_feature", "cores.by_feature"):
        if "baseline_hash" in docs[key]:
            docs[key]["baseline_hash"] = manifest["baseline_hash"]
    changes = [(path, docs[name]) for name, path in paths.items() if read(path) != docs[name]]
    if changes and not check:
        write_json_transaction(changes)
    print("TNO 1962 ·", ", ".join(p.name for p, _ in changes) or "OK")
    return bool(changes)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    changed = apply_review(check=args.check)
    raise SystemExit(int(changed and args.check))
