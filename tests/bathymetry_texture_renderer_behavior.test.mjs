import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createBathymetryTextureRenderer } from '../js/core/renderer/bathymetry_texture_renderer.js';
import { createProjectionInverseParams, decodeBathymetryDepth } from '../js/core/renderer/bathymetry_texture_math.js';
import { buildBathymetryColorRamp, depthToToneIndex } from '../js/core/renderer/bathymetry_texture_palette.js';

const vendor = vm.createContext({});
vm.runInContext(fs.readFileSync(new URL('../vendor/d3.v7.min.js', import.meta.url), 'utf8'), vendor);
const { d3 } = vendor;
const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const ramp = buildBathymetryColorRamp({ baseRgb: { r: 170, g: 218, b: 255 }, scale: 1 });
const image = (width, height, value) => ({ width, height, data: typeof value === 'number'
  ? new Uint8Array(width * height).fill(value) : Uint8Array.from(value) });
function createCanvas(width, height) {
  const canvas = { width, height };
  canvas.getContext = (kind) => kind !== '2d' ? null : {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: (data) => { canvas.image = data; },
  };
  return canvas;
}
function sourceOf(overview = image(8, 4, 128), tiles = new Map(), present = [...tiles.keys()], maxDepth = 11000) {
  const manifest = { encoding: { max_depth_m: maxDepth }, overview: { width: overview.width, height: overview.height },
    tiles: { tile_size: 2, present } };
  return { getOverview: () => overview, getLoadedTiles: () => tiles, getManifest: () => manifest, getRevision: () => 0 };
}
const colorOf = (value, scale = 1, maxDepth = 11000) => [...ramp.slice(
  depthToToneIndex(decodeBathymetryDepth(value, { max_depth_m: maxDepth }), scale) * 4,
  depthToToneIndex(decodeBathymetryDepth(value, { max_depth_m: maxDepth }), scale) * 4 + 4)];
function at(lon, lat, options = {}) {
  const projection = d3.geoEqualEarth().scale(10).translate([0, 0]);
  const [px, py] = projection([lon, lat]);
  const renderer = createBathymetryTextureRenderer({ createCanvas });
  return renderer.render({ width: 1, height: 1, transform: { ...identity, e: .5 - px, f: .5 - py },
    projectionParams: createProjectionInverseParams(projection), source: sourceOf(), ramp, detail: false, ...options });
}
const rgba = (result) => [...result.canvas.image.data];

test('CPU paints known depths, keeps land shallow, and makes exterior pixels transparent', () => {
  assert.deepEqual(rgba(at(0, 0)), colorOf(128));
  assert.deepEqual(rgba(at(0, 0, { source: sourceOf(image(8, 4, 0)) })), colorOf(0));
  const projection = d3.geoEqualEarth().fitSize([60, 28], { type: 'Sphere' }).translate([32, 16]);
  const renderer = createBathymetryTextureRenderer({ createCanvas });
  const result = renderer.render({ width: 64, height: 32, transform: identity,
    projectionParams: createProjectionInverseParams(projection), source: sourceOf(), ramp, detail: false });
  assert.equal(result.canvas.image.data[3], 0);
  assert.equal(result.canvas.image.data[(16 * 64 + 32) * 4 + 3], 255);
});

test('pixel centers under affine transforms and rotated projections sample the d3 inverse location', () => {
  const overview = image(36, 18, Array.from({ length: 648 }, (_, i) => 30 + i % 36 * 3 + Math.floor(i / 36) * 5));
  function expectedValue(lon, lat) {
    const x = (lon + 180) / 360 * 36 - .5, y = (90 - lat) / 180 * 18 - .5;
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const get = (xx, yy) => overview.data[Math.max(0, Math.min(17, yy)) * 36 + (xx + 36) % 36];
    return (get(ix, iy) * (1 - fx) + get(ix + 1, iy) * fx) * (1 - fy)
      + (get(ix, iy + 1) * (1 - fx) + get(ix + 1, iy + 1) * fx) * fy;
  }
  for (const rotation of [0, 70, -123]) {
    const projection = d3.geoEqualEarth().fitSize([52, 24], { type: 'Sphere' }).center([12, 8]).rotate([rotation, 0, 0]);
    const transform = { a: 1.1, b: .1, c: -.15, d: .9, e: 4, f: 3 };
    const renderer = createBathymetryTextureRenderer({ createCanvas });
    const result = renderer.render({ width: 64, height: 32, transform, projectionParams: createProjectionInverseParams(projection),
      source: sourceOf(overview), ramp, detail: false });
    let compared = 0;
    for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
      const offset = (y * 64 + x) * 4;
      if (!result.canvas.image.data[offset + 3]) continue;
      const dx = x + .5 - transform.e, dy = y + .5 - transform.f;
      const determinant = transform.a * transform.d - transform.b * transform.c;
      const projected = [(transform.d * dx - transform.c * dy) / determinant,
        (-transform.b * dx + transform.a * dy) / determinant];
      const [lon, lat] = projection.invert(projected);
      assert.deepEqual([...result.canvas.image.data.slice(offset, offset + 4)], colorOf(expectedValue(lon, lat)));
      compared++;
    }
    assert.ok(compared > 500);
  }
});

test('overview and detail interpolate continuously across the antimeridian', () => {
  const overview = image(4, 2, [100, 40, 220, 160, 100, 40, 220, 160]);
  const source = sourceOf(overview, new Map([
    ['0_4', image(2, 2, [100, 120, 100, 120])], ['17_4', image(2, 2, [140, 160, 140, 160])],
  ]));
  for (const detail of [false, true]) {
    const west = at(-179.999, 0, { source, detail }), east = at(179.999, 0, { source, detail });
    assert.deepEqual(rgba(west), rgba(east));
    assert.deepEqual(rgba(west), colorOf(130));
  }
});

test('detail interpolates across ordinary tile boundaries', () => {
  const tiles = new Map([['8_4', image(2, 2, 80)], ['9_4', image(2, 2, 160)]]);
  const source = sourceOf(image(8, 4, 200), tiles);
  assert.deepEqual(rgba(at(0, 0, { source, detail: true })), colorOf(120));
});

test('flat and sloped pixels retain the reference soft shading and contour colors', () => {
  const projection = d3.geoEqualEarth().scale(10).translate([0, 0]);
  const [px, py] = projection([10, 5]);
  const maxDepth = 11000;
  const strength = .12, exaggeration = 4, contourStrength = .7;
  for (const overview of [image(8, 4, 128), image(8, 4, Array.from({ length: 32 },
    (_, i) => 30 + i % 8 * 23 + Math.floor(i / 8) * 15))]) {
    const depthAt = (dx, dy) => {
      const [lon, lat] = projection.invert([px + dx, py + dy]);
      const x = (lon + 180) / 360 * overview.width - .5;
      const y = (90 - lat) / 180 * overview.height - .5;
      const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
      const get = (xx, yy) => overview.data[Math.max(0, Math.min(overview.height - 1, yy)) * overview.width
        + ((xx % overview.width) + overview.width) % overview.width];
      const v = (get(ix, iy) * (1 - fx) + get(ix + 1, iy) * fx) * (1 - fy)
        + (get(ix, iy + 1) * (1 - fx) + get(ix + 1, iy + 1) * fx) * fy;
      return decodeBathymetryDepth(v, { max_depth_m: maxDepth });
    };
    const depth = depthAt(0, 0), left = depthAt(-1, 0), right = depthAt(1, 0);
    const top = depthAt(0, -1), bottom = depthAt(0, 1);
    const tone = depthToToneIndex(depth) * 4;
    const base = [...ramp.slice(tone, tone + 3)];
    for (const preset of ['bathymetry_soft', 'bathymetry_contours']) {
      const colors = base.slice();
      if (preset === 'bathymetry_soft') {
        const dx = (Math.sqrt(right) - Math.sqrt(left)) * .5 * exaggeration;
        const dy = (Math.sqrt(bottom) - Math.sqrt(top)) * .5 * exaggeration;
        const light = (.5 * dx + .5 * dy + Math.SQRT1_2) / Math.hypot(dx, dy, 1);
        const brightness = 1 + Math.max(-strength, Math.min(strength, light - Math.SQRT1_2));
        // Top-left Bayer entry is zero.
        for (let c = 0; c < 3; c++) colors[c] = colors[c] * brightness + (.5 / 16 - .5);
      } else {
        const derivative = Math.max(1e-6, (Math.abs(right - left) + Math.abs(bottom - top)) * .5);
        for (const threshold of [200, 1000, 2000, 4000]) {
          const alpha = Math.max(0, 1 - Math.abs(depth - threshold) / derivative) * contourStrength;
          const contour = depthToToneIndex(threshold) * 4;
          for (let c = 0; c < 3; c++) colors[c] += (ramp[contour + c] * .65 - colors[c]) * alpha;
        }
      }
      const expected = [...Uint8ClampedArray.from(colors.map(Math.round)), 255];
      const actual = at(10, 5, { source: sourceOf(overview), preset, contourStrength,
        hillshadeStrength: strength, hillshadeExaggeration: exaggeration });
      assert.deepEqual(rgba(actual), expected);
    }
  }
});

test('incremental CPU shading yields between rows and publishes the entire resized image atomically', t => {
  let time = 0;
  t.mock.method(performance, 'now', () => ++time);
  const renderer = createBathymetryTextureRenderer({ createCanvas });
  const projection = d3.geoEqualEarth().scale(8).translate([8, 4]);
  const options = { width: 16, height: 8, transform: identity, preset: 'bathymetry_soft', detail: false,
    projectionParams: createProjectionInverseParams(projection), source: sourceOf(), ramp };
  const previous = renderer.render({ ...options, width: 2, height: 2 });
  const pixels = previous.canvas.image;
  const job = renderer.beginCpuSurface(options);
  assert.equal(job.advance(time + 4), false);
  assert.equal(previous.canvas.image, pixels);
  assert.equal(previous.canvas.width, 2);
  assert.equal(job.advance(Infinity), true);
  assert.equal(previous.canvas.image, pixels);
  const published = job.publish();
  assert.equal(published.canvas.width, 16);
  assert.deepEqual(rgba(published), rgba(createBathymetryTextureRenderer({ createCanvas }).render(options)));
});

test('CPU readback handles a short final stripe and reuses only complete depth data', () => {
  const width = 1024, height = 513;
  const bitmap = { width, height };
  const data = Uint8Array.from({ length: width * height }, (_, i) => (i * 7 + Math.floor(i / width)) % 256);
  const reads = [];
  const renderer = createBathymetryTextureRenderer({ createCanvas(w, h) {
    if (w !== width) return createCanvas(w, h);
    let top;
    return { getContext: () => ({
      drawImage(_image, _x, y) { top = y; },
      getImageData(_x, _y, cols, rows) {
        reads.push(rows);
        const rgba = new Uint8ClampedArray(cols * rows * 4);
        for (let i = 0; i < cols * rows; i++) rgba[4 * i] = data[top * width + i];
        return { data: rgba };
      },
    }) };
  } });
  renderer.prewarm();
  const projection = d3.geoEqualEarth().fitSize([32, 16], { type: 'Sphere' });
  const options = { width: 32, height: 16, transform: identity, preset: 'bathymetry_soft', detail: false,
    projectionParams: createProjectionInverseParams(projection), source: sourceOf(bitmap), ramp };
  const reference = createBathymetryTextureRenderer({ createCanvas }).render({
    ...options, source: sourceOf({ width, height, data }),
  });
  for (let pass = 0; pass < 2; pass++) {
    const job = renderer.beginCpuSurface(options);
    assert.equal(job.advance(Infinity), true);
    assert.deepEqual(rgba(job.publish()), rgba(reference));
    assert.equal(reads.reduce((a, b) => a + b), height);
    assert.ok(reads.length > 1);
  }
});

test('only visible samples and required shading neighbors request missing tiles, in sampling order', () => {
  const projection = d3.geoEqualEarth().scale(4.2).translate([0, 0]);
  const [px, py] = projection([10, 0]);
  const present = Array.from({ length: 162 }, (_, i) => `${i % 18}_${Math.floor(i / 18)}`);
  const options = { width: 1, height: 1, transform: { ...identity, e: .5 - px, f: .5 - py },
    projectionParams: createProjectionInverseParams(projection), source: sourceOf(image(8, 4, 128), new Map(), present),
    ramp, detail: true };
  const renderer = createBathymetryTextureRenderer({ createCanvas });
  const plain = renderer.render(options);
  assert.deepEqual(plain.missingTileKeys, ['9_4']);
  assert.deepEqual(rgba(plain), colorOf(128));
  for (const preset of ['bathymetry_soft', 'bathymetry_contours']) {
    const shaded = renderer.render({ ...options, preset });
    assert.deepEqual(shaded.missingTileKeys, ['9_4', '8_4', '10_4', '9_3', '9_5']);
    const outside = renderer.render({ ...options, preset, transform: { ...identity, e: 50 } });
    assert.deepEqual(outside.missingTileKeys, []);
    assert.deepEqual(rgba(outside), [0, 0, 0, 0]);
  }
});

test('shaded rows match independent crops through projection edges, detail seams and wrapped overlays', () => {
  const projection = d3.geoEqualEarth().fitSize([29, 14], { type: 'Sphere' }).translate([16, 8]).rotate([155, 0]);
  const source = sourceOf(image(8, 4, Array.from({ length: 32 }, (_, i) => (i * 37) % 255)),
    new Map([['0_4', image(2, 2, [100, 120, 140, 160])], ['17_4', image(2, 2, [70, 15, 75, 10])]]),
    ['0_4', '17_4', '1_4', '16_4']);
  const overlay = { bitmap: image(2, 2, [255, 0, 0, 255, 0, 0, 0, 255, 70, 0, 0, 255, 130, 0, 0, 255]),
    bounds: [145, -50, -145, 40] };
  const renderer = createBathymetryTextureRenderer({ createCanvas });
  for (const preset of ['bathymetry_soft', 'bathymetry_contours']) for (const b of [0, .125]) {
    const options = { projectionParams: createProjectionInverseParams(projection), source, ramp, preset,
      detail: true, contourStrength: .7, overlay };
    const transform = { ...identity, b };
    const full = rgba(renderer.render({ ...options, width: 32, height: 16, transform }));
    assert.ok(full.some((v) => v > 0));
    // Use multiples of four to preserve the phase of the dithering pattern.
    for (let y = 0; y < 16; y += 4) for (let x = 0; x < 32; x += 4) {
      const crop = rgba(renderer.render({ ...options, width: 4, height: 4, transform: { ...transform, e: -x, f: -y } }));
      for (let row = 0; row < 4; row++) {
        const start = ((y + row) * 32 + x) * 4;
        assert.deepEqual(crop.slice(row * 16, row * 16 + 16), full.slice(start, start + 16));
      }
    }
  }
});
