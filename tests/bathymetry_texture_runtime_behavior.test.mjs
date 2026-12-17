import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createBathymetryTextureRuntime } from '../js/core/renderer/bathymetry_texture_runtime.js';
import { createBathymetryTextureRenderer } from '../js/core/renderer/bathymetry_texture_renderer.js';

const vendor = vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../vendor/d3.v7.min.js', import.meta.url), 'utf8'), vendor);
const manifest = { overview: { url: 'overview' }, encoding: { max_depth_m: 11000 },
  tiles: { present: ['8_4', '9_4'], url_template: 'tiles/{col}_{row}' } };
const overlayManifest = (url) => ({ overlay: { url: `${url}.png` }, bounds: [-20, -10, 20, 10] });
const bitmap = (url) => ({ url, width: 2, height: 2, closes: 0, close() { this.closes++; } });
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(overrides) {
  const renders = [];
  const projection = vendor.d3.geoEqualEarth().scale(100).translate([1, 1]);
  const context = { canvas: { width: 2, height: 2 },
    transform: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, globalAlpha: 1,
    getTransform() { return this.transform; },
    save() {}, restore() {}, setTransform() {}, drawImage() {},
  };
  const canvas = {};
  const options = { oceanStyle: { experimentalAdvancedStyles: true, preset: 'bathymetry_soft',
    opacity: .6, scale: 1, contourStrength: .3 }, baseRgb: { r: 100, g: 150, b: 200 } };
  const runtime = createBathymetryTextureRuntime({
    globalManifestUrl: 'global',
    fetchJson: async url => url === 'global' ? manifest : overlayManifest(url),
    createCanvas: () => canvas,
    getProjection: () => projection,
    getProjectionGeneration: () => 1,
    createRenderer: () => ({
      prewarm() {},
      render(args) {
        renders.push(args);
        return { canvas, backend: 'cpu', coveredBounds: [-20, -10, 20, 10], missingTileKeys: [] };
      },
    }), ...overrides,
  });
  return { runtime, renders, context, options, projection, draw: () => runtime.draw(context, options) };
}

function cpuHarness(overrides = {}) {
  const writes = [], published = [], tasks = [];
  let pause = false;
  const h = harness({
    loadImageBitmap: async url => ({ ...bitmap(url), data: Uint8Array.of(20, 210, 150, 40) }),
    createRenderer: createBathymetryTextureRenderer,
    createCanvas(width, height) {
      const canvas = { width, height };
      canvas.getContext = kind => kind !== '2d' ? null : {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: image => { writes.push(image.data); canvas.data = image.data; },
      };
      return canvas;
    },
    yieldControl: () => {
      if (!pause) return settle();
      pause = false;
      const task = deferred();
      tasks.push(task);
      return task.promise;
    },
    onCpuSurfaceReady: () => published.push('ready'),
    ...overrides,
  });
  h.context.canvas = { width: 16, height: 8 };
  h.projection.translate([8, 4]);
  const prepare = (options = {}) => {
    pause = true;
    const pending = h.runtime.prepareCpuSurface({
      ...h.options, ...h.context.canvas, transform: h.context.transform, ...options,
    });
    pause = false;
    return pending;
  };
  return { ...h, writes, published, tasks, prepare };
}

test('CPU preparation shares work and publishes only at an exact draw, with the same pixels as export', async () => {
  const h = cpuHarness();
  assert.equal(h.prepare(), null);
  await h.runtime.ensure();
  const pending = h.prepare();
  assert.ok(pending instanceof Promise);
  assert.equal(h.prepare(), pending);
  assert.equal(h.tasks.length, 1);
  h.tasks[0].resolve();
  assert.equal(await pending, true);
  assert.equal(h.prepare(), null);
  assert.deepEqual(h.published, ['ready']);
  assert.equal(h.writes.length, 0);
  assert.equal(h.draw().backend, 'cpu');
  assert.equal(h.prepare(), null);
  h.draw();
  assert.equal(h.writes.length, 1);
  const exported = cpuHarness();
  await exported.runtime.ensure();
  exported.runtime.draw(exported.context, { ...exported.options, isExport: true });
  assert.deepEqual(h.writes, exported.writes);
  assert.equal(exported.tasks.length, 0);
});

test('CPU preparation never schedules tasks for WebGL, unsupported projections or flat water', async () => {
  const h = harness({ loadImageBitmap: async url => bitmap(url),
    createRenderer: () => ({ prewarm() {}, isCpu: () => false }),
    yieldControl: () => assert.fail('WebGL should not schedule CPU preparation') });
  await h.runtime.ensure();
  assert.equal(h.runtime.isCpu(), false);
  assert.equal(h.runtime.prepareCpuSurface(h.options), null);
  const unsupported = cpuHarness({ getProjection: () => vendor.d3.geoMercator() });
  await unsupported.runtime.ensure();
  assert.equal(unsupported.prepare(), null);
  const flat = cpuHarness();
  await flat.runtime.ensure();
  assert.equal(flat.runtime.isCpu(), true);
  assert.equal(flat.prepare({ preset: 'flat' }), null);
  assert.equal(flat.tasks.length, 0);
});

test('failed CPU slices fall back once per view and do not loop or poison a later view', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const failure of ['yield', 'begin', 'advance']) {
    let fail = true;
    const h = cpuHarness({
      async yieldControl() {
        if (fail && failure === 'yield') throw new Error('yield');
      },
      createRenderer(options) {
        const renderer = createBathymetryTextureRenderer(options);
        return { ...renderer, beginCpuSurface(args) {
          if (fail && failure === 'begin') throw new Error('begin');
          if (fail && failure === 'advance') return { advance() { throw new Error('advance'); } };
          return renderer.beginCpuSurface(args);
        } };
      },
    });
    await h.runtime.ensure();
    assert.equal(await h.prepare(), false);
    assert.equal(h.prepare(), null);
    assert.equal(h.prepare(), null);
    assert.equal(h.published.length, 1);
    assert.equal(h.draw().backend, 'cpu');
    assert.equal(h.writes.length, 1);
    fail = false;
    h.context.transform.e += 1;
    assert.equal(await h.prepare(), true);
    assert.equal(h.published.length, 2);
    assert.equal(h.draw().backend, 'cpu');
  }
  assert.equal(warnings.mock.callCount(), 3);
});

test('a rejected notification does not retry or discard the complete CPU image', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  let calls = 0;
  const h = cpuHarness({ yieldControl: settle, async onCpuSurfaceReady() {
    calls++;
    throw new Error('notification');
  } });
  await h.runtime.ensure();
  assert.equal(await h.prepare(), true);
  assert.equal(h.prepare(), null);
  assert.equal(h.draw().backend, 'cpu');
  assert.equal(calls, 1);
  assert.equal(warnings.mock.callCount(), 1);
});

test('superseding a CPU job, switching overlays, projection changes and disposal cancel old work', async () => {
  let generation = 1;
  const h = cpuHarness({ getProjectionGeneration: () => generation });
  await h.runtime.ensure();
  const first = h.prepare();
  h.context.transform.e = 1;
  const moved = h.prepare();
  assert.notEqual(first, moved);
  h.tasks.shift().resolve();
  assert.equal(await first, false);
  generation++;
  h.tasks.shift().resolve();
  assert.equal(await moved, false);
  const next = h.prepare();
  h.runtime.setScenarioOverlayUrl('next');
  h.tasks.shift().resolve();
  assert.equal(await next, false);
  await h.runtime.ensure();
  let current = true;
  const cancelled = h.prepare({ isCurrent: () => current });
  current = false;
  h.tasks.shift().resolve();
  assert.equal(await cancelled, false);
  const end = h.prepare();
  h.runtime.dispose();
  h.tasks.shift().resolve();
  assert.equal(await end, false);
  assert.deepEqual(h.published, []);
  assert.deepEqual(h.writes, []);
});

test('a private export between slices releases its canvas without dropping the pending screen draw', async () => {
  const h = cpuHarness();
  await h.runtime.ensure();
  let previous, exported;
  h.context.drawImage = canvas => { previous = canvas; };
  h.draw();
  const pixels = previous.data;
  h.context.transform.e = 2;
  const pending = h.prepare();
  assert.equal(h.runtime.hasCpuSurfacePending(), true);
  const result = h.runtime.draw({ ...h.context, canvas: { width: 32, height: 16 }, drawImage(canvas) {
    exported = canvas;
    assert.equal(canvas.data.length, 32 * 16 * 4);
  } }, { ...h.options, isExport: true });
  assert.equal(result.backend, 'cpu');
  assert.notEqual(exported, previous);
  assert.deepEqual([exported.width, exported.height], [0, 0]);
  assert.equal(previous.data, pixels);
  assert.equal(h.prepare(), pending);
  h.tasks.shift().resolve();
  assert.equal(await pending, true);
  assert.deepEqual(h.published, ['ready']);
  assert.equal(h.runtime.hasCpuSurfacePending(), true);
  assert.equal(h.draw().backend, 'cpu');
  assert.equal(h.runtime.hasCpuSurfacePending(), false);
  assert.notEqual(previous.data, pixels);
  assert.equal(previous.data.length, 16 * 8 * 4);
});

test('detail readiness follows the actual screen or export target at different resolutions', async () => {
  const h = cpuHarness();
  await h.runtime.ensure();
  h.projection.scale(1200);
  const target = { ...h.context, canvas: { width: 32, height: 16 }, transform: { ...h.context.transform } };
  const drawExport = () => h.runtime.draw(target, { ...h.options, isExport: true });
  h.context.transform.a = h.context.transform.d = .5;
  h.draw();
  drawExport();
  assert.equal(h.runtime.hasPendingDetail(h.context.canvas), false);
  assert.equal(h.runtime.hasPendingDetail(target.canvas), true);
  target.transform.a = target.transform.d = .5;
  h.context.transform.a = h.context.transform.d = 1;
  h.draw();
  drawExport();
  assert.equal(h.runtime.hasPendingDetail(h.context.canvas), true);
  assert.equal(h.runtime.hasPendingDetail(target.canvas), false);
  const gesture = { ...h.context, canvas: { ...h.context.canvas } };
  assert.equal(h.runtime.draw(gesture, { ...h.options, reuseLastOutput: true }).reused, true);
  assert.equal(h.runtime.hasPendingDetail(gesture.canvas), true);
});

test('turning off depth discards an in-flight job or an unpublished image', async () => {
  const h = cpuHarness();
  await h.runtime.ensure();
  const first = h.prepare();
  h.runtime.cancelCpuPreparation();
  h.tasks.shift().resolve();
  assert.equal(await first, false);
  assert.equal(h.runtime.hasCpuSurfacePending(), false);
  const next = h.prepare();
  h.tasks.shift().resolve();
  assert.equal(await next, true);
  h.runtime.cancelCpuPreparation();
  assert.equal(h.runtime.hasCpuSurfacePending(), false);
  const restarted = h.prepare();
  assert.ok(restarted instanceof Promise);
  h.tasks.shift().resolve();
  assert.equal(await restarted, true);
  assert.deepEqual(h.writes, []);
});

test('a gesture cancels the idle job and keeps displaying the previous complete surface', async () => {
  const h = cpuHarness();
  await h.runtime.ensure();
  h.draw();
  const previous = h.writes[0];
  h.context.transform.e = 1;
  const pending = h.prepare();
  h.context.transform.e = 2;
  h.context.drawImage = canvas => assert.equal(canvas.data, previous);
  assert.equal(h.runtime.draw(h.context, { ...h.options, reuseLastOutput: true }).reused, true);
  h.tasks.shift().resolve();
  assert.equal(await pending, false);
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.published, []);
});

test('style and color changes never consume stale prepared CPU pixels or mutate the previous gesture frame', async () => {
  const h = cpuHarness();
  await h.runtime.ensure();
  h.draw();
  for (const change of [
    () => { h.options.oceanStyle.hillshadeStrength = .6; },
    () => { h.options.oceanStyle.hillshadeExaggeration = 2; },
    () => { h.options.oceanStyle.preset = 'bathymetry_contours'; },
    () => { h.options.oceanStyle.contourStrength = .1; },
    () => { h.options.baseRgb.r = 20; },
  ]) {
    change();
    const pending = h.prepare();
    assert.ok(pending instanceof Promise);
    h.tasks.shift().resolve();
    assert.equal(await pending, true);
  }
  assert.equal(h.writes.length, 1);
  h.options.baseRgb.g = 10;
  h.draw();
  assert.equal(h.writes.length, 2);
  const reference = cpuHarness();
  await reference.runtime.ensure();
  reference.runtime.draw(reference.context, h.options);
  assert.deepEqual(h.writes.at(-1), reference.writes[0]);
});

test('new detail tiles invalidate in-flight CPU work and failed tiles retry after cooldown on an exact hit', async () => {
  let time = 0, attempts = 0;
  const gate = deferred();
  const h = cpuHarness({ now: () => time, loadImageBitmap: async url => {
    if (url.startsWith('tiles/')) {
      attempts++;
      if (!time) throw new Error('unavailable');
      await gate.promise;
    }
    return { ...bitmap(url), data: Uint8Array.of(10, 20, 30, 40) };
  } });
  h.projection.scale(1200);
  await h.runtime.ensure();
  assert.equal(h.draw().missingTileCount, 2);
  await settle();
  assert.equal(attempts, 2);
  time = 31000;
  assert.equal(h.prepare(), null);
  h.draw();
  await settle();
  assert.equal(h.writes.length, 1);
  assert.equal(attempts, 4);
  h.context.transform.f = 1;
  const pending = h.prepare();
  gate.resolve();
  await settle();
  h.tasks.shift().resolve();
  assert.equal(await pending, false);
  assert.deepEqual(h.published, []);
  assert.equal(h.draw().missingTileCount, 0);
});

test('late scenario overlay leaves the current bathymetry bitmap active', async () => {
  const old = deferred();
  const h = harness({ loadImageBitmap: async url => url === 'old.png' ? old.promise : bitmap(url) });
  h.runtime.setScenarioOverlayUrl('old');
  const first = h.runtime.ensure();
  await settle();
  h.runtime.setScenarioOverlayUrl('new');
  await h.runtime.ensure();
  const stale = bitmap('old.png'); old.resolve(stale); await first;
  assert.equal(stale.closes, 1);
  assert.equal(h.draw().activeBathymetrySource, 'merged');
  const overlay = h.renders.at(-1).overlay;
  assert.equal(overlay.bitmap.url, 'new.png');
  assert.deepEqual(overlay.bounds, [-20, -10, 20, 10]);
});

test('the indexed sea follows the loaded data and the style colors', async () => {
  const oceanStyle = { experimentalAdvancedStyles: true, preset: 'bathymetry_soft', opacity: 1, scale: 1 };
  const baseRgb = { r: 100, g: 150, b: 200 };
  const h = harness({ loadImageBitmap: async url => bitmap(url) });
  assert.equal(h.runtime.getToneSurface({ oceanStyle: { ...oceanStyle, opacity: 0 }, baseRgb }), null);
  assert.equal(h.runtime.getToneSurface({ oceanStyle, baseRgb }).key, null);
  await h.runtime.ensure();
  const first = h.runtime.getToneSurface({ oceanStyle, baseRgb });
  assert.ok(first.key);
  assert.equal(h.runtime.getToneSurface({ oceanStyle, baseRgb }), first);
  const recolored = h.runtime.getToneSurface({ oceanStyle, baseRgb: { r: 10, g: 20, b: 30 } });
  assert.equal(recolored.key, first.key);
  assert.notDeepEqual(recolored.colors, first.colors);
  h.runtime.setScenarioOverlayUrl('overlay');
  assert.equal(h.runtime.getToneSurface({ oceanStyle, baseRgb }).key, null);
  await h.runtime.ensure();
  assert.notEqual(h.runtime.getToneSurface({ oceanStyle, baseRgb }).key, first.key);
});
