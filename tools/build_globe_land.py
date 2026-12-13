"""Pack a global land palette with the globe's existing terrain normals.

Contains modified Copernicus Service information 2020. Source: Copernicus
Global Land Service LC100 v3.0.1 (2019), doi:10.5281/zenodo.3939050.
Run after tools/build_globe_relief.py to include its ETOPO 2022 elevations.
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from pyogrio import read_dataframe
import rasterio
from rasterio.windows import Window


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data/PROBAV_LC100_global_v3.0.1_2019_discrete.tif"
LANDFORMS = ROOT / "data/global_physical_semantics.detail.topo.json"
OUTPUT = ROOT / "vendor/textures/globe"
WIDTH = 4096
SAMPLES = 8

# Interpolate continuous amounts of vegetation and exposed ground, never
# category numbers. Keep the land of coastal cells independent of the ocean.
COVER = np.full(256, -1, dtype=np.int16)
COVER[[20, 30, 40, 50, 60, 70, 90, 100]] = [174, 136, 116, 154, 252, 185, 83, 168]
COVER[111:117] = [14, 4, 28, 34, 24, 22]
COVER[121:127] = [68, 47, 80, 76, 72, 73]


def aggregate_cover(classes, samples):
    """Return a vegetation gradient and perennial ice fraction among land samples."""
    rows, cols = classes.shape
    shape = (rows // samples, samples, cols // samples, samples)
    values = COVER[classes.reshape(shape)]
    counts = (values >= 0).sum(axis=(1, 3), dtype=np.int32)
    total = np.maximum(values, 0).sum(axis=(1, 3), dtype=np.int32)
    ice = (classes.reshape(shape) == 70).sum(axis=(1, 3), dtype=np.int32)
    cover = np.where(counts, total / np.maximum(1, counts), 145)
    return np.rint(cover).astype(np.uint8), ice / np.maximum(1, counts)


def read_cover(source):
    if source.crs != "EPSG:4326" or not np.allclose(source.bounds, (-180, -60, 180, 80)):
        raise ValueError("Expected the Copernicus LC100 2019 WGS84 discrete classification raster")
    # Read small strips of the 51-billion-sample source grid. Sample each
    # atlas cell at 8x8 positions before mixing urban, forest and open land.
    cover = np.full((WIDTH // 2, WIDTH), 145, dtype=np.uint8)
    ice = np.ones_like(cover, dtype=np.float32)
    start = round(10 * WIDTH / 360)
    end = round(150 * WIDTH / 360)
    for y in range(start, end, 32):
        stop = min(end, y + 32)
        top = (y * 360 / WIDTH - 10) / -source.transform.e
        height = ((stop - y) * 360 / WIDTH) / -source.transform.e
        values = source.read(1, window=Window(0, top, source.width, height),
                             out_shape=((stop - y) * SAMPLES, WIDTH * SAMPLES))
        cover[y:stop], ice[y:stop] = aggregate_cover(values, SAMPLES)
    return cover, ice


def pack_land(normals, height, cover, ice):
    """Keep RG bit-exact. B runs from closed forest to sand, A from soil to ice."""
    rows, cols = cover.shape
    latitude = (np.pi * (.5 - (np.arange(rows, dtype=np.float32) + .5) / rows))[:, None]
    snow_line = 5000 - 3400 * np.clip((np.abs(np.sin(latitude)) - .40) / .47, 0, 1)
    elevation = height.astype(np.float32) * (9000 / 255)
    # Bare ground in a mountain belt is rock rather than sand. Use relief
    # as well as absolute height to spare the broad, dry inland plateaux.
    slope = np.linalg.norm((normals[:, :, :2].astype(np.float32) - 128) / 124, axis=2)
    alpine = np.clip((elevation - snow_line + 1650) / 1450, 0, 1)
    rock = np.maximum(alpine, np.clip((slope - .42) / .49, 0, 1) * (.24 + .76 * cover / 255))
    # A high, dry plateau can sit above the climatological snow line.
    # Reserve permanent ice for the source class. The date drives snow.
    snow = ice
    pixels = np.empty((rows, cols, 4), dtype=np.uint8)
    pixels[:, :, :2] = normals[:, :, :2]
    pixels[:, :, 2] = cover
    # Leave alpha nonzero at every texel, so transparent WebP optimizations
    # cannot discard the RG normal or vegetation beneath an empty mask.
    pixels[:, :, 3] = np.rint(128 + 127 * (snow + (1 - snow) * .5 * rock))
    return pixels


# Anchor the continuous LC100 vegetation gradient without flattening the
# original mosaic. The overlays may cross one another and the relief base.
BIOMES = {
    "forest_temperate": (76, .27),
    "grassland_steppe": (149, .34),
    "desert_bare": (245, .42),
    "rainforest_tropical": (28, .38),
    "tundra_ice": (166, .28),
}
RELIEF = {
    "basin_lowlands": (105, .16),
    "plains_lowlands": (131, .09),
    "upland_plateau": (168, .13),
    "mountain_hills": (155, .06),
    "mountain_high_relief": (183, .10),
    "wetlands_delta": (74, .38),
}


def blend_landforms(pixels, features):
    """Bake continuous habitat, rock and floodplain weights in the existing BA pair."""
    rows, cols = pixels.shape[:2]
    transform = from_bounds(-180, -90, 180, 90, cols, rows)
    dry = pixels[:, :, 2].astype(np.float32)
    mineral = pixels[:, :, 3].astype(np.float32)
    slope = np.linalg.norm((pixels[:, :, :2].astype(np.float32) - 128) / 124, axis=2)
    # The terrain mesh and snow mask use these normals independently.
    # Feather only contributions from the atlas, never the underlying map.
    for kind, (target, strength) in (RELIEF | BIOMES).items():
        polygons = features.geometry[features.atlas_class == kind]
        if polygons.empty:
            continue
        mask = rasterize(polygons, out_shape=(rows, cols), transform=transform,
                         default_value=255, dtype="uint8")
        soft = Image.fromarray(mask).filter(ImageFilter.GaussianBlur(cols / 2350))
        weight = np.asarray(soft).astype(np.float32) / 255
        if kind == "wetlands_delta":
            weight *= np.clip(1 - slope * 2, 0, 1) * np.clip((143 - mineral) / 15, 0, 1)
            # Values below neutral soil encode wetness. Alpha stays nonzero
            # so WebP and unpremultiplied bitmap uploads retain the normals.
            mineral -= 112 * weight
        elif kind in ("mountain_high_relief", "mountain_hills", "upland_plateau"):
            weight *= np.clip((slope - .08) * 1.6, 0, 1)
            rock = 186 if kind == "mountain_high_relief" else 166
            mineral += np.maximum(0, rock - mineral) * weight * .48
        # Lowland classes should not turn closed forest or desert into farmland.
        elif kind in ("basin_lowlands", "plains_lowlands"):
            weight *= np.clip(1 - np.abs(dry - 128) / 110, 0, 1)
        dry += (target - dry) * weight * strength
    pixels[:, :, 2] = np.rint(dry)
    pixels[:, :, 3] = np.rint(mineral)
    return pixels


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-raster", type=Path, default=SOURCE)
    args = parser.parse_args()
    features = read_dataframe(LANDFORMS, columns=["atlas_class"])
    with rasterio.open(args.source_raster) as source:
        cover, ice = read_cover(source)
    for width in (WIDTH, WIDTH // 2):
        if width != WIDTH:
            shape = (width // 2, 2, width, 2)
            cover = np.rint(cover.reshape(shape).mean(axis=(1, 3))).astype(np.uint8)
            ice = ice.reshape(shape).mean(axis=(1, 3))
        with Image.open(OUTPUT / f"relief-{width}.webp") as relief, \
                Image.open(OUTPUT / f"elevation-{width}.webp") as elevation:
            pixels = pack_land(np.asarray(relief), np.asarray(elevation)[:, :, 0], cover, ice)
        blend_landforms(pixels, features)
        path = OUTPUT / f"land-{width}.webp"
        Image.fromarray(pixels).save(path, lossless=True, method=4)
        print(f"{path}: {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
