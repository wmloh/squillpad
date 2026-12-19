import {
  canonicalPage,
  chooseRectangle,
  drag,
  expect,
  expectSaved,
  openNewPage,
  openToolbarMenu,
  pageElements,
  stroke,
  test,
  type Page,
} from "./support";

async function shapeBox(page: Page, id: string) {
  const box = await page.locator(`[data-canvas-element-id="${id}"]`).boundingBox();
  if (box === null) throw new Error(`Element ${id} has no bounds`);
  return box;
}

async function positionOf(page: Page, id: string) {
  return (await canonicalPage(page)).canvas.find((record) => record.id === id)?.position;
}

test("locks objects against edits and unlocks them at FHD", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await chooseRectangle(page);
  await drag(page, bounds.x + 200, bounds.y + 200, 200, 120);
  await chooseRectangle(page);
  await drag(page, bounds.x + 600, bounds.y + 200, 200, 120);
  await expectSaved(page, (canonical) => canonical.canvas.length === 2);
  const [first, second] = (await canonicalPage(page)).canvas.map((record) => record.id);
  if (first === undefined || second === undefined) throw new Error("Rectangles were not saved");
  const firstShape = page.locator(`[data-canvas-element-id="${first}"]`);

  await page.getByRole("button", { name: "Select", exact: true }).click();
  await firstShape.click({ position: { x: 25, y: 2 } });
  await expect(firstShape).toHaveClass(/\bis-selected\b/u);
  await expect(firstShape.locator(".canvas-resize-handle")).not.toHaveCount(0);
  const menu = await openToolbarMenu(page, "Edit");
  await expect(
    menu.getByRole("button", { name: "Unlock selected objects", exact: true }),
  ).toBeDisabled();
  await menu.getByRole("button", { name: "Lock selected objects", exact: true }).click();
  await expectSaved(page, (canonical) =>
    canonical.canvas.some((record) => record.id === first && record.locked === true),
  );
  await expect(firstShape).toHaveAttribute("aria-label", "Locked shape element");
  await expect(page.locator(".canvas-selection-overlay .canvas-lock-badge")).toBeVisible();
  await expect(firstShape.locator(".canvas-resize-handle, .canvas-rotate-handle")).toHaveCount(0);

  // Moving, deleting and the Edit menu's change commands leave the locked shape alone.
  const start = await positionOf(page, first);
  const box = await shapeBox(page, first);
  await drag(page, box.x + 25, box.y + 2, 160, 90);
  await canvas.focus();
  await page.keyboard.press("Delete");
  await expect(pageElements(page)).toHaveCount(2);
  await openToolbarMenu(page, "Edit");
  await expect(
    menu.getByRole("button", { name: "Delete selected objects", exact: true }),
  ).toBeDisabled();
  await expect(menu.getByRole("button", { name: "Bring to front", exact: true })).toBeDisabled();
  await expect(
    menu.getByRole("button", { name: "Lock selected objects", exact: true }),
  ).toBeDisabled();
  await expect(
    menu.getByRole("button", { name: "Copy selected objects", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect.poll(() => positionOf(page, first)).toEqual(start);

  // A lasso around both shapes picks only the unlocked one.
  await stroke(page, [
    [bounds.x + 120, bounds.y + 140],
    [bounds.x + 900, bounds.y + 140],
    [bounds.x + 900, bounds.y + 400],
    [bounds.x + 120, bounds.y + 400],
    [bounds.x + 120, bounds.y + 150],
  ]);
  await expect(page.locator(`[data-canvas-element-id="${second}"]`)).toHaveClass(
    /\bis-selected\b/u,
  );
  await expect(firstShape).not.toHaveClass(/\bis-selected\b/u);

  await firstShape.click({ position: { x: 25, y: 2 } });
  await openToolbarMenu(page, "Edit");
  await menu.getByRole("button", { name: "Unlock selected objects", exact: true }).click();
  await expect(page.locator(".canvas-lock-badge")).toHaveCount(0);
  const unlocked = await shapeBox(page, first);
  await drag(page, unlocked.x + 25, unlocked.y + 2, 160, 90);
  await expectSaved(page, (canonical) => {
    const record = canonical.canvas.find((candidate) => candidate.id === first);
    return record !== undefined && !("locked" in record) && record.position[0] !== start?.[0];
  });
});
