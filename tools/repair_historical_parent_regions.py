"""Replay reviewed historical parent-region repairs after political geometry updates."""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from pathlib import Path
import re

from map_builder.json_source import read_json_source

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RULE_PATH = DATA / "scenario-rules/historical_parent_region_repairs.json"
ISLAND_RULE_PATH = DATA / "scenario-rules/parcel_island_ownership.json"


def expand_active_ids(feature_id, owners, splits, seen=None):
    """Resolve retired source IDs to their surviving scenario descendants."""
    if feature_id in owners:
        return [feature_id]
    seen = set() if seen is None else seen
    if feature_id in seen:
        raise ValueError(f"Cycle in feature split lineage: {feature_id}")
    seen.add(feature_id)
    members = []
    for child in splits.get(feature_id, []):
        members.extend(expand_active_ids(child, owners, splits, seen))
    seen.remove(feature_id)
    return sorted(set(members))


def membership_index(tags):
    index = {}
    for tag, entry in tags.items():
        for gid, group in entry["districts"].items():
            for fid in group["feature_ids"]:
                if fid in index:
                    raise ValueError(f"Duplicate historical parent membership {fid}: {index[fid]}")
                index[fid] = tag, gid
    return index


def add_member(tags, index, owner, gid, name_en, name_zh, fid):
    tag = tags.setdefault(owner, {"tag": owner, "districts": {}})
    group = tag["districts"].setdefault(gid, {
        "district_id": gid, "name_en": name_en, "name_zh": name_zh, "feature_ids": [],
    })
    current = index.get(fid)
    if current and current != (owner, gid):
        raise ValueError(f"Parent must be removed before moving {fid}")
    if fid not in group["feature_ids"]:
        group["feature_ids"].append(fid)
    index[fid] = owner, gid


def group_names(tags, owner, gid, default_en, default_zh):
    group = (tags.get(owner) or {}).get("districts", {}).get(gid, {})
    return group.get("name_en", default_en), group.get("name_zh", default_zh)


def state_parent(tags, owner, state_id, labels):
    gid = f"state_{state_id}"
    label = labels.get(str(state_id))
    existing = (tags.get(owner) or {}).get("districts", {}).get(gid)
    if existing:
        return gid, existing["name_en"], existing["name_zh"]
    if label:
        return gid, label["name_en"], label["name_zh"]
    return None


def restored_island_group_id(feature_id):
    token = re.sub(r"[^a-z0-9]", "_", feature_id.lower()).strip("_")
    return "island_" + token[-48:]


def restored_island_names(feature_id, names_by_id, fallback):
    # The final topology incorporates reviewed names and coordinates for
    # unnamed islets. Restoration reports may still carry a generic source
    # name shared by many unrelated islands.
    names = names_by_id.get(feature_id)
    if isinstance(names, dict):
        en = names.get("en") or fallback
        return en, names.get("zh") or en
    en = names or fallback
    return en, en


def normalize_groups(tags):
    for tag in list(tags):
        districts = tags[tag]["districts"]
        for gid in list(districts):
            group = districts[gid]
            if not group["feature_ids"]:
                del districts[gid]
            else:
                group["feature_ids"] = sorted(set(group["feature_ids"]))
        if not districts:
            del tags[tag]


def apply_tno_parent_repairs(payload, owners, *, rules, splits=None,
                             restoration_report=None, strategic=None,
                             geographic_codes=None, names_by_id=None,
                             island_rules=None, countries=None):
    """Return repaired groups, changed tags/regions, and an audit report.

    The caller may already have expanded its saved groups through split
    lineages. Explicit reviewed parent assignments take precedence; new
    detached islands then inherit the repaired host group or reviewed state.
    """
    result = deepcopy(payload)
    tags = result["tags"]
    index = membership_index(tags)
    splits = {} if splits is None else splits
    strategic = {} if strategic is None else strategic
    geographic_codes = {} if geographic_codes is None else geographic_codes
    names_by_id = {} if names_by_id is None else names_by_id
    countries = {} if countries is None else countries
    island_rules = {"countries": {}, "features": {}} if island_rules is None else island_rules
    labels = rules.get("island_state_labels", {})
    moved, skipped, inherited, supplemented = [], [], [], []
    affected = defaultdict(set)
    original_tag_set = set(tags)
    restored = (restoration_report or {}).get("restored", [])
    restored_ids = {record["id"] for record in restored}
    reviewed_assignments = {rule["feature_id"]: rule for rule in rules["moves"]}

    for rule in rules["moves"]:
        feature_id = rule["feature_id"]
        owner, old, new = rule["owner"], rule["from_group"], rule["to_group"]
        descendants = expand_active_ids(feature_id, owners, splits)
        if not descendants:
            skipped.append({"id": feature_id, "reason": "no_active_descendant"})
            continue
        for fid in descendants:
            leaf_rule = reviewed_assignments.get(fid) if fid != feature_id else None
            leaf_transition = (leaf_rule or {}).get("owner_transition")
            if leaf_transition and owners[fid] == leaf_transition["owner"]:
                # A reviewed transfer to a new polity supersedes the old
                # parent's assignment for this leaf. Its own rule runs below.
                continue
            if owners[fid] != owner:
                transition = rule.get("owner_transition")
                if transition and owners[fid] == transition["owner"]:
                    actual_owner, destination = transition["owner"], transition["group"]
                    current = index.get(fid)
                    if current == (actual_owner, destination):
                        continue
                    if current:
                        current_owner, current_group = current
                        if current_owner not in {owner, actual_owner}:
                            raise ValueError(f"Unexpected prior owner for reviewed transition: {fid}")
                        tags[current_owner]["districts"][current_group]["feature_ids"].remove(fid)
                        del index[fid]
                        affected[current_owner].add(current_group)
                    add_member(tags, index, actual_owner, destination,
                               transition["name_en"], transition["name_zh"], fid)
                    affected[actual_owner].add(destination)
                    moved.append({"id": fid, "owner": actual_owner,
                                  "from_owner": current[0] if current else owner,
                                  "from": current[1] if current else old, "to": destination})
                    continue
                skipped.append({"id": fid, "reason": "owner_changed", "owner": owners[fid]})
                continue
            current = index.get(fid)
            if (leaf_rule and leaf_rule["owner"] == owner
                    and current == (owner, leaf_rule["to_group"])):
                # An explicit review of a split leaf supersedes its former
                # parent's group. This also makes later replays idempotent.
                continue
            if current == (owner, new):
                continue
            if current is None and fid in restored_ids:
                # Newly restored islands have no old group to move from.
                # Their explicit reviewed destination takes precedence over
                # the otherwise appropriate historical host inheritance.
                continue
            if current != (owner, old):
                skipped.append({"id": fid, "reason": "unexpected_existing_parent", "existing": current})
                continue
            tags[owner]["districts"][old]["feature_ids"].remove(fid)
            del index[fid]
            add_member(tags, index, owner, new, rule["name_en"], rule["name_zh"], fid)
            affected[owner].update((old, new))
            moved.append({"id": fid, "owner": owner, "from": old, "to": new})

    for rename in rules.get("renames", []):
        owner, gid = rename["owner"], rename["group"]
        group = tags.get(owner, {}).get("districts", {}).get(gid)
        if group and (group["name_en"], group["name_zh"]) != (rename["name_en"], rename["name_zh"]):
            group.update(name_en=rename["name_en"], name_zh=rename["name_zh"])
            affected[owner].add(gid)

    # Establish new parent inventories only when the source review accounts
    # for their entire opening territory. Historic state buckets alone are
    # insufficient: their nearest-state attribution can cross political borders.
    new_groups = rules.get("new_groups", {})
    pending_split_owners = {
        owner for owner, parent in rules.get("new_groups_after_split", {}).items()
        if parent in owners
    }
    reviewed_owners = set(new_groups) - pending_split_owners
    for owner in sorted(reviewed_owners):
        for group in new_groups[owner]:
            gid = group["district_id"]
            for root in group["feature_ids"]:
                for fid in expand_active_ids(root, owners, splits):
                    if owners[fid] != owner:
                        skipped.append({"id": fid, "reason": "owner_changed", "owner": owners[fid]})
                        continue
                    if index.get(fid) == (owner, gid):
                        continue
                    if fid in index:
                        raise ValueError(f"Review existing parent before creating {owner}/{gid}: {fid}")
                    add_member(tags, index, owner, gid, group["name_en"], group["name_zh"], fid)
                    affected[owner].add(gid)
                    supplemented.append({"id": fid, "owner": owner, "group": gid})

    touched = set()
    for record in restored:
        fid = record["id"]
        owner = owners.get(fid)
        if not owner or fid in index:
            continue
        host = record.get("host_feature_id")
        host_memberships = {
            index[child] for child in expand_active_ids(host, owners, splits)
            if owners[child] == owner and child in index
        } if host else set()
        parent = None
        review = reviewed_assignments.get(fid)
        if review and review["owner"] == owner:
            gid = review["to_group"]
            parent = (gid, *group_names(tags, owner, gid, review["name_en"], review["name_zh"]))
        elif len(host_memberships) == 1:
            _, gid = host_memberships.pop()
            parent = (gid, *group_names(tags, owner, gid, gid, gid))
        if parent is None and record.get("batch") != "highres":
            source = island_rules["features"].get(fid) or island_rules["countries"].get(record["country_code"])
            if source and source.get("owner") == owner:
                parent = state_parent(tags, owner, source.get("state_id"), labels) if source.get("state_id") else None
        if parent is None:
            # An owner can previously have opted out of scenario groups. Use its
            # actual published state bucket when that state has a reviewed name.
            bucket = strategic.get(fid, "")
            state = re.fullmatch(r"s(\d+)", bucket)
            if state:
                parent = state_parent(tags, owner, int(state[1]), labels)
        if parent is None:
            # An island without a dedicated historical game state still has a
            # reviewed geographical identity. Keep its name instead of merging
            # unrelated remote possessions into another existing district.
            code = record.get("country_code") or geographic_codes.get(fid) or owner
            en, zh = restored_island_names(fid, names_by_id, record.get("name") or code)
            parent = restored_island_group_id(fid), en, zh
        gid, en, zh = parent
        add_member(tags, index, owner, gid, en, zh, fid)
        affected[owner].add(gid)
        touched.add(owner)
        inherited.append({"id": fid, "owner": owner, "group": gid, "host": host})

    # Declaring a tag's first explicit region disables the old geographic
    # fallback. Preserve access to every older parcel of that same owner.
    for owner in sorted(touched - original_tag_set - reviewed_owners):
        for fid, tag in owners.items():
            if tag != owner or fid in index:
                continue
            bucket = strategic.get(fid, "")
            state = re.fullmatch(r"s(\d+)", bucket)
            parent = state_parent(tags, owner, int(state[1]), labels) if state else None
            if parent is None:
                display = (countries.get(owner) or {}).get("display_name") or owner
                parent = "other_existing_territory", f"{display} · Existing territory", f"{display} · 既有领地"
            gid, en, zh = parent
            add_member(tags, index, owner, gid, en, zh, fid)
            affected[owner].add(gid)

    for owner in sorted(reviewed_owners):
        uncovered = sorted(fid for fid, tag in owners.items() if tag == owner and fid not in index)
        if uncovered:
            raise ValueError(f"Incomplete reviewed parent inventory for {owner}: {uncovered}")
        district_count = len(tags.get(owner, {}).get("districts", {}))
        if district_count < 2:
            raise ValueError(f"Reviewed parent inventory has fewer than two regions: {owner}")

    # Older restoration batches may already have created a singleton using
    # the same generic English title for both languages. Synchronize only
    # those generated groups, leaving bilingual reviewed historical groups
    # and their independently named remote islands intact.
    for owner, entry in tags.items():
        for gid, group in entry["districts"].items():
            members = group["feature_ids"]
            if (len(members) != 1 or gid != restored_island_group_id(members[0])
                    or group["name_en"] != group["name_zh"]):
                continue
            en, zh = restored_island_names(members[0], names_by_id, group["name_en"])
            if (en, zh) != (group["name_en"], group["name_zh"]):
                group.update(name_en=en, name_zh=zh)
                affected[owner].add(gid)

    normalize_groups(tags)
    for fid, (tag, gid) in membership_index(tags).items():
        if owners.get(fid) != tag:
            raise ValueError(f"Cross-owner or stale parent membership after repair: {fid}")
    return result, dict(affected), {
        "moved": moved, "inherited_islands": inherited, "supplemented": supplemented, "skipped": skipped,
        "changed_tags": sorted(affected),
    }


def project_tno_specs(spec, payload, affected):
    """Update only edited groups in the source rule table."""
    result = deepcopy(spec)
    for owner in sorted(affected):
        gids = affected[owner]
        groups = payload["tags"].get(owner, {}).get("districts", {})
        entry = result["tags"].get(owner)
        if entry is None:
            entry = {"source": "reviewed_parent_region_changes", "districts": []}
            if groups.keys() <= gids:
                entry["require_complete_match"] = True
            result["tags"][owner] = entry
        originals = {group["id"]: group for group in entry["districts"]}
        for gid in sorted(gids):
            actual = groups.get(gid)
            if actual is None:
                originals.pop(gid, None)
                continue
            rule = originals.get(gid) or {"id": gid}
            rule.update(name_en=actual["name_en"], name_zh=actual["name_zh"],
                        match=[{"id": list(actual["feature_ids"])}])
            originals[gid] = rule
        entry["districts"] = list(originals.values())
        if not entry["districts"]:
            result["tags"].pop(owner)
    return result


def project_tno_mutations(mutations, payload, affected):
    """Synchronize reviewed edits and any order-only normalization of existing groups."""
    result = deepcopy(mutations)
    groups = result["district_groups"]
    actual_tags = payload["tags"]
    for tag in affected:
        if tag in actual_tags:
            groups[tag] = deepcopy(actual_tags[tag])
        else:
            groups.pop(tag, None)
    order_synced = []
    for tag, actual in actual_tags.items():
        existing = groups.get(tag)
        if tag in affected or existing is None or existing == actual:
            continue
        # A prior geometry update could sort the manual parcel list without
        # changing source mutations. Match actual membership and both labels
        # exactly before aligning order. Never silently repair a semantic edit.
        normalized = deepcopy(existing)
        for district in normalized.get("districts", {}).values():
            district["feature_ids"] = sorted(district["feature_ids"])
        if normalized == actual:
            groups[tag] = deepcopy(actual)
            order_synced.append(tag)
    return result, sorted(order_synced)


def prepare_rcw_spec(spec, owners, *, rules):
    """Enable verified historical regions and supplements only when active."""
    result = deepcopy(spec)
    result["province_tags"] = sorted(set(result["province_tags"]) | set(rules["add_province_tags"]))
    for tag, groups in rules["uncovered"].items():
        for key, members in groups.items():
            active = [fid for fid in members if owners.get(fid) == tag]
            if not active:
                continue
            existing = result["uncovered"].setdefault(tag, {}).setdefault(key, [])
            result["uncovered"][tag][key] = sorted(set(existing) | set(active))
    return result


def append_rcw_geographic_parents(payload, topology, owners, *, rules=None):
    """Add explicitly geographic parents for adjacent/unhistorically subdivided tags.

    The RCW historical source has only one Bukhara surface and excludes
    neighboring Persia. Their existing modern administrative geometry remains
    useful, but its default parents are labeled as geographic instead of
    presenting an invented 1919 district scheme.
    """
    rules = read_json_source(RULE_PATH)["rcw_1919"] if rules is None else rules
    result = deepcopy(payload)
    tags = result["tags"]
    for tag, roots in rules.get("geographic_fallback_tags", {}).items():
        if tag in tags:
            raise ValueError(f"Geographic fallback cannot replace historical groups: {tag}")
        districts = {}
        for row in topology["objects"]["political"]["geometries"]:
            props = row["properties"]
            fid = props["id"]
            if owners.get(fid) != tag or props.get("interactive") is False or props.get("scenario_helper_kind") == "shell_fallback":
                continue
            match = re.match(r"^[A-Z]{3}-\d+", fid)
            if not match or match[0] not in roots:
                raise ValueError(f"Review geographic source parent for {tag}/{fid}")
            root = match[0]
            gid = "geo_" + root.lower().replace("-", "_")
            label = roots[root]
            group = districts.setdefault(gid, {
                "district_id": gid, "name_en": f"{label['name_en']} (geographic)",
                "name_zh": f"{label['name_zh']}（地理分区）", "feature_ids": [],
            })
            group["feature_ids"].append(fid)
        if districts:
            tags[tag] = {"tag": tag, "districts": {
                gid: {**group, "feature_ids": sorted(group["feature_ids"])}
                for gid, group in sorted(districts.items())
            }}
    result["tags"] = dict(sorted(tags.items()))
    return result


def prepare_historical_parent_repairs(directory, *, restoration_report=None, data_dir=DATA, rules=None):
    """Read the refreshed scenario and return (file updates, diagnostics).

    No shared files are written. The caller owns the transaction that updates
    district specs, runtime district payloads, and the scenario mutation source.
    """
    directory = Path(directory)
    data_dir = Path(data_dir)
    sid = directory.name
    rules = read_json_source(data_dir / "scenario-rules/historical_parent_region_repairs.json") if rules is None else rules
    owners = read_json_source(directory / "owners.by_feature.json")["owners"]
    topology = read_json_source(directory / "runtime_topology.topo.json")
    spec_path = data_dir.parent / "tools/district_specs" / (sid + ".json")
    district_path = directory / "district_groups.manual.json"
    spec = read_json_source(spec_path)
    if sid == "tno_1962":
        payload = read_json_source(district_path)
        manifest = read_json_source(directory / "manifest.json")
        strategic = read_json_source(directory / "strategic_values.by_feature.json")["bucket_by_feature"]
        history = read_json_source(data_dir / "scenario-rules/parcel_island_ownership.json")["scenarios"][sid]
        properties = {
            row["properties"]["id"]: row["properties"]
            for name in ("political", "scenario_atlantropa")
            for row in topology["objects"].get(name, {}).get("geometries", [])
        }
        result, affected, diagnostics = apply_tno_parent_repairs(
            payload, owners, rules=rules[sid],
            splits=manifest.get("hierarchy_overrides", {}).get("feature_splits", {}),
            restoration_report=restoration_report, strategic=strategic, island_rules=history,
            geographic_codes={fid: props.get("cntr_code") for fid, props in properties.items()},
            names_by_id={fid: {"en": props.get("name_en") or props.get("name"), "zh": props.get("name_zh")}
                         for fid, props in properties.items()},
            countries=read_json_source(directory / "countries.json")["countries"],
        )
        updated_spec = project_tno_specs(spec, result, affected)
        mutations_path = directory / "scenario_mutations.json"
        mutations, order_synced = project_tno_mutations(read_json_source(mutations_path), result, affected)
        diagnostics["source_order_synced_tags"] = order_synced
        return {district_path: result, spec_path: updated_spec, mutations_path: mutations}, diagnostics
    if sid == "rcw_1919":
        from tools.build_rcw_districts import build_districts
        from tools.build_regional_scenario import CuttingUnits
        updated_spec = prepare_rcw_spec(spec, owners, rules=rules[sid])
        membership = read_json_source(data_dir / "scenario-rules/rcw.membership.json")
        ownership = read_json_source(data_dir / "scenario-rules/rcw_1919.ownership.json")
        excluded = set(membership["excluded_districts"]) | set(ownership["excluded_districts"])
        features = read_json_source(data_dir / "scenario-rules" / membership["units"])["features"]
        units = CuttingUnits([feature for feature in features if feature["properties"]["unit_key"] not in excluded])
        result = append_rcw_geographic_parents(
            build_districts(topology, owners, units, membership, updated_spec),
            topology, owners, rules=rules[sid],
        )
        diagnostics = {
            "historical_province_tags_added": rules[sid]["add_province_tags"],
            "geographic_fallback_tags": sorted(rules[sid]["geographic_fallback_tags"]),
            "restored_island_supplements": rules[sid]["uncovered"],
        }
        return {district_path: result, spec_path: updated_spec}, diagnostics
    raise ValueError(f"Unsupported historical parent-region scenario: {sid}")
