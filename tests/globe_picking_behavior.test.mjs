import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { createGlobeCamera } from "../js/core/globe/globe_camera.js";
import { createGlobePicker, globeCoordinates } from "../js/core/globe/globe_picking.js";
import { getParcelAnchor } from "../js/core/renderer/parcel_anchor.js";
import { createGlobeView } from "../js/core/globe/globe_view.js";
import { pageResourceBudget } from "../js/core/runtime_resource_budget.js";

const d3 = createRequire(import.meta.url)("../vendor/d3.v7.min.js");
const box = (x, y, r) => [[x-r, y-r], [x-r, y+r], [x+r, y+r], [x+r, y-r], [x-r, y-r]];
const feature = geometry => ({ type: "Feature", geometry });
const parcel = (id, ...rings) => ({ id, feature: feature({ type: "Polygon", coordinates: rings }) });

test("screen positions invert the rendered orthographic hemisphere across the dateline and over the poles", () => {
  for (const [lon, tilt, radius] of [[179, 14, 210], [-179, 90, 340], [20, 122, 850], [11, -158, 640]]) {
    const camera = createGlobeCamera([lon, 0]);
    camera.nudge(0, tilt);
    const scene = { matrix: camera.writeMatrix(new Float32Array(9)), radius, width: 900, height: 600 };
    const projection = d3.geoOrthographic().rotate([-lon, -tilt, 0]).translate([450,300]).scale(radius);
    for (const [x, y] of [[450, 300], [510, 220], [350, 420], [450 - radius, 300]]) {
      const coordinates = globeCoordinates(x, y, scene);
      assert.ok(d3.geoDistance(projection.invert([x, y]), coordinates) < 1e-6);
    }
    assert.equal(globeCoordinates(450 + radius + .01, 300, scene), null);
  }
});

test("picking respects paint order, holes, islands, marine masks and unselectable geometry", () => {
  const entries = [
    parcel("base", box(0, 0, 14)), parcel("top", box(0, 0, 8), box(0, 0, 1).reverse()),
    { ...parcel("shell", box(0, 0, 18)), borders: false },
    { ...parcel("helper", box(0, 0, 20)), selectable: false },
    { ...parcel("transparent", box(0, 0, 20)), alpha: 0 },
    { id: "islands", feature: feature({ type: "MultiPolygon", coordinates: [[box(60, 10, 4)], [box(-60, -10, 3)]] }) },
    { id: "sea", feature: feature({ type: "GeometryCollection", geometries: [
      { type: "Polygon", coordinates: [box(4, 0, 2)] },
      { type: "MultiPolygon", coordinates: [[box(-4, 0, 2)]] },
    ] }) },
  ];
  const index = createGlobePicker({ entries, landCount: 6 }, d3);
  assert.equal(index.at([0, 0]).id, "base");
  assert.equal(index.at([7, 0]).id, "top");
  assert.equal(index.at([11, 0]).id, "base");
  for (const pos of [[4, 0], [-4, 0], [17, 0], [38, -10]]) assert.equal(index.at(pos), null);
  assert.equal(index.at([60, 10]).id, "islands");
  assert.equal(index.at([-60, -10]).feature, entries[5].feature);
  assert.deepEqual([...index.byId.keys()], ["base", "top", "islands"]);
});

test("geographic indexing accepts polar caps, wrapped islands and bulging great-circle edges", () => {
  const island = [[178, -3], [178, 3], [-178, 3], [-178, -3], [178, -3]];
  const cap = [[-180, 80], [-90, 80], [0, 80], [90, 80], [180, 80], [-180, 80]];
  if (d3.geoArea(parcel("a", cap).feature) > 2 * Math.PI) cap.reverse();
  const arc = [[-30, 48], [-30, 50], [30, 50], [30, 48], [-30, 48]];
  const index = createGlobePicker({ entries: [parcel("polar", cap), parcel("wrap", island), parcel("arc", arc)] }, d3);
  assert.equal(index.at([0, 90]).id, "polar");
  assert.equal(index.at([-160, 89]).id, "polar");
  assert.equal(index.at([179, 0]).id, "wrap");
  assert.equal(index.at([-179, 0]).id, "wrap");
  assert.equal(index.at([0, 53]).id, "arc");
  assert.equal(index.at([0, 0]), null);
});

test("marquee anchors fall on dry land for holed, concave and multipart parcels", async () => {
  const entries = [
    parcel("ring", box(0, 0, 5), box(0, 0, 4).reverse()),
    parcel("open", [[10, -4], [10, 4], [18, 4], [18, 3], [11, 3], [11, -3], [18, -3], [18, -4], [10, -4]]),
    { id: "isles", feature: feature({ type: "MultiPolygon", coordinates: [[box(-20, 0, 1.5)], [box(-10, 0, 2)]] }) },
    parcel("wet", box(0, 14, 4)), parcel("sea", box(0, 14, 2)),
  ];
  const picker = createGlobePicker({ entries, landCount: 4 }, d3);
  for (const { id, feature: shape } of entries.slice(0, 3)) {
    assert.equal(d3.geoContains(shape, d3.geoCentroid(shape)), false);
    const anchor = getParcelAnchor(shape, d3);
    assert.equal(picker.at(anchor)?.id, id);
    assert.equal(getParcelAnchor(shape, d3), anchor);
  }
  const scene = { matrix: createGlobeCamera([0, 0]).writeMatrix(new Float32Array(9)), width: 600, height: 600, radius: 500 };
  const area = points => picker.selectArea({ type: "rect", points }, scene);
  assert.deepEqual((await area([[80, 75], [510, 480]])).sort(), ["isles", "open", "ring", "wet"]);
  assert.deepEqual(await area([[290, 290], [310, 310]]), []);
  assert.deepEqual(await area([[290, 170], [310, 190]]), []);
});

test("marquee finds a visible side when all scanline centers are covered", async () => {
  const entries = [
    parcel("west", box(0, 0, 5)), parcel("hidden", box(0, 0, 2)),
    parcel("sea", box(1, 0, 5.5)),
  ];
  const picker = createGlobePicker({ entries, landCount: 2 }, d3);
  const scene = { matrix: createGlobeCamera([0, 0]).writeMatrix(new Float32Array(9)), width: 600, height: 600, radius: 500 };
  assert.equal(picker.at([0, 0]), null);
  assert.deepEqual(await picker.selectArea({ type: "rect", points: [[250, 250], [262, 350]] }, scene), ["west"]);
  assert.deepEqual(await picker.selectArea({ type: "rect", points: [[0, 0], [600, 600]] }, scene), ["west"]);
});

test("an anchor crossing the date line avoids the enclosed lagoon and follows replacement geometry", () => {
  const wrap = ring => ring.map(([x, y]) => [x > 180 ? x - 360 : x, y]);
  const shape = parcel("wrapped", wrap(box(180, 4, 3)), wrap(box(180, 4, 2)).reverse()).feature;
  const anchor = getParcelAnchor(shape, d3);
  assert.ok(Math.abs(anchor[0]) > 176 && d3.geoContains(shape, anchor));
  shape.geometry = parcel("other", box(40, 10, 1)).feature.geometry;
  assert.deepEqual(getParcelAnchor(shape, d3), d3.geoCentroid(shape));
});

test("an island in a sea with many holes remains pickable", () => {
  const holes = Array.from({ length: 20 }, (_, i) => box(i - 10, 0, .3).reverse());
  const index = createGlobePicker({
    landCount: 1, entries: [parcel("main", box(0, 0, 20)), parcel("sea", box(0, 0, 16), ...holes)],
  }, d3);
  assert.equal(index.at([0, 0]).id, "main");
  assert.equal(index.at([0, .8]), null);
});

test("pick city at its marker location rather than the land under an offset caption", () => {
  const index = createGlobePicker({ entries: [parcel("cursor", box(0, 0, 3)), parcel("city", box(6, 0, 2))] }, d3);
  const scene = { matrix: createGlobeCamera([0, 0]).writeMatrix(new Float32Array(9)), width: 810, height: 640, radius: 300 };
  const city = { id: "capital", coordinates: [6, 0] };
  const annotations = { cityAt: () => city };
  assert.equal(index.pick(405, 320, scene).id, "cursor");
  assert.equal(index.pick(405, 320, scene, annotations).id, "city");
  assert.equal(index.pick(405, 320, scene, annotations).city, city);
  city.coordinates = [10, 0];
  assert.deepEqual(index.pick(405, 320, scene, annotations), { id: "", feature: null, coordinates: city.coordinates, city });
  assert.equal(index.pick(0, 0, scene, annotations), null);
});

test("only local candidates enter the spherical containment test", () => {
  const entries = Array.from({ length: 7000 }, (_, i) => parcel(String(i), box(i % 100 - 50, Math.floor(i / 100) - 35, .4)));
  let checks = 0;
  const index = createGlobePicker({ entries }, { ...d3, geoContains(...args) { checks++; return d3.geoContains(...args); } });
  assert.equal(index.at([-50, -35]).id, "0");
  assert.ok(checks < 10);
});

test("marquee selects visible parcel centers across the dateline, ignoring water, hidden layers and the back", async () => {
  const entries = [
    parcel("west", box(175, 0, 2)), parcel("east", box(-175, 0, 2)),
    parcel("far", box(0, 0, 2)), parcel("outside", box(110, 0, 2)),
    { ...parcel("shell", box(170, 0, 2)), selectable: false },
    parcel("drowned", box(-170, 0, 2)), parcel("sea", box(-170, 0, 2)),
  ];
  const index = createGlobePicker({ entries, landCount: 6 }, d3);
  const scene = { matrix: createGlobeCamera([180, 0]).writeMatrix(new Float32Array(9)), width: 600, height: 600, radius: 260 };
  const rect = { type: "rect", points: [[350, 335], [250, 255]] };
  assert.deepEqual((await index.selectArea(rect, scene)).sort(), ["east", "west"]);
  assert.deepEqual(await index.selectArea(rect, scene, AbortSignal.abort()), []);
  scene.radius = 680;
  assert.deepEqual(await index.selectArea(rect, scene), []);
});

test("a concave lasso selects visible land centers inside its path across the dateline", async () => {
  const entries = [
    parcel("west", box(175, 0, 2)), parcel("east in gap", box(-175, 0, 2)),
    parcel("top", box(-175, 10, 2)), parcel("back", box(0, 0, 2)),
    parcel("drowned", box(170, 0, 2)), parcel("sea", box(170, 0, 2)),
  ];
  const index = createGlobePicker({ entries, landCount: 5 }, d3);
  const scene = { matrix: createGlobeCamera([180, 0]).writeMatrix(new Float32Array(9)), width: 600, height: 600, radius: 260 };
  const points = [[245, 245], [355, 245], [355, 280], [305, 280], [305, 328], [245, 328]];
  assert.deepEqual((await index.selectArea({ type: "lasso", points }, scene)).sort(), ["top", "west"]);
  assert.deepEqual(await index.selectArea({ type: "lasso", points: points.slice(0, 2) }, scene), []);
});

function viewHarness(t, snapshot, brush, getSelectionShape) {
  const original = globalThis.d3;
  globalThis.d3 = d3;
  t.after(() => { globalThis.d3 = original; });
  const noop = () => {};
  const frames = new Set();
  const win = Object.assign(new EventTarget(), {
    setTimeout: noop, clearTimeout: noop, matchMedia: () => new EventTarget(),
    requestAnimationFrame(fn) { frames.add(fn); return fn; },
    cancelAnimationFrame(fn) { frames.delete(fn); },
  });
  const tick = time => { for (const fn of [...frames]) if (frames.delete(fn)) fn(time); };
  const flush = () => { while (frames.size) tick(); };
  const volumes = [], uploads = [], colors = [], disposals = [], fills = [];
  const gl = new Proxy({
    MAX_TEXTURE_SIZE: 1, NO_ERROR: 0, getError: () => 0, isContextLost: () => false,
    getParameter: key => key === 1 ? 4096 : [4096, 4096], getProgramParameter: () => true,
    createShader: () => ({}), createProgram: () => ({}), createTexture: () => ({}),
    getUniformLocation: (_, name) => name,
    uniform4f(name, ...color) { if (name === "previewColor") colors.push(color); },
    texImage3D(...args) { volumes.push(args.at(-1)); },
    texImage2D(...args) { uploads.push(args.at(-1)); },
    deleteTexture(texture) { disposals.push(texture); },
  }, { get: (obj, key) => obj[key] ?? noop });
  let points;
  const context = new Proxy({
    globalCompositeOperation: "source-over",
    clearRect() { fills.length = 0; },
    beginPath() { points = []; },
    moveTo(x, y) { points.push([x, y]); },
    lineTo(x, y) { points.push([x, y]); },
    fill() { fills.push({ color: this.fillStyle, op: this.globalCompositeOperation, points }); },
  }, { get: (obj, key) => obj[key] ?? noop });
  const layer = { setAttribute: noop, remove: noop, getContext: () => context, width: 0, height: 0 };
  const node = () => ({ attributes: {}, style: {}, setAttribute(key, value) { this.attributes[key] = value; },
    append(child) { this.child = child; }, remove() { this.removed = true; } });
  const marquee = node();
  const lasso = node(), lassoPath = node();
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: win, createElement: tag => tag === "canvas" ? layer : marquee,
      createElementNS: (_, tag) => tag === "svg" ? lasso : lassoPath },
    style: {}, after: noop, focus: noop,
    clientWidth: 600, clientHeight: 500, getContext: () => gl, setPointerCapture: noop,
    getBoundingClientRect: () => ({ left: 30, top: 40, width: 600, height: 500 }),
  });
  gl.canvas = canvas;
  canvas.ownerDocument = Object.assign(new EventTarget(), canvas.ownerDocument);
  const pointer = (type, x, id = 1, options = {}) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
    pointerId: id, clientX: 30 + x, clientY: 290, button: 0, ...options,
  }));
  const initial = pageResourceBudget.snapshot().ownerCount;
  const picked = [], hovered = [], areas = [], areaModifiers = [], zooms = [];
  const source = { width: 512, height: 256 };
  const view = createGlobeView(canvas, {
    center: [0, 0], snapshot, brush, getSelectionShape, onZoom: zoom => zooms.push(zoom),
    onPick: (hit, mods) => picked.push([hit, mods]), onHover: (hit, pos) => hovered.push([hit, pos]),
    onSelectArea(ids, modifiers) {
      areas.push(ids);
      areaModifiers.push(modifiers);
    },
  });
  t.after(() => view.dispose());
  view.setTexture(source);
  flush();
  return { view, source, pointer, flush, tick, layer, marquee, lasso, picked, hovered, areas, areaModifiers, initial,
    volumes, uploads, colors, disposals, fills, canvas, win, zooms };
}

test("fractional pointer positions retain the same small parcel under integer wheel events", t => {
  const { pointer, flush, hovered, zooms } = viewHarness(t, { entries: [parcel("small", box(.217, 0, .02))] });
  pointer("pointermove", 300.9);
  flush();
  assert.equal(hovered.at(-1)[0]?.id, "small");
  for (let i = 0; i < 8; i++) pointer("wheel", 300, 1, { deltaY: -240, deltaMode: 0 });
  flush();
  assert.equal(zooms.at(-1), 24);
  pointer("pointermove", 300.9);
  flush();
  assert.equal(hovered.at(-1)[0]?.id, "small");
});

test("wheel ticks accumulate smoothly, reverse without inertia and stop when editing begins", t => {
  const { pointer, zooms, tick, flush, view, picked } = viewHarness(t, { entries: [parcel("center", box(0, 0, 3))] });
  const wheel = deltaY => pointer("wheel", 300, 1, { deltaY, deltaMode: 0 });
  wheel(-120);
  wheel(-120);
  const start = performance.now();
  tick(start + 32);
  const intermediate = zooms.at(-1);
  assert.ok(intermediate > 1 && intermediate < Math.exp(.48));
  tick(start + 48);
  assert.ok(zooms.at(-1) > intermediate);
  const high = zooms.at(-1);
  wheel(40);
  tick(start + 64);
  assert.ok(zooms.at(-1) < high);
  const stopped = zooms.at(-1);
  pointer("pointerdown", 300);
  flush();
  pointer("pointerup", 300);
  assert.equal(zooms.at(-1), stopped);
  assert.equal(picked.at(-1)[0].id, "center");
  for (let i = 0; i < 10; i++) wheel(-240);
  flush();
  assert.equal(zooms.at(-1), 24);
  wheel(120);
  view.reset();
  flush();
  assert.equal(zooms.at(-1), 1);
});

function brushHarness(t) {
  const calls = [];
  const brush = {
    tool: "paint",
    start(hit, { altKey }) { calls.push(["start", hit?.id, altKey]); return true; },
    move(hit) { calls.push(["move", hit?.id]); },
    end() { calls.push(["end"]); },
    cancel() { calls.push(["cancel"]); },
  };
  const entries = [parcel("west", box(-8, 0, 2)), parcel("center", box(0, 0, .35)),
    parcel("east", box(8, 0, 2)), parcel("last", box(16, 0, 2))];
  const h = viewHarness(t, { entries }, brush);
  const key = (key, type = "keydown", modifiers = {}) =>
    h.canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { key, ...modifiers }));
  return { ...h, calls, brush, key };
}

test("globe paint and erase trace fast strokes over narrow parcels, including the release point", t => {
  const { calls, brush, pointer, picked, areas, key, zooms, flush, view } = brushHarness(t);
  for (const tool of ["paint", "erase"]) {
    brush.tool = tool;
    pointer("pointerdown", 240);
    pointer("wheel", 240, 1, { deltaY: -120 });
    assert.equal(view.zoomBy(1.25), false);
    assert.equal(key("ArrowLeft"), false);
    assert.equal(key("z", "keydown", { ctrlKey: true }), false);
    flush();
    pointer("pointermove", 333);
    pointer("pointermove", 334);
    pointer("pointerup", 365);
    assert.deepEqual(calls.splice(0), [
      ["start", undefined, false], ["move", "west"], ["move", undefined], ["move", "center"],
      ["move", undefined], ["move", "east"], ["move", undefined], ["move", "last"], ["end"],
    ]);
    assert.equal(view.cancelStroke(), false);
  }
  assert.deepEqual(zooms, [1]);
  assert.deepEqual(picked, []);
  assert.deepEqual(areas, []);
});

test("globe brush follows coalesced positions while eyedropper and Alt sample only the current parcel", t => {
  const { calls, pointer, brush, picked } = brushHarness(t);
  pointer("pointerdown", 300);
  pointer("pointermove", 300, 1, {
    getCoalescedEvents: () => [{ clientX: 363, clientY: 290 }, { clientX: 330, clientY: 290 }],
  });
  pointer("pointerup", 300);
  assert.deepEqual(calls.splice(0), [
    ["start", "center", false], ["move", undefined], ["move", "east"],
    ["move", undefined], ["move", "center"], ["end"],
  ]);
  for (const tool of ["paint", "erase", "sample"]) {
    brush.tool = tool;
    const altKey = tool !== "sample";
    pointer("pointerdown", 267, 1, { altKey });
    pointer("pointerup", 333);
    assert.deepEqual(calls.splice(0), [["start", "west", altKey], ["move", "east"], ["end"]]);
  }
  assert.deepEqual(picked, []);
});

test("interrupted globe strokes never commit on a later pointerup or open a dossier", t => {
  const { view, pointer, calls, canvas, win, key, brush, picked } = brushHarness(t);
  for (const cancel of [
    () => assert.equal(key("Escape"), false), () => assert.equal(view.cancelStroke(), true),
    () => pointer("pointercancel", 300), () => pointer("lostpointercapture", 300),
    () => canvas.dispatchEvent(new Event("blur")), () => win.dispatchEvent(new Event("blur")),
    () => { brush.tool = "erase"; }, () => view.dispose(),
  ]) {
    pointer("pointerdown", 300);
    cancel();
    pointer("pointerup", 333);
    assert.deepEqual(calls.splice(0), [["start", "center", false], ["cancel"]]);
    assert.equal(view.cancelStroke(), false);
  }
  assert.deepEqual(picked, []);
});

test("space rotates without paint and a second touch replaces the stroke with a pinch", t => {
  const { pointer, flush, key, calls, picked, brush, zooms } = brushHarness(t);
  assert.equal(key(" "), false);
  pointer("pointerdown", 300);
  pointer("pointermove", 267);
  pointer("pointerup", 267);
  key(" ", "keyup");
  flush();
  assert.deepEqual(calls, []);
  pointer("pointerdown", 300);
  pointer("pointerup", 300);
  assert.deepEqual(calls.splice(0), [["start", "east", false], ["end"]]);
  const touch = { pointerType: "touch" };
  pointer("pointerdown", 300, 1, touch);
  pointer("pointermove", 301, 1, touch);
  pointer("pointerdown", 321, 2, touch);
  pointer("pointermove", 331, 2, touch);
  pointer("pointerup", 331, 2, touch);
  pointer("pointerup", 301, 1, touch);
  flush();
  assert.deepEqual(zooms, [1, 1.5]);
  assert.deepEqual(calls, [["start", "east", false], ["cancel"]]);
  assert.deepEqual(picked, []);
  brush.tool = "";
  pointer("pointerdown", 300);
  pointer("pointerup", 300);
  assert.equal(picked.length, 1);
});

test("globe gestures separate taps from rotation, marquee, pinch and cancellation, retaining view on rebake", async t => {
  const { view, source, pointer, flush, layer, marquee, picked, hovered, areas, initial } =
    viewHarness(t, { entries: [parcel("west", box(0, 0, 15))] });
  pointer("pointermove", 300);
  flush();
  assert.equal(hovered.at(-1)[0].id, "west");
  assert.deepEqual(hovered.at(-1)[1], { x: 300, y: 250 });
  assert.equal(layer.hidden, false);
  pointer("pointerleave", 300);
  assert.equal(layer.hidden, true);
  pointer("pointerdown", 300);
  pointer("pointermove", 302);
  pointer("pointerup", 301, 1, { shiftKey: true });
  assert.equal(picked[0][0].id, "west");
  assert.equal(picked[0][1].shiftKey, true);
  const modified = { pointerType: "mouse", ctrlKey: true };
  pointer("pointerdown", 300, 1, modified);
  pointer("pointerup", 301, 1, modified);
  assert.equal(picked[1][1].ctrlKey, true);
  for (const mods of [modified, { pointerType: "mouse", metaKey: true }]) {
    pointer("pointerdown", 350, 1, { ...mods, clientY: 355 });
    pointer("pointermove", 210, 1, { clientY: 240 });
    flush();
    assert.deepEqual(marquee.style, { top: "200px", left: "210px", width: "140px", height: "115px" });
    pointer("pointerup", 210, 1, { clientY: 240 });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(marquee.removed);
  }
  assert.deepEqual(areas, [["west"], ["west"]]);
  pointer("pointerdown", 290, 1, modified);
  pointer("pointermove", 340);
  pointer("pointercancel", 340);
  assert.equal(areas.length, 2);
  pointer("pointerdown", 300);
  pointer("pointermove", 180);
  pointer("pointerup", 300);
  for (const type of ["lostpointercapture", "pointercancel"]) {
    pointer("pointerdown", 300);
    pointer(type, 300);
    pointer("pointerup", 300);
  }
  pointer("pointerdown", 290);
  pointer("pointerdown", 310, 2);
  pointer("pointermove", 312, 2);
  pointer("pointerup", 312, 2);
  pointer("pointerup", 290);
  flush();
  assert.equal(picked.length, 2);
  view.setSelection(["west"]);
  assert.equal(layer.hidden, false);
  await view.refresh({ entries: [parcel("west", box(0, 0, 15)), parcel("east", box(29, 0, 8))] }, source);
  flush();
  assert.equal(layer.hidden, false);
  pointer("pointerdown", 300);
  pointer("pointerup", 300);
  assert.equal(picked[2][0].id, "east");
  view.setSelection([]);
  assert.equal(layer.hidden, true);
  view.dispose();
  pointer("pointerdown", 300);
  pointer("pointerup", 300);
  assert.equal(picked.length, 3);
  assert.equal(pageResourceBudget.snapshot().ownerCount, initial);
});

test("explicit lasso uses the traced path and Alt subtracts, while modified lasso and clicks still work", async t => {
  let shape = "lasso";
  const { pointer, flush, lasso, marquee, areas, areaModifiers, picked } = viewHarness(t,
    { entries: [parcel("left", box(-8, 0, 2)), parcel("right", box(8, 0, 2))] }, null, () => shape);
  const mouse = { pointerType: "mouse" };
  const draw = (type, x, y, options = {}) => pointer(type, x, 1, { ...mouse, clientY: 40 + y, ...options });
  const trace = [[250, 220], [350, 220], [350, 245], [295, 245], [295, 280], [250, 280]];
  for (const [index, modifiers] of [{ altKey: true }, { ctrlKey: true, shiftKey: true }].entries()) {
    if (index) shape = "";
    draw("pointerdown", ...trace[0], modifiers);
    draw("pointermove", ...trace[3], {
      getCoalescedEvents: () => trace.slice(1, 3).map(([x, y]) => ({ clientX: x + 30, clientY: y + 40 })),
    });
    draw("pointermove", ...trace[4]);
    flush();
    assert.equal(lasso.attributes.class, index ? "globe-lasso" : "globe-lasso is-subtract");
    assert.equal(lasso.child.attributes.d, "M250,220L350,220L350,245L295,245L295,280Z");
    draw("pointerup", ...trace[5]);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(lasso.removed);
  }
  shape = "rect";
  draw("pointerdown", 250, 220);
  draw("pointermove", 350, 280);
  flush();
  assert.equal(marquee.className, "globe-marquee");
  draw("pointerup", 350, 280);
  await new Promise(resolve => setTimeout(resolve, 0));
  draw("pointerdown", 267, 250);
  draw("pointerup", 269, 251);
  assert.deepEqual(areas.map(ids => ids.sort()), [["left"], ["left"], ["left", "right"]]);
  assert.deepEqual(areaModifiers, [{ subtract: true }, { subtract: false }, { subtract: false }]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0][0].id, "left");
});

test("cancel, blur, mode changes and a second touch discard globe shapes without leaking a tap", async t => {
  let shape = "rect";
  const { pointer, flush, canvas, win, view, marquee, areas, picked, zooms } = viewHarness(t,
    { entries: [parcel("center", box(0, 0, 4)), parcel("east", box(8, 0, 3))] }, null, () => shape);
  const draw = (type, x, y, id = 1, options = {}) => pointer(type, x, id, { clientY: 40 + y, ...options });
  for (const interrupt of [
    () => assert.equal(view.cancelArea(), true),
    () => canvas.dispatchEvent(new Event("blur")),
    () => win.dispatchEvent(new Event("blur")),
    () => draw("pointercancel", 340, 270),
    () => draw("lostpointercapture", 340, 270),
    () => view.setSelection(["center"]),
  ]) {
    draw("pointerdown", 275, 225);
    draw("pointermove", 340, 270);
    flush();
    interrupt();
    assert.ok(marquee.removed);
    draw("pointerup", 340, 270);
    assert.equal(view.cancelArea(), false);
  }

  draw("pointerdown", 275, 225);
  draw("pointerup", 340, 270);
  assert.equal(view.cancelArea(), true);
  assert.equal(view.cancelArea(), false);

  const touch = { pointerType: "touch" };
  draw("pointerdown", 275, 225, 1, touch);
  draw("pointermove", 290, 225, 1, touch);
  draw("pointerdown", 310, 225, 2, touch);
  draw("pointermove", 320, 225, 2, touch);
  draw("pointerup", 320, 225, 2, touch);
  draw("pointerup", 290, 225, 1, touch);
  assert.deepEqual(zooms, [1, 1.5]);

  const key = (name, type) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { key: name }));
  view.reset();
  flush();
  assert.equal(key(" ", "keydown"), false);
  draw("pointerdown", 300, 250);
  draw("pointermove", 267, 250);
  draw("pointerup", 267, 250);
  key(" ", "keyup");
  flush();
  assert.deepEqual(picked, []);
  draw("pointerdown", 300, 250);
  draw("pointerup", 300, 250);
  assert.equal(picked[0][0].id, "east");

  shape = null;
  const modified = { pointerType: "mouse", ctrlKey: true };
  draw("pointerdown", 300, 250, 1, modified);
  draw("pointermove", 267, 250, 1, modified);
  draw("pointerup", 267, 250, 1, modified);
  flush();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(areas, []);
});

test("transfer preview only fills changing land, clips local water, and restores the full selection on cancel", t => {
  const entries = [
    parcel("west", box(-10, 0, 5)), parcel("east", box(10, 0, 5)), parcel("other", box(30, 0, 5)),
    parcel("lake", box(-10, 0, 1)), parcel("far sea", box(30, 0, 3)),
  ];
  const { view, source, layer, fills, uploads } = viewHarness(t, { entries, landCount: 3 });
  const ids = ["west", "east"];
  view.setSelection(ids);
  const full = structuredClone(fills);
  assert.ok(full[0].points.some(([x]) => x > 300));
  view.setSelection(ids, { color: "#ce4532", featureIds: ["west", "other"] });
  assert.equal(fills.length, 2);
  assert.equal(fills[0].color, "#ce4532");
  assert.equal(fills[1].op, "destination-out");
  assert.ok(fills.every(fill => fill.points.length && fill.points.every(([x]) => x < 300)));
  view.setSelection(ids, { color: "#987654", featureIds: ["west"] });
  assert.equal(fills[0].color, "#987654");
  const preview = { color: "#987654", featureIds: ["west"] };
  view.setSelection(ids, { ...preview, focus: { kind: "unchanged", featureIds: ["east"] } });
  assert.equal(fills.length, 1);
  assert.equal(fills[0].color, "rgba(63,203,255,.38)");
  assert.ok(fills[0].points.every(([x]) => x > 300));
  view.setSelection(ids, { ...preview, focus: { kind: "change", featureIds: ["west"] } });
  assert.equal(fills[0].color, "#987654");
  assert.ok(fills[0].points.every(([x]) => x < 300));
  view.setSelection(ids, preview);
  assert.equal(fills[0].color, "#987654");
  view.setSelection(ids, { color: "#987654", featureIds: [] });
  assert.equal(layer.hidden, true);
  view.setSelection(ids);
  assert.equal(layer.hidden, false);
  assert.deepEqual(fills, full);
  assert.deepEqual(uploads, [source]);
});

function installSurface(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");
  const noop = () => {};
  class Surface {
    constructor(width, height) { Object.assign(this, { width, height }); }
    getContext() { return new Proxy({}, { get: (obj, key) => obj[key] ?? noop }); }
  }
  Object.defineProperty(globalThis, "OffscreenCanvas", { configurable: true, value: Surface });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "OffscreenCanvas", original);
    else delete globalThis.OffscreenCanvas;
  });
}

test("a zoomed edit uploads detail before swapping the base and rejects a superseded refresh", async t => {
  installSurface(t);
  const scene = { entries: [parcel("a", box(0, 0, 6))] };
  const { view, flush, uploads, source } = viewHarness(t, scene);
  view.zoomBy(2);
  flush();
  // Wait for the first camera refinement before simulating a paint commit.
  const deadline = performance.now() + 3000;
  while (uploads.length < 2 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(uploads.length, 2);
  const controller = new AbortController();
  const stale = view.refresh(scene, source, controller.signal);
  controller.abort();
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal(uploads.length, 2);
  const next = { ...source };
  await view.refresh(scene, next, new AbortController().signal);
  assert.equal(uploads.length, 4);
  assert.equal(uploads.at(-1), next);
  flush();
});

test("large transfers reuse masks across colors and rotation and drop superseded subset bakes", async t => {
  installSurface(t);
  const entries = Array.from({ length: 80 }, (_, i) => parcel(String(i), box(i - 40, 0, .5)));
  const ids = entries.map(e => e.id);
  const { view, source, layer, flush, pointer, colors, disposals, uploads, volumes, initial } = viewHarness(t, { entries });
  const readyOwners = pageResourceBudget.snapshot().ownerCount;
  async function settle() {
    if (pageResourceBudget.snapshot().ownerCount > readyOwners) {
      await new Promise(resolve => {
        const unsubscribe = pageResourceBudget.subscribe(() => {
          if (pageResourceBudget.snapshot().ownerCount !== readyOwners) return;
          unsubscribe();
          resolve();
        });
      });
    }
    flush();
  }
  view.setSelection(ids);
  await settle();
  assert.equal(uploads.length, 2);
  const selectedBytes = pageResourceBudget.snapshot().categories.gpuTextures;
  view.setSelection(ids, { color: "#00ff00", featureIds: ids });
  flush();
  assert.deepEqual(colors.at(-1), [0, 1, 0, 1]);
  view.setSelection(ids, { color: "#ff00ff", featureIds: [...ids].reverse() });
  pointer("pointerdown", 300);
  pointer("pointermove", 270);
  pointer("pointerup", 270);
  flush();
  assert.deepEqual(colors.at(-1), [1, 0, 1, 1]);
  assert.equal(uploads.length, 2);
  view.setSelection(ids, { color: "#cc8822", featureIds: ids.slice(0, 70) });
  view.setSelection(ids, { color: "#0000ff", featureIds: ids.slice(10) });
  await settle();
  assert.deepEqual(colors.at(-1), [0, 0, 1, 1]);
  assert.equal(uploads.length, 3);
  assert.ok(pageResourceBudget.snapshot().categories.gpuTextures > selectedBytes);
  view.setSelection(ids);
  flush();
  assert.deepEqual(colors.at(-1), [0, 0, 0, 0]);
  assert.equal(pageResourceBudget.snapshot().categories.gpuTextures, selectedBytes);
  view.setSelection(ids, { color: "#cc8822", featureIds: ids.slice(0, 70) });
  view.setSelection([]);
  await settle();
  assert.equal(uploads.length, 3);
  assert.equal(disposals.length, 2);
  // A single coastal parcel stays vector-selectable even if clipping its
  // preview needs an expensive, island-filled water mask.
  const holes = Array.from({ length: 140 }, (_, i) => box(i / 10 - 7, 0, .02).reverse());
  await view.refresh({ entries: [parcel("island", box(0, 0, 2)), parcel("sea", box(0, 0, 8), ...holes)], landCount: 1 }, source);
  view.setSelection(["island"]);
  flush();
  assert.equal(layer.hidden, false);
  view.setSelection(["island"], { color: "#ffffff", featureIds: ["island"] });
  await settle();
  assert.equal(layer.hidden, true);
  assert.deepEqual(colors.at(-1), [1, 1, 1, 1]);
  view.setSelection(["island"]);
  assert.equal(layer.hidden, false);
  view.dispose();
  assert.equal(disposals.length, uploads.length + volumes.length);
  assert.equal(pageResourceBudget.snapshot().ownerCount, initial);
});
