// Reproducible inputs for the existing perf:interaction probe. Keep setup and
// fixture resets outside the sampled windows, on a fresh browser context per run.
export async function waitUntilSettled(page, scenarioId) {
  await page.waitForFunction(expected => {
    const status = globalThis.__scenarioForgeTestApi?.status();
    if (status?.bootError) throw new Error(status.bootError);
    if (!status?.settled || !status.editable || globalThis.__interactionSampler?.chunksPending) return false;
    if (status.scenarioId !== expected) throw new Error(`Expected ${expected}, loaded ${status.scenarioId}`);
    return true;
  }, scenarioId, { polling: 50, timeout: 300000 });
}

export function invalidReasons(sample, scenarioId) {
  const errors = [];
  const { kind, firstFeedbackMs, camera, startCamera, expectedBackend, backend } = sample;
  if (sample.scenarioId !== scenarioId) errors.push("wrong-scenario");
  if (["raster", "vector"].includes(expectedBackend) && backend !== expectedBackend) errors.push("backend-mismatch");
  if (sample.missing.length) errors.push("missing-required-chunks");
  if (sample.overflow) errors.push("trace-overflow");
  if (sample.start == null || sample.end == null || sample.inputMs < 0) errors.push("missing-input");
  if (!Number.isFinite(firstFeedbackMs) || firstFeedbackMs < 0) errors.push("missing-feedback");
  if (kind === "pan" && Math.hypot(camera.x - startCamera.x, camera.y - startCamera.y) < 1) errors.push("stationary-pan");
  if (kind === "zoom" && (Math.abs(camera.k - sample.target) > 0.02
    || !sample.wheelFeedbackMs.length || sample.wheelFeedbackMs.at(-1) == null)) errors.push("zoom-not-presented");
  if (kind === "hover" && !sample.hoveredId) errors.push("missing-hover");
  if (kind === "click") {
    if (!sample.selectedId || !sample.country || sample.selectedId !== sample.expectedId) errors.push("unexpected-hit");
    if (!Number.isFinite(sample.hitMs) || sample.hitMs < 0) errors.push("missing-hit-time");
    if (!Number.isFinite(sample.sidebarMs)) errors.push("missing-sidebar");
  }
  if (kind === "rect" || kind === "lasso") {
    if (!sample.ids.length || !sample.knownIds || new Set(sample.ids).size !== sample.ids.length
      || sample.releaseToSelectionMs == null) errors.push("invalid-selection");
  }
  if (kind === "brush" && (!sample.editedIds.length || !sample.dirty)) errors.push("missing-edits");
  if (sample.historyDelta !== (kind === "brush" ? 1 : 0)) errors.push("unexpected-history");
  if (["pan", "rect", "lasso", "brush"].includes(kind) && !sample.frameGapsMs.length) errors.push("missing-frames");
  return errors;
}

// Chromium divides the injected Playwright wheel delta by the emulated
// device scale. D3's zoom calculation consumes the resulting CSS pixels.
export function wheelInCssPixels(page, deltaY, deviceScaleFactor = 1) {
  return page.mouse.wheel(0, deltaY * deviceScaleFactor);
}

export async function exerciseRoutes(page, options, scenarioId) {
  const samples = [];
  const point = async (lon, lat) => {
    const xy = await page.evaluate(([x, y]) => globalThis.__scenarioForgeTestApi.screenPointForLonLat(x, y), [lon, lat]);
    if (!xy) throw new Error(`Cannot project ${lon},${lat}`);
    return xy;
  };
  const move = ({ x, y }) => page.mouse.move(x, y);
  const reset = async () => {
    await page.mouse.move(1, 1);
    await page.keyboard.press("0");
    await page.waitForFunction(() => Math.abs(globalThis.__interactionSampler.camera().k - 1) < 0.01, null, { timeout: 10000 });
    await waitUntilSettled(page, scenarioId);
  };
  const begin = kind => page.evaluate(value => globalThis.__interactionSampler.begin(value), kind);
  const finish = async (route, extra = {}) => {
    // Hover and deferred inspector work may not be pending yet at dispatch.
    // On timeout retain the observation as invalid and continue other routes.
    await page.waitForFunction(() => globalThis.__interactionSampler.feedback, null, { timeout: 3000 })
      .catch(error => { if (error.name !== "TimeoutError") throw error; });
    await waitUntilSettled(page, scenarioId);
    const sample = { route, ...extra, ...await page.evaluate(() => globalThis.__interactionSampler.finish()) };
    sample.invalid = invalidReasons(sample, scenarioId);
    samples.push(sample);
    return sample;
  };
  const wheelTo = async target => {
    const { k, step } = await page.evaluate(() => ({
      k: globalThis.__interactionSampler.camera().k, step: globalThis.__interactionSampler.wheelCount,
    }));
    await wheelInCssPixels(page, -500 * Math.log2(target / k), options.deviceScaleFactor);
    await page.waitForFunction(({ target, step }) => {
      const probe = globalThis.__interactionSampler;
      return probe.wheelCount > step && Math.abs(probe.camera().k - target) < 0.02 && probe.lastWheelPresented;
    }, { target, step }, { timeout: 10000 });
  };
  const zoom = async (route, target) => {
    await move(await point(10, 50));
    await begin("zoom");
    await wheelTo(target);
    return finish(route, { target });
  };
  const drag = async (kind, points, modifiers = []) => {
    await move(points[0]);
    for (const key of modifiers) await page.keyboard.down(key);
    await begin(kind);
    await page.mouse.down();
    for (const xy of points.slice(1)) {
      await move(xy);
      if (kind === "pan") await page.waitForTimeout(16);
    }
    await page.mouse.up();
    for (const key of modifiers.reverse()) await page.keyboard.up(key);
    return finish(kind);
  };
  const line = (start, dx, dy, count) => Array.from({ length: count + 1 }, (_, i) =>
    ({ x: start.x + dx * i / count, y: start.y + dy * i / count }));

  await reset();
  const zoomSteps = [];
  for (let i = 1; i <= 3; i++) zoomSteps.push(await zoom("zoom-step-" + i, 2 ** (0.8 * i)));
  const box = await page.locator("#mapContainer").boundingBox();
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const pan = await drag("pan", line(center, -Math.min(400, box.width * 0.42), 80, 20));
  if (options.suite === "full") {
    await reset();
    await zoom("threshold-start", 2.8);
    for (const [route, peak] of [["below", 2.45], ["cross", 3.2]]) {
      await zoom(route + "-out", peak);
      await zoom(route + "-return", 2.8);
      // Reverse during the first gesture's settle window, not after exact paint.
      await begin("zoom");
      await wheelTo(peak);
      await page.waitForFunction(() => globalThis.__interactionSampler.phase === "settling", null, { timeout: 10000 });
      await wheelTo(2.8);
      await finish(route + "-interrupt", { target: 2.8, peak });
    }
    await begin("zoom");
    for (let i = 0; i < 12; i++) {
      await wheelInCssPixels(page, -24, options.deviceScaleFactor);
      await page.waitForTimeout(16);
    }
    const target = 2.8 * 2 ** (12 * 24 / 500);
    await page.waitForFunction(k => Math.abs(globalThis.__interactionSampler.camera().k - k) < 0.03, target, { timeout: 10000 });
    await finish("continuous-zoom", { target });
    await reset();
    await page.locator("#toolSelectBtn").click();
    const locations = [[-100, 39], [10, 50], [-48, -16]];
    const initial = await page.evaluate(() => globalThis.__scenarioForgeTestApi.selection().selectedInspectorCountryCode);
    if (["USA", "US"].includes(initial)) locations.push(locations.shift());
    for (let i = 0; i < options.clicks; i++) {
      const xy = await point(...locations[i % locations.length]);
      await begin("hover");
      await move(xy);
      const hover = await finish("hover");
      await begin("click");
      await page.mouse.click(xy.x, xy.y);
      await finish(i === 0 ? "click-first" : "click-warm", { expectedId: hover.hoveredId });
    }
    for (const kind of ["rect", "lasso"]) {
      await page.evaluate(() => globalThis.__interactionSampler.clearSelection());
      await waitUntilSettled(page, scenarioId);
      const p = await point(10, 50);
      if (kind === "rect") {
        await drag(kind, line({ x: p.x - 45, y: p.y - 35 }, 90, 70, 24), ["ControlOrMeta"]);
      } else {
        const rx = Math.min(540, 0.45 * box.width), ry = Math.min(270, 0.42 * box.height);
        await drag(kind, Array.from({ length: 513 }, (_, i) => ({
          x: center.x + rx * Math.cos(i * Math.PI / 256), y: center.y + ry * Math.sin(i * Math.PI / 256),
        })), ["ControlOrMeta", "Shift"]);
      }
    }
    await page.evaluate(() => globalThis.__interactionSampler.clearSelection());
    await page.locator("#paintModeVisualBtn").click();
    await page.locator("#toolFillBtn").click();
    await page.locator("#customColor").fill("#e226a3");
    await page.locator("#brushModeBtn").click();
    await waitUntilSettled(page, scenarioId);
    const p = await point(10, 50);
    await drag("brush", line({ x: p.x - 40, y: p.y }, 120, -8, 48));
  }
  return { samples, pan, zoomSteps };
}
