"""Build optional, project-editable opening rosters from installed scenario sources."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.build_era_railways import PROFILES
from tools.division_locations import build_position_models, locate_roster
from tools.division_roster import read_roster

SCENARIOS = ("hoi4_1936", "hoi4_1939", "tno_1962")
TARGET = ROOT / "data/operational_presets/divisions"
REPORTS = ROOT / ".runtime/reports/generated/division-rosters"
LEVELS = ("theater", "army_group", "army", "corps")
BASE_PROFILE = "no_optional_dlc"
EXPANDED_PROFILE = "expanded"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def build_pack(scenario_id, cutoff, rows, *, dlc_profile=BASE_PROFILE):
    """Materialize verified parent chains once and retain unresolved divisions in reserve."""
    names = defaultdict(list)
    commands = {}
    divisions = []
    seen = set()
    for row in rows:
        key = row["id"]
        if key in seen:
            raise ValueError(f"Duplicate division ID: {key}")
        seen.add(key)
        tag = row["nationTag"]
        level_index = -1
        parent_id = ""
        for entry in row.get("commandPath", ()):
            level = entry["level"]
            if LEVELS.index(level) <= level_index or not entry["label"].strip():
                raise ValueError(f"Invalid command path: {key}")
            level_index = LEVELS.index(level)
            label = entry["label"].strip()
            commander = entry.get("commander", "").strip()
            path = json.dumps([scenario_id, tag, parent_id, level, label], ensure_ascii=False)
            hq_id = "hq_" + hashlib.sha256(path.encode("utf-8")).hexdigest()[:20]
            commands[hq_id] = {
                "id": hq_id, "nationTag": tag, "label": label, "level": level,
                "parentId": parent_id, "commander": commander, "source": "roster", "generated": False,
            }
            parent_id = hq_id

        anchor = None
        if row["locationSource"] != "unresolved":
            anchor = {field: row[field] for field in ("lon", "lat", "featureId")}
            if not anchor["featureId"] or not (-180 <= anchor["lon"] <= 180 and -90 <= anchor["lat"] <= 90):
                raise ValueError(f"Invalid division position: {key}")
        origin = {field: row[field] for field in ("provinceId", "sourceFile", "nameSource", "locationSource")}
        for field in ("region", "locationIssue"):
            if row.get(field):
                origin[field] = row[field]
        division = {
            "id": key, "nationTag": tag, "label": row["label"], "presetId": row["presetId"],
            "anchor": anchor, "hqId": parent_id, "frontId": "",
            "origin": {"scenarioId": scenario_id, **origin},
        }
        divisions.append(division)
        names[tag, row["label"].strip().casefold()].append(division)
    for group in names.values():
        if len(group) > 1:
            for index, unit in enumerate(sorted(group, key=lambda unit: unit["id"]), 1):
                unit["origin"]["displayOrdinal"] = index
    if not divisions:
        raise ValueError(f"No opening divisions for {scenario_id}")
    return {"version": 1, "scenarioId": scenario_id, "bookmarkDate": cutoff, "dlcProfile": dlc_profile,
            "headquarters": list(commands.values()), "divisions": divisions}


def add_chinese_names(pack):
    """Apply the same display rules used for projects saved before aliases were bundled."""
    script = """
        import { readFileSync } from 'node:fs';
        import { withChineseRosterLabels } from './js/core/divisions/names.js';
        const pack = JSON.parse(readFileSync(0, 'utf8'));
        process.stdout.write(JSON.stringify(withChineseRosterLabels(pack)));
    """
    result = subprocess.run(
        ["node", "--experimental-default-type=module", "--input-type=module", "--eval", script],
        input=json.dumps(pack, ensure_ascii=False), capture_output=True, text=True, encoding="utf-8",
        cwd=ROOT, check=True,
    )
    return json.loads(result.stdout)


def build_scenario(scenario_id, root, positions, dlc_profile=BASE_PROFILE):
    folder = ROOT / "data/scenarios" / scenario_id
    countries = read_json(folder / "countries.json")["countries"]
    cutoff = read_json(folder / "manifest.json")["bookmark_date"]
    roster, source_audit = read_roster(root, scenario_id, countries, cutoff, dlc_profile=dlc_profile)
    located, geo_audit = locate_roster(scenario_id, roster, positions)
    pack = add_chinese_names(build_pack(scenario_id, cutoff, located, dlc_profile=dlc_profile))
    chain_counts = Counter(row["nationTag"] for row in pack["divisions"] if row["hqId"])
    audit = {
        "scenarioId": scenario_id, "roster": source_audit, "positions": geo_audit,
        "headquarters": len(pack["headquarters"]), "withCommandByNation": dict(sorted(chain_counts.items())),
        "nameDisplay": {
            "divisionsWithChineseAlias": sum("labelZh" in unit for unit in pack["divisions"]),
            "headquartersWithChineseAlias": sum("labelZh" in hq for hq in pack["headquarters"]),
            "divisionsWithDisplayOrdinal": sum("displayOrdinal" in unit["origin"] for unit in pack["divisions"]),
        },
    }
    return pack, audit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, default=Path(
        "C:/Program Files (x86)/Steam/steamapps/common/Hearts of Iron IV"))
    parser.add_argument("--mod-root", type=Path, default=Path(PROFILES["tno"]["mod_root"]))
    parser.add_argument("--scenario", choices=SCENARIOS, action="append")
    parser.add_argument("--check", action="store_true", help="Compare with checked-in rosters without replacing them.")
    args = parser.parse_args()
    scenarios = args.scenario or SCENARIOS
    models = build_position_models(args.source_root, args.mod_root if "tno_1962" in scenarios else None)
    reports = []
    for scenario_id in scenarios:
        root = args.mod_root if scenario_id == "tno_1962" else args.source_root
        profiles = (BASE_PROFILE,) if scenario_id == "tno_1962" else (BASE_PROFILE, EXPANDED_PROFILE)
        for profile in profiles:
            name = scenario_id + (".expanded" if profile == EXPANDED_PROFILE else "")
            pack, audit = build_scenario(scenario_id, root, models[scenario_id], profile)
            blob = (json.dumps(pack, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
            reports.append((name, blob, audit))
            print(name, audit["roster"]["divisionCount"], "divisions,",
                  audit["headquarters"], "headquarters,", audit["positions"]["countsBySource"], flush=True)
    REPORTS.mkdir(parents=True, exist_ok=True)
    if not args.check:
        TARGET.mkdir(parents=True, exist_ok=True)
    for name, blob, audit in reports:
        (REPORTS / f"{name}.json").write_bytes(
            (json.dumps(audit, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode())
        path = TARGET / f"{name}.json"
        if args.check:
            if not path.is_file() or path.read_bytes().replace(b"\r\n", b"\n") != blob:
                raise SystemExit(f"Out of date: {path}")
        else:
            path.write_bytes(blob)


if __name__ == "__main__":
    main()
