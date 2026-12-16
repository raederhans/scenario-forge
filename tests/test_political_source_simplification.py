from unittest.mock import patch

import geopandas as gpd
import pandas as pd
import pytest
import shapely
from shapely.affinity import translate
from shapely.geometry import MultiPolygon, Polygon, box

from map_builder.geo.utils import simplify_polygon_coverage
from map_builder.processors import (
    africa_admin1, belarus, china, global_basic_admin1, north_america, poland, south_asia,
)
from map_builder.processors.north_america import _build_us_zones
from map_builder.processors.russia_ukraine import apply_russia_ukraine_replacement


def _adjacent_parcels(*, curved_border=False):
    shared = [(1, 0), (.919, .125), (1.124, .25), (1.105, .375), (.948, .5),
              (1.044, .625), (.971, .75), (1.116, .875), (1, 1)]
    border = [(2, 1), (2.01, .5), (2, 0)] if curved_border else [(2, 1), (2, 0)]
    return [
        Polygon([(0, 0), *shared, (0, 1)], holes=[[(.2, .2), (.35, .2), (.35, .35), (.2, .35)]]),
        Polygon([*shared, *border]),
    ]


def _assert_simplified_coverage(before, after):
    assert shapely.coverage_is_valid(after)
    assert shapely.coverage_union_all(after).equals(shapely.coverage_union_all(before))
    assert sum(shapely.get_num_coordinates(after)) < sum(shapely.get_num_coordinates(before))


def test_russia_and_ukraine_adm2_simplify_without_splitting_shared_edges():
    parcels = _adjacent_parcels()
    main = gpd.GeoDataFrame(
        {"id": ["RU", "UA"], "cntr_code": ["RU", "UA"]},
        geometry=[shapely.coverage_union_all(parcels), box(3, 0, 4, 1)], crs=4326,
    )
    ru = gpd.GeoDataFrame(
        {"shapeID": ["west", "east"], "shapeName": ["West", "East"]}, geometry=parcels, crs=4326,
    )
    ua = ru.set_geometry([translate(parcel, xoff=3) for parcel in _adjacent_parcels(curved_border=True)])
    with (
        patch("map_builder.processors.russia_ukraine.fetch_or_load_geojson", side_effect=[ru, ua]),
        patch("map_builder.processors.russia_ukraine.cfg.SIMPLIFY_RU_UA", .1),
    ):
        output = apply_russia_ukraine_replacement(main)

    russia = output[output["cntr_code"] == "RU"]
    assert russia["id"].tolist() == ["RU_RAY_west", "RU_RAY_east"]
    _assert_simplified_coverage(parcels, russia.geometry.array)
    ukraine = output[output["cntr_code"] == "UA"]
    assert ukraine["id"].tolist() == ["UA_RAY_west", "UA_RAY_east"]
    _assert_simplified_coverage(ua.geometry.array, ukraine.geometry.array)


def test_us_county_zones_simplify_shared_edges_across_state_lines():
    parcels = _adjacent_parcels()
    counties = gpd.GeoDataFrame(
        {"STATEFP": ["41", "32"], "COUNTYFP": ["001", "001"], "GEOID": ["41001", "32001"],
         "NAME": ["West", "East"], "NAMELSAD": ["West County", "East County"], "STUSPS": ["OR", "NV"]},
        geometry=parcels, crs=4326,
    )
    states = pd.DataFrame({"STUSPS": ["OR", "NV"], "NAME": ["Oregon", "Nevada"]})
    population = pd.DataFrame({"STATE": ["41", "32"], "COUNTY": ["001", "001"], "POPESTIMATE2024": [100, 200]})
    with (
        patch("map_builder.processors.north_america._read_zip_layer", side_effect=[counties, states]),
        patch("map_builder.processors.north_america._load_cached_csv", return_value=population),
        patch("map_builder.processors.north_america.cfg.US_FIXED_FINE_STATES", {"OR", "NV"}),
        patch("map_builder.processors.north_america.cfg.US_CITY_RENAME_TOP_N", 0),
        patch("map_builder.processors.north_america.cfg.SIMPLIFY_US_COUNTY", .1),
    ):
        zones = _build_us_zones()

    assert zones["id"].tolist() == ["US_CNTY_32001", "US_CNTY_41001"]
    assert zones["admin1_group"].tolist() == ["Nevada", "Oregon"]
    _assert_simplified_coverage(parcels, zones.geometry.array)


def test_simplification_rejects_overlapping_source_parcels():
    frame = gpd.GeoDataFrame(geometry=[box(0, 0, 1, 1), box(.9, 0, 2, 1)], crs=4326)
    with pytest.raises(ValueError, match="Test parcels.*valid polygon coverage"):
        simplify_polygon_coverage(frame, .1, label="Test parcels")


@pytest.mark.parametrize("code", ["AR", "SS", "TD", "GB", "BA", "ID", "BF", "GN", "CI", "MW", "UG", "SO"])
def test_basic_admin1_keeps_neighbor_border_islands_holes_and_groups(code):
    west, east = _adjacent_parcels(curved_border=True)
    island = box(3, .2, 3.2, .4)
    border = [(2, 1), (2.01, .5), (2, 0)]
    parcels = [MultiPolygon([west, island]), east]
    neighbor = Polygon([*border, (2.5, 0), (2.5, 1)])
    source = gpd.GeoDataFrame(
        {"id": ["W", "E"], "admin1_group": ["West", "East"]}, geometry=parcels, crs=4326,
    )
    shell = box(-1, -1, 4, 2)
    if code in {"AR", "GB", "BA", "ID"}:
        result = global_basic_admin1._clip_features_to_shell(source, shell, iso_code=code, tolerance=.1)
    else:
        with patch.object(africa_admin1.cfg, "SIMPLIFY_AFRICA_ADMIN1", .1):
            result = africa_admin1._clip_features_to_shell(source, shell, iso_code=code)

    assert result.set_index("id")["admin1_group"].to_dict() == {"W": "West", "E": "East"}
    _assert_simplified_coverage(parcels, result.geometry.array)
    assert shapely.coverage_is_valid([*result.geometry, neighbor])


@pytest.mark.parametrize("module,code,tolerance", [
    (china, "CN", "SIMPLIFY_CHINA"),
    (poland, "PL", "SIMPLIFY_NUTS3"),
])
def test_country_replacement_keeps_shared_edges_and_other_countries(module, code, tolerance):
    parcels = _adjacent_parcels(curved_border=True)
    names = ["West", "East"]
    source = gpd.GeoDataFrame(
        {"shapeID": ["1", "2"], "shapeName": names, "terc": ["1", "2"], "name": names},
        geometry=parcels, crs=4326,
    )
    base = gpd.GeoDataFrame({"cntr_code": ["ZZ"]}, geometry=[box(4, 0, 5, 1)], crs=4326)
    replace = china.apply_china_replacement if module is china else poland.apply_poland_replacement
    with patch.object(module, "fetch_or_load_geojson", return_value=source), patch.object(module.cfg, tolerance, .1):
        result = replace(base)

    assert result.iloc[0].geometry.equals(base.iloc[0].geometry)
    country = result[result.cntr_code == code]
    assert country["name"].tolist() == names
    _assert_simplified_coverage(parcels, country.geometry.array)


def test_india_does_not_simplify_away_the_cut_along_china():
    parcels = _adjacent_parcels(curved_border=True)
    source = gpd.GeoDataFrame(
        {"shapeID": ["1", "2"], "shapeName": ["West", "East"]}, geometry=parcels, crs=4326,
    )
    border = Polygon([(0, 0), (.01, .5), (0, 1), (-1, 1), (-1, 0)])
    base = gpd.GeoDataFrame({"cntr_code": ["CN"]}, geometry=[border], crs=4326)
    with (
        patch.object(south_asia, "fetch_or_load_geojson", return_value=source),
        patch.object(south_asia, "fetch_ne_zip", return_value=gpd.GeoDataFrame()),
        patch.object(south_asia.cfg, "SIMPLIFY_INDIA", .1),
    ):
        result = south_asia.apply_south_asia_replacement(base, base)
    assert shapely.coverage_is_valid(result.geometry.array)
    _assert_simplified_coverage(shapely.difference(parcels, border), result[result.cntr_code == "IN"].geometry.array)


def test_canada_aligns_noisy_shared_vertices_before_simplifying():
    west, east = _adjacent_parcels(curved_border=True)
    source = gpd.GeoDataFrame(
        {"FED_NUM": ["35001", "35002"], "ED_NAMEE": ["West", "East"]},
        geometry=[west, Polygon([(x - 1e-11 if x < 2 else x, y) for x, y in east.exterior.coords])], crs=4326,
    )
    assert not shapely.coverage_is_valid(source.geometry.array)
    with (
        patch.object(north_america, "_read_zip_layer", return_value=source),
        patch.object(north_america.cfg, "SIMPLIFY_CANADA_FED", .1),
    ):
        result = north_america._build_canada_fed()
    assert result.id.tolist() == ["CA_FED_35001", "CA_FED_35002"]
    _assert_simplified_coverage([west, east], result.geometry.array)
    assert (shapely.get_precision(result.geometry.array) == 0).all()


def test_alignment_refuses_to_discard_an_island_or_hide_real_overlap():
    for west, east in [
        (MultiPolygon([box(0, 0, 1, 1), box(3, 0, 3 + 1e-10, 1)]), box(1 - 1e-11, 0, 2, 1)),
        (box(0, 0, 1, 1), box(.9, 0, 2, 1)),
    ]:
        source = gpd.GeoDataFrame(geometry=[west, east], crs=4326)
        with pytest.raises(ValueError, match="valid polygon coverage"):
            simplify_polygon_coverage(source, .1, label="Test parcels", snap_grid=1e-8)


def test_intersection_roundoff_does_not_move_unrelated_boundary_vertices():
    tip = 1.123456789012345
    west = Polygon([(0, 0), (1, 0), (1, 1), (.5 + 1e-14, 1), (.5, tip), (.5, 1), (0, 1)])
    east = box(1 - 1e-14, 0, tip, 1)
    source = gpd.GeoDataFrame(geometry=[west, east], crs=4326)
    assert not shapely.coverage_is_valid(source.geometry.array)
    result = simplify_polygon_coverage(
        source, .1, label="Clipped", simplify_boundary=False, snap_grid=1e-12
    )
    assert shapely.coverage_is_valid(result.geometry.array)
    assert shapely.coverage_union_all(result.geometry.array).equals(box(0, 0, tip, 1))


def test_mexico_simplifies_across_state_zones():
    parcels = _adjacent_parcels(curved_border=True)
    source = gpd.GeoDataFrame(
        {"shapeID": ["1", "2"], "shapeName": ["West", "East"], "shapeISO": ["MX-A", "MX-B"]},
        geometry=parcels, crs=4326,
    )
    with (
        patch.object(north_america, "fetch_or_load_geojson", return_value=source),
        patch.object(north_america, "_load_admin1_country", return_value=gpd.GeoDataFrame()),
        patch.object(north_america.cfg, "MX_TARGET_UNITS", 2),
        patch.object(north_america.cfg, "SIMPLIFY_MEXICO_ZONES", .1),
    ):
        result = north_america._build_mexico_zones()
    assert result.admin1_group.tolist() == ["A", "B"]
    _assert_simplified_coverage(parcels, result.geometry.array)


def test_belarus_simplifies_across_hybrid_groups():
    parcels = _adjacent_parcels(curved_border=True)
    source = gpd.GeoDataFrame({"admin1_group": ["West", "East"]}, geometry=parcels, crs=4326)
    with patch.object(belarus.cfg, "SIMPLIFY_BLR_HYBRID", .1):
        hybrid = belarus._simplify_output(source)
    assert hybrid.admin1_group.tolist() == ["West", "East"]
    _assert_simplified_coverage(parcels, hybrid.geometry.array)
