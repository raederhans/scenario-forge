import unittest

import numpy as np
from PIL import Image

from tools.build_globe_land import OUTPUT, aggregate_cover, pack_land


class GlobeLandTests(unittest.TestCase):
    def test_aggregation_mixes_cover_without_diluting_coastal_land(self):
        cells = np.array([[112, 200,  70,  70,  60,  30],
                          [ 80, 255,  70,  60,  30,  60]], dtype=np.uint8)
        cover, ice = aggregate_cover(cells, 2)
        self.assertEqual(cover[0, 0], 4)
        self.assertEqual(cover[0, 2], 194)
        np.testing.assert_allclose(ice, [[0, .75, 0]])

    def test_dry_plateau_above_treeline_is_rock_until_weather_adds_snow(self):
        normals = np.full((2, 2, 3), 128, dtype=np.uint8)
        height = np.full((2, 2), 174, dtype=np.uint8)
        cover = np.full((2, 2), 251, dtype=np.uint8)
        ice = np.array([[0., 1.], [0., 1.]])
        alpha = pack_land(normals, height, cover, ice)[:, :, 3]
        np.testing.assert_array_equal(alpha, [[192, 255], [192, 255]])

    def test_atlases_retain_normals_and_represent_distinct_land_cover(self):
        for width in (4096, 2048):
            with self.subTest(width=width), Image.open(OUTPUT / f"land-{width}.webp") as land, \
                    Image.open(OUTPUT / f"relief-{width}.webp") as relief:
                self.assertEqual(land.size, (width, width // 2))
                atlas = np.asarray(land)
                np.testing.assert_array_equal(atlas[:, :, :2], np.asarray(relief)[:, :, :2])
                self.assertGreaterEqual(atlas[:, :, 3].min(), 16)

                def sample(lon, lat):
                    x, y = int((lon + 180) * width / 360), int((90 - lat) * width / 360)
                    radius = round(.3 * width / 360)
                    return np.median(atlas[y-radius:y+radius, x-radius:x+radius, 2:], axis=(0, 1))

                self.assertLess(sample(-63, -4)[0], 50)  # Amazon
                self.assertTrue(90 < sample(114, 46)[0] < 185)  # Mongolian steppe
                self.assertGreater(sample(12, 24)[0], 225)  # Sahara
                self.assertLess(sample(12, 24)[1], 150)
                # The peak is glaciated. The wider window includes exposed rock.
                self.assertGreater(atlas[int(62.02 * width / 360), int(266.9 * width / 360), 3], 220)
                self.assertLess(sample(89.5, 22.4)[1], 48)  # Ganges delta
                self.assertLessEqual(sample(87, 34)[1], 192)  # Dry Tibetan plateau
                self.assertEqual(sample(0, -79)[1], 255)  # Polar cap
