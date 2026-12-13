"""Prepare the globe's two cloud-density channels and a local storm field.

Run python tools/build_globe_clouds.py from the repository root. No network
data or geographic imagery is required.
"""

from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates


OUTPUT = Path(__file__).resolve().parents[1] / "vendor/textures/globe"


def soft_edge(x):
    t = np.clip(x, 0, 1)
    return t * t * (3 - 2 * t)


def noise(rng, x, y, cols, rows):
    """Sample a periodic field in fractional turns. The date line is not an edge."""
    values = rng.standard_normal((rows, cols), dtype=np.float32)
    return map_coordinates(values, [y * rows, x * cols], order=3, mode="grid-wrap")


def wisps(rng, x, y, width, height, layers):
    field = np.zeros_like(x)
    for index in range(layers):
        field += .71**index * noise(rng, x, y, width << index, height << index)
    return field


def cloud_bands(width):
    rng = np.random.default_rng(7901)
    height = width // 2
    y, x = np.indices((height, width), dtype=np.float32)
    x = (x + .5) / width
    y = (y + .5) / height
    latitude = np.abs(2 * y - 1)
    # Wind shear bends each front and stretches individual wisps along it.
    a = noise(rng, x, y, 14, 9)
    b = noise(rng, x, y, 24, 13)
    u = x + .012 * np.sin(25 * y + 1.15 * a) + .004 * b
    v = y + .015 * a + .006 * b
    for cx, cy, radius in ((.38, .225, .06), (.985, .285, .039), (.085, .775, .046),
                           (.662, .734, .043), (.24, .736, .07), (.71, .245, .035)):
        dx = (x - cx + .5) % 1 - .5
        dy = (y - cy) / 2
        theta = np.exp(-(dx * dx + dy * dy) / (radius * radius)) * (2.45 if cy < .5 else -2.45)
        cs = np.cos(theta) - 1
        sn = np.sin(theta)
        u += cs * dx - sn * dy
        v += 2 * (sn * dx + cs * dy)
    # Clouds near the equator and in mid-latitude storm tracks are denser
    # than those under the subtropical high-pressure belts.
    belt = np.exp(-((v - .49) / .052) ** 2)
    tracks = np.exp(-((latitude - .56) / .185) ** 2)
    humidity = -.78 + .85 * belt + .93 * tracks + .36 * noise(rng, x, y, 12, 9)
    feather = wisps(rng, u, v, 18, 25, 5)
    p = u + .0018 * feather
    q = v + .0035 * noise(rng, u, v, 41, 26)
    low = .83 * wisps(rng, p, q, 22, 21, 7) + humidity
    high = .77 * wisps(rng, u + .0018 * b, q + .003 * feather, 14, 43, 6) + .25 * feather + humidity
    # Unwarped convection breaks up the large-scale circulation into patches.
    low += .38 * wisps(rng, x, y, 105, 57, 5)
    high += .18 * wisps(rng, x, y, 124, 110, 4)
    # Converge longitudes near the poles, avoiding a pinwheel at either cap.
    polar = soft_edge((1 - latitude) / .115)
    low = soft_edge((low + .32) / 2.20) * polar
    high = soft_edge((high + .37) / 2.17) * polar
    return np.stack((low, high, np.zeros_like(high)), axis=-1)


def cyclone(width):
    rng = np.random.default_rng(3219)
    y, x = np.indices((width, width), dtype=np.float32)
    x = (x + .5) * 2 / width - 1
    y = (y + .5) * 2 / width - 1
    radius = np.hypot(x, y)
    # Tight inner eyewall, then asymmetrical bands increasingly torn into
    # filaments by differential rotation toward the outer edge.
    turbulence = wisps(rng, x, y, 4, 4, 5)
    r = radius + .02 * turbulence * soft_edge(radius / .32)
    phase = 3.6 * np.log(.15 + r)
    cs, sn = np.cos(phase), np.sin(phase)
    u, v = cs * x - sn * y, sn * x + cs * y
    bands = .44 * np.cos(12 * v) + .25 * np.sin(20 * u) + .38 * wisps(rng, u, v, 6, 8, 6)
    bands += .23 * wisps(rng, x, y, 22, 22, 4)
    front = soft_edge((bands + .82 - .83 * r) / 1.36)
    eye = soft_edge((r - .035) / .045)
    wall = 1 - soft_edge((r - .085) / .25)
    return np.maximum(front, wall) * eye * soft_edge((1 - radius) / .51)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    bands = cloud_bands(2048)
    for name, values in [
        ("clouds-2048", bands),
        ("clouds-1024", bands.reshape(512, 2, 1024, 2, 3).mean(axis=(1, 3))),
        ("cloud-vortex", cyclone(384)),
    ]:
        path = OUTPUT / f"{name}.webp"
        # Quantize each scalar before lossless compression to keep independent
        # channels intact through browser decoding.
        pixels = np.rint(values * 31).astype(np.uint8)
        pixels = np.rint(pixels * (255 / 31)).astype(np.uint8)
        Image.fromarray(pixels).save(path, lossless=True, method=5)
        print(f"{path.name}  {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
