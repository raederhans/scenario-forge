"""Map opening land division deployments from game provinces to editor parcels."""

from __future__ import annotations

import json
import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.interpolate import LinearNDInterpolator
from scipy.spatial import QhullError
from shapely import STRtree, get_parts
from shapely.affinity import scale
from shapely.geometry import Point, box
from shapely.ops import nearest_points

from map_builder.population_spatial import decode_topology
from scenario_builder.hoi4.models import DefinitionEntry
from scenario_builder.hoi4.parser import parse_definition_csv
from scenario_builder.hoi4.politics import DATE_RE, _date, _parse
from tools.build_era_railways import (
    ModCylindricalGeoreference,
    VanillaGeoreference,
    haversine_km,
    is_water_surface,
    parse_province_anchors,
    read_bmp_size,
)

DATA = Path(__file__).resolve().parents[1] / "data"
SCENARIOS = DATA / "scenarios"
VANILLA_SCENARIOS = ("hoi4_1936", "hoi4_1939")
MOD_SCENARIO = "tno_1962"
LOCATION_SOURCES = ("host", "projected", "adjusted", "unresolved")
# A short coastal correction can preserve an onshore deployment on a differently
# drawn coastline. Larger shifts can put a unit on the wrong island or border.
MAX_COASTAL_ADJUSTMENT_KM = 25.0
TERRITORY_TIE_KM = 2.0
# City matching by name can attach a distant same-name settlement. Preserve the
# game-map position when the candidate is far beyond ordinary registration error.
MAX_HOST_DISAGREEMENT_KM = 120.0

# Reviewed against the source state's province list and its victory point
# localization (or a localized naval base without a victory point). The
# country code and place name identify the geographic city file entry.
# Using both the state and province ID avoids applying a game-version or mod
# ID to a place where that ID was reassigned.
REVIEWED_CITY_NAMES = {
    (178, 13071): ("Santa Cruz de Tenerife", "ES"),
    (272, 4948): ("Dakar", "SN"),
    (483, 4908): ("Guaymas", "MX"),
    (484, 1892): ("Ensenada", "MX"),
    (507, 5215): ("Punta Arenas", "CL"),
    (524, 7186): ("Taipei", "TW"),
    (544, 8245): ("Maputo", "MZ"),  # Lourenço Marques
    (608, 9843): ("Beijing", "CN"),  # Beiping / Peking
    (629, 4180): ("Honolulu", "US"),
    (638, 12140): ("Agana", "GU"),  # Hagåtña
    (646, 3995): ("Saipan", "MP"),
    (697, 3118): ("Funchal", "PT"),
    (698, 1751): ("Ponta Delgada", "PT"),
    (709, 2188): ("Victoria", "SC"),  # TNO unit at the Seychelles capital
    (745, 1150): ("Dalian", "CN"),
    (938, 12853): ("Belém", "BR"),
    (1483, 12853): ("Belém", "BR"),  # TNO
}
# Both sources use province 5139 in state 539, though the reference city
# changed with the mod's map. State/province agreement alone cannot resolve it.
REVIEWED_CITY_BY_SOURCE = {
    "vanilla": {
        (227, 6474): ("Donetsk", "UA"),  # Stalino
        (465, 4285): ("Saint John", "CA"),
        (539, 5139): ("Libreville", "GA"),
        (609, 11822): ("Tongzhou", "CN"),
        (749, 12019): ("Huangshan", "CN"),  # Huizhou (Anhui)
        (1033, 10004): ("Fangchenggang", "CN"),
    },
    "tno": {
        (539, 5139): ("Port-Gentil", "GA"),
        (1542, 14146): ("Niamey", "NE"),
        (1637, 3944): ("Hunchun", "CN"),
    },
}
REVIEWED_CITY_IDS = {
    ("Huangshan", "CN"): "CITY::gn::1792359",
    ("Niamey", "NE"): "CITY::ne::1159150605",
    ("Tongzhou", "CN"): "CITY::gn::1792520",
}
REVIEWED_CITY_PARCELS = {
    # Taipei is covered by both the inherited mainland city overlay and the
    # Taiwan parcel. The reviewed parcel keeps the deployment on the island's
    # political layer and retains that layer's scenario-specific ownership.
    ("Taipei", "TW"): "TWN-1166",
}

# The native bitmap establishes island membership and the marker's position
# inside the island. The normalized outline gives a local estimate when the
# generic global projection falls offshore. Keep this to matching whole-island
# outlines. A state's bounding box alone is insufficient for an archipelago.
REVIEWED_ISLAND_OUTLINES = {
    (422, 7260): ("Ceylon", "LK"),
    (543, 5222): ("Madagascar", "MG"),
}

# State 650 contains one source province, Attu. The westernmost large
# component of the Aleutians West census parcel is the corresponding island.
REVIEWED_ISLAND_COMPONENTS = {
    (650, 13067): ("Attu Island", "US_ZN_02_005", (172.3, 52.6, 173.5, 53.1)),
}

# The installed TNO source explicitly labels Galkayo (state 559) and Hunchun
# (state 1637). Vanilla uses the same province RGBs and nearby native
# longitudes for these IDs. Retain the reviewed alias for vanilla-only builds.
INHERITED_VICTORY_POINT_NAMES = {
    (559, 1964): ((9, 60, 80), 45.874, ("Gaalkacyo", "SO")),
    (717, 3944): ((46, 162, 28), 129.481, ("Hunchun", "CN")),
}

# These exact province-name matches were displaced by the global projection.
# The city ID prevents a later rebuild from trusting a nearby homonym.
REVIEWED_STRATEGIC_VICTORY_POINTS = {
    "vanilla": {
        (274, 10862): ("Accra", "CITY::ne::1159151403"),
        (329, 10627): ("Kyzyl", "CITY::ne::1159149621"),
        (463, 13091): ("Anchorage", "CITY::ne::1159151249"),
        (540, 8248): ("Luanda", "CITY::ne::1159151469"),
        (547, 1939): ("Nairobi", "CITY::ne::1159151597"),
        (558, 2050): ("Lagos", "CITY::ne::1159151591"),
        (559, 12991): ("Mogadiscio", "CITY::ne::1159150715"),
        (604, 8018): ("Yushu", "CITY::ne::1159146877"),
        (754, 11448): ("Labrang", "CITY::gn::1804618"),
    },
    "tno": {
        (543, 15914): ("Antsiranana", "CITY::ne::1159149805"),
        (577, 10533): ("Kolpashevo", "CITY::ne::1159146491"),
        (654, 4800): ("Oyrot-Tura", "CITY::ne::1159146581"),
        (830, 4948): ("Dakar", "CITY::ne::1159151513"),
        (837, 4927): ("Sikasso", "CITY::ne::1159138717"),
        (863, 9205): ("Usinsk", "CITY::ne::1159148135"),
        (1120, 2003): ("Port Sudan", "CITY::ne::1159150607"),
        (1174, 13857): ("Manono", "CITY::ne::1159148491"),
        (1510, 11009): ("Ushuaia", "CITY::ne::1159148953"),
        (1539, 14249): ("Néma", "CITY::ne::1159138731"),
        (1543, 14210): ("Agadez", "CITY::ne::1159150627"),
        (1544, 4978): ("Moussoro", "CITY::gn::2427336"),
    },
}

# Reviewed state translations used only to corroborate independent local
# calibration. Graphical state districts can contain coarse shell helpers;
# those helpers never qualify as corroborating district parcels.
REVIEWED_LOCAL_STATE_TARGETS = {
    "vanilla": {
        (158, 611): ("ITA", "state_158", False),
        (763, 281): ("GER", "state_763", True),
        (763, 3384): ("GER", "state_763", True),
        (1009, 1948): ("AFG", "state_1009", True),
    },
    "tno": {
        (17, 3646): ("BRG", "state_17", True),
        (1529, 14798): ("CHL", "", False),
    },
}
REVIEWED_LOCAL_COMPONENTS = {
    # Province 14798 is Porvenir within Chilean Tierra del Fuego. Published
    # Magallanes contains mainland and islands under one feature ID.
    (1529, 14798): ("CL_ADM1_CHL-2692", (-72.1, -55.1, -68.6, -52.4)),
}
LOCAL_CONTROL_COUNT = 13
MAX_REGIONAL_CONTROL_ERROR_KM = 75.0
MAX_REGIONAL_ESTIMATE_SEPARATION_KM = 55.0

# Openings deploy Japanese divisions in the Manchukuo border states. The
# global fit excludes several named ports across that border because nearby
# scenario ownership differs from the source. Verify those places explicitly
# to restore local calibration on both sides of the frontier.
MANCHURIA_CONTROLS = {
    898: "Seishin", 957: "Vladivostok", 1693: "Heihe", 3962: "Hakodate",
    4572: "Hsinking", 10433: "Harbin", 10463: "Jiamusi",
    11771: "Mukden", 12189: "Khabarovsk", 12485: "Ulanhot",
}
MANCHURIA_REVIEW_TARGETS = {(717, pid) for pid in (783, 3944, 6806, 6811, 10521)} | {(714, 10698)}

Coordinate = tuple[float, float]


@dataclass(frozen=True)
class IslandAnchor:
    fractions: Coordinate
    label: str
    country_code: str


@dataclass(frozen=True)
class ProvincePosition:
    coord: Coordinate | None
    state_id: int | None = None
    owner: str = ""
    controller: str = ""
    province_type: str = "land"
    state_name: str = ""
    island_anchor: IslandAnchor | None = None
    local_projection: Coordinate | None = None
    district_calibration: DistrictCalibration | None = None
    inherited_city: tuple[str, str] | None = None
    state_name_zh: str = ""


@dataclass(frozen=True)
class DistrictCalibration:
    coord: Coordinate
    alternative: Coordinate
    reference_tag: str
    district_id: str
    controls: tuple[str, ...]
    median_error_km: float
    outline_fraction: Coordinate | None = None
    component: tuple[str, tuple[float, float, float, float]] | None = None


@dataclass(frozen=True)
class Location:
    source: str
    coord: Coordinate | None = None
    feature_id: str = ""
    map_owner: str = ""
    input_coord: Coordinate | None = None
    adjustment_km: float | None = None
    reason: str = ""


@dataclass(frozen=True)
class ReviewedSite:
    coord: Coordinate
    label: str
    evidence: str
    host_id: str = ""
    allowed_country: str = ""
    source: str = "host"
    metadata: dict | None = None


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _province_territories(directory: Path, bookmark: str) -> dict[int, tuple[int, str, str]]:
    cutoff = _date(bookmark)
    territories = {}
    for path in sorted(directory.glob("*.txt")):
        state = dict(dict(_parse(path.read_text(encoding="utf-8-sig", errors="replace"))).get("state", []))
        state_id = state.get("id")
        if not isinstance(state_id, str) or not state_id.isdecimal():
            continue
        history = state.get("history") or []
        dated = sorted(
            ((_date(key), fields) for key, fields in history
             if DATE_RE.fullmatch(key) and _date(key) <= cutoff and isinstance(fields, list)),
            key=lambda item: item[0],
        )
        owner = controller = ""
        for frame in [history, *(fields for _, fields in dated)]:
            for key, value in frame:
                if key == "owner" and isinstance(value, str):
                    owner = controller = value
                elif key == "controller" and isinstance(value, str):
                    controller = value
        for pid, _ in state.get("provinces", []):
            if pid.isdecimal():
                territories[int(pid)] = (int(state_id), owner, controller)
    return territories


def _island_marker_fractions(
    bitmap: Image.Image,
    anchors: dict[int, Coordinate],
    definitions: dict[int, DefinitionEntry],
    members: list[int],
    target: int,
) -> Coordinate | None:
    if target not in anchors or target not in members or target not in definitions:
        return None
    selected = [pid for pid in members if pid in anchors and pid in definitions]
    xs, ys = zip(*(anchors[pid] for pid in selected))
    # Read a bounded rectangle around the source state. Reject clipped state
    # outlines and markers whose province color has been reassigned.
    x0, y0 = max(0, math.floor(min(xs)) - 48), max(0, math.floor(min(ys)) - 48)
    x1 = min(bitmap.width, math.ceil(max(xs)) + 48)
    y1 = min(bitmap.height, math.ceil(max(ys)) + 48)
    pixels = np.asarray(bitmap.crop((x0, y0, x1, y1)).convert("RGB"), dtype=np.int32)
    x, y = anchors[target]
    if tuple(pixels[int(y) - y0, int(x) - x0]) != definitions[target].rgb:
        return None
    keys = (pixels[:, :, 0] << 16) | (pixels[:, :, 1] << 8) | pixels[:, :, 2]
    palette = [definitions[pid] for pid in selected]
    colors = [(entry.r << 16) | (entry.g << 8) | entry.b for entry in palette]
    rows, columns = np.where(np.isin(keys, colors))
    if not rows.size:
        return None
    left, top, right, bottom = columns.min(), rows.min(), columns.max(), rows.max()
    if not (0 < left < right < pixels.shape[1] - 1 and 0 < top < bottom < pixels.shape[0] - 1):
        return None
    return float((x - x0 - left) / (right - left)), float((y - y0 - top) / (bottom - top))


def _island_anchors(
    root: Path,
    anchors: dict[int, Coordinate],
    definitions: dict[int, DefinitionEntry],
    territories: dict[int, tuple[int, str, str]],
) -> dict[int, IslandAnchor]:
    result = {}
    with Image.open(root / "map/provinces.bmp") as bitmap:
        for (state_id, target), (label, country) in REVIEWED_ISLAND_OUTLINES.items():
            members = [pid for pid, (sid, _, _) in territories.items() if sid == state_id]
            fractions = _island_marker_fractions(bitmap, anchors, definitions, members, target)
            if fractions:
                result[target] = IslandAnchor(fractions, label, country)
    return result


def _source_state_names(root: Path, language: str = "english") -> dict[int, str]:
    path = root / "localisation" / language / f"state_names_l_{language}.yml"
    if not path.is_file():
        return {}
    return {
        int(state_id): label for state_id, label in re.findall(
            r'^\s*STATE_(\d+):\d*\s+"([^"]+)"', path.read_text(encoding="utf-8-sig"), re.M,
        )
    }


def _regional_affine(marker: Coordinate, controls: list[dict]):
    if len(controls) < 7:
        return None
    xy = np.array([[point["x"], point["y"]] for point in controls]) - marker
    lonlat = np.array([[point["lon"], point["lat"]] for point in controls])
    design = np.column_stack([xy, np.ones(len(xy))])
    fit, _, rank, _ = np.linalg.lstsq(design, lonlat, rcond=None)
    if rank < 3:
        return None
    try:
        alternate = tuple(map(float, LinearNDInterpolator(xy, lonlat)(0, 0)))
    except QhullError:
        return None
    projected = tuple(map(float, fit[-1]))
    if not _valid_coord(projected) or not _valid_coord(alternate):
        return None
    errors = []
    for i in range(len(xy)):
        keep = np.arange(len(xy)) != i
        fit_held_out = np.linalg.lstsq(design[keep], lonlat[keep], rcond=None)[0]
        errors.append(float(haversine_km(*(design[i] @ fit_held_out), *lonlat[i])))
    error_km = float(np.median(errors))
    if error_km > MAX_REGIONAL_CONTROL_ERROR_KM:
        return None
    return projected, alternate, error_km


def _district_calibrations(
    root: Path,
    profile: str,
    anchors: dict[int, Coordinate],
    definitions: dict[int, DefinitionEntry],
    territories: dict[int, tuple[int, str, str]],
    strategic_values: dict,
) -> dict[int, DistrictCalibration]:
    targets = REVIEWED_LOCAL_STATE_TARGETS[profile]
    if not anchors or not targets:
        return {}
    controls = {}
    for row in strategic_values.get("victory_points", ()):
        pid = row.get("province_id")
        coord = (row.get("lon"), row.get("lat"))
        if (
            pid in anchors and row.get("confidence") == "high" and row.get("name")
            and all(isinstance(value, (int, float)) for value in coord) and _valid_coord(coord)
        ):
            x, y = anchors[pid]
            controls[pid] = {**row, "x": x, "y": y}

    result = {}
    with Image.open(root / "map/provinces.bmp") as bitmap:
        for (state_id, pid), (reference_tag, district_id, allow_outline) in targets.items():
            if pid not in anchors or pid not in definitions or territories.get(pid, (None,))[0] != state_id:
                continue
            x, y = anchors[pid]
            if not (0 <= x < bitmap.width and 0 <= y < bitmap.height):
                continue
            if bitmap.getpixel((int(x), int(y)))[:3] != definitions[pid].rgb:
                continue
            nearby = sorted(
                (record for sid, record in controls.items() if sid != pid),
                key=lambda point: (point["x"] - x) ** 2 + (point["y"] - y) ** 2,
            )[:LOCAL_CONTROL_COUNT]
            estimates = _regional_affine(anchors[pid], nearby)
            if estimates is None:
                continue
            coord, alternate, error_km = estimates
            fractions = None
            if allow_outline:
                members = [p for p, (sid, _, _) in territories.items() if sid == state_id]
                fractions = _island_marker_fractions(bitmap, anchors, definitions, members, pid)
            result[pid] = DistrictCalibration(
                coord, alternate, reference_tag, district_id,
                tuple(record["name"] for record in nearby), round(error_km, 1), fractions,
                REVIEWED_LOCAL_COMPONENTS.get((state_id, pid)) if profile == "tno" else None,
            )
    return result


def _inherited_city_identities(
    base_defs: dict[int, DefinitionEntry], base_anchors: dict[int, Coordinate], base_width: int,
) -> dict[tuple[int, int], tuple[str, str]]:
    result = {}
    for key, (rgb, reference_lon, city) in INHERITED_VICTORY_POINT_NAMES.items():
        _, pid = key
        if pid not in base_anchors or pid not in base_defs or base_defs[pid].rgb != rgb:
            continue
        source_lon = 360 * base_anchors[pid][0] / base_width - 180
        if abs(source_lon - reference_lon) <= 0.5:
            result[key] = city
    return result


def _manchuria_local_projections(
    anchors: dict[int, Coordinate], strategic_values: dict,
) -> dict[int, Coordinate]:
    controls = {}
    for row in strategic_values["victory_points"]:
        pid = row.get("province_id")
        coord = (row.get("lon"), row.get("lat"))
        if (
            pid in MANCHURIA_CONTROLS and pid in anchors
            and row.get("name") == MANCHURIA_CONTROLS[pid]
            and all(isinstance(value, (int, float)) for value in coord) and _valid_coord(coord)
        ):
            controls[pid] = coord
    if controls.keys() != MANCHURIA_CONTROLS.keys():
        return {}
    chart = LinearNDInterpolator([anchors[pid] for pid in controls], list(controls.values()))
    result = {}
    for _, pid in MANCHURIA_REVIEW_TARGETS:
        if pid in anchors:
            lon, lat = map(float, chart(anchors[pid]))
            if _valid_coord((lon, lat)):
                result[pid] = (lon, lat)
    return result


def _scenario_positions(
    root: Path, scenario_id: str, coordinates: dict[int, Coordinate],
    definitions: dict[int, DefinitionEntry],
    native_anchors: dict[int, Coordinate] | None = None,
    local_projections: dict[int, Coordinate] | None = None,
    strategic_values: dict | None = None,
    inherited_cities: dict[tuple[int, int], tuple[str, str]] | None = None,
) -> dict[int, ProvincePosition]:
    bookmark = _read_json(SCENARIOS / scenario_id / "manifest.json")["bookmark_date"]
    territories = _province_territories(root / "history/states", bookmark)
    names = _source_state_names(root)
    chinese_names = _source_state_names(root, "simp_chinese")
    profile = "tno" if scenario_id == MOD_SCENARIO else "vanilla"
    island_anchors = (
        _island_anchors(root, native_anchors, definitions, territories)
        if native_anchors and profile == "vanilla" else {}
    )
    local_projections = local_projections or {}
    district_calibrations = _district_calibrations(
        root, profile, native_anchors or {}, definitions, territories, strategic_values or {},
    )
    inherited_cities = inherited_cities or {}
    return {
        pid: ProvincePosition(
            coordinates.get(pid), *(territory := territories.get(pid, (None, "", ""))),
            province_type=definition.province_type,
            state_name=names.get(territory[0], ""),
            state_name_zh=chinese_names.get(territory[0], ""),
            island_anchor=island_anchors.get(pid),
            local_projection=local_projections.get(pid) if (territory[0], pid) in MANCHURIA_REVIEW_TARGETS else None,
            district_calibration=district_calibrations.get(pid),
            inherited_city=inherited_cities.get((territory[0], pid)),
        )
        for pid, definition in definitions.items()
    }


def build_position_models(
    vanilla_root: Path, mod_root: Path | None,
) -> dict[str, dict[int, ProvincePosition]]:
    """Use the same province anchors and georeferencing as the era railways."""
    base_strategic = SCENARIOS / VANILLA_SCENARIOS[0] / "strategic_values.by_feature.json"
    vanilla_strategic = _read_json(base_strategic)
    vanilla = VanillaGeoreference.build(vanilla_root, base_strategic)
    vanilla_defs = parse_definition_csv(vanilla_root / "map/definition.csv")
    base_ids = sorted(
        pid for pid in vanilla.anchors
        if pid in vanilla_defs and vanilla_defs[pid].province_type == "land"
    )
    base_coords, _ = vanilla.positions(base_ids)
    local_projections = _manchuria_local_projections(vanilla.anchors, vanilla_strategic)
    base_width, _ = read_bmp_size(vanilla_root / "map/provinces.bmp")
    inherited_cities = _inherited_city_identities(vanilla_defs, vanilla.anchors, base_width)
    if mod_root is not None:
        mod_map = mod_root / "map"
        width, height = read_bmp_size(mod_map / "provinces.bmp")
        mod_defs = parse_definition_csv(mod_map / "definition.csv")
        anchors = {
            pid: xy for pid, xy in parse_province_anchors(mod_map / "unitstacks.txt", height).items()
            if pid in mod_defs and mod_defs[pid].province_type == "land"
        }
    models = {
        scenario_id: _scenario_positions(
            vanilla_root, scenario_id, base_coords, vanilla_defs, vanilla.anchors, local_projections,
            vanilla_strategic, inherited_cities,
        )
        for scenario_id in VANILLA_SCENARIOS
    }
    if mod_root is None:
        return models

    shared = {pid: base_coords[pid] for pid in base_coords.keys() & anchors.keys()}
    registration = ModCylindricalGeoreference(anchors, shared, width=width)
    mod_coords = {}
    for pid, xy in anchors.items():
        derived = registration.to_lonlat(*xy)
        # An ID can be reused by the mod. Keep the vanilla point only where
        # the map color and both geographic axes support the shared identity.
        same_province = (
            pid in registration.consistent_ids
            and mod_defs[pid].rgb == vanilla_defs[pid].rgb
            and float(haversine_km(*derived, *shared[pid])) <= 70
        )
        mod_coords[pid] = shared[pid] if same_province else derived
    models[MOD_SCENARIO] = _scenario_positions(
        mod_root, MOD_SCENARIO, mod_coords, mod_defs, anchors,
        strategic_values=_read_json(SCENARIOS / MOD_SCENARIO / "strategic_values.by_feature.json"),
    )
    return models


def _valid_coord(coord: Coordinate) -> bool:
    lon, lat = coord
    return math.isfinite(lon) and math.isfinite(lat) and abs(lon) <= 180 and abs(lat) <= 90


def _victory_point_hosts(strategic_values: dict) -> dict[int, tuple[Coordinate, str]]:
    hosts = {}
    for row in strategic_values.get("victory_points", ()):
        pid = row.get("province_id")
        lon, lat = row.get("lon"), row.get("lat")
        if (
            row.get("confidence") == "high"
            and isinstance(pid, int)
            and isinstance(lon, (int, float))
            and isinstance(lat, (int, float))
            and _valid_coord((lon, lat))
        ):
            hosts.setdefault(pid, ((lon, lat), str(row.get("host_feature_id") or "")))
    return hosts


def _reviewed_city_sites(
    world_cities: dict,
    wanted: dict[tuple[int, int], tuple[str, str]],
) -> dict[tuple[int, int], ReviewedSite]:
    by_name = defaultdict(list)
    wanted_labels = set(wanted.values())
    for feature in world_cities["features"]:
        props = feature["properties"]
        key = (props.get("name"), props.get("country_code"))
        if key in wanted_labels:
            by_name[key].append(feature)
    sites = {}
    for source, label in wanted.items():
        matches = by_name[label]
        city_id = REVIEWED_CITY_IDS.get(label)
        if city_id:
            matches = [record for record in matches if record["properties"].get("city_id") == city_id]
        if len(matches) != 1:
            continue
        feature = matches[0]
        coord = tuple(feature["geometry"]["coordinates"][:2])
        if _valid_coord(coord):
            sites[source] = ReviewedSite(
                coord, label[0], "source_province_name_and_world_city",
                REVIEWED_CITY_PARCELS.get(label) or feature["properties"].get("host_feature_id") or "",
            )
    return sites


def _reviewed_victory_point_aliases(
    strategic_values: dict, profile: str,
) -> dict[tuple[int, int], ReviewedSite]:
    result = {}
    for row in strategic_values.get("victory_points", ()):
        key = (row.get("state_id"), row.get("province_id"))
        evidence = REVIEWED_STRATEGIC_VICTORY_POINTS[profile].get(key)
        lon, lat = row.get("lon"), row.get("lat")
        if (
            evidence == (row.get("name"), row.get("city_id"))
            and isinstance(lon, (int, float)) and isinstance(lat, (int, float))
            and _valid_coord((lon, lat))
        ):
            result[key] = ReviewedSite(
                (lon, lat), row["name"], "source_victory_point_name_and_reviewed_city_identity",
                row.get("host_feature_id", ""), metadata={"cityId": row["city_id"]},
            )
    return result


class LandCatalog:
    def __init__(self, features: list[dict], owners: dict[str, str]):
        self.features = [
            item for item in features
            if item["id"] in owners
            and not item["geometry"].is_empty
            and item["properties"].get("interactive") is not False
            and not is_water_surface(item["properties"])
        ]
        self.owners = owners
        self.shapes = [item["geometry"] for item in self.features]
        self.tree = STRtree(self.shapes)
        self.index_by_id = {item["id"]: i for i, item in enumerate(self.features)}
        self.donors = defaultdict(list)
        self.index_by_country_code = defaultdict(set)
        for i, item in enumerate(self.features):
            props = item["properties"]
            self.index_by_country_code[str(props.get("cntr_code") or "")].add(i)
            # Shore seals close gaps alongside the actual donor parcel.
            if props.get("atl_geometry_role") in ("donor_land", "donor_island", "causeway"):
                pid = props.get("donor_province_id")
                if isinstance(pid, (int, float)) and pid > 0:
                    self.donors[int(pid)].append(i)

    def land_location(
        self, index: int, coord: Coordinate, source: str, **details,
    ) -> Location:
        fid = self.features[index]["id"]
        rounded = (round(coord[0], 6), round(coord[1], 6))
        if self.shapes[index].covers(Point(*rounded)):
            coord = rounded
        return Location(source, coord, fid, self.owners[fid], **details)

    def covering(
        self, coord: Coordinate, host_id: str = "", allowed: set[int] | None = None,
    ) -> int | None:
        point = Point(*coord)
        preferred = self.index_by_id.get(host_id)
        if preferred is not None and (allowed is None or preferred in allowed) and self.shapes[preferred].covers(point):
            return preferred
        indexes = self.tree.query(point, predicate="covered_by")
        # Resolve overlapping areas in favor of smaller enclaves.
        return min(
            (int(index) for index in indexes if allowed is None or index in allowed),
            key=lambda index: (self.shapes[index].area, self.features[index]["id"]),
            default=None,
        )

    def donor_location(self, province_id: int, coord: Coordinate | None) -> Location | None:
        indexes = self.donors.get(province_id)
        if not indexes:
            return None
        if coord is not None:
            point = Point(*coord)
            inside = [i for i in indexes if self.shapes[i].covers(point)]
            if inside:
                return self.land_location(min(inside), coord, "host")
        # The donor link identifies the source province directly. Use the
        # largest matching land piece when its map marker falls outside.
        index = max(indexes, key=lambda i: (self.shapes[i].area, self.features[i]["id"]))
        point = self.shapes[index].representative_point()
        return self.land_location(index, (point.x, point.y), "host")

    def adjust(
        self, coord: Coordinate, expected_territory: set[str], host_id: str = "",
        allowed: set[int] | None = None,
    ) -> Location | None:
        lon, lat = coord
        radius_degrees = MAX_COASTAL_ADJUSTMENT_KM / 110.0
        lon_factor = max(math.cos(math.radians(abs(lat) + radius_degrees)), 0.001)
        dx = min(radius_degrees / lon_factor, 180)
        choices = []
        for wrapped_lon in (lon, lon - 360, lon + 360):
            if wrapped_lon + dx < -180 or wrapped_lon - dx > 180:
                continue
            point = Point(wrapped_lon, lat)
            bounds = box(wrapped_lon - dx, lat - radius_degrees,
                         wrapped_lon + dx, lat + radius_degrees)
            for index in map(int, self.tree.query(bounds)):
                if allowed is not None and index not in allowed:
                    continue
                shape = self.shapes[index]
                # Scale longitude locally for a north/east distance estimate.
                metric_shape = scale(shape, xfact=lon_factor, origin=point)
                near = nearest_points(metric_shape, point)[0]
                nearest_coord = (wrapped_lon + (near.x - wrapped_lon) / lon_factor, near.y)
                inland = _inset_to_land(shape, nearest_coord)
                if inland is None:
                    continue
                distance = float(haversine_km(lon, lat, *inland))
                if distance <= MAX_COASTAL_ADJUSTMENT_KM:
                    fid = self.features[index]["id"]
                    priority = 0 if fid == host_id else 1 if self.owners[fid] in expected_territory else 2
                    choices.append((distance, priority, fid, index, inland))
        if not choices:
            return None
        closest = min(choice[0] for choice in choices)
        # Prefer the expected source jurisdiction when almost equally close.
        # Retain documented foreign deployments and avoid pulling units farther
        # inland solely to make the political colors agree.
        best = min(
            (choice for choice in choices if choice[0] <= closest + TERRITORY_TIE_KM),
            key=lambda choice: (choice[1], choice[0], choice[2]),
        )
        distance, _, _, index, inland = best
        return self.land_location(
            index, inland, "adjusted", input_coord=coord, adjustment_km=round(distance, 2),
        )


def _inset_to_land(shape, coord: Coordinate) -> Coordinate | None:
    lon, lat = coord
    border = Point(lon, lat)
    if shape.contains(border):
        return coord
    for polygon in get_parts(shape):
        if polygon.distance(border) > 1e-7:
            continue
        inside = polygon.representative_point()
        length = math.hypot(inside.x - lon, inside.y - lat)
        if not length:
            continue
        # Move just inside the shoreline so that a rounded marker still lies
        # within the same parcel.
        for degrees in (0.00002, 0.000002, 0.0000002):
            fraction = min(1.0, degrees / length)
            candidate = (
                lon + (inside.x - lon) * fraction,
                lat + (inside.y - lat) * fraction,
            )
            if polygon.contains(Point(*candidate)):
                return candidate
    # On a concave coast the chord to its representative point can start in
    # water. Probe a small neighborhood around the shared shore instead.
    for degrees in (0.000002, 0.00002, 0.0002):
        for i in range(16):
            angle = i * math.pi / 8
            candidate = (lon + math.cos(angle) * degrees, lat + math.sin(angle) * degrees)
            if shape.contains(Point(*candidate)):
                return candidate
    return coord if shape.covers(border) else None


def _locate_reviewed(reviewed: ReviewedSite, catalog: LandCatalog) -> Location:
    allowed = catalog.index_by_country_code[reviewed.allowed_country] if reviewed.allowed_country else None
    index = catalog.covering(reviewed.coord, reviewed.host_id, allowed)
    if index is not None:
        return catalog.land_location(index, reviewed.coord, reviewed.source)
    return catalog.adjust(reviewed.coord, set(), reviewed.host_id, allowed) or Location(
        "unresolved", input_coord=reviewed.coord, reason="reviewed_site_has_no_parcel",
    )


def _reviewed_island_site(anchor: IslandAnchor, catalog: LandCatalog) -> ReviewedSite | None:
    indexes = catalog.index_by_country_code.get(anchor.country_code, ())
    if not indexes:
        return None
    bounds = [catalog.shapes[i].bounds for i in indexes]
    west, east = min(b[0] for b in bounds), max(b[2] for b in bounds)
    south, north = min(b[1] for b in bounds), max(b[3] for b in bounds)
    fraction_x, fraction_y = anchor.fractions
    coord = (west + (east - west) * fraction_x, north - (north - south) * fraction_y)
    return ReviewedSite(
        coord, anchor.label, "source_province_bitmap_and_island_outline",
        allowed_country=anchor.country_code, source="projected",
    )


def _reviewed_island_component(
    site: tuple[str, str, tuple[float, float, float, float]],
    catalog: LandCatalog,
) -> ReviewedSite | None:
    name, fid, bounds = site
    index = catalog.index_by_id.get(fid)
    if index is None:
        return None
    island_area = box(*bounds)
    parts = [part for part in get_parts(catalog.shapes[index]) if island_area.covers(part)]
    if len(parts) != 1:
        return None
    point = parts[0].representative_point()
    return ReviewedSite(
        (point.x, point.y), name, "single_source_province_and_parcel_island_component",
        host_id=fid, source="projected",
    )


def _reviewed_source_state_position(position: ProvincePosition, catalog: LandCatalog) -> ReviewedSite | None:
    if position.local_projection is None:
        return None
    index = catalog.covering(position.local_projection)
    if index is None:
        return None
    fid = catalog.features[index]["id"]
    # Accept only a directly covered point consistent with the source
    # jurisdiction. This check never pulls a division toward its own country.
    if catalog.owners[fid] not in {position.owner, position.controller} - {""}:
        return None
    return ReviewedSite(
        position.local_projection, position.state_name, "source_victory_point_local_triangulation",
        host_id=fid, source="projected",
    )


def _reviewed_district_site(
    position: ProvincePosition, catalog: LandCatalog, district_groups: dict,
) -> ReviewedSite | None:
    calibration = position.district_calibration
    if calibration is None:
        return None
    shared_metadata = {
        "referenceCountry": calibration.reference_tag,
        "controlSites": calibration.controls,
        "medianLeaveOneOutErrorKm": calibration.median_error_km,
    }
    if calibration.component is not None:
        fid, bounds = calibration.component
        index = catalog.index_by_id.get(fid)
        if index is None:
            return None
        scope = box(*bounds)
        agreement = float(haversine_km(*calibration.coord, *calibration.alternative))
        if agreement > MAX_REGIONAL_ESTIMATE_SEPARATION_KM:
            return None
        for island in get_parts(catalog.shapes[index]):
            if not (scope.covers(island) and island.covers(Point(*calibration.coord))
                    and island.covers(Point(*calibration.alternative))):
                continue
            if position.coord is not None and island.covers(Point(*position.coord)):
                return None
            return ReviewedSite(
                calibration.coord, position.state_name, "source_province_local_fit_and_island_component",
                host_id=fid, source="projected", metadata={
                    **shared_metadata, "estimateSeparationKm": round(agreement, 1),
                    "corroboration": "same_island_component", "referenceFeatureId": fid,
                },
            )
        return None
    group = (
        district_groups.get("tags", {}).get(calibration.reference_tag, {})
        .get("districts", {}).get(calibration.district_id, {})
    )
    allowed = {
        catalog.index_by_id[fid] for fid in group.get("feature_ids", ())
        if fid in catalog.index_by_id and "_FB_" not in fid.upper()
    }
    if not allowed:
        return None
    if position.coord is not None and catalog.covering(position.coord, allowed=allowed) is not None:
        return None
    index = catalog.covering(calibration.coord, allowed=allowed)
    if index is None:
        return None

    agreement = float(haversine_km(*calibration.coord, *calibration.alternative))
    if (
        agreement <= MAX_REGIONAL_ESTIMATE_SEPARATION_KM
        and catalog.covering(calibration.alternative, allowed=allowed) is not None
    ):
        corroboration = "second_local_fit"
    elif calibration.outline_fraction is not None:
        bounds = [catalog.shapes[i].bounds for i in allowed]
        west, east = min(x[0] for x in bounds), max(x[2] for x in bounds)
        south, north = min(x[1] for x in bounds), max(x[3] for x in bounds)
        fraction_x, fraction_y = calibration.outline_fraction
        check = (west + (east - west) * fraction_x, north - (north - south) * fraction_y)
        corroboration = "native_state_bitmap_outline"
        agreement = float(haversine_km(*calibration.coord, *check))
        if agreement > 35:
            return None
        if catalog.covering(check, allowed=allowed) is None:
            # The outline estimate can hit a narrow seam in the district. It
            # is only a corroborating observation, never the unit's new point.
            nearby = catalog.adjust(check, set(), allowed=allowed)
            if nearby is None or nearby.adjustment_km > 5:
                return None
    else:
        return None
    return ReviewedSite(
        calibration.coord, position.state_name, "source_province_local_fit_and_reference_district",
        host_id=catalog.features[index]["id"], source="projected",
        metadata={
            **shared_metadata,
            "referenceDistrictId": calibration.district_id,
            "corroboration": corroboration,
            "estimateSeparationKm": round(agreement, 1),
        },
    )


def _locate_one(
    province_id: int,
    position: ProvincePosition | None,
    host: tuple[Coordinate, str] | None,
    catalog: LandCatalog,
    reviewed: ReviewedSite | None = None,
) -> Location:
    if position is not None and position.province_type != "land":
        return Location("unresolved", reason="source_non_land_province")
    if reviewed is not None:
        return _locate_reviewed(reviewed, catalog)
    projected = position.coord if position is not None else None
    if projected is not None and not _valid_coord(projected):
        projected = None
    if host is not None and projected is not None:
        if float(haversine_km(*projected, *host[0])) > MAX_HOST_DISAGREEMENT_KM:
            host = None
    if host is not None:
        coord, fid = host
        index = catalog.covering(coord, fid)
        if index is not None:
            return catalog.land_location(index, coord, "host")
    donor = catalog.donor_location(province_id, projected)
    if donor is not None:
        return donor
    if host is not None:
        coord, fid = host
        # A named victory point on a coarse coastline may be represented by a
        # nearby parcel. Its bounded adjustment takes priority over projection.
        adjusted = catalog.adjust(coord, set(), fid)
        if adjusted is not None:
            return adjusted
    if projected is None:
        return Location("unresolved", input_coord=host[0] if host else None,
                        reason="host_off_land" if host else "missing_province_anchor")
    index = catalog.covering(projected)
    if index is not None:
        return catalog.land_location(index, projected, "projected")
    source_territory = {position.owner, position.controller} - {""}
    return catalog.adjust(projected, source_territory) or Location(
        "unresolved", input_coord=projected, reason="no_land_within_adjustment_limit",
    )


def _scenario_land(path: Path) -> LandCatalog:
    owners = _read_json(path / "owners.by_feature.json")["owners"]
    topology = _read_json(path / "runtime_topology.topo.json")
    features = decode_topology(topology, "political")
    if "scenario_atlantropa" in topology.get("objects", {}):
        features.extend(decode_topology(topology, "scenario_atlantropa"))
    return LandCatalog(features, owners)


def locate_roster(
    scenario_id: str,
    rows: list[dict],
    positions: dict[int, ProvincePosition],
) -> tuple[list[dict], dict]:
    """Attach persistent land parcel IDs and produce a per-province audit."""
    if scenario_id not in (*VANILLA_SCENARIOS, MOD_SCENARIO):
        raise ValueError(f"Unsupported source scenario: {scenario_id!r}")
    path = SCENARIOS / scenario_id
    catalog = _scenario_land(path)
    strategic_values = _read_json(path / "strategic_values.by_feature.json")
    hosts = _victory_point_hosts(strategic_values)
    province_ids = sorted({row["provinceId"] for row in rows})
    city_profile = "tno" if scenario_id == MOD_SCENARIO else "vanilla"
    city_names = {**REVIEWED_CITY_NAMES, **REVIEWED_CITY_BY_SOURCE[city_profile]}
    known_provinces = {pid: positions[pid] for pid in province_ids if pid in positions}
    inherited = {
        (position.state_id, pid): position.inherited_city
        for pid, position in known_provinces.items() if position.inherited_city
    }
    city_names.update(inherited)
    wanted = {
        key: city_names[key]
        for pid, position in known_provinces.items()
        if (key := (position.state_id, pid)) in city_names
    }
    reviewed_sites = _reviewed_city_sites(_read_json(DATA / "world_cities.geojson"), wanted) if wanted else {}
    by_province = {
        key[1]: replace(site, evidence="inherited_native_province_identity_and_world_city")
        if key in inherited else site
        for key, site in reviewed_sites.items()
    }
    for (sid, pid), site in _reviewed_victory_point_aliases(strategic_values, city_profile).items():
        if pid in known_provinces and known_provinces[pid].state_id == sid:
            by_province.setdefault(pid, site)
    district_groups = (
        _read_json(path / "district_groups.manual.json")
        if any(position.district_calibration for position in known_provinces.values()) else {}
    )
    for pid in province_ids:
        position = positions.get(pid)
        if pid in by_province or position is None:
            continue
        if position.island_anchor:
            site = _reviewed_island_site(position.island_anchor, catalog)
        elif component_review := REVIEWED_ISLAND_COMPONENTS.get((position.state_id, pid)):
            site = _reviewed_island_component(component_review, catalog)
        else:
            site = (
                _reviewed_district_site(position, catalog, district_groups)
                or _reviewed_source_state_position(position, catalog)
            )
        if site is not None:
            by_province[pid] = site
    locations = {
        pid: _locate_one(pid, positions.get(pid), hosts.get(pid), catalog, by_province.get(pid))
        for pid in province_ids
    }
    counts = Counter({source: 0 for source in LOCATION_SOURCES})
    located_rows = []
    for row in rows:
        loc = locations[row["provinceId"]]
        counts[loc.source] += 1
        position = known_provinces.get(row["provinceId"])
        # Preserve the bookmark's own state even when its island is missing
        # from the editor or a user later moves the division elsewhere.
        region = {}
        if position and position.state_id:
            region["id"] = position.state_id
            if position.state_name:
                region["en"] = position.state_name
            if position.state_name_zh:
                region["zh"] = position.state_name_zh
        located_rows.append({
            **row,
            **({"region": region} if region else {}),
            **({"locationIssue": loc.reason} if loc.source == "unresolved" and loc.reason else {}),
            "lon": loc.coord[0] if loc.coord is not None else None,
            "lat": loc.coord[1] if loc.coord is not None else None,
            "featureId": loc.feature_id,
            "locationSource": loc.source,
        })

    unresolved, adjustments, territory_differences, reviews = [], [], [], []
    groups = Counter((row["nationTag"], row["provinceId"]) for row in rows)
    for (nation, pid), count in sorted(groups.items()):
        loc, position = locations[pid], positions.get(pid)
        base = {"nationTag": nation, "provinceId": pid, "divisionCount": count}
        reviewed = by_province.get(pid)
        if reviewed:
            prior = catalog.covering(position.coord) if position.coord is not None else None
            prior_fid = catalog.features[prior]["id"] if prior is not None else ""
            reviews.append({
                **base, "sourceStateId": position.state_id,
                "sourceStateName": position.state_name,
                "site": reviewed.label, "evidence": reviewed.evidence,
                "siteCoordinate": reviewed.coord, "projectedCoordinate": position.coord,
                "projectedFeatureId": prior_fid, "projectedMapOwner": catalog.owners.get(prior_fid, ""),
                "locationSource": loc.source, "featureId": loc.feature_id,
                **(reviewed.metadata or {}),
            })
        if loc.source == "unresolved":
            unresolved.append({
                **base, "reason": loc.reason, "inputCoordinate": loc.input_coord,
                "sourceProvinceType": position.province_type if position else "",
                "sourceStateId": position.state_id if position else None,
                "sourceStateName": position.state_name if position else "",
            })
            continue
        evidence = {
            **base, "featureId": loc.feature_id, "coordinate": loc.coord,
            "mapOwner": loc.map_owner, "sourceStateId": position.state_id if position else None,
            "sourceOwner": position.owner if position else "",
            "sourceController": position.controller if position else "",
        }
        if loc.adjustment_km is not None:
            adjustments.append({
                **evidence, "inputCoordinate": loc.input_coord,
                "distanceKm": loc.adjustment_km,
            })
        if nation != loc.map_owner:
            territory_differences.append({**evidence, "locationSource": loc.source})
    audit = {
        "countsBySource": dict(counts),
        "maxCoastalAdjustmentKm": MAX_COASTAL_ADJUSTMENT_KM,
        "maxHostDisagreementKm": MAX_HOST_DISAGREEMENT_KM,
        "unresolved": unresolved,
        "adjustments": adjustments,
        "territoryDifferences": territory_differences,
        "reviewedSites": reviews,
    }
    return located_rows, audit
