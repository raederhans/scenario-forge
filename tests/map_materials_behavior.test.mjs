import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTextureStyleConfig, createDefaultTextureStyleConfig } from "../js/core/state_defaults.js";
import { restoreImportedStyleConfigState } from "../js/core/state/ui_state.js";
import { createVisualEffectsPassOwner } from "../js/core/renderer/visual_effects_pass_owner.js";

test("legacy textures migrate without enabling the other component", () => {
  for (const [mode, material, gridMode] of [
    ["none", "none", "none"], ["paper", "paper", "none"],
    ["graticule", "none", "graticule"], ["canvas", "none", "draft_grid"],
  ]) {
    const normalized = normalizeTextureStyleConfig({ mode, opacity: 0.37 });
    assert.equal(normalized.surfaceMaterial, material);
    assert.equal(normalized.gridMode, gridMode);
    assert.equal(normalized.surfaceOpacity, 0.37);
    assert.equal(normalized.gridOpacity, 0.37);
    assert.deepEqual(normalizeTextureStyleConfig(normalized), normalized);
  }
  const both = normalizeTextureStyleConfig({ surfaceMaterial: "printed", gridMode: "graticule", surfaceOpacity: 0.3, gridOpacity: 0.8 });
  assert.equal(both.surfaceMaterial, "printed");
  assert.equal(both.gridMode, "graticule");
  assert.deepEqual(normalizeTextureStyleConfig(both), both);
  assert.equal(normalizeTextureStyleConfig({ surfaceMaterial: "bad", gridMode: "paper" }).surfaceMaterial, "none");
  assert.equal(normalizeTextureStyleConfig({ surfaceOpacity: 2, gridOpacity: -1 }).gridOpacity, 0);
});

test("restoring a legacy preset over combined materials clears the unrequested component", () => {
  const target = { styleConfig: { texture: normalizeTextureStyleConfig({ surfaceMaterial: "matte", gridMode: "graticule" }) } };
  restoreImportedStyleConfigState(target, { texture: { mode: "paper", opacity: 0.45 } });
  assert.equal(target.styleConfig.texture.surfaceMaterial, "paper");
  assert.equal(target.styleConfig.texture.gridMode, "none");
  assert.equal(target.styleConfig.texture.surfaceOpacity, 0.45);
  restoreImportedStyleConfigState(target, { texture: { mode: "graticule", opacity: 0.2 } });
  assert.equal(target.styleConfig.texture.surfaceMaterial, "none");
  assert.equal(target.styleConfig.texture.gridMode, "graticule");
  assert.equal(target.styleConfig.texture.gridOpacity, 0.2);
  assert.equal(createDefaultTextureStyleConfig().surfaceMaterial, "none");
});

function harness() {
  const stats = { tiles: 0, patterns: 0, fills: [], strokes: 0 };
  const noop = () => {};
  const gradient = () => ({ addColorStop: noop });
  const tileContext = { fillRect: noop, beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop, createRadialGradient: gradient };
  const ctx = {
    save: noop, restore: noop, beginPath: noop, clip: noop, setLineDash: noop,
    fill() { stats.fills.push({ style: this.fillStyle, alpha: this.globalAlpha }); },
    stroke() { stats.strokes++; }, strokeText: noop, fillText: noop,
    createRadialGradient: gradient,
    createPattern() { stats.patterns++; return { setTransform: noop }; },
  };
  let texture = normalizeTextureStyleConfig({ surfaceMaterial: "printed", gridMode: "graticule", paper: { warmth: 0.2, grain: 0.3, wear: 0.4, vignette: 0 } });
  const owner = createVisualEffectsPassOwner({
    getters: {
      getContext: () => ctx, getPathCanvas: () => noop,
      getPathSvg: () => ({ bounds: () => [[0, 0], [800, 400]] }),
      getProjection: () => value => value,
      getViewportSize: () => ({ width: 800, height: 400 }),
      getTextureStyleConfig: () => texture, isBootInteractionReady: () => true,
    },
    helpers: { clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)), getDashPattern: () => [], getSafeBlendMode: v => v, getSafeCanvasColor: v => v, normalizeTextureMode: v => v },
    effects: { requestTextureRerender: noop, drawDayNightRuntimePass: noop, recordRenderPerfMetric: noop },
    platform: {
      createCanvas() { stats.tiles++; return { getContext: () => tileContext }; },
      createImage: () => ({}), createGeoRotation: () => value => value, createPatternTransform: () => ({}),
    },
  });
  return { owner, stats, update: patch => { texture = normalizeTextureStyleConfig({ ...texture, ...patch, paper: { ...texture.paper, ...patch.paper } }); } };
}

test("material and grid render together; slider edits reuse deterministic masks", () => {
  const { owner, stats, update } = harness();
  owner.drawEffectsPass(1);
  owner.drawLineEffectsPass(1);
  assert.ok(stats.fills.length >= 3);
  assert.ok(stats.strokes > 0);
  assert.equal(stats.tiles, 2);
  const count = stats.patterns;
  for (let i = 1; i <= 50; i++) {
    update({ surfaceOpacity: i / 50, paper: { grain: i / 50, warmth: i / 50, wear: i / 50 } });
    owner.drawEffectsPass(1);
  }
  assert.equal(stats.tiles, 2);
  assert.equal(stats.patterns, count);
  update({ paper: { grain: 0, warmth: 0, wear: 0, vignette: 0 } });
  stats.fills.length = 0;
  owner.drawEffectsPass(1);
  assert.equal(stats.fills.length, 0);
  update({ surfaceMaterial: "none" });
  owner.drawEffectsPass(1);
  assert.equal(stats.fills.length, 0);
});
