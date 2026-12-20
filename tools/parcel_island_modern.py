"""Modern country identity and regional parents of recovered island parcels."""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from pathlib import Path

import geopandas as gpd

DATA = Path(__file__).resolve().parents[1] / "data"

# Display swatches only, matching the existing modern map palette. The
# association never participates in ownership, fast fill or capital selection.
ISLAND_COLORS = {
    "AG": "#e15870", "BB": "#647daf", "DM": "#277446", "FJ": "#7f9edc",
    "FM": "#585bb1", "GD": "#fa6455", "KI": "#c46946", "KN": "#679b4b",
    "LC": "#835dc8", "MH": "#689853", "PW": "#d4a44a", "SB": "#508750",
    "TO": "#b94748", "VC": "#d4a44a", "VU": "#d4893f", "WS": "#8c41a6",
    "NR": "#406392", "TV": "#4698a4",
}
COLOR_REFERENCES = {
    "FR1": "FR", "NL1": "NL", "GB1": "GB", "US1": "US", "NZ1": "NZ",
}


def island_countries(codes, *, data_dir=DATA):
    frame = gpd.read_file(data_dir / "ne_50m_admin_0_countries.zip", ignore_geometry=True,
                          columns=["ISO_A2", "NAME_EN", "NAME_ZH", "CONTINENT", "SUBREGION", "SOV_A3"])
    result = {}
    for row in frame.itertuples():
        if row.ISO_A2 not in codes:
            continue
        result[row.ISO_A2] = dict(
            name=row.NAME_EN, name_zh=row.NAME_ZH, color_parent=COLOR_REFERENCES.get(row.SOV_A3),
            region={"continent_id": "continent_" + row.CONTINENT.lower().replace(" ", "_"),
                    "continent_label": row.CONTINENT,
                    "subregion_id": "subregion_" + row.SUBREGION.lower().replace(" ", "_"),
                    "subregion_label": row.SUBREGION},
        )
    if set(codes) != set(result):
        raise ValueError(f"Unknown island identities: {sorted(set(codes) - set(result))}")
    return result


def install_country_groups(hierarchy, records):
    groups = hierarchy["country_groups"]
    for code, record in sorted(records.items()):
        meta = record["region"]
        groups["country_meta"][code] = meta
        region_list = next(c["subregions"] for c in groups["continents"] if c["id"] == meta["continent_id"])
        region = next((r for r in region_list if r["id"] == meta["subregion_id"]), None)
        if not region:
            region = {"id": meta["subregion_id"], "label": meta["subregion_label"], "countries": []}
            region_list.append(region)
        if code not in region["countries"]:
            region["countries"] = sorted([*region["countries"], code])


def prepare_island_modern(payload, report, *, data_dir=DATA):
    assignments = {}
    for row in report["restored"]:
        if row["action"] != "append":
            continue
        code = row["country_code"]
        assignments[row["id"]] = {"owner": code, "controller": code, "cores": [code]}
    counts = Counter(item["owner"] for item in assignments.values())
    countries = payload["countries"]
    records = island_countries(set(counts) - set(countries), data_dir=data_dir)
    colors = payload["color_source"]
    for code, record in sorted(records.items()):
        parent = record["color_parent"]
        if parent:
            color = countries[parent]["color_hex"]
            colors["inherited"][code] = {
                **colors["matched"][parent], "from_iso2": parent,
                "policy": "Color reference only; the territory keeps its canonical ISO2 identity.",
            }
        else:
            color = ISLAND_COLORS[code]
            colors["unmatched"] = sorted(set(colors["unmatched"]) | {code})
        row = deepcopy(countries["AD"])
        row.update(record["region"], tag=code, display_name=record["name"], base_iso2=code,
                   lookup_iso2=code, provenance_iso2=code, feature_count=counts[code],
                   color_hex=color, featured=False)
        countries[code] = row
    payload["countries"] = dict(sorted(countries.items()))
    return records, assignments
