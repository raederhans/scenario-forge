"""Register geographic country entries from the actual ownerless parcel inventory."""
from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import hashlib
import re

import geopandas as gpd
from map_builder.json_source import read_json_source
from map_builder.quick_fill_supplements import read_inventory, topology_properties

# UN M49 geographic regions, including overseas territories absent from
# the Natural Earth country layer or classified as open ocean.
REGION_OVERRIDES = {
    "AQ": ("Antarctica", "Antarctica", "Antarctica"),
    "GF": ("French Guiana", "South America", "South America"),
    "GP": ("Guadeloupe", "North America", "Caribbean"),
    "MQ": ("Martinique", "North America", "Caribbean"),
    "RE": ("Réunion", "Africa", "Eastern Africa"),
    "YT": ("Mayotte", "Africa", "Eastern Africa"),
    "GI": ("Gibraltar", "Europe", "Southern Europe"),
    "GS": ("South Georgia and the South Sandwich Islands", "South America", "South America"),
    "HM": ("Heard Island and McDonald Islands", "Oceania", "Australia and New Zealand"),
    "IO": ("British Indian Ocean Territory", "Africa", "Eastern Africa"),
    "TF": ("French Southern Territories", "Africa", "Eastern Africa"),
    "BV": ("Bouvet Island", "South America", "South America"),
    "SJ": ("Svalbard and Jan Mayen", "Europe", "Northern Europe"),
    "TW": ("Taiwan", "Asia", "Eastern Asia"),
    "PS": ("Palestine", "Asia", "Western Asia"),
}
# Territories associated with a wider state inherit its display palette only.
COLOR_PARENTS = {"GF":"FR","GP":"FR","MQ":"FR","RE":"FR","YT":"FR","TF":"FR","PM":"FR",
                 "PF":"FR","NC":"FR","WF":"FR","MF":"FR","BL":"FR","GI":"GB","GS":"GB","IO":"GB",
                 "FK":"GB","SH":"GB","AI":"GB","BM":"GB","VG":"GB","KY":"GB","MS":"GB",
                 "TC":"GB","HM":"AU","BV":"NO","SJ":"NO","GU":"US","MP":"US","AS":"US",
                 "PR":"US","VI":"US","AW":"NL","CW":"NL","SX":"NL","NU":"NZ","CK":"NZ"}
ADMIN_CODES = {"KAB":"KZ","GAZ":"PS","WEB":"PS","TWN":"TW","XKX":"XK","KOS":"XK","GIB":"GI"}


def region_metadata(continent, subregion):
    return {
        "continent_id": "continent_" + continent.lower().replace(" ", "_"),
        "continent_label": continent,
        "subregion_id": "subregion_" + subregion.lower().replace(" ", "_"),
        "subregion_label": subregion,
    }


def load_country_reference(data_dir):
    frame = gpd.read_file(data_dir / "ne_50m_admin_0_countries.zip", ignore_geometry=True,
                          columns=["ISO_A2", "ISO_A2_EH", "ISO_A3", "ADM0_A3", "NAME_EN",
                                   "CONTINENT", "SUBREGION"])
    reference = {}
    admin_codes = dict(ADMIN_CODES)
    for row in frame.itertuples():
        code = row.ISO_A2 if re.fullmatch("[A-Z]{2}", str(row.ISO_A2)) else row.ISO_A2_EH
        if not re.fullmatch("[A-Z]{2}", str(code)):
            continue
        reference[code] = (row.NAME_EN, row.CONTINENT, row.SUBREGION)
        for admin in (row.ISO_A3, row.ADM0_A3):
            if re.fullmatch("[A-Z]{3}", str(admin)):
                admin_codes.setdefault(admin, code)
    admin_codes.update({"KAB":"KZ","GAZ":"PS","WEB":"PS"})
    reference.update(REGION_OVERRIDES)
    return reference, admin_codes


def direct_country(properties):
    return properties.get("source_geo_iso2") or properties.get("cntr_code") or ""


def geographic_codes(blank_properties, other_properties, inventory, reference, admin_codes):
    result = set()
    unresolved = []
    for fid, properties in blank_properties.items():
        raw = direct_country(properties) or direct_country(other_properties.get(fid, {}))
        raw = raw or inventory.get(fid, {}).get("cntr_code", "")
        if raw == "EL":
            raw = "GR"
        if raw == "UK":
            raw = "GB"
        if raw in ADMIN_CODES:
            raw = ADMIN_CODES[raw]
        if not raw:
            source = fid.removeprefix("BLANK_SOURCE_NE_").partition("__SPLIT_")[0]
            match = re.fullmatch(r"([A-Z]{3})(?:-\d+|\+\d{2}\?)", source)
            if match:
                raw = admin_codes.get(match.group(1), "")
            elif not fid.startswith(("BLANK_SOURCE_NE_", "ISLAND_NE_")):
                prefix = source[:2]
                raw = {"UK":"GB", "EL":"GR"}.get(prefix, prefix)
        if raw in reference:
            result.add(raw)
        elif raw and raw not in {"XX", "ZZ"}:
            unresolved.append((fid, raw))
    return result, unresolved


def update_country_groups(hierarchy, records):
    groups = hierarchy["country_groups"]
    for code, metadata in sorted(records.items()):
        groups["country_meta"][code] = metadata
        for continent in groups["continents"]:
            for region in continent["subregions"]:
                if code in region["countries"] and (continent["id"], region["id"]) != (
                    metadata["continent_id"], metadata["subregion_id"]
                ):
                    region["countries"].remove(code)
        continent = next((row for row in groups["continents"] if row["id"] == metadata["continent_id"]), None)
        if continent is None:
            continent = {"id": metadata["continent_id"], "label": metadata["continent_label"], "subregions": []}
            groups["continents"].append(continent)
        subregion = next((row for row in continent["subregions"] if row["id"] == metadata["subregion_id"]), None)
        if subregion is None:
            subregion = {"id": metadata["subregion_id"], "label": metadata["subregion_label"], "countries": []}
            continent["subregions"].append(subregion)
        if code not in subregion["countries"]:
            subregion["countries"].append(code)
    # Empty obsolete buckets contribute no valid country to the selector.
    for continent in groups["continents"]:
        continent["subregions"] = [region for region in continent["subregions"] if region["countries"]]
    groups["continents"] = [continent for continent in groups["continents"] if continent["subregions"]]


def stable_color(code):
    digest = hashlib.sha256(code.encode()).digest()
    return "#" + "".join(f"{80 + value % 127:02x}" for value in digest[:3])


def update_country_catalogs(hierarchy, blank, modern, blank_properties, known_properties, data_dir):
    reference, admin_codes = load_country_reference(data_dir)
    inventory = read_inventory(data_dir)
    active, unresolved = geographic_codes(blank_properties, known_properties, inventory, reference, admin_codes)
    blank_countries = blank["countries"]
    modern_countries = modern["countries"]
    missing = sorted(active - set(blank_countries))
    shared = hierarchy["country_groups"]["country_meta"]
    # Preserve the existing reviewed geography; add missing countries and
    # correct specifically sourced polar/overseas territories.
    codes = (active | set(modern_countries) | set(REGION_OVERRIDES)) & set(reference)
    regions = {}
    for code in sorted(codes):
        if code not in shared or code in REGION_OVERRIDES:
            _, continent, subregion = reference[code]
            regions[code] = region_metadata(continent, subregion)
    update_country_groups(hierarchy, regions)
    for code in missing:
        name = reference[code][0]
        donor = modern_countries.get(code)
        row = deepcopy(donor or blank_countries["AD"])
        color_parent = COLOR_PARENTS.get(code)
        color = (donor or modern_countries.get(color_parent, {})).get("color_hex", stable_color(code))
        # A blank country entry is a selection/color identity only.
        row.update(tag=code, base_iso2=code, lookup_iso2=code, provenance_iso2=code,
                   display_name=name, color_hex=color, feature_count=0, controller_feature_count=0,
                   capital_state_id=None, featured=False, **shared[code])
        blank_countries[code] = row
    for payload in (blank_countries, modern_countries):
        for code, meta in regions.items():
            if code in payload:
                payload[code].update(meta)
    blank["countries"] = dict(sorted(blank_countries.items()))
    return {"active_codes": sorted(active), "new_blank_codes": missing,
            "regional_updates": sorted(regions), "unresolved": unresolved}


def known_source_properties(data_dir):
    result = topology_properties(data_dir / "europe_topology.runtime_political_v1.json")
    modern = data_dir / "scenarios" / "modern_world" / "runtime_topology.topo.json"
    result.update(topology_properties(modern))
    return result
