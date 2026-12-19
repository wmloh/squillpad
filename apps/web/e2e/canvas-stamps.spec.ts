import {
  canonicalPage,
  chooseRectangle,
  drag,
  expect,
  expectSaved,
  openNewPage,
  pageElements,
  stroke,
  test,
} from "./support";

test("captures, recolors, places and promotes drawing stamps at FHD", async ({ page }, info) => {
  await page.goto("/");
  const canvas = await openNewPage(page);
  const originalBounds = (await canvas.boundingBox())!;
  const x = originalBounds.x + 180;
  const y = originalBounds.y + 180;
  await chooseRectangle(page);
  const shapeColors = page.getByRole("group", { name: "Shape colors", exact: true });
  await shapeColors.locator('button[aria-pressed="true"]').click();
  const paletteEditor = page.getByRole("dialog", { name: "shape palette color editor" });
  const exactColor = paletteEditor.getByLabel("Exact hex color");
  await exactColor.fill("#8a1830");
  await exactColor.press("Enter");
  await paletteEditor.getByRole("button", { name: "Close palette editor" }).click();
  await expect(paletteEditor).toBeHidden();
  await drag(page, x, y, 120, 90);
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await stroke(page, [
    [x + 160, y + 20],
    [x + 180, y + 50],
    [x + 210, y + 15],
  ]);
  await expectSaved(page, (content) => content.canvas.length === 2);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await canvas.focus();
  await page.keyboard.press("Control+a");
  await expect(page.locator(".canvas-element.is-selected")).toHaveCount(2);
  await page.mouse.click(x + 60, y, { button: "right" });
  const menu = page.getByRole("menu", { name: "Selected canvas elements" });
  await expect(menu.getByRole("menuitem")).toHaveCount(2);
  await expect(menu.getByRole("menuitem", { name: "Create temporary stamp" })).toBeVisible();
  await menu.screenshot({ path: info.outputPath("selection-menu.png") });
  const paletteColors = await shapeColors
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label")!.replace("Use shape color ", "")),
    );
  await menu.getByRole("menuitem", { name: "Change color", exact: true }).click();
  const palette = menu.getByRole("group", { name: "Palette colors" });
  await expect(palette.getByRole("menuitem")).toHaveCount(paletteColors.length);
  for (const color of paletteColors)
    await expect(
      palette.getByRole("menuitem", { name: `Change color to ${color}`, exact: true }),
    ).toBeVisible();
  await menu.screenshot({ path: info.outputPath("selection-palette.png") });
  await palette.getByRole("menuitem", { name: "Change color to #8a1830", exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expectSaved(page, (content) =>
    content.canvas.every((element) =>
      element.kind === "ink"
        ? element.style.color === "#8a1830"
        : element.kind === "shape" && element.style.strokeColor === "#8a1830",
    ),
  );
  await page.mouse.click(x + 60, y, { button: "right" });
  await menu.getByRole("menuitem", { name: "Create temporary stamp" }).click();
  const panel = page.getByRole("complementary", { name: "Stamps" });
  await expect(panel).toBeVisible();
  await expect(panel.getByTitle("Temporary stamp for this browser session")).toBeVisible();
  await expect
    .poll(() => panel.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(panel.getByRole("tooltip")).toBeHidden();
  await panel.getByRole("button", { name: "Stamp placement help" }).hover();
  await expect(panel.getByRole("tooltip")).toBeVisible();
  await expect(panel.getByRole("tooltip")).toContainText("Escape stops stamping");
  await panel.screenshot({ path: info.outputPath("light-help.png") });
  const groupedToggle = panel.getByRole("checkbox", { name: "Paste as grouped" });
  await expect(groupedToggle).toHaveClass("toggle-switch__input");
  await groupedToggle.check();
  await expect(groupedToggle).toBeChecked();
  const promote = panel.getByRole("button", { name: "Make stamp 1 permanent" });
  const remove = panel.getByRole("button", { name: "Delete stamp 1" });
  const actionsBounds = (await panel.locator(".canvas-stamp-actions").boundingBox())!;
  const promoteBounds = (await promote.boundingBox())!;
  const removeBounds = (await remove.boundingBox())!;
  expect(promoteBounds.x - actionsBounds.x).toBeLessThan(6);
  expect(actionsBounds.x + actionsBounds.width - removeBounds.x - removeBounds.width).toBeLessThan(
    6,
  );
  for (const button of [promote, remove]) {
    const box = (await button.boundingBox())!;
    const icon = (await button.locator("svg").boundingBox())!;
    expect(icon.x + icon.width / 2).toBeCloseTo(box.x + box.width / 2, 0);
    expect(icon.y + icon.height / 2).toBeCloseTo(box.y + box.height / 2, 0);
  }
  await remove.hover();
  await expect(remove).toHaveCSS("color", "rgb(138, 24, 48)");
  await panel.screenshot({ path: info.outputPath("light-stamp-actions.png") });
  await panel.getByRole("button", { name: "Select stamp 1" }).click();
  const bounds = (await canvas.boundingBox())!;
  const ghost = canvas.locator(".canvas-stamp-placement-preview");
  await page.mouse.move(bounds.x + 500, bounds.y + 270);
  await expect(ghost.locator(".canvas-stamp-placement-element")).toHaveCount(2);
  await expect(ghost).toHaveCSS("opacity", "0.5");
  const ghostStart = (await ghost
    .locator(".canvas-stamp-placement-element")
    .first()
    .boundingBox())!;
  await page.mouse.move(bounds.x + 550, bounds.y + 300);
  const ghostEnd = (await ghost.locator(".canvas-stamp-placement-element").first().boundingBox())!;
  expect(ghostEnd.x - ghostStart.x).toBeCloseTo(50, 0);
  expect(ghostEnd.y - ghostStart.y).toBeCloseTo(30, 0);
  const ghostInkPath = await ghost
    .locator(".canvas-stamp-placement-element")
    .last()
    .locator("path")
    .getAttribute("d");
  await expect(pageElements(page)).toHaveCount(2);
  await canvas.screenshot({ path: info.outputPath("stamp-placement-preview.png") });
  await page.mouse.click(bounds.x + 550, bounds.y + 300);
  await expect(pageElements(page)).toHaveCount(4);
  await expect(page.locator(".canvas-element.is-selected")).toHaveCount(2);
  await expectSaved(
    page,
    (content) =>
      content.canvas.length === 4 &&
      content.canvas[2]?.groupId !== undefined &&
      content.canvas[2]?.groupId === content.canvas[3]?.groupId,
  );
  const latest = (await canonicalPage(page)).canvas.slice(2);
  const placedInk = page.locator(
    `[data-canvas-element-id="${latest.find((element) => element.kind === "ink")!.id}"]`,
  );
  await expect(placedInk.locator(".canvas-vector path")).toHaveAttribute("d", ghostInkPath!);
  const placedShape = page.locator(
    `[data-canvas-element-id="${latest.find((element) => element.kind === "shape")!.id}"]`,
  );
  const shapeBounds = (await placedShape.boundingBox())!;
  expect(shapeBounds.x).toBeCloseTo(ghostEnd.x, 0);
  expect(shapeBounds.y).toBeCloseTo(ghostEnd.y, 0);
  await drag(page, shapeBounds.x + shapeBounds.width / 2, shapeBounds.y + 1, 80, 40);
  await expectSaved(
    page,
    (content) =>
      content.canvas.length === 4 &&
      latest.every((old) => {
        const moved = content.canvas.find(({ id }) => id === old.id);
        return (
          moved !== undefined &&
          moved.position[0] > old.position[0] &&
          moved.position[1] > old.position[1]
        );
      }),
  );
  await panel.getByRole("checkbox", { name: "Paste as grouped" }).uncheck();
  await page.mouse.click(bounds.x + 800, bounds.y + 450);
  await expectSaved(
    page,
    (content) =>
      content.canvas.length === 6 &&
      content.canvas.slice(4).every((element) => element.groupId === undefined),
  );
  await page.keyboard.press("Escape");
  await expect(ghost).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Select stamp 1" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await panel.getByRole("button", { name: "Close stamps" }).click();
  await expect(panel).toHaveCount(0);
  const trigger = page.getByRole("button", { name: "Stamps", exact: true });
  await expect(trigger).toBeFocused();
  await page.reload();
  await trigger.click();
  await expect(panel.getByTitle("Temporary stamp for this browser session")).toBeVisible();
  const otherTab = await page.context().newPage();
  await otherTab.goto(page.url());
  await otherTab.getByRole("button", { name: "Stamps", exact: true }).click();
  const otherPanel = otherTab.getByRole("complementary", { name: "Stamps" });
  await expect(otherPanel.getByRole("button", { name: "Select stamp 1" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Make stamp 1 permanent" }).click();
  await expect(otherPanel.getByRole("button", { name: "Select stamp 1" })).toBeVisible();
  await otherTab.close();
  await expect(panel.getByTitle("Temporary stamp for this browser session")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Select stamp 1" })).toBeVisible();
  await page.reload();
  await trigger.click();
  await expect(panel.getByRole("button", { name: "Select stamp 1" })).toBeVisible();
  await expect(panel.getByTitle("Temporary stamp for this browser session")).toHaveCount(0);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("button", { name: "Enter fullscreen" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await remove.hover();
  await expect(remove).toHaveCSS("color", "rgb(255, 184, 193)");
  await panel.screenshot({ path: info.outputPath("dark-fullscreen.png") });
  await remove.click();
  await expect(panel.getByRole("button", { name: "Select stamp 1" })).toHaveCount(0);
  await page.getByRole("button", { name: "Exit fullscreen" }).click();
  await expectSaved(page, (content) => content.canvas.length === 6);
});

test.describe("touch stamping", () => {
  test.use({ hasTouch: true, viewport: { width: 2560, height: 1440 } });
  test("places stamps on the active layer with touch at QHD", async ({ page }) => {
    await page.goto("/");
    const canvas = await openNewPage(page);
    const bounds = (await canvas.boundingBox())!;
    const x = bounds.x + 250;
    const y = bounds.y + 220;
    await chooseRectangle(page);
    await drag(page, x, y, 120, 90);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await canvas.focus();
    await page.keyboard.press("Control+a");
    await page.mouse.click(x + 60, y, { button: "right" });
    await page.getByRole("menuitem", { name: "Create temporary stamp" }).click();
    const stamps = page.getByRole("complementary", { name: "Stamps" });
    const layersTrigger = page.getByRole("button", { name: "Layers", exact: true });
    await layersTrigger.click();
    const layers = page.getByLabel("Page layers");
    await layers.getByRole("button", { name: "New layer", exact: true }).click();
    await layers.getByLabel("Layer name").fill("Stamp copies");
    await layers.getByLabel("Layer name").press("Enter");
    await expect(layers.getByRole("region", { name: "Stamp copies" })).toHaveAttribute(
      "data-active",
      "true",
    );
    await layersTrigger.click();
    await expect(layers).toBeHidden();
    await stamps.getByRole("button", { name: "Select stamp 1" }).tap();
    const updated = (await canvas.boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: updated.x + 650, y: updated.y + 420, id: 1 }],
    });
    await expect(canvas.locator(".canvas-stamp-placement-element")).toBeVisible();
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await touch.detach();
    await expect(canvas.locator(".canvas-stamp-placement-preview")).toHaveCount(0);
    await expect(page.locator(".canvas-element.is-selected")).toHaveCount(1);
    await page.touchscreen.tap(updated.x + 950, updated.y + 620);
    await expectSaved(page, (content) => {
      const layerId = content.layers?.find(({ name }) => name === "Stamp copies")?.id;
      return (
        layerId !== undefined &&
        content.canvas.length === 3 &&
        content.canvas.filter((record) => record.layerId === layerId).length === 2
      );
    });
    await page.getByRole("button", { name: "Hand", exact: true }).tap();
    await expect(stamps.getByRole("button", { name: "Select stamp 1" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await stamps.getByRole("button", { name: "Delete stamp 1" }).tap();
    await expect(stamps.getByRole("button", { name: "Select stamp 1" })).toHaveCount(0);
    await expect(pageElements(page)).toHaveCount(3);
  });
});

test.describe("bounded stamp previews", () => {
  test.use({ viewport: { width: 3440, height: 1440 } });
  test("previews the fitted placement at a bounded page edge at UWQHD", async ({ page }, info) => {
    await page.goto("/");
    await page.locator(".notebook-home").getByRole("button", { name: "New bounded page" }).click();
    const picker = page.getByRole("dialog", { name: "New bounded page" });
    await picker.getByRole("combobox", { name: "Page size" }).click();
    await picker.getByRole("option", { name: /^Widescreen /u }).click();
    await picker.getByRole("button", { name: "Create page" }).click();
    const canvas = page.getByLabel("Bounded page canvas", { exact: true });
    const boundary = canvas.locator(".canvas-page-boundary");
    await expect(boundary).toBeVisible();
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    const frame = (await boundary.boundingBox())!;
    await chooseRectangle(page);
    await drag(page, frame.x + 200, frame.y + 200, 160, 100);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await canvas.focus();
    await page.keyboard.press("Control+a");
    const shape = (await pageElements(page).first().boundingBox())!;
    await page.mouse.click(shape.x + shape.width / 2, shape.y + 1, { button: "right" });
    await page.getByRole("menuitem", { name: "Create temporary stamp" }).click();
    await page.getByRole("button", { name: "Select stamp 1" }).click();
    const edge = (await boundary.boundingBox())!;
    const target = { x: edge.x + edge.width - 5, y: edge.y + edge.height - 5 };
    await page.mouse.move(target.x, target.y);
    const preview = canvas.locator(".canvas-stamp-placement-element");
    await expect(preview).toBeVisible();
    const previewBounds = (await preview.boundingBox())!;
    expect(previewBounds.x + previewBounds.width).toBeCloseTo(edge.x + edge.width, 0);
    expect(previewBounds.y + previewBounds.height).toBeCloseTo(edge.y + edge.height, 0);
    await canvas.screenshot({ path: info.outputPath("bounded-dark-preview.png") });
    await page.mouse.click(target.x, target.y);
    await expectSaved(page, (content) => content.canvas.length === 2);
    const pasted = (await pageElements(page).last().boundingBox())!;
    expect(pasted.x).toBeCloseTo(previewBounds.x, 0);
    expect(pasted.y).toBeCloseTo(previewBounds.y, 0);
  });
});
