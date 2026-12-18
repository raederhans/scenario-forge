import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installInteractionSampler } from "./interaction_sampler.mjs";
import { exerciseRoutes, waitUntilSettled, invalidReasons, wheelInCssPixels } from "./interaction_routes.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

export function parseArgs(argv) {
  if (argv.includes("--help")) return { help: true };
  const options = {
    baseUrl: process.env.MAPCREATOR_BASE_URL || `http://127.0.0.1:${process.env.MAPCREATOR_DEV_PORT || 8810}`,
    scenarios: ["blank_base", "modern_world", "hoi4_1936", "hoi4_1939", "tno_1962"],
    runs: 1,
    warmups: 0,
    suite: "basic",
    clicks: 30,
    tailMs: 30000,
    urlQuery: "",
    gpu: true,
    viewport: [1600, 900],
    deviceScaleFactor: 1,
    out: `.runtime/reports/generated/perf-interaction/interaction-${new Date().toISOString().replaceAll(":", "")}.json`,
  };
  const parameters = {
    "--base-url": ["baseUrl", String],
    "--viewport": ["viewport", value => /^\d+x\d+$/.test(value) ? value.split("x").map(Number) : []],
    "--device-scale-factor": ["deviceScaleFactor", Number],
    "--scenarios": ["scenarios", (value) => value.split(",")],
    "--suite": ["suite", String],
    "--clicks": ["clicks", Number],
    "--warmups": ["warmups", Number],
    "--runs": ["runs", Number],
    "--tail-ms": ["tailMs", Number],
    "--url-query": ["urlQuery", String],
    "--gpu": ["gpu", (value) => value === "true"],
    "--out": ["out", String],
  };
  for (let i = 0; i < argv.length; i += 2) {
    const parameter = parameters[argv[i]];
    if (!parameter) throw new Error(`未知参数：${argv[i]}`);
    options[parameter[0]] = parameter[1](argv[i + 1]);
  }
  if (options.viewport.length !== 2 || options.viewport.some(value => !Number.isSafeInteger(value) || value <= 0)) {
    throw new Error("Invalid --viewport");
  }
  if (!Number.isFinite(options.deviceScaleFactor) || options.deviceScaleFactor <= 0) {
    throw new Error("Invalid --device-scale-factor");
  }
  if (!["basic", "full"].includes(options.suite)) throw new Error("Invalid --suite");
  for (const key of ["runs", "warmups", "clicks", "tailMs"]) {
    if (!Number.isInteger(options[key]) || options[key] < (["runs", "clicks"].includes(key) ? 1 : 0)) {
      throw new Error("Invalid " + key);
    }
  }
  return options;
}

export function summarizeLoafWindow(entries, start, end) {
  const frames = entries.filter((entry) => entry.start >= start && entry.start < end);
  return {
    count: frames.length,
    totalMs: frames.reduce((total, entry) => total + entry.duration, 0),
    maxMs: frames.reduce((max, entry) => Math.max(max, entry.duration), 0),
    over200Count: frames.filter((entry) => entry.duration > 200).length,
    top: [...frames].sort((a, b) => b.duration - a.duration).slice(0, 5)
      .map((entry) => [entry.start - start, entry.duration, entry.top]),
  };
}

// A long frame can start before the input entered the event queue. Only
// count the overlap with the wait for first feedback. Its top script is a
// diagnostic lead, not necessarily the cause of the entire delay.
export function firstFeedbackFrame(entries, { start, firstFeedbackMs }) {
  if (!Number.isFinite(start) || !(firstFeedbackMs > 0)) return null;
  let frame = null;
  for (const entry of entries) {
    const overlapMs = Math.min(start + firstFeedbackMs, entry.start + entry.duration)
      - Math.max(start, entry.start);
    if (overlapMs > (frame?.overlapMs ?? 0)) frame = { ...entry, overlapMs };
  }
  return frame;
}

function median(values) {
  const sorted = values.filter((value) => value != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const count = sorted.length;
  const quantile = fraction => sorted[Math.ceil(count * fraction) - 1] ?? null;
  const rate = limit => count ? sorted.filter(value => value > limit).length / count : null;
  return { count, p50: quantile(0.50), p95: quantile(0.95), p99: quantile(0.99),
    over33Rate: rate(33), over50Rate: rate(50) };
}

export function aggregateRoutes(samples) {
  const results = {};
  for (const route of new Set(samples.map(sample => sample.route))) {
    const all = samples.filter(sample => sample.route === route);
    const valid = all.filter(sample => !sample.invalid.length);
    const stats = { valid: valid.length, invalid: all.length - valid.length };
    for (const key of ["firstFeedbackMs", "hitMs", "sidebarMs", "settledMs", "releaseToSelectionMs",
      "selectionQueryMs", "frameGapsMs", "presentationGapsMs", "wheelFeedbackMs"]) {
      stats[key] = distribution(valid.flatMap(sample => sample[key]));
    }
    const ledgers = valid.flatMap(sample => sample.ledgers);
    stats.unpresentedFrames = ledgers.length
      ? ledgers.reduce((sum, entry) => sum + entry.totalFrames - entry.presentedFrames, 0) : null;
    stats.previousPixels = ledgers.length
      ? ledgers.reduce((sum, entry) => sum + (entry.frameModes["previous-pixels"] || 0), 0) : null;
    stats.cameraChangesWithoutViewUpdate = valid.reduce((sum, sample) => sum + sample.unchangedView, 0);
    results[route] = stats;
  }
  return results;
}

export function aggregateScenario(runs) {
  runs = runs.filter(run => !run.error && !run.pageErrors?.length && !run.warmup);
  const aggregate = {};
  for (const key of ["firstFrameMs", "viewableMs", "editableMs", "settledMs", "panSettledMs"]) {
    aggregate[key] = median(runs.map((run) => run[key]));
  }
  aggregate.tail = {};
  for (const key of ["count", "totalMs", "maxMs", "over200Count"]) {
    aggregate.tail[key] = median(runs.map((run) => run.tail[key]));
  }
  aggregate.drag = {};
  for (const key of ["longestFrameMs", "longFrameCount", "wallMs"]) {
    aggregate.drag[key] = median(runs.map((run) => run.drag[key]));
  }
  aggregate.politicalBackend = [...new Set(runs.map((run) => run.politicalBackend).filter(Boolean))].join("/") || null;
  aggregate.zoomSettledMs = [0, 1, 2].map((step) => median(runs.map((run) => run.zoomSettledMs[step])));
  aggregate.routes = aggregateRoutes(runs.flatMap(run => run.samples || []));
  const measured = runs.filter(run => !run.invalid?.length && run.samples?.at(-1)?.resources);
  const final = measured.map(run => run.samples.at(-1).resources);
  if (final.length) {
    aggregate.resources = {
      initialEstimatedBytes: median(measured.map(run => run.initialResources?.estimatedBytes)),
      peakEstimatedBytes: median(final.map(sample => sample.peakEstimatedBytes)),
      finalEstimatedBytes: median(final.map(sample => sample.estimatedBytes)),
      finalBitmapBytes: median(final.map(sample => sample.categories?.bitmaps)),
      finalGpuTextureBytes: median(final.map(sample => sample.categories?.gpuTextures)),
      finalReportedJsHeapBytes: median(final.map(sample => sample.reportedJsHeapBytes)),
      afterGcJsHeapBytes: median(measured.map(run => run.endHeap?.after?.usedSize)),
    };
  }
  return aggregate;
}

export function buildMarkdownTable(report) {
  const time = (ms, frame = false) => ms == null ? "—"
    : frame && ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
  const lines = [
    "| 剧本 | 真实首帧 | API 可见 | settled | 尾巴（个数/合计 ms） | 拖拽最长 LoAF | 平移 settled | 缩放 settled |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const [id, value] of Object.entries(report.scenarios)) {
    const backend = value.politicalBackend ? `（${value.politicalBackend}）` : "";
    lines.push(`| ${id}${backend} | ${time(value.firstFrameMs)} | ${time(value.viewableMs)} | ${time(value.settledMs)} | ${value.tail.count ?? "—"}/${value.tail.totalMs == null ? "—" : Math.round(value.tail.totalMs)} | ${time(value.drag.longestFrameMs, true)} | ${time(value.panSettledMs)} | ${value.zoomSettledMs.map((ms) => time(ms)).join(" / ")} |`);
  }
  lines.push("", "| 剧本 | 操作 | 有效 / 无效 | 首反馈 P95 | 帧间隔 P95 | 松手后稳定 P95 |",
    "| --- | --- | --- | --- | --- | --- |");
  for (const [id, value] of Object.entries(report.scenarios)) {
    for (const [route, stats] of Object.entries(value.routes || {})) {
      lines.push(`| ${id} | ${route} | ${stats.valid} / ${stats.invalid} | ${time(stats.firstFeedbackMs.p95, true)} | ${time(stats.frameGapsMs.p95, true)} | ${time(stats.settledMs.p95, true)} |`);
    }
  }
  const measured = Object.entries(report.scenarios).filter(([, value]) => value.resources);
  if (measured.length) {
    const mib = bytes => bytes == null ? "—" : (bytes / 1048576).toFixed(1);
    lines.push("", "资源用量（MiB，各轮中位数）。峰值含启动阶段。位图和纹理为应用估算，JS 堆为浏览器单独报告的近似值。各列不可相加。",
      "所有操作结束后单独请求垃圾回收，再读取主页面 V8 堆。此值不包含独立工作线程或显存。",
      "", "| 剧本 | 操作前估算 | 累计峰值估算 | 结束估算 | 结束位图 | 结束 GPU 纹理 | 结束 JS 堆 | 回收后主页面堆 |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const [id, { resources: r }] of measured) {
      const row = [r.initialEstimatedBytes, r.peakEstimatedBytes, r.finalEstimatedBytes,
        r.finalBitmapBytes, r.finalGpuTextureBytes, r.finalReportedJsHeapBytes, r.afterGcJsHeapBytes];
      lines.push(`| ${id} | ${row.map(mib).join(" | ")} |`);
    }
  }
  const slow = (report.runs || []).filter(run => !run.warmup && !run.error && !run.pageErrors?.length)
    .flatMap(run => run.samples.filter(sample => !sample.invalid.length && sample.firstFeedbackMs >= 100)
      .map(sample => ({ id: run.scenarioId, run: run.run, sample })))
    .sort((a, b) => b.sample.firstFeedbackMs - a.sample.firstFeedbackMs).slice(0, 10);
  if (slow.length) {
    lines.push("", "首反馈耗时最长的操作（至少 100 ms）。重叠长帧中的脚本仅用于定位。",
      "", "| 剧本 | 轮次 | 操作 | 首反馈 | 分派等待 | 最长重叠 | 帧内最耗时脚本 |",
      "| --- | --- | --- | --- | --- | --- | --- |");
    for (const { id, run, sample: s } of slow) {
      const frame = s.firstFeedbackFrame;
      lines.push(`| ${id} | ${run} | ${s.route} | ${time(s.firstFeedbackMs, true)} | ${time(s.dispatchDelayMs, true)} | ${time(frame?.overlapMs, true)} | ${frame?.top || "—"} |`);
    }
  }
  return lines.join("\n");
}

function installProbe() {
  const probe = globalThis.__interactionProbe = {
    loafs: [], firstFramePainted: null, viewable: null, editable: null, settled: null,
  };
  probe.loafSupported = PerformanceObserver.supportedEntryTypes.includes("long-animation-frame");
  if (probe.loafSupported) new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const scripts = [...entry.scripts].sort((a, b) => b.duration - a.duration);
      const top = scripts[0];
      probe.loafs.push({
        start: entry.startTime,
        duration: entry.duration,
        blocking: entry.blockingDuration || 0,
        script: scripts.reduce((total, script) => total + script.duration, 0),
        top: top ? `${top.sourceFunctionName}@${top.sourceURL.split("/").pop()}:${top.duration}` : "",
      });
    }
  }).observe({ type: "long-animation-frame", buffered: true });
  function poll() {
    const status = globalThis.__scenarioForgeTestApi?.status();
    for (const key of ["firstFramePainted", "viewable", "editable", "settled"]) {
      if (status?.[key] && probe[key] === null) probe[key] = Math.round(performance.now());
    }
    if (probe.settled === null) setTimeout(poll, 50);
  }
  setTimeout(poll, 50);
}

// This runs only at the end of a disposable Chromium context, once all
// gesture timings and resource samples have been captured.
export async function measureEndHeap(page) {
  let session;
  try {
    session = await page.context().newCDPSession(page);
    const before = await session.send("Runtime.getHeapUsage");
    await page.requestGC();
    const after = await session.send("Runtime.getHeapUsage");
    return { before, after };
  } catch {
    return null;
  } finally {
    await session?.detach().catch(() => {});
  }
}

// Comparison-only workload. Read through the test API, edit with real Chromium inputs.
async function measureCountryPaint(page, scenarioId) {
  const events = [];
  const snapshot = async phase => {
    const sample = await page.evaluate(async phase => {
      const api = globalThis.__scenarioForgeTestApi;
      const { state, renderer } = await api.internals();
      const { scene } = renderer.getPoliticalIdRasterDiagnostics();
      const { gpuTextureBytes, textureUploads, frames, privateTextureBytes, failure, maxUploadTaskMs, textureScale } = scene;
      const { estimatedBytes, peakEstimatedBytes, categories, renderDpr } = globalThis.__interactionSampler.resources();
      const entry = state.historyPast.at(-1);
      const colors = api.editedFeatureColors();
      const values = Object.values(colors);
      const { interactionActionDuration, fillPatchInputToFirstPixelMs, politicalPatchOverlayDeferred } = state.renderPerfMetrics;
      return {
        phase, scenarioId: state.activeScenarioId, backend: api.politicalBackend(), renderDpr,
        count: values.length, first: values[0], last: values.at(-1), dirty: state.dirtyRevision,
        revision: state.colorRevision, history: api.history(), kind: entry?.kind,
        before: Object.keys(entry?.before.visualOverrides || {}).length, after: Object.keys(entry?.after.visualOverrides || {}).length,
        estimatedBytes, peakEstimatedBytes, categories, gpuTextureBytes, textureUploads, frames, privateTextureBytes,
        failure, maxUploadTaskMs, textureScale, action: interactionActionDuration?.durationMs,
        preview: fillPatchInputToFirstPixelMs?.durationMs, deferred: politicalPatchOverlayDeferred?.reason,
      };
    }, phase);
    console.log("PAINT_STATE", JSON.stringify(sample));
    return sample;
  };
  const step = async (label, input) => {
    await page.evaluate(() => {
      const p = globalThis.__interactionProbe;
      p.paintStart = null;
      p.paintIndex = p.loafs.length;
      globalThis.addEventListener("pointerdown", event => { p.paintStart = event.timeStamp; }, { capture: true, once: true });
    });
    await input();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await waitUntilSettled(page, scenarioId);
    const stats = await page.evaluate(() => {
      const { paintStart, paintIndex, loafs } = globalThis.__interactionProbe;
      const at = performance.now();
      const frames = loafs.slice(paintIndex).filter(f => f.start + f.duration > paintStart).sort((a,b) => b.duration - a.duration);
      return { inputToSettled: paintStart == null ? null : at - paintStart, longFrames: frames.length,
        maxLongFrame: frames[0]?.duration, slowest: frames.slice(0,3).map(f=>f.top) };
    });
    const record = { ...await snapshot(label), ...stats };
    events.push(record);
    console.log("PAINT_LATENCY", JSON.stringify({scenarioId,label,...stats}));
    return record;
  };
  const read = () => page.evaluate(() => globalThis.__scenarioForgeTestApi.editedFeatureColors());
  const equal = (a,b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(id => a[id] === b[id]);
  await page.mouse.move(1, 1);
  await page.keyboard.press("0");
  await page.waitForFunction(() => Math.abs(globalThis.__interactionSampler.camera().k - 1) < 0.01, null, { timeout: 10000 });
  await waitUntilSettled(page,scenarioId);
  const initial = await snapshot("initial");
  const before = await read();
  await page.locator("#paintModeVisualBtn").click();
  await page.locator("#toolFillBtn").click();
  const xy = await page.evaluate(() => globalThis.__scenarioForgeTestApi.screenPointForLonLat(-100,39));
  if (!xy) throw new Error("Cannot find the central US test point");
  const choose = async hex => {
    await page.locator("#customColor").fill(hex);
    await page.mouse.move(xy.x,xy.y);
    await waitUntilSettled(page,scenarioId);
  };
  const paint = async () => {
    await page.keyboard.down("Shift");
    try { await page.mouse.dblclick(xy.x, xy.y); } finally { await page.keyboard.up("Shift"); }
  };
  const issue = [];
  await choose("#e226a3");
  const one = await step("first-country", paint);
  const first = await read();
  const changed = Object.keys(first).filter(id => first[id] !== before[id]);
  if (changed.length <= 1 || one.history.undo !== initial.history.undo + 1
    || changed.some(id => first[id] !== "#e226a3")) issue.push("first-country");
  const again = await step("repeat", paint);
  if (!equal(await read(), first) || again.history.undo !== one.history.undo) issue.push("repeat");
  await choose("#207daa");
  const two = await step("recolor", paint);
  const after = await read();
  if (two.history.undo !== one.history.undo + 1 || changed.some(id=>after[id] !== "#207daa")) issue.push("recolor");
  await step("undo", () => page.locator("#undoBtn").click());
  if (!equal(await read(), first)) issue.push("undo");
  await step("redo", () => page.locator("#redoBtn").click());
  if (!equal(await read(), after)) issue.push("redo");
  console.log("PAINT_RESULT", JSON.stringify({scenarioId,changed:changed.length,issue}));
  await page.locator("#toolSelectBtn").click();
  await waitUntilSettled(page, scenarioId);
  return {events, issue, changed:changed.length};
}

async function wheelAfterPaint(page, options, scenarioId) {
  const startK = await page.evaluate(() => globalThis.__interactionSampler.camera().k);
  const target = startK * 2 ** (-12 * 24 / 500);
  await page.evaluate(() => globalThis.__interactionSampler.begin("zoom"));
  for (let i=0;i<12;i++) {
    await wheelInCssPixels(page, 24, options.deviceScaleFactor);
    await page.waitForTimeout(16);
  }
  await page.waitForFunction(k => Math.abs(globalThis.__interactionSampler.camera().k - k) < 0.03, target, {timeout:10000});
  await waitUntilSettled(page,scenarioId);
  const sample = { route: "continuous-after-paint", target, ...await page.evaluate(() => globalThis.__interactionSampler.finish()) };
  sample.invalid = invalidReasons(sample, scenarioId);
  return sample;
}


const clientRevisions={"js/core/autosave_manager.js":[[216,1,[]],[196,2,[]],[176,4,["        if (type !== \"manual\" && now - record.savedAt > WEEK) store.delete(record.scenarioId);","        else history.push({ ...record, type });"]],[166,4,[]],[151,1,[]],[97,33,["    const record = buildRecord(\"auto\");","    if (record.payload.size > 64 * 1024 * 1024) return;","    return useStorage(() => storage.put(record)).then(onHistoryChange, () => {});"]],[82,6,["    const payload = new Blob([JSON.stringify(FileManager.buildProjectPayload(state))]);"]],[80,1,["  function buildRecord(type) {"]],[68,3,["    pending = result.catch(() => undefined);"]],[64,3,[]],[60,2,[]],[45,0,["    return request;"]],[27,4,["      const request = operation(tx.objectStore(STORE));","      tx.oncomplete = () => resolve(request.result);"]],[10,1,[]]],"js/core/feature_paint_commands.js":[[37,2,["    before,","    after,"]],[35,1,["  pushHistoryEntry({"]],[29,5,["  refresh(featureIds);"]],[25,3,["  const after = captureHistoryState({ featureIds: historyIds });","  const changed = featureIds.filter((id) => before.visualOverrides[id] !== after.visualOverrides[id]).length;","  // Map/inspector clicks retain their existing feedback for unchanged edits;","  // bulk sidebar edits skip it, and neither path creates empty history entries.","  if (!recordUnchanged && !hasHistoryDelta(before, after)) return { featureIds, changed };"]],[14,10,["  const paints = new Map();","  for (const { ids, color } of batches) {","    for (const value of ids) {","      const id = String(value || \"\").trim();","      if (id) paints.set(id, color);","    }","  }","  const featureIds = [...paints.keys()];","  if (!featureIds.length) return { featureIds, changed: 0 };","","  const historyIds = gesture?.type === \"double-click\" && gesture.leadingClickTimeStamp && state.onlyUnpainted","    ? [...featureIds, gesture.featureId] : featureIds;","  const before = captureHistoryState({ featureIds: historyIds });","  // Last batch wins for overlapping targets.","  const idsByColor = new Map();","  for (const [id, color] of paints) {","    if (!idsByColor.has(color)) idsByColor.set(color, []);","    idsByColor.get(color).push(id);","  }","  for (const [color, ids] of idsByColor) {","    applyFeaturePaintState(state, ids, color, { remove: color === null });"]],[1,2,["import { applyFeaturePaintState } from \"./state/color_state.js\";","import { captureHistoryState, hasHistoryDelta, pushHistoryEntry } from \"./history_manager.js\";"]]],"js/core/file_manager.js":[[621,1,["      exportWorkbenchUi: normalizeExportWorkbenchUiState(appState.exportWorkbenchUi),"]],[619,1,["      transportWorkbenchUi: normalizeTransportWorkbenchUiState(appState.transportWorkbenchUi),"]],[595,3,["      legendConfig: LegendManager.normalizeConfig(appState.legendConfig),","      legendControl: LegendManager.normalizeControl(appState.legendControl),","      layerVisibility,"]],[575,1,["      annotationView: normalizeAnnotationView(appState.annotationView),"]],[552,1,["      viewState: appState === runtimeState ? callRuntimeHook(appState, \"captureProjectViewFn\") ?? null : appState.viewState ?? null,"]],[530,15,[]],[498,4,["  static buildProjectPayload(appState) {","    if (!appState) return null;","    const timestamp = Date.now();"]]],"js/core/history_manager.js":[[229,1,["  if (!mentionsForceHistory(before) && !mentionsForceHistory(after)) {","    return stableStringify(before) !== stableStringify(after);","  }","  const left = splitForceHistory(before);","  const right = splitForceHistory(after);","  return !equalForceData(left.forces, right.forces) || stableStringify(left.rest) !== stableStringify(right.rest);"]],[221,1,["    && keys.every((key) => Object.hasOwn(right, key) && equalForceData(left[key], right[key]));","}","","function splitForceHistory(snapshot) {","  const rest = { ...snapshot };","  const forces = {};","  for (const key of FORCE_COLLECTION_KEYS) {","    if (!Object.hasOwn(rest, key)) continue;","    forces[key] = rest[key];","    delete rest[key];","  }","  return { forces, rest };"]],[213,5,["    return Array.isArray(left) && Array.isArray(right) && left.length === right.length","      && left.every((entry, index) => equalForceData(entry, right[index]));"]],[206,4,["function equalForceData(left, right) {"]],[180,0,["function stableStringify(value) {","  if (!value || typeof value !== \"object\") {","    return JSON.stringify(value);","  }","  if (Array.isArray(value)) {","    return `[${value.map((item) => stableStringify(item)).join(\",\")}]`;","  }","  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(\",\")}}`;","}",""]],[111,1,["  if (projectCountries.length) snapshot.projectCountries = captureEntries(runtimeState.scenarioCountriesByTag, projectCountries);"]],[50,1,["  uniqueKeys(paths).forEach((path) => {"]],[38,1,["  uniqueKeys(keys).forEach((key) => {"]]],"js/core/map_renderer.js":[[13584,1,["  const reason = getPoliticalIdRasterEligibilityReason();"]],[12991,3,["  if (!requestLeafDetailPromotion(countryCode, { announce: true })) {","    return false;","  }","  const targetIds = resolveInteractionTargetIds(feature, id);","  const selectedColor = getSafeCanvasColor(runtimeState.selectedColor, LAND_FILL_COLOR);","","  if (runtimeState.currentTool === \"eyedropper\") return false;","  const paintIds = runtimeState.currentTool === \"eraser\" ? targetIds : getFillTargetPolicy().unprotectedIds(targetIds);","  const freshIds = paintIds.filter((targetId) => !brushSession.visitedFeatureIds.has(targetId));","  if (!freshIds.length) return false;","  mergeHistorySnapshot(brushSession.before, captureHistoryState({ featureIds: freshIds }));","  freshIds.forEach((targetId) => {","    brushSession.visitedFeatureIds.add(targetId);","    brushSession.affectedFeatureIds.add(targetId);","  });","  const remove = runtimeState.currentTool === \"eraser\";","  applyFeatureVisualOverrideTransaction(freshIds, remove ? null : selectedColor, {","    remove,","    inputStartedAt: brushSession.patchPreviewStarted ? 0 : brushSession.inputStartedAt,","    inputLabel: remove ? \"brush-erase-feature-color\" : \"brush-fill-feature-color\",","    coalescePatchPreview: brushSession.patchPreviewStarted === true,","  });","  brushSession.patchPreviewStarted = true;","  brushSession.changed = true;","  return true;"]],[12989,1,["  if (!feature) return false;","  const id = hit.id;"]],[12987,1,["function mergeHistorySnapshot(target, snapshot) {","  if (!snapshot || typeof snapshot !== \"object\") return;","  Object.entries(snapshot).forEach(([section, patch]) => {","    if (!patch || typeof patch !== \"object\") return;","    target[section] = target[section] || {};","    for (const [key, value] of Object.entries(patch)) {","      if (!Object.hasOwn(target[section], key)) target[section][key] = value;","    }","  });","}","","function applyBrushHit(hit) {","  if (!hit?.id) return false;","  if (hit.targetType === \"special\") {","    const specialId = String(hit.id || \"\").trim();","    if (!specialId || brushSession.visitedSpecialRegionIds.has(specialId)) return false;","    return false;","  }","  if (hit.targetType === \"water\") {","    const waterId = String(hit.id || \"\").trim();","    if (!waterId || brushSession.visitedWaterRegionIds.has(waterId)) return false;","    if (runtimeState.currentTool === \"eyedropper\") return false;","    mergeHistorySnapshot(brushSession.before, captureHistoryState({ waterRegionIds: [waterId] }));","    brushSession.visitedWaterRegionIds.add(waterId);","    brushSession.affectedWaterRegionIds.add(waterId);","    if (runtimeState.currentTool === \"eraser\") {","      delete runtimeState.waterRegionOverrides[waterId];","    } else {","      runtimeState.waterRegionOverrides[waterId] = getSafeCanvasColor(","        runtimeState.selectedColor,","        getWaterRegionDefaultFillColorById(waterId)","      );","    }","    runtimeState.selectedWaterRegionId = waterId;","    brushSession.changed = true;","    return true;","  }"]],[12956,10,["    applyBrushHit,"]],[12924,1,[]],[12895,25,[]],[12813,4,["  requestInteractionRender(kind);","  refreshSidebarAfterPaint({ featureIds: resolvedIds });"]],[12810,2,[]],[12804,1,["  commitVisualFeaturePaint(resolvedIds, color, {"]],[12592,1,[]],[12587,1,["  commitVisualFeaturePaint(resolvedIds, null, {"]],[11206,1,[]],[7402,0,["    recordUnchanged: true,"]],[7397,0,["function applyFeatureVisualOverrideTransaction(targetIds, selectedColor, {","  remove = false,","  defaultColor = LAND_FILL_COLOR,","  renderNow = false,","  inputStartedAt = 0,","  inputLabel = \"\",","  coalescePatchPreview = false,","} = {}) {","  const resolvedIds = normalizeFeatureOverrideTargetIds(targetIds);","  if (!resolvedIds.length) return [];","  // Brush hits update paint and preview here; the stroke owner commits history.","  applyFeaturePaintState(runtimeState, resolvedIds,","    remove ? null : getSafeCanvasColor(selectedColor, defaultColor), { remove });","  refreshResolvedColorsForFeatures(resolvedIds, {","    renderNow,","    inputStartedAt,","    inputLabel,","    coalescePatchPreview,","  });","  return resolvedIds;","}",""]],[7358,1,["  if (!markPendingPoliticalColorEdit(Array.from(pendingRenderIds), {"]],[7317,1,["    normalizePoliticalColorEditIds(cache.pendingPoliticalColorEditIds).forEach((pendingId) => {"]],[7246,1,["  const preClearPendingIds = cache.pendingPoliticalColorEditIds instanceof Set ? new Set(cache.pendingPoliticalColorEditIds) : new Set();","  const preClearPendingFeatureCount = preClearPendingIds.size;"]],[7181,2,["  if (politicalPatchPreviewBudget.exceedsFeatureLimit(ids.length)) return deferPreview(\"feature-budget\");"]],[7175,1,["  if (!ids.length) {"]],[7171,1,["      inputLabel, reason, requestedFeatureCount: ids.length, candidateFeatureCount,"]],[7164,1,["function paintPoliticalPatchOverlayForIds(featureIds, { inputLabel = \"refresh-colors\", currentIds } = {}) {","  const ids = normalizePoliticalColorEditIds(featureIds);"]],[7033,1,["  cache.pendingPoliticalColorEditIds = new Set(ids);"]],[7022,4,["function markPendingPoliticalColorEdit(featureIds, { reason = \"refresh-colors\", startedAt = 0, inputLabel = \"\" } = {}) {","  const ids = normalizePoliticalColorEditIds(featureIds);","  if (!ids.length) return false;"]],[7013,7,["  const values = featureIds instanceof Set","    ? Array.from(featureIds)","    : (Array.isArray(featureIds) ? featureIds : []);","  return Array.from(new Set(values.map((value) => String(value || \"\").trim()).filter(Boolean)));"]],[6961,1,["  return resolvedColorFeatureLookupCache.index.get(id) || null;"]],[6958,2,["    resolvedColorFeatureLookupCache = { features, revision, index };"]],[6951,2,["  if (resolvedColorFeatureLookupCache.features !== features","      || resolvedColorFeatureLookupCache.revision !== revision) {"]],[6936,2,["let resolvedColorFeatureLookupCache = { features: null, revision: -1, index: null };"]],[5008,2,["  if (!exportRenderInProgress && isTnoRasterSceneSelected() && tnoRasterSceneOwner?.isActive()) return false;","  return getInteractionBorderSnapshotOwner().captureInteractionBorderSnapshot(transform);"]],[5004,1,["function captureInteractionBorderSnapshot(transform = runtimeState.zoomTransform || globalThis.d3?.zoomIdentity) {"]],[3848,1,[]],[3438,2,["          foregroundKey,","          version: `${geometryContentVersion}:${foregroundKey}`,"]],[3425,2,["        const foreground = new Set(Object.keys(runtimeState.visualOverrides || {})","          .filter(id => !!getSafeCanvasColor(runtimeState.visualOverrides[id], null)));","        const pending = hasPendingPoliticalColorEdit() && getRenderPassCacheState().pendingPoliticalColorEditIds;","        if (pending instanceof Set) {","          for (const id of pending) foreground.add(id);","        }","        const foregroundKey = JSON.stringify([...foreground].sort());"]],[3355,3,["  politicalIdRasterRuntimeOwner ||= createPoliticalIdRasterRuntimeOwner({"]],[3263,2,["  if (![\"borders\", \"textureLabels\"].includes(passName)) return 0;","  return VIEWPORT_CULL_OVERSCAN_PX;"]],[3260,0,["  if (exportRenderInProgress || !isTnoRasterSceneSelected()) return 0;"]],[3253,3,["  return isDirectRasterSceneScenario(runtimeState.activeScenarioId) && isPoliticalIdRasterPrimary()","    && isPoliticalIdRasterSelected() && !tnoRasterSceneFailure;"]],[3209,2,["function getPoliticalIdRasterEligibilityReason() {","  const reason = getPoliticalIdRasterEligibility({ requested: readPoliticalRenderPolicy({ scenarioId: runtimeState.activeScenarioId }).requested, exporting: exportRenderInProgress,"]],[2872,1,["    captureInteractionBorderSnapshot,"]],[2471,4,[]],[2304,1,[]],[353,1,[]],[287,1,["  drawRegionalLandEffect, getRegionalBackgroundColor, getRegionalOceanLandMask, OCEAN_MASK_MODE_SPHERE_MINUS_LAND,"]],[79,1,["import { isBrushPanGesture, createBrushInteractionSessionOwner } from \"./renderer/brush_interaction_session_owner.js\";"]],[35,0,["import { applyFeaturePaintState } from \"./state/color_state.js\";"]]],"js/core/map_renderer/canvas_layer_manager.js":[[116,0,["    canvas.style.width = `${logicalWidth}px`;","    canvas.style.height = `${logicalHeight}px`;","  });","  if (retainedFrame) {","    composite.getContext(\"2d\").drawImage(retainedFrame, 0, 0, pixelWidth, pixelHeight);"]],[81,34,["  if (preserveComposite && composite?.width > 1 && composite?.height > 1","    && (composite.width !== pixelWidth || composite.height !== pixelHeight)) {","    // Changing a canvas backing size clears its pixels immediately. Keep the","    // current scene visible while its passes are rebuilt at the new DPR.","    retainedFrame = composite.ownerDocument.createElement(\"canvas\");","    retainedFrame.width = composite.width;","    retainedFrame.height = composite.height;","    const retainedContext = retainedFrame.getContext(\"2d\");","    retainedContext.drawImage(composite, 0, 0);","    const patch = getCanvasLayer(layers, CANVAS_LAYER_NAMES.politicalPatch)?.canvas;","    if (patch) retainedContext.drawImage(patch, 0, 0);","  }","  Object.values(CANVAS_LAYER_NAMES).forEach((name) => {","    const canvas = getCanvasLayer(layers, name)?.canvas;","    if (!canvas) return;","    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {","      canvas.width = pixelWidth;","      canvas.height = pixelHeight;"]]],"js/core/political_id_raster_worker_client.js":[[224,14,["    geometryNamespace = namespace; resident = new Map(value.resident);"]],[215,1,[]],[209,2,[]],[168,1,["        await syncGeometry(packet.geometryNamespace, updates,","          (packet.entries || []).map(entry => [entry.id, entry.geometryVersion]),"]],[162,4,["        else updates.push({ id: entry.id, feature: entry.feature });"]],[159,1,["      const updates = [];"]],[147,1,[]],[143,1,["function createWorkerSlot(client, lifetime) {"]],[57,1,["      slot = createWorkerSlot(makeTaskClient(), lifetime);"]],[41,1,["  const slots = [createWorkerSlot(taskClient || makeTaskClient(), lifetime)];"]],[12,1,[]]],"js/core/renderer/brush_interaction_session_owner.js":[[352,7,["    // A land preview can carry the stroke until pointerup. Water changes","    // still require the scenario layer, including mixed coalesced events.","    if (changed && getContext()","      && (waterCount !== brushSession.affectedWaterRegionIds.size || !hasLandPreview(brushSession))) {"]],[324,12,[]],[323,0,["      const hit = getHitFromEvent(point, { enableSnap: false, snapPx: 0, eventType: \"brush\" });","      if (hit?.id && applyBrushHit(hit)) changed = true;"]],[322,0,["    let changed = false;"]],[319,2,["    const waterCount = brushSession.affectedWaterRegionIds.size;"]],[239,45,[]],[109,0,["      visitedFeatureIds: new Set(),","      visitedWaterRegionIds: new Set(),","      visitedSpecialRegionIds: new Set(),"]],[94,1,[]],[89,4,["  applyBrushHit,"]],[8,56,[]],[2,1,["import { applyFeaturePaintState } from \"../state/color_state.js\";"]]],"js/core/renderer/gpu_scene_compositor.js":[[391,14,["          small.width = plan.width; small.height = plan.height;","          small.getContext(\"2d\").drawImage(plan.layer.canvas, 0, 0, plan.width, plan.height);","          const handle = allocateTexture();","          captured.push({ ...plan, texture: handle });","          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);","          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);","          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);","          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, small);","          textureUploads++;"]],[384,2,["      let bytes = reservedTextureBytes + privateBytes() + plans.reduce((sum, plan) => sum + plan.width * plan.height * 4, 0);","      for (const [name, cached] of textures) if (!keys.has(name)) bytes += cached.width * cached.height * 4;"]],[304,3,["      if (bytes > maxTextureBytes && width * height > RASTER_BUDGET_MAX_PIXELS && unusedPreparedBytes) {"]],[200,1,[]],[189,5,[]],[167,1,["    onProgress = () => {} } = {}) {"]],[161,0,["    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);"]],[145,15,["    if (width !== source.width || height !== source.height) {","      source = typeof OffscreenCanvas === \"function\" ? new OffscreenCanvas(width, height) : canvas.ownerDocument.createElement(\"canvas\");","      source.width = width; source.height = height;","      source.getContext(\"2d\").drawImage(layer.canvas, 0, 0, width, height);"]]],"js/core/renderer/interaction_border_snapshot_owner.js":[[168,1,[]],[128,2,[]],[91,1,[]],[79,1,[]],[68,9,[]]],"js/core/renderer/navigation_scene_owner.js":[[490,2,[]],[470,1,["    const detail = detailedFrame?.identity === getIdentity() ? detailedFrame : null;"]],[442,14,["      if (drawBase(context) !== true) { canvas.width = 0; canvas.height = 0; resourceBudget.release(detailOwner); return false; }","    } catch (error) {","      canvas.width = 0; canvas.height = 0; resourceBudget.release(detailOwner);","      throw error;"]],[422,19,["    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > maxDetailBytes) return false;","    // Release the replaceable detail before allocating its successor; retained","    // detail never exceeds the local cap and the visible complete frame stays intact.","    clearDetail();","    const canvas = createCanvas();","    canvas.width = source.width; canvas.height = source.height;","    const context = canvas.getContext(\"2d\");","    if (!context) { canvas.width = 0; canvas.height = 0; return false; }","    resourceBudget.update(detailOwner, { bitmaps: bytes });"]],[401,1,["          || !worker.available() || resourceBudget.snapshot().pressure) {"]],[223,2,["      Object.entries(state).filter(([key, value]) => key.startsWith(\"show\") && typeof value === \"boolean\"),"]],[212,1,["      paintSignature, state.strategicChoroplethMetric,"]],[201,0,["      paintSignature = JSON.stringify([state.visualOverrides, state.sovereignBaseColors]);"]],[192,8,[]],[99,1,["  const frame = createFrameOwner({ getIdentity,"]],[70,1,["        if (!lease.busy && resourceBudget.snapshot().pressure) releaseWorker(lease, \"pressure\");"]],[49,1,["      || (!workerLease.busy && resourceBudget.snapshot().pressure))) {"]],[45,2,[]],[24,1,[]]],"js/core/renderer/physical_viewport_cache_owner.js":[[174,1,["  return Object.freeze({ prepare, takeReady, noteCommitted, noteNativeDraw, clear,"]],[155,2,["    if (!admit(previous.bytes)) { owned.delete(previousCanvas); return false; }"]],[36,5,[]],[8,1,["  if ([readSnapshot, readCache, draw, createCanvas, yieldControl, canAllocate].some(fn => typeof fn !== \"function\")"]],[4,1,["  yieldControl = defaultYieldControl, canAllocate = () => true,"]]],"js/core/renderer/political_id_raster_assets.js":[[423,3,["    serial = operation.catch(() => {});"]],[262,9,["          keep.sort((a, b) => a.touched - b.touched || a.identity.localeCompare(b.identity));","          let bytes = keep.reduce((total, record) => total + record.byteLength, 0);","          while (bytes > maxBytes && keep.length) {","            const oldest = keep.shift();","            bytes -= oldest.byteLength;","            store.delete(oldest.identity);","            metadataStore.delete(oldest.identity);","            if (oldest.identity === identity) result = null;"]],[257,2,["            result = entry.payload;"]],[238,13,[]],[233,4,["            if (!valid) { store.delete(record?.identity); metadataStore.delete(record?.identity); }","            return valid;","          });","          const keep = records.filter((record) => record.identity !== identity);","          clock = records.reduce((latest, record) => Math.max(latest, record.touched), clock);","          for (const record of keep) {","            if (touches.has(record.identity)) {","              record.touched = ++clock;","              metadataStore.put(record);"]],[228,3,["          const records = request.result.filter((record) => {"]]],"js/core/renderer/political_id_raster_gpu.js":[[569,1,["        gl.uniform1i(uniforms.edgeWidth, resource.edgeWidth);"]],[558,1,["      gl.uniform1i(uniforms.paletteWidth, paletteWidth);"]],[217,1,["    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));"]],[186,1,["    const width = Math.min(limit, 1024, Math.max(1, length));"]],[75,1,[]],[44,1,["  return ivec2(int(offset % uint(width)), int(offset / uint(width)));"]],[19,10,["const FRAGMENT = `#version 300 es"]]],"js/core/renderer/political_id_raster_order_index.js":[[37,24,[]]],"js/core/renderer/political_id_raster_runtime_owner.js":[[520,2,["    const order = raw.foregroundKey != null && raw.geometryContentVersion != null ? {","      foregroundIds: JSON.parse(raw.foregroundKey),"]],[84,3,["  const worker = client || createPoliticalIdRasterWorkerClient({ workerCount });"]]],"js/core/renderer/political_id_resident_geometry.js":[[77,1,["  return { sync, get, clear, getBytes: () => bytes };"]],[52,18,["    if (nextBytes > maxBytes) throw new RangeError(\"Political resident geometry exceeds worker budget.\");","    entries = next; namespace = geometryNamespace; bytes = nextBytes;","    return { resident: [...entries].map(([id, entry]) => [id, entry.version]), residentGeometryBytes: bytes };"]],[29,22,["    let nextBytes = [...next.values()].reduce((sum, entry) => sum + entry.feature.weights.decoded, 0);","    for (const [id, entry] of next) {","      if (nextBytes <= maxBytes) break;","      if (!required.has(id)) { next.delete(id); nextBytes -= entry.feature.weights.decoded; }"]],[25,3,["      if (!next.has(id)) throw new Error(`Political resident geometry missing: ${id}`);","      const entry = next.get(id); next.delete(id); next.set(id, entry);"]],[23,1,[]],[19,2,["      next.delete(id);","      if (feature) next.set(id, { feature, version: versionMap.get(id) });"]],[14,4,[]],[10,3,["  function sync({ geometryNamespace, updates, versions = [], requiredIds = [], deletedIds = [] }) {","    const next = geometryNamespace === namespace ? new Map(entries) : new Map();","    for (const id of deletedIds) next.delete(id);"]],[7,2,["  let namespace = null, entries = new Map(), bytes = 0;"]]],"js/core/renderer/political_path_cache_owner.js":[[486,3,["    cache.politicalPathWarmupHandle = scheduleDeferredWork(runPoliticalPathWarmupSlice, {"]],[481,1,["    cache.politicalPathWarmupQueue = queue;"]],[476,1,[]],[472,2,["    const signature = getPoliticalPathCacheSignature(transform);","    const candidateItems = collectWarmupCandidateItems(transform);","    if (!Array.isArray(candidateItems)) {","      cancelPoliticalPathWarmup(\"warmup-spatial-unavailable\");","      return false;","    }","    const handle = getPoliticalPathCacheHandle(transform, { resetIfMismatch: false });","    const cacheMap = handle.valid && handle.map instanceof Map ? handle.map : null;","    const queue = candidateItems.filter((item) => item?.id && item?.feature","      && !isPoliticalFeaturePathEntryCurrent(cacheMap?.get(item.id), item.feature));","    if (!queue.length) {","      cancelPoliticalPathWarmup(\"warmup-complete\");"]],[424,2,[]],[423,0,["      if (getGeometryRetentionWeights(nextItem.feature).path > pathCacheBudget) continue;"]],[376,20,[]],[352,7,[]],[341,1,["  function runPoliticalPathWarmupSlice(deadline = null) {"]],[323,16,["    return candidateResult.items","      .map((item) => ({","        ...item,","        warmupDistance: Math.hypot(","          (((Number(item?.minX || 0) + Number(item?.maxX || 0)) / 2) - centerX),","          (((Number(item?.minY || 0) + Number(item?.maxY || 0)) / 2) - centerY),","        ),","      }))","      .sort((left, right) => {","        const distanceDelta = Number(left?.warmupDistance || 0) - Number(right?.warmupDistance || 0);","        if (Math.abs(distanceDelta) > 0.001) return distanceDelta;","        return (left?.drawOrder ?? 0) - (right?.drawOrder ?? 0);","      })","      .slice(0, POLITICAL_PATH_WARMUP_QUEUE_MAX);"]]],"js/core/renderer/render_cache_owner.js":[[290,2,["      overscanRatio: getRenderPassOverscanRatio(passName),"]],[285,1,[]],[43,1,[]]],"js/core/renderer/render_cache_surface_resources.js":[[21,2,["    pixelWidth: Math.max(1, Math.floor(paddedWidth * dpr)),","    pixelHeight: Math.max(1, Math.floor(paddedHeight * dpr)),"]],[7,5,["  const offsetX = Math.max(paintOverscan, Math.ceil(logicalWidth * overscanRatio));","  const offsetY = Math.max(paintOverscan, Math.ceil(logicalHeight * overscanRatio));"]],[0,3,["export function calculateRenderPassSurfaceLayout({ width, height, dpr: requestedDpr, overscanRatio, paintOverscanPx }) {"]]],"js/core/renderer/tno_raster_scene_owner.js":[[82,1,[]]],"js/core/renderer/zoom_interaction_lifecycle_owner.js":[[180,1,["    effects.captureInteractionBorderSnapshot?.(getCurrentTransform());"]]],"js/core/runtime_resource_budget.js":[[89,1,["  return Object.freeze({ update, release, snapshot, admitSpeculative, subscribe });"]],[79,1,["    const current = sum();"]],[70,1,["      pressure: estimatedBytes >= softLimitBytes,"]],[67,0,["    const estimatedBytes = sum();"]],[47,10,["    if (reports.delete(owner)) notify();"]],[41,1,[]],[23,1,["    peakEstimatedBytes = Math.max(peakEstimatedBytes, sum());"]],[17,4,["  const sum = () => [...reports.values()].reduce((total, report) =>","    total + Object.values(report).reduce((subtotal, bytes) => subtotal + (bytes ?? 0), 0), 0);"]]],"js/core/scenario/bundle_runtime.js":[[187,1,[]]],"js/core/startup_cache.js":[[471,1,[]],[469,1,["    const readTx = db.transaction(STARTUP_CACHE_STORE_NAME, \"readonly\");","    const index = readTx.objectStore(STARTUP_CACHE_STORE_NAME).index(STARTUP_CACHE_KIND_UPDATED_AT_INDEX);","    const entries = await new Promise((resolve, reject) => {","      const values = [];","      const request = index.openKeyCursor(IDBKeyRange.bound([kind, \"\"], [kind, \"\\uffff\"]));","      request.onsuccess = () => {","        const cursor = request.result;","        if (!cursor) {","          resolve(values);","          return;","        }","        // Compound index keys provide kind/updatedAt and primaryKey provides cacheKey;","        // never touch cursor.value, which would clone the potentially large payload.","        values.push({ cacheKey: cursor.primaryKey, updatedAt: cursor.key[1] });","        cursor.continue();","      };","      request.onerror = () => reject(request.error || new Error(\"IndexedDB cursor failed.\"));","    });","    const retainedCount = Math.max(0, Math.trunc(Number(maxEntriesPerKind) || 0));","    const overflow = entries.slice(0, Math.max(0, entries.length - retainedCount));","    if (!overflow.length) {","      continue;","    }","    const writeTx = db.transaction(STARTUP_CACHE_STORE_NAME, \"readwrite\");","    const store = writeTx.objectStore(STARTUP_CACHE_STORE_NAME);","    overflow.forEach((entry) => {","      if (!entry?.cacheKey) return;","      deletedKeys.push(entry.cacheKey);","      store.delete(entry.cacheKey);","    });","    await createTransactionDonePromise(writeTx);"]],[466,2,[]],[450,0,["  await garbageCollectStartupCache({ maxEntriesPerKind, keepKinds: [normalizedKind], search });"]],[448,1,[]],[401,20,[]],[370,1,["    runtimeTopologyPayload: clonePlainObject(runtimeTopologyPayload),"]],[342,9,[]]],"js/core/state/color_state.js":[[414,1,["  return ids;"]],[411,2,[]],[408,2,["      target.visualOverrides[id] = color;"]],[340,67,["  if (!ids.length) return [];","  const color = remove ? null : normalizeHexColor(value);","  if (!remove && !color) throw new TypeError(\"Paint color must be a hexadecimal RGB color\");","  // Validate the entire request before the first mutation.","  target.visualOverrides = target.visualOverrides && typeof target.visualOverrides === \"object\" && !Array.isArray(target.visualOverrides)","    ? target.visualOverrides : {};","  for (const id of ids) {","    if (remove) {","      delete target.visualOverrides[id];"]],[334,4,["  if (!Array.isArray(featureIds)) throw new TypeError(\"Paint targets must be an array\");","  const ids = Array.from(new Set(featureIds.map((id) => String(id ?? \"\").trim()).filter(Boolean)));","  if (ids.some((id) => [\"__proto__\", \"constructor\", \"prototype\"].includes(id))) {"]],[330,1,["/** Apply one visual edit batch. Effects/history belong to the caller. */","export function applyFeaturePaintState(target, featureIds, value, { remove = false } = {}) {"]]],"js/ui/sidebar.js":[[488,1,["  const targetIds = Array.isArray(group.children)","    ? Array.from(new Set(group.children.map((id) => String(id || \"\").trim()).filter(Boolean)))","    : [];"]],[464,2,["  return {","    applied: true,","    changed: changedIds.length,","    matchedCount: normalizedTargetIds.length,","    requestedCount: normalizedTargetIds.length,","    missingCount: 0,","    reason: \"\",","    mode: \"visual\",","  };"]],[462,1,["    recordUnchanged: true,","    refresh: (featureIds) => {","      refreshResolvedColorsForFeatures(featureIds, { renderNow: false });","      if (render) render();","    },"]],[459,1,["  const normalizedTargetIds = Array.from(new Set((targetIds || []).map((id) => String(id || \"\").trim()).filter(Boolean)));","  if (!normalizedTargetIds.length) {","    return {","      applied: false,","      changed: 0,","      matchedCount: 0,","      requestedCount: 0,","      missingCount: 0,","      reason: \"empty-target\",","      mode: \"visual\",","    };","  }","","  const changedIds = normalizedTargetIds.filter((id) => (","    Object.prototype.hasOwnProperty.call(runtimeState.visualOverrides || {}, id)","  ));","  if (!changedIds.length) {","    return {","      applied: true,","      changed: 0,","      matchedCount: normalizedTargetIds.length,","      requestedCount: normalizedTargetIds.length,","      missingCount: 0,","      reason: \"\",","      mode: \"visual\",","    };","  }","","  commitFeaturePaint([{ ids: changedIds, color: null }], {"]],[442,7,["  return {","    applied: true,","    changed: normalizedTargetIds.length,","    matchedCount: normalizedTargetIds.length,","    requestedCount: normalizedTargetIds.length,","    missingCount: 0,","    reason: \"\",","    mode: \"visual\",","  };"]],[439,2,["    recordUnchanged: true,","    refresh: (featureIds) => {","      refreshResolvedColorsForFeatures(featureIds, { renderNow: false });","      if (render) render();","      if (addToRecent) addRecentColor(colorToApply);","    },"]],[436,1,["  commitFeaturePaint([{ ids: normalizedTargetIds, color: colorToApply }], {"]],[435,0,["  const normalizedTargetIds = Array.from(new Set((targetIds || []).map((id) => String(id || \"\").trim()).filter(Boolean)));","  if (!normalizedTargetIds.length) {","    return {","      applied: false,","      changed: 0,","      matchedCount: 0,","      requestedCount: 0,","      missingCount: 0,","      reason: \"empty-target\",","      mode: \"visual\",","    };","  }",""]],[412,13,[]]],"js/workers/political_id_raster.worker.js":[[157,1,["          localCache.set(key, { path, estimatedBytes });"]],[102,1,["          const [scene, id, version] = JSON.parse(key);","          if (scene !== task.geometryNamespace || versions.get(id) !== version) {"]],[101,0,["        const versions = new Map(value.resident);"]]],"js/core/renderer/political_world_base.js":[]};
const undoMotion={"js/core/renderer/gpu_scene_compositor.js":[[464,1,[]],[410,3,["      lastFrameMs = performance.now() - start;"]],[390,1,["          if (layer.draw({ gl, width, height, transform: layer.transform }) === false) throw new Error(`GPU direct layer failed: ${layer.name}`);"]],[387,1,["          gl.scissor(x, height - bottom, Math.max(0, right - x), Math.max(0, bottom - y));"]],[386,0,["          const x = Math.max(0, Math.floor(layer.clip.x)), y = Math.max(0, Math.floor(layer.clip.y));","          const right = Math.min(width, Math.ceil(layer.clip.x + layer.clip.width));","          const bottom = Math.min(height, Math.ceil(layer.clip.y + layer.clip.height));"]],[378,1,["        gl.viewport(0, 0, width, height);"]],[369,1,["      gl.viewport(0, 0, width, height);"]],[365,3,["      if (canvas.width !== width) canvas.width = width;","      if (canvas.height !== height) canvas.height = height;"]],[343,8,["      const start = performance.now();"]],[299,1,["    function render({ width, height, layers = [], reservedTextureBytes = 0, preserveLayers = false } = {}) {"]],[255,1,[]],[200,1,["    updateTextureScale(canvas.width, canvas.height, layers, getReservedTextureBytes());"]],[55,22,["  const onLost = (event) => { event.preventDefault(); lost = true; cancelMemoryCheck(); cancelPreparedLayers(); onContextLost(); };"]],[39,1,["  onContextLost = () => {}, onAllocationFailure = null } = {}) {"]],[28,10,[]]],"js/core/renderer/political_id_raster_gpu.js":[[573,3,["          const left = Math.max(0, Math.floor(clip.x)), top = Math.max(0, Math.floor(clip.y));","          const right = Math.min(width, Math.ceil(clip.x + clip.width)), bottom = Math.min(height, Math.ceil(clip.y + clip.height));","          if (right <= left || bottom <= top) continue;","          gl.scissor(left, height - bottom, right - left, bottom - top);"]],[547,1,["      gl.viewport(0, 0, width, height);"]],[542,1,["    function drawLayer({ width, height, transform = {}, clips = null } = {}) {"]],[0,1,["import { gpuAffineMatrix } from \"./gpu_scene_compositor.js\";"]]],"js/core/renderer/tno_raster_scene_owner.js":[[578,1,[]],[510,2,["      if (compositor.render({ width, height, layers, reservedTextureBytes, preserveLayers: usingOverview || composedWithOverview }) === false) throw new Error(\"compositor rejected frame\");"]],[371,1,["      && validTransform(transform) && presentWorldBase(transform, reason) ? allowPartialPasses : hide(reason);"]],[343,1,["      compositor.render({ width, height, layers: [{ name: \"world-base\", draw }], preserveLayers: true,"]],[336,1,["  function presentWorldBase(transform, reason) {"]]],"js/core/renderer/political_world_base.js":[[243,1,["      return base.gpu.drawLayer({ width, height, clips, transform: matrix });"]],[240,1,["    return ({ width, height, clips }) => {"]]]};

// Linux memory for only the disposable Chromium instance driven by this probe.
// VmHWM comes from each process. RSS may count shared pages many times, PSS
// apportions them among sharers. Neither is a GPU driver allocation counter.
async function monitorChromium(browser) {
  const cdp = await browser.newBrowserCDPSession();
  const info = await cdp.send("SystemInfo.getInfo").catch(() => null);
  const driver = String(info?.gpu?.auxAttributes?.glRenderer || "");
  const softwareRenderer = /swiftshader|llvmpipe|software/i.test(driver);
  const peak = {rss:0,pss:null,renderer:0,gpu:0,rendererHwm:0,gpuHwm:0};
  let samples=0,completePss=0,errors=0,pending=null;
  const kb=(text,label)=>{
    const hit = new RegExp("^"+label+":\\s+(\\d+)\\s+kB","m").exec(text);
    return hit ? Number(hit[1]) : null;
  };
  async function read(detailed){
    const result=await cdp.send("SystemInfo.getProcessInfo");
    const seen=new Set(), rows=[];
    for(const {type,id,cpuTime} of result.processInfo) {
      if(!Number.isSafeInteger(id)||id<=0||seen.has(id)) continue;
      seen.add(id);
      const role=type.toLowerCase();
      const name=role.includes("gpu")?"gpu":role.includes("renderer")?"renderer":role==="browser"?"browser":"other";
      const status=await readFile("/proc/"+id+"/status","utf8").catch(()=>"");
      const rss=kb(status,"VmRSS");
      if(!rss) continue;
      const detail=detailed?await readFile("/proc/"+id+"/smaps_rollup","utf8").catch(()=>""):"";
      rows.push({name,rss,hwm:kb(status,"VmHWM"),pss:kb(detail,"Pss"),cpuTime});
    }
    const total=(k,role)=>rows.reduce((s,r)=>s+(!role||role===r.name?r[k]||0:0),0);
    const hwm=role=>Math.max(0,...rows.filter(r=>r.name===role).map(r=>r.hwm||0));
    const full=detailed&&rows.length>0&&rows.every(r=>Number.isFinite(r.pss));
    const current={rss:total("rss"),pss:full?total("pss"):null,renderer:total("rss","renderer"),gpu:total("rss","gpu"),
      rendererHwm:hwm("renderer"),gpuHwm:hwm("gpu"),rendererPss:full?total("pss","renderer"):null,gpuPss:full?total("pss","gpu"):null,
      rendererCpu:+total("cpuTime","renderer").toFixed(3),gpuCpu:+total("cpuTime","gpu").toFixed(3),processes:rows.length};
    if(current.renderer>0 && current.gpu>0){
      samples++;if(full)completePss++;
      for(const k of Object.keys(peak))if(Number.isFinite(current[k]))peak[k]=Math.max(peak[k]||0,current[k]);
    }
    return current;
  }
  function poll(){
    if(pending)return;
    pending=read(false).catch(()=>{errors++}).finally(()=>pending=null);
  }
  const timer=setInterval(poll,1000);
  return {sample:async()=>{await pending;return read(true)},report:()=>({softwareRenderer,rendererKnown:!!driver,units:"KiB",peak,samples,completePss,errors}),
    async close(){clearInterval(timer);await pending;await cdp.detach().catch(()=>{});}};
}

async function extendedDrag(page, scenarioId){
  const box=await page.locator("#mapContainer").boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);
  await page.evaluate(()=>globalThis.__interactionSampler.begin("pan"));
  await page.mouse.down();
  const sizes=[];
  for(let i=1;i<=60;i++){
    const t=i/60;
    await page.mouse.move(x+box.width*(0.16*Math.sin(4*Math.PI*t)+0.13*t),y+box.height*0.12*Math.sin(2*Math.PI*t));
    await page.waitForTimeout(16);
    if(i===12||i===48)sizes.push(await page.evaluate(()=>{
      const s=document.getElementById("map-scene-canvas");
      return [s?.width,s?.height];
    }));
  }
  await page.mouse.up();
  await waitUntilSettled(page,scenarioId);
  const sample={route:"pan-60",sizes,...await page.evaluate(()=>globalThis.__interactionSampler.finish())};
  sample.invalid=invalidReasons(sample,scenarioId);
  return sample;
}

async function loadClientSources(){
  // Reconstruct just the old client in memory. Both clients run behind the
  // same localhost server with identical routing and measurement adapters.
  const sources={base:new Map(),full:new Map(),optimized:new Map()};
  for(const [file,edits] of Object.entries(clientRevisions)){
    const current=await readFile(path.resolve(repoRoot,file),"utf8");
    const prior=current.split("\n");
    for(const [offset,count,lines] of undoMotion[file]||[]) prior.splice(offset,count,...lines);
    sources.full.set(file,prior.join("\n"));
    for(const [offset,count,lines] of edits)prior.splice(offset,count,...lines);
    sources.base.set(file,prior.join("\n"));sources.optimized.set(file,current);
  }
  return sources;
}
async function measureRun(browser, options, scenarioId, version, sources, memory) {
  const [width,height]=options.viewport;
  const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:options.deviceScaleFactor,serviceWorkers:"block"});
  const loaded=new Map(),pageErrors=[];
  try {
    const origin=new URL(options.baseUrl).origin;
    const moduleKey=url=>url.origin===origin?url.pathname.replace(/^.*?\/js\//,"js/"):"";
    await context.route(url=>sources.has(moduleKey(url)),async route=>{
      const key=moduleKey(new URL(route.request().url()));
      loaded.set(key,(loaded.get(key)||0)+1);
      await route.fulfill({contentType:"application/javascript; charset=utf-8",body:sources.get(key)});
    });
    await context.addInitScript(installProbe);
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const query = options.urlQuery ? `&${options.urlQuery.replace(/^[?&]/, "")}` : "";
    await page.goto(`${options.baseUrl.replace(/\/$/, "")}/app/?default_scenario=${encodeURIComponent(scenarioId)}&runtime_chunk_perf=1&startup_cache=0&render_profile=balanced&startup_interaction=full${query}`, { waitUntil: "domcontentloaded" });
    await waitUntilSettled(page, scenarioId);
    if (await page.locator("#scenarioGuidePopover").isVisible()) {
      await page.locator("#scenarioGuideCloseBtn").click();
    }
    const introClose = page.locator(".scenario-intro-card .scenario-intro-close");
    if (await introClose.isVisible()) await introClose.click();
    const tailStart = await page.evaluate(() => performance.now());
    await page.waitForTimeout(options.tailMs);
    const tail = summarizeLoafWindow(await page.evaluate(() => globalThis.__interactionProbe.loafs), tailStart, tailStart + options.tailMs);
    await page.evaluate(installInteractionSampler);
    const initialResources = await page.evaluate(() => globalThis.__interactionSampler.resources());
    const marks=[],samples=[];
    const checkpoint=async label=>{
      const resident=await memory.sample();
      const snapshot=await page.evaluate(async ()=>{
        const api=globalThis.__scenarioForgeTestApi;
        const {renderer}=await api.internals();
        const {worker,scene}=renderer.getPoliticalIdRasterDiagnostics();
        const {estimatedBytes,peakEstimatedBytes,categories,pressure}=globalThis.__interactionSampler.resources();
        const surface=document.getElementById("map-scene-canvas");
        return {downscaled:!!scene.navigationDownscaled,motion:scene.scaledNavigationFrames||0,
          output:[surface?.width,surface?.height],expected:[scene.view?.width,scene.view?.height],
          estimatedBytes,peakEstimatedBytes,categories,pressure,history:api.history(),backend:api.politicalBackend(),
          failure:scene.failure||scene.preparationError,active:scene.active,frames:scene.frames,uploads:scene.textureUploads,
          workerGeometry:worker?.residentGeometryBytes,workerPaths:worker?.pathBytes,ack:worker?.geometryAckEntries};
      });
      const mark={scenarioId,version,label,resident,...snapshot};
      console.log("PROCESS_SAMPLE",JSON.stringify(mark));
      marks.push(mark);
    };
    await checkpoint("ready");
    const country=await measureCountryPaint(page,scenarioId);
    await checkpoint("painted");
    for(let cycle=1;cycle<=3;cycle++){
      const batch=await exerciseRoutes(page,options,scenarioId);
      batch.samples.push(await wheelAfterPaint(page,options,scenarioId));
      for(const s of batch.samples){
        const row={scenarioId,version,cycle,route:s.route,first:s.firstFeedbackMs,dispatch:s.dispatchDelayMs,
          settled:s.settledMs,p95:distribution(s.frameGapsMs).p95,backend:s.backend,invalid:s.invalid};
        samples.push(row);
        console.log("PROCESS_GESTURE",JSON.stringify(row));
      }
      await checkpoint("cycle-"+cycle);
    }
    const drag=await extendedDrag(page,scenarioId);
    const longPan={scenarioId,version,cycle:4,sizes:drag.sizes,route:drag.route,first:drag.firstFeedbackMs,dispatch:drag.dispatchDelayMs,
      settled:drag.settledMs,p95:distribution(drag.frameGapsMs).p95,input:drag.inputMs,backend:drag.backend,invalid:drag.invalid};
    samples.push(longPan);
    console.log("PROCESS_GESTURE",JSON.stringify(longPan));
    await checkpoint("drag-60");
    const endHeap=await measureEndHeap(page);
    await checkpoint("after-gc");
    const missing=[...sources.keys()].filter(k=>!loaded.has(k));
    const required=["js/core/map_renderer.js","js/core/renderer/political_id_raster_gpu.js","js/core/renderer/political_path_cache_owner.js",
      "js/core/renderer/political_id_raster_runtime_owner.js","js/core/political_id_raster_worker_client.js",
      "js/workers/political_id_raster.worker.js","js/core/renderer/political_id_resident_geometry.js"];
    const absent=missing.filter(k=>required.includes(k));
    const invalid=samples.filter(s=>s.invalid?.length||s.backend!=="raster");
    const states=marks.filter(m=>m.backend!=="raster"||!m.active||m.failure||m.downscaled||!m.output[0]||m.output[0]!==m.expected[0]||m.output[1]!==m.expected[1]||m.label!=="ready"&&m.history.undo!==2);
    const revisions=country.events.map(r=>r.revision);
    const dirty=country.events.map(r=>r.dirty);
    const repeatChanged=dirty[1]!==dirty[0]||revisions[1]!==revisions[0];
    const failed=absent.length||pageErrors.length||country.issue.length||invalid.length||states.length||
      version!=="base"&&repeatChanged;
    const result={scenarioId,version,browser:browser.version(),memory:memory.report(),endHeap,
      motion:marks.at(-1)?.motion,missing,absent,loaded:loaded.size,dirty,revisions,repeatChanged,changed:country.changed,
      editTimes:country.events.map(s=>Math.round(s.inputToSettled)),pageErrors,issue:country.issue,
      invalid,states:states.map(s=>s.label),failed:!!failed};
    console.log("PROCESS_RESULT",JSON.stringify(result));
    if(failed)process.exitCode=1;
    return {result,marks,samples};
  } finally {await context.close()}
}

async function main(){
  const options=parseArgs([...process.argv.slice(2),"--viewport","1536x864","--device-scale-factor","1.25","--runs","1","--suite","basic","--url-query","political_render_mode=auto"]);
  if(!["127.0.0.1","localhost"].includes(new URL(options.baseUrl).hostname))throw Error("This workload only drives localhost.");
  const { chromium }=await import("playwright");
  const sources=await loadClientSources();
  const report={viewport:options.viewport,dpr:options.deviceScaleFactor,runs:[]};
  const output=path.resolve(repoRoot,options.out);
  await mkdir(path.dirname(output),{recursive:true});
  for(const [scenarioId,version] of [["tno_1962","base"],["tno_1962","optimized"],["tno_1962","full"],["hoi4_1939","optimized"],["hoi4_1939","base"]]){
    console.log("PROCESS_START",JSON.stringify({scenarioId,version}));
    const browser=await chromium.launch({headless:true,args:["--disable-renderer-backgrounding","--disable-background-timer-throttling"]});
    let memory;
    try{
      memory=await monitorChromium(browser);
      report.runs.push(await measureRun(browser,options,scenarioId,version,sources[version],memory));
    }catch(error){
      console.error("PROCESS_ERROR",JSON.stringify({scenarioId,version,error:error.message,stack:error.stack?.slice(0,480)}));
      process.exitCode=1;
    }finally{await memory?.close();await browser.close()}
    await writeFile(output,JSON.stringify(report,null,2));
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error(error);process.exitCode=1});
