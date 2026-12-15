import {
  chooseRectangle,
  drag,
  expect,
  openNewPage,
  pageElements,
  settleFrames,
  test,
  type Page,
} from "./support";

/** Reads the canvas camera translation from the world origin transform. */
async function cameraOffset(page: Page): Promise<{ x: number; y: number }> {
  return page.locator(".page-workspace .canvas-origin").evaluate((origin) => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(origin).transform);
    return { x: matrix.e, y: matrix.f };
  });
}

async function centerOf(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  if (box === null) throw new Error(`${selector} has no bounds`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

test("toggles the fullscreen minimap and navigates by click and drag at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await chooseRectangle(page);
  await drag(page, bounds.x + 300, bounds.y + 240, 220, 140);
  await expect(pageElements(page)).toHaveCount(1);
  // Copy is enabled only with a selection, and stays in the DOM while its menu is closed.
  const copy = page.locator('.canvas-edit-menu button[aria-label="Copy selected objects"]');
  const hadSelection = await copy.isEnabled();

  const minimap = page.getByRole("group", { name: "Canvas minimap", exact: true });
  const toggle = page.getByRole("checkbox", { name: "Show canvas minimap", exact: true });
  await expect(toggle).toHaveCount(0);
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(minimap).toHaveCount(0);

  // The switch follows the history group, the radial toolbar switch lives in Settings, and the
  // map shows bottom-right.
  await expect(
    page.locator(".canvas-toolbar.is-fullscreen > .canvas-history-group + .canvas-minimap-toggle"),
  ).toBeVisible();
  await expect(page.locator(".canvas-toolbar").getByText("Radial toolbar")).toHaveCount(0);
  await toggle.check();
  await expect(minimap).toHaveClass(/\bis-open\b/u);
  await expect(minimap.locator(".canvas-minimap__element")).toHaveCount(1);
  const map = await minimap.boundingBox();
  const surface = await canvas.boundingBox();
  if (map === null || surface === null) throw new Error("Minimap bounds are unavailable");
  expect(surface.x + surface.width - (map.x + map.width)).toBeLessThan(24);
  expect(surface.y + surface.height - (map.y + map.height)).toBeLessThan(24);

  // A click centers the view there without drawing, even with the Rectangle tool active. The
  // minimap lists every element, unlike the canvas, which culls those out of view.
  const before = await cameraOffset(page);
  const view = await centerOf(page, ".canvas-minimap__viewport");
  await page.mouse.click(map.x + 8, map.y + map.height - 8);
  await settleFrames(page);
  const clicked = await cameraOffset(page);
  expect(clicked.x).toBeGreaterThan(before.x);
  expect(clicked.y).toBeLessThan(before.y);
  await expect(minimap.locator(".canvas-minimap__element")).toHaveCount(1);
  expect(view.box.width).toBeGreaterThan(0);

  // Dragging the viewport rectangle pans continuously and keeps the grabbed spot under the pointer.
  await page.waitForTimeout(150);
  const start = await centerOf(page, ".canvas-minimap__viewport");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 20, start.y - 10, { steps: 4 });
  const midway = await cameraOffset(page);
  expect(midway.x).toBeLessThan(clicked.x);
  await page.mouse.move(start.x + 40, start.y - 20, { steps: 4 });
  const moved = await centerOf(page, ".canvas-minimap__viewport");
  expect(Math.abs(moved.x - (start.x + 40))).toBeLessThan(2);
  expect(Math.abs(moved.y - (start.y - 20))).toBeLessThan(2);
  const dragged = await cameraOffset(page);
  expect(dragged.x).toBeLessThan(midway.x);
  expect(dragged.y).toBeGreaterThan(clicked.y);
  await page.mouse.up();
  await expect(minimap.locator(".canvas-minimap__element")).toHaveCount(1);
  expect(await copy.isEnabled()).toBe(hadSelection);

  // The choice is remembered: leaving fullscreen hides the map and re-entering restores it.
  await page.keyboard.press("Escape");
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toHaveCount(0);
  await expect(minimap).toHaveCount(0);
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(toggle).toBeChecked();
  await expect(minimap).toBeVisible();
  await toggle.uncheck();
  await expect(minimap).toHaveCount(0);
});
