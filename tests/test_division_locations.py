import json
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

from PIL import Image
from shapely.geometry import MultiPolygon, Point, box

from scenario_builder.hoi4.models import DefinitionEntry
from tools.division_locations import (
    DistrictCalibration,
    IslandAnchor,
    LandCatalog,
    ProvincePosition,
    _island_marker_fractions,
    _inherited_city_identities,
    _province_territories,
    locate_roster,
)


def feature(fid, geometry, **properties):
    return {"id": fid, "geometry": geometry, "properties": properties}


def unit(unit_id, province_id, tag="RED"):
    return {
        "id": unit_id,
        "nationTag": tag,
        "label": f"Division {unit_id}",
        "presetId": "inf",
        "provinceId": province_id,
        "nameSource": "explicit",
        "sourceFile": "history/units/RED_1936.txt",
    }


def locate(rows, positions, land, victories=(), scenario_id="hoi4_1936", cities=(), districts=None):
    def read(path):
        if path.name == "world_cities.geojson":
            return {"features": cities}
        if path.name == "district_groups.manual.json":
            return districts or {}
        return {"victory_points": victories}

    with (
        patch("tools.division_locations._scenario_land", return_value=land),
        patch("tools.division_locations._read_json", side_effect=read),
    ):
        return locate_roster(scenario_id, rows, positions)


class TestDivisionLocations(unittest.TestCase):
    def test_source_history_uses_cutoff_and_excludes_nested_assignments(self):
        history = Mock(spec=Path)
        files = Mock(spec=Path)
        history.glob.return_value = [files]
        files.read_text.return_value = """
            state={
                id=91
                provinces={ 8 9 }
                history={
                    owner=RED
                    if={ limit={ always=no } owner=IGN }
                    1936.7.1={ controller=BLU }
                    1937.1.1={ owner=NEW }
                }
            }
        """

        self.assertEqual(_province_territories(history, "1936.1.1.12"), {
            8: (91, "RED", "RED"), 9: (91, "RED", "RED"),
        })
        self.assertEqual(_province_territories(history, "1936.7.1.1")[8], (91, "RED", "BLU"))
        self.assertEqual(_province_territories(history, "1937.1.1.1")[8], (91, "NEW", "NEW"))

    def test_valid_city_host_preserves_a_foreign_deployment(self):
        land = LandCatalog([
            feature("home", box(-2, -2, -0.1, 2)),
            feature("foreign", box(0, -2, 2, 2)),
        ], {"home": "RED", "foreign": "BLU"})
        vps = [{"province_id": 7, "lon": 0.1, "lat": 0, "confidence": "high",
                "host_feature_id": "foreign"}]
        rows = [unit("a", 7), unit("b", 7)]
        located, audit = locate(rows, {7: ProvincePosition((0.07, 0.02), 36, "BLU", "BLU")}, land, vps)

        self.assertEqual(located, [
            {**row, "region": {"id": 36}, "lon": 0.1, "lat": 0, "featureId": "foreign", "locationSource": "host"}
            for row in rows
        ])
        self.assertEqual(audit["countsBySource"], {"host": 2, "projected": 0, "adjusted": 0, "unresolved": 0})
        self.assertEqual(len(audit["territoryDifferences"]), 1)
        self.assertEqual(audit["territoryDifferences"][0]["sourceOwner"], "BLU")
        self.assertEqual(audit["territoryDifferences"][0]["divisionCount"], 2)

    def test_prefers_projected_location_when_city_is_distant(self):
        land = LandCatalog([
            feature("correct", box(-0.1, -2, 0.1, 2)),
            feature("same-name", box(3, -2, 5, 2)),
        ], {"correct": "RED", "same-name": "RED"})
        vps = [{"province_id": 7, "lon": 4, "lat": 0, "confidence": "high",
                "host_feature_id": "same-name"}]

        located, _ = locate([unit("a", 7)], {7: ProvincePosition((0, 0))}, land, vps)

        self.assertEqual(located[0]["featureId"], "correct")
        self.assertEqual(located[0]["locationSource"], "projected")

    def test_uses_actual_parcel_if_victory_point_host_id_has_changed(self):
        land = LandCatalog([feature("after-split", box(-0.1, -2, 0.1, 2))], {"after-split": "RED"})
        vps = [{"province_id": 9, "lon": 0, "lat": 0, "confidence": "high",
                "host_feature_id": "obsolete"}]

        located, _ = locate([unit("a", 9)], {}, land, vps)

        self.assertEqual(located[0]["featureId"], "after-split")
        self.assertEqual(located[0]["locationSource"], "host")

    def test_coastal_adjustment_is_bounded_and_never_places_a_sea_province(self):
        coast = box(0, 0, 1, 1)
        land = LandCatalog([feature("coast", coast)], {"coast": "RED"})
        rows = [unit("a", 4), unit("b", 5), unit("c", 6), unit("d", 7)]
        positions = {
            4: ProvincePosition((-0.06, 0.5), 91, "RED", "RED"),
            5: ProvincePosition((-0.5, 0.5)),
            7: ProvincePosition((0.2, 0.5), province_type="sea"),
        }

        located, audit = locate(rows, positions, land)

        self.assertEqual([row["locationSource"] for row in located], [
            "adjusted", "unresolved", "unresolved", "unresolved",
        ])
        self.assertTrue(coast.covers(Point(located[0]["lon"], located[0]["lat"])))
        self.assertGreater(audit["adjustments"][0]["distanceKm"], 6)
        self.assertLess(audit["adjustments"][0]["distanceKm"], 7)
        self.assertEqual([row["reason"] for row in audit["unresolved"]], [
            "no_land_within_adjustment_limit", "missing_province_anchor", "source_non_land_province",
        ])
        self.assertTrue(all(row["lon"] is None and row["featureId"] == "" for row in located[1:]))
        self.assertEqual(json.loads(json.dumps(audit))["unresolved"][2]["sourceProvinceType"], "sea")

    def test_direct_atlantropa_donor_uses_land_and_excludes_shells(self):
        land = LandCatalog([
            feature("sea", box(0, 0, 0.5, 0.5), atl_surface_kind="sea",
                    atl_geometry_role="donor_land", donor_province_id=5),
            feature("helper", box(0, 0, 0.5, 0.5), interactive=False,
                    atl_geometry_role="donor_land", donor_province_id=5),
            feature("sealed", box(2, 2, 2.5, 2.5), atl_surface_kind="salt_flat_land",
                    atl_geometry_role="shore_seal", donor_province_id=5),
            feature("land", box(1, 1, 1.5, 1.5), atl_surface_kind="salt_flat_land",
                    atl_geometry_role="donor_land", donor_province_id=5),
        ], {"sea": "ATL", "helper": "ATL", "sealed": "ATL", "land": "RED"})

        located, _ = locate(
            [unit("a", 5), unit("b", 6)],
            {5: ProvincePosition((0.25, 0.25)), 6: ProvincePosition((0.25, 0.25))},
            land,
            scenario_id="tno_1962",
        )

        self.assertEqual((located[0]["featureId"], located[0]["locationSource"]), ("land", "host"))
        self.assertEqual(located[1]["locationSource"], "unresolved")

    def test_can_adjust_across_the_date_line_without_changing_country(self):
        islands = box(-179.99, 10, -179.94, 11)
        land = LandCatalog([feature("islands", islands)], {"islands": "BLU"})

        located, audit = locate(
            [unit("a", 8)], {8: ProvincePosition((179.96, 10.5), owner="BLU")}, land
        )

        location = located[0]
        self.assertEqual((location["featureId"], location["locationSource"]), ("islands", "adjusted"))
        self.assertEqual(location["nationTag"], "RED")
        self.assertTrue(islands.covers(Point(location["lon"], location["lat"])))
        self.assertLess(audit["adjustments"][0]["distanceKm"], 6)

    def test_reviewed_source_city_overrides_a_large_projection_error(self):
        land = LandCatalog([
            feature("incorrect", box(-150, 9, -149, 11)),
            feature("honolulu", box(-158, 21, -157, 22)),
        ], {"incorrect": "RED", "honolulu": "HAW"})
        cities = [{
            "properties": {"name": "Honolulu", "country_code": "US", "host_feature_id": "honolulu"},
            "geometry": {"coordinates": [-157.85, 21.31]},
        }]

        located, audit = locate(
            [unit("a", 4180)], {4180: ProvincePosition((-149.5, 10), 629, "USA", "USA")},
            land, cities=cities,
        )

        self.assertEqual(located[0]["featureId"], "honolulu")
        self.assertEqual(audit["reviewedSites"][0]["evidence"], "source_province_name_and_world_city")
        self.assertEqual(audit["territoryDifferences"][0]["mapOwner"], "HAW")

    def test_the_same_state_and_province_can_use_a_different_city_in_the_mod(self):
        land = LandCatalog([
            feature("libreville", box(9, 0, 10, 0.8)),
            feature("port-gentil", box(8, -1, 9, 0)),
        ], {"libreville": "BLU", "port-gentil": "BLU"})
        cities = [
            {
                "properties": {"name": name, "country_code": "GA"},
                "geometry": {"coordinates": coord},
            }
            for name, coord in [("Libreville", [9.45, 0.39]), ("Port-Gentil", [8.78, -0.72])]
        ]
        positions = {5139: ProvincePosition((9.2, 0.1), 539, "BLU")}

        vanilla, _ = locate([unit("a", 5139)], positions, land, cities=cities)
        mod, _ = locate([unit("a", 5139)], positions, land, scenario_id="tno_1962", cities=cities)

        self.assertEqual(vanilla[0]["featureId"], "libreville")
        self.assertEqual(mod[0]["featureId"], "port-gentil")

    def test_taipei_resolves_to_taiwan_parcel_when_city_overlay_also_covers_it(self):
        land = LandCatalog([
            feature("mainland-overlay", box(121.4, 25.0, 121.6, 25.1)),
            feature("TWN-1166", box(121.3, 24.9, 121.7, 25.2)),
        ], {"mainland-overlay": "CHI", "TWN-1166": "TAI"})
        cities = [{
            "properties": {"name": "Taipei", "country_code": "TW", "host_feature_id": "mainland-overlay"},
            "geometry": {"coordinates": [121.5264, 25.0531]},
        }]

        located, _ = locate(
            [unit("a", 7186)], {7186: ProvincePosition((121, 25), 524, "JAP")},
            land, cities=cities,
        )

        self.assertEqual(located[0]["featureId"], "TWN-1166")
        self.assertEqual(located[0]["nationTag"], "RED")

    def test_omitted_island_keeps_reviewed_coordinates_outside_faraway_parcel(self):
        land = LandCatalog([feature("unrelated", box(-16.2, 26.2, -16.1, 26.3))], {"unrelated": "RED"})
        cities = [{
            "properties": {"name": "Santa Cruz de Tenerife", "country_code": "ES"},
            "geometry": {"coordinates": [-16.25, 28.46]},
        }]

        located, audit = locate(
            [unit("a", 13071)], {13071: ProvincePosition(
                (-16.15, 26.25), 178, "SPR", state_name="Islas Canarias", state_name_zh="加那利群岛",
            )},
            land, cities=cities,
        )

        self.assertEqual((located[0]["featureId"], located[0]["locationSource"]), ("", "unresolved"))
        self.assertEqual(located[0]["region"], {"id": 178, "en": "Islas Canarias", "zh": "加那利群岛"})
        self.assertEqual(located[0]["locationIssue"], "reviewed_site_has_no_parcel")
        self.assertEqual(audit["unresolved"][0]["reason"], "reviewed_site_has_no_parcel")
        self.assertEqual(audit["unresolved"][0]["inputCoordinate"], (-16.25, 28.46))

    def test_island_registration_preserves_a_local_estimate_on_the_correct_island(self):
        source = Image.new("RGB", (8, 8), (0, 0, 0))
        source.paste((10, 20, 30), (2, 2, 4, 6))
        source.paste((40, 50, 60), (4, 2, 6, 6))
        definitions = {
            4: DefinitionEntry(4, 10, 20, 30, "land", True, "plains", 1),
            5: DefinitionEntry(5, 40, 50, 60, "land", True, "plains", 1),
        }
        anchors = {4: (3, 4), 5: (4, 3)}
        fractions = _island_marker_fractions(source, anchors, definitions, [4, 5], 4)
        self.assertEqual(fractions, (1 / 3, 2 / 3))
        # A reused or incorrect marker fails the native province color test.
        self.assertIsNone(_island_marker_fractions(source, {**anchors, 4: (4, 4)}, definitions, [4, 5], 4))
        land = LandCatalog([
            feature("island", box(79, 6, 82, 9), cntr_code="LK"),
            feature("other", box(79.9, 6.9, 80.1, 7.1), cntr_code="IN"),
        ], {"island": "CEY", "other": "BLU"})

        located, audit = locate([unit("a", 4)], {
            4: ProvincePosition((78, 8), 422, "ENG", island_anchor=IslandAnchor(fractions, "Ceylon", "LK")),
        }, land)

        self.assertEqual(located[0]["featureId"], "island")
        self.assertEqual(located[0]["locationSource"], "projected")
        self.assertEqual(audit["reviewedSites"][0]["evidence"], "source_province_bitmap_and_island_outline")

    def test_reviewed_single_province_island_uses_the_correct_parcel_component(self):
        attu = box(172.5, 52.8, 173.2, 52.9)
        other = box(177.2, 51.8, 177.7, 52.2)
        land = LandCatalog([
            feature("US_ZN_02_005", MultiPolygon([attu, other])),
        ], {"US_ZN_02_005": "ALK"})

        located, audit = locate([unit("a", 13067)], {
            13067: ProvincePosition((172.13, 58.15), 650, "USA"),
        }, land)

        row = located[0]
        self.assertEqual(row["locationSource"], "projected")
        self.assertTrue(attu.contains(Point(row["lon"], row["lat"])))
        self.assertEqual(audit["reviewedSites"][0]["evidence"], "single_source_province_and_parcel_island_component")

    def test_local_border_calibration_requires_direct_source_jurisdiction_coverage(self):
        land = LandCatalog([
            feature("manchukuo", box(129, 42, 131, 44)),
            feature("soviet", box(131, 42, 133, 44)),
        ], {"manchukuo": "MAN", "soviet": "SOV"})
        positions = {
            783: ProvincePosition(
                (131.8, 43.7), 717, "MAN", "MAN", state_name="Sungkiang", local_projection=(130.8, 43.7),
            ),
            3944: ProvincePosition((132, 43.2), 717, "MAN", "MAN", local_projection=(131.1, 43.2)),
        }

        located, audit = locate([unit("a", 783, "JAP"), unit("b", 3944, "JAP")], positions, land)

        self.assertEqual([r["featureId"] for r in located], ["manchukuo", "soviet"])
        self.assertEqual([r["lon"] for r in located], [130.8, 132])
        self.assertTrue(all(r["nationTag"] == "JAP" for r in located))
        self.assertEqual([r["provinceId"] for r in audit["reviewedSites"]], [783])

    def test_reviewed_district_projection_corrects_province_without_changing_the_unit_country(self):
        land = LandCatalog([
            feature("east-prussia", box(22, 54.3, 22.8, 55)),
            feature("lithuania", box(22.8, 54.3, 24, 55.5)),
        ], {"east-prussia": "GER", "lithuania": "LIT"})
        districts = {"tags": {"GER": {"districts": {"state_763": {"feature_ids": ["east-prussia"]}}}}}
        calibration = DistrictCalibration(
            (22.72, 54.87), (22.83, 54.94), "GER", "state_763",
            ("Königsberg", "Memel", "Suwałki", "Marijampolė"), 23.0, (0.8, 0.2),
        )
        positions = {281: ProvincePosition(
            (23.1, 55), 763, "GER", "GER", state_name="Königsberg", district_calibration=calibration,
        )}

        located, audit = locate([unit("a", 281, "OTHER")], positions, land, districts=districts)

        self.assertEqual((located[0]["featureId"], located[0]["nationTag"]), ("east-prussia", "OTHER"))
        self.assertEqual(audit["reviewedSites"][0]["referenceDistrictId"], "state_763")
        self.assertEqual(audit["reviewedSites"][0]["corroboration"], "native_state_bitmap_outline")
        self.assertEqual(audit["reviewedSites"][0]["projectedMapOwner"], "LIT")

    def test_projection_cannot_jump_to_country_parcel_without_local_corroboration(self):
        land = LandCatalog([
            feature("near", box(22, 54.3, 22.8, 55)),
            feature("other-german", box(22.8, 54.3, 23, 55)),
            feature("original", box(23, 54.3, 24, 55.5)),
        ], {"near": "GER", "other-german": "GER", "original": "LIT"})
        districts = {"tags": {"GER": {"districts": {"state_763": {"feature_ids": ["near"]}}}}}
        calibration = DistrictCalibration(
            (22.75, 54.7), (22.85, 54.7), "GER", "state_763", ("Königsberg", "Memel"), 23,
        )
        positions = {281: ProvincePosition((23.1, 55), 763, "GER", district_calibration=calibration)}

        located, audit = locate([unit("a", 281, "GER")], positions, land, districts=districts)

        self.assertEqual(located[0]["featureId"], "original")
        self.assertEqual(audit["reviewedSites"], [])

    def test_component_review_distinguishes_island_from_mainland_in_the_same_feature(self):
        island = box(-72, -54.8, -68.7, -52.5)
        mainland = box(-72, -52, -69, -46)
        land = LandCatalog([feature(
            "patagonia", MultiPolygon([island, mainland]),
        )], {"patagonia": "CHL"})
        calibration = DistrictCalibration(
            (-70.43, -53.2), (-70.25, -53.28), "CHL", "",
            ("Punta Arenas", "Río Grande", "Ushuaia"), 34.6,
            component=("patagonia", (-72.1, -55.1, -68.6, -52.4)),
        )
        positions = {14798: ProvincePosition(
            (-70.4, -46.1), 1529, "CHL", state_name="Chilean Tierra del Fuego",
            district_calibration=calibration,
        )}

        located, audit = locate([unit("a", 14798, "CHL")], positions, land, scenario_id="tno_1962")

        self.assertEqual(located[0]["featureId"], "patagonia")
        self.assertTrue(island.covers(Point(located[0]["lon"], located[0]["lat"])))
        self.assertEqual(audit["reviewedSites"][0]["corroboration"], "same_island_component")


    def test_inherited_city_checks_native_color_and_longitude(self):
        definition = DefinitionEntry(3944, 46, 162, 28, "land", False, "plains", 6)
        remapped = DefinitionEntry(3944, 45, 162, 28, "land", False, "plains", 6)
        anchors = {3944: (4841.66, 670)}
        self.assertEqual(
            _inherited_city_identities({3944: definition}, anchors, 5632),
            {(717, 3944): ("Hunchun", "CN")},
        )
        self.assertEqual(_inherited_city_identities({3944: remapped}, anchors, 5632), {})
        self.assertEqual(_inherited_city_identities({3944: definition}, {3944: (4700, 670)}, 5632), {})

    def test_reviewed_victory_point_rejects_a_later_homonym_match(self):
        land = LandCatalog([
            feature("original", box(-7, 12, -5, 14)),
            feature("sikasso", box(-6, 11, -5, 12)),
        ], {"original": "OTHER", "sikasso": "MLI"})
        stone = {"province_id": 4927, "state_id": 837, "name": "Sikasso", "lon": -5.67,
                 "lat": 11.32, "confidence": "low", "host_feature_id": "sikasso"}
        positions = {4927: ProvincePosition((-6.02, 13.05), 837, "MLI")}

        before, _ = locate(
            [unit("a", 4927)], positions, land, [{**stone, "city_id": "homonym"}], scenario_id="tno_1962",
        )
        after, _ = locate(
            [unit("a", 4927)], positions, land,
            [{**stone, "city_id": "CITY::ne::1159138717"}], scenario_id="tno_1962",
        )

        self.assertEqual(before[0]["featureId"], "original")
        self.assertEqual(after[0]["featureId"], "sikasso")


if __name__ == "__main__":
    unittest.main()
