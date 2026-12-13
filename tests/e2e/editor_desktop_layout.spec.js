const { test, expect } = require("@playwright/test");
const { collectPageErrors, openApp } = require("./golden/golden-support");

test("desktop toolbar stays reachable when changing language and sidebar width", async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  await openApp(page);
  const language = page.locator("#btnToggleLang");
  const menu = page.locator("#lblScenario");
  const originalLabel = await menu.innerText();

  async function checkTools() {
    const tools = [
      "#toolSelectBtn", "#paintModeVisualBtn", "#dockQuickFillBtn", "#historyDropdown summary",
      "#customColor", "#paletteGrid button:nth-child(1)", "#paletteGrid button:nth-child(2)",
      "#paletteGrid button:nth-child(3)", "#onlyUnpainted", "#dockCollapseBtn",
    ];
    const { unreachable, together } = await page.evaluate((dockSelectors) => {
      const selectors = [...dockSelectors, "#workspaceSaveBtn", "#btnToggleLang"];
      const controls = selectors.map(selector => document.querySelector(selector));
      const boxes = controls.map(control => control.getBoundingClientRect());
      const unreachable = selectors.filter((_, index) => {
        const { left, top, width, height } = boxes[index];
        return !width || !height || !controls[index].contains(
          document.elementFromPoint(left + width / 2, top + height / 2)
        );
      });
      const dock = boxes.slice(0, dockSelectors.length);
      // The checkbox must stay beside the tools, even with its longer English caption.
      const together = Math.max(...dock.map(r => r.top)) < Math.min(...dock.map(r => r.bottom));
      return { unreachable, together };
    }, tools);
    expect(unreachable).toEqual([]);
    expect(together).toBe(true);
  }

  await checkTools();
  await page.setViewportSize({ width: 1366, height: 768 });
  await checkTools();
  await page.locator("#leftSidebar .country-select-main-btn:visible").first().click();
  const restore = page.locator("#resetCountryOverrides");
  await expect(restore).toBeVisible();
  await page.setViewportSize({ width: 1312, height: 768 });
  await checkTools();
  // A long localized label and a separate count must both fit inside the action.
  const fits = await restore.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    return [...button.children].every((child) => {
      const label = child.getBoundingClientRect();
      return label.top >= rect.top && label.bottom <= rect.bottom
        && label.left >= rect.left && label.right <= rect.right;
    });
  });
  expect(fits).toBe(true);
  await page.setViewportSize({ width: 1241, height: 800 });
  await expect(language).toBeInViewport({ ratio: 1 });
  await language.click();
  await expect(menu).not.toHaveText(originalLabel);
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkTools();
  await menu.click();
  await page.locator("#scenarioSelectButton").click();
  await expect(page.locator("#scenarioSelectMenu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#scenarioSelectMenu")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await language.click();
  await expect(menu).toHaveText(originalLabel);
  await checkTools();
  expect(errors).toEqual([]);
});
