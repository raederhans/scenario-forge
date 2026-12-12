from unittest.mock import patch

import geopandas as gpd
import pandas as pd
import pytest
import shapely
from shapely.geometry import Polygon, box

from map_builder.geo.utils import simplify_polygon_coverage
from map_builder.processors.north_america import _build_us_zones
from map_builder.processors.russia_ukraine import apply_russia_ukraine_replacement


def _adjacent_parcels():
    shared = [(1, 0), (.919, .125), (1.124, .25), (1.105, .375), (.948, .5),
              (1.044, .625), (.971, .75), (1.116, .875), (1, 1)]
    return [
        Polygon([(0, 0), *shared, (0, 1)], holes=[[(.2, .2), (.35, .2), (.35, .35), (.2, .35)]]),
        Polygon([*shared, (2, 1), (2, 0)]),
    ]


def _assert_simplified_coverage(before, after):
    assert shapely.coverage_is_valid(after)
    assert shapely.coverage_union_all(after).equals(shapely.coverage_union_all(before))
    assert sum(shapely.get_num_coordinates(after)) < sum(shapely.get_num_coordinates(before))


def test_russia_adm2_simplifies_without_splitting_shared_edges():
    parcels = _adjacent_parcels()
    main = gpd.GeoDataFrame(
        {"id": ["RU", "UA"], "cntr_code": ["RU", "UA"]},
        geometry=[shapely.coverage_union_all(parcels), box(3, 0, 4, 1)], crs=4326,
    )
    ru = gpd.GeoDataFrame(
        {"shapeID": ["west", "east"], "shapeName": ["West", "East"]}, geometry=parcels, crs=4326,
    )
    ua = gpd.GeoDataFrame({"shapeID": ["ua"], "shapeName": ["Ukraine"]}, geometry=[box(3, 0, 4, 1)], crs=4326)
    with (
        patch("map_builder.processors.russia_ukraine.fetch_or_load_geojson", side_effect=[ru, ua]),
        patch("map_builder.processors.russia_ukraine.cfg.SIMPLIFY_RU_UA", .1),
    ):
        output = apply_russia_ukraine_replacement(main)

    russia = output[output["cntr_code"] == "RU"]
    assert russia["id"].tolist() == ["RU_RAY_west", "RU_RAY_east"]
    _assert_simplified_coverage(parcels, russia.geometry.array)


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
