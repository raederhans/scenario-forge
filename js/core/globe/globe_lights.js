import { yieldToBackground } from "../background_yield.js";
import { createCityLightsAssetProvider } from "../renderer/city_lights_asset_provider.js";
import { createCityLightsRenderOwner } from "../renderer/city_lights_render_owner.js";

// An explicitly styled flat-map night layer wins. Otherwise avoid overlaying
// the modern satellite grid on historical bookmarks, including ISO dates.
export function useHistoricalLights({ dayNight, bookmarkDate }) {
  if (dayNight?.enabled && dayNight.cityLightsStyle) return dayNight.cityLightsStyle === "historical_1930s";
  const year = Number.parseInt(bookmarkDate, 10);
  return year > 0 && year < 1990;
}

const rankWeight = { metropolis: 1, large: .8, medium: .42, small: .18, town: .08 };

export function historicalLightSources(snapshot, provider = createCityLightsAssetProvider()) {
  const policy = createCityLightsRenderOwner({ assets: provider.getAssets() });
  const entries = policy.getHistoricalNightLightEntries(snapshot.dayNight || {});
  // Only supplement the period catalogue with missing scenario capitals.
  // Re-adding every present-day marker defeats secondary-city retention.
  for (const city of snapshot.annotations?.cities || []) {
    if (!city.capital) continue;
    const [lon, lat] = city.coordinates;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (!entries.some(entry => Math.abs(lat - entry.lat) < .1 && Math.abs(lon - entry.lon) < .1)) {
      entries.push({ lon, lat, weight: .62 });
    }
  }
  return entries;
}

// Illustrative neighbourhoods around the historical settlement anchors.
// Seed in geographic space so the same district meets across tile edges
// and stays still while orbiting. No modern road network in a period scene.
export function historicalLightTile(entries, column, row, side, signal) {
  signal.throwIfAborted();
  const data = new Uint8Array(side * side);
  const scale = side / 20;
  const plot = (cx, cy, radius, intensity) => {
    const x1 = Math.min(side - 1, Math.floor(cx + radius));
    const y1 = Math.min(side - 1, Math.floor(cy + radius));
    for (let y = Math.max(0, Math.ceil(cy - radius)); y <= y1; y++) {
      for (let x = Math.max(0, Math.ceil(cx - radius)); x <= x1; x++) {
        const a = 1 - ((x - cx) ** 2 + (y - cy) ** 2) / (radius * radius);
        if (a <= 0) continue;
        const i = y * side + x;
        data[i] += Math.round((255 - data[i]) * intensity * a * a);
      }
    }
  };
  for (const { lon, lat, weight, population = 0 } of entries) {
    const delta = lon + 180 - column * 20;
    const cx = (delta - 360 * Math.round((delta - 10) / 360)) * scale - .5;
    const cy = (90 - lat - row * 20) * scale - .5;
    const extent = Math.min(1, Math.sqrt(population / 14e6));
    const radius = (.035 + .06 * weight + .165 * extent) * scale;
    const aspect = 1 / Math.max(.32, Math.cos(lat * Math.PI / 180));
    if (Math.max(-cx, cx - side, -cy, cy - side) > radius * aspect * 1.6 + 3) continue;
    let seed = Math.imul(Math.round(lon * 1e5), 104729) ^ Math.round(lat * 1e5);
    const random = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 4294967296;
    const angle = random() * Math.PI;
    plot(cx, cy, Math.max(1.5, .32 * radius), .8 * weight);
    const count = 9 + weight * 20 + extent * 95;
    for (let i = 0; i < count; i++) {
      const t = angle + Math.floor(random() * 5) * 1.257 + (random() - .5) * .84;
      const d = radius * (.08 + random() ** 1.5);
      const x = cx + d * Math.cos(t) * aspect, y = cy + d * Math.sin(t) * .83;
      plot(x, y, Math.max(1.1, scale * (.012 + .031 * random())), weight * (.32 + .59 * random()));
    }
  }
  return data;
}

// Accumulate light in a single channel. Separate compact cores from broad
// halos so mip filtering preserves distant cities without a grid of dots.
export async function buildGlobeLights(snapshot, width, signal, provider = createCityLightsAssetProvider()) {
  const historical = useHistoricalLights(snapshot);
  const config = snapshot.dayNight || {};
  if (!historical) await provider.ensureModernAssets();
  signal.throwIfAborted();
  const assets = provider.getAssets();
  const policy = createCityLightsRenderOwner({ assets });
  const height = width / 2;
  const pixels = new Uint8Array(width * height);
  function glow(lon, lat, weight, radius, core) {
    if (!(weight > 0) || !Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) return;
    const cx = (.5 + lon / 360) * width - .5;
    const cy = (.5 - lat / 180) * height - .5;
    const ry = Math.max(1.6, radius * width / 2048);
    const rx = ry / Math.max(.42, Math.cos(lat * Math.PI / 180));
    const startX = Math.ceil(cx - rx), endX = Math.floor(cx + rx);
    const endY = Math.min(height - 1, Math.floor(cy + ry));
    for (let y = Math.max(0, Math.ceil(cy - ry)); y <= endY; y++) {
      const dy = (y - cy) / ry;
      for (let x = startX; x <= endX; x++) {
        const dx = (x - cx) / rx;
        const r2 = dx * dx + dy * dy;
        if (r2 >= 1) continue;
        const edge = 1 - r2;
        const value = weight * edge * edge / (1 + core * r2);
        const i = y * width + ((x + width) % width);
        pixels[i] = Math.min(255, pixels[i] + Math.round(255 * value));
      }
    }
  }
  if (historical) {
    const density = policy.getHistoricalCityLightsDensity(config);
    for (const { lon, lat, weight } of historicalLightSources(snapshot, provider)) {
      glow(lon, lat, weight * density, 1.1 + 1.6 * weight, 5);
    }
    return pixels;
  } else {
    const { MODERN_CITY_LIGHTS_GRID: grid, MODERN_CITY_LIGHTS_GRID_WIDTH: cols,
      MODERN_CITY_LIGHTS_GRID_HEIGHT: rows, MODERN_CITY_LIGHTS_BASE_THRESHOLD: threshold } = assets;
    const levels = Float32Array.from({ length: 256 }, (_, i) => policy.normalizeModernCityLightsValue(i));
    for (let y = 0; y < rows; y++) {
      if (y && y % 64 === 0) {
        await yieldToBackground();
        signal.throwIfAborted();
      }
      for (let x = 0; x < cols; x++) {
        const v = grid[y * cols + x];
        if (v < threshold) continue;
        const level = levels[v];
        glow((x + .5) * 360 / cols - 180, 90 - (y + .5) * 180 / rows,
          .52 * level * level, 3.4, 1.5);
      }
    }
  }
  for (const city of snapshot.annotations?.cities || []) {
    const weight = city.capital ? .92 : rankWeight[city.rank] || 0;
    if (weight < .15) continue;
    glow(city.coordinates[0], city.coordinates[1], weight * .85, 2 + weight * 2, 14);
  }
  return pixels;
}
