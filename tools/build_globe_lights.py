"""Build the globe's modern night-light textures from a local Black Marble map."""

import argparse
import json
import math
import warnings
from pathlib import Path

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "vendor/textures/globe"
CITIES = ROOT / "data/world_cities.geojson"
SOURCE_SIZE = (13500, 6750)
DETAIL_TILE_SIDE = 750
OVERVIEW_WIDTHS = (4096, 2048)
NOISE_FLOOR = 3

# A small town, a regional centre and a large metro area. Interpolate between
# the anchors on a log scale so nearby suburbs cannot overpower a city core.
POPULATION_ANCHORS = np.log10([100, 20_000, 250_000, 20_000_000])
POPULATION_WEIGHTS = [.035, .15, .45, 1.]


def read_radiance(path):
    """Read the 2016 grayscale map and suppress near-black background noise."""
    with warnings.catch_warnings():
        # The official geometry slightly exceeds Pillow's default warning
        # threshold. Keep Pillow's other size checks in place.
        warnings.filterwarnings(
            "ignore", message=r"^Image size \(91125000 pixels\)", category=Image.DecompressionBombWarning,
        )
        with Image.open(path) as image:
            if image.size != SOURCE_SIZE or image.mode != "L":
                raise ValueError("Expected Black Marble 2016 3km grayscale (13500 × 6750)")
            pixels = np.asarray(image)
    values = np.arange(256, dtype=np.float32)
    lookup = np.rint(np.maximum(0, values - NOISE_FLOOR) * (255 / (255 - NOISE_FLOOR))).astype(np.uint8)
    return lookup[pixels]


def overview_radiance(radiance, width):
    """Keep a small fraction of narrow peaks lost during area downsampling."""
    height = width // 2
    rows, columns = radiance.shape
    x_bounds = np.floor(np.arange(width) * columns / width + .5).astype(np.intp)
    y_bounds = np.floor(np.arange(height) * rows / height + .5).astype(np.intp)
    peaks = np.maximum.reduceat(np.maximum.reduceat(radiance, x_bounds, axis=1), y_bounds, axis=0)
    averages = np.asarray(Image.fromarray(radiance).resize((width, height), Image.Resampling.BOX))
    return np.rint(.78 * averages + .22 * peaks).astype(np.uint8)


def city_points(features):
    for feature in features:
        geometry = feature["geometry"]
        if not geometry or geometry["type"] != "Point":
            continue
        longitude, latitude = geometry["coordinates"][:2]
        population = float(feature["properties"].get("population") or 0)
        if population <= 0 or not math.isfinite(population):
            continue
        if not math.isfinite(longitude) or not -90 <= latitude <= 90:
            continue
        yield longitude, latitude, population


def population_cores(cities, width):
    """Put a compact population weight at each city in equirectangular space."""
    height = width // 2
    pixels = np.zeros((height, width), dtype=np.uint8)
    for lon, lat, population in cities:
        weight = float(np.interp(math.log10(population), POPULATION_ANCHORS, POPULATION_WEIGHTS))
        center_x = ((lon + 180) % 360) * width / 360 - .5
        center_y = (90 - lat) * height / 180 - .5
        # The radius ranges from about 5 km to 27 km. Compensate for the
        # shorter east-west distance per degree at high latitudes.
        radius_y = (.043 + .197 * weight) * width / 360
        radius_x = radius_y / max(.05, math.cos(math.radians(lat)))
        top = max(0, math.ceil(center_y - radius_y))
        bottom = min(height, math.floor(center_y + radius_y) + 1)
        left = math.ceil(center_x - radius_x)
        right = math.floor(center_x + radius_x) + 1
        if top < bottom and left < right:
            x_range = np.arange(left, right)
            x_dist = ((x_range - center_x) / radius_x) ** 2
            y_dist = ((np.arange(top, bottom) - center_y) / radius_y) ** 2
            falloff = np.maximum(0, 1 - x_dist - y_dist[:, None]) ** 2
            patch = np.rint(falloff * (255 * weight)).astype(np.uint8)
            columns = x_range % width
            pixels[top:bottom, columns] = np.maximum(pixels[top:bottom, columns], patch)
        # Guarantee a core even when a small city's entire footprint fits
        # between pixel centres, including in the compact tier.
        row = min(height - 1, max(0, math.floor(center_y + .5)))
        column = math.floor(center_x + .5) % width
        pixels[row, column] = max(pixels[row, column], round(255 * weight))
    return pixels


def write_detail_tiles(radiance, output):
    """Write unscaled source pixels into adjacent 20° tiles west to east, north to south."""
    output.mkdir(parents=True, exist_ok=True)
    rows, columns = radiance.shape
    count = total_bytes = 0
    for y, top in enumerate(range(0, rows, DETAIL_TILE_SIDE)):
        for x, left in enumerate(range(0, columns, DETAIL_TILE_SIDE)):
            path = output / f"{y}-{x}.webp"
            tile = radiance[top:top + DETAIL_TILE_SIDE, left:left + DETAIL_TILE_SIDE]
            Image.fromarray(tile).save(path, lossless=True, method=4)
            count += 1
            total_bytes += path.stat().st_size
    return count, total_bytes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-image", required=True, type=Path, help="Local Black Marble 2016 3km grayscale JPEG")
    args = parser.parse_args()
    radiance = read_radiance(args.source_image)
    cities = tuple(city_points(json.loads(CITIES.read_text(encoding="utf-8"))["features"]))
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for width in OVERVIEW_WIDTHS:
        red = overview_radiance(radiance, width)
        green = population_cores(cities, width)
        pixels = np.dstack((red, green, np.zeros_like(red)))
        path = OUTPUT / f"night-{width}.webp"
        Image.fromarray(pixels).save(path, lossless=True, method=4)
        print(f"{path}: {path.stat().st_size:,} bytes")
    detail = OUTPUT / "night-detail"
    count, total_bytes = write_detail_tiles(radiance, detail)
    print(f"{detail}: {count} tiles, {total_bytes:,} bytes")


if __name__ == "__main__":
    main()
