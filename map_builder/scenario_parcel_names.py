"""Resolve reviewed town names and their distinct, paintable river banks."""
from __future__ import annotations

import json
from pathlib import Path

HOI4 = ("hoi4_1936", "hoi4_1939")
TNO = "tno_1962"
RCW = "rcw_1919"
RULES = Path(__file__).resolve().parents[1] / "data/scenario-rules/parcel_names.json"
BANKS = {
    "WEST": ("West bank", "西岸"),
    "EAST": ("East bank", "东岸"),
    "NORTH": ("North bank", "北岸"),
    "SOUTH": ("South bank", "南岸"),
    "LEFT": ("Left bank", "左岸"),
    "PRAGA": ("Praga (right bank)", "普拉加（右岸）"),
}


def period_label(rule, scenario_id):
    if scenario_id in rule:
        return rule[scenario_id]
    if scenario_id in HOI4 and "hoi4" in rule:
        return rule["hoi4"]
    if scenario_id in (*HOI4, RCW) and "through_1939" in rule:
        return rule["through_1939"]
    return rule.get("default")


def reviewed_labels(scenario_id, feature_ids, *, rules=None):
    """Return separate parcel names, marker names and absent settlements.

    A city may still exist after a district has been merged or divided. Only a
    reviewed bank suffix inherits a name. A remainder, lake or coastal split
    needs an entry of its own.
    """
    if rules is None:
        rules = json.loads(RULES.read_text(encoding="utf-8"))["features"]
    labels, towns, hidden = {}, {}, set()
    resolved = {fid: period_label(row, scenario_id) for fid, row in rules.items()}
    for fid, row in rules.items():
        city_id = row.get("city_id")
        if not city_id or not resolved[fid]:
            continue
        if scenario_id in row.get("hidden_in", ()) or (row.get("hide_through_1939") and scenario_id in (*HOI4, RCW)):
            hidden.add(city_id)
        else:
            towns[city_id] = resolved[fid]
    for fid in feature_ids:
        if fid in resolved:
            if resolved[fid]:
                labels[fid] = resolved[fid]
            continue
        parent, _, side = fid.rpartition("__SPLIT_")
        if side in BANKS and resolved.get(parent):
            en, zh = BANKS[side]
            city = resolved[parent]
            labels[fid] = {"en": f"{city['en']} · {en}", "zh": f"{city['zh']} · {zh}"}
    return labels, towns, hidden


def update_geo_names(geo, labels, *, raw_keys=False):
    """Keep older materializations of a reviewed key consistent with its alias."""
    for fid, label in labels.items():
        if fid.startswith("id::CITY::"):
            geo[fid] = label
            continue
        stable = "id::" + fid
        if raw_keys or fid in geo:
            geo[fid] = label
        if stable in geo or (not raw_keys and fid not in geo):
            geo[stable] = label
