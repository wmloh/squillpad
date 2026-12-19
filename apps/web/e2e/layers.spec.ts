import {
  test,
  openNewPage,
  expect,
  chooseRectangle,
  drag,
  expectSaved,
  pageElements,
  canonicalPage,
} from "./support";

test("manages named layers at QHD", async ({ page }, info) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const trigger = page.getByRole("button", { name: "Layers", exact: true });
  const panel = page.getByLabel("Page layers");
  const row = panel.getByRole("region", { name: "Notes" });
  const objects = pageElements(page);
  await trigger.click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  expect(
    await panel.evaluate((el) =>
      parseFloat(getComputedStyle(el).getPropertyValue("--menu-origin-x")),
    ),
  ).toBeLessThan(0);
  await panel.getByRole("button", { name: "New layer", exact: true }).click();
  const rename = panel.getByLabel("Layer name");
  await rename.fill("Notes");
  await rename.press("Enter");
  await expect(row).toHaveAttribute("data-active", "true");
  await panel.screenshot({ path: info.outputPath("light.png") });
  await row.getByRole("button", { name: "Notes", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  await chooseRectangle(page);
  await expect(panel).toHaveAttribute("data-phase", "open");
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + 270,
    y = bounds.y + 240;
  await drag(page, x, y, 200, 120);
  await expectSaved(page, (p) => p.canvas.length === 1 && !!p.canvas[0]?.layerId);
  await expect(panel).toHaveAttribute("data-phase", "open");
  await page.reload();
  await expect(objects).toHaveCount(1);
  await expect(panel).toHaveAttribute("data-phase", "open");
  await expect(row).toHaveAttribute("data-active", "true");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  const shape = (await objects.boundingBox())!;
  await page.mouse.click(shape.x + 1, shape.y + 20);
  await expect(row).toHaveAttribute("data-selected", "true");
  const base = panel.getByRole("region", { name: "Default" });
  await base.getByRole("button", { name: "Move selected objects here" }).click();
  await expect(base).toHaveAttribute("data-selected", "true");
  await row.getByRole("button", { name: "Move selected objects here" }).click();
  await expect(row).toHaveAttribute("data-selected", "true");
  await row.getByTitle("Lock layer").click();
  await expect(objects).toHaveAttribute("data-locked", "true");
  await chooseRectangle(page);
  await drag(page, x + 300, y, 150, 100);
  await expect(page.getByText(/Notes.*is locked/)).toBeVisible();
  await expect(objects).toHaveCount(1);
  await row.getByTitle("Hide layer").click();
  await expect(objects).toHaveCount(0);
  await chooseRectangle(page);
  await drag(page, x + 300, y, 150, 100);
  await expect(page.getByText(/Notes.*is hidden/)).toBeVisible();
  await row.getByTitle("Show layer").click();
  await row.getByTitle("Unlock layer").click();
  await row.getByRole("button", { name: "Notes options" }).click();
  await row.getByText("Delete", { exact: true }).click();
  const deletion = page.getByRole("alertdialog", { name: "Delete “Notes”?" });
  await expect(deletion).toBeVisible();
  await deletion.getByRole("button", { name: "Move objects to Default" }).click();
  await expect(deletion).toBeHidden();
  await expectSaved(page, (p) => p.canvas.length === 1 && !p.canvas[0]?.layerId);
  await page.keyboard.press("Control+z");
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Notes options" }).click();
  await row.getByText("Delete", { exact: true }).click();
  await deletion.getByRole("button", { name: "Delete layer and objects" }).click();
  await expect(deletion).toBeHidden();
  await expect(objects).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expectSaved(page, (p) => !!p.canvas[0]?.layerId);
  await expect.poll(async () => (await canonicalPage(page)).canvas[0]?.locked).toBeUndefined();
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  await page.getByRole("button", { name: "Enter fullscreen" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(panel).toHaveAttribute("data-phase", "open");
  await panel.getByRole("button", { name: "New layer", exact: true }).click();
  await rename.fill("Sketch");
  await rename.press("Enter");
  await row.getByRole("button", { name: "Reorder Notes" }).press("ArrowUp");
  await expect(panel.getByRole("region").first()).toHaveAccessibleName("Notes");
  await row.getByRole("button", { name: "Notes options" }).click();
  await panel.screenshot({ path: info.outputPath("dark.png") });
  await row.getByText("Delete", { exact: true }).click();
  await expect(deletion).toHaveAttribute("data-confirmation-phase", "open");
  expect(await deletion.evaluate((element) => element.matches(":modal"))).toBe(true);
  await deletion.screenshot({ path: info.outputPath("fullscreen-confirmation-dark.png") });
  await deletion.getByRole("button", { name: "Cancel" }).click();
  await expect(deletion).toBeHidden();
  await expect(row).toBeVisible();
  await trigger.click();
  await expect(panel).toBeHidden();
});

test("switches, fades, copies, merges and docks layers from the open panel", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const trigger = page.getByRole("button", { name: "Layers", exact: true });
  const panel = page.getByLabel("Page layers");
  const objects = pageElements(page);
  const layersOf = async () =>
    ((await canonicalPage(page)) as { layers?: { name: string; opacity?: number }[] }).layers ?? [];
  await trigger.click();
  await panel.getByRole("button", { name: "New layer", exact: true }).click();
  await panel.getByLabel("Layer name").fill("Sketch");
  await panel.getByLabel("Layer name").press("Enter");
  const sketch = panel.getByRole("region", { name: "Sketch" });
  const base = panel.getByRole("region", { name: "Default" });

  // Draw one shape on each layer, switching layers by clicking rows while the tool stays active.
  await chooseRectangle(page);
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + 300,
    y = bounds.y + 260;
  await drag(page, x, y, 160, 100);
  await base.getByRole("button", { name: "Default", exact: true }).click();
  await drag(page, x + 300, y, 160, 100);
  await expectSaved(page, (p) => p.canvas.length === 2);

  // Opacity fades only the layer's objects and is saved with the layer.
  await sketch.getByRole("button", { name: "Sketch options" }).click();
  await sketch.getByLabel("Layer opacity").fill("40");
  await expect(sketch.getByText("40%", { exact: true }).first()).toBeVisible();
  const sketchShape = page.locator("[data-canvas-element-id]").filter({ has: page.locator("*") });
  await expect
    .poll(() =>
      sketchShape.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).opacity)),
    )
    .toEqual(expect.arrayContaining(["0.4", "1"]));
  await expect
    .poll(async () => (await layersOf()).find((l) => l.name === "Sketch")?.opacity)
    .toBe(0.4);
  await panel.screenshot({ path: info.outputPath("options.png") });

  // Duplicate copies the layer and its objects above it; merge down folds the copy back.
  await sketch.getByText("Duplicate", { exact: true }).click();
  const copy = panel.getByRole("region", { name: "Sketch copy" });
  await expect(copy).toHaveAttribute("data-active", "true");
  await expect(objects).toHaveCount(3);
  await expect(panel.getByRole("region").first()).toHaveAccessibleName("Sketch copy");
  await copy.getByRole("button", { name: "Sketch copy options" }).click();
  await copy.getByText("Merge down", { exact: true }).click();
  await expect(copy).toHaveCount(0);
  await expect(sketch).toHaveAttribute("data-active", "true");
  await expect(objects).toHaveCount(3);
  await expectSaved(page, (p) => p.canvas.length === 3);

  // Dragging a selected object onto a row moves it to that layer without moving it on the page.
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const target = (await base.boundingBox())!;
  const before = await canonicalPage(page);
  await drag(page, x + 2, y + 50, target.x + 60 - x - 2, target.y + target.height / 2 - y - 50);
  await expectSaved(page, (p) => p.canvas.filter((record) => !record.layerId).length === 2);
  const after = await canonicalPage(page);
  expect(after.canvas.map((record) => record.position).sort()).toEqual(
    before.canvas.map((record) => record.position).sort(),
  );

  // Dragging a row's grip reorders layers.
  const grip = (await sketch.getByRole("button", { name: "Reorder Sketch" }).boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, target.y - 4, { steps: 6 });
  await page.mouse.up();
  await expect(panel.getByRole("region").first()).toHaveAccessibleName("Sketch");

  // The panel starts on the left, docks right at the dropped height near the right edge, and
  // collapses to layer buttons.
  await expect(panel).toHaveAttribute("data-dock", "left");
  const handle = (await panel.getByRole("button", { name: "Move layers panel" }).boundingBox())!;
  const panelTop = (await panel.boundingBox())!.y;
  await page.mouse.move(handle.x + 5, handle.y + 5);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 10, handle.y + 85, { steps: 10 });
  await page.mouse.up();
  await expect(panel).toHaveAttribute("data-dock", "right");
  await expect.poll(async () => (await panel.boundingBox())!.y - panelTop).toBeCloseTo(80, -1);
  await panel.getByRole("button", { name: "Collapse layers panel" }).click();
  await expect(panel).toHaveAttribute("data-collapsed", "true");
  await panel.getByRole("button", { name: "Default", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Default", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panel.screenshot({ path: info.outputPath("collapsed.png") });
  await page.reload();
  await expect(panel).toHaveAttribute("data-dock", "right");
  await expect(panel).toHaveAttribute("data-collapsed", "true");
  await panel.getByRole("button", { name: "Expand layers panel" }).click();

  // With the panel closed, the picker names the drawing layer and switches it.
  await panel.getByRole("button", { name: "Close layers" }).click();
  const picker = page.getByRole("button", { name: /Drawing on/ });
  const pickerRoot = page.locator(".active-layer-picker");
  await expect(picker).toContainText("Default");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect(pickerRoot).toHaveCSS("opacity", "0.65");
  await picker.click();
  await expect(pickerRoot).toHaveCSS("opacity", "1");
  await page.getByRole("option", { name: /Sketch/ }).click();
  await expect(picker).toContainText("Sketch");
  await picker.click();
  await page.getByRole("button", { name: "Show layers panel" }).click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  await expect(panel.getByRole("region", { name: "Sketch" })).toHaveAttribute(
    "data-active",
    "true",
  );
});
