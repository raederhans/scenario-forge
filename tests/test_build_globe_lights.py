import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

from tools.build_globe_lights import (
    DETAIL_TILE_SIDE,
    OUTPUT,
    OVERVIEW_WIDTHS,
    ROOT,
    overview_radiance,
    population_cores,
    write_detail_tiles,
)


def globe_pixel(lon, lat, width):
    return int((90 - lat) * width / 360), int((lon + 180) * width / 360)


class GlobeLightsTests(unittest.TestCase):
    def test_overview_keeps_a_faint_isolated_light_without_diffusing_it(self):
        radiance = np.zeros((8, 16), dtype=np.uint8)
        radiance[3, 5] = 120
        radiance[4:6, 6:8] = 140
        overview = overview_radiance(radiance, 8)
        self.assertGreater(overview[1, 2], 30)
        self.assertLess(overview[1, 2], 120)
        self.assertEqual(overview[2, 3], 140)
        self.assertEqual(np.count_nonzero(overview), 2)

    def test_population_core_preserves_size_order_and_wraps_the_antimeridian(self):
        cities = [(179.91, 0, 20_000_000), (179.91, 0, 250_000),
                  (2, 48, 20_000), (-58, -34, 250_000)]
        for width in OVERVIEW_WIDTHS:
            with self.subTest(width=width):
                cores = population_cores(cities, width)
                self.assertEqual(cores[globe_pixel(179.91, 0, width)], 255)
                self.assertGreater(cores[width // 4, 0], 0)
                self.assertEqual(cores[globe_pixel(2, 48, width)], 38)
                self.assertEqual(cores[globe_pixel(-58, -34, width)], 115)
                self.assertEqual(cores[globe_pixel(175, 0, width)], 0)

    def test_detail_tiles_keep_exact_neighbours_and_orientation(self):
        side = DETAIL_TILE_SIDE
        radiance = np.zeros((side * 2, side * 2), dtype=np.uint8)
        radiance[side - 1:side + 1, side - 1:side + 1] = [[12, 60], [134, 224]]
        runtime = ROOT / ".runtime" / "tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=runtime) as path:
            count, _ = write_detail_tiles(radiance, Path(path))
            self.assertEqual(count, 4)
            for y in range(2):
                for x in range(2):
                    with Image.open(Path(path) / f"{y}-{x}.webp") as image:
                        expected = radiance[y * side:(y + 1) * side, x * side:(x + 1) * side]
                        np.testing.assert_array_equal(np.asarray(image)[:, :, 0], expected)

    def test_published_global_tiers_keep_night_lights_and_population_separate(self):
        for width in OVERVIEW_WIDTHS:
            with self.subTest(width=width), Image.open(OUTPUT / f"night-{width}.webp") as image:
                self.assertEqual(image.size, (width, width // 2))
                lights = np.asarray(image)
                self.assertEqual(image.getextrema()[2], (0, 0))
                for lon, lat in ((-74, 40.7), (139.7, 35.7)):
                    y, x = globe_pixel(lon, lat, width)
                    self.assertGreater(lights[y - 2:y + 3, x - 2:x + 3, 0].max(), 175)
                    self.assertGreater(lights[y - 2:y + 3, x - 2:x + 3, 1].max(), 220)
                np.testing.assert_array_equal(lights[globe_pixel(-130, -35, width)], 0)

    def test_published_detail_tiles_cover_the_global_grid(self):
        folder = OUTPUT / "night-detail"
        expected = {f"{y}-{x}.webp" for y in range(9) for x in range(18)}
        self.assertEqual({path.name for path in folder.glob("*.webp")}, expected)
        for name in expected:
            with Image.open(folder / name) as image:
                self.assertEqual(image.size, (DETAIL_TILE_SIDE, DETAIL_TILE_SIDE), name)
        with Image.open(folder / "2-5.webp") as us_east_coast:
            self.assertEqual(us_east_coast.getextrema()[0], (0, 255))
