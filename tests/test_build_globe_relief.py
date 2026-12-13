import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds

from tools.build_globe_relief import (
    DETAIL_TILE_SIDE,
    ELEVATION_CEILING_M,
    OUTPUT,
    ROOT,
    encode_elevation,
    encode_normals,
    write_detail_tiles,
)


class GlobeReliefTests(unittest.TestCase):
    def test_normals_face_downhill_across_meridian_and_northward(self):
        # Surface rises toward the east and south. At the west edge the slope
        # reverses because its western neighbour is the final column.
        elevation = np.arange(12, dtype=np.float32).reshape(1, 12) * 20_000
        elevation = elevation + np.arange(6, dtype=np.float32).reshape(6, 1) * 20_000
        pixels = encode_normals(elevation)
        self.assertLess(pixels[2, 2, 0], 128)
        self.assertGreater(pixels[2, 2, 1], 128)
        self.assertGreater(pixels[2, 0, 0], 128)
        np.testing.assert_array_equal(pixels[0, 0, :2], [128, 128])

    def test_published_tiers_have_terrain_on_land_and_neutral_mid_ocean(self):
        for width in (4096, 2048):
            with self.subTest(width=width), Image.open(OUTPUT / f"relief-{width}.webp") as image:
                self.assertEqual(image.size, (width, width // 2))

                def shading(lon, lat):
                    x = round((0.5 + lon / 360) * width)
                    y = round((0.5 - lat / 180) * width / 2)
                    r = round(width / 360)
                    area = np.asarray(image.crop((x-r, y-r, x+r, y+r)), dtype=float)
                    return np.linalg.norm(area[:, :, :2] - 128, axis=2)

                self.assertEqual(shading(-30, 30).max(), 0)
                self.assertGreater(np.median(shading(9, 46.3)), 40)
                self.assertGreater(np.median(shading(85, 28)), 40)
                self.assertLess(np.median(shading(5, 52)), 12)

    def test_height_encoding_preserves_highland_peaks_and_sea_level(self):
        overview = np.zeros((360, 8), dtype=np.float32)
        peaks = np.zeros_like(overview)
        overview[10, 2:5] = [100, 2000, 15_000]
        peaks[10, 1:5] = [4000, 250, 4000, 15_000]
        overview[-2:, 4:] = peaks[-2:, 4:] = 4000
        pixels = encode_elevation(overview, peaks)
        self.assertEqual(pixels[10, 1], 0)
        self.assertEqual(pixels[10, 2], round(100 * 255 / ELEVATION_CEILING_M))
        self.assertEqual(pixels[10, 3], round(2480 * 255 / ELEVATION_CEILING_M))
        self.assertEqual(pixels[10, 4], 255)
        np.testing.assert_array_equal(pixels[-1], round(2000 * 255 / ELEVATION_CEILING_M))
        np.testing.assert_array_equal(
            pixels[-2, [0, 7]], np.rint(np.array([1000, 3000]) * 255 / ELEVATION_CEILING_M),
        )

    def test_published_elevation_retains_mountains_without_a_seam_or_nonzero_ocean_floor(self):
        for width in (4096, 2048):
            with self.subTest(width=width), Image.open(OUTPUT / f"elevation-{width}.webp") as image:
                self.assertEqual(image.size, (width, width // 2))
                height = np.asarray(image, dtype=np.float32)[:, :, 0] * (ELEVATION_CEILING_M / 255)

                def neighbourhood(lon, lat):
                    x = int((0.5 + lon / 360) * width)
                    y = int((0.5 - lat / 180) * width / 2)
                    r = round(width / 360)
                    return height[y-r:y+r, x-r:x+r]

                self.assertEqual(neighbourhood(-30, 30).max(), 0)
                self.assertLess(neighbourhood(5, 52).max(), 150)
                self.assertGreater(neighbourhood(9, 46.3).max(), 2_500)
                self.assertGreater(neighbourhood(86.9, 28).max(), 6_400)
                self.assertGreater(neighbourhood(-72, -13).max(), 4_800)
                self.assertEqual(np.ptp(height[0]), 0)
                self.assertEqual(np.ptp(height[-1]), 0)
                seam = np.abs(height[:, 0] - height[:, -1])
                self.assertLess(np.percentile(seam, 99), 150)

    def test_detail_tiles_preserve_source_cells_on_both_sides_of_a_boundary(self):
        side = DETAIL_TILE_SIDE
        grid = np.full((side * 2, side * 2), -1000, dtype=np.int16)
        grid[:side, side:] = 1000
        grid[side:, :side] = 4000
        grid[side:, side:] = 8000
        grid[side-1:side+1, side-1:side+1] = [[123, 456], [654, 987]]
        runtime = ROOT / ".runtime" / "tmp"
        runtime.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=runtime) as tmp_dir, MemoryFile() as memory:
            with memory.open(
                driver="GTiff", width=side * 2, height=side * 2, count=1, dtype=grid.dtype,
                transform=from_bounds(-180, -90, 180, 90, side * 2, side * 2),
            ) as source:
                source.write(grid, 1)
                count, _ = write_detail_tiles(source, Path(tmp_dir))
            self.assertEqual(count, 4)
            for y in range(2):
                for x in range(2):
                    with Image.open(Path(tmp_dir) / f"{y}-{x}.webp") as image:
                        original = grid[y*side:(y+1)*side, x*side:(x+1)*side]
                        expected = np.rint(np.maximum(original, 0) * (255 / ELEVATION_CEILING_M))
                        np.testing.assert_array_equal(np.asarray(image)[:, :, 0], expected)

    def test_published_detail_tiles_cover_the_globe_at_source_resolution(self):
        folder = OUTPUT / "detail"
        expected = {f"{y}-{x}.webp" for y in range(9) for x in range(18)}
        self.assertEqual({path.name for path in folder.glob("*.webp")}, expected)
        for name in expected:
            with Image.open(folder / name) as image:
                self.assertEqual(image.size, (DETAIL_TILE_SIDE, DETAIL_TILE_SIDE), name)
        with Image.open(folder / "3-13.webp") as himalayas:
            self.assertGreater(np.max(np.asarray(himalayas)[:, :, 0]), 225)
        with Image.open(folder / "4-3.webp") as pacific:
            self.assertEqual(pacific.getextrema()[0], (0, 0))
