const { test, expect } = require("@playwright/test");
const { gotoApp, waitForShellReady, waitForRenderIdle, waitForProjectImportCompletion } = require("./support/playwright-app");

test.use({ viewport: { width: 1500, height: 960 }, reducedMotion: "reduce" });
test.setTimeout(120000);

async function openSample(page, sampleId) {
  await gotoApp(page, `/app/?sample=${sampleId}&view=guide`, { waitUntil: "domcontentloaded" });
  await waitForShellReady(page, { timeout: 90000, requireCanvas: true });
  await waitForProjectImportCompletion(page, {
    initialImportStartCount: 0, initialImportApplyCount: 0, expectedFileName: sampleId + ".project.json",
  }, { timeout: 90000 });
  await expect(page.locator("#scenarioGuidePopover")).toBeVisible();
  await expect(page.locator('[data-sample-guide-status="success"]')).toBeVisible();
  if (await page.evaluate(async () => (await window.__scenarioForgeTestApi.internals()).state.currentLanguage !== "zh")) {
    await page.locator("#scenarioGuideLanguageToggle").click();
  }
}

async function openIntro(page) {
  if (await page.locator("#scenarioGuidePopover").isVisible()) await page.locator("#scenarioGuideCloseBtn").click();
  if (await page.locator("#scenarioIntroButton").isHidden()) await page.locator("#lblScenario").click();
  await page.locator("#scenarioIntroButton").click();
  await expect(page.locator(".scenario-intro-card")).toBeVisible();
}

function projectView(page) {
  return page.evaluate(async () => {
    const { state } = await window.__scenarioForgeTestApi.internals();
    const { x, y, k } = state.zoomTransform;
    return {
      x, y, k, dirty: state.isDirty, layers: state.atlantropaLayers,
      rivers: state.showRivers, coast: state.showScenarioAtlantropa,
    };
  });
}

test("TNO 导览可从样例和简介进入，只有明确应用才改变地图", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await openSample(page, "tno-1962-atlantropa-briefing");
  await expect(page.locator("#scenarioGuideSampleProjectTitle")).toContainText("亚特兰托帕工程");
  const before = await projectView(page);
  const tour = page.locator(".atlas-tour");
  await page.locator("#scenarioGuideTourBtn").click();
  await expect(tour).toBeVisible();
  await expect(tour.locator(".atlas-tour-pin:visible")).toHaveCount(3);
  await expect(tour.locator("h3")).toHaveText("港口跟着海岸走了吗？");
  await tour.locator(".atlas-tour-tools button").first().click();
  await expect(tour.locator('[data-tour-layer="oldCoast"]')).not.toBeChecked();
  await tour.locator(".atlas-tour-pin").nth(1).click();
  await expect(tour.locator('[data-tour-layer="landUse"]')).toBeChecked();
  await expect(tour.locator('[data-tour-layer="oldCoast"]')).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(tour.locator("h3")).toHaveText("河水怎样进入潟湖？");
  await expect(tour.locator('[data-tour-layer="engineering"]')).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  expect(await projectView(page)).toEqual(before);
  await openIntro(page);
  await page.locator(".scenario-intro-tour").click();
  await tour.locator(".atlas-tour-footer button").click();
  await expect(tour).toHaveCount(0);
  const after = await projectView(page);
  expect(after.layers).toEqual({ oldCoast: true, settlements: true });
  expect(after.dirty).toBe(true);
  expect(after.k).toBeGreaterThan(before.k);
  expect(errors).toEqual([]);
});

test("1919 简介、势力简报、城市标记和国家档案可相互跳转", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await openSample(page, "rcw-1919-civil-war-briefing");
  await expect(page.locator("#scenarioGuideTourBtn")).toBeHidden();
  const before = await projectView(page);
  await openIntro(page);
  await page.locator('[data-intro-action="SOV"]').click();
  const briefing = page.locator(".cd-briefing");
  await expect(briefing).toBeVisible({ timeout: 15000 });
  await expect(briefing.locator(".cd-opening-date")).toContainText("1919年10月15日");
  await expect(briefing.locator(".cd-opening-summary")).toContainText("彼得格勒");
  await expect(page.locator(".scenario-intro-card")).toBeHidden();
  await briefing.getByRole("button", { name: "在地图上定位莫斯科" }).click();
  await expect(briefing).toHaveCount(0);
  await waitForRenderIdle(page, { scenarioId: "rcw_1919", timeout: 45000 });
  expect((await projectView(page)).k).toBeGreaterThan(before.k);
  await page.locator("#toolSelectBtn").click();
  const point = await page.evaluate(async () => {
    const { renderer } = await window.__scenarioForgeTestApi.internals();
    const city = renderer.getEffectiveCityCollection().features.find(item =>
      (item.properties.__city_id || item.properties.id || item.id) === "CITY::ne::1159151585");
    const [lon, lat] = city.geometry.coordinates;
    const { x, y } = await window.__scenarioForgeTestApi.screenPointForLonLat(lon, lat);
    return { x, y,
      parcel: city.properties.__city_host_feature_id || city.properties.host_feature_id };
  });
  await page.mouse.move(point.x, point.y);
  await expect(page.locator("#tooltip")).toContainText("点击城市标记查看档案");
  await page.mouse.click(point.x, point.y);
  const city = page.locator(".city-dossier");
  await expect(city).toBeVisible({ timeout: 5000 });
  await expect(city.locator("h2")).toContainText("莫斯科");
  await expect(city.locator(".city-dossier-note")).toContainText("1918");
  await expect(city.locator(".city-dossier-facts")).not.toContainText("人口");
  await city.getByRole("button", { name: "查看国家档案" }).click();
  await expect(briefing).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(briefing).toHaveCount(0);
  const search = page.locator("#countrySearch");
  await search.fill(point.parcel);
  await page.locator("#regionSearchAddMode").click();
  await page.locator(`#regionSearchResults [data-feature-id="${point.parcel}"]`).click();
  const count = page.locator(".map-stage .territory-tools .tt-count");
  await expect(count).toContainText("1");
  await expect(page.locator("#regionSearchStatus")).toContainText("已加入选区");
  await search.press("Enter");
  await expect(count).toContainText("1");
  await search.press("Escape");
  await expect(page.locator("#regionSearchResults")).toBeHidden();
  await expect(count).toContainText("1");
  await page.locator(".map-stage .territory-tools [data-action=close]").click();
  expect((await projectView(page)).dirty).toEqual(before.dirty);
  expect(errors).toEqual([]);
});

test("从国别故事定位后可回到原章节", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await openSample(page, "tno-1962-atlantropa-briefing");
  const before = await projectView(page);
  await openIntro(page);
  await page.locator('[data-intro-action="GER"]').click();
  const overview = page.locator("#cd-page-overview");
  await expect(overview).toBeVisible({ timeout: 15000 });
  await overview.locator(".cd-archive summary").click();
  await overview.locator(".cd-chapter-picker").selectOption("1");
  const article = await overview.locator(".cd-prose").innerText();
  await expect(overview.locator(".cd-places button")).toHaveCount(2);
  await overview.locator(".cd-places button").last().click();
  await expect(overview).toHaveCount(0);
  await page.locator("[data-dossier-return] .toast-action").click();
  await expect(overview.locator(".cd-chapter-picker")).toBeVisible();
  await expect(overview.locator(".cd-chapter-picker")).toHaveValue("1");
  expect(await overview.locator(".cd-prose").innerText()).toEqual(article);
  await page.keyboard.press("Escape");
  expect((await projectView(page)).dirty).toEqual(before.dirty);
  expect(errors).toEqual([]);
});
