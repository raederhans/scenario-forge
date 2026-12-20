"""Disambiguations for strategic anchors in the two HOI4 bookmarks and TNO.

Keys are (state, province). A province number on its own is not portable across
mods. Coordinates and host IDs come from the chosen city unless a strategic site
is distinct from any city in the gazetteer.
"""
from __future__ import annotations

from pathlib import Path

from map_builder.json_source import read_json_source
from map_builder.scenario_place_rules import (
    HOI4, TNO, additional_towns, city_hosts, gn, marker_point, ne, tno_places, town_id,
)


HOI4_CITIES = {
    (199, 3457): ne(1159126729),    # Proskuriv
    (227, 6474): ne(1159149331),    # Stalino, Donbas
    (234, 719): ne(1159148119),     # Novorossiysk
    (235, 11696): ne(1159149523),   # Stavropol, North Caucasus
    (266, 7602): ne(1159142599),    # Esterabad / Gorgan
    (299, 12960): ne(1159151183),   # Stanley
    (321, 1273): ne(1159122667),    # Nova Goa / Panaji
    (352, 7530): gn(318253),        # Cizîr / Cizre
    (357, 12459): ne(1159147479),   # Bangor, Maine
    (367, 12735): ne(1159146259),   # Birmingham, Alabama
    (373, 10370): ne(1159147387),   # Springfield, Missouri
    (388, 4860): ne(1159149201),    # Great Falls, Montana
    (406, 3618): ne(1159150111),    # Guryev
    (418, 8093): ne(1159130739),    # Shahroud
    (425, 4315): ne(1159150017),    # Mysore
    (427, 8087): ne(1159151407),    # Hyderabad, Deccan
    (465, 4285): ne(1159143931),    # Saint John, New Brunswick
    (488, 10879): ne(1159150533),   # San Félix
    (513, 12034): ne(1159149049),   # Batna
    (528, 1025): ne(1159141097),    # Kokura
    (539, 5139): ne(1159150913),    # Libreville
    (576, 7805): ne(1159146609),    # Tura, Evenkia
    (580, 1659): ne(1159146569),    # Khanty-Mansiysk
    (591, 994): ne(1159146975),     # Yaxian
    (597, 4205): ne(1159148465),    # Weihaiwei
    (598, 1029): town_id("haichow"),  # Donghai seat, Haizhou
    (608, 9843): ne(1159151595),    # Peking
    (609, 11822): gn(1792520),      # Tongzhou, east of Peking
    (614, 4190): ne(1159149907),    # Shimen
    (620, 4130): town_id("mienyang"),
    (621, 7631): ne(1159149941),    # Kweisui
    (653, 1821): ne(1159150701),    # Sverdlovsk, Urals
    (680, 3942): ne(1159133915),    # Deir az-Zur
    (692, 11350): ne(1159150339),   # Bridgetown, Barbados
    (696, 13010): ne(1159151185),  # Hamilton, Bermuda
    (722, 9140): town_id("petsamo"),
    (741, 7432): gn(1831142),       # Kompong Saom
    (749, 12019): gn(1806880),      # Huizhou prefectural seat, Shexian, Anhui
    (816, 7588): ne(1159149297),    # Charleston, West Virginia
    (993, 7909): gn(1319364),       # Kengtung
    (1010, 12413): ne(1159130863),  # Rumadiyah / Ramadi
    (1031, 10110): ne(1159149597),  # Kōshū, Korea
    (1033, 10004): gn(12269572),    # Fangcheng, Guangxi
    (1066, 4401): ne(1159151253),   # Saigon
}
HOI4_SITES = {
    (111, 11211): (22.97, 59.824, "FI1B1"),  # Hangö / Hanko
    (120, 284): (-5.47, 56.415, "UKM63"),  # Oban, Argyll
    (120, 6062): (-6.387, 58.209, "UKM64"),  # Stornoway
    (120, 11064): (-3.05, 58.9, "UKM65"),  # Scapa Flow naval anchorage, Orkney
    (121, 6300): (-3.427, 56.024, "UK_MRG_6b5533cccee5"),  # Rosyth, Fife
    (148, 6142): (27.027, 68.906, "FI1D7__SPLIT_INARI"),  # Enare / Inari
    (191, 592): (27.0, 57.847, "EE008"),  # Võru
    (811, 185): (22.486, 58.252, "EE004"),  # Kuressaare
    (813, 11127): (26.36, 59.347, "EE009"),  # Rakvere
    (929, 3073): (28.90, 64.886, "FI1D8"),  # Suomussalmi
    (1036, 12467): (114.28, 30.595, "CN_CITY_17275852B52250123531455__SPLIT_WEST"),  # Hankow
}
TNO_SITES = {
    (1383, 562): (21.425, 50.805, "PL_MRG_4762ef33a34f"),  # Opatau / Opatów
}
TNO_CITIES = {
    (5, 6259): gn(3088825),       # Plock
    (5, 3254): gn(757718),        # Suwałki
    (67, 6512): gn(3090436),      # Nysa
    (97, 11329): gn(766027),      # Łomża
    (1429, 6319): gn(622794),     # Rechytsa
    (91, 3562): gn(710400),       # Chortkiv
    (1380, 19182): gn(759412),    # Siedlce
    (1383, 467): gn(758390),      # Starachowice
    (1383, 19167): gn(756867),    # Tomaszów Mazowiecki
    (1384, 11466): gn(776175),    # Biała Podlaska
    (1386, 15815): gn(757026),    # Tarnów
    (1386, 3434): gn(761168),     # Przemyśl
    (1386, 11398): gn(763523),    # Nowy Targ
    (1387, 6483): ne(1159126757), # Drohobych
    (573, 12567): gn(1538636),      # Novouralsk
    (850, 6275): gn(463082),        # Zhigulyovsk
    (148, 9140): town_id("petsamo"),
    (524, 7186): ne(1159132393),    # Kīrun
    (524, 15888): ne(1159122837),   # Giran
    (1851, 15895): ne(1159146169),  # Shōka
    (1852, 15893): ne(1159146173),  # Kagi
    (1853, 11914): ne(1159146179),  # Heitō
    (1854, 9955): ne(1159149103),   # Karenkō
    (1856, 15897): ne(1159150459),  # Makō
}


PARCEL_SITES = Path(__file__).resolve().parents[2] / "data/scenario-rules/parcel_victory_hosts.json"


def apply_parcel_sites(points, scenario_id, owners, *, rules=None, links=None):
    """Attach verified cities and military sites to the active scenario geography.

    The original province, value, source tag and state remain authoritative.
    A full source build may precede island recovery. For a published snapshot
    require reviewed IDs and economic states to agree before any changes.
    """
    rules = read_json_source(PARCEL_SITES)["entries"] if rules is None else rules
    index = {(p["state_id"], p["province_id"]): p for p in points}
    planned = []
    for rule in rules:
        if scenario_id not in rule["maps"] or rule.get("after_split") in owners:
            continue
        key = rule["state_id"], rule["province_id"]
        row = index.get(key)
        host = rule["host"]
        allowed_names = (rule["name"], rule.get("source_name", rule["name"]))
        if (not row or row.get("name") not in allowed_names or row.get("owner_tag") != rule["source_owner"]
                or owners.get(host) != rule["target_owner"]):
            if links is not None:
                raise ValueError(f"Stale victory site {scenario_id}/{key}")
            continue
        if links is not None:
            if links.get(host) != "s" + str(key[0]):
                raise ValueError(f"Wrong strategic state for {scenario_id}/{host}")
            if (row.get("host_feature_id") or "") not in ("", rule["previous"], host, rule.get("after_split")):
                raise ValueError(f"Unreviewed host change at {scenario_id}/{key}")
        update = {"host_feature_id": host, "name": rule["name"]}
        if "located_at" in rule:
            lon, lat = rule["located_at"]
            update.update(lon=lon, lat=lat, confidence="high", match_method="reviewed_site")
            if cid := rule.get("city_id"):
                update.update(city_id=cid, stable_key="id::" + cid, match_method="reviewed_city")
        standalone = update.get("match_method") == "reviewed_site"
        if (any(row.get(k) != v for k, v in update.items())
                or (standalone and ("city_id" in row or "stable_key" in row))):
            planned.append((row, update, standalone))
    for row, update, standalone in planned:
        if standalone:
            row.pop("city_id", None)
            row.pop("stable_key", None)
        row.update(update)
    return len(planned)


def review_victory_points(points, *, scenario_id, cities, owners, overrides=None):
    """Resolve verified homonyms and retired hosts without rewriting VP values."""
    if scenario_id not in (*HOI4, TNO):
        return
    by_city = {city["city_id"]: city for city in cities}
    by_city.update({cid: record for cid, record in additional_towns(scenario_id).items()
                    if record["host_feature_id"] in owners})
    hosts = city_hosts(scenario_id)
    scoped = {
        (row["state_id"], row["province_id"]): row for row in tno_places()["victory_points"]
    } if scenario_id == TNO else {}
    matches = HOI4_CITIES if scenario_id in HOI4 else TNO_CITIES
    sites = HOI4_SITES if scenario_id in HOI4 else TNO_SITES
    for point in points:
        key = point["state_id"], point["province_id"]
        if key in sites:
            lon, lat, host = sites[key]
            point.pop("city_id", None)
            point.pop("stable_key", None)
            point.update(lon=lon, lat=lat, host_feature_id=host if host in owners else "",
                         match_method="reviewed_site", confidence="high")
            continue
        reviewed_city = matches.get(key)
        if key in scoped and scoped[key]["name"] == point.get("name"):
            reviewed_city = scoped[key]["city_id"]
        if reviewed_city:
            city = by_city.get(reviewed_city)
            if not city:
                # A partial source cannot justify falling back to a namesake.
                for field in ("city_id", "stable_key", "host_feature_id", "lon", "lat"):
                    point.pop(field, None)
                point.update(match_method="unmatched", confidence="none")
                continue
            point.update({field: city[field] for field in ("city_id", "stable_key", "lon", "lat", "host_feature_id")})
            point.update(match_method="reviewed_city", confidence="high")
        city_id = point.get("city_id")
        if not city_id:
            continue
        # Keep valid manual placements, especially for TNO's different borders.
        # A split parent must never survive as a clickable host.
        previous = point.get("host_feature_id")
        reviewed = hosts.get(city_id)
        override = (overrides or {}).get(city_id, {}).get("host_feature_id")
        if reviewed in owners:
            point["host_feature_id"] = reviewed
            if marker := marker_point(city_id, scenario_id):
                point["lon"], point["lat"] = marker
        elif override in owners and (reviewed_city or override.startswith(("PL_", "DE", "RU_", "BY_"))):
            point["host_feature_id"] = override
        elif previous not in owners:
            point["host_feature_id"] = override if override in owners else ""
    apply_parcel_sites(points, scenario_id, owners)


# Smaller playable factions do not always have their own game state. Map
# historical subdivisions back to a source state only for known crosswalks.
REGIONAL_STATES = {
    "kr_gyeonggi": 525, "kr_gangwon": 1029, "kr_hwanghae": 527, "kr_pyeongbuk": 527, "kr_pyeongnam": 527,
    "kr_hambuk": 1028, "kr_hamnam": 1028, "kr_gyeongbuk": 1030, "kr_gyeongnam": 1030,
    "kr_chungbuk": 1031, "kr_chungnam": 1031, "kr_jeonbuk": 1031, "kr_jeonnam": 1031,
    "vn_tonkin": 671, "vn_annam": 286, "vn_cochinchina": 1066,
    "east_hebei_west": 609, "east_hebei_east": 609, "tj_leninabad": 405,
}


def reviewed_state_id(tag, key):
    if isinstance(key, int):
        return key
    if tag == "TAI" and key != "tw_kinmen":
        return 524
    return {"HYD": 427, "IRA": 433, "IWA": 428, "KUT": 428, "KPU": 443,
            "KYR": 732, "TAN": 329}.get(tag, REGIONAL_STATES.get(key))


def refresh_state_links(payload, owners, reviewed, *, protected_feature_ids=frozenset()):
    """Relink legacy place-reviewed features without overriding source-state reviews."""
    links = payload["bucket_by_feature"]
    buckets = payload["buckets"]
    independently_reviewed = {"reviewed_parcel_state", "reviewed_island_state", "unmodeled_island"}
    for fid, state_id in reviewed.items():
        if state_id is None:
            continue
        if fid not in owners or fid not in links:
            raise ValueError(f"Reviewed place is missing its opening membership: {fid}")
        if fid in protected_feature_ids or buckets[links[fid]].get("attribution") in independently_reviewed:
            continue
        key = f"s{state_id}"
        if key not in buckets:
            # TNO uses ORE for the source state, ORN in the editor.
            tag = "ORE" if owners[fid] == "ORN" and state_id in (849, 852) else owners[fid]
            if tag == "RKP":
                tag = "GGN"
            key = f"pool:{tag}"
        # Existence of a newly unpacked state does not authorize an old
        # geographic crosswalk to assign additional unreviewed parcels to it.
        if key in buckets and buckets[key].get("attribution") not in independently_reviewed:
            links[fid] = key


def refresh_anchor_metadata(payload):
    """Only move resource symbols that originally followed a VP city.

    The offline artifacts already combine metrics of unanchored states in a
    national pool. Finding their locations cannot recover individual metrics.
    Keep the original anchored/pooled bucket counts and report new sites apart.
    """
    points = payload["victory_points"]
    unmatched = [row for row in points if row["match_method"] == "unmatched"]
    best = {}
    for row in points:
        if row.get("lon") is None or row.get("lat") is None:
            continue
        key = row["state_id"]
        if key not in best or row["value"] > best[key]["value"]:
            best[key] = row
    for feature in payload["resource_points"]["features"]:
        props = feature["properties"]
        if props["anchor_kind"] != "vp_city":
            continue
        anchor = best.get(props["state_id"])
        if anchor:
            feature["geometry"]["coordinates"] = [anchor["lon"], anchor["lat"]]
    payload["diagnostics"].update(
        vp_matched=len(points) - len(unmatched), vp_total=len(points), unmatched_vp_sample=unmatched[:20],
        located_pooled_states=sorted(state for state in best if f"s{state}" not in payload["buckets"]),
    )
