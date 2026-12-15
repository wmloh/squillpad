import { canvasOf, expect, expectSaved, openNewPage, test, type Page } from "./support";

/**
 * CodeMirror ignores accept keys for 75 ms after the menu changes and queries completions 100 ms
 * after typing, with Escape cancelling a pending query, so let those delays pass before a key.
 */
async function pressAfterCompletion(page: Page, key: "Enter" | "Escape" | "Tab") {
  await page.waitForTimeout(150);
  await page.keyboard.press(key);
}

test("inserts Markdown from slash commands and keeps ordinary slashes at UWQHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 320, bounds.y + 200);
  const editor = page.locator(".markdown-editor-popover");
  const content = editor.locator(".cm-content");
  const lines = content.locator(".cm-line");
  const list = editor.locator(".cm-tooltip-autocomplete");
  await expect(content).toBeFocused();

  // Escape and a space close the menu, keep the slash and leave the editor open.
  await page.keyboard.type("/");
  // Fifteen Markdown insertions and the Template action.
  await expect(list.locator("li")).toHaveCount(16);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(editor).toHaveCount(1);
  await page.keyboard.type(" and/or");
  await expect(list).toHaveCount(0);

  // Enter inserts the highlighted command; without a menu it starts a new line.
  await page.keyboard.press("Enter");
  await page.keyboard.type("/h2");
  await expect(list.locator("li[aria-selected]")).toContainText("Heading 2");
  await pressAfterCompletion(page, "Enter");
  await page.keyboard.type("Title");
  await page.keyboard.press("Enter");

  // Moving the caret closes the menu; typing reopens it, and Tab inserts a table.
  await page.keyboard.type("/ta");
  await expect(list).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(list).toHaveCount(0);
  await page.keyboard.press("End");
  await page.keyboard.type("b");
  await expect(list.locator("li")).toHaveText([/Table/u]);
  await pressAfterCompletion(page, "Tab");
  await page.keyboard.type("Name");

  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/war");
  await expect(list.locator("li[aria-selected]")).toContainText("Warning callout");
  await pressAfterCompletion(page, "Tab");
  await page.keyboard.type("Careful");
  await expect(lines).toHaveText([
    "/ and/or",
    "## Title",
    "",
    "| Name | Column 2 |",
    "| --- | --- |",
    "|  |  |",
    "",
    "> [!WARNING]",
    "> Careful",
  ]);

  await pressAfterCompletion(page, "Escape");
  await expect(editor).toHaveCount(0);
  await expect(canvasOf(page).locator("h2")).toHaveText("Title");
  await expect(canvasOf(page).locator("th").first()).toHaveText("Name");
  const callout = canvasOf(page).locator('blockquote[data-markdown-callout="warning"]');
  await expect(callout.locator(".markdown-callout__title")).toHaveText("Warning");
  await expect(callout.locator(".markdown-callout__icon")).toBeVisible();
  await expect(callout).toContainText("Careful");
  await expect(callout).not.toContainText("[!WARNING]");
  expect(await callout.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    "rgba(0, 0, 0, 0)",
  );
  await expectSaved(page, (canonical) =>
    Object.values(canonical.markdown).includes(
      "/ and/or\n## Title\n\n| Name | Column 2 |\n| --- | --- |\n|  |  |\n\n> [!WARNING]\n> Careful",
    ),
  );
});
