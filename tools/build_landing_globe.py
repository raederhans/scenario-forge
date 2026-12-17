"""Bake the three equirectangular maps used on the landing globe in two sizes.

The editor's topology, owners, terrain, sea depth and city positions are the
only inputs. The colours and hillshade are designed for the cover illustration.
Nothing here runs during the Pages build or in the editor.
"""
from __future__ import annotations

import argparse
import colorsys
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageColor, ImageFilter
from rasterio.features import rasterize
from rasterio.transform import from_bounds

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools import build_landing_history_scrubber as maps  # noqa: E402

TEXTURES = ROOT / "vendor" / "textures" / "globe"
ASSETS = ROOT / "landing" / "assets"
SIZE = (4096, 2048)
STATES = {year: path for year, _, path in maps.STATES[:3]}


def atlas_colour(colour: str) -> tuple[int, int, int]:
    """Turn the game's saturated colours into print inks, keeping their hues."""
    r, g, b = ImageColor.getrgb(colour)
    hue, lightness, saturation = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
    hue = np.interp(hue, [0, .14, .33, .60, .77, 1], [.038, .113, .44, .556, .72, 1.038]) % 1
    if saturation < .12:
        hue = .57
    rgb = colorsys.hls_to_rgb(hue, .34 + lightness * .36, .16 + saturation * .31)
    return tuple(round(c * 255) for c in rgb)


def political_map(manifest: Path) -> tuple[np.ndarray, np.ndarray]:
    paths, countries, owners = maps.load_state(manifest)
    palette = maps.stage_palette(countries)
    tags = {"": 0}
    underlay, detail = [], []
    for layer in ["political", "scenario_atlantropa"]:
        key = "runtime_topology" if layer == "political" else "atlantropa_topology"
        if key not in paths:
            continue
        for feature in maps.hero.topology_features(paths[key], layer):
            p = feature.get("properties") or {}
            if not feature.get("geometry"):
                continue
            if layer == "scenario_atlantropa":
                # The editor draws this layer separately. Its reclaimed land and
                # replacement islands deliberately opt out of base geography.
                if p.get("atl_render_layer") != "land":
                    continue
            elif p.get("render_as_base_geography") is False:
                continue
            elif p.get("detail_tier") in maps.AGGREGATE_TIERS.get(p.get("cntr_code"), ()):
                continue
            tag = owners.get(p.get("id")) or p.get("owner_tag") or "_"
            collection = underlay if maps.is_shell_fallback(p) else detail
            collection.append((feature["geometry"], tags.setdefault(tag, len(tags))))
    # Draw twice the output resolution so the coastline and thin frontiers
    # survive downsampling, including on the far side of the sphere.
    width, height = (2 * n for n in SIZE)
    ids = rasterize(underlay + detail, out_shape=(height, width),
                    transform=from_bounds(-180, -90, 180, 90, width, height), dtype="uint16")
    colours = np.array([atlas_colour(palette[tag]) for tag in tags], dtype=np.uint8)
    colours[0] = (7, 30, 52)
    return ids, colours


def small(field: np.ndarray, blur: float = 0) -> np.ndarray:
    image = Image.fromarray(field).resize(SIZE, Image.Resampling.LANCZOS)
    if blur:
        image = image.filter(ImageFilter.GaussianBlur(blur))
    return np.asarray(image, dtype=np.float32)


def lighting() -> tuple[np.ndarray, np.ndarray]:
    # The editor stores east/north tangents in the red/green channels.
    normals = np.asarray(Image.open(TEXTURES / "relief-4096.webp"), dtype=np.float32)
    east, north = ((normals[..., i] - 128) / 124 for i in (0, 1))
    elevation = np.asarray(Image.open(TEXTURES / "elevation-4096.webp").convert("L"), dtype=np.float32)
    depth = small(np.asarray(Image.open(ROOT / "data/bathymetry/global/overview.png")))
    land = (north - east) * 63 + np.sqrt(elevation) * 2.2
    sea = (174 - depth) * .16 + np.gradient(depth, axis=1) * .34
    return land, sea


def city_lights() -> np.ndarray:
    points = np.zeros(SIZE[::-1], dtype=np.uint8)
    for city in maps.hero.read_json(ROOT / "data/city_lights/historical_1930_entries.json")["entries"]:
        x = int((city["lon"] + 180) / 360 * SIZE[0]) % SIZE[0]
        y = int((90 - city["lat"]) / 180 * SIZE[1])
        points[y, x] = round(255 * city["weight"])
    stars = np.asarray(Image.fromarray(points).filter(ImageFilter.MaxFilter(3)))
    return small(stars, .8) * 1.8 + small(stars, 4) * 4


def bake(manifest: Path, terrain: tuple[np.ndarray, np.ndarray], lights: np.ndarray) -> Image.Image:
    ids, palette = political_map(manifest)
    borders = (ids != np.roll(ids, 1, axis=0)) | (ids != np.roll(ids, 1, axis=1))
    ink = small(borders.astype(np.uint8) * 255) / 255
    coast = small((ids > 0).astype(np.uint8) * 255) / 255
    ground = small(palette[ids])
    land, sea = terrain
    shade = (land * coast + sea * (1 - coast))[..., None]
    ground += shade * np.array([.75, 1, 1.15], dtype=np.float32)
    # A narrow shadow on both sides holds the engraved line at small sizes.
    glow = small(np.asarray(ink * 255, dtype=np.uint8), 3)
    ground -= glow[..., None] * .72
    ground += ink[..., None] * np.array([185, 158, 117], dtype=np.float32)
    ground += lights[..., None] * np.array([1.0, .69, .25], dtype=np.float32)
    return Image.fromarray(np.clip(ground, 0, 255).astype(np.uint8))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ASSETS)
    parser.add_argument("--year", choices=STATES)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    terrain = lighting()
    lights = city_lights()
    for year, manifest in STATES.items():
        if args.year and year != args.year:
            continue
        full = bake(manifest, terrain, lights)
        compact = full.resize((2048, 1024), Image.Resampling.LANCZOS)
        for suffix, image, quality in (("", full, 82), ("-small", compact, 84)):
            path = args.output / f"hero-atlas-{year}{suffix}.webp"
            image.save(path, quality=quality, method=5)
            print(f"{path.name}: {path.stat().st_size:,} bytes", flush=True)


if __name__ == "__main__":
    main()
