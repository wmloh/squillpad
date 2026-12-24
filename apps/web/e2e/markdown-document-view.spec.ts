import {
  canonicalPage,
  expect,
  expectSaved,
  gotoStarterPage,
  openNewPage,
  pageElements,
  pasteImage,
  test,
  type Page,
} from "./support";

const menuItems = (page: Page) => page.locator(".canvas-context-menu").getByRole("menuitem");

async function addTextBox(page: Page, x: number, y: number, source: string) {
  await page.mouse.click(x, y, { button: "right" });
  await menuItems(page).filter({ hasText: "Markdown text box" }).click();
  await expect(page.locator(".markdown-editor-popover .cm-content")).toBeFocused();
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    document.activeElement!.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
    );
  }, source);
}

test("reads and edits a text box in document view with linked panes at QHD", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  const source = [
    "# Findings",
    "",
    ...Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1} of the draft.\n`),
    "Closing **remark**.",
  ].join("\n");
  await addTextBox(page, bounds.x + 200, bounds.y + 100, source);
  await page.keyboard.press("Escape");
  await expect(page.locator(".markdown-editor-popover")).toHaveCount(0);

  await page.mouse.click(bounds.x + 260, bounds.y + 125, { button: "right" });
  await expect(menuItems(page)).toHaveText(["Document view"]);
  await menuItems(page).click();
  const view = page.getByRole("dialog", { name: "Document view" });
  await expect(view).toHaveAttribute("data-dialog-phase", "open");
  const rendered = view.getByRole("region", { name: "Rendered document" });
  const sourcePane = view.getByRole("region", { name: "Markdown source" });
  const read = view.getByRole("button", { name: "Read", exact: true });
  const edit = view.getByRole("button", { name: "Edit", exact: true });
  await expect(rendered.getByRole("heading", { name: "Findings" })).toBeVisible();
  await expect(sourcePane).toHaveCount(0);
  await view.screenshot({ path: info.outputPath("read.png") });

  // Both panes: the source sits left of a live rendering.
  await edit.click();
  await expect(edit).toHaveAttribute("aria-pressed", "true");
  await expect(read).toHaveAttribute("aria-pressed", "true");
  expect((await sourcePane.boundingBox())!.x).toBeLessThan((await rendered.boundingBox())!.x);
  const content = sourcePane.locator(".cm-content");
  await expect(content).toBeFocused();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Added live.");
  await expect(rendered).toContainText("Closing remark. Added live.");

  // Ctrl+click on either side marks the passage in both and scrolls the other side to it.
  const mark = rendered.locator('[data-markdown-passage="linked"]');
  await rendered.evaluate((pane) => pane.scrollTo(0, 0));
  await sourcePane.getByText("Closing").click({ modifiers: ["Control"] });
  await expect(mark).toHaveText("Closing remark. Added live.");
  await expect(mark).toBeInViewport();
  await view.screenshot({ path: info.outputPath("split-linked.png") });
  await rendered.evaluate((pane) => pane.scrollTo(0, 0));
  await rendered.getByRole("heading", { name: "Findings" }).click({ modifiers: ["Control"] });
  await expect(sourcePane.locator(".cm-markdown-passage").first()).toBeInViewport();
  await expect(sourcePane.locator(".cm-markdown-passage").first()).toHaveText("# Findings");
  await expect(mark).toHaveText("Findings");

  // Hiding the last pane swaps to the other one.
  await read.click();
  await expect(rendered).toHaveCount(0);
  await view.screenshot({ path: info.outputPath("edit.png") });
  await edit.click();
  await expect(rendered).toBeVisible();
  await expect(sourcePane).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  const note = pageElements(page).filter({ hasText: "Findings" });
  await expect(note).toContainText("Added live.");
  await expectSaved(page, (saved) => saved.canvas.length === 1);
});

test("shows a whole text box group and removes a box emptied there at FHD", async ({
  page,
}, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  await addTextBox(page, bounds.x + 200, bounds.y + 80, "First part");
  const editor = page.locator(".markdown-editor-popover");
  await editor.getByRole("button", { name: "Create text box group" }).click();
  await editor.getByRole("button", { name: "Add text box below" }).click();
  await expect(editor).toHaveCount(1);
  await expect(editor.locator(".cm-content")).toHaveText("");
  await expect(editor.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("Second part");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);

  await page.locator(".canvas-element.kind-markdown").last().click({ button: "right" });
  await menuItems(page).filter({ hasText: "Document view" }).click();
  const view = page.getByRole("dialog", { name: "Document view" });
  await expect(view.locator(".markdown-document__block")).toHaveText(["First part", "Second part"]);
  await view.getByRole("button", { name: "Edit", exact: true }).click();
  const second = view.locator(".cm-content").last();
  await expect(second).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  // Leaving the emptied editor keeps the document open; the box goes when the document closes.
  await view.locator(".cm-content").first().click();
  await expect(view.locator(".markdown-document__block").last()).toHaveText("Empty text box");
  await view.screenshot({ path: info.outputPath("group.png") });
  await view.getByRole("button", { name: "Close document view" }).click();
  await expect(view).toHaveCount(0);
  await expect(page.locator(".canvas-element.kind-markdown")).toHaveText(["First part"]);
  await expectSaved(page, (saved) => saved.canvas.length === 1);
});

test("right-clicking an element offers only its own commands at UWQHD", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = (await canvas.boundingBox())!;
  const menu = page.locator(".canvas-context-menu");
  await page.mouse.click(bounds.x + 200, bounds.y + 150, { button: "right" });
  await menuItems(page).filter({ hasText: "Board" }).click();
  const board = page.locator(".canvas-element.kind-board");
  await expect(board).toHaveCount(1);
  await page.keyboard.press("Escape");
  const boardBox = (await board.boundingBox())!;
  await page.mouse.click(boardBox.x + 4, boardBox.y + 4, { button: "right" });
  await expect(menu).toHaveCount(0);

  await pasteImage(page);
  const image = page.locator(".canvas-element.kind-image");
  await expect(image).toHaveCount(1);
  await image.click({ button: "right" });
  await expect(menu).toHaveCount(0);

  // An unselected table is selected first, so its commands act on it. None are grayed out.
  await page.mouse.click(bounds.x + 1800, bounds.y + 200, { button: "right" });
  await menuItems(page).filter({ hasText: "Table" }).click();
  const table = page.locator(".canvas-element.kind-shape");
  await expect(table).toHaveCount(1);
  await page.mouse.click(bounds.x + 1200, bounds.y + 1000);
  await expect(page.locator(".canvas-element.is-selected")).toHaveCount(0);
  const tableBox = (await table.boundingBox())!;
  await page.mouse.click(tableBox.x + 1, tableBox.y + 20, { button: "right" });
  await expect(menuItems(page)).toHaveText(["Create temporary stamp", /^Change color/u]);
  await expect(menu.locator("button:disabled")).toHaveCount(0);
  expect((await canonicalPage(page)).canvas.length).toBeGreaterThan(0);
});

test("keeps nested editors inside document view and follows page links while editing at FHD", async ({
  page,
}) => {
  await gotoStarterPage(page);
  const target = decodeURIComponent(page.url());
  const route = new URL(page.url()).hash.split("/");
  const title = "Linked notes";
  expect(
    await page.request.post("/api/hierarchy/commands", {
      data: { action: "rename-page", sectionId: route[4], pageId: route[6], title },
    }),
  ).toBeOK();
  const canvas = await openNewPage(page);
  expect(decodeURIComponent(page.url())).not.toBe(target);
  const bounds = (await canvas.boundingBox())!;
  await addTextBox(
    page,
    bounds.x + 200,
    bounds.y + 100,
    `[[${title}]]\n\n| a | b |\n| - | - |\n| 1 | 2 |\n`,
  );
  await page.keyboard.press("Escape");
  await expect(page.locator(".markdown-editor-popover")).toHaveCount(0);
  await page.locator(".canvas-element.kind-markdown").click({
    button: "right",
    position: { x: 200, y: 20 },
  });
  await menuItems(page).filter({ hasText: "Document view" }).click();
  const view = page.getByRole("dialog", { name: "Document view" });
  await view.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(view.locator(".cm-content")).toBeFocused();

  // Escape closes only the suggestion list, then only the table editor.
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n/ta");
  await expect(view.locator(".cm-tooltip-autocomplete")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view.locator(".cm-tooltip-autocomplete")).toHaveCount(0);
  await expect(view).toHaveAttribute("data-dialog-phase", "open");
  await view
    .getByTitle(/^Edit table in the table editor/u)
    .first()
    .click();
  const table = page.getByRole("dialog", { name: "Edit table" });
  await expect(table).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(table).toHaveCount(0);
  await expect(view).toHaveAttribute("data-dialog-phase", "open");
  await expect(view.locator(".cm-content")).toBeFocused();

  await view.getByRole("link", { name: title }).click();
  await expect(view).toHaveCount(0);
  await expect.poll(() => decodeURIComponent(page.url())).toBe(target);
});
