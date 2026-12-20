"""Geometry-free quick-fill levels, derived from authoritative IDs and pinned crosswalks."""
from __future__ import annotations
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re

from map_builder.political_feature_merge_plans import ordered_plans
from map_builder.quick_fill_regional_series import build_regional_series
from map_builder.quick_fill_macroregions import add_macroregions
from map_builder.quick_fill_regions import build_blank_region_groups, build_region_levels, load_region_keys

ALIASES = {
    "CN": ("province", "Province"), "FR": ("region", "Region"),
    "DE": ("state", "State"), "US": ("state", "State"),
    "CA": ("province", "Province / territory"), "MX": ("state", "State"),
    "IN": ("state", "State / union territory"), "RU": ("subject", "Federal subject"),
    "PL": ("voivodeship", "Voivodeship"), "UA": ("oblast", "Oblast"),
    "JP": ("prefecture", "Prefecture"), "BR": ("state", "State"),
    "AU": ("state", "State / territory"),
}
GB_NAMES = dict(zip(
    "C D E F G H I J K L M N".split(),
    ["North East England", "North West England", "Yorkshire and the Humber", "East Midlands", "West Midlands", "East of England", "London", "South East England", "South West England", "Wales", "Scotland", "Northern Ireland"],
))


# GISCO 2021 NUTS-3 series that have no existing subdivision hierarchy for
# these leaves. Only project replacements with an explicit source identity.
NUTS2_COUNTRIES = "AL AT BG CH DK ES FI GR HR HU IE IT LT NO PT RO RS SE SI TR".split()


def build_nuts2_groups(country: str, rows: list[dict]) -> dict:
    prefix = "EL" if country == "GR" else country
    groups = {}
    for row in rows:
        feature_id = str(row.get("id", ""))
        if country == "GR" and feature_id.startswith("GR_ADM1_"):
            # The separate Greek admin-1 overlay already has its own groups.
            continue
        if country == "NO" and row.get("detail_tier") == "primary_gap":
            continue
        if country == "DK" and feature_id in {"DK_HIST_NORTH_SCHLESWIG", "DK_SJY_REMAINDER"}:
            # denmark_border_detail explicitly replaces DK032 with these two.
            region = "DK03"
        elif re.fullmatch(prefix + r"[0-9A-Z]{3}", feature_id):
            region = feature_id[:4]
        else:
            return {}  # A replacement may span two regions. Never publish a subset.
        group = groups.setdefault(f"{country}_NUTS2_{region}", {
            "label": f"NUTS 2 · {region}", "feature_ids": [],
        })
        group["feature_ids"].append(feature_id)
    return groups if len(groups) > 1 else {}


def derive_fr_department(feature_id: str) -> str | None:
    match = re.fullmatch(r"FR_ARR_([0-9AB]+)", feature_id)
    if not match:
        return None
    code = match.group(1)
    if code.startswith(("97", "98")) and len(code) >= 4:
        return code[:3]
    if re.fullmatch(r"(?:[0-9]{2}|2[AB])[0-9]+", code):
        return code[:2]
    return None


def validate_china_crosswalk_partition(groups: dict, crosswalk: dict, known_ids: set[str]) -> None:
    """Prove publication coverage instead of trusting summary/complete flags."""
    parents = {key: set(members) for key, members in groups.items() if key.startswith("CN_")}
    provinces = crosswalk.get("provinces", {})
    if set(provinces) != set(parents):
        raise ValueError("China crosswalk province inventory differs from the source hierarchy")
    matched: dict[str, set[str]] = defaultdict(set)
    unresolved: dict[str, set[str]] = defaultdict(set)
    seen: set[str] = set()
    for key, record in crosswalk.get("groups", {}).items():
        province = record.get("province_id")
        members = record.get("feature_ids", [])
        if not re.fullmatch(r"CN_PREF_[0-9]{4,6}", key) or province not in parents:
            raise ValueError(f"Invalid China prefecture or province identity: {key}")
        if not members or len(members) != len(set(members)) or seen.intersection(members):
            raise ValueError(f"Empty or duplicate China prefecture membership: {key}")
        if not set(members) <= known_ids or not set(members) <= parents[province]:
            raise ValueError(f"Orphan or cross-province China prefecture members: {key}")
        if record.get("complete") is not provinces[province].get("release_enabled"):
            raise ValueError(f"China prefecture completion disagrees with its province: {key}")
        seen.update(members)
        matched[province].update(members)
    for row in crosswalk.get("unresolved", []):
        province = row.get("province_id")
        feature_id = row.get("feature_id")
        if province not in parents or feature_id not in parents[province] or feature_id not in known_ids or feature_id in seen:
            raise ValueError(f"Invalid or overlapping unresolved China membership: {feature_id}")
        seen.add(feature_id)
        unresolved[province].add(feature_id)
    for province, members in parents.items():
        summary = provinces[province]
        if matched[province] | unresolved[province] != members:
            raise ValueError(f"China crosswalk does not partition every province leaf: {province}")
        counts = {"total": len(members), "matched": len(matched[province]), "unresolved": len(unresolved[province])}
        if any(type(summary.get(key)) is not int or summary[key] != count for key, count in counts.items()):
            raise ValueError(f"Stale China crosswalk province counts: {province}")
        if summary.get("release_enabled") is not (bool(members) and not unresolved[province]):
            raise ValueError(f"China province release requires a complete partition: {province}")


def resolve_fr_department(feature_id: str, merged_members: dict[str, list[str]] | None = None) -> str | None:
    """Department of an arrondissement, or of a merged feature whose members share one."""
    department = derive_fr_department(feature_id)
    if department is None and merged_members and feature_id in merged_members:
        member_departments = {derive_fr_department(member) for member in merged_members[feature_id]}
        if len(member_departments) == 1 and None not in member_departments:
            department = member_departments.pop()
    return department


POLAR_REGIONS = {
    "East_Antarctica": ("East Antarctic sectors", "东南极地理分区", (
        "AQ_AAT_EAST", "AQ_AAT_WEST", "AQ_ADELIE", "AQ_QML",
    )),
    "Ross_Marie_Byrd": ("Ross and Marie Byrd sectors", "罗斯与玛丽·伯德地理分区", (
        "AQ_ROSS", "AQ_MARIE_BYRD",
    )),
    "Peninsula": ("Antarctic Peninsula", "南极半岛地理分区", (
        "AQ_PEN_EAST", "AQ_PEN_OVERLAP_CORE", "AQ_PEN_OVERLAP_EAST",
        "AQ_PEN_OVERLAP_WEST", "AQ_PEN_WEST",
    )),
}


def is_recovered_source(row):
    feature_id = str(row.get("id", ""))
    return feature_id.startswith(("ISLAND_NE_", "BLANK_SOURCE_NE_", "CAPITAL_ISLAND_NE_")) or (
        row.get("__source") == "modern_world_primary_island"
    )


def first_level_leaf(row):
    feature_id = str(row.get("id", ""))
    return bool(re.fullmatch(r"[A-Z]{3}(?:-\d+|\+\d{2}\?)", feature_id)) or (
        row.get("detail_tier") == "adm1_basic" or "_ADM1_" in feature_id
    )


def add_polar_regions(countries, rows):
    present = {row["id"] for row in rows}
    if not present or present == {"AQ"}:
        return
    expected = {fid for _, _, ids in POLAR_REGIONS.values() for fid in ids}
    if present != expected:
        raise ValueError("Review Antarctic geographic sector inventory")
    groups = {
        "AQ_polar_region_" + key: {"label": en, "label_zh": zh, "feature_ids": list(ids)}
        for key, (en, zh, ids) in POLAR_REGIONS.items()
    }
    countries["AQ"] = {"default_level": "polar_region", "levels": {"polar_region": {
        "label": "Antarctic geographic sectors",
        "label_zh": "南极地理分区",
        "groups": groups,
    }}}


def build_quick_fill_metadata(
    hierarchy: dict, properties: list[dict], crosswalk: dict | None = None,
    merged_members: dict[str, list[str]] | None = None, *, data_dir: Path | None = None,
) -> dict:
    groups = hierarchy.get("groups", {})
    countries = {}
    by_country: dict[str, list[dict]] = defaultdict(list)
    for row in properties:
        # Restored islands are entered by scope from reviewed geographic
        # provenance. They must not change the pinned source crosswalks.
        if is_recovered_source(row):
            continue
        country = str(row.get("cntr_code", "")).upper()
        if country == "UK": country = "GB"
        by_country[country].append(row)
    for country, (level_id, label) in ALIASES.items():
        if any(key.startswith(country + "_") for key in groups):
            countries[country] = {"default_level": level_id, "levels": {level_id: {"label": label, "alias": "parent"}}}
    departments: dict[str, dict] = {}
    region_by_department: dict[str, set[str]] = defaultdict(set)
    for region, members in groups.items():
        if not region.startswith("FR_"): continue
        for feature_id in members:
            department = resolve_fr_department(feature_id, merged_members)
            if department is None:
                raise ValueError(f"Unsupported France arrondissement ID: {feature_id}")
            region_by_department[department].add(region)
            record = departments.setdefault("FR_DEPT_" + department, {
                "label": f"Département {department}", "parent_group": region, "feature_ids": [], "complete": True,
            })
            record["feature_ids"].append(feature_id)
    if any(len(regions) != 1 for regions in region_by_department.values()):
        raise ValueError("A department belongs to multiple source regions; review the crosswalk before publishing")
    if departments:
        countries["FR"]["levels"]["department"] = {"label": "Department", "status": "complete", "groups": departments}

    if data_dir is not None:
        region_keys = load_region_keys(data_dir)
        countries.update(build_region_levels(by_country, region_keys, merged_members or {}))

    countries.update(build_regional_series(by_country))
    add_polar_regions(countries, by_country.get("AQ", []))
    add_macroregions(countries, groups)

    for country in NUTS2_COUNTRIES:
        regions = build_nuts2_groups(country, by_country.get(country, []))
        if regions:
            countries[country] = {"default_level": "nuts2", "levels": {
                "nuts2": {"label": "Statistical region (NUTS 2)", "groups": regions},
            }}
            # GISCO 2021 NUTS 2 has no corresponding unit for either
            # administrative territory. Do not attach them to a nearby region.
            outside = {"GR": "GR_ADM1_GRC-2992", "NO": "ISLAND_NE_BVT_00_1af909bf1cd8"}.get(country)
            if outside and any(row["id"] == outside for row in properties):
                countries[country]["levels"]["nuts2"]["unmapped_feature_ids"] = [outside]

    # Preserve direct administrative membership even on the blank map,
    # whose topology deliberately strips all admin1_group attributes.
    for country in ("SK", "DK"):
        districts = {}
        for row in by_country.get(country, []):
            name = str(row.get("admin1_group") or "").strip()
            if name:
                group = districts.setdefault(f"{country}_ADM1_{name}", {"label": name, "feature_ids": []})
                group["feature_ids"].append(row["id"])
            elif country == "SK":
                raise ValueError(f"Missing Slovak regional membership: {row['id']}")
        if districts:
            spec = countries.setdefault(country, {"default_level": "admin1", "levels": {}})
            spec["levels"]["admin1"] = {"label": "Region", "groups": districts,
                                         "status": "partial" if country == "DK" else "complete"}

    # UK NUTS1 presentation stays at its current regional scale, not all of England.
    gb_groups: dict[str, dict] = {}
    for row in by_country.get("GB", []):
        feature_id = str(row.get("id", ""))
        # A merged district can span multiple NUTS-2 areas but still have
        # one unambiguous NUTS-1 region. Require agreement of every source.
        members = (merged_members or {}).get(feature_id, [feature_id])
        matches = [re.fullmatch(r"UK([C-N])[A-Z0-9]{2}", member)
                   or re.fullmatch(r"GB_NUTS1_UK([C-N])", member) for member in members]
        if not matches or not all(matches):
            continue
        letters = {match.group(1) for match in matches}
        if len(letters) != 1:
            continue
        letter = letters.pop()
        record = gb_groups.setdefault("GB_REGION_UK" + letter, {"label": GB_NAMES[letter], "feature_ids": [], "complete": True})
        record["feature_ids"].append(feature_id)
    if gb_groups:
        countries["GB"] = {"default_level": "region", "levels": {"region": {"label": "Region / constituent country", "groups": gb_groups}}}

    if crosswalk and "CN" in countries:
        rows = sorted((str(row["id"]), str(row.get("name", ""))) for row in by_country.get("CN", []))
        signature = hashlib.sha256(json.dumps(rows, ensure_ascii=True, separators=(",", ":")).encode()).hexdigest()
        if signature != crosswalk.get("input_feature_signature"):
            raise ValueError("China leaf IDs/names changed. Regenerate and review the prefecture crosswalk before publishing.")
        parent_signature = hashlib.sha256(json.dumps({k: sorted(v) for k, v in sorted(groups.items()) if k.startswith("CN_")}, ensure_ascii=True, separators=(",", ":")).encode()).hexdigest()
        if parent_signature != crosswalk.get("input_parent_signature"):
            raise ValueError("China parent membership changed. Regenerate and review the prefecture crosswalk.")
        known_ids = {feature_id for feature_id, _ in rows}
        validate_china_crosswalk_partition(groups, crosswalk, known_ids)
        safe_groups = {}
        blocked_parents = []
        for key, record in crosswalk.get("groups", {}).items():
            province_id = record.get("province_id")
            if record.get("complete") is True and crosswalk.get("provinces", {}).get(province_id, {}).get("release_enabled") is True:
                safe_groups[key] = record
        for key, province in crosswalk.get("provinces", {}).items():
            if not province.get("release_enabled"): blocked_parents.append(key)
        countries["CN"]["levels"]["prefecture"] = {
            "label": "Prefecture / city", "status": "partial" if blocked_parents else "complete",
            "reference_year": 2017,
            "reference_source": crosswalk["source_url"],
            "blocked_parent_groups": sorted(blocked_parents), "groups": safe_groups,
            "unmapped_feature_ids": [row["feature_id"] for row in crosswalk.get("unresolved", [])],
        }
    # Only truly single-leaf countries receive an explicit country-fallback contract.
    # Coarse geometry never implies that a missing multi-leaf hierarchy is valid.
    for country, rows in by_country.items():
        if not country or country in countries or any(key.startswith(country + "_") for key in groups):
            continue
        if len(rows) == 1:
            countries[country] = {"parent_available": False, "levels": {}}
        elif all(first_level_leaf(row) for row in rows) or (
            country in {"EE", "LV", "MK"}
            and all(re.fullmatch(country + r"[0-9A-Z]{3}", row["id"]) for row in rows)
            and len({row["id"][:4] for row in rows}) == 1
        ):
            # Existing leaves are first-level units. Without a reviewed
            # higher geographic grouping, do not substitute an entire country.
            countries[country] = {"parent_available": False, "country_fallback": False,
                                  "reason": "no_reviewed_upper_geographic_region", "levels": {}}
    result = {"version": 1, "semantics": "geographic_editing_groups_not_historical_administration", "countries": countries}
    if data_dir is not None:
        result["blank_base_groups"] = build_blank_region_groups(region_keys, groups)
    return result


def load_feature_merge_members(data_dir: Path, through: str | None = None) -> dict[str, list[str]]:
    """Surviving merged political feature ID -> source leaf IDs from applied merge plans.

    A later plan may merge an earlier merged feature again; that intermediate ID
    no longer exists, so it is left out and its members are expanded to leaves.
    ``through`` stops after that plan, as when the plans are replayed in order.
    Scenario-scoped plans leave the shared hierarchy unchanged and are skipped.
    """
    members: dict[str, list[str]] = {}
    for name, plan in ordered_plans(data_dir):
        if "scenarios" not in plan:
            for group in plan.get("groups", []):
                members[str(group["id"])] = [str(member) for member in group["member_ids"]]
        if name == through:
            break
    consumed = {member for group_members in members.values() for member in group_members}

    def leaves(feature_id: str) -> list[str]:
        return [leaf for member in members[feature_id] for leaf in (leaves(member) if member in members else [member])]

    return {feature_id: leaves(feature_id) for feature_id in members if feature_id not in consumed}


def load_crosswalk(data_dir: Path) -> dict | None:
    path = data_dir / "quick_fill/china_prefecture_crosswalk.v1.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
