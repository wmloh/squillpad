import { canonicalPage, drag, expect, expectSaved, openNewPage, test } from "./support";

test("records explicit takes for one layer and replays surviving ink after reopening", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const panel = page.getByLabel("Page layers");
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  const layersTab = panel.getByRole("tab", { name: "Layers", exact: true });
  const replayTab = panel.getByRole("tab", { name: "Ink replay", exact: true });
  const start = panel.getByRole("button", { name: "Start recording" });
  const stop = panel.getByRole("button", { name: "Stop recording" });
  const defaultLayer = panel.getByRole("button", { name: "Default", exact: true });
  await expect(layersTab).toHaveAttribute("aria-selected", "true");
  await expect(start).toBeHidden();
  await layersTab.press("ArrowRight");
  await expect(replayTab).toBeFocused();
  await expect(start).toBeDisabled();
  await replayTab.press("ArrowLeft");
  await defaultLayer.click();
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + 250;
  const y = bounds.y + 200;
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await drag(page, x, y, 200, 25);

  await panel.getByRole("button", { name: "New layer" }).click();
  const rename = panel.getByLabel("Layer name");
  await rename.fill("Sketch");
  await rename.press("Enter");
  const sketch = panel.getByRole("button", { name: "Sketch", exact: true });
  await sketch.click();
  await replayTab.click();
  await start.click();
  await expect(stop).toBeFocused();
  await expect(layersTab).toBeDisabled();
  await page.mouse.move(x, y + 150);
  await page.mouse.down();
  await page.mouse.move(x + 240, y + 180, { steps: 42 });
  await page.mouse.up();
  await expectSaved(page, (p) => p.canvas.length === 2);
  const first = await canonicalPage(page);
  const recorded = first.canvas[1]!;
  expect(first.layers?.find((layer) => layer.name === "Sketch")?.inkReplayTakes).toBeUndefined();
  await stop.click();

  const readTakes = (p: Awaited<ReturnType<typeof canonicalPage>>) =>
    Object.values(p.layers?.find((layer) => layer.name === "Sketch")?.inkReplayTakes ?? {});
  await expectSaved(page, (p) => readTakes(p).length === 1);
  await start.click();
  await page.mouse.move(x, y + 300);
  await page.mouse.down();
  for (const [dx, dy] of [
    [90, -2],
    [182, 2],
    [180, 60],
    [178, 118],
    [95, 122],
    [-1, 118],
    [2, 60],
    [2, 2],
  ] as const) {
    await page.mouse.move(x + dx, y + 300 + dy, { steps: 3 });
  }
  await expect(canvas.locator(".canvas-shape-preview rect")).toBeVisible();
  await page.mouse.up();
  await stop.click();
  await expectSaved(page, (p) => readTakes(p).length === 2);
  const saved = await canonicalPage(page);
  const converted = saved.canvas.find((record) => record.kind === "shape")!;
  expect(readTakes(saved).map((take) => take.steps[0]?.elementId)).toEqual(
    expect.arrayContaining([recorded.id, converted.id]),
  );

  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.mouse.click(x + 20, y + 152);
  await layersTab.click();
  await panel
    .getByRole("region", { name: "Default" })
    .getByRole("button", { name: "Move selected objects here" })
    .click();
  await expectSaved(
    page,
    (p) => p.canvas.find((record) => record.id === recorded.id)?.layerId === undefined,
  );
  await page.reload();

  const mark = page.locator(`[data-canvas-element-id="${recorded.id}"] path`);
  const background = page.locator(`[data-canvas-element-id="${first.canvas[0]!.id}"] path`);
  await expect(mark).toBeVisible();
  const fullPath = await mark.getAttribute("d");
  await replayTab.click();
  const takes = panel.getByRole("combobox", { name: "Ink replay take" });
  const takeOptions = panel.getByRole("listbox");
  await takes.click();
  await expect(takeOptions.getByRole("option")).toHaveCount(2);
  await replayTab.click();
  await expect(takeOptions).toBeHidden();
  await takes.press("ArrowDown");
  await expect(takeOptions).toBeVisible();
  await takes.press("Escape");
  await expect(takes).toBeFocused();
  await expect(takeOptions).toBeHidden();
  await takes.press("End");
  await takes.press("Enter");
  await expect(takes).toHaveText(/Take 1/);
  await panel.screenshot({ path: info.outputPath("replay-controls-light.png") });
  await panel.getByRole("button", { name: "Replay", exact: true }).click();
  await expect(background).toBeVisible();
  await expect
    .poll(() => mark.getAttribute("d", { timeout: 200 }).catch(() => null))
    .not.toBe(fullPath);
  await expect(mark).toHaveAttribute("d", fullPath!);
  await expect(panel.getByRole("button", { name: "Replay", exact: true })).toBeVisible();
  await expectSaved(page, (p) => readTakes(p).length === 2 && p.canvas.length === 3);

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await takes.press("Home");
  await takes.press("Enter");
  await expect(takes).toHaveText(/Take 2/);
  await panel.screenshot({ path: info.outputPath("replay-controls-dark.png") });
  const shape = page.locator(`[data-canvas-element-id="${converted.id}"] rect`);
  await panel.getByRole("button", { name: "Replay", exact: true }).click();
  await expect(shape).toBeHidden();
  await expect(shape).toBeVisible();

  await layersTab.click();
  await sketch.click();
  await replayTab.click();
  await start.click();
  const originalUrl = page.url();
  const homeUrl = originalUrl.split("/sections/")[0] + "/home";
  const leave = page.getByRole("alertdialog", { name: "Discard unfinished ink recording?" });
  await page.evaluate((hash) => {
    location.hash = hash;
  }, new URL(homeUrl).hash);
  await expect(leave).toBeVisible();
  await expect(page).toHaveURL(originalUrl);
  await leave.getByRole("button", { name: "Cancel" }).click();
  await expect(leave).toBeHidden();
  await expect(stop).toBeVisible();
  await page.evaluate((hash) => {
    location.hash = hash;
  }, new URL(homeUrl).hash);
  await leave.getByRole("button", { name: "Discard recording" }).click();
  await expect(page).toHaveURL(homeUrl);
  await expect(canvas).toBeHidden();
});
