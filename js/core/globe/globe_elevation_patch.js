import { elevationTileUrl } from "./globe_elevation.js";

import { createGlobeTilePatch } from "./globe_tile_patch.js";

export function createElevationPatch(gl, onChange, compact = false) {
  return createGlobeTilePatch(gl, onChange, {
    tile: compact ? 600 : 1200, unit: 16, minZoom: compact ? 14 : 8,
    tileUrl: elevationTileUrl, resize: compact,
  });
}
