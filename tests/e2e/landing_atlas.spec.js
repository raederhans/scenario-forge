const { readFile } = require("node:fs/promises");
const { test, expect } = require("@playwright/test");
const { pixelChangeShare } = require("./golden/golden-support");

test.use({ reducedMotion: "reduce", locale: "en-US" });

test("the globe rotates, changes lighting and follows the same date as the flat map", async ({ page }) => {
  await page.goto("/");
  const globe = page.locator("[data-globe]");
  const coordinates = page.locator("[data-coordinates]");
  await expect(globe).toHaveCSS("opacity", "1");
  await expect(page.locator("[data-play]")).toHaveAttribute("data-state", "paused");
  const home = await coordinates.innerText();
  await globe.press("ArrowRight");
  await expect(coordinates).not.toHaveText(home);
  await globe.press("Home");
  await expect(coordinates).toHaveText(home);

  const box = await globe.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .8, box.y + box.height * .55, { steps: 3 });
  await page.mouse.up();
  await expect(coordinates).not.toHaveText(home);
  await page.locator("[data-recentre]").click();
  await expect(coordinates).toHaveText(home);
  const day = await globe.screenshot();
  await page.locator("[data-night]").click();
  await expect(page.locator("[data-night]")).toHaveAttribute("aria-pressed", "true");
  expect(await pixelChangeShare(page, day, await globe.screenshot())).toBeGreaterThan(.1);

  await page.locator("[data-track]").press("End");
  const project = page.locator("[data-current-project]");
  await expect(project).toHaveAttribute("href", /sample=tno-1962-atlantropa-briefing/);
  await page.locator('[data-projection-option="map"]').click();
  await expect(globe).toBeHidden();
  await expect(page.locator("[data-state-date]")).toHaveText("1962");
  await page.locator("[data-track]").press("ArrowLeft");
  await expect(project).toHaveAttribute("href", /sample=hoi4-1939-europe-switch/);
  await page.locator('[data-projection-option="globe"]').click();
  await expect(globe).toBeVisible();
  await expect(page.locator("[data-track]")).toHaveAttribute("aria-valuenow", "1939");
});

test("the immersive atlas keeps its viewpoint, year and lighting after closing on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const open = page.getByRole("button", { name: "Explore the globe" });
  const viewer = page.getByRole("dialog", { name: "Explore the globe" });
  const globe = page.locator("[data-globe]");
  const coordinates = page.locator("[data-coordinates]");
  const night = page.getByRole("button", { name: "Night view" });
  await expect(globe).toHaveCSS("opacity", "1");
  await open.click();
  await expect(globe).toBeFocused();
  await viewer.getByRole("button", { name: "East Asia" }).click();
  await expect(coordinates).toHaveText("32.0° N / 114.0° E");
  await night.click();
  await viewer.getByRole("slider").press("End");
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(viewer.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
  await expect(viewer.getByRole("slider")).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await expect(coordinates).toHaveText("32.0° N / 114.0° E");
  await expect(night).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-current-project]")).toHaveAttribute("href", /sample=tno-1962/);
  await open.click();
  await expect(viewer.getByRole("button", { name: "East Asia" })).toHaveAttribute("aria-pressed", "true");
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toBeHidden();
});

test("a link can restore a night view even when clipboard access is unavailable", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.goto("/?lang=en&extra=discard#globe/1962/32/114/night");
  const viewer = page.getByRole("dialog", { name: "Explore the globe" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("button", { name: "East Asia" })).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.getByRole("button", { name: "Night view" })).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.getByRole("slider")).toHaveAttribute("aria-valuenow", "1962");
  await viewer.getByRole("button", { name: "North America" }).click();
  await viewer.getByRole("slider").press("ArrowLeft");
  await viewer.getByRole("button", { name: "Copy link to this view" }).click();
  const input = viewer.getByRole("textbox", { name: "Link to this view" });
  await expect(input).toBeFocused();
  const url = await input.inputValue();
  expect(url).toBe(new URL("/#globe/1939/42/-100/night", page.url()).href);
  await page.goto(url);
  await expect(viewer.locator("[data-coordinates]")).toHaveText("42.0° N / 100.0° W");
  await expect(viewer.locator("[data-current-project]")).toHaveAttribute("href", /sample=hoi4-1939/);
  await expect(viewer.locator("[data-play]")).toHaveAttribute("data-state", "paused");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/#globe/1939/99/-100/night");
  await expect(viewer).toBeHidden();
});

test("without WebGL the date controls still change the atlas and its editor link", async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (name, ...args) {
      return name === "webgl2" ? null : original.call(this, name, ...args);
    };
  });
  await page.goto("/?lang=zh#globe/1939/32/114");
  await expect(page.locator("[data-projections]")).toBeHidden();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("[data-track]")).toHaveAttribute("aria-valuenow", "1939");
  await expect(page.locator("[data-track]")).toBeVisible();
  await page.locator("[data-track]").press("End");
  await expect(page.locator("[data-current-name]")).toHaveText("新秩序");
  await expect(page.locator("[data-current-project]")).toHaveAttribute("href", /sample=tno-1962/);
  await expect(page.locator("[data-state-family]")).toHaveText("TNO");
  await page.locator("[data-lang-toggle]").click();
  await expect(page.locator("[data-current-name]")).toHaveText("The New Order");
});

test("the map lab exports only the chosen country colours over the current 1936 project", async ({ page }, testInfo) => {
  await page.goto("/#edit");
  const country = page.locator("[data-country]");
  const undo = page.locator("[data-paint-undo]");
  const redo = page.locator("[data-paint-redo]");
  await expect(undo).toBeDisabled();
  await page.getByRole("radio", { name: "Turquoise" }).click();
  await country.selectOption("FRA");
  await page.getByRole("radio", { name: "Vermilion" }).click();
  await country.selectOption("GER");
  await expect(page.locator("[data-paint-count]")).toHaveText("2 countries repainted");
  await undo.click();
  await expect(page.locator("[data-paint-count]")).toHaveText("1 country repainted");
  await redo.click();
  await page.getByRole("radio", { name: "Paper atlas" }).click();
  const file = testInfo.outputPath("map-lab.project.json");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("[data-save-paint]").click(),
  ]);
  await download.saveAs(file);
  const project = JSON.parse(await readFile(file, "utf8"));
  const template = await (await page.request.get("/assets/sample-projects/hoi4-1936-europe-briefing.project.json")).json();
  expect(project.schemaVersion).toBe(template.schemaVersion);
  expect(project.scenario).toEqual(template.scenario);
  expect(project.sovereignBaseColors).toEqual({ ...template.sovereignBaseColors, FRA: "#4fb5ad", GER: "#de5849" });
  await expect(page.locator("[data-save-status] a")).toHaveAttribute("href", /app\/\?view=guide/);
  await page.locator("[data-paint-reset]").click();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
});

test("a phone can reach the last sample and see its map without scrolling sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 });
  await page.goto("/?lang=zh");
  const menu = page.locator("[data-menu]");
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.locator('.nav a[href="#worlds"]').click();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await page.locator('[data-world="rcw"] button').click();
  await expect(page.locator(".stage__rcw")).toBeInViewport({ ratio: .95 });
  await expect(page.locator("[data-state-date]")).toHaveText("1919 年 10 月");
  await page.setViewportSize({ width: 320, height: 568 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.locator('[data-world="modern"] button').click();
  await expect(page.locator(".stage__japan")).toBeInViewport({ ratio: .95 });
  await expect(page.locator(".stage__rcw")).toBeHidden();
});

test("choosing the last scenario brings a partly scrolled-away preview back into view", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/#worlds");
  const last = page.locator('[data-world="rcw"] button');
  await expect(last).toHaveAttribute("aria-pressed", "false");
  await last.evaluate(button => button.scrollIntoView({ block: "center" }));
  const stage = page.locator("[data-stage]");
  await expect(stage).not.toBeInViewport({ ratio: .95 });
  await last.click();
  await expect(page.locator(".stage__rcw")).toBeInViewport({ ratio: .99 });
  await expect(last).toBeInViewport();
});

test("keyboard controls compare map modes, switch editor views and close the full-size image", async ({ page }) => {
  await page.goto("/#showcase");
  const range = page.locator("[data-compare] input");
  await range.press("Home");
  await expect(range).toHaveAttribute("aria-valuetext", "Countries 0%, Factions 100%");
  await page.getByRole("button", { name: "Countries", exact: true }).click();
  await expect(range).toHaveValue("100");
  const map = page.getByRole("tab", { name: "Map", exact: true });
  await map.press("ArrowRight");
  const panel = page.getByRole("tabpanel");
  await expect(panel).toHaveAccessibleName("Globe");
  await page.keyboard.press("End");
  await expect(panel).toHaveAccessibleName("Forces");
  await panel.getByRole("button").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("img")).toHaveAttribute("src", /product-front\.webp/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole("button")).toBeFocused();
});
