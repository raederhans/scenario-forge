import { mkdir, writeFile } from "node:fs/promises";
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
  if (!equal(await read(), first) || again.history.undo !== one.history.undo || again.revision !== one.revision || again.dirty !== one.dirty) issue.push("repeat");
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

// Sample the actual scene framebuffer after all matched timings and heap samples.
async function readCountryFramebuffer(page, scenarioId, run) {
  await page.mouse.move(1,1);
  await page.keyboard.press("0");
  await page.waitForFunction(() => Math.abs(globalThis.__interactionSampler.camera().k - 1) < 0.01, null, { timeout: 10000 });
  await waitUntilSettled(page, scenarioId);
  await page.locator("#paintModeVisualBtn").click();
  await page.locator("#toolFillBtn").click();
  const initial = await page.evaluate(() => globalThis.__scenarioForgeTestApi.history().undo);
  for(let i=0;i<initial && i<2;i++) {
    await page.locator("#undoBtn").click();
    await waitUntilSettled(page, scenarioId);
  }
  const xy = await page.evaluate(() => globalThis.__scenarioForgeTestApi.screenPointForLonLat(-100,39));
  const ready = await page.evaluate(xy=>{
    const canvas=document.getElementById("map-scene-canvas");
    const gl=canvas?.getContext("webgl2");
    if(!gl || !xy || canvas.width<440 || canvas.height<280) return false;
    const rect=canvas.getBoundingClientRect();
    const width=360,height=220;
    const x=Math.max(0,Math.min(canvas.width-width, Math.round((xy.x-rect.left)*canvas.width/rect.width-width/2)));
    const y=Math.max(0,Math.min(canvas.height-height, Math.round((rect.bottom-xy.y)*canvas.height/rect.height-height/2)));
    const raw=new Uint8Array(width*height*4);
    const draw=gl.drawArrays;
    const p=globalThis.__colorObservation={armed:false,restore:()=>{gl.drawArrays=draw;}};
    let scheduled=false;
    gl.drawArrays=function(...args) {
      const result=draw.apply(this,args);
      if(!scheduled && p.armed && p.input!=null) {
        scheduled=true;
        queueMicrotask(()=>{
          scheduled=false;
          if(!p.armed || p.input==null || canvas.style.display==="none") return;
          const submitted=performance.now()-p.input;
          if(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)) return;
          gl.readPixels(x,y,width,height,gl.RGBA,gl.UNSIGNED_BYTE,raw);
          const read=performance.now()-p.input;
          let pixels=0;
          const [r,g,b]=p.goal;
          for(let i=0;i<raw.length;i+=4) if(Math.abs(raw[i]-r)<=2 && Math.abs(raw[i+1]-g)<=2 && Math.abs(raw[i+2]-b)<=2 && raw[i+3]===255) pixels++;
          p.count++;
          p.max=Math.max(p.max,pixels);
          if(pixels>50 && !p.first) p.first={submitted,read,pixels,index:p.count};
          p.last={submitted,read,pixels};
        });
      }
      return result;
    };
    return true;
  },xy);
  if(!ready) return console.log("PIXEL_OBS",JSON.stringify({scenarioId,run,ready}));
  for (const [phase,color] of [["bulk","#e226a3"],["recolor","#207daa"],["undo","#e226a3"],["redo","#207daa"]]) {
    if(phase==="bulk"||phase==="recolor"){
      await page.locator("#customColor").fill(color);
      await page.mouse.move(xy.x,xy.y);
      await waitUntilSettled(page,scenarioId);
    }
    await page.evaluate(color=>{
      const p=globalThis.__colorObservation;
      Object.assign(p,{goal:color.slice(1).match(/../g).map(v=>parseInt(v,16)),armed:true,input:null,first:null,last:null,count:0,max:0});
      globalThis.addEventListener("pointerdown",e=>{p.input=e.timeStamp;},{capture:true,once:true});
    },color);
    if(phase==="bulk"||phase==="recolor"){
      await page.keyboard.down("Shift");
      try {await page.mouse.dblclick(xy.x,xy.y);}finally{await page.keyboard.up("Shift");}
    }else await page.locator("#"+phase+"Btn").click();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await waitUntilSettled(page,scenarioId);
    const sample=await page.evaluate(async color=>{
      const p=globalThis.__colorObservation;
      p.armed=false;
      const api=globalThis.__scenarioForgeTestApi;
      const {state,renderer}=await api.internals();
      const {scene}=renderer.getPoliticalIdRasterDiagnostics();
      const colors=Object.values(api.editedFeatureColors());
      return {first:p.first,last:p.last,max:p.max,count:p.count,correct:colors.length>500&&colors.every(c=>c===color),history:api.history(),revision:state.colorRevision,fail:scene.failure};
    },color);
    console.log("PIXEL_OBS",JSON.stringify({scenarioId,run,phase,initial,...sample}));
  }
  await page.evaluate(()=>globalThis.__colorObservation.restore());
}

async function measureRun(browser, options, scenarioId, run, pageErrors) {
  const [width, height] = options.viewport;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: options.deviceScaleFactor });
  try {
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
    const country = await measureCountryPaint(page, scenarioId);
    const { samples, pan, zoomSteps } = await exerciseRoutes(page, options, scenarioId);
    samples.push(await wheelAfterPaint(page, options, scenarioId));
    const pass2 = await exerciseRoutes(page, options, scenarioId);
    samples.push(...pass2.samples, await wheelAfterPaint(page, options, scenarioId));
    const probe = await page.evaluate(() => globalThis.__interactionProbe);
    if (probe.loafSupported) {
      for (const sample of samples) {
        sample.firstFeedbackFrame = firstFeedbackFrame(probe.loafs, sample);
        if (sample.kind !== "brush" || sample.start == null || sample.end == null) continue;
        sample.longFrames = summarizeLoafWindow(probe.loafs, sample.start, sample.end + 0.001);
      }
    }
    const politicalBackend = [...new Set(samples.map(sample => sample.backend))].join("/");
    const drag = summarizeLoafWindow(probe.loafs, pan.start, pan.end + 0.001);
    const panSettledMs = pan.invalid.length ? null : pan.settledMs;
    const zoomSettledMs = zoomSteps.map(sample => sample.invalid.length ? null : sample.settledMs);
    const invalid = samples.filter(sample => sample.invalid.length).map(({ route, invalid }) => ({ route, invalid }));
    if (country.issue.length) invalid.push({route:"country",invalid:country.issue});
    if (!probe.loafSupported) invalid.push({ route: "loaf", invalid: ["unsupported"] });
    const endHeap = await measureEndHeap(page);
    const diagnostics = await page.evaluate(async () => {
      const {renderer} = await globalThis.__scenarioForgeTestApi.internals();
      const {worker, scene} = renderer.getPoliticalIdRasterDiagnostics();
      return {worker, failure:scene.failure, frames:scene.frames, uploads:scene.textureUploads};
    });
    console.log("RESIDENCY",JSON.stringify({scenarioId,run,...diagnostics}));
    if (run === options.runs) await readCountryFramebuffer(page,scenarioId,run);
    if (run === options.runs && scenarioId === options.scenarios.at(-1)) await compareIdInterpolation(page);
    if(diagnostics.failure) invalid.push({route:"scene",invalid:[diagnostics.failure]});
    return {
      scenarioId, run, country, politicalBackend, initialResources, endHeap,
      firstFrameMs: probe.firstFramePainted,
      viewableMs: probe.viewable,
      editableMs: probe.editable,
      settledMs: probe.settled,
      tail: probe.loafSupported ? tail : {}, zoomSettledMs, samples, invalid,
      drag: { longestFrameMs: pan.invalid.length || !drag.count ? null : drag.maxMs,
        longFrameCount: pan.invalid.length || !probe.loafSupported ? null : drag.count, wallMs: pan.inputMs },
      panSettledMs, pageErrors,
    };
  } finally {
    await context.close();
  }
}


// The drawing programs share one throwaway context. Only each candidate
// fragment shader differs. Readback and timing below are outside all gestures.

// The drawing programs share one throwaway context. Only each candidate
// fragment shader differs. Readback and timing below are outside all gestures.
async function compareIdInterpolation(page) {
  const stats = await page.evaluate(async variants => {
    const {createPoliticalIdRasterGpu} = await import("/js/core/renderer/political_id_raster_gpu.js");
    const canvas = document.createElement("canvas"), w=896, h=512;
    canvas.width=w; canvas.height=h;
    const gl = canvas.getContext("webgl2",{alpha:true,antialias:false,premultipliedAlpha:true,depth:false,stencil:false});
    if(!gl)throw Error("No WebGL2 for A/B");
    let refShaders=0;
    const fixture=reference=>new Proxy(gl,{get(target,name){
      if(name==="getParameter" && reference===null) return key=>key===target.MAX_TEXTURE_SIZE ? 1000 : target.getParameter(key);
      if(name==="shaderSource")return (shader,src)=>{
        if(target.getShaderParameter(shader,target.SHADER_TYPE)===target.FRAGMENT_SHADER){
          refShaders++;if(reference!==null)src=reference;
        }
        target.shaderSource(shader,src);
      };
      const value=Reflect.get(target,name,target);
      return typeof value==="function"?value.bind(target):value;
    }});
    let programs=[];
    try{
      programs.push(createPoliticalIdRasterGpu({gl}));
      for (const reference of Object.values(variants)) programs.push(createPoliticalIdRasterGpu({gl:fixture(reference)}));
      const transforms=[{}, {a:0.87,d:0.87,e:51.25,f:24.625},{a:1.175,d:1.175,e:-61.5,f:-55.25},
        {a:2.356,d:2.356,e:-455.625,f:-320.85},{a:1,d:1,e:0.35,f:0.4},
        {a:0.58,d:0.58,b:0.21,c:-0.21,e:121.3,f:-26.9}];
      const result=[];
      for(const [revision,style,n] of [[1,"small",97],[2,"regions",24157],[3,"mixed",14777],[4,"flat",2001]]){
        const palette=new Uint8Array(n*4);
        for(let i=1;i<n;i++)palette.set([(i*59)%256,(i*151)%256,(i*43)%256,i%11?255:116],4*i);
        const tiles=[];
        for(let tile=0;tile<2;tile++){
          const width=w/2,originX=width*tile,height=h;
          const codes=new Uint32Array(width*height),edgeIds=[],edgeWeights=[];
          for(let y=0;y<height;y++)for(let x=0;x<width;x++){
            const col=x+originX,index=y*width+x, size=style==="mixed"?4:38;
            const key=(Math.floor((col+0.2*y)/size)+23*Math.floor(y/size));
            let id=style==="flat"?1147:((key*233)%n);
            if(style==="small" && col===447 && y<140 || style!=="flat"&&style!=="small"&&(col+3*y)%(style==="mixed"?19:101)===0){
              const edge=edgeIds.length;
              edgeIds.push(2,id,(id+197)%n);edgeWeights.push(0,0.25,0.75);
              id=(0x80000000|edge)>>>0;
            }
            codes[index]=id;
          }
          tiles.push({originX,originY:0,width,height,codes,edgeIds:new Uint32Array(edgeIds),edgeWeights:new Float32Array(edgeWeights)});
        }
        for(const p of programs)p.setFrame({tiles,palette,revision});
        const draw=(p,transform)=>{
          gl.disable(gl.SCISSOR_TEST);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
          p.drawLayer({width:w,height:h,transform});
        };
        const differences=programs.map(()=>0),maxError=programs.map(()=>0);
        let nonzero=0;
        for(const transform of transforms){
          const pixels=programs.map(p=>{draw(p,transform);return p.readPixelsForValidation()});
          for(let i=0;i<pixels[0].length;i++){
            for(let w=1;w<pixels.length;w++){
              const err=Math.abs(pixels[0][i]-pixels[w][i]);
              if(err){differences[w]++;maxError[w]=Math.max(maxError[w],err)}
            }
            if(i%4===3&&pixels[0][i])nonzero++;
          }
        }
        const times=programs.map(()=>[]),out=new Uint8Array(4);
        for(let round=0;round<12;round++)for(let s=0;s<programs.length;s++){
          const which=(s+round)%programs.length;
          const t=performance.now();
          for(let i=0;i<3;i++)draw(programs[which],transforms[(i+round)%5]);
          gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,out);
          if(round>1)times[which].push((performance.now()-t)/3);
        }
        const medians=times.map(s=>{s.sort((a,b)=>a-b);return +((s[4]+s[5])/2).toFixed(2)});
        result.push({style,names:["current",...Object.keys(variants)],refShaders,pixels:w*h*transforms.length,nonzero,differences,maxError,medians,error:gl.getError()});
      }
      return result;
    } finally {
      for(const p of programs)p.dispose();
      canvas.width=0;canvas.height=0;
    }
  },{"previous":"#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp usampler2D;\nprecision highp sampler2D;\nuniform usampler2D codes;\nuniform usampler2D edgeIds;\nuniform sampler2D edgeWeights;\nuniform sampler2D palette;\nin vec2 tilePixel;\nuniform int smoothColors;\nuniform int edgeWidth;\nuniform int paletteWidth;\nuniform vec2 sampleOffset;\nout vec4 color;\nivec2 address(uint offset, int width) {\n  return ivec2(int(offset % uint(width)), int(offset / uint(width)));\n}\nvec4 paint(uint code) {\n  vec4 rgba = texelFetch(palette, address(code, paletteWidth), 0);\n  return vec4(rgba.rgb * rgba.a, rgba.a);\n}\nvec4 resolve(ivec2 pixel) {\n  uint code = texelFetch(codes, pixel, 0).r;\n  if ((code & 0x80000000u) == 0u) {\n    return paint(code);\n  }\n  uint start = code & 0x7fffffffu;\n  uint count = texelFetch(edgeIds, address(start, edgeWidth), 0).r;\n  vec4 mixed = vec4(0.0);\n  for (uint i = 1u; i <= count; i++) {\n    ivec2 at = address(start + i, edgeWidth);\n    uint id = texelFetch(edgeIds, at, 0).r;\n    float coverage = texelFetch(edgeWeights, at, 0).r;\n    mixed += paint(id) * coverage;\n  }\n  // RGB is premultiplied by coverage, as required by the canvas compositor.\n  return mixed;\n}\nvoid main() {\n  if (smoothColors == 0) { color = resolve(ivec2(floor(tilePixel + sampleOffset))); return; }\n  vec2 sampleAt = tilePixel + (sampleOffset - vec2(0.5));\n  ivec2 base = ivec2(floor(sampleAt));\n  vec2 weight = fract(sampleAt);\n  color = mix(mix(resolve(base), resolve(base + ivec2(1, 0)), weight.x),\n    mix(resolve(base + ivec2(0, 1)), resolve(base + ivec2(1, 1)), weight.x), weight.y);\n}","narrow":null});
  for(const v of stats)console.log("INTERPOLATION",JSON.stringify(v));
  if(stats.some(v=>!v.nonzero||v.differences.some(Boolean)||v.error||v.refShaders!==v.names.length-1))throw Error("GPU interpolation mismatch");
}

async function traceGestures(page, options, scenarioId) {
  // Local, disposable headless page. Timings from the profiler are diagnostic only.
  const session = await page.context().newCDPSession(page);
  await page.evaluate(async () => {
    const {state} = await globalThis.__scenarioForgeTestApi.internals();
    const sampler = globalThis.__interactionSampler;
    const begin = sampler.begin, finish = sampler.finish;
    const readStats = () => {
      const s = state.renderPerfMetrics || {};
      const frame = state.renderPassCache?.lastFrame || {};
      return { phase:state.renderPhase, mode:frame.frameMode, total:Math.round(frame.totalMs),
        passes:Object.entries(frame.timings || {}).filter(([,ms])=>Number.isFinite(ms)&&ms>2).map(([name,ms])=>[name,Math.round(ms)]).sort((a,b)=>b[1]-a[1]).slice(0,6),
        reason:s.renderBoundaryReasons?.lastScheduledReason, dirty:state.dirtyRevision,
        deferred:s.politicalPatchOverlayDeferred?.reason,
        preview:s.politicalPatchOverlayPaint?.renderedCount,
        hit:s.interactionHitResolvedPath?.targetType, water:state.selectedWaterRegionId, waterPreview:s.brushWaterPreview?.painted, waterMs:Math.round(s.brushWaterPreview?.durationMs),
        rev:state.colorRevision, pathSize:state.renderPassCache?.politicalPathCache?.size };
    };
    let raf, previous, frames, start;
    sampler.begin = function(kind) {
      frames = []; start=performance.now(); previous=null;
      if (kind === "brush" || kind === "zoom" || kind === "pan") {
        const snapshot = () => {
          const frame=state.renderPassCache?.lastFrame;
          const dt=performance.now()-start;
          if (previous!==frame && frames.length<60) {
            frames.push({at:Math.round(dt), ...readStats()});
            previous=frame;
          }
          raf=requestAnimationFrame(snapshot);
        };
        snapshot();
      }
      return begin(kind);
    };
    sampler.finish = function() {
      if(raf) cancelAnimationFrame(raf);
      return {...finish(), traceFrames:frames};
    };
    return true;
  });
  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval",{interval:1000});
  const startA = await page.evaluate(()=>performance.now());
  await session.send("Profiler.start");
  const startB = await page.evaluate(()=>performance.now());
  let result;
  try {
    const country = options.traceRaster && await measureCountryPaint(page,scenarioId);
    result = await exerciseRoutes(page, options, scenarioId);
    if(country){
      result.country = country;
      result.samples.push(await wheelAfterPaint(page, options, scenarioId));
    }
  }
  finally {
    const endA = await page.evaluate(()=>performance.now());
    const {profile} = await session.send("Profiler.stop");
    await session.detach();
    console.log("TRACE_ANCHORS", {startA,startB,endA,cpuMs:(profile.endTime-profile.startTime)/1000});
    if (result) {
      const byId=new Map(profile.nodes.map(n=>[n.id,n])), parents=new Map();
      for (const n of profile.nodes) for(const c of n.children||[]) parents.set(c,n.id);
      let at = endA - (profile.endTime-profile.startTime)/1000;
      const samples=profile.samples.map((id,i)=>{let dt=profile.timeDeltas[i]/1000;at+=dt;return {at,dt,id}});
      const describe = id => {
        const f=byId.get(id)?.callFrame || {};
        return (f.functionName || "?")+"@"+(f.url||"").split("/").pop()+":"+(f.lineNumber+1);
      };
      function show(row,phase,lo,hi){
        const charge=new Map(), self=new Map();let used=0;
        for (const s of samples) {
          const ms=Math.max(0,Math.min(hi,s.at)-Math.max(lo,s.at-s.dt));if(!ms) continue;
          used+=ms; self.set(s.id,(self.get(s.id)||0)+ms);
          for(let id=s.id;id;id=parents.get(id))charge.set(id,(charge.get(id)||0)+ms);
        }
        const top=(m,n)=>[...m].sort((a,b)=>b[1]-a[1]).slice(0,n).map(([id,ms])=>[describe(id),Math.round(ms)]);
        console.log("PROFILE",JSON.stringify({scenarioId,route:row.route,backend:options.traceRaster?"auto":"vector",phase,cost:Math.round(used),self:top(self,13),total:top(charge,28)}));
      }
      for(const event of result.country?.events || []) {
        const row={route:event.phase};
        show(row,"first",event.paintStart,event.paintStart+Math.min(175,event.inputToSettled));
        if(["repeat","first-country"].includes(event.phase)) show(row,"total",event.paintStart,event.paintStart+event.inputToSettled);
      }
      for(const row of result.samples) {
        if(!["zoom","pan","brush"].includes(row.kind)) continue;
        if(row.kind === "brush" || row.firstFeedbackMs > 70 || row.route.endsWith("-return")){
          show(row,"preceding",row.start-180,row.start);
          if (row.dispatchDelayMs>50) show(row,"dispatch",row.start,row.start+row.dispatchDelayMs);
          show(row,"first",row.start-12,row.start+row.firstFeedbackMs);
          console.log("PRESENT",JSON.stringify({scenarioId,route:row.route,backend:options.traceRaster?"auto":"vector",delay:row.firstFeedbackMs,frames:row.traceFrames.slice(0,row.kind==="brush"?30:5)}));
        }
        if(row.kind==="brush"||row.route.includes("cross-")||row.route==="below-return") show(row,"settle",row.end,row.end+row.settledMs);
        if(row.kind==="brush"||row.kind==="pan"||row.route.startsWith("continuous")) show(row,"during",row.start,row.end);
      }
    }
  }
  return result;
}

async function verifyBrowserSave(page) {
  const result = await page.evaluate(async () => {
    const api = globalThis.__scenarioForgeTestApi;
    const { state } = await api.internals();
    let ownerURL = performance.getEntriesByType("resource").map(r=>r.name)
      .find(u=>new URL(u).pathname.endsWith("/js/core/autosave_manager.js"));
    if (!ownerURL) ownerURL = new URL("js/core/autosave_manager.js", document.baseURI).href;
    if (new URL(ownerURL).origin !== location.origin) throw new Error("unexpected module origin");
    const { startAutosave } = await import(ownerURL);
    const appState = await import(new URL("state.js",ownerURL).href);
    if(state!==appState.state || !state.isDirty) throw new Error("Invalid autosave fixture "+JSON.stringify([location.pathname,ownerURL,state===appState.state,state.isDirty]));
    const stubPage = Object.assign(new EventTarget(),{visibilityState:"hidden"});
    let writes=0;
    const manager = startAutosave({page:stubPage,onHistoryChange:()=>writes++});
    try {
      const hide=()=>stubPage.dispatchEvent(new Event("visibilitychange"));
      const before=performance.now();
      hide();
      const first=(await manager.listHistory()).find(record=>record.scenarioId===state.activeScenarioId);
      if(!first?.payload) throw new Error("Missing automatic snapshot");
      const ready=performance.now();
      const stored=JSON.parse(await first.payload.text());
      const matches=JSON.stringify(stored.visualOverrides)===JSON.stringify(state.visualOverrides);
      const repeated=performance.now();
      for(let i=0;i<30;i++) hide();
      const again=(await manager.listHistory()).find(record=>record.scenarioId===state.activeScenarioId);
      const check=performance.now(), repeatedCount=writes;
      await manager.saveSnapshot("probe");
      const snap=(await manager.listHistory()).find(record=>record.note==="probe");
      if (!snap) throw new Error("Missing manual snapshot");
      await manager.deleteSnapshot(snap);
      const deleting=manager.deleteSnapshot(first);
      hide();
      await deleting;
      const final=await manager.listHistory();
      const ok=final.find(r=>r.scenarioId===state.activeScenarioId);
      const priorWrites = writes;
      const { LegendManager } = await import(new URL("legend_manager.js",ownerURL).href);
      const revision=state.dirtyRevision;
      const old=LegendManager.getControlState(state);
      const target={opacity:old.opacity===0.5?0.7:0.5,width:300,xRatio:0.4,yRatio:0.6};
      LegendManager.updateControlState(state,target);
      hide();hide();
      const changed=(await manager.listHistory()).find(r=>r.scenarioId===state.activeScenarioId);
      const legend=JSON.parse(await changed.payload.text()).legendControl;
      const legendSaved=Object.entries(target).every(([k,v])=>legend[k]===v)&&revision===state.dirtyRevision&&writes===priorWrites+1;
      return {writes:priorWrites,legend,legendSaved,repeatedCount,matches, bytes:first.payload.size, ms:Math.round(ready-before),
        repeatMs:Math.round(check-repeated), repeated:again?.savedAt===first.savedAt,
        replaced:!!ok && ok.savedAt>=first.savedAt && final.every(r=>r.scenarioId!==snap.scenarioId)};
    } finally { manager.dispose(); }
  });
  console.log("AUTOSAVE_RESULT",JSON.stringify(result));
  if (!result.legendSaved || !result.matches || !result.replaced || !result.repeated || result.repeatedCount!==1 || result.writes!==5) throw new Error("Autosave regression");
}
async function measureVectorTask(browser, options, scenarioId, run, pageErrors) {
  const [width, height] = options.viewport;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: options.deviceScaleFactor });
  try {
    await context.addInitScript(installProbe);
    await context.addInitScript(() => performance.setResourceTimingBufferSize(3000));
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
    const { samples, pan, zoomSteps, country } = await traceGestures(page, options, scenarioId);
    const probe = await page.evaluate(() => globalThis.__interactionProbe);
    if (probe.loafSupported) {
      for (const sample of samples) {
        sample.firstFeedbackFrame = firstFeedbackFrame(probe.loafs, sample);
        if (sample.kind !== "brush" || sample.start == null || sample.end == null) continue;
        sample.longFrames = summarizeLoafWindow(probe.loafs, sample.start, sample.end + 0.001);
      }
    }
    const politicalBackend = [...new Set(samples.map(sample => sample.backend))].join("/");
    const drag = summarizeLoafWindow(probe.loafs, pan.start, pan.end + 0.001);
    const panSettledMs = pan.invalid.length ? null : pan.settledMs;
    const zoomSettledMs = zoomSteps.map(sample => sample.invalid.length ? null : sample.settledMs);
    const invalid = samples.filter(sample => sample.invalid.length).map(({ route, invalid }) => ({ route, invalid }));
    if(country?.issue.length) invalid.push({route:"country",invalid:country.issue});
    if (!probe.loafSupported) invalid.push({ route: "loaf", invalid: ["unsupported"] });
    const endHeap=await measureEndHeap(page);
    await verifyBrowserSave(page);
    return {
      scenarioId, run, politicalBackend, initialResources, endHeap,
      firstFrameMs: probe.firstFramePainted,
      viewableMs: probe.viewable,
      editableMs: probe.editable,
      settledMs: probe.settled,
      tail: probe.loafSupported ? tail : {}, zoomSettledMs, samples, invalid,
      drag: { longestFrameMs: pan.invalid.length || !drag.count ? null : drag.maxMs,
        longFrameCount: pan.invalid.length || !probe.loafSupported ? null : drag.count, wallMs: pan.inputMs },
      panSettledMs, pageErrors,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const options = parseArgs([...process.argv.slice(2), "--viewport", "1536x864", "--device-scale-factor", "1.25", "--runs", "2", "--suite", "basic", "--url-query", "political_render_mode=auto"]);
  if (options.help) {
    console.log(`用法：node tools/perf/interaction_probe.mjs [选项]
需先运行 python tools/dev_server.py --port <端口>，本脚本不启动服务。
  --base-url <地址>      默认 MAPCREATOR_BASE_URL 或 http://127.0.0.1:<MAPCREATOR_DEV_PORT 或 8810>
  --scenarios <列表>    默认 blank_base,modern_world,hoi4_1936,hoi4_1939,tno_1962
  --viewport <宽x高>    CSS 像素，默认 1600x900
  --device-scale-factor <倍率>    设备像素比，默认 1，示例 1.25
  --suite basic|full   默认 basic，full 增加反向缩放、悬停、点选、框选、套索和画笔
  --clicks <次数>       完整模式点选次数，默认 30
  --warmups <次数>      每剧本丢弃的预热轮次，默认 0
  --runs <次数>         默认 1
  --tail-ms <毫秒>      默认 30000
  --url-query <查询串>  默认空，例如 political_render_mode=raster
  --gpu true|false     默认 true
  --out <路径>         默认 .runtime/reports/generated/perf-interaction/interaction-<ISO时间去掉冒号>.json，相对仓库根
  --help               打印用法并退出`);
    return;
  }
  const args = ["--disable-renderer-backgrounding", "--disable-background-timer-throttling"];
  if (options.gpu) {
    args.push("--enable-gpu", "--ignore-gpu-blocklist");
    if (process.platform === "win32") args.push("--use-angle=d3d11");
  }
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true, args });
  const report = {
    generatedAt: new Date().toISOString(), baseUrl: options.baseUrl,
    urlQuery: options.urlQuery, gpu: options.gpu, tailMs: options.tailMs,
    browser: browser.version(), viewport: options.viewport, deviceScaleFactor: options.deviceScaleFactor,
    suite: options.suite, clicks: options.clicks, warmups: options.warmups,
    runs: [], scenarios: {},
  };
  try {
    for (const scenarioId of options.scenarios) {
      const successfulRuns = [];
      for (let run = 1 - options.warmups; run <= options.runs; run += 1) {
        const pageErrors = [];
        try {
          const result = await measureRun(browser, options, scenarioId, run, pageErrors);
          result.warmup = run <= 0;
          if (result.invalid.length || pageErrors.length) process.exitCode = 1;
          report.runs.push(result);
          successfulRuns.push(result);
        } catch (error) {
          console.error("COUNTRY_CATCH", error.stack);
          report.runs.push({ scenarioId, run, warmup: run <= 0, error: error.message, pageErrors });
          process.exitCode = 1;
        }
      }
      report.scenarios[scenarioId] = aggregateScenario(successfulRuns);
    }
    for (const scenarioId of options.scenarios) {
      const errors=[];
      const trace = await measureVectorTask(browser,{...options,suite:"full",urlQuery:"political_render_mode=vector",clicks:3},scenarioId,1,errors);
      console.log("VECTOR_CHECK",JSON.stringify({scenarioId,backend:trace.politicalBackend, errors,invalid:trace.invalid, samples:trace.samples.length,slow:trace.samples.filter(s=>s.firstFeedbackMs>70).map(s=>[s.route,Math.round(s.firstFeedbackMs),Math.round(s.dispatchDelayMs)]),end:trace.samples.at(-1)?.resources}));
      if(trace.invalid.length || errors.length || trace.politicalBackend!=="vector")process.exitCode=1;
    }
  } finally {
    await browser.close();
  }
  const output = path.resolve(repoRoot, options.out);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(buildMarkdownTable(report));
  // Matched high-DPI experiment for #584, only on the measurements branch.
  console.log("DPR comparison", report.viewport, report.deviceScaleFactor, report.browser);
  for (const run of report.runs) {
    console.log("MEASURE", JSON.stringify({
      id: run.scenarioId, run: run.run, error: run.error, pageErrors: run.pageErrors,
      invalid: run.invalid, heap: run.endHeap, start: run.initialResources, end: run.samples?.at(-1)?.resources,
    }));
    for (const sample of run.samples || []) {
      if (!["zoom", "pan", "brush"].includes(sample.kind)) continue;
      const { firstFeedbackFrame: frame, metrics: m } = sample;
      console.log("GESTURE", JSON.stringify({
        id: run.scenarioId, run: run.run, route: sample.route, response: sample.firstFeedbackMs,
        dispatch: sample.dispatchDelayMs, settled: sample.settledMs, p95: distribution(sample.frameGapsMs).p95,
        max: Math.max(0, ...sample.frameGapsMs), frame, source: sample.feedbackSource, count: sample.editedIds.length,
        firstPixel: m.fillPatchInputToFirstPixelMs?.durationMs, rank: m.interactionHitRankDuration?.durationMs,
        merge: m.chunkMergeMs?.durationMs, load: m.chunkLoadMs?.durationMs, exact: m.settleExactRefreshPhaseBreakdown?.durationMs,
        published: sample.ledgers.at(-1)?.frameModes, pressure: sample.resources.pressure, bytes: sample.resources.estimatedBytes,
      }));
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
