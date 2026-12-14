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
  await panel.getByText("+ New layer").click();
  const rename = panel.getByLabel("Layer name");
  await rename.fill("Notes");
  await rename.press("Enter");
  await expect(row).toHaveAttribute("data-active", "true");
  await panel.screenshot({ path: info.outputPath("light.png") });
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await chooseRectangle(page);
  const bounds = (await canvas.boundingBox())!;
  const x = bounds.x + 270,
    y = bounds.y + 240;
  await drag(page, x, y, 200, 120);
  await expectSaved(page, (p) => p.canvas.length === 1 && !!p.canvas[0]?.layerId);
  await page.reload();
  await expect(objects).toHaveCount(1);
  await trigger.click();
  await expect(row).toHaveAttribute("data-active", "true");
  const shape = (await objects.boundingBox())!;
  await page.mouse.click(shape.x + 1, shape.y + 20);
  await expect(row).toHaveAttribute("data-selected", "true");
  const base = panel.getByRole("region", { name: "Default" });
  await base.getByText("Move here").click();
  await expect(base).toHaveAttribute("data-selected", "true");
  await row.getByText("Move here").click();
  await expect(row).toHaveAttribute("data-selected", "true");
  await row.getByTitle("Lock layer").click();
  await expect(objects).toHaveAttribute("data-locked", "true");
  await chooseRectangle(page);
  await drag(page, x + 300, y, 150, 100);
  await expect(page.getByText(/Notes.*is locked/)).toBeVisible();
  await expect(objects).toHaveCount(1);
  await trigger.click();
  await row.getByTitle("Hide layer").click();
  await expect(objects).toHaveCount(0);
  await chooseRectangle(page);
  await drag(page, x + 300, y, 150, 100);
  await expect(page.getByText(/Notes.*is hidden/)).toBeVisible();
  await trigger.click();
  await row.getByTitle("Show layer").click();
  await row.getByTitle("Unlock layer").click();
  await row.getByText("Delete", { exact: true }).click();
  await row.getByText("Move objects to Default").click();
  await expectSaved(page, (p) => p.canvas.length === 1 && !p.canvas[0]?.layerId);
  await page.keyboard.press("Control+z");
  await expect(row).toBeVisible();
  await row.getByText("Delete", { exact: true }).click();
  await row.getByText("Delete layer and objects").click();
  await expect(objects).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expectSaved(page, (p) => !!p.canvas[0]?.layerId);
  await expect.poll(async () => (await canonicalPage(page)).canvas[0]?.locked).toBeUndefined();
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Enter fullscreen" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await trigger.click();
  await expect(panel).toHaveAttribute("data-phase", "open");
  await panel.getByText("+ New layer").click();
  await rename.fill("Sketch");
  await rename.press("Enter");
  await row.getByTitle("Move layer up").click();
  await expect(panel.getByRole("region").first()).toHaveAccessibleName("Notes");
  await row.getByText("Rename").hover();
  await panel.screenshot({ path: info.outputPath("dark.png") });
  await trigger.click();
  await expect(panel).toBeHidden();
});
