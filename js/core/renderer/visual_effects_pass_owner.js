import { requireFunction } from "./require_function.js";
export function createVisualEffectsPassOwner({
  getters = {}, helpers = {}, effects = {}, platform = {}, constants = {},
} = {}) {
  const getContext = requireFunction(getters.getContext, "getters.getContext");
  const getPathCanvas = requireFunction(getters.getPathCanvas, "getters.getPathCanvas");
  const getPathSvg = requireFunction(getters.getPathSvg, "getters.getPathSvg");
  const getProjection = requireFunction(getters.getProjection, "getters.getProjection");
  const getViewportSize = requireFunction(getters.getViewportSize, "getters.getViewportSize");
  const getTextureStyleConfig = requireFunction(getters.getTextureStyleConfig, "getters.getTextureStyleConfig");
  const isBootInteractionReady = requireFunction(getters.isBootInteractionReady, "getters.isBootInteractionReady");
  const clamp = requireFunction(helpers.clamp, "helpers.clamp");
  const getDashPattern = requireFunction(helpers.getDashPattern, "helpers.getDashPattern");
  const getSafeBlendMode = requireFunction(helpers.getSafeBlendMode, "helpers.getSafeBlendMode");
  const getSafeCanvasColor = requireFunction(helpers.getSafeCanvasColor, "helpers.getSafeCanvasColor");
  const normalizeTextureMode = requireFunction(helpers.normalizeTextureMode, "helpers.normalizeTextureMode");
  const requestTextureRerender = requireFunction(effects.requestTextureRerender, "effects.requestTextureRerender");
  const drawDayNightRuntimePass = requireFunction(effects.drawDayNightRuntimePass, "effects.drawDayNightRuntimePass");
  const recordRenderPerfMetric = requireFunction(effects.recordRenderPerfMetric, "effects.recordRenderPerfMetric");
  const createCanvas = requireFunction(platform.createCanvas, "platform.createCanvas");
  const createImage = requireFunction(platform.createImage, "platform.createImage");
  const createGeoRotation = requireFunction(platform.createGeoRotation, "platform.createGeoRotation");
  const createPatternTransform = requireFunction(platform.createPatternTransform, "platform.createPatternTransform");
  const PAPER_TEXTURE_ASSET_URLS = Object.freeze({ ...(constants.paperTextureAssetUrls || {}) });
  const PAPER_NOISE_TILE_SIZE = Number(constants.paperNoiseTileSize) || 192;
  const GRATICULE_SAMPLE_DEGREES = Number(constants.graticuleSampleDegrees) || 2;
  const TEXTURE_LABEL_SERIF_STACK = String(constants.textureLabelSerifStack || "serif");
  const textureAssetCache = new Map();
  const texturePatternCache = new Map();
  const textureGeometryCache = new Map();
  const textureNoiseTileCache = new Map();
  // Keep the small tile set deterministic. Only pattern transforms and geometry can vary.
  const MAX_PATTERN_CACHE = 24;
  const MAX_GEOMETRY_CACHE = 12;
  function touchCache(cache, key) {
    if (!cache.has(key)) return null;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }
  function storeBounded(cache, key, value, limit) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) cache.delete(cache.keys().next().value);
    return value;
  }
  const materialFor = texture => texture.surfaceMaterial ?? (normalizeTextureMode(texture.mode) === "paper" ? "paper" : "none");
  const gridModeFor = texture => texture.gridMode ?? normalizeTextureMode(texture.mode);
  const gridOpacityFor = texture => texture.gridOpacity ?? texture.opacity;

  function resolvePaperTextureAssetUrl(assetId) {
    return PAPER_TEXTURE_ASSET_URLS[String(assetId || "").trim()] || null;
  }

  function ensureTextureAssetImage(assetId) {
    const normalizedId = String(assetId || "").trim();
    if (!normalizedId) return null;
    const existing = textureAssetCache.get(normalizedId);
    if (existing) {
      return existing.status === "ready" ? existing.image : null;
    }
    const url = resolvePaperTextureAssetUrl(normalizedId);
    if (!url) return null;

    const image = createImage();
    const entry = {
      status: "loading",
      image,
      url,
    };
    textureAssetCache.set(normalizedId, entry);
    image.decoding = "async";
    image.onload = () => {
      entry.status = "ready";
      texturePatternCache.clear();
      requestTextureRerender();
    };
    image.onerror = () => {
      entry.status = "error";
    };
    image.src = url;
    return null;
  }

  function createSeededRandom(seedInput) {
    let seed = Number(seedInput) || 1;
    return () => {
      seed |= 0;
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function getTexturePattern(source, cacheKey, scale = 1) {
    if (!getContext() || !source || !cacheKey) return null;
    const normalizedScale = clamp(Number(scale) || 1, 0.25, 4);
    const key = `${cacheKey}|${normalizedScale.toFixed(3)}`;
    const cached = touchCache(texturePatternCache, key);
    if (cached) return cached;

    const pattern = getContext().createPattern(source, "repeat");
    if (!pattern) return null;
    if (pattern.setTransform) {
      const matrix = createPatternTransform(normalizedScale);
      if (matrix) pattern.setTransform(matrix);
    }
    return storeBounded(texturePatternCache, key, pattern, MAX_PATTERN_CACHE);
  }

  // Reusable neutral masks. Slider changes affect opacity only, never their random seed.
  function getPaperNoiseTile(kind, material) {
    const profile = material === "paper" ? "paper" : material === "printed" ? "printed" : "matte";
    const key = kind === "wear" ? "wear" : `grain:${profile}`;
    const cached = textureNoiseTileCache.get(key);
    if (cached) return cached;
    const tile = createCanvas();
    tile.width = PAPER_NOISE_TILE_SIZE;
    tile.height = PAPER_NOISE_TILE_SIZE;
    const ctx = tile.getContext("2d");
    if (!ctx) return null;
    const rng = createSeededRandom(kind === "wear" ? 8137 : profile === "paper" ? 1729 : profile === "printed" ? 2519 : 3251);
    const size = tile.width;
    // Wrap each mark at the tile boundary to avoid discontinuities on repetition.
    const wrapped = (x, y, draw) => {
      for (const dx of [-size, 0, size]) {
        for (const dy of [-size, 0, size]) {
          draw(x + dx, y + dy);
        }
      }
    };
    if (kind === "wear") {
      for (let i = 0; i < 12; i++) {
        const x = rng() * size, y = rng() * size, radius = 9 + rng() * 26;
        const alpha = 0.07 + rng() * 0.12;
        wrapped(x, y, (px, py) => {
          if (px + radius < 0 || px - radius > size || py + radius < 0 || py - radius > size) return;
          const gradient = ctx.createRadialGradient(px, py, radius * 0.08, px, py, radius);
          gradient.addColorStop(0, `rgba(126, 91, 53, ${alpha})`);
          gradient.addColorStop(1, "rgba(126, 91, 53, 0)");
          ctx.fillStyle = gradient;
          ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
        });
      }
    } else {
      const specks = profile === "paper" ? 2600 : profile === "printed" ? 3600 : 2800;
      const fibers = profile === "paper" ? 500 : profile === "printed" ? 180 : 60;
      for (let i = 0; i < specks; i++) {
        const x = rng() * size, y = rng() * size;
        const dot = profile === "paper" ? 0.55 + rng() * 1.5 : 0.4 + rng() * 0.85;
        const shade = rng() < 0.55 ? "35, 32, 27" : "247, 246, 241";
        ctx.fillStyle = `rgba(${shade}, ${0.15 + rng() * 0.30})`;
        ctx.fillRect(x, y, dot, dot);
        if (x + dot > size) ctx.fillRect(x - size, y, dot, dot);
        if (y + dot > size) ctx.fillRect(x, y - size, dot, dot);
        if (x + dot > size && y + dot > size) ctx.fillRect(x - size, y - size, dot, dot);
      }
      ctx.lineCap = "round";
      for (let i = 0; i < fibers; i++) {
        const x = rng() * size, y = rng() * size;
        const length = (profile === "paper" ? 5 : 2) + rng() * 7;
        const angle = rng() * Math.PI * 2;
        const dx = Math.cos(angle) * length, dy = Math.sin(angle) * length;
        ctx.strokeStyle = `rgba(70, 63, 52, ${0.08 + rng() * 0.15})`;
        ctx.lineWidth = 0.35 + rng() * 0.55;
        wrapped(x, y, (px, py) => {
          if (Math.max(px, px + dx) < -1 || Math.min(px, px + dx) > size + 1 ||
              Math.max(py, py + dy) < -1 || Math.min(py, py + dy) > size + 1) return;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + dx, py + dy);
          ctx.stroke();
        });
      }
    }
    textureNoiseTileCache.set(key, tile);
    return tile;
  }

  function withSavedContext(drawFn) {
    const context = getContext();
    if (!context || typeof drawFn !== "function") return;
    context.save();
    try {
      drawFn(context);
    } finally {
      context.restore();
    }
  }

  function withTextureSphereClip(shouldClip, drawFn) {
    if (!getContext() || !getPathCanvas() || typeof drawFn !== "function") return;
    withSavedContext((context) => {
      if (shouldClip) {
        context.beginPath();
        getPathCanvas()({ type: "Sphere" });
        context.clip();
      }
      drawFn();
    });
  }

  function buildTextureAxisValues(limit, step) {
    const values = [];
    const safeStep = Math.max(1, Number(step) || 1);
    for (let value = -limit + safeStep; value < limit; value += safeStep) {
      values.push(Number(value.toFixed(6)));
    }
    return values;
  }

  function shouldIncludeTextureLabel(value, step) {
    const normalizedStep = Math.max(1, Number(step) || 1);
    return Math.abs(value / normalizedStep - Math.round(value / normalizedStep)) < 1e-6;
  }

  function formatLongitudeLabel(value) {
    const abs = Math.round(Math.abs(value));
    if (abs === 0) return "0°";
    return `${abs}°${value < 0 ? "W" : "E"}`;
  }

  function formatLatitudeLabel(value) {
    const abs = Math.round(Math.abs(value));
    if (abs === 0) return "0°";
    return `${abs}°${value < 0 ? "S" : "N"}`;
  }

  function buildTextureLine(kind, fixedValue, rotatePoint, label = "") {
    const coordinates = [];
    if (kind === "meridian") {
      for (let lat = -89.5; lat <= 89.5; lat += GRATICULE_SAMPLE_DEGREES) {
        coordinates.push(rotatePoint([fixedValue, lat]));
      }
      coordinates.push(rotatePoint([fixedValue, 89.5]));
    } else {
      for (let lon = -180; lon <= 180; lon += GRATICULE_SAMPLE_DEGREES) {
        coordinates.push(rotatePoint([lon, fixedValue]));
      }
      coordinates.push(rotatePoint([180, fixedValue]));
    }
    return {
      kind,
      value: fixedValue,
      label,
      geometry: {
        type: "LineString",
        coordinates,
      },
    };
  }

  function buildTextureGraticuleGeometry(cacheKey, {
    majorStep,
    minorStep,
    labelStep,
    rotation = [0, 0, 0],
    includeLabels = true,
  } = {}) {
    const cached = touchCache(textureGeometryCache, cacheKey);
    if (cached) return cached;
    const rotatePoint = createGeoRotation(rotation);
    const geometry = {
      majorLines: [],
      minorLines: [],
    };
    const majorMeridians = new Set(buildTextureAxisValues(180, majorStep).map((value) => value.toFixed(6)));
    const majorParallels = new Set(buildTextureAxisValues(90, majorStep).map((value) => value.toFixed(6)));

    buildTextureAxisValues(180, majorStep).forEach((value) => {
      geometry.majorLines.push(
        buildTextureLine(
          "meridian",
          value,
          rotatePoint,
          includeLabels && shouldIncludeTextureLabel(value, labelStep) ? formatLongitudeLabel(value) : ""
        )
      );
    });
    buildTextureAxisValues(90, majorStep).forEach((value) => {
      geometry.majorLines.push(
        buildTextureLine(
          "parallel",
          value,
          rotatePoint,
          includeLabels && shouldIncludeTextureLabel(value, labelStep) ? formatLatitudeLabel(value) : ""
        )
      );
    });

    if (minorStep < majorStep) {
      buildTextureAxisValues(180, minorStep).forEach((value) => {
        if (majorMeridians.has(value.toFixed(6))) return;
        geometry.minorLines.push(buildTextureLine("meridian", value, rotatePoint));
      });
      buildTextureAxisValues(90, minorStep).forEach((value) => {
        if (majorParallels.has(value.toFixed(6))) return;
        geometry.minorLines.push(buildTextureLine("parallel", value, rotatePoint));
      });
    }

    return storeBounded(textureGeometryCache, cacheKey, geometry, MAX_GEOMETRY_CACHE);
  }

  function getTextureLineAnchor(line) {
    if (!getProjection() || !Array.isArray(line?.geometry?.coordinates)) return null;
    let topMost = null;
    let bottomMost = null;
    let leftMost = null;
    let rightMost = null;
    line.geometry.coordinates.forEach((coordinate) => {
      const projected = getProjection()(coordinate);
      if (!projected || projected.length < 2 || !projected.every(Number.isFinite)) return;
      const [x, y] = projected;
      if (line.kind === "meridian") {
        if (!topMost || y < topMost.y) topMost = { x, y };
        if (!bottomMost || y > bottomMost.y) bottomMost = { x, y };
      } else {
        if (!leftMost || x < leftMost.x) leftMost = { x, y };
        if (!rightMost || x > rightMost.x) rightMost = { x, y };
      }
    });
    if (line.kind === "meridian") {
      const shouldUseBottomAnchor = Number(line.value) < 0;
      const anchor = shouldUseBottomAnchor ? (bottomMost || topMost) : (topMost || bottomMost);
      if (!anchor) return null;
      return shouldUseBottomAnchor
        ? { ...anchor, align: "center", baseline: "bottom", offsetX: 0, offsetY: -8 }
        : { ...anchor, align: "center", baseline: "top", offsetX: 0, offsetY: 8 };
    }
    const shouldUseRightAnchor = Number(line.value) >= 0;
    const anchor = shouldUseRightAnchor ? (rightMost || leftMost) : (leftMost || rightMost);
    if (!anchor) return null;
    return shouldUseRightAnchor
      ? { ...anchor, align: "right", baseline: "middle", offsetX: -8, offsetY: 0 }
      : { ...anchor, align: "left", baseline: "middle", offsetX: 8, offsetY: 0 };
  }

  function drawTextureLabels(lines, config, k, opacity) {
    if (!getContext() || !Array.isArray(lines) || !lines.length) return;
    const occupied = [];
    const minDistance = 56 / Math.max(0.8, k);
    const fontSize = clamp((Number(config.labelSize) || 12) / Math.max(0.75, k), 9, 20);
    const labelOpacity = clamp(opacity, 0, 0.92);

    getContext().save();
    try {
    getContext().lineJoin = "round";
    getContext().miterLimit = 2;
    getContext().strokeStyle = "rgba(248, 250, 252, 0.92)";
    getContext().lineWidth = 3.2 / Math.max(0.85, k);
    getContext().fillStyle = getSafeCanvasColor(config.labelColor, "#475569");
    getContext().globalAlpha = labelOpacity;
    getContext().font = `${fontSize}px ${TEXTURE_LABEL_SERIF_STACK}`;

    lines.forEach((line) => {
      if (!line?.label) return;
      const anchor = getTextureLineAnchor(line);
      if (!anchor) return;
      const x = anchor.x + anchor.offsetX / Math.max(0.8, k);
      const y = anchor.y + anchor.offsetY / Math.max(0.8, k);
      const overlaps = occupied.some((point) => Math.hypot(point.x - x, point.y - y) < minDistance);
      if (overlaps) return;
      occupied.push({ x, y });
      getContext().textAlign = anchor.align;
      getContext().textBaseline = anchor.baseline;
      getContext().strokeText(line.label, x, y);
      getContext().fillText(line.label, x, y);
    });

    } finally {
      getContext().restore();
    }
  }

  function drawSurfaceMaterial(k, { interactive = false } = {}) {
    const ctx = getContext();
    if (!ctx || !getPathCanvas() || !getPathSvg()) return;
    const texture = getTextureStyleConfig();
    const material = materialFor(texture);
    const opacity = clamp(Number(texture.surfaceOpacity ?? texture.opacity) || 0, 0, 1);
    if (material === "none" || opacity === 0) return;
    const paper = texture.paper || {};
    // Use the existing authored asset only for vintage paper. Other surfaces use the
    // lightweight procedural masks. Source-over is intentional across cached passes.
    const asset = material === "paper" ? ensureTextureAssetImage(paper.assetId) : null;
    const sphereBounds = getPathSvg().bounds({ type: "Sphere" });
    const minX = sphereBounds?.[0]?.[0] ?? 0;
    const minY = sphereBounds?.[0]?.[1] ?? 0;
    const maxX = sphereBounds?.[1]?.[0] ?? getViewportSize().width;
    const maxY = sphereBounds?.[1]?.[1] ?? getViewportSize().height;
    const width = maxX - minX, height = maxY - minY;
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) return;
    const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
    const radius = Math.hypot(width, height) / 2;
    const scale = Number(paper.scale) || 1;
    // Quantize transform only. Masks and visual positions stay stable during other edits.
    const patternScale = Math.round(scale * 40) / 40;
    const fillSurface = (style, alpha, blend = "source-over") => {
      if (!style || !(alpha > 0)) return;
      ctx.globalCompositeOperation = blend;
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.fillStyle = style;
      ctx.beginPath();
      getPathCanvas()({ type: "Sphere" });
      ctx.fill();
    };
    withTextureSphereClip(texture.sphereClip, () => {
      const warmth = clamp(Number(paper.warmth) || 0, 0, 1);
      if (asset) {
        const pattern = getTexturePattern(asset, `paper-asset:${paper.assetId}`, patternScale);
        fillSurface(pattern, opacity * 0.20, getSafeBlendMode(paper.blendMode, "source-over"));
      }
      // Tint is deliberately restrained: country and thematic colors remain legible.
      const tint = material === "paper" ? "#d1ae72" : material === "printed" ? "#e5d3b1" : "#e8e2d4";
      fillSurface(tint, opacity * warmth * (material === "paper" ? 0.26 : 0.18));
      const grain = clamp(Number(paper.grain) || 0, 0, 1);
      if (grain > 0) {
        const tile = getPaperNoiseTile("grain", material);
        if (tile) fillSurface(getTexturePattern(tile, `grain:${material}`, patternScale), opacity * grain * 0.80);
      }
      const wear = clamp(Number(paper.wear) || 0, 0, 1);
      if (wear > 0) {
        const tile = getPaperNoiseTile("wear", material);
        if (tile) fillSurface(getTexturePattern(tile, "wear", patternScale * 1.8), opacity * wear * 0.85);
      }
      const edge = clamp(Number(paper.vignette) || 0, 0, 1);
      if (edge > 0) {
        const vignette = ctx.createRadialGradient(centerX, centerY, radius * 0.35, centerX, centerY, radius);
        vignette.addColorStop(0, "rgba(88, 62, 34, 0)");
        vignette.addColorStop(1, "rgba(88, 62, 34, 0.52)");
        fillSurface(vignette, opacity * edge);
      }
    });
  }

  function drawProjectedTextureLines(lines, {
    color = "#64748b",
    width = 1,
    opacity = 0.2,
    dash = [],
    k = 1,
  } = {}) {
    if (!getContext() || !getPathCanvas() || !Array.isArray(lines) || !lines.length) return;
    getContext().save();
    try {
    getContext().strokeStyle = getSafeCanvasColor(color, "#64748b");
    getContext().globalAlpha = clamp(opacity, 0, 1);
    getContext().lineWidth = clamp(Number(width) || 1, 0.1, 4) / Math.max(0.0001, k);
    getContext().setLineDash(Array.isArray(dash) ? dash : []);
    lines.forEach((line) => {
      if (!line?.geometry) return;
      getContext().beginPath();
      getPathCanvas()(line.geometry);
      getContext().stroke();
    });
    } finally {
      getContext().restore();
    }
  }

  function getGraticuleTextureGeometry(config) {
    const cacheKey = [
      "graticule",
      config.majorStep,
      config.minorStep,
      config.labelStep,
    ].join("|");
    return buildTextureGraticuleGeometry(cacheKey, {
      majorStep: config.majorStep,
      minorStep: config.minorStep,
      labelStep: config.labelStep,
      includeLabels: true,
    });
  }

  function drawGraticuleTextureLines(k, { interactive = false } = {}) {
    const texture = getTextureStyleConfig();
    const config = texture.graticule || {};
    const geometry = getGraticuleTextureGeometry(config);

    withTextureSphereClip(texture.sphereClip, () => {
      drawProjectedTextureLines(geometry.minorLines, {
        color: config.color,
        width: config.minorWidth,
        opacity: gridOpacityFor(texture) * config.minorOpacity * (interactive ? 0.9 : 1),
        k,
      });
      drawProjectedTextureLines(geometry.majorLines, {
        color: config.color,
        width: config.majorWidth,
        opacity: gridOpacityFor(texture) * config.majorOpacity,
        k,
      });
    });
  }

  function drawGraticuleTextureLabels(k) {
    const texture = getTextureStyleConfig();
    const config = texture.graticule || {};
    const geometry = getGraticuleTextureGeometry(config);
    withTextureSphereClip(texture.sphereClip, () => {
      drawTextureLabels(
        geometry.majorLines,
        config,
        k,
        gridOpacityFor(texture) * clamp((config.majorOpacity * 1.25) + 0.08, 0, 0.78)
      );
    });
  }

  function drawDraftGridTexture(k, { interactive = false } = {}) {
    const texture = getTextureStyleConfig();
    const config = texture.draftGrid || {};
    const cacheKey = [
      "draft-grid",
      config.majorStep,
      config.minorStep,
      Math.round(config.lonOffset),
      Math.round(config.latOffset),
      Math.round(config.roll),
    ].join("|");
    const geometry = buildTextureGraticuleGeometry(cacheKey, {
      majorStep: config.majorStep,
      minorStep: config.minorStep,
      labelStep: 999,
      rotation: [config.lonOffset, config.latOffset, config.roll],
      includeLabels: false,
    });
    const majorDash = getDashPattern(config.dash || "dashed", Number(config.width) || 1);
    const minorDash = config.dash === "solid"
      ? []
      : getDashPattern(config.dash || "dashed", Math.max(0.5, (Number(config.width) || 1) * 0.75));
    const drawMinor = !interactive || k > 1.15;

    withTextureSphereClip(texture.sphereClip, () => {
      if (drawMinor) {
        drawProjectedTextureLines(geometry.minorLines, {
          color: config.color,
          width: Math.max(0.22, (Number(config.width) || 1) * 0.68),
          opacity: gridOpacityFor(texture) * config.minorOpacity,
          dash: minorDash,
          k,
        });
      }
      drawProjectedTextureLines(geometry.majorLines, {
        color: config.color,
        width: config.width,
        opacity: gridOpacityFor(texture) * config.majorOpacity,
        dash: majorDash,
        k,
      });
    });
  }


  function drawEffectsPass(k, { interactive = false } = {}) {
    const texture = getTextureStyleConfig();
    if (materialFor(texture) === "none") return;
    if (!isBootInteractionReady()) return;
    drawSurfaceMaterial(k, { interactive });
  }

  function drawLineEffectsPass(k, { interactive = false } = {}) {
    const texture = getTextureStyleConfig();
    const mode = gridModeFor(texture);
    if (!isBootInteractionReady()) return;
    if (mode === "graticule") {
      drawGraticuleTextureLines(k, { interactive });
      return;
    }
    if (mode === "draft_grid") {
      drawDraftGridTexture(k, { interactive });
    }
  }

  function drawTextureLabelEffectsPass(k) {
    const texture = getTextureStyleConfig();
    const mode = gridModeFor(texture);
    if (!isBootInteractionReady()) return;
    if (mode === "graticule") {
      drawGraticuleTextureLabels(k);
    }
  }

  function drawDayNightPass(k, { interactive = false } = {}) {
    drawDayNightRuntimePass(k, { interactive });
  }

  function invalidateTextureRasterCaches() {
    texturePatternCache.clear();
    textureNoiseTileCache.clear();
  }

  return Object.freeze({
    drawEffectsPass,
    drawLineEffectsPass,
    drawTextureLabelEffectsPass,
    drawDayNightPass,
    invalidateTextureRasterCaches,
  });
}
