import unittest

import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from rasterio.windows import Window

from tools.build_globe_shores import aligned_window, pack_coverage


class GlobeShoreTests(unittest.TestCase):
    def test_partial_coast_and_inland_water_keep_separate_coverage(self):
        source = np.array([
            [40, 200, 80, 80, 200, 0],
            [90, 200, 80, 80, 255, 0],
        ], dtype=np.uint8)
        self.assertEqual(pack_coverage(source).tolist(), [[[128, 127, 0], [0, 0, 0], [0, 255, 0]]])

    def test_empty_classification_texel_uses_neighbouring_samples(self):
        source = np.array([
            [40, 40, 0, 255, 80, 80],
            [40, 40, 0, 0, 80, 80],
        ], dtype=np.uint8)
        self.assertEqual(pack_coverage(source).tolist(), [[[255, 0, 0], [128, 0, 0], [0, 0, 0]]])
        with self.assertRaises(ValueError):
            pack_coverage(np.zeros((2, 2), dtype=np.uint8))

    def test_crop_contains_requested_extent_and_aligns_to_texel_edges(self):
        transform = from_origin(10, 50, .25, .25)
        with MemoryFile() as memory, memory.open(
            driver="GTiff", height=16, width=16, count=1, dtype="uint8", crs="EPSG:4326", transform=transform,
        ) as source:
            window = aligned_window(source, (10.66, 48.37, 12.77, 49.69))
            self.assertEqual(window, Window(2, 0, 10, 8))
            self.assertEqual(source.window_bounds(window), (10.5, 48.0, 13.0, 50.0))
            with self.assertRaises(ValueError):
                aligned_window(source, (9.88, 48.37, 12.77, 49.69))
