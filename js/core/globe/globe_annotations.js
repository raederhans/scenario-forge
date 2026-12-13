import { getGlobeCityBudgets, getGlobeCityQuota } from "./globe_cities.js";
import { getMapLabelHierarchy, getCountryLabelOpacity } from "../renderer/map_label_hierarchy.js";
import { drawManualMapLabels } from "../renderer/manual_map_label_render_owner.js";
import {
  CHINESE_FONT, ENGLISH_FONT, DARK_LABEL_COLORS, fontWeight, getVisibilityAlpha,
} from "../renderer/country_label_text_style.js";

const RAD = Math.PI / 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const fade = z => clamp((z - .18) / .36, 0, 1);
// At parcel-level zoom, captions and facility markers still share a fixed
// amount of screen space. Map geometry and marker positions keep scaling.
const MAX_ANNOTATION_STYLE_ZOOM = 5;

// Store each geographic position once. Rotation only needs three dot products,
// with the same inverse view matrix as the globe shader.
function vector([lon, lat]) {
  const cos = Math.cos(lat * RAD);
  return [cos * Math.sin(lon * RAD), Math.sin(lat * RAD), cos * Math.cos(lon * RAD)];
}

export function projectAnchor(xyz, m, radius, width, height) {
  const [x, y, z] = xyz;
  const depth = m[6] * x + m[7] * y + m[8] * z;
  if (depth <= .18) return null;
  const sx = width / 2 + radius * (m[0] * x + m[1] * y + m[2] * z);
  const sy = height / 2 - radius * (m[3] * x + m[4] * y + m[5] * z);
  if (sx < 0 || sx > width || sy < 0 || sy > height) return null;
  return { x: sx, y: sy, depth };
}

function layoutSpace(width, height, radius, occupied) {
  // Horizontal screen labels must fit at all four corners, including on the limb.
  return (cx, cy, w, h, gap) => {
    const x = cx - w / 2, y = cy - h / 2;
    if (x < 1 || x + w > width - 1 || y < 1 || y + h > height - 1) return false;
    const dx = Math.abs(cx - width / 2) + w / 2;
    const dy = Math.abs(cy - height / 2) + h / 2;
    if (dx * dx + dy * dy > (radius - 2) ** 2) return false;
    for (const b of occupied) {
      if (x < b.x + b.w + gap && x + w + gap > b.x && y < b.y + b.h + gap && y + h + gap > b.y) return false;
    }
    occupied.push({ x, y, w, h });
    return true;
  };
}

function splitName(title, chinese) {
  const chars = Array.from(title);
  let split = Math.ceil(chars.length / 2);
  if (chinese && /^\p{Script=Han}+$/u.test(title)) {
    if (chars.length <= 5) return [title];
    const suffix = title.match(/(?:共和国|自治领|共同体|联邦|联盟|总督府|专员辖区|保护国|王国|帝国)$/u)?.[0];
    if (suffix && chars.length - suffix.length >= 2) split = chars.length - suffix.length;
    else if (chars[1] === "属") split = 2;
  } else {
    split = -1;
    for (let i = 1; i < chars.length; i++) {
      if (/\s/u.test(chars[i]) && Math.abs(i - chars.length / 2) < Math.abs(split - chars.length / 2)) split = i;
    }
    if (split < 0) return [title];
  }
  return [chars.slice(0, split).join("").trim(), chars.slice(split).join("").trim()];
}

function marker(ctx, entry, x, y, r, alpha) {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = entry.color;
  ctx.strokeStyle = entry.stroke || entry.strokeColor || "rgba(20,28,36,.8)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (entry.capital) {
    for (let i = 0; i < 10; i++) {
      const angle = Math.PI * i / 5 - Math.PI / 2;
      const radius = i % 2 ? r * .48 : r;
      const px = x + Math.cos(angle) * radius, py = y + Math.sin(angle) * radius;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
  } else if (entry.kind === "rail") {
    ctx.rect(x - r, y - r, 2 * r, 2 * r);
  } else if (entry.kind === "airport") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  } else {
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }
  const hollow = !entry.capital && ["town", "small", "metropolis"].includes(entry.rank);
  if (!hollow) ctx.fill();
  ctx.stroke();
  if (entry.rank === "metropolis") {
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1, r * .4), 0, Math.PI * 2);
    ctx.fillStyle = entry.fill || entry.color;
    ctx.fill();
  }
}

function drawText(ctx, lines, x, y, size, fill, stroke, opacity) {
  ctx.globalAlpha = opacity;
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1.5, size * .145);
  for (let i = 0; i < lines.length; i++) {
    const baseline = y + (i - (lines.length - 1) / 2) * size * 1.1;
    ctx.strokeText(lines[i], x, baseline);
    ctx.fillText(lines[i], x, baseline);
  }
}

// Labels are drawn into a second canvas, never into the geographic texture.
// This keeps names upright even beyond the poles, and preserves crisp glyphs.
export function createGlobeAnnotations(canvas, state) {
  const ctx = canvas.getContext("2d");
  const prepare = items => items.map(item => ({ item, xyz: vector(item.coordinates) }));
  const countries = prepare(state.countries);
  const cities = prepare(state.cities);
  const transport = prepare(state.points);
  const chinese = state.currentLanguage.startsWith("zh");
  const font = chinese ? CHINESE_FONT : ENGLISH_FONT;
  const config = state.styleConfig.cityPoints;
  let preferCountries;
  const widths = new Map();
  const cityMarks = [];
  function cityAt(x, y) {
    if (canvas.hidden) return null;
    for (const mark of cityMarks) {
      if (mark.radius ? (mark.x - x) ** 2 + (mark.y - y) ** 2 <= mark.radius ** 2
        : Math.abs(mark.x - x) <= mark.w / 2 && Math.abs(mark.y - y) <= mark.h / 2) return mark.item;
    }
    return null;
  }
  function measure(text, size, family) {
    const key = family + size + "|" + text;
    if (!widths.has(key)) {
      if (widths.size >= 4096) widths.clear();
      widths.set(key, ctx.measureText(text).width);
    }
    return widths.get(key);
  }

  function draw(matrix, width, height, radius, zoom, pixelWidth, pixelHeight, { labels = true, transport: routes = true, lit = false } = {}) {
    cityMarks.length = 0;
    if (!ctx || canvas.hidden) return;
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    // A light face and dark halo stay legible on both hemispheres without
    // re-laying out country and city names on each tick of the solar clock.
    const lightText = lit && "#fff8ea";
    const darkHalo = lit && "rgba(7,16,28,.82)";
    const hierarchy = getMapLabelHierarchy(zoom, state, preferCountries);
    preferCountries = hierarchy.preferCountries;
    const styleZoom = Math.min(zoom, MAX_ANNOTATION_STYLE_ZOOM);
    const project = xyz => projectAnchor(xyz, matrix, radius, width, height);
    const occupied = [];
    const reserve = layoutSpace(width, height, radius, occupied);
    if (labels && state.mapLabels.length) {
      // The shared renderer handles author-selected rotation, tracking,
      // multiple lines and curved text. Supply only the visible hemisphere.
      const k = Math.pow(styleZoom, .75);
      ctx.save();
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, radius - 1, 0, Math.PI * 2);
      ctx.clip();
      ctx.scale(k, k);
      ctx.globalAlpha = 1;
      drawManualMapLabels({
        state, ctx, k, occupiedBoxes: occupied,
        projection(ll) {
          const p = project(vector(ll));
          return p && p.depth > .25 ? [p.x / k, p.y / k] : null;
        },
        getCountryName: (_, fallback) => fallback,
        getCountryLabelColors: code => state.colors.get(code) || DARK_LABEL_COLORS,
        requestChineseTextGlyphs() {},
      });
      ctx.restore();
    }

    function drawCountries() {
      for (const { item, xyz } of countries) {
        if (zoom < item.minZoom || !item.label) continue;
        const p = project(xyz);
        if (!p) continue;
        const area = item.area * radius * radius;
        const span = Math.sqrt(area * p.depth);
        const size = Math.round(clamp(8.5 + span * .066, 9, 23) * item.sizeScale);
        const alpha = fade(p.depth) * item.opacity * getVisibilityAlpha(size)
          * getCountryLabelOpacity(hierarchy, area, width * height);
        if (alpha < .12 || span < 20) continue;
        ctx.font = fontWeight(font) + " " + size + "px " + font;
        ctx.letterSpacing = (chinese ? .10 : .065) * size + "px";
        const shortName = chinese && item.label.length <= 5;
        const maxWidth = Math.max(shortName ? 42 : 36, span * (chinese && !shortName ? 1.1 : 1.35));
        const lines = measure(item.label, size, "country") > maxWidth ? splitName(item.label, chinese) : [item.label];
        const w = Math.max(...lines.map(line => measure(line, size, "country")));
        const h = size * lines.length * 1.1;
        if (w > maxWidth * 1.14 || h > span * .86 || !reserve(p.x, p.y, w, h, 5)) continue;
        drawText(ctx, lines, p.x, p.y, size, lightText || item.color, darkHalo || item.haloColor, alpha);
      }
    }

    const budgets = getGlobeCityBudgets(zoom, config);
    const quotas = new Map();
    const counts = new Map();
    const dots = [];
    const areaFactor = clamp(Math.min(width, height) / 700, .45, 1.2);
    const maxCities = Math.round(budgets.markers * areaFactor);
    const maxNames = Math.round(budgets.labels * areaFactor);
    function placePoints(source, limit, gap, cityLayer) {
      let count = 0;
      for (const { item, xyz } of source) {
        if (count >= limit) break;
        if (zoom < item.minZoom) continue;
        const p = project(xyz);
        if (!p) continue;
        const alpha = fade(p.depth) * (item.opacity ?? item.alpha ?? 1);
        if (alpha < .12) continue;
        const key = item.countryKey;
        if (cityLayer) {
          if (!quotas.has(item.countryTier)) quotas.set(item.countryTier, getGlobeCityQuota(item, zoom, config));
          if ((counts.get(key) || 0) >= quotas.get(item.countryTier)) continue;
        }
        const r = item.capital ? Math.max(4, item.radius) : item.radius;
        if (!reserve(p.x, p.y, 2 * r, 2 * r, gap)) continue;
        marker(ctx, item, p.x, p.y, r, alpha);
        count++;
        if (cityLayer) {
          counts.set(key, (counts.get(key) || 0) + 1);
          cityMarks.push({ item, x: p.x, y: p.y, radius: r + 2 });
        }
        if (item.label && zoom >= item.labelMinZoom) dots.push({ item, p, r, alpha });
      }
    }

    function placeNames(budget, cityLayer) {
      ctx.letterSpacing = "0px";
      for (const { item, p, r, alpha } of dots) {
        if (budget <= 0) break;
        const opacity = alpha * (cityLayer ? (item.capital ? hierarchy.capitalOpacity : hierarchy.cityOpacity) : .9);
        if (opacity < .15) continue;
        const size = item.labelSize || 11;
        ctx.font = (item.capital ? "600 " : "500 ") + size + 'px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        const w = measure(item.label, size, item.capital ? "capital" : "point");
        const offset = r + 4 + w / 2;
        for (const x of [p.x + offset, p.x - offset]) {
          if (!reserve(x, p.y, w, size + 2, 3)) continue;
          drawText(ctx, [item.label], x, p.y, size, lightText || item.labelColor || "#f5f0e3",
            darkHalo || item.labelStroke || "rgba(20,28,36,.85)", opacity);
          if (cityLayer) cityMarks.push({ item, x, y: p.y, w, h: size + 2 });
          budget--;
          break;
        }
      }
      dots.length = 0;
    }

    if (labels) {
      if (preferCountries) drawCountries();
      placePoints(cities, maxCities, 5, true);
      placeNames(maxNames, true);
      if (!preferCountries) drawCountries();
    }
    if (routes) {
      placePoints(transport, Math.round(32 * styleZoom * areaFactor), zoom < 3 ? 18 : 10, false);
      if (labels) placeNames(Math.round(7 * styleZoom * areaFactor), false);
    }
  }

  return {
    draw,
    cityAt,
    invalidateFonts: () => widths.clear(),
    dispose() {
      canvas.width = canvas.height = 0;
      widths.clear();
      cityMarks.length = 0;
    },
  };
}
