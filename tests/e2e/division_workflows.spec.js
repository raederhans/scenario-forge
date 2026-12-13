const { test, expect } = require("@playwright/test");
const {
  openApp, waitForSettled, chooseStyledOption, collectPageErrors, screenPoint, saveProjectFile,
} = require("./golden/golden-support");

test.describe.configure({ timeout: 120_000 });
const scenarioId = "hoi4_1936";

async function select(page, id, value) {
  const current = page.locator("#division" + id);
  if (await current.inputValue() === value) return;
  await chooseStyledOption(page, page.locator("#division" + id + " + button"), value);
}

async function openRoster(page) {
  const errors = collectPageErrors(page);
  await openApp(page, { scenarioId, query: "lang=zh" });
  await page.locator("#editorTaskObjectsBtn").click();
  await page.locator("#editorObjects-divisions").click();
  await expect(page.locator("#divisionLoadCountry")).toBeEnabled({ timeout: 12_000 });
  await select(page, "Country", "PRC");
  await page.locator("#divisionLoadCountry").click();
  await expect(page.locator("#divisionList [data-unit-id]")).toHaveCount(8);
  await waitForSettled(page, { scenarioId });
  return errors;
}

async function read(page) {
  return page.evaluate(async () => {
    const { state } = await globalThis.__scenarioForgeTestApi.internals();
    const { divisionEditor: editor } = state;
    return {
      active: editor.active, selected: editor.selectedIds, nation: editor.nationTag,
      markers: state.divisions.map(row => row.anchor),
      units: state.divisions, hqs: state.headquarters, lines: state.operationalLines,
      graphics: state.operationGraphics, preview: editor.preview,
      mode: editor.selectionShape, level: state.annotationView.divisionMapLevel,
    };
  });
}

async function land(page, pair) {
  const point = await screenPoint(page, pair);
  await page.mouse.click(point.x, point.y);
}

test("one filtered report is handled separately from its HQ, a picked sector and the full line", async ({ page }) => {
  const errors = await openRoster(page);
  const initial = await read(page);
  const search = page.locator("#divisionSearch");
  await page.locator("#divisionCommandTab").click();
  await search.fill("第115步兵师");
  const hq = page.locator("#divisionList [data-inspect-hq]");
  await expect(hq).toContainText("1/3");
  await hq.click();
  expect((await read(page)).selected).toHaveLength(0);
  await page.locator("#divisionSelectReports").click();
  expect((await read(page)).selected).toHaveLength(3);
  await expect(page.locator("#divisionScope")).toContainText("2 师");
  await page.locator("#divisionMatchReports").click();
  expect((await read(page)).selected).toHaveLength(1);
  await expect(page.locator("#divisionList [data-hq-id]")).toHaveJSProperty("indeterminate", true);
  await search.clear();
  await page.locator("#divisionSelectAll").click();
  await select(page, "Neighbor", "CHI");
  await page.locator("#divisionLocateSection").click();
  const path = (await read(page)).preview.points;
  await page.locator("#divisionPickBorder").click();
  await land(page, path[0]);
  await expect(page.locator("#divisionDockUndoPoint")).toBeEnabled();
  await page.locator("#divisionDockUndoPoint").click();
  await expect(page.locator("#divisionDockFinish")).toBeDisabled();
  await land(page, path[0]);
  await land(page, path.at(-1));
  await page.locator("#divisionDockFinish").click({ timeout: 5000 });
  await page.locator("#divisionLineEditor summary").click();
  await page.locator("#divisionSectorName").fill("陕北");
  await page.locator("#divisionRenameSector").click();
  await page.locator("#divisionLineEditor summary").click();
  const line = (await read(page)).lines.at(-1);
  expect(line.divisionSections[0].label).toBe("陕北");
  await select(page, "DutySection", line.divisionSections[0].id);
  await page.locator("#divisionAssign").click();
  expect((await read(page)).markers).toEqual(initial.markers);
  const sector = page.locator(".division-sector-label").filter({ hasText: "陕北" });
  await expect(sector.locator(".division-sector-count")).toHaveText("8");
  await page.locator("#divisionDockLasso").click();
  await expect(sector.locator(".division-sector-face")).toHaveCSS("pointer-events", "none");
  await page.locator("#divisionDockPoint").click();
  await page.locator("#divisionDockClear").click();
  await sector.locator(".division-sector-face").click();
  expect((await read(page)).selected).toHaveLength(8);
  await expect(page.locator("#divisionDutySection")).toHaveValue(line.divisionSections[0].id);
  await hq.click();
  const duty = page.locator("#divisionReportDuties button");
  await expect(duty).toContainText("陕北");
  await duty.click();
  expect((await read(page)).selected).toHaveLength(3);
  await search.fill("115 Bubing");
  await page.locator("#divisionList [data-unit-id]").click();
  await expect(page.locator("#divisionDockScope")).toContainText(/1 师.*1 师.*8 师/);
  await page.locator("#divisionDockPreview").click();
  await expect(page.locator(".division-preview circle")).toHaveCount(1);
  await page.keyboard.press("Escape");
  expect((await read(page)).markers).toEqual(initial.markers);
  await page.locator("#divisionDockPreview").click();
  await page.locator("#divisionDockApply").click();
  const single = await read(page);
  expect(single.markers.slice(1)).toEqual(initial.markers.slice(1));
  expect(single.markers[0]).not.toEqual(initial.markers[0]);
  await page.locator("#divisionDockPin").click();
  await page.locator("#divisionDockPreviewAll").click();
  await expect(page.locator(".division-preview circle")).toHaveCount(7);
  await page.locator("#divisionDockApply").click();
  const whole = await read(page);
  expect(whole.markers[0]).toEqual(single.markers[0]);
  expect(whole.markers.slice(1)).not.toEqual(initial.markers.slice(1));
  await page.locator("#undoBtn").click();
  expect((await read(page)).markers).toEqual(single.markers);
  expect(errors).toEqual([]);
});

test("HQ inspection, drag transfer, bilingual editing and restoration keep map sites independent", async ({ page }) => {
  const errors = await openRoster(page);
  const initial = await read(page);
  const unit = initial.units[6];
  const source = page.locator('#divisionList [data-drag-unit="' + unit.id + '"]');
  await page.locator("#divisionCommandTab").click();
  await page.locator("#divisionList [data-unit-id]").first().click();
  await page.locator("#divisionMove").click();
  await expect(page.locator("#divisionPending")).toBeVisible();
  await page.locator("#divisionList [data-unit-id]").nth(1).click();
  await expect(page.locator("#divisionPending")).toBeHidden();
  await page.locator("#divisionNewHq").click();
  await expect(page.locator("#divisionHqName")).toBeVisible();
  await page.locator("#divisionList [data-unit-id]").first().click();
  await expect(page.locator("#divisionHqForm")).toBeHidden();
  expect((await read(page)).hqs).toEqual(initial.hqs);
  expect((await read(page)).markers).toEqual(initial.markers);
  await page.locator("#divisionClear").click();
  await expect(source).toContainText("延安");
  const group = page.locator("#divisionList [data-drag-hq]");
  await source.dragTo(group, { timeout: 6000 });
  const changed = await read(page);
  expect(changed.units[6].hqId).toBe(initial.hqs[0].id);
  expect(changed.markers).toEqual(initial.markers);
  await page.locator("#divisionChain [data-parent-id]").click();
  await page.locator("#divisionPlaceHq").click();
  await land(page, [109.48, 36.58]);
  await expect(page.locator(".division-hq-marker[data-force-role='placed-hq']")).toHaveCount(1);
  const stationed = await read(page);
  expect(stationed.markers).toEqual(initial.markers);
  expect(stationed.hqs[0].anchor.featureId).toBeTruthy();
  await page.locator("#divisionBack").click();
  expect((await read(page)).selected).toEqual([unit.id]);
  await page.locator("#divisionEditUnit summary").click();
  await page.locator("#divisionUnitName").fill("自定义师");
  await page.locator("#divisionSaveUnit").click();
  await expect(page.locator("#divisionSelectionName")).toHaveText("自定义师");
  await page.locator("#divisionOrigin summary").click();
  await page.locator("#divisionRestoreIdentity").click();
  expect((await read(page)).units[6].hqId).toBe("");
  await page.locator("#divisionDisplay summary").click();
  await select(page, "Names", "dual");
  await expect(source).toContainText(unit.label);
  await select(page, "MapLevel", "army");
  await expect(page.locator(".division-hq-marker[data-force-role='aggregate']")).toHaveCount(1);
  await expect(page.locator(".division-hq-marker[data-force-role='placed-hq']")).toHaveCount(1);
  await page.locator("#undoBtn").click();
  expect((await read(page)).level).toBe("division");
  expect(errors).toEqual([]);
});

test("rally, theater and direction retain distinct linked selections across save and reload", async ({ page }, testInfo) => {
  const errors = await openRoster(page);
  const initial = await read(page);
  await page.locator("#divisionCommandTab").click();
  await page.locator("#divisionList [data-hq-id]").check();
  await page.locator("#divisionPlans summary").click();
  await expect(page.locator("#divisionRally .sample-flag")).toBeVisible();
  await expect(page.locator("#divisionTheater .sample-zone-wash")).toBeVisible();
  await expect(page.locator("#divisionArrow .sample-shaft-detail")).toBeVisible();
  await page.locator("#divisionPlanName").fill("陕北集结");
  await page.locator("#divisionPlanNote").fill("编组与集结");
  await page.locator("#divisionRally").click();
  await land(page, [108.92, 35]);
  await expect(page.locator(".operation-graphic")).toHaveCount(1);
  await select(page, "PlanSelect", "");
  await page.locator("#divisionPlanName").fill("陕北战区");
  await page.locator("#divisionTheater").click();
  for (const pair of [[105,38], [111,38], [111,33], [105,33]]) await land(page, pair);
  await page.locator("#divisionDockFinish").click();
  await page.locator("#divisionInsidePlan").click();
  expect((await read(page)).selected.length).toBeGreaterThan(3);
  await select(page, "PlanSelect", "");
  await page.locator("#divisionPlanName").fill("方向");
  await page.locator("#divisionArrow").click();
  await land(page, [107,35]);
  await land(page, [110,37]);
  await page.locator("#divisionDockFinish").click();
  const result = await read(page);
  expect(result.markers).toEqual(initial.markers);
  expect(result.graphics.map(row => row.kind)).toEqual(["rally", "theater", "attack"]);
  expect(result.graphics[0].forcePlan.note).toBe("编组与集结");
  expect(result.graphics[0].forcePlan.unitIds).toHaveLength(3);
  expect(result.graphics[2].forcePlan.unitIds).toEqual(result.selected);
  const rallyLabel = page.locator(".operation-graphic-label").filter({ hasText: "陕北集结" });
  await expect(rallyLabel).toHaveCSS("cursor", "pointer");
  await page.locator("#divisionDockLasso").click();
  await expect(rallyLabel).toHaveCSS("pointer-events", "none");
  await page.locator("#divisionDockPoint").click();
  await expect(rallyLabel).toHaveCSS("pointer-events", "all");
  await page.locator("#divisionDockMove").click();
  await expect(rallyLabel).toHaveCSS("pointer-events", "none");
  await page.locator("#divisionDockCancel").click();
  await expect(rallyLabel).toHaveCSS("pointer-events", "all");
  await page.locator("#divisionDockClear").click();
  await rallyLabel.click({ timeout: 5000 });
  expect((await read(page)).selected).toEqual(result.graphics[0].forcePlan.unitIds);
  await page.locator("#divisionDetachPlan").click();
  expect((await read(page)).graphics[0].forcePlan).toBeUndefined();
  await page.locator("#undoBtn").click();
  expect((await read(page)).graphics[0].forcePlan).toEqual(result.graphics[0].forcePlan);
  const file = await saveProjectFile(page, testInfo.outputPath("linked-plans.project.json"));
  await openApp(page, { scenarioId, query: "lang=zh" });
  await page.locator("#projectFileInput").setInputFiles(file);
  await expect.poll(async () => (await read(page)).graphics.length, { timeout: 20000 }).toBe(3);
  const restored = await read(page);
  expect(restored.graphics.map(row => row.forcePlan)).toEqual(result.graphics.map(row => row.forcePlan));
  expect(restored.markers).toEqual(initial.markers);
  expect(errors).toEqual([]);
});

test("rectangle, lasso subtraction and cancellation operate on real stations", async ({ page }) => {
  const errors = await openRoster(page);
  const initial = await read(page);
  const station = initial.units[6].anchor;
  const point = await screenPoint(page, [station.lon, station.lat]);
  const draw = async (path, cancel = false) => {
    await page.mouse.move(point.x + path[0][0], point.y + path[0][1]);
    await page.mouse.down();
    for (const [dx, dy] of path.slice(1)) await page.mouse.move(point.x + dx, point.y + dy, { steps: 5 });
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  await page.locator("#divisionDockRect").click();
  await draw([[-5,-5],[5,5]]);
  const expected = initial.units.filter(unit => unit.anchor.lon === station.lon && unit.anchor.lat === station.lat);
  expect(expected).toHaveLength(2);
  expect((await read(page)).selected.sort()).toEqual(expected.map(row => row.id).sort());
  await page.locator("#divisionDockLasso").click();
  await page.keyboard.down("Alt");
  await draw([[-5,-5],[5,-5],[5,5],[-5,5],[-5,-5]]);
  await page.keyboard.up("Alt");
  expect((await read(page)).selected).toHaveLength(0);
  await draw([[-12,-12],[12,-12],[12,12],[-12,12]], true);
  expect((await read(page)).selected).toHaveLength(0);
  await page.keyboard.press("Escape");
  expect((await read(page)).mode).toBe("");
  expect((await read(page)).markers).toEqual(initial.markers);
  expect(errors).toEqual([]);
});
