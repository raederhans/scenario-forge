const { test, expect } = require("@playwright/test");
const {
  openApp, screenPoint, waitForSettled, fillAt, selectFillTool, collectPageErrors,
} = require("./golden/golden-support");

test("Minsk and the five coastal Primorye parcels can be painted independently", async ({ page }) => {
  test.setTimeout(120_000);
  const scenarioId = "tno_1962";
  const errors = collectPageErrors(page);
  await page.addInitScript(() => localStorage.setItem("map_lang", "zh"));
  await openApp(page, { scenarioId, query: "political_id_raster=0" });

  const minsk = "BY_INT_MINSK__SPLIT_";
  const bay = "RU_MRG_79a4de3821cf__SPLIT_";
  const expected = {};
  async function paintRegion(bounds, points) {
    await page.evaluate(async (box) => {
      const { renderer } = await window.__scenarioForgeTestApi.internals();
      renderer.focusGeoBounds(box, { animate: false });
    }, bounds);
    await waitForSettled(page, { scenarioId });
    for (const [lon, lat, id, color] of points) {
      await selectFillTool(page, color);
      const point = await screenPoint(page, [lon, lat]);
      expect(await fillAt(page, point, { scenarioId })).toEqual([id]);
      expected[id] = color;
    }
    const colors = await page.evaluate(() => window.__scenarioForgeTestApi.editedFeatureColors());
    for (const [id, color] of Object.entries(expected)) {
      expect(colors[id]?.toLowerCase()).toBe(color);
    }
  }

  await paintRegion([26.63, 52.76, 29.21, 54.84], [
    [27.68468, 53.88697, "BY_CITY_MINSK", "#e67749"],
    [27.72768, 54.25484, minsk + "LAHOYSK", "#87c4da"],
    [28.57926, 54.22350, minsk + "BARYSAW", "#79c8a1"],
    [28.08337, 53.62655, minsk + "CHERVYEN", "#ebc465"],
    [27.48246, 53.02568, minsk + "SLUTSK", "#b0a5e0"],
    [27.15932, 53.69670, minsk + "DZYARZHYNSK", "#92c8c9"],
  ]);
  await paintRegion([130.85, 42.38, 133.96, 44.5], [
    [132.19641, 44.0645, bay + "SHUANGCHENGZI", "#e9d2a1"],
    [132.47433, 43.41197, bay + "MAIKHA", "#8abdda"],
    [132.00753, 43.17832, bay + "URAJIO", "#e67749"],
    [133.08506, 43.40587, bay + "SUCHAN", "#aed79e"],
    [132.89247, 42.93877, bay + "LANGOUWAI", "#eab09b"],
  ]);
  expect(errors).toEqual([]);
});
