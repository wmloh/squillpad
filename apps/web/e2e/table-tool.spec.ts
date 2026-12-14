import type { TableGeometry } from "@squillpad/core-model";

import {
  chooseMoreTool,
  canonicalPage,
  drag,
  expect,
  expectSaved,
  openNewPage,
  openToolbarMenu,
  pageElements,
  stroke,
  test,
  type CanonicalPage,
  type Page,
} from "./support";

function tableGeometry(canonical: CanonicalPage): TableGeometry | undefined {
  const record = canonical.canvas.find(
    (candidate) => candidate.kind === "shape" && candidate.geometry.kind === "table",
  );
  return record?.kind === "shape" && record.geometry.kind === "table" ? record.geometry : undefined;
}

async function savedTable(page: Page): Promise<TableGeometry> {
  await expectSaved(page, (canonical) => tableGeometry(canonical) !== undefined);
  return tableGeometry(await canonicalPage(page))!;
}

test("draws, edits, resizes and deletes a table that the eraser leaves alone", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto("/");
  const canvas = await openNewPage(page);
  await chooseMoreTool(page, "Table");
  await expect(page.locator(".canvas-more-tools-menu > summary")).toHaveAttribute(
    "aria-label",
    "More tools: Table",
  );
  // Table settings float over the canvas instead of crowding the toolbar.
  const options = page.getByRole("dialog", { name: "Table settings" });
  await expect(options).toBeVisible();
  await expect(page.locator(".canvas-toolbar").getByLabel("Gap between cells")).toHaveCount(0);
  await expect(options.getByRole("button", { name: "Rounded", exact: true })).toBeDisabled();
  const columns = options.getByLabel("Columns count");
  await columns.fill("40");
  await columns.press("Enter");
  await expect(columns).toHaveValue("20");
  await columns.fill("4");
  await columns.press("Enter");
  await expect(options.getByRole("slider", { name: "Columns", exact: true })).toHaveValue("4");

  const box = (await canvas.boundingBox())!;
  // A click without a drag places nothing.
  await page.mouse.click(box.x + 150, box.y + 150);
  await expect(pageElements(page)).toHaveCount(0);
  await drag(page, box.x + 200, box.y + 200, 400, 240);
  const table = page.locator(".canvas-element.kind-shape");
  await expect(table).toHaveCount(1);
  await expect(table.locator("line")).toHaveCount(5);
  let geometry = await savedTable(page);
  expect(geometry).toMatchObject({ rows: 3, columns: 4, gap: 0 });
  expect(geometry.cornerRadius).toBeUndefined();

  // Erasing across the table removes the handwriting inside it but not the table. Each tool's
  // options change the toolbar height, so read the table's position after every tool change.
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await expect(options).toHaveCount(0);
  let drawn = (await table.boundingBox())!;
  await stroke(page, [
    [drawn.x + 20, drawn.y + 40],
    [drawn.x + 80, drawn.y + 40],
  ]);
  const ink = page.locator(".canvas-element.kind-ink");
  await expect(ink).toHaveCount(1);
  await page.getByRole("button", { name: "Erase", exact: true }).click();
  drawn = (await table.boundingBox())!;
  const inkBox = (await ink.boundingBox())!;
  const inkY = inkBox.y + inkBox.height / 2;
  await stroke(page, [
    [drawn.x - 20, drawn.y + drawn.height / 2],
    [drawn.x + drawn.width + 20, drawn.y + drawn.height / 2],
    [inkBox.x + inkBox.width / 2, drawn.y - 20],
    [inkBox.x + inkBox.width / 2, inkY + 20],
  ]);
  await expect(ink).toHaveCount(0);
  await expect(table).toHaveCount(1);

  // Selecting a table by its border shows its own settings, and edits apply to it.
  await page.getByRole("button", { name: "Select", exact: true }).click();
  drawn = (await table.boundingBox())!;
  await page.mouse.click(drawn.x + drawn.width / 4, drawn.y + drawn.height / 3);
  await expect(table).toHaveClass(/is-selected/);
  await expect(options).toBeVisible();
  await expect(
    options.getByRole("button", { name: /^Move table settings: Selected table/ }),
  ).toBeVisible();
  await expect(options.getByLabel("Rows count")).toHaveValue("3");
  await options.getByRole("slider", { name: "Rows", exact: true }).fill("4");
  await options.getByLabel("Gap between cells").fill("10");
  await options.getByRole("button", { name: "Rounded", exact: true }).click();
  await expect(options.getByRole("button", { name: "Rounded", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(options.getByLabel("Cell corner radius")).toBeVisible();
  await expect(table.locator("rect")).toHaveCount(16);
  await expectSaved(page, (canonical) => tableGeometry(canonical)?.rows === 4);
  geometry = tableGeometry(await canonicalPage(page))!;
  expect(geometry).toMatchObject({ rows: 4, columns: 4, gap: 10, cornerRadius: 8 });

  // Resizing stretches the cells while the gap stays fixed.
  const handle = table.locator(".canvas-resize-handle.is-se");
  const handleBox = (await handle.boundingBox())!;
  await drag(page, handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2, 200, 0);
  await expectSaved(page, (canonical) => (tableGeometry(canonical)?.width ?? 0) > geometry.width);
  const resized = tableGeometry(await canonicalPage(page))!;
  expect(resized.width).toBeCloseTo(geometry.width + 200, 0);
  expect(resized.gap).toBe(10);

  const edit = await openToolbarMenu(page, "Edit");
  await edit.getByRole("button", { name: "Delete selected objects", exact: true }).click();
  await expect(pageElements(page)).toHaveCount(0);
  await expectSaved(page, (canonical) => canonical.canvas.length === 0);
  expect(errors).toEqual([]);
});

test("draws square rounded cells with Shift in dark mode", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  if ((await page.locator("html").getAttribute("data-theme")) !== "dark") {
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
  }
  const canvas = await openNewPage(page);
  await chooseMoreTool(page, "Table");
  const options = page.getByRole("dialog", { name: "Table settings" });
  await options.getByLabel("Gap between cells").fill("12");
  await options.getByRole("button", { name: "Rounded", exact: true }).click();
  await options.getByLabel("Cell corner radius").fill("6");
  await options.getByRole("checkbox", { name: "Fill table cells" }).check();

  const box = (await canvas.boundingBox())!;
  await page.keyboard.down("Shift");
  await drag(page, box.x + 300, box.y + 200, 500, 180);
  await page.keyboard.up("Shift");
  const geometry = await savedTable(page);
  expect(geometry).toMatchObject({ rows: 3, columns: 3, gap: 12, cornerRadius: 6 });
  const cellWidth = (geometry.width - 2 * geometry.gap) / 3;
  const cellHeight = (geometry.height - 2 * geometry.gap) / 3;
  expect(cellWidth).toBeCloseTo(cellHeight, 2);
  const cells = page.locator(".canvas-element.kind-shape rect");
  await expect(cells).toHaveCount(9);
  await expect(cells.first()).toHaveAttribute("rx", "6");
  await expect(cells.first()).toHaveAttribute("fill-opacity", "0.2");

  // The panel drags from its background (it has no title row) and collapses with Escape; both are
  // remembered.
  await expect(options.getByRole("button", { name: /^Move table settings/ })).toBeVisible();
  const before = (await options.boundingBox())!;
  const background = (await options.getByText("Corners", { exact: true }).boundingBox())!;
  await drag(page, background.x + 4, background.y + background.height / 2, -600, 300);
  await expect.poll(async () => (await options.boundingBox())!.x).toBeCloseTo(before.x - 600, 0);
  const moved = (await options.boundingBox())!;
  expect(moved.y).toBeCloseTo(before.y + 300, 0);
  await options.getByLabel("Gap between cells").focus();
  await page.keyboard.press("Escape");
  await expect(options.getByLabel("Gap between cells")).toBeHidden();
  await expect(options.getByRole("button", { name: "Expand table settings" })).toBeVisible();

  // The new settings, position and collapsed state persist for the next visit.
  await page.reload();
  await chooseMoreTool(page, "Table");
  const reopened = page.getByRole("dialog", { name: "Table settings" });
  await expect(reopened.getByRole("button", { name: "Expand table settings" })).toBeVisible();
  const restored = (await reopened.boundingBox())!;
  expect(restored.x).toBeCloseTo(moved.x, 0);
  expect(restored.y).toBeCloseTo(moved.y, 0);
  await reopened.getByRole("button", { name: "Expand table settings" }).click();
  await expect(reopened.getByLabel("Gap between cells")).toHaveValue("12");
});
