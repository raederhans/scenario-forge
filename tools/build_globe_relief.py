"""Build the globe's tangent normals and elevation maps from NOAA ETOPO 2022.

Input provenance: data/ETOPO_2022_v1_60s_N90W180_surface.provenance.json.
Regenerate globe textures with python tools/build_globe_relief.py.
Use --detail-only to rebuild the original-resolution elevation tiles.
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image
import rasterio


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data/ETOPO_2022_v1_60s_N90W180_surface.tif"
OUTPUT = ROOT / "vendor/textures/globe"
EARTH_CIRCUMFERENCE_M = 40_030_000
ELEVATION_CEILING_M = 9_000
DETAIL_TILE_SIDE = 1_200


def validate_global_raster(source):
    if source.bounds != (-180, -90, 180, 90) or source.shape != (10800, 21600):
        raise ValueError("Expected the global ETOPO 60 arc-second surface raster")


def land_overview(source):
    """Eliminate sea depth before averaging and retain each cell's peak."""
    overview = np.empty((2048, 4096), dtype=np.float32)
    peaks = np.empty_like(overview)
    # Use the same rounded source-cell edges as Pillow's BOX filter.
    x_indices = np.floor(np.arange(4096) * (source.width / 4096) + .5).astype(np.intp)
    y_indices = np.floor(np.arange(128) * (675 / 128) + .5).astype(np.intp)
    for index in range(16):
        strip = source.read(1, window=((675 * index, 675 * (index + 1)), (0, source.width)))
        np.maximum(strip, 0, out=strip)
        rows = slice(index * 128, (index + 1) * 128)
        overview[rows] = Image.fromarray(strip).resize((4096, 128), Image.Resampling.BOX)
        columns = np.maximum.reduceat(strip, x_indices, axis=1)
        peaks[rows] = np.maximum.reduceat(columns, y_indices, axis=0)
    return overview, peaks


def quantize_elevation(height):
    """Quantize metres above sea level into a linear 8-bit channel."""
    return np.rint(np.clip(height / ELEVATION_CEILING_M, 0, 1) * 255).astype(np.uint8)


def encode_elevation(elevation, peaks):
    """Preserve highland peaks and keep the lower-resolution polar surface continuous."""
    # Keep narrow highland ridges without extending steep coastal peaks into the sea.
    peak_weight = .24 * np.clip((elevation - 150) / 1050, 0, 1)
    height = elevation + peak_weight * np.maximum(0, peaks - elevation)
    rows = height.shape[0]
    # The outer row is sampled at the pole for every longitude. Ease toward a
    # common value across the surrounding 1.5° to keep the displaced cap continuous.
    cap_rows = max(2, round(rows * 1.5 / 180))
    ramp = np.linspace(0, 1, cap_rows, dtype=np.float32)[:, None]
    ramp *= ramp * (3 - 2 * ramp)
    for cap in (height[:cap_rows], height[-cap_rows:][::-1]):
        polar_height = cap[:1].mean(dtype=np.float64)
        cap[:] = polar_height + (cap - polar_height) * ramp
    return quantize_elevation(height)


def write_detail_tiles(source, output):
    """Write adjacent 20° tiles of the 60 arc-second raster, starting at 180°W, 90°N."""
    output.mkdir(parents=True, exist_ok=True)
    tile_bytes = 0
    rows, cols = (size // DETAIL_TILE_SIDE for size in source.shape)
    for y in range(rows):
        top = y * DETAIL_TILE_SIDE
        strip = source.read(1, window=((top, top + DETAIL_TILE_SIDE), (0, source.width)))
        for x in range(cols):
            left = x * DETAIL_TILE_SIDE
            pixels = quantize_elevation(strip[:, left:left + DETAIL_TILE_SIDE])
            path = output / f"{y}-{x}.webp"
            Image.fromarray(pixels).save(path, lossless=True, method=4)
            tile_bytes += path.stat().st_size
    return rows * cols, tile_bytes


def encode_normals(elevation):
    """Encode east and north components of the outward normal. Neutral is (128, 128)."""
    rows, cols = elevation.shape
    step = EARTH_CIRCUMFERENCE_M / cols
    latitude = (0.5 - (np.arange(rows, dtype=np.float32) + 0.5) / rows) * np.pi
    # The small polar cap should not amplify subpixel DEM noise into vertical cliffs.
    east_step = step * np.maximum(0.08, np.cos(latitude))[:, None]
    east = (np.roll(elevation, 1, axis=1) - np.roll(elevation, -1, axis=1)) / (2 * east_step)
    north = np.gradient(elevation, axis=0) / step
    # Exaggerate slopes at atlas scale, then normalize to keep steep ridges bounded.
    scale = 1 / np.sqrt(east * east + north * north + (1 / 32) ** 2)
    scale[elevation <= 0] = 0
    pixels = np.zeros((rows, cols, 3), dtype=np.uint8)
    for channel, component in enumerate((east, north)):
        pixels[:, :, channel] = 128 + 4 * np.rint(component * scale * 31)
    return pixels


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-raster", type=Path, default=SOURCE)
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--elevation-only", action="store_true", help="Regenerate global elevation maps only")
    selection.add_argument("--detail-only", action="store_true", help="Regenerate original-resolution elevation tiles only")
    args = parser.parse_args()
    with rasterio.open(args.source_raster) as source:
        validate_global_raster(source)
        if not args.elevation_only:
            tile_count, tile_bytes = write_detail_tiles(source, OUTPUT / "detail")
            print(f"{OUTPUT / 'detail'}: {tile_count} tiles, {tile_bytes:,} bytes total")
        if args.detail_only:
            return
        elevation, peaks = land_overview(source)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for width in (4096, 2048):
        if width == 2048:
            elevation = elevation.reshape(1024, 2, 2048, 2).mean(axis=(1, 3))
            peaks = peaks.reshape(1024, 2, 2048, 2).max(axis=(1, 3))
        if not args.elevation_only:
            path = OUTPUT / f"relief-{width}.webp"
            Image.fromarray(encode_normals(elevation)).save(path, lossless=True, method=4)
            print(f"{path}: {path.stat().st_size:,} bytes")
        path = OUTPUT / f"elevation-{width}.webp"
        Image.fromarray(encode_elevation(elevation, peaks)).save(path, lossless=True, method=4)
        print(f"{path}: {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
