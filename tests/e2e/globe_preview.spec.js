const { test, expect } = require("@playwright/test");
const {
  collectPageErrors, colorShareInPng, fillAt, openApp, pixelChangeShare,
  screenPoint, selectFillTool, waitForSettled, zoomTo,
} = require("./golden/golden-support");

function editorState(page) {
  return page.evaluate(() => {
    const api = window.__scenarioForgeTestApi;
    const { scenarioId, viewport } = api.status();
    return { scenarioId, viewport, colors: api.editedFeatureColors(), history: api.history(), dirty: api.isDirty() };
  });
}

async function checkCountryPicker(page, panel) {
  const select = panel.locator("select.tt-target");
  await select.click();
  await expect.poll(() => select.evaluate(node => {
    const luminance = value => {
      const rgb = value.match(/[\d.]+/g).slice(0, 3).map(s => Number(s) / 255)
        .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    const ratios = [node, node.options[0], node.options[1]].map(element => {
      const style = getComputedStyle(element);
      const a = luminance(style.color), b = luminance(style.backgroundColor);
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    });
    return Math.min(...ratios);
  })).toBeGreaterThanOrEqual(4.5);
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
}

test("Bake Globe keeps edits and camera local to the preview and rebakes after undo", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  const scenarioId = "hoi4_1936";
  const hex = "#02f5cc";
  await openApp(page, { scenarioId });
  const point = await zoomTo(page, undefined, { scenarioId, steps: 2 });
  const before = await editorState(page);
  await selectFillTool(page, hex);
  await fillAt(page, point, { scenarioId });
  const edited = await editorState(page);
  expect(edited.history.undo).toBeGreaterThan(before.history.undo);

  const trigger = page.locator("#workspaceGlobeBtn");
  const preview = page.locator("#globePreview");
  const canvas = page.locator("#globeCanvas");
  const ready = async () => {
    await trigger.click();
    await expect(preview).toHaveAttribute("data-stage", "ready", { timeout: 30_000 });
    await expect(canvas).toBeFocused();
    return canvas.screenshot();
  };
  await trigger.click();
  await expect(preview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(trigger).toBeFocused();

  const initial = await ready();
  expect(await colorShareInPng(page, initial, hex)).toBeGreaterThan(0);
  const labels = preview.locator("#globeLabelsBtn");
  const marks = preview.locator("#globeAnnotations");
  await expect(labels).toHaveAttribute("aria-pressed", "true");
  await expect(marks).toBeVisible();
  await expect.poll(() => marks.evaluate(node => {
    const pixels = node.getContext("2d").getImageData(0, 0, node.width, node.height).data;
    return new Uint32Array(pixels.buffer).some(pixel => pixel !== 0);
  })).toBe(true);
  await labels.click();
  await expect(labels).toHaveAttribute("aria-pressed", "false");
  await expect(canvas).toBeFocused();
  await labels.click();
  await expect(labels).toHaveAttribute("aria-pressed", "true");
  const rect = await canvas.boundingBox();
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 240, y + 52, { steps: 10 });
  await page.mouse.up();
  expect(await pixelChangeShare(page, initial, await canvas.screenshot())).toBeGreaterThan(0.02);
  await page.mouse.wheel(0, -200);
  await expect(preview.locator(".globe-percent")).not.toHaveText("100%");
  for (let i = 0; i < 7; i++) await page.mouse.wheel(0, -240);
  await expect(preview.locator(".globe-percent")).toHaveText("2400%");
  await expect(preview.locator("#globeZoomIn")).toBeDisabled();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Home");
  await expect(preview.locator(".globe-percent")).toHaveText("100%");
  await expect(preview.locator("#globeZoomOut")).toBeDisabled();
  await labels.click();
  await page.locator("#globeBackBtn").click();
  await expect(trigger).toBeFocused();
  expect(await editorState(page)).toEqual(edited);

  await page.keyboard.press("Control+z");
  await waitForSettled(page, { scenarioId });
  expect((await editorState(page)).colors).toEqual(before.colors);
  const rebaked = await ready();
  await expect(labels).toHaveAttribute("aria-pressed", "true");
  expect(await colorShareInPng(page, rebaked, hex)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  expect((await editorState(page)).viewport).toEqual(before.viewport);
  expect(errors).toEqual([]);
});

test("country dossiers and territory edits share one project across both map views", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  const scenarioId = "tno_1962";
  await openApp(page, { scenarioId });
  const before = await editorState(page);
  const flat = page.locator(".map-stage .territory-tools");
  const click = (panel, action) => panel.locator('[data-action="' + action + '"]').click();
  const file = page.locator("#countryDossierTitle");
  const probe = await screenPoint(page);
  await page.locator("#workspaceTerritoryBtn").click();
  await expect(flat).toBeVisible();
  await page.mouse.click(probe.x, probe.y);
  await expect(file).toBeVisible();
  const australia = await file.innerText();
  await page.keyboard.press("Escape");
  await expect(file).toHaveCount(0);
  await click(flat, "edit");
  await page.mouse.click(probe.x, probe.y);
  await expect(flat.locator(".tt-name")).toHaveText(australia);
  // Western Australia has different scenario and geographic memberships.
  const district = flat.locator('[data-region^="district:"]').first();
  await expect(district).toBeVisible();
  await district.click();
  await expect(district).toHaveAttribute("aria-pressed", "true");
  await expect(flat.locator(".tt-count")).toContainText("2");
  await checkCountryPicker(page, flat);
  await flat.locator("select").selectOption("IBR");
  const overlay = page.locator("#map-svg .territory-preview-fill");
  await expect(overlay).toBeVisible();
  await expect(page.locator("#map-svg .territory-preview-outline")).toBeVisible();
  await expect(flat.locator(".tt-preview-count")).toContainText("2");
  expect(await editorState(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
  await expect(flat.locator(".tt-count")).toContainText("2");
  await district.click();
  await expect(flat.locator(".tt-count")).toContainText("0");
  await click(flat, "entire");
  await expect(flat.locator(".tt-count")).toContainText(/\d{2,}/);
  await click(flat, "paint");
  const painted = await editorState(page);
  expect(Object.keys(painted.colors).length).toBeGreaterThan(1);
  expect(painted.history.undo).toBe(before.history.undo + 1);
  await click(flat, "undo");
  expect((await editorState(page)).colors).toEqual(before.colors);
  await click(flat, "close");

  await page.locator("#workspaceGlobeBtn").click();
  const globe = page.locator("#globePreview");
  await expect(globe).toHaveAttribute("data-stage", "ready", { timeout: 30_000 });
  const canvas = globe.locator("#globeCanvas");
  const panel = globe.locator(".territory-tools");
  const box = await canvas.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  // Central Europe on the initial world view, well inside the visible disk.
  const dx = box.height * .044, dy = box.height * .335;
  await page.mouse.move(x + dx, y - dy);
  await expect(globe.locator("#globeHover")).toBeVisible();
  const country = await globe.locator("#globeHover strong").innerText();
  await page.mouse.click(x + dx, y - dy);
  await expect(file).toHaveText(country);
  await page.keyboard.press("Escape");
  await expect(file).toHaveCount(0);
  await expect(canvas).toBeFocused();
  await globe.locator("#globeTerritoryBtn").click();
  // Cancel before releasing the mouse. A late area selection must not reopen the tools.
  await page.keyboard.down("Control");
  await page.mouse.move(x + dx - 30, y - dy - 20);
  await page.mouse.down();
  await page.mouse.move(x + dx + 30, y - dy + 20, { steps: 3 });
  await expect(globe.locator(".globe-marquee")).toBeVisible();
  await page.keyboard.up("Control");
  await page.keyboard.press("Escape");
  await expect(globe.locator(".globe-marquee")).toHaveCount(0);
  await page.mouse.up();
  await expect(panel).toBeHidden();
  await globe.locator("#globeTerritoryBtn").click();
  await page.keyboard.down("Control");
  await page.mouse.move(x + dx - 29, y - dy - 17);
  await page.mouse.down();
  await page.mouse.move(x + dx + 29, y - dy + 20, { steps: 5 });
  await expect(globe.locator(".globe-marquee")).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(panel.locator(".tt-count")).toContainText(/\d{2,}/);
  await checkCountryPicker(page, panel);
  await panel.locator("select").selectOption("IBR");
  await expect(panel.locator(".tt-preview")).toBeVisible();
  await click(panel, "cancel-preview");
  await expect(panel.locator(".tt-preview")).toBeHidden();
  await expect(panel.locator(".tt-count")).toContainText(/\d{2,}/);
  await click(panel, "clear");
  await page.mouse.click(x + dx, y - dy);
  const region = panel.locator('[data-action="region"]').first();
  await expect(region).toBeVisible();
  await region.click();
  await expect(region).toHaveAttribute("aria-pressed", "true");
  await click(panel, "clear");
  await page.mouse.click(x + dx, y - dy);
  await page.mouse.click(x + dx - 11, y - dy - 4);
  await expect(panel.locator(".tt-count")).toContainText("2");
  const beforePreview = await editorState(page);
  await panel.locator("select").selectOption("IBR");
  await expect(panel.locator(".tt-preview-count")).toContainText("2");
  await page.keyboard.press("Escape");
  await expect(panel.locator(".tt-preview")).toBeHidden();
  await expect(panel.locator(".tt-count")).toContainText("2");
  await panel.locator("select").selectOption("IBR");
  await globe.locator("#globeZoomIn").click();
  expect(await editorState(page)).toEqual(beforePreview);
  await click(panel, "transfer");
  await expect(panel).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  await expect(globe.locator(".globe-percent")).toHaveText("125%");
  await expect(panel.locator(".tt-name")).not.toHaveText(country);
  const transferred = await editorState(page);
  expect(transferred.history.undo).toBe(before.history.undo + 1);
  expect(Object.keys(transferred.colors)).toHaveLength(2);
  await click(panel, "undo");
  await expect(panel).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  await expect(panel.locator(".tt-name")).toHaveText(country);
  await click(panel, "redo");
  await expect(panel).toHaveAttribute("aria-busy", "false", { timeout: 30_000 });
  await page.locator("#globeBackBtn").click();
  expect((await editorState(page)).colors).toEqual(transferred.colors);
  await page.keyboard.press("Control+z");
  await waitForSettled(page, { scenarioId });
  expect((await editorState(page)).colors).toEqual(before.colors);
  expect(errors).toEqual([]);
});

test("territory area selection adds, subtracts and reverses rings in both views without editing", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const scenarioId = "modern_world";
  await openApp(page, { scenarioId });
  const before = await editorState(page);
  const mouse = page.mouse;
  async function drag(points, finish = true) {
    await mouse.move(...points[0]);
    await mouse.down();
    for (const point of points.slice(1)) await mouse.move(...point, { steps: 5 });
    if (finish) await mouse.up();
  }
  async function exercise(root, x, y, radius) {
    const panel = root.locator(".territory-tools");
    const button = action => panel.locator('[data-action="' + action + '"]');
    const count = async () => Number((await panel.locator(".tt-count").innerText()).match(/\d+/)[0]);
    const box = [[x - radius, y - radius * .67], [x + radius, y + radius * .67]];
    const loop = [[x - radius * .92, y], [x + 2, y - radius * .6], [x + radius * .88, y],
      [x + 6, y + radius * .6], [x - radius * .92, y]];
    await button("rect").click();
    await drag(box);
    await expect.poll(count).toBeGreaterThan(2);
    const size = await count();
    await button("lasso").click();
    await drag(loop, false);
    await expect(root.locator(".selection-marquee-layer path, .globe-lasso path")).toBeVisible();
    await page.keyboard.press("Escape");
    await mouse.up();
    await expect(button("lasso")).toHaveAttribute("aria-pressed", "true");
    expect(await count()).toBe(size);
    await page.keyboard.down("Alt");
    await drag(loop);
    await page.keyboard.up("Alt");
    await expect.poll(count).toBeLessThan(size);
    expect(await count()).toBeGreaterThan(0);
    await drag(loop);
    await expect.poll(count).toBe(size);

    await button("clear").click();
    await expect(button("expand")).toBeDisabled();
    await mouse.click(x, y);
    await expect.poll(count).toBe(1);
    await panel.locator(".tt-target").selectOption("US");
    const preview = async () => Number((await panel.locator(".tt-preview-count").innerText()).match(/\d+/)[0]);
    await expect.poll(preview).toBe(1);
    await button("expand").click();
    await expect.poll(count).toBeGreaterThan(1);
    const first = await count();
    expect(await preview()).toBe(first);
    await button("expand").click();
    await expect.poll(count).toBeGreaterThan(first);
    await button("shrink").click();
    expect(await count()).toBe(first);
    await button("shrink").click();
    await expect(button("shrink")).toBeHidden();
    expect(await preview()).toBe(1);
    await button("cancel-preview").click();
    expect(await editorState(page)).toEqual(before);
    await page.keyboard.down("Space");
    await drag([[x, y], [x + 36, y + 32]]);
    await page.keyboard.up("Space");
    expect(await count()).toBe(1);
    await button("close").click();
  }
  const point = await screenPoint(page, [68, 34]);
  await page.locator("#workspaceTerritoryBtn").click();
  await page.locator('.map-stage .territory-tools [data-action="edit"]').click();
  await exercise(page.locator(".map-stage"), point.x, point.y, 26);
  expect((await editorState(page)).viewport).not.toEqual(before.viewport);
  await page.keyboard.press("0");
  await waitForSettled(page, { scenarioId });
  await page.locator("#workspaceGlobeBtn").click();
  const globe = page.locator("#globePreview");
  await expect(globe).toHaveAttribute("data-stage", "ready", { timeout: 30_000 });
  await globe.locator("#globeTerritoryBtn").click();
  const frame = await globe.locator("#globeCanvas").boundingBox();
  await exercise(globe, frame.x + frame.width / 2 + frame.height * .044, frame.y + frame.height * .186, 40);
  await globe.locator("#globeBackBtn").click();
  expect(errors).toEqual([]);
});

test("globe brush previews each drag, commits once, samples pending paint and survives rebaking", async ({ page }) => {
  test.setTimeout(150_000);
  const errors = collectPageErrors(page);
  await openApp(page, { scenarioId: "tno_1962" });
  const before = await editorState(page);
  await page.locator("#workspaceGlobeBtn").click();
  const globe = page.locator("#globePreview");
  const ready = () => expect(globe).toHaveAttribute("data-stage", "ready", { timeout: 30_000 });
  await ready();
  const canvas = globe.locator("#globeCanvas");
  const box = await canvas.boundingBox();
  const x = box.x + box.width / 2 + box.height * .044, y = box.y + box.height * .165;
  const panel = globe.locator(".globe-brush");
  const color = globe.locator("#globeBrushColor");
  const drag = async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 37, y + 19, { steps: 3 });
  };
  await globe.locator("#globePaintBtn").click();
  await color.fill("#02f5cc");
  await drag();
  await expect(globe.locator(".globe-brush-overlay")).toBeVisible();
  expect(await editorState(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(panel).toBeVisible();
  await expect(globe.locator(".globe-brush-overlay")).toBeHidden();
  expect(await editorState(page)).toEqual(before);
  await drag();
  await page.mouse.up();
  const painted = await editorState(page);
  expect(Object.keys(painted.colors).length).toBeGreaterThan(1);
  expect(painted.history.undo).toBe(before.history.undo + 1);
  await color.fill("#ff2277");
  await panel.locator('[data-action="sample"]').click();
  await page.mouse.click(x, y);
  await expect(color).toHaveValue("#02f5cc");
  await expect(panel.locator('[data-action="paint"]')).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("e");
  await page.mouse.click(x, y);
  const erased = await editorState(page);
  expect(Object.keys(erased.colors)).toHaveLength(Object.keys(painted.colors).length - 1);
  await page.keyboard.press("Control+z");
  expect((await editorState(page)).colors).toEqual(painted.colors);
  await page.keyboard.press("Control+y");
  expect((await editorState(page)).colors).toEqual(erased.colors);
  await ready();
  await expect(globe.locator(".globe-brush-overlay")).toBeHidden();
  await page.keyboard.press("b");
  await page.keyboard.down("Space");
  await drag();
  await page.mouse.up();
  await page.keyboard.up("Space");
  expect((await editorState(page)).colors).toEqual(erased.colors);
  await globe.locator("#globeTerritoryBtn").click();
  await expect(panel).toBeHidden();
  await expect(globe.locator(".territory-tools")).toBeVisible();
  await globe.locator("#globeBackBtn").click();
  expect((await editorState(page)).colors).toEqual(erased.colors);
  await page.keyboard.press("Control+z");
  expect((await editorState(page)).colors).toEqual(painted.colors);
  expect(errors).toEqual([]);
});
