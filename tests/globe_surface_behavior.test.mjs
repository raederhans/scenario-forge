import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { buildGlobeLights, historicalLightSources, historicalLightTile, useHistoricalLights } from "../js/core/globe/globe_lights.js";
import { bakeGlobe } from "../js/core/globe/globe_baker.js";
import { detailedLakeFeature } from "../js/core/globe/globe_lakes.js";
import { createGlobeSurface } from "../js/core/globe/globe_surface.js";
import { pageResourceBudget } from "../js/core/runtime_resource_budget.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const circle = (center, radius) => ({ type: "Feature", geometry: d3.geoCircle().center(center).radius(radius)() });
const polar = circle([0, -90], 8), seabed = circle([18, 35], 9), lake = circle([18, 35], 3);

function installCanvas(t) {
  class Path {
    constructor() { this.rings = []; }
    moveTo(x, y) { this.rings.push([[x, y]]); }
    lineTo(x, y) { this.rings.at(-1).push([x, y]); }
    closePath() {}
  }
  class Surface {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.fills = [];
    }
    getContext() {
      const { fills } = this;
      return Object.assign(new Path(), {
        canvas: this, stroke() {},
        save() { this.compositeBefore = this.globalCompositeOperation; },
        restore() { this.globalCompositeOperation = this.compositeBefore; },
        fillRect() { this.canvas.background = this.fillStyle; },
        beginPath() { this.rings = []; },
        drawImage(source) {
          assert.equal(this.globalCompositeOperation, "destination-in");
          for (const { rings } of source.fills) fills.push({ rings, color: this.canvas.background });
        },
        fill(path = this) { fills.push({ rings: path.rings, color: this.fillStyle }); },
      });
    }
    at(lon, lat) {
      const point = [(lon + 180) / 360 * this.width, (90 - lat) / 180 * this.height];
      return this.fills.findLast(({ rings }) => rings.some(ring => d3.polygonContains(ring, point)))?.color;
    }
  }
  for (const [key, value] of Object.entries({ d3, OffscreenCanvas: Surface, Path2D: Path })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
}

test("the surface mask preserves polar ice and exposed land, and cuts out painted or hidden water", async t => {
  installCanvas(t);
  const entries = [
    { feature: polar, fillColor: "#000" }, { feature: seabed, fillColor: "#000" },
    { feature: lake, fillColor: "#fff", oceanSurface: false, alpha: .4 },
  ];
  const owners = pageResourceBudget.snapshot().ownerCount;
  for (const depth of [false, true]) for (const hidden of [false, true]) {
    let temporary;
    const result = await bakeGlobe({
      entries: hidden ? entries.slice(0, 2) : entries, landCount: 2, oceanColor: "#14508a",
      hiddenSurfaceWater: hidden ? [lake] : [],
    }, {
      width: 720, depth,
      onSurfaceMask(mask) {
        temporary = mask;
        assert.equal(mask.at(0, -86), "#fff");
        assert.equal(mask.at(18, 40), "#fff");
        assert.equal(mask.at(18, 35), "#000");
        assert.equal(mask.at(-50, 20), undefined);
      },
    });
    assert.equal(result.background, depth ? undefined : "#14508a");
    assert.equal(result.at(18, 35), hidden ? "#000" : "#fff");
    assert.equal(temporary.width, 0);
    assert.equal(pageResourceBudget.snapshot().ownerCount, owners);
  }
});

test("a missing mask canvas keeps the base globe and aborting a mask releases both canvases", async t => {
  installCanvas(t);
  const created = [];
  const Canvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class extends Canvas {
    constructor(...args) { super(...args); created.push(this); }
    getContext() { return created.length === 2 ? null : super.getContext(); }
  };
  const call = { entries: [{ feature: polar, fillColor: "#fafafa" }], landCount: 1, oceanColor: "#012345" };
  const warning = t.mock.method(console, "warn", () => {});
  const base = await bakeGlobe(call, { width: 720, onSurfaceMask: () => assert.fail("invalid mask") });
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(base.background, "#012345");
  assert.equal(created[1].width, 0);
  const owners = pageResourceBudget.snapshot().ownerCount;
  const controller = new AbortController();
  await assert.rejects(bakeGlobe({
    ...call, drawPhysical() { controller.abort(); },
  }, {
    width: 720, signal: controller.signal, onSurfaceMask: () => assert.fail("aborted mask"),
  }), { name: "AbortError" });
  assert.deepEqual(created.slice(2).map(canvas => canvas.width), [0, 0]);
  assert.equal(pageResourceBudget.snapshot().ownerCount, owners);
});

test("inland waters keep their paint and take mask precedence over hidden marine water", async t => {
  installCanvas(t);
  const hiddenWater = circle([18, 35], 5);
  const marine = circle([18, 42], 2);
  const order = [];
  const result = await bakeGlobe({
    entries: [
      { feature: seabed, fillColor: "#674e30" },
      { feature: marine, fillColor: "#123456", oceanSurface: true },
      { feature: lake, fillColor: "#86bdaa", inlandWater: true },
    ],
    landCount: 1,
    hiddenSurfaceWater: [hiddenWater],
    drawPhysical: () => order.push("physical"),
  }, {
    width: 720, depth: true,
    drawHabitat(context, projection) {
      order.push("habitat");
      assert.equal(context.globalCompositeOperation, "source-atop");
      assert.deepEqual(projection([0, 0]), [360, 180]);
    },
    onSurfaceMask(mask, options) {
      order.push("mask");
      assert.equal(options.inlandWater, true);
      assert.equal(mask.at(18, 28), "#f00");
      assert.equal(mask.at(18, 31), "#000");
      assert.equal(mask.at(18, 35), "#0f0");
      assert.equal(mask.at(18, 42), "#000");
    },
  });
  assert.equal(result.at(18, 35), "#86bdaa");
  assert.deepEqual(order, ["physical", "habitat", "mask"]);
});

test("close shoreline rounding preserves islands and doesn't alter the overview geometry", () => {
  const outer = [[10, 44], [10, 45], [11, 45], [11, 44], [10, 44]];
  const island = [[10.3, 44.3], [10.7, 44.3], [10.7, 44.7], [10.3, 44.7], [10.3, 44.3]];
  const basin = { type: "Feature", geometry: { type: "Polygon", coordinates: [outer, island] } };
  const inlet = outer[1];
  const close = detailedLakeFeature(basin, "ravenna", 39, inlet);
  assert.equal(detailedLakeFeature(basin, "ravenna", 1), basin);
  assert.equal(close.geometry.coordinates[1], island);
  assert.ok(close.geometry.coordinates[0].includes(inlet));
  assert.ok(close.geometry.coordinates[0].length > outer.length);
  assert.ok(d3.geoContains(close, [10.2, 44.5]));
  assert.ok(!d3.geoContains(close, [10.5, 44.5]));
  assert.ok(Math.abs(d3.geoArea(close) / d3.geoArea(basin) - 1) < .0025);
});

test("historical scenarios select the proxy while an active editor style can override it", async () => {
  assert.equal(useHistoricalLights({ bookmarkDate: "1919-10-15" }), true);
  const scenario = { bookmarkDate: "1962.1.1.12", dayNight: { cityLightsStyle: "modern", enabled: false } };
  assert.equal(useHistoricalLights(scenario), true);
  assert.equal(useHistoricalLights({ bookmarkDate: "2026.1.1.12" }), false);
  const signal = new AbortController().signal;
  const city = { capital: true, coordinates: [180, 0] };
  const historical = await buildGlobeLights({ ...scenario, annotations: { cities: [city] } }, 1024, signal);
  const near = (buf, lon, lat) => {
    const x = Math.floor((lon / 360 + .5) * 1024), y = Math.floor((.5 - lat / 180) * 512);
    return buf[y * 1024 + x];
  };
  assert.ok(near(historical, 139.6917, 35.6895) > 100);
  assert.ok(near(historical, -179.99, 0) > 0);
  assert.equal(near(historical, -179.99, 0), near(historical, 179.99, 0));
  scenario.dayNight.enabled = true;
  const modern = await buildGlobeLights(scenario, 1024, signal);
  assert.ok(near(modern, 139.6917, 35.6895) > 30);
  assert.ok(modern.filter(Boolean).length > historical.filter(Boolean).length);
  await assert.rejects(buildGlobeLights({ bookmarkDate: "1936.1.1" }, 512, AbortSignal.abort()), { name: "AbortError" });
});

test("period neighbourhoods resolve secondary settlements and meet at the date line", () => {
  const sources = retention => historicalLightSources({ dayNight: { historicalCityLightsSecondaryRetention: retention } });
  assert.ok(sources(1).length > sources(0).length);
  const anchors = sources(.5);
  const withMarkers = historicalLightSources({
    dayNight: { historicalCityLightsSecondaryRetention: .5 },
    annotations: { cities: [
      { rank: "metropolis", coordinates: [8, 0] },
      { capital: true, coordinates: [anchors[0].lon, anchors[0].lat] },
      { capital: true, coordinates: [179.99, 0] },
    ] },
  });
  assert.equal(withMarkers.length, anchors.length + 1);
  assert.equal(withMarkers.at(-1).lon, 179.99);
  const signal = new AbortController().signal;
  const city = [{ lon: 180, lat: 0, population: 12_000_000, weight: 1 }];
  const tile = x => historicalLightTile(city, x, 4, 768, signal);
  const west = tile(17), east = tile(0);
  assert.ok(west[383 * 768 + 767] > 0);
  assert.ok(east[383 * 768] > 0);
  assert.equal(tile(1).some(Boolean), false);
  assert.deepEqual(tile(17), west);
  assert.throws(() => historicalLightTile(city, 0, 4, 768, AbortSignal.abort()), { name: "AbortError" });
});

function surfaceContext(size) {
  const parameters = { program: "editor", active: 3, flip: true, premultiply: false, alignment: 4, size };
  const textures = new Set(), uniforms = {};
  const gl = {
    CURRENT_PROGRAM: "program", TEXTURE0: 0, ACTIVE_TEXTURE: "active", MAX_TEXTURE_SIZE: "size",
    R8: "R8", RG8: "RG8", RED: "RED", RG: "RG",
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: "premultiply",
    UNPACK_FLIP_Y_WEBGL: "flip", UNPACK_ALIGNMENT: "alignment", NO_ERROR: 0,
    getParameter: key => parameters[key],
    createTexture() { const texture = {}; textures.add(texture); return texture; },
    deleteTexture(texture) { textures.delete(texture); },
    getUniformLocation: (_, key) => key,
    useProgram(program) { parameters.program = program; },
    activeTexture(unit) { parameters.active = unit; },
    uniform1i(key, value) { uniforms[key] = value; },
    uniform1f(key, value) { uniforms[key] = value; },
    pixelStorei(key, value) { parameters[key] = value; },
    bindTexture() {}, texParameteri() {}, texImage2D() {}, generateMipmap() {},
    getError: () => 0, isContextLost: () => false,
  };
  return { parameters, textures, uniforms, gl };
}

test("surface resources defer night lights, restore GL state and cancel an unfinished mask", async t => {
  installCanvas(t);
  const { parameters, textures, uniforms, gl } = surfaceContext(2048);
  const previous = { ...parameters };
  const info = { bookmarkDate: "1962.1.1" };
  const before = pageResourceBudget.snapshot().ownerCount;
  const cancelled = createGlobeSurface(gl, "globe", info, () => assert.fail("cancelled mask refreshed"));
  cancelled.dispose();
  const mask = new OffscreenCanvas(2048, 1024);
  cancelled.setMask(mask);
  let notify;
  const maskReady = new Promise(resolve => { notify = resolve; });
  const surface = createGlobeSurface(gl, "globe", info, () => notify());
  surface.setLightsEnabled(false);
  surface.setMask(mask);
  surface.setMask(mask);
  await maskReady;
  assert.equal(surface.ready, true);
  assert.equal(textures.size, 1);
  assert.deepEqual(parameters, previous);
  assert.equal(uniforms.surfaceLandMap, 10);
  assert.equal(pageResourceBudget.snapshot().ownerCount, before);
  const initialBytes = surface.bytes;
  const lightsReady = new Promise(resolve => { notify = resolve; });
  surface.setLightsEnabled(true);
  await lightsReady;
  assert.equal(textures.size, 2);
  assert.equal(uniforms.surfaceLightMap, 11);
  assert.ok(surface.bytes > initialBytes);
  surface.setLightsEnabled(false);
  assert.equal(uniforms.surfaceLightStrength, 0);
  surface.setLightsEnabled(true);
  assert.equal(textures.size, 2);
  assert.ok(uniforms.surfaceLightStrength > 0);
  assert.deepEqual(parameters, previous);
  const fullBytes = surface.bytes;
  surface.releaseMask();
  assert.equal(textures.size, 1);
  assert.equal(uniforms.surfaceMaskReady, 0);
  assert.equal(surface.bytes, fullBytes - initialBytes);
  surface.setMask(new OffscreenCanvas(1024, 512));
  assert.equal(textures.size, 2);
  assert.equal(uniforms.surfaceMaskReady, 1);
  assert.ok(surface.bytes < fullBytes);
  surface.dispose();
  assert.equal(surface.bytes, 0);
  assert.equal(textures.size, 0);
});

test("the inland-water channel uses an RG8 atlas and accounts for the second channel", async t => {
  installCanvas(t);
  const { textures, gl, uniforms } = surfaceContext(2048);
  const write = t.mock.method(gl, "texImage2D", () => {});
  const surface = createGlobeSurface(gl, "globe", {}, () => {});
  surface.setLightsEnabled(false);
  const canvas = new OffscreenCanvas(2048, 1024);
  surface.setMask(canvas);
  const singleChannel = surface.bytes;
  assert.equal(write.mock.calls[0].arguments[2], gl.R8);
  surface.releaseMask();
  surface.setMask(canvas, { inlandWater: true });
  assert.deepEqual(write.mock.calls[1].arguments.slice(2, 4), [gl.RG8, gl.RG]);
  assert.equal(surface.bytes, singleChannel * 2);
  assert.equal(uniforms.surfaceMaskReady, 1);
  surface.dispose();
  assert.equal(textures.size, 0);
});

test("modern lights fall back after a failed upload and discard a superseded decode", async t => {
  installCanvas(t);
  const { textures, gl, uniforms } = surfaceContext(4096);
  const closed = [], requests = [];
  let failure = 0;
  gl.texImage2D = (...args) => { failure = args.at(-1).width === 4096 ? 1285 : 0; };
  gl.getError = () => failure;
  const original = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "createImageBitmap", original);
    else delete globalThis.createImageBitmap;
  });
  t.mock.method(globalThis, "fetch", async url => {
    const width = url.pathname.endsWith("4096.webp") ? 4096 : 2048;
    requests.push(width);
    return { ok: true, blob: async () => width };
  });
  function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  }
  let delayed;
  const decoding = deferred();
  globalThis.createImageBitmap = async width => {
    if (delayed) {
      decoding.resolve();
      await delayed.promise;
    }
    return { width, height: width / 2, close: () => closed.push(width) };
  };
  let ready = deferred();
  const surface = createGlobeSurface(gl, "globe", { bookmarkDate: "1962.1.1" }, () => ready.resolve());
  t.after(() => surface.dispose());
  surface.setLightsEnabled(false);
  surface.setMask(new OffscreenCanvas(2048, 1024));
  surface.configure({ cityLightsStyle: "modern" });
  ready = deferred();
  surface.setLightsEnabled(true);
  await ready.promise;
  assert.deepEqual(requests, [4096, 2048]);
  assert.deepEqual(closed, requests);
  assert.equal(textures.size, 2);
  assert.equal(uniforms.surfaceLightStrength, 1);
  const historical = { cityLightsStyle: "historical_1930s", historicalCityLightsSecondaryRetention: .6 };
  ready = deferred();
  surface.configure(historical);
  await ready.promise;
  const oldBytes = surface.bytes;
  delayed = deferred();
  surface.configure({ cityLightsStyle: "modern" });
  await decoding.promise;
  ready = deferred();
  surface.configure(historical);
  delayed.resolve();
  await ready.promise;
  assert.deepEqual(closed, [4096, 2048, 4096]);
  assert.equal(surface.bytes, oldBytes);
  assert.equal(textures.size, 2);
  assert.equal(uniforms.surfaceLightStrength, 1);
});
