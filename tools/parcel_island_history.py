"""Prepare restored historical island assignments and transfer strategic state accounting."""
from __future__ import annotations

from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass
import math
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from map_builder.json_source import read_json_source
from scenario_builder.hoi4.parser import parse_states
from scenario_builder.hoi4.strategic import (
    RESOURCE_KEYS, STRATEGIC_METRIC_KEYS, _add_metrics, _metric_summary,
    _resource_tier, _state_metric_values,
)

DATA = ROOT / "data"
RULE_PATH = DATA / "scenario-rules/parcel_island_ownership.json"
METRICS_RULE = "parcel_island_state_metrics.json"
HOI4_ROOT = Path("C:/Program Files (x86)/Steam/steamapps/common/Hearts of Iron IV")
TNO_ROOT = Path("C:/Program Files (x86)/Steam/steamapps/workshop/content/394360/2438003901")


def resolve_island_history(scenario_id, feature_id, iso2, rules=None):
    """Return the reviewed historical attribution, using explicit island IDs first."""
    if rules is None:
        rules = read_json_source(RULE_PATH)
    scenario = rules["scenarios"][scenario_id]
    row = scenario["features"].get(feature_id) or scenario["countries"].get(iso2)
    if row is None:
        raise ValueError(f"{scenario_id}: no reviewed ownership rule for {feature_id} ({iso2})")
    return deepcopy(row)


@dataclass(frozen=True)
class SnapshotState:
    state_id: int
    file_name: str
    owner_tag: str
    controller_tag: str
    core_tags: list[str]
    metrics: dict[str, float]

    @property
    def resources(self):
        return {resource: self.metrics[resource] for resource in RESOURCE_KEYS}


def source_metrics(state):
    return dict(state.metrics) if isinstance(state, SnapshotState) else _state_metric_values(state)


def metric_values(bucket):
    return {key: float(bucket.get(key, 0.0)) for key in STRATEGIC_METRIC_KEYS}


def sum_state_metrics(state_ids, states):
    result = {key: 0.0 for key in STRATEGIC_METRIC_KEYS}
    for sid in sorted(state_ids):
        _add_metrics(result, source_metrics(states[sid]))
    return result


def transfer_state_buckets(buckets, states, target_ids, *, pool_snapshot=None,
                           attribution="reviewed_island_state"):
    """Move a formerly pooled state's metrics into its own bucket exactly once.

    Source state files and published pooled amounts must agree. Previously anchored
    state buckets are reused verbatim. Infrastructure is a maximum rather than a sum.
    """
    new = set()
    pooled = defaultdict(set)
    for sid, state in states.items():
        if f"s{sid}" not in buckets:
            pooled[state.owner_tag].add(sid)
    remove = defaultdict(set)
    for sid in sorted(target_ids):
        state = states[sid]
        bucket_id = f"s{sid}"
        if bucket_id in buckets:
            if (buckets[bucket_id].get("state_id") != sid
                    or buckets[bucket_id].get("owner_tag") != state.owner_tag):
                raise ValueError(f"Existing bucket does not identify source state {sid}")
            continue
        remove[state.owner_tag].add(sid)
    for owner, state_ids in sorted(remove.items()):
        pool_id = f"pool:{owner}"
        pool = buckets.get(pool_id)
        if pool_snapshot is None:
            expected = sum_state_metrics(pooled[owner], states)
            updated = sum_state_metrics(pooled[owner] - state_ids, states)
        else:
            snapshot = pool_snapshot.get(owner)
            if snapshot is None or not state_ids <= set(snapshot["target_state_ids"]):
                raise ValueError(f"Source pool snapshot does not cover state changes for {owner}")
            initially_pooled = set(snapshot["target_state_ids"])
            remaining = {sid for sid in initially_pooled if f"s{sid}" not in buckets}

            def balance(still_pooled):
                values = dict(snapshot["initial_metrics"])
                for sid in initially_pooled - still_pooled:
                    metrics = source_metrics(states[sid])
                    for key in STRATEGIC_METRIC_KEYS:
                        if key != "infrastructure":
                            values[key] -= metrics[key]
                values["infrastructure"] = max(
                    [snapshot["other_infrastructure"], *(source_metrics(states[sid])["infrastructure"]
                                                         for sid in still_pooled)]
                )
                return values

            expected = balance(remaining)
            updated = balance(remaining - state_ids)
        actual = metric_values(pool or {})
        differences = {key: (actual[key], expected[key]) for key in expected
                       if not math.isclose(actual[key], expected[key], rel_tol=0, abs_tol=1e-8)}
        if pool is None or differences:
            raise ValueError(f"Source pool disagreement for {owner}: {differences}")
        pool.update(updated)
        for sid in sorted(state_ids):
            state = states[sid]
            buckets[f"s{sid}"] = {
                "state_id": sid, "owner_tag": owner, "attribution": attribution,
                **source_metrics(state),
            }
            new.add(sid)
    return new


def unmodeled_bucket(buckets, owner):
    """Unrepresented land has no game economy; keep it apart from other sovereign states."""
    key = f"island_unmodeled:{owner}"
    buckets.setdefault(key, {
        "owner_tag": owner, "attribution": "unmodeled_island",
        **{metric: 0.0 for metric in STRATEGIC_METRIC_KEYS},
    })
    return key


def repair_resource_points(payload, states, new_states, anchors, *, anchor_kind="reviewed_island"):
    """Redistribute resource markers of promoted states without counting them twice."""
    features = payload["features"]
    claimed = set()
    restored = []
    for feature in features:
        row = feature["properties"]
        sid = row.get("state_id")
        resource = row["resource"]
        if sid in anchors:
            claimed.add((sid, resource))
        if row.get("attribution") != "country_pooled":
            restored.append(feature)
            continue
        removed = new_states.intersection(row.get("state_ids", ()))
        if not removed:
            restored.append(feature)
            continue
        row["state_ids"] = sorted(set(row["state_ids"]) - new_states)
        row["amount"] = float(row["amount"]) - sum(float(states[sid].resources.get(resource, 0.0)) for sid in removed)
        if row["amount"] < -1e-9:
            raise ValueError(f"Resource points account more for {resource} than the recorded pool")
        if row["amount"] > 0:
            restored.append(feature)
    for sid, point in sorted(anchors.items()):
        state = states[sid]
        for resource in RESOURCE_KEYS:
            amount = float(state.resources.get(resource, 0.0))
            if amount > 0 and (sid, resource) not in claimed:
                restored.append({
                    "type": "Feature",
                    "properties": {"resource": resource, "amount": amount, "state_id": sid,
                                   "owner_tag": state.owner_tag, "anchor_kind": anchor_kind},
                    "geometry": {"type": "Point", "coordinates": list(point)},
                })
    maxima = {resource: 0.0 for resource in RESOURCE_KEYS}
    for feature in restored:
        row = feature["properties"]
        maxima[row["resource"]] = max(maxima[row["resource"]], float(row["amount"]))
    for feature in restored:
        row = feature["properties"]
        row["tier"] = _resource_tier(float(row["amount"]), maxima[row["resource"]])
    payload["features"] = restored


def prepare_island_history(directory, new_islands, *, data_dir=DATA, source_root=None, rules=None):
    """Return complete historical country/assignment/strategic updates, without writing files.

    new_islands is the 'restored' list produced by tools.restore_parcel_islands.
    Only appended parcels acquire new assignments. The caller can write the returned
    countries_payload and strategic payload before refreshing the scenario sidecars;
    the refresh must retain explicitly assigned valid strategic buckets.
    """
    directory = Path(directory)
    data_dir = Path(data_dir)
    scenario_id = directory.name
    if rules is None:
        rules = read_json_source(data_dir / "scenario-rules/parcel_island_ownership.json")
    config = rules["scenarios"][scenario_id]
    pool_snapshot = None
    if source_root is not None:
        source_root = Path(source_root)
        states = parse_states(source_root / "history/states", as_of_date=config["as_of"])
        if not states:
            raise ValueError(f"Historical state source is missing: {source_root}")
    else:
        snapshot = read_json_source(data_dir / "scenario-rules" / METRICS_RULE)["scenarios"][scenario_id]
        if (snapshot["source"], snapshot["as_of"]) != (config["source"], config["as_of"]):
            raise ValueError("Island state metric snapshot does not correspond to the ownership source")
        states = {int(sid): SnapshotState(int(sid), **row) for sid, row in snapshot["states"].items()}
        pool_snapshot = snapshot["pools"]
    countries_payload = deepcopy(read_json_source(directory / "countries.json"))
    countries = countries_payload["countries"]
    current_owners = read_json_source(directory / "owners.by_feature.json")["owners"]
    strategic = deepcopy(read_json_source(directory / "strategic_values.by_feature.json"))
    assignments = {}
    evidence = {}
    missing_countries = {}
    targets = set()
    anchors = {}
    if isinstance(new_islands, dict):
        new_islands = new_islands["restored"]
    for island in new_islands:
        if island.get("action", "append") != "append":
            continue
        fid = island["id"]
        if fid in assignments:
            raise ValueError(f"Duplicate restored island ID {fid}")
        rule = resolve_island_history(scenario_id, fid, island["country_code"], rules)
        sid = rule["state_id"]
        if sid is not None:
            state = states.get(sid)
            if (state is None or state.owner_tag != rule["source_owner"]
                    or state.controller_tag != rule["source_controller"]
                    or state.core_tags != rule["source_cores"]
                    or rule["evidence"] != "history/states/" + state.file_name):
                raise ValueError(f"Historical state source changed for {fid}: {sid}")
            targets.add(sid)
            anchor = island.get("anchor")
            if anchor and all(math.isfinite(v) for v in anchor):
                area = island.get("restored_km2", 0.0)
                if sid not in anchors or area > anchors[sid][0]:
                    anchors[sid] = (area, tuple(anchor))
        for tag in {rule["owner"], rule["controller"], *rule["cores"]}:
            if tag not in countries:
                meta = deepcopy(config["country_metadata"].get(tag))
                if meta is None:
                    raise ValueError(f"No reviewed country metadata for {tag}")
                countries[tag] = meta
                missing_countries[tag] = meta
        if fid in current_owners and current_owners[fid] != rule["owner"]:
            raise ValueError(f"Existing island assignment differs for {fid}")
        assignments[fid] = {key: deepcopy(rule[key]) for key in ("owner", "controller", "cores")}
        evidence[fid] = rule
    alliances = countries_payload.get("alliances", {})
    alliance_counts = Counter(row["alliance"] for row in countries.values() if row.get("alliance"))
    if set(alliance_counts) - set(alliances):
        raise ValueError("New country refers to an undeclared alliance")
    for key, alliance in alliances.items():
        alliance["member_count"] = alliance_counts[key]

    buckets = strategic["buckets"]
    links = strategic["bucket_by_feature"]
    new_states = transfer_state_buckets(buckets, states, targets, pool_snapshot=pool_snapshot)
    missing_state_features = []
    new_feature_count = sum(fid not in links for fid in evidence)
    for fid, rule in evidence.items():
        sid = rule["state_id"]
        if sid is None:
            links[fid] = unmodeled_bucket(buckets, rule["owner"])
            missing_state_features.append(fid)
        else:
            links[fid] = f"s{sid}"
    # Explicitly reviewed old members of an island state which are on unrelated,
    # unmapped territory. Correct only when the actual island is being restored.
    remapped_previous = {}
    for fid, previous in config.get("previous_bucket_misassignments", {}).items():
        sid = int(previous[1:])
        if sid in targets and links.get(fid) == previous:
            owner = current_owners[fid]
            destination = unmodeled_bucket(buckets, owner)
            links[fid] = destination
            remapped_previous[fid] = {"previous": previous, "new": destination}
    repair_resource_points(strategic["resource_points"], states, new_states,
                           {sid: point for sid, (_, point) in anchors.items()})
    strategic["metrics"] = _metric_summary(buckets)
    diagnostics = strategic.setdefault("diagnostics", {})
    if "feature_centroid_count" in diagnostics:
        diagnostics["feature_centroid_count"] += new_feature_count
    diagnostics["resource_point_count"] = len(strategic["resource_points"]["features"])
    diagnostics["reviewed_island_state_bucket_count"] = sum(
        row.get("attribution") == "reviewed_island_state" for row in buckets.values()
    )
    return {
        "countries": missing_countries, "countries_payload": countries_payload,
        "assignments": assignments, "strategic": strategic, "evidence": evidence,
        "report": {
            "scenario": scenario_id, "restored_features": len(assignments),
            "new_countries": sorted(missing_countries), "state_bucket_count": len(targets),
            "promoted_state_ids": sorted(new_states), "unmodeled_feature_ids": sorted(missing_state_features),
            "remapped_previous": remapped_previous,
        },
    }
