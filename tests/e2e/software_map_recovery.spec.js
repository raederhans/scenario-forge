const { test, expect } = require("@playwright/test");
const {
  collectPageErrors, colorShareAround, fillAt, openApp, selectFillTool, waitForSettled, zoomTo,
} = require("./golden/golden-support");

test.use({ deviceScaleFactor: 1.5, launchOptions: { args: ["--disable-webgl", "--disable-gpu"] } });

test("a browser without WebGL enters vector navigation and presents fills and undo after zooming", async ({ page }) => {
  test.setTimeout(120_000);
  const scenarioId = "modern_world";
  const errors = collectPageErrors(page);
  await page.addInitScript(() => {
    window.addEventListener("political-id-raster-status", ({ detail }) => {
      window.lastRasterStatus = { selected: detail.selected, reason: detail.reason };
    });
  });
  await openApp(page, { scenarioId });
  // Keep the probe clear of the country name on a fractional-DPR screen.
  const point = await zoomTo(page, [121.5, -22.5], { steps: 5, scenarioId });
  expect(await page.evaluate(() => window.lastRasterStatus)).toEqual({ selected: false, reason: "gpu-unavailable" });
  const color = "#e31ac4";
  expect(await colorShareAround(page, point, color)).toBeLessThan(0.05);
  await selectFillTool(page, color);
  expect((await fillAt(page, point, { scenarioId })).length).toBeGreaterThan(0);
  expect(await colorShareAround(page, point, color)).toBeGreaterThan(0.35);
  await page.keyboard.press("ControlOrMeta+z");
  await waitForSettled(page, { scenarioId });
  expect(await colorShareAround(page, point, color)).toBeLessThan(0.05);
  expect(errors).toEqual([]);
});
