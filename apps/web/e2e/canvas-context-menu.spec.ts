import { expect, expectSaved, openNewPage, test, type Locator } from "./support";

async function expectTopLeftNear(element: Locator, x: number, y: number) {
  const box = (await element.boundingBox())!;
  expect(Math.abs(box.x - x)).toBeLessThan(4);
  expect(Math.abs(box.y - y)).toBeLessThan(4);
}

test("adds objects at the right-clicked point from the canvas context menu at FHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  const menu = page.getByRole("menu", { name: "Add to canvas" });
  const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });

  // The menu opens at the pointer with keyboard focus inside; Escape closes it.
  await page.mouse.click(bounds.x + 200, bounds.y + 150, { button: "right" });
  await expect(menu).toBeVisible();
  await expect(item("Markdown text box")).toBeFocused();
  await expectTopLeftNear(menu, bounds.x + 200, bounds.y + 150);
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // An outside click dismisses it without adding anything.
  await page.mouse.click(bounds.x + 200, bounds.y + 150, { button: "right" });
  await expect(menu).toBeVisible();
  await page.mouse.click(bounds.x + 600, bounds.y + 500);
  await expect(menu).toHaveCount(0);
  await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);

  // Near the bottom-right corner it opens up and left of the pointer, inside the canvas.
  await page.mouse.click(bounds.x + bounds.width - 20, bounds.y + bounds.height - 20, {
    button: "right",
  });
  // Measure the settled menu, not a frame of its opening scale.
  await expect(page.locator(".canvas-context-menu")).toHaveAttribute("data-menu-phase", "open");
  const flipped = (await menu.boundingBox())!;
  expect(flipped.x + flipped.width).toBeLessThanOrEqual(bounds.x + bounds.width - 19);
  expect(flipped.y + flipped.height).toBeLessThanOrEqual(bounds.y + bounds.height - 19);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await page.mouse.click(bounds.x + 120, bounds.y + 120, { button: "right" });
  await item("Table").click();
  const table = page.locator(".canvas-element.kind-shape");
  await expect(table).toHaveCount(1);
  await expectTopLeftNear(table, bounds.x + 120, bounds.y + 120);

  await page.mouse.click(bounds.x + 700, bounds.y + 120, { button: "right" });
  await item("Board").click();
  const board = page.locator(".canvas-element.kind-board");
  await expect(board).toHaveCount(1);
  await expectTopLeftNear(board, bounds.x + 700, bounds.y + 120);

  await page.mouse.click(bounds.x + 120, bounds.y + 500, { button: "right" });
  await item("Markdown text box").click();
  await expect(page.locator(".markdown-editor-popover .cm-content")).toBeFocused();
  await page.keyboard.type("Placed here");
  await page.keyboard.press("Escape");
  const note = page.locator(".canvas-element.kind-markdown");
  await expect(note).toContainText("Placed here");
  await expectTopLeftNear(note, bounds.x + 120, bounds.y + 500);
  await expectSaved(page, (canonical) => canonical.canvas.length === 3);
});
