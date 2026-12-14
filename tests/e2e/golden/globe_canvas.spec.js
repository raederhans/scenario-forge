const { test, expect } = require("@playwright/test");
const { collectPageErrors, openApp, waitForSettled } = require("./golden-support");

test("a landscape laptop without WebGL2 can inspect the project on a rotating globe", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  // Simulate a driver refusing this context, without interfering with the editor.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type === "webgl2" && this.id === "globeCanvas") return null;
      return original.call(this, type, ...args);
    };
  });
  const scenarioId = "hoi4_1936";
  await openApp(page, { scenarioId });
  const trigger = page.locator("#workspaceGlobeBtn");
  for (const [width, height] of [[1366, 768], [1024, 576], [1280, 720]]) {
    await page.setViewportSize({ width, height });
    await expect(trigger).toBeInViewport({ ratio: .99 });
    await expect(page.locator("#workspaceSaveBtn")).toBeInViewport({ ratio: .99 });
  }
  await waitForSettled(page, { scenarioId });
  const project = () => page.evaluate(() => {
    const api = window.__scenarioForgeTestApi;
    return [api.status().scenarioId, api.history(), api.isDirty(), api.editedFeatureColors()];
  });
  const before = await project();
  await trigger.click();
  const dialog = page.locator("#globePreview");
  const canvas = dialog.locator("#globeCanvas");
  await expect(dialog).toHaveAttribute("data-stage", "ready", { timeout: 55_000 });
  await expect(dialog).toHaveAttribute("data-renderer", "canvas");
  await expect(canvas).toBeFocused();
  await expect(dialog.locator("#globePaintBtn")).toBeHidden();
  await expect(dialog.locator("#globeTerrainBtn")).toBeHidden();
  const sample = () => canvas.evaluate(node => {
    const { width, height } = node;
    const { data } = node.getContext("2d").getImageData(0, 0, width, height);
    const colors = new Set();
    for (let i = 0; i < data.length; i += 4 * 157) {
      if (data[i + 3]) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    }
    return { width, colors: [...colors].slice(0, 128) };
  });
  await expect.poll(async () => (await sample()).colors.length).toBeGreaterThan(20);
  const initial = await sample();
  const rect = await canvas.boundingBox();
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 150, y + 10, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => {
    const next = await sample();
    return next.width === initial.width && JSON.stringify(next.colors) !== JSON.stringify(initial.colors);
  }).toBe(true);
  await canvas.press("=");
  await expect(dialog.locator(".globe-percent")).toHaveText("125%");
  await canvas.press("Home");
  await expect(dialog.locator(".globe-percent")).toHaveText("100%");
  await expect.poll(sample).toEqual(initial);
  await page.setViewportSize({ width: 1024, height: 576 });
  await expect(dialog.locator("#globeResetBtn")).toBeInViewport({ ratio: .99 });
  await expect(dialog.locator("#globeBackBtn")).toBeInViewport({ ratio: .99 });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await project()).toEqual(before);
  expect(errors).toEqual([]);
});
