# Texture Assets

## `paper_vintage_01.svg`

- Type: project-authored SVG tile
- Purpose: base paper texture asset for the `Old Paper` map overlay
- Source: created inside this repository for runtime tiling on the map canvas
- License: same as the repository unless stated otherwise elsewhere

This asset was visually informed by public documentation and texture references, but it does not embed or redistribute any external scan.

References consulted during implementation:

- MDN `createPattern`: https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/createPattern
- MDN `CanvasPattern.setTransform`: https://developer.mozilla.org/en-US/docs/Web/API/CanvasPattern/setTransform
- D3 geo shapes and graticules: https://d3js.org/d3-geo/shape
- Texture look reference only: https://everytexture.com/everytexture-com-stock-paper-texture-00078/

## Globe relief

The `relief-*.webp` textures encode east and north components of terrain
normals. The normals exaggerate slope for legibility and have no units of elevation.
The `elevation-*.webp` textures use their red channel to encode 0–9,000 metres
above mean sea level in equal steps. Cell averages keep broad slopes legible,
with a small contribution from local peaks to preserve mountain ridges. Ocean
depth is clipped at sea level. Polar rows converge to one height per pole.
The viewer loads one resolution of each texture it needs.

The `globe/detail/{y}-{x}.webp` tiles keep the source 60 arc-second spacing for
near views. Each tile covers 20° by 20° with 1,200 rows and columns. Tile
indices start in the northwest at 180°W and 90°N and increase eastward and
southward across 18 columns and 9 rows. Adjacent tiles share boundaries with
no overlap. The red channel uses the same height scale as the global maps.

Both sets of lossless WebP textures derive from the 60 arc-second surface grid of
[NOAA NCEI ETOPO 2022](https://doi.org/10.25921/fd45-gt74).

Run `python tools/build_globe_relief.py` from the repository root with the
[documented source raster](../../data/ETOPO_2022_v1_60s_N90W180_surface.provenance.json)
in `data/`, or pass its location with `--source-raster`. Use
`--elevation-only` to regenerate the global height maps or `--detail-only`
to rebuild the original-resolution tiles. The raw raster is only needed
to regenerate the textures.

## Globe clouds

Run `python tools/build_globe_clouds.py` with NumPy, SciPy and Pillow to rebuild the
procedural cloud maps and vortex. The two cloud tiers pack low and high
clouds in the red and green channels. The viewer chooses one tier and reuses
a single vortex for three simulated cyclones. These textures represent
illustrative weather independent of scenario dates and live observations.

## Globe night lights

The `globe/night-4096.webp` and `globe/night-2048.webp` textures store
modern night lights in red and a compact population-based enhancement mask
in green. The red channel uses area downsampling with a small contribution
from the brightest source pixel in each cell. The green channel is derived
from [the project's city population data](../../data/world_cities.geojson)
with a maximum radius of about 27 km per city core.

The red channel in `globe/night-detail/{y}-{x}.webp` keeps the original 3 km
sample spacing at the equator. Each 750 × 750 tile spans 20° by 20°. The
westernmost tile starts at 180°W and the northernmost tile starts at 90°N.
Tile indices increase eastward and southward in the same grid as the relief
tiles. The overview and detail textures suppress near-black noise and use the
same brightness scale.

The red channel is a derivative of the [2016 Black Marble 3 km grayscale
map](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/).
Black Marble imagery credit goes to Joshua Stevens, NASA Earth Observatory,
using Suomi NPP VIIRS data from Miguel Román, NASA GSFC. See the
[NASA media usage guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/).

To regenerate both texture sizes and the detail tiles, run
`python tools/build_globe_lights.py --source-image <path-to-BlackMarble_2016_3km_gray.jpg>`
with NumPy and Pillow. The source JPEG is required only to rebuild the textures.

## Globe land cover

Run `python tools/build_globe_land.py` to rebuild `globe/land-*.webp`. The
red and green channels preserve the relief normals. Blue and alpha encode
vegetation, exposed rock and ice derived from Copernicus Global Land
Service PROBA-V LC100 2019 v3.0.1 and ETOPO. The offline builder also
reads the Natural Earth physical classes in
`data/global_physical_semantics.detail.topo.json` via Pyogrio. Blue
combines LC100 cover and feathered biome weights. Alpha encodes
wetland below 128, soil at 128, exposed rock up to 192 and perennial ice
above it. The seasonal shader computes transient snow. Historical maps use the
same modern land cover. Contains modified Copernicus Service information
2020 ([dataset](https://doi.org/10.5281/zenodo.3939050)).

## Globe shores

The `globe/shore/*.webp` textures cover the Yangtze, Nile and Amazon
estuaries, the Ganges delta, the Manaus floodplain, Tokyo Bay, Sydney Harbour
and New York Harbor. Coverage comes from the
2019 PROBA-V LC100 v3.0.1 discrete classification. Each texel summarizes
four source cells, with land coverage in red and open sea in green. The
remaining coverage is permanent inland water. Marine and inland water
are aligned to the source grid at 1/504 degree, about 220 m north–south.

Contains modified Copernicus Service information 2020
([dataset](https://doi.org/10.5281/zenodo.3939050)).
Run `python tools/build_globe_shores.py` to rebuild the textures and
their geographic bounds. The builder accepts an alternate file
location with `--source-raster`.
