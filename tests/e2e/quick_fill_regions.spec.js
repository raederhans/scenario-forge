const { test, expect } = require("@playwright/test");
const {
  collectPageErrors, openApp, screenPoint, selectFillTool, switchScenario, waitForSettled,
} = require("./golden/golden-support");

test("a geographic quick fill stops at the scenario border and refreshes after switching", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  await openApp(page, { scenarioId: "hoi4_1936" });
  const edits = () => page.evaluate(() => globalThis.__scenarioForgeTestApi.editedFeatureColors());

  async function fillRegion(scenarioId, expected) {
    // The same statistical region extends across a scenario border in 1936.
    await page.evaluate(async () => {
      const { renderer } = await globalThis.__scenarioForgeTestApi.internals();
      renderer.focusGeoBounds([21, 40, 30, 46]);
    });
    await waitForSettled(page, { scenarioId });
    const { x, y } = await screenPoint(page, [25.612, 43.232]);
    await page.locator("#toolSelectBtn").click();
    await page.mouse.click(x, y);
    await selectFillTool(page, "#12ab34");
    await page.locator("#dockQuickFillBtn").click();
    const levels = page.locator("#quickFillLevelSelect");
    await expect(levels).toBeVisible();
    await expect(levels.locator('option[value="level:nuts2"]')).toContainText("NUTS 2");
    await levels.selectOption("level:nuts2");
    if (await levels.isVisible()) await page.locator("#dockQuickFillBtn").click();
    await page.mouse.move(x, y);
    await expect(page.locator("#tooltip")).toContainText(/BG32 · .+, |BG32 · .+、/);
    await page.mouse.dblclick(x, y, { delay: 60 });
    const colors = Object.fromEntries(expected.map(id => [id, "#12ab34"]));
    await expect.poll(edits).toEqual(colors);
    await page.keyboard.press("Control+z");
    await expect.poll(edits).toEqual({});
  }

  const bulgaria = ["BG321", "BG322", "BG323", "BG324"];
  await fillRegion("hoi4_1936", bulgaria);
  // Undo can still leave the document dirty. This is a fresh test context
  // containing only the gesture above, so dismiss that change prompt.
  const dirty = await page.evaluate(() => globalThis.__scenarioForgeTestApi.isDirty());
  await Promise.all([
    switchScenario(page, "modern_world"),
    dirty && page.getByRole("alertdialog").getByRole("button", { name: /Discard and continue|丢弃并继续/ }).click(),
  ]);
  await fillRegion("modern_world", [...bulgaria, "BG325"]);
  expect(errors).toEqual([]);
});

test("the original parcel gesture uses the owner's borders before the leading click", async ({ page }) => {
  test.setTimeout(110_000);
  const errors = collectPageErrors(page);
  await openApp(page, { scenarioId: "hoi4_1936" });
  const germanColor = await page.evaluate(async () => {
    const { renderer, state } = await globalThis.__scenarioForgeTestApi.internals();
    renderer.focusGeoBounds([19, 39, 22, 42]);
    return state.sovereignBaseColors.GER;
  });
  await waitForSettled(page, { scenarioId: "hoi4_1936" });
  const edits = () => page.evaluate(() => globalThis.__scenarioForgeTestApi.editedFeatureColors());
  const transferred = "AL034__SPLIT_POGRADEC";
  const pogradec = await screenPoint(page, [20.64329, 40.57422]);
  await selectFillTool(page, germanColor);
  await page.mouse.click(pogradec.x, pogradec.y);
  await expect.poll(edits).toEqual({ [transferred]: germanColor.toLowerCase() });

  const { x, y } = await screenPoint(page, [20.95512, 40.69915]);
  await page.locator("#toolSelectBtn").click();
  await page.mouse.click(x, y);
  await selectFillTool(page, "#12ab34");
  await page.locator("#dockQuickFillBtn").click();
  const levels = page.locator("#quickFillLevelSelect");
  await levels.selectOption("level:original");
  if (await levels.isVisible()) await page.locator("#dockQuickFillBtn").click();
  await page.mouse.dblclick(x, y, { delay: 60 });
  await expect.poll(edits).toEqual({
    [transferred]: germanColor.toLowerCase(),
    AL034__SPLIT_OUTER_VLORE: "#12ab34", AL034__SPLIT_PRESPA: "#12ab34", AL034__SPLIT_GALICHITSA: "#12ab34",
  });
  await page.keyboard.press("Control+z");
  await expect.poll(edits).toEqual({ [transferred]: germanColor.toLowerCase() });
  expect(errors).toEqual([]);
});
