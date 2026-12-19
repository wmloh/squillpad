import { expect, expectSaved, openNewPage, test, type Page } from "./support";

async function pressAfterCompletion(page: Page, key: "Enter" | "Tab") {
  await page.waitForTimeout(150);
  await page.keyboard.press(key);
}

test("builds, edits and imports Markdown tables in the floating table editor at QHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 320, bounds.y + 200);
  const editor = page.locator(".markdown-editor-popover");
  const content = editor.locator(".cm-content");
  const lines = content.locator(".cm-line");
  await expect(content).toBeFocused();

  await page.keyboard.type("/table");
  await expect(editor.locator(".cm-tooltip-autocomplete li[aria-selected]")).toContainText("Table");
  await pressAfterCompletion(page, "Enter");
  const dialog = page.getByRole("dialog", { name: "New table" });
  await expect(dialog).toBeVisible();
  // The source editor is locked behind the table editor.
  await expect(editor).toHaveJSProperty("inert", true);
  const cell = (label: string) => {
    const column = label.charCodeAt(0) - 65;
    const row = Number(label.slice(1)) - 1;
    return dialog.locator(`[data-row="${row}"][data-column="${column}"]`);
  };

  await dialog.getByRole("spinbutton", { name: "Rows" }).fill("3");
  await dialog.getByRole("spinbutton", { name: "Rows" }).press("Enter");
  await dialog.getByRole("spinbutton", { name: "Columns" }).fill("3");
  await dialog.getByRole("spinbutton", { name: "Columns" }).press("Enter");
  await expect(cell("C4")).toBeVisible();

  /** Types cells, pressing Tab between them and Enter after the last. */
  const typeCells = async (...values: string[]) => {
    for (const [index, value] of values.entries()) {
      await page.keyboard.type(value);
      await page.keyboard.press(index === values.length - 1 ? "Enter" : "Tab");
    }
  };
  await cell("A1").click();
  await typeCells("Item", "Qty", "Date");
  await page.keyboard.type("2026-01-01\n");
  await cell("A2").click();
  await typeCells("Pen", "2");
  await page.keyboard.type("3\n=SUM(B2:B3)\n");
  await cell("A3").click();
  await page.keyboard.type("Ink\nTotal\n");
  await expect(cell("B4")).toHaveText("5");
  await expect(dialog.getByLabel("Contents of A5")).toHaveCount(0);

  // Dragging the fill handle continues the date series.
  await cell("C2").click();
  const handle = dialog.locator(".table-grid-editor__fill-handle");
  const from = await handle.boundingBox();
  const to = await cell("C4").boundingBox();
  if (from === null || to === null) throw new Error("Fill handle bounds are unavailable");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(cell("C4")).toHaveText("2026-01-03");

  await cell("A4").click();
  await page.keyboard.press("Control+B");
  await cell("B1").click();
  await dialog.getByRole("button", { name: "Align column right" }).click();
  await dialog.getByRole("button", { name: "Insert table" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lines).toHaveText([
    "Table metadata",
    "| Item      | Qty | Date       |",
    "| --------- | --: | ---------- |",
    "| Pen       |   2 | 2026-01-01 |",
    "| Ink       |   3 | 2026-01-02 |",
    "| **Total** |   5 | 2026-01-03 |",
  ]);

  // The indicator selects and copies the original comment, and detached pasted metadata is a chip too.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const metadata = editor.locator(".cm-table-metadata");
  await metadata.click();
  await page.keyboard.press("Control+C");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '<!-- squillpad-table {"formulas":{"B4":["=SUM(B2:B3)","5"]}} -->',
  );
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+V");
  await expect(metadata).toHaveCount(2);
  await metadata.last().click();
  await page.keyboard.press("Backspace");
  await expect(metadata).toHaveCount(1);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+Shift+End");
  await page.keyboard.press("Control+C");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '<!-- squillpad-table {"formulas":{"B4":["=SUM(B2:B3)","5"]}} -->\n' +
      "| Item      | Qty | Date       |\n| --------- | --: | ---------- |\n| Pen       |   2 | 2026-01-01 |\n| Ink       |   3 | 2026-01-02 |\n| **Total** |   5 | 2026-01-03 |",
  );
  await page.keyboard.press("Control+End");

  // The shortcut opens the table under the caret; a CSV import replaces its cells.
  await expect(content).toBeFocused();
  await page.keyboard.press("Control+Alt+T");
  const editDialog = page.getByRole("dialog", { name: "Edit table" });
  await expect(editDialog).toBeVisible();
  await expect(editDialog.locator('[data-row="3"][data-column="1"]')).toHaveText("5");
  await editDialog.locator(".table-grid-editor__file").setInputFiles({
    name: "items.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('a,b\n1,"x, y"\n'),
  });
  await expect(editDialog.getByRole("status")).toHaveText("Imported items.csv.");
  await editDialog.getByRole("button", { name: "Update table" }).click();
  await expect(lines).toHaveText(["| a   | b    |", "| --- | ---- |", "| 1   | x, y |"]);

  // The gutter button reopens it; discarding changes leaves the Markdown alone.
  await editor.locator(".cm-table-editor-button").click();
  await expect(editDialog).toBeVisible();
  await editDialog.locator('[data-row="1"][data-column="0"]').click();
  await page.keyboard.type("9\n");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("alertdialog", { name: "Discard this table?" });
  await confirm.getByRole("button", { name: "Discard" }).click();
  await expect(editDialog).toHaveCount(0);
  await expect(lines).toHaveText(["| a   | b    |", "| --- | ---- |", "| 1   | x, y |"]);

  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expectSaved(page, (canonical) =>
    Object.values(canonical.markdown).includes("| a   | b    |\n| --- | ---- |\n| 1   | x, y |"),
  );
});

test("keeps formulas and widths, suggests functions and inserts links at FHD", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 320, bounds.y + 200);
  const editor = page.locator(".markdown-editor-popover");
  const content = editor.locator(".cm-content");
  const lines = content.locator(".cm-line");
  await expect(content).toBeFocused();
  await page.keyboard.type("/table");
  await expect(editor.locator(".cm-tooltip-autocomplete li[aria-selected]")).toContainText("Table");
  await pressAfterCompletion(page, "Enter");
  const dialog = page.getByRole("dialog", { name: "New table" });
  await expect(dialog).toBeVisible();
  const cell = (row: number, column: number) =>
    dialog.locator(`[data-row="${row}"][data-column="${column}"]`);
  await dialog.getByRole("spinbutton", { name: "Rows" }).fill("2");
  await dialog.getByRole("spinbutton", { name: "Rows" }).press("Enter");
  await dialog.getByRole("spinbutton", { name: "Columns" }).fill("3");
  await dialog.getByRole("spinbutton", { name: "Columns" }).press("Enter");

  // The heading moves the window from the keyboard; there is no separate grip.
  await expect(dialog.getByRole("button", { name: "Move table editor" })).toHaveCount(0);
  await expect(dialog).toHaveClass(/\bis-open\b/u);
  const before = (await dialog.boundingBox())?.y ?? 0;
  await dialog.locator(".table-grid-editor__heading").focus();
  await page.keyboard.press("Shift+ArrowUp");
  await expect.poll(async () => (await dialog.boundingBox())?.y).not.toBe(before);

  // Functions are suggested while typing a formula, then the signature is hinted.
  await cell(1, 0).click();
  await page.keyboard.type("-4\n");
  await cell(1, 1).click();
  await page.keyboard.type("=a");
  const suggestions = dialog.getByRole("listbox", { name: "Suggestions" });
  await expect(suggestions.getByRole("option")).toHaveText([/^ABS/u, /^AVERAGE/u, /^AVG/u]);
  await page.keyboard.press("ArrowDown");
  await expect(suggestions.locator('[aria-selected="true"]')).toContainText("AVERAGE");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("note")).toContainText("ABS(value)");
  await page.keyboard.type("A$2)\n");
  await expect(cell(1, 1)).toHaveText("4");
  // Fill down keeps the absolute row.
  await cell(1, 1).click();
  await cell(2, 1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Control+D");
  await expect(cell(2, 1)).toHaveText("4");

  // Bare '=' opens the full list, but arrows pick references. Escape cancels the whole edit.
  await cell(1, 2).click();
  await page.keyboard.type("=");
  await expect(suggestions.getByRole("option")).toHaveText([
    /^ABS/u,
    /^AVERAGE/u,
    /^AVG/u,
    /^COUNT/u,
    /^IF/u,
    /^MAX/u,
    /^MIN/u,
    /^ROUND/u,
    /^SUM/u,
  ]);
  await page.keyboard.press("ArrowLeft");
  await expect(dialog.getByLabel("Edit C2")).toHaveValue("=B2");
  await page.keyboard.press("ArrowUp");
  await expect(dialog.getByLabel("Edit C2")).toHaveValue("=B1");
  await page.keyboard.press("Escape");
  await expect(cell(1, 2)).toHaveText("");

  await page.keyboard.type("=1+");
  await page.keyboard.press("ArrowUp");
  await expect(dialog.getByLabel("Edit C2")).toHaveValue("=1+C1");
  await page.keyboard.press("Escape");

  const formulaBar = dialog.getByLabel("Contents of C2");
  await formulaBar.fill("=1+");
  await page.keyboard.press("ArrowLeft");
  await expect(formulaBar).toHaveValue("=1+B2");
  await page.keyboard.press("Escape");
  await expect(cell(1, 2)).toHaveText("");

  await page.keyboard.type("=SUM(");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(dialog.getByLabel("Edit C2")).toHaveValue("=SUM(A2:B2");
  await expect(dialog.locator(".is-reference-preview")).toHaveCount(2);
  await page.keyboard.type(")+1");
  await page.keyboard.press("Enter");
  await expect(cell(1, 2)).toHaveText("1");

  // Inserting a reference in the middle of a formula places the caret before the first paint.
  await cell(1, 2).click();
  await page.keyboard.type("=1++1");
  const formulaInput = dialog.getByLabel("Edit C2");
  await formulaInput.evaluate((input: HTMLInputElement) => input.setSelectionRange(3, 3));
  await cell(1, 1).evaluate((target) => {
    target.addEventListener(
      "pointerdown",
      () => {
        requestAnimationFrame(() => {
          const input = document.activeElement as HTMLInputElement;
          target.setAttribute("data-reference-caret", String(input.selectionStart));
        });
      },
      { capture: true, once: true },
    );
  });
  await cell(1, 1).click();
  await expect(cell(1, 1)).toHaveAttribute("data-reference-caret", "5");
  await expect(formulaInput).toHaveValue("=1+B2+1");
  await page.keyboard.press("Enter");
  await expect(cell(1, 2)).toHaveText("6");
  await cell(1, 2).click();
  await page.keyboard.press("Delete");

  // Links come from the toolbar into the active cell.
  await cell(1, 2).click();
  await dialog.getByRole("button", { name: "Insert link" }).click();
  const linkPopover = dialog.getByRole("dialog", { name: "Insert link" });
  await linkPopover.getByLabel("Text").fill("Docs");
  await linkPopover.getByLabel("URL").fill("https://example.com");
  await linkPopover.getByRole("button", { name: "Insert" }).click();
  await expect(linkPopover).toHaveCount(0);
  await expect(cell(1, 2)).toHaveText("[Docs](https://example.com)");
  await dialog.getByRole("button", { name: "Insert tag reference" }).click();
  const tagPopover = dialog.getByRole("dialog", { name: "Insert tag reference" });
  await expect(tagPopover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tagPopover).toHaveCount(0);

  // A resized column is kept along with the formulas.
  await dialog.locator(".table-grid-editor__column-resize").first().dblclick();
  const resize = await dialog.locator(".table-grid-editor__column-resize").first().boundingBox();
  if (resize === null) throw new Error("Column resize bounds are unavailable");
  await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2);
  await page.mouse.down();
  await page.mouse.move(resize.x + 72, resize.y + resize.height / 2, { steps: 4 });
  await page.mouse.up();
  const width = (await cell(0, 0).boundingBox())?.width ?? 0;
  expect(width).toBeGreaterThan(180);

  await dialog.getByRole("button", { name: "Insert table" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lines.first()).toHaveText("Table metadata");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await editor.locator(".cm-table-metadata").click();
  await page.keyboard.press("Control+C");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
    /^<!-- squillpad-table \{"formulas":\{"B2":\["=ABS\(A\$2\)","4"\],"B3":\["=ABS\(A\$2\)","4"\]\},"widths":\[\d+,128,128\]\} -->$/u,
  );
  await expect(lines.nth(3)).toContainText("[Docs](https://example.com)");

  await editor.locator(".cm-table-editor-button").click();
  const editDialog = page.getByRole("dialog", { name: "Edit table" });
  await expect(editDialog).toBeVisible();
  await editDialog.locator('[data-row="2"][data-column="1"]').click();
  await expect(editDialog.getByLabel("Contents of B3")).toHaveValue("=ABS(A$2)");
  expect(
    Math.abs(
      ((await editDialog.locator('[data-row="0"][data-column="0"]').boundingBox())?.width ?? 0) -
        width,
    ),
  ).toBeLessThan(2);
  await editDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(editDialog).toHaveCount(0);
});
