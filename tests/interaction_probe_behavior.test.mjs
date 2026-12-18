import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs, distribution, aggregateRoutes, aggregateScenario, buildMarkdownTable, firstFeedbackFrame, measureEndHeap } from "../tools/perf/interaction_probe.mjs";
import { invalidReasons, wheelInCssPixels } from "../tools/perf/interaction_routes.mjs";
import { installInteractionSampler } from "../tools/perf/interaction_sampler.mjs";

test("full interaction runs accept warmups and reject missing or fractional counts", () => {
  assert.equal(parseArgs([]).suite, "basic");
  const options = parseArgs(["--suite", "full", "--warmups", "1", "--runs", "5"]);
  assert.equal(options.clicks, 30);
  assert.equal(options.warmups, 1);
  assert.throws(() => parseArgs(["--clicks", "0"]));
  assert.throws(() => parseArgs(["--runs", "1.2"]));
  assert.throws(() => parseArgs(["--suite", "other"]));
});

test("pool individual intervals and keep missing, invalid and warmup observations out of the distributions", () => {
  const empty = distribution([null, undefined, NaN]);
  assert.equal(empty.count, 0);
  assert.equal(empty.p95, null);
  assert.equal(empty.over50Rate, null);
  const sample = { route: "pan", invalid: [], unchangedView: 1, frameGapsMs: [12, 16, 33],
    ledgers: [{ totalFrames: 4, presentedFrames: 3, frameModes: { "previous-pixels": 1 } }] };
  const { pan } = aggregateRoutes([sample, { ...sample, frameGapsMs: [50, 70] },
    { ...sample, invalid: ["stationary-pan"], frameGapsMs: [999] }]);
  assert.deepEqual(pan.frameGapsMs, { count: 5, p50: 33, p95: 70, p99: 70, over33Rate: 0.4, over50Rate: 0.2 });
  assert.equal(pan.invalid, 1);
  assert.equal(pan.previousPixels, 2);
  assert.equal(pan.unpresentedFrames, 2);
  const run = { samples: [sample], drag: {}, tail: {}, zoomSettledMs: [] };
  const result = aggregateScenario([run, { ...run, warmup: true }, { ...run, pageErrors: ["failed"] }]);
  assert.equal(result.routes.pan.valid, 1);
  assert.equal(result.drag.longestFrameMs, null);
});

test("a fast sample must still change the intended view, highlight or edit exactly once", () => {
  const base = { scenarioId: "a", start: 10, end: 20, firstFeedbackMs: 10, frameGapsMs: [18],
    historyDelta: 0, missing: [], camera: { x: 0, y: 0 }, startCamera: { x: 0, y: 0 } };
  assert.deepEqual(invalidReasons({ ...base, kind: "pan" }, "a"), ["stationary-pan"]);
  assert.deepEqual(invalidReasons({ ...base, kind: "click", selectedId: "a", expectedId: "b", country: "FR",
    hitMs: 2, sidebarMs: 32 }, "a"), ["unexpected-hit"]);
  assert.deepEqual(invalidReasons({ ...base, kind: "brush", editedIds: ["a"], dirty: true, historyDelta: 2 }, "a"),
    ["unexpected-history"]);
  assert.deepEqual(invalidReasons({ ...base, kind: "lasso", ids: ["a", "a"], knownIds: true,
    releaseToSelectionMs: 1 }, "a"), ["invalid-selection"]);
  assert.deepEqual(invalidReasons({ ...base, kind: "hover", hoveredId: "a", expectedBackend: "raster",
    backend: "vector", firstFeedbackMs: null }, "b"), ["wrong-scenario", "backend-mismatch", "missing-feedback"]);
});

async function samplerFixture(t, resourceSnapshot) {
  const callbacks = new Map();
  const nodes = new Map();
  const state = { activeScenarioId: "a", zoomTransform: { k: 1, x: 0, y: 0 },
    selectedInspectorCountryCode: "FR", renderPerfMetrics: {}, landIndex: new Map() };
  let clock = 0;
  let frame;
  const globals = {
    __interactionSampler: null,
    __scenarioForgeTestApi: {
      internals: async () => ({ state, resourceSnapshot, rasterTrial: { readPoliticalRenderPolicy: () => ({ effectiveMode: "vector" }) } }),
      politicalBackend: () => "vector", history: () => ({ undo: 0 }), isDirty: () => false,
      editedFeatureColors: () => ({ ...state.visualOverrides }),
    },
    document: { querySelector: key => nodes.get(key) },
    requestAnimationFrame: callback => { frame = callback; return 1; },
    cancelAnimationFrame: () => { frame = null; },
    addEventListener: (type, callback) => callbacks.set(type, callback),
    removeEventListener: type => callbacks.delete(type),
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; });
  }
  t.mock.method(performance, "now", () => clock);
  await installInteractionSampler();
  return { probe: globalThis.__interactionSampler, state, nodes, callbacks,
    event(type, timeStamp) { callbacks.get(type)({ type, timeStamp }); },
    tick(time) { clock = time; frame(); } };
}

test("sample camera movement separately from new pixels, without including idle frames or stale metrics", async t => {
  const { probe, state, nodes, event, tick, callbacks } = await samplerFixture(t);
  let view = "initial";
  nodes.set("g.viewport-layer", { getAttribute: () => view });
  state.renderPerfMetrics.gestureFrameLedger = { totalFrames: 90 };
  probe.begin("pan");
  tick(5);
  event("pointerdown", 10);
  state.zoomTransform.x = 10;
  tick(20);
  assert.equal(probe.feedback, false);
  view = "translated";
  tick(36);
  tick(70);
  event("pointerup", 71);
  tick(170);
  const result = probe.finish();
  assert.equal(result.firstFeedbackMs, 26);
  assert.equal(result.unchangedView, 1);
  assert.deepEqual(result.frameGapsMs, [16, 34]);
  assert.deepEqual(result.ledgers, []);
  assert.equal(result.settledMs, 99);
  assert.equal(callbacks.size, 0);
});

test("separate hit, changed nonempty highlight and inspector readiness", async t => {
  const { probe, state, nodes, event, tick } = await samplerFixture(t);
  let d = "old";
  nodes.set("path.inspector-highlight", { getAttribute: () => d });
  probe.begin("click");
  event("click", 10);
  state.devSelectedHit = { id: "b", targetType: "land" };
  state.selectedInspectorCountryCode = "DE";
  state.renderPerfMetrics.interactionHitResolvedPath = { eventType: "click", recordedAt: 14 };
  tick(15);
  d = "";
  tick(20);
  d = "new";
  tick(30);
  assert.equal(probe.feedback, false);
  nodes.set("#countryNameOverride", { dataset: { code: "DE" } });
  tick(60);
  const sample = probe.finish();
  assert.equal(sample.hitMs, 4);
  assert.equal(sample.firstFeedbackMs, 20);
  assert.equal(sample.sidebarMs, 50);
  assert.deepEqual(invalidReasons({ ...sample, expectedId: "b" }, "a"), []);
});

test("click hit time uses the event clock and rejects implausible samples", async t => {
  const { probe, state, event, tick } = await samplerFixture(t);
  function measure(entry) {
    probe.begin("click");
    event("click", 10);
    state.renderPerfMetrics.interactionHitResolvedPath = { eventType: "click", ...entry };
    tick(20);
    return probe.finish().hitMs;
  }
  assert.equal(measure({ recordedAt: performance.timeOrigin + 16 }), 6);
  assert.equal(measure({ recordedAt: performance.timeOrigin + 16, resolvedAtMs: 14 }), 4);
  assert.equal(measure({ recordedAt: performance.timeOrigin + 15000 }), null);
});

test("brush feedback requires a fresh brush draw with visible features", async t => {
  const { probe, state, event, tick } = await samplerFixture(t);
  const metrics = state.renderPerfMetrics;
  const pixel = { inputLabel: "brush-fill-feature-color", renderedCount: 1 };
  metrics.fillPatchInputToFirstPixelMs = pixel;
  probe.begin("brush");
  event("pointerdown", 10);
  state.visualOverrides = { a: "#ffee00" };
  state.waterRegionOverrides = { lake: "#ffee00" };
  metrics.politicalPatchOverlayPaint = { ...pixel, renderedCount: 0 };
  tick(20);
  metrics.politicalPatchOverlayPaint = { ...pixel, inputLabel: "click" };
  tick(30);
  assert.equal(probe.feedback, false);
  metrics.politicalPatchOverlayPaint = { ...pixel };
  tick(40);
  event("pointerup", 45);
  const sample = probe.finish();
  assert.equal(sample.firstFeedbackMs, 30);
  assert.equal(sample.feedbackSource, "politicalPatchOverlayPaint");
  assert.deepEqual(sample.editedIds, ["a"]);
  assert.deepEqual(sample.editedWaterIds, ["lake"]);
});

test("the interaction probe accepts fractional display scaling with a CSS viewport", () => {
  const defaults = parseArgs([]);
  assert.deepEqual(defaults.viewport, [1600, 900]);
  assert.equal(defaults.deviceScaleFactor, 1);
  const scaled = parseArgs(["--viewport", "1536x864", "--device-scale-factor", "1.25"]);
  assert.deepEqual(scaled.viewport, [1536, 864]);
  assert.equal(scaled.deviceScaleFactor, 1.25);
  for (const input of ["1", "0x900", "1x2x3", "1600.5x900"]) {
    assert.throws(() => parseArgs(["--viewport", input]), /viewport/);
  }
  for (const input of ["0", "Infinity", "-1", "NaN"]) {
    assert.throws(() => parseArgs(["--device-scale-factor", input]), /device-scale-factor/);
  }
});

test("the probe takes resource readings outside the camera animation loop", async t => {
  let calls = 0;
  const { probe, state, event, tick } = await samplerFixture(t, () => ({ estimatedBytes: ++calls * 500 }));
  state.dpr = 1.25;
  assert.equal(probe.resources().estimatedBytes, 500);
  probe.begin("pan");
  event("pointerdown", 5);
  tick(15);
  tick(35);
  event("pointerup", 41);
  assert.equal(calls, 1);
  const { resources } = probe.finish();
  assert.equal(resources.renderDpr, 1.25);
  assert.equal(resources.estimatedBytes, 1000);
  assert.equal(calls, 2);
});

test("memory summaries keep reported estimates separate from heap and ignore invalid runs", () => {
  const mib = 1024 * 1024;
  const sample = { route: "pan", invalid: [], ledgers: [], unchangedView: 0, resources: {
    estimatedBytes: 20 * mib, peakEstimatedBytes: 35 * mib, categories: { bitmaps: 12 * mib },
    reportedJsHeapBytes: 64 * mib,
  } };
  const run = { initialResources: { estimatedBytes: 18 * mib }, endHeap: { after: { usedSize: 29 * mib } },
    samples: [sample], drag: {}, tail: {}, zoomSettledMs: [] };
  const other = { ...run, initialResources: { estimatedBytes: 999 * mib } };
  const values = aggregateScenario([run, { ...other, warmup: true }, { ...other, invalid: [{}] }]);
  assert.deepEqual(values.resources, {
    initialEstimatedBytes: 18 * mib, peakEstimatedBytes: 35 * mib, finalEstimatedBytes: 20 * mib,
    finalBitmapBytes: 12 * mib, finalGpuTextureBytes: null, finalReportedJsHeapBytes: 64 * mib,
    afterGcJsHeapBytes: 29 * mib,
  });
  assert.ok(buildMarkdownTable({ scenarios: { demo: values } }).includes("| demo | 18.0 | 35.0 | 20.0 | 12.0 | — | 64.0 | 29.0 |"));
});

test("feedback diagnostics clip overlapping frames and exclude work after first feedback", () => {
  const sample = { start: 100, firstFeedbackMs: 140, route: "pan", invalid: [], dispatchDelayMs: 20 };
  const frames = [{ start: 0, duration: 170, top: "first" }, { start: 180, duration: 500, top: "second" }];
  sample.firstFeedbackFrame = firstFeedbackFrame(frames, sample);
  assert.deepEqual(sample.firstFeedbackFrame, { ...frames[0], overlapMs: 70 });
  assert.equal(firstFeedbackFrame(frames, { start: 700, firstFeedbackMs: 130 }), null);
  const run = { scenarioId: "demo", run: 1, samples: [sample] };
  const report = buildMarkdownTable({ scenarios: {}, runs: [run, { ...run, warmup: true, run: 2 }] });
  assert.ok(report.includes("| demo | 1 | pan | 140 ms | 20 ms | 70 ms | first |"));
  assert.equal(report.includes("| demo | 2 |"), false);
});

test("end-of-run collection measures a separate page heap and detaches even on failure", async () => {
  const calls = [];
  const session = { send: async name => { calls.push(name); return { usedSize: calls.length }; },
    detach: async () => { calls.push("detach"); } };
  const page = { context: () => ({ newCDPSession: async () => session }), requestGC: async () => { calls.push("gc"); } };
  assert.deepEqual(await measureEndHeap(page), { before: { usedSize: 1 }, after: { usedSize: 3 } });
  assert.deepEqual(calls, ["Runtime.getHeapUsage", "gc", "Runtime.getHeapUsage", "detach"]);
  page.requestGC = async () => { throw new Error("unsupported"); };
  assert.equal(await measureEndHeap(page), null);
  assert.equal(calls.at(-1), "detach");
});

test("wheel steps, reversals and continuous zoom use the same CSS deltas on scaled Chromium displays", async () => {
  for (const scale of [1, 1.25, 1.5, 2]) {
    const received = [];
    const page = { mouse: { async wheel(dx, dy) {
      assert.equal(dx, 0);
      received.push(dy / scale);
    } } };
    for (const delta of [-400, 400, -24]) await wheelInCssPixels(page, delta, scale);
    assert.deepEqual(received, [-400, 400, -24]);
  }
});
