# Landing page and README artwork

The homepage renders the same scenario data in two ways. Its globe uses three equirectangular maps. Its flat atlas draws country fills on canvas and borders, names, railways and cities in SVG. The release build ships the committed assets. Regenerate them when the underlying data or artwork changes.

Paths below are relative to `landing/assets/` unless they start with a repository directory.

## Rebuilding the cover

Use the project Python environment with `requirements-dev.lock.txt`, run `npm ci` and install Chromium with `npx playwright install chromium`. Run the following from the repository root.

```sh
npm run build:landing-globe
npm run build:landing-art
```

- [The globe builder](../../tools/build_landing_globe.py) reads each scenario's topology and ownership through the [flat atlas builder](../../tools/build_landing_history_scrubber.py). It renders borders at twice the output resolution and combines them with the editor’s elevation and relief textures in `vendor/textures/globe/` and the depth overview in `data/bathymetry/global/`. Each year has a 4096 × 2048 `hero-atlas-<year>.webp` and a 2048 × 1024 `hero-atlas-<year>-small.webp` for smaller displays and memory-constrained devices. The browser only needs one resolution on the globe. To update just 1962, run `npm run build:landing-globe -- --year 1962`.
- The TNO map includes the separate Atlantropa land layer. Its reclaimed land and replacement islands are intentionally excluded from the base geography. The palette and relief are illustrative. City lights use the same weighted positions from `data/city_lights/historical_1930_entries.json` for all three dates.
- [The artwork renderer](../../tools/render_landing_art.mjs) opens the local page in headless Chromium with WebGL 2, the local fonts and reduced motion. It needs no server. Set `CHROMIUM_PATH` to use a compatible system Chromium. It creates the transparent `hero-atlas-poster.webp`, the 1800 × 690 `docs/readme/atlas-cover.svg`, the 1200 × 630 `social-preview.svg` and `social-preview.png`, and six 640 × 360 `docs/readme/sample-*.webp` thumbnails. The README cover embeds daylight and night exposures of the same 1936 globe. CSS fades between them and moves a light along the orbit when motion is allowed.
- The thumbnails crop existing maps. The 1936 and blank frames come from the Europe set, 1939 from `showcase-labels-lines.webp`, 1962 from the Mediterranean overview, 1919 from the Russian Civil War capture and 2026 from the Japanese transport corridor. Regenerate these sources first if their maps change.
- The compass mark is `favicon.svg`, with a 96 × 96 transparent PNG fallback. The Latin WOFF2 files are the variable weight subsets from `@fontsource-variable/newsreader@5.3.1` (regular and italic) and `@fontsource-variable/dm-sans@5.3.1` (regular). The [Newsreader](../../landing/assets/fonts/newsreader-OFL.txt) and [DM Sans](../../landing/assets/fonts/dm-sans-OFL.txt) licences are bundled. Chinese text uses system fonts.

## Flat atlas and other maps

- `history-scrubber.json` is built by `npm run build:landing-history-scrubber`. The builder divides the HOI4 1936 map into pieces whose owner is fixed within each of HOI4 1936, HOI4 1939, TNO 1962 and Modern World. It simplifies them together, adds scenario borders, labels, names and Atlantropa layers, and includes railways from `data/transport_layers/global_rail` and cities from `data/world_cities.geojson`. Rebuild after changes to owners, colours or topology.
- `hgo-world.webp`, `hgo-europe.webp` and `hgo-zoom.json` reproduce the HGO Atlas export of an unedited project with labels and cities off. Run `npm run build:landing-hgo-zoom` when `apps/hgo/assets/default` changes.
- `hero-blank`, `hero-hoi4-*` and `hero-tno-*` are Europe frames for `sample-runs.json` and the editor’s sample banner. Rebuild them with `npm run build:landing-hero-maps`.
- `work-alt-history-med.*`, `work-scenario-switch-europe.*` and `work-atlas-japan-corridor.*` are overview maps built with `npm run build:landing-work-maps`. Their JSON companions record source paths, projection, bounds and selection policies.
- `japan-preview-*` covers transport, cities, terrain and night views from `tools/build_landing_japan_preview.py`. Use `tools/rasterize_landing_assets.py` for the SVG map sets. `npm run build:landing-art` also renders `hero-japan-night.webp` from `japan-preview-night.svg` for the scenario library. This square frame omits the embedded legend and highlights the railways and main corridor. It uses the map’s own modern light samples, separate from the cover globe.

## The editor tour

The five `product-*.webp` images were captured on 2026-12-17 from the local Pages build at `/app/` in English, using Chromium at 1600 × 900 and DPR 1. These are editor screenshots, with the in-app controls and original geography intact.

To reproduce the starting point, go to the homepage map lab. Apply turquoise (`#4fb5ad`) to France and vermilion (`#de5849`) to Germany. Download the 1936 project and open it in the editor. Its `viewState` is `{ "center": [16, 50], "k": 6 }`. The paper and night styles apply only to the preview.

| Image | View in this project |
| --- | --- |
| `product-workspace.webp` | Select France with the country inspector open. |
| `product-globe.webp` | Bake the globe, hide labels, zoom in twice and switch to cinema mode. |
| `product-terrain.webp` | Open the terrain camera at the Himalayas preset with a vertical scale of 6. |
| `product-dossier.webp` | Open the French country dossier. |
| `product-front.webp` | Load the French starting roster, select the northern headquarters with 36 divisions and trace the German border. |

## Other captures

The following captures date from 2026-11-26. Editor shots used local Chromium at DPR 2 with a fixed project view. Map-only shots used collapsed panels.

- `showcase-map-modes.webp` shows HOI4 1939 at `{ "center": [17, 50.5], "k": 8.5 }`. The Countries and Alliances views were cropped side by side from two 2000 × 1100 viewports to 2000 × 760. The comparison slider aligns these two halves.
- `showcase-labels-lines.webp` shows the Maginot, Siegfried, Mannerheim and Stalin preset defensive lines with labels off and four curved map labels. It uses HOI4 1939 at `{ "center": [18, 52.5], "k": 10 }`, cropped to 1600 × 1000.
- `showcase-scenario-data.webp` shows the `scenario_factories_total` country indicator on HOI4 1936 at `{ "center": [16, 50], "k": 7.5 }`, cropped to 1600 × 1000.
- `world-rcw-1919.webp` shows the Russian Civil War scenario at its opening view, padded to 1600 × 1000.
- `docs/readme/hgo-atlas.webp` shows the English HGO Atlas editor at 1600 × 900.

HOI4 and TNO illustrations follow their game settings, including alternate-history geography. Geographic assets retain their dataset terms. Consult the JSON companions and [source ledger](../../data/source_ledger.json). Earlier `docs/readme/hero-workspace.webp` and `docs/readme/shot-*.webp` files remain available for old links.
