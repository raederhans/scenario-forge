const { test, expect } = require("@playwright/test");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const {
  openApp, waitForSettled, chooseStyledOption, collectPageErrors, screenPoint, saveProjectFile,
} = require("./golden/golden-support");

test.describe.configure({ timeout: 120_000 });

async function forces(page) {
  return page.evaluate(async () => {
    const { state } = await globalThis.__scenarioForgeTestApi.internals();
    return {
      units: state.divisions.map(({ label, hqId, frontId, anchor }) => ({
        label, hqId, frontId, anchor, owner: state.scenarioBaselineOwnersByFeatureId?.[anchor?.featureId],
      })),
      lines: state.operationalLines.map(line => [line.id, line.points.length]),
      additionalPaths: state.operationalLines.map(line => (line.additionalPaths || []).map(points => points.length)),
      selected: state.divisionEditor.selectedIds.length,
      headquarters: state.headquarters.length,
      preview: state.divisionEditor.preview?.points,
      profile: state.divisions[0]?.origin?.dlcProfile,
    };
  });
}

async function openForces(page, scenarioId, query = "") {
  const errors = collectPageErrors(page);
  const requests = [];
  page.on("response", response => {
    if (response.url().includes("/operational_presets/divisions/")) {
      requests.push(response.url());
      if (!response.ok()) errors.push(response.status() + " " + response.url());
    }
  });
  await openApp(page, { scenarioId, query });
  expect(requests).toEqual([]);
  await page.locator("#editorTaskObjectsBtn").click();
  await page.locator("#editorObjects-divisions").click();
  await expect(page.locator("#divisionPlacement")).toBeVisible();
  return errors;
}

async function select(page, id, value) {
  if (await page.locator("#" + id).inputValue() !== value) {
    await chooseStyledOption(page, page.locator("#" + id + " + button"), value);
  }
}

async function placeAt(page, name, point) {
  if (!await page.locator("#divisionNewName").isVisible()) await page.locator("#divisionPlacement summary").click();
  await page.locator("#divisionNewName").fill(name);
  await page.locator("#divisionPlace").click();
  await expect(page.locator("#divisionPending")).toBeVisible();
  await page.mouse.click(point.x, point.y);
  await expect(page.locator("#divisionSelectionName")).toHaveText(name);
}

test("opening divisions can be assigned, deployed and restored independently", async ({ page }) => {
  const errors = await openForces(page, "hoi4_1936");
  await expect(page.locator("#divisionLoadAll")).toBeVisible({ timeout: 10_000 });
  await select(page, "divisionCountry", "GER");
  await page.locator("#divisionLoadCountry").click();
  await expect(page.locator("#divisionList [data-unit-id]")).toHaveCount(30);
  await waitForSettled(page);
  const before = await forces(page);
  expect(before.units.every(unit => unit.hqId && unit.anchor)).toBeTruthy();
  await expect(page.locator(".division-marker").first()).toBeVisible();
  await page.locator("#divisionCommandTab").click();
  await page.locator("#divisionList [data-hq-id]").first().click();
  expect((await forces(page)).selected).toBeGreaterThan(0);
  await page.locator("#divisionSelectAll").click();
  if (!await page.locator("#divisionTrace").isVisible()) await page.locator("#divisionFrontBuilder summary").click();
  await expect(page.locator("#divisionTrace")).toBeEnabled();
  await select(page, "divisionNeighbor", "POL");
  await expect(page.locator("#divisionBorderSection option").nth(1)).toBeAttached();
  await expect(page.locator("#divisionBorderSection")).toHaveValue("main");
  await page.locator("#divisionLocateSection").click();
  const mainOutline = await page.locator(".division-preview path").first().getAttribute("d");
  expect(mainOutline.split("M").length).toBeGreaterThan(2);
  await select(page, "divisionBorderSection", "1");
  await page.locator("#divisionLocateSection").click();
  await expect(page.locator(".division-preview path")).toHaveCount(2);
  expect((await forces(page)).lines).toHaveLength(0);
  await expect(page.locator("#divisionBorderSection")).toHaveValue("1");
  await select(page, "divisionBorderSection", "0");
  await select(page, "divisionBorderSection", "all");
  const outline = await page.locator(".division-preview path").first().getAttribute("d");
  expect(outline.split("M").length).toBeGreaterThan(mainOutline.split("M").length);
  await page.locator("#divisionTrace").click();
  await expect(page.locator("#divisionAssign")).toBeEnabled();
  await page.locator("#divisionAssign").click();
  const assigned = await forces(page);
  expect(assigned.additionalPaths[0].length).toBeGreaterThan(0);
  await expect(page.locator(".operational-line-path").first()).toHaveAttribute("d", /M.*M/);
  expect(assigned.units.map(unit => unit.anchor)).toEqual(before.units.map(unit => unit.anchor));
  expect(assigned.units.every(unit => unit.frontId === assigned.lines.at(-1)[0])).toBeTruthy();
  await waitForSettled(page);
  await page.locator("#divisionPreview").click();
  await expect(page.locator(".division-preview circle")).toHaveCount(30);
  expect((await forces(page)).units).toEqual(assigned.units);
  await page.keyboard.press("Escape");
  await expect(page.locator(".division-preview")).toHaveCount(0);
  await page.locator("#divisionPreview").click();
  const planned = (await forces(page)).preview;
  await page.locator("#divisionDeploy").click();
  await waitForSettled(page);
  const deployed = await forces(page);
  expect(deployed.units).not.toEqual(assigned.units);
  expect(deployed.units.every(unit => unit.anchor?.featureId)).toBeTruthy();
  expect(deployed.units.map(({ anchor }) => [anchor.lon, anchor.lat])).toEqual(planned);
  expect(new Set(deployed.units.map(unit => unit.owner))).toEqual(new Set(["GER"]));
  expect(deployed.units.some(unit => unit.anchor.lon > 18 && unit.anchor.lat > 53)).toBe(true);
  expect(deployed.units.some(unit => unit.anchor.lat < 51)).toBe(true);
  const frontTitle = page.locator(".operational-line-label rect").first();
  await expect(frontTitle).toBeVisible();
  const titleBox = await frontTitle.boundingBox();
  const obscured = await page.locator(".division-marker").evaluateAll((nodes, title) => nodes.some(node =>
    [...node.querySelectorAll(".division-face,text")].some(part => {
      if (part.tagName === "text" && !part.textContent) return false;
      const rect = part.getBoundingClientRect();
      return rect.right > title.x && rect.left < title.x + title.width &&
        rect.bottom > title.y && rect.top < title.y + title.height;
    })), titleBox);
  expect(obscured).toBe(false);
  await expect(page.locator(".operation-graphics-editor-point")).toHaveCount(0);
  await page.locator("#divisionLineEditor summary").click();
  await expect(page.locator(".operation-graphics-editor-point").first()).toBeVisible();
  await select(page, "divisionEditSection", "1");
  await expect(page.locator(".operation-graphics-editor-point")).toHaveCount(assigned.additionalPaths[0][0]);
  await page.locator("#divisionLineEditor summary").click();
  await expect(page.locator(".operation-graphics-editor-point")).toHaveCount(0);
  await page.locator("#undoBtn").click();
  expect((await forces(page)).units).toEqual(assigned.units);
  await page.locator("#redoBtn").click();
  expect((await forces(page)).units).toEqual(deployed.units);
  await page.locator("#divisionSelectAll").click();
  await page.locator("#divisionRestorePositions").click();
  expect((await forces(page)).units).toEqual(assigned.units);
  await expect(page.locator("#divisionRestorePositions")).toBeHidden();
  await page.locator("#undoBtn").click();
  expect((await forces(page)).units).toEqual(deployed.units);
  // Follow a unit back to its own line while another multi-section front is open.
  await page.locator("#divisionFrontBuilder summary").click();
  await expect(page.locator("#divisionTrace")).toBeEnabled();
  await select(page, "divisionNeighbor", "POL");
  await select(page, "divisionBorderSection", "all");
  await page.locator("#divisionLineName").fill("Second line");
  await page.locator("#divisionTrace").click();
  await page.locator("#divisionLineEditor summary").click();
  await select(page, "divisionEditSection", "1");
  await expect(page.locator("#divisionRenameFront")).toHaveValue("Second line");
  await page.locator("#divisionList [data-unit-id]").first().click();
  await expect(page.locator("#divisionFrontSelect")).toHaveValue(assigned.lines[0][0]);
  await expect(page.locator("#divisionEditSection")).toHaveValue("0");
  await expect(page.locator(".operation-graphics-editor-point")).toHaveCount(assigned.lines[0][1]);
  await page.locator("#divisionLineEditor summary").click();
  const otherSector = await page.locator("#divisionDutySection option").nth(2).getAttribute("value");
  await select(page, "divisionDutySection", otherSector);
  await page.locator("#divisionAssign").click();
  await page.locator("#divisionList [data-unit-id]").nth(1).click();
  await expect(page.locator("#divisionDutySection")).toHaveValue("");
  await page.locator("#divisionList [data-unit-id]").first().click();
  await expect(page.locator("#divisionDutySection")).toHaveValue(otherSector);
  expect((await forces(page)).units.map(row => row.anchor)).toEqual(deployed.units.map(row => row.anchor));
  expect(errors).toEqual([]);
});

test("alternative opening rosters remain separate and undo unlocks the choice", async ({ page }) => {
  const errors = await openForces(page, "hoi4_1936", "lang=zh");
  await expect(page.locator("#divisionLoadAll")).toBeEnabled({ timeout: 10_000 });
  await select(page, "divisionCountry", "CHI");
  await expect(page.locator("#divisionOpeningSummary")).toContainText(/CHI\D+57\D+1068/);
  await select(page, "divisionProfile", "expanded");
  await expect(page.locator("#divisionOpeningSummary")).toContainText(/CHI\D+85\D+1207/);
  await select(page, "divisionCountry", "SCF");
  await page.locator("#divisionLoadCountry").click();
  const expanded = await forces(page);
  expect(expanded.units).toHaveLength(35);
  expect(expanded.profile).toBe("expanded");
  await expect(page.locator("#divisionProfile")).toBeDisabled();
  await page.locator("#undoBtn").click();
  await expect(page.locator("#divisionProfile")).toBeEnabled();
  await select(page, "divisionProfile", "no_optional_dlc");
  await select(page, "divisionCountry", "CHI");
  await page.locator("#divisionLoadCountry").click();
  expect((await forces(page)).units).toHaveLength(57);
  expect(errors).toEqual([]);
});

test("a 1939 island garrison without a parcel can be placed manually and returned to the waiting list", async ({ page }) => {
  const errors = await openForces(page, "hoi4_1939", "lang=zh");
  await expect(page.locator("#divisionLoadAll")).toBeEnabled({ timeout: 10_000 });
  await select(page, "divisionCountry", "USA");
  await page.locator("#divisionLoadAll").click();
  await waitForSettled(page);
  await select(page, "divisionStatus", "reserve");
  const waiting = page.locator("#divisionList [data-unit-id]");
  await expect(waiting).toHaveCount(8);
  const name = "Midway Island Garrison";
  await page.locator("#divisionSearch").fill("中途岛");
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText("中途岛");
  await expect(waiting).toHaveAttribute("title", /Midway Island Garrison/);
  await waiting.click();
  await expect(page.locator("#divisionSource")).toContainText("开局地区 中途岛 #631");
  await expect(page.locator("#divisionSource")).toContainText("原省份 13052");
  await page.locator("#divisionSearch").clear();
  await expect(page.locator("#divisionLocate")).toBeDisabled();
  const target = await screenPoint(page, [-100.5, 40]);
  await page.locator("#divisionMove").click();
  await page.mouse.click(target.x, target.y);
  await expect(waiting).toHaveCount(7);
  await expect(page.locator("#divisionLocate")).toBeEnabled();
  await expect(page.locator("#divisionSource")).toContainText("开局地区 中途岛 #631");
  await expect(page.locator("#divisionRestorePositions")).toBeHidden();
  const moved = (await forces(page)).units.find(row => row.label === name);
  expect(moved.owner).toBe("USA");
  await page.locator("#undoBtn").click();
  await expect(waiting).toHaveCount(8);
  expect((await forces(page)).units.find(row => row.label === name).anchor).toBeNull();
  expect(errors).toEqual([]);
});

test("the entire opening roster can be filtered, organized and saved in a Chinese project", async ({ page }, testInfo) => {
  const scenarioId = "tno_1962";
  const pack = JSON.parse(await readFile(path.resolve("data/operational_presets/divisions/tno_1962.json"), "utf8"));
  const germany = pack.divisions.filter(row => row.nationTag === "GER");
  const errors = await openForces(page, scenarioId, "lang=zh");
  await expect(page.locator("#divisionLoadAll")).toBeEnabled({ timeout: 10_000 });
  await select(page, "divisionCountry", "GER");
  await page.locator("#divisionLoadAll").click();
  await expect(page.locator("#divisionList [data-unit-id]")).toHaveCount(germany.length);
  await expect(page.locator("#divisionLoadAll")).toBeHidden();
  const loaded = await forces(page);
  expect(loaded.units.length).toBe(pack.divisions.length);
  expect(loaded.units.filter(row => !row.anchor).length).toBe(pack.divisions.filter(row => !row.anchor).length);
  await page.locator("#divisionFilter").check();
  const visibleCount = () => page.locator(".division-marker").evaluateAll(nodes =>
    nodes.reduce((sum, node) => sum + Number(node.dataset.divisionCount), 0));
  await expect.poll(visibleCount).toBe(germany.filter(row => row.anchor).length);
  await page.locator("#divisionOrganize").click();
  await expect(page.locator("#divisionList [data-hq-id]").first()).toBeVisible();
  await page.locator("#divisionList [data-hq-id]").first().click();
  const organized = await forces(page);
  expect(organized.selected).toBe(germany.length);
  expect(organized.headquarters).toBeGreaterThan(loaded.headquarters);
  await page.locator("#divisionLocate").click();
  await waitForSettled(page);
  const saved = await saveProjectFile(page, testInfo.outputPath("divisions.project.json"));
  // The golden project flow owns the cold reload. Reset through the UI
  // and prove this roster is empty before importing the downloaded file.
  await expect(page.locator("#downloadProjectBtn")).toBeEnabled();
  const reset = page.locator("#resetScenarioBtn");
  if (!await reset.isVisible()) await page.locator("#lblScenario").click();
  await reset.click();
  await waitForSettled(page, { scenarioId });
  const empty = await forces(page);
  expect(empty.units).toHaveLength(0);
  expect(empty.headquarters).toBe(0);
  expect(empty.selected).toBe(0);
  await page.locator("#projectFileInput").setInputFiles(saved);
  await page.locator("[data-app-dialog-overlay] [data-dialog-confirm]").click();
  await expect.poll(async () => (await forces(page)).units.length, { timeout: 20_000 }).toBe(pack.divisions.length);
  await waitForSettled(page, { scenarioId });
  const restored = await forces(page);
  expect(restored.units).toEqual(organized.units);
  expect(restored.headquarters).toBe(organized.headquarters);
  expect(restored.selected).toBe(0);
  expect(errors).toEqual([]);
});

test("manual divisions stack, move as a group and split by dragging", async ({ page }) => {
  const errors = await openForces(page, "blank_base");
  const p = await screenPoint(page, [121.5, -25.5]);
  await placeAt(page, "One", p);
  await placeAt(page, "Two", p);
  await expect(page.locator(".division-marker[data-stations='1'][data-division-count='2']")).toBeVisible();
  await page.locator("#divisionSelectStack").click();
  expect((await forces(page)).selected).toBe(2);
  await page.locator("#divisionMove").click();
  const q = await screenPoint(page, [142, -23]);
  await page.mouse.click(q.x, q.y);
  await expect(page.locator("#divisionPending")).toBeHidden();
  const merged = await forces(page);
  expect(merged.units[0].anchor.lon).toBeGreaterThan(135);
  expect(merged.units[0].anchor).toEqual(merged.units[1].anchor);
  await page.locator("#divisionNewHq").click();
  await page.locator("#divisionHqName").fill("Test corps");
  await page.locator("#divisionSaveHq").click();
  const organized = await forces(page);
  expect(organized.headquarters).toBe(1);
  expect(organized.units.every(unit => !!unit.hqId && unit.hqId === organized.units[0].hqId)).toBe(true);
  await expect(page.locator("#divisionSelectionName")).toHaveText("Test corps");
  await page.locator(".division-marker .division-face").click({ timeout: 6000 });
  await expect(page.locator("#divisionStationCard")).toBeVisible();
  await expect(page.locator("#divisionStackList [data-unit-id]")).toHaveCount(2);
  await page.locator("#divisionStationCard [data-unit-id]").first().click();
  const face = page.locator(".division-marker .division-face");
  await expect(face).toHaveCount(1);
  await face.hover({ timeout: 6000 });
  await page.mouse.down();
  await page.mouse.move(p.x, p.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".division-marker")).toHaveCount(2);
  const separated = await forces(page);
  expect(separated.units[0].anchor.lon).toBeLessThan(128);
  expect(separated.units[1].anchor).toEqual(merged.units[1].anchor);
  await expect(page.locator("#divisionStationCard")).toBeHidden();
  await page.locator("#divisionSelectAll").click();
  await page.locator("#divisionDisplay summary").click();
  await select(page, "divisionMoveMode", "translate");
  const target = await screenPoint(page, [123, -28]);
  const first = page.locator(".division-marker").filter({ hasText: "One" }).locator(".division-face");
  await first.hover({ timeout: 6000 });
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 8 });
  await expect(page.locator(".division-move-target")).toHaveCount(2);
  await page.mouse.up();
  const translated = await forces(page);
  const distance = (record, axis) => record.units[0].anchor[axis] - record.units[1].anchor[axis];
  expect(translated.units[0].anchor).not.toEqual(separated.units[0].anchor);
  expect(distance(translated, "lon")).toBeCloseTo(distance(separated, "lon"), 6);
  expect(distance(translated, "lat")).toBeCloseTo(distance(separated, "lat"), 6);
  await page.locator("#undoBtn").click();
  expect((await forces(page)).units).toEqual(separated.units);
  await page.locator("#divisionVisible").uncheck();
  await expect(page.locator(".division-marker")).toHaveCount(0);
  await page.locator("#divisionVisible").check();
  await expect(page.locator(".division-marker")).toHaveCount(2);
  await page.locator("#divisionSelectAll").click();
  if (!await page.locator("#divisionDraw").isVisible()) await page.locator("#divisionFrontBuilder summary").click();
  await page.locator("#divisionLineName").fill("Interior");
  await page.locator("#divisionDraw").click();
  await page.mouse.click(p.x, p.y);
  await page.mouse.click(q.x, q.y);
  await expect(page.locator("#divisionFinishLine")).toBeEnabled();
  await page.locator("#divisionFinishLine").click();
  await expect(page.locator("#divisionAssign")).toBeEnabled();
  await page.locator("#divisionAssign").click();
  const assigned = await forces(page);
  expect(assigned.units.every(unit => !!unit.frontId && unit.frontId === assigned.lines[0][0])).toBe(true);
  expect(assigned.units.map(unit => unit.anchor)).toEqual(separated.units.map(unit => unit.anchor));
  await expect(page.locator("#divisionDock")).toBeVisible();
  await page.locator("#editorObjects-countries").click();
  await expect(page.locator("#divisionDock")).toBeHidden();
  await page.locator("#toolFillBtn").click();
  await expect(page.locator("#editorObjects-countries")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".division-layer")).toHaveCSS("pointer-events", "none");
  expect(errors).toEqual([]);
});

test("locating a 1939 division exposes its number and accepts wheel zoom over the card", async ({ page }) => {
  const errors = await openForces(page, "hoi4_1939", "lang=zh");
  await expect(page.locator("#divisionLoadCountry")).toBeEnabled({ timeout: 12_000 });
  await select(page, "divisionCountry", "PRC");
  await page.locator("#divisionLoadCountry").click();
  const target = page.locator("#divisionList [data-unit-id]").filter({ hasText: /115步兵师.*Lie 1/ }).first();
  await target.click();
  const id = await target.getAttribute("data-unit-id");
  await page.locator("#divisionLocate").click();
  await waitForSettled(page, { scenarioId: "hoi4_1939" });
  const card = page.locator(`#map-svg .division-marker[data-division-id="${id}"]`);
  await expect(card.locator(".division-ordinal")).toHaveText("115");
  await expect(page.locator("#divisionInsignia .division-ordinal")).toHaveText("115");
  const scale = () => page.evaluate(async () => (await window.__scenarioForgeTestApi.internals()).state.zoomTransform.k);
  const before = await scale();
  const face = card.locator(".division-face");
  const origin = await face.boundingBox();
  await page.mouse.move(origin.x + origin.width / 2, origin.y + origin.height / 2);
  await page.mouse.wheel(0, -400);
  await expect.poll(scale).toBeGreaterThan(before);
  await waitForSettled(page, { scenarioId: "hoi4_1939" });
  const after = await face.boundingBox();
  expect(Math.abs(after.x - origin.x)).toBeLessThan(3);
  expect(Math.abs(after.y - origin.y)).toBeLessThan(3);
  expect((await forces(page)).selected).toBe(1);
  expect(errors).toEqual([]);
});

test("a mixed counter opens its station list without choosing another country", async ({ page }) => {
  const errors = await openForces(page, "blank_base", "lang=zh");
  await page.locator("#divisionDisplay > summary").click();
  await page.locator("#divisionLegend").click();
  await expect(page.locator("#divisionSymbolKey")).toContainText("同一驻地");
  await page.locator("#divisionLegend").click();
  const countries = await page.locator("#divisionCountry option").evaluateAll(options => options.map(o => o.value).filter(Boolean));
  const [first, second] = countries;
  const point = await screenPoint(page, [121.5, -25.5]);
  await select(page, "divisionCountry", first);
  await placeAt(page, "第12师", point);
  await expect(page.locator("#divisionInsignia .division-ordinal")).toHaveText("12");
  await select(page, "divisionCountry", second);
  await placeAt(page, "第3师", point);
  const cluster = page.locator("#map-svg .division-marker[data-nations='2']");
  await expect(cluster).toHaveAttribute("data-stations", "2");
  await expect(cluster.locator(".division-stack-back")).toHaveCount(0);
  await page.locator("#divisionDockClear").click();
  await cluster.locator(".division-face").click();
  await expect(page.locator("#divisionCountry")).toHaveValue(second);
  await expect(page.locator("#divisionStackList .division-station")).toHaveCount(2);
  await expect(page.locator("#divisionDockClear")).toBeEnabled();
  expect((await forces(page)).selected).toBe(0);
  await page.locator("#divisionStackList [data-unit-id]").filter({ hasText: "第12师" }).click();
  await expect(page.locator("#divisionCountry")).toHaveValue(first);
  await expect(page.locator("#divisionSelectionName")).toHaveText("第12师");
  expect((await forces(page)).selected).toBe(1);
  expect(errors).toEqual([]);
});

test("narrow layouts can place a division and reopen the inspector from the map", async ({ page }) => {
  const errors = collectPageErrors(page);
  await openApp(page, { scenarioId: "blank_base", query: "lang=zh" });
  await page.setViewportSize({ width: 900, height: 800 });
  await waitForSettled(page);
  const position = await screenPoint(page, [121.5, -25.5]);
  await page.locator("#leftPanelToggle").click();
  await page.locator("#editorTaskObjectsBtn").click();
  await page.locator("#editorObjects-divisions").click();
  await page.locator("#divisionInspectSelection").click();
  await expect(page.locator("body")).toHaveClass(/right-drawer-open/);
  await page.locator("#divisionNewName").fill("测试师");
  await page.locator("#divisionPlace").click();
  await expect(page.locator("body")).not.toHaveClass(/drawer-open/);
  await page.mouse.click(position.x, position.y);
  const face = page.locator(".division-marker .division-face");
  await expect(face).toHaveCount(1);
  await face.click();
  await expect(page.locator("body")).toHaveClass(/right-drawer-open/);
  await expect(page.locator("#divisionSelectionName")).toHaveText("测试师");
  expect(errors).toEqual([]);
});
