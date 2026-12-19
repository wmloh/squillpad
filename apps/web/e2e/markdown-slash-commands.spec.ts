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
  // Sixteen Markdown insertions; canvas templates are not offered here.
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

  // Moving the caret closes the menu; typing reopens it, and Tab opens the table editor.
  await page.keyboard.type("/ta");
  await expect(list).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(list).toHaveCount(0);
  await page.keyboard.press("End");
  await page.keyboard.type("b");
  await expect(list.locator("li")).toHaveText([/Table/u]);
  await pressAfterCompletion(page, "Tab");
  await expect(page.getByRole("dialog", { name: "New table" })).toBeVisible();
  await page.keyboard.type("Name");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByRole("dialog", { name: "New table" })).toHaveCount(0);
  await expect(content).toBeFocused();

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
    "| ---- | -------- |",
    "|      |          |",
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
      "/ and/or\n## Title\n\n| Name | Column 2 |\n| ---- | -------- |\n|      |          |\n\n> [!WARNING]\n> Careful",
    ),
  );
});

test("manages Markdown templates from the editor and inserts them and sized tables inline at FHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  await page.getByRole("textbox", { name: "Page title" }).fill("Weekly");
  await page.getByRole("textbox", { name: "Page title" }).press("Enter");
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 320, bounds.y + 200);
  const editor = page.locator(".markdown-editor-popover");
  const content = editor.locator(".cm-content");
  const list = editor.locator(".cm-tooltip-autocomplete");
  await page.keyboard.type("Intro");

  // The footer opens the manager; the editor stays open behind it.
  await editor.getByRole("button", { name: "Templates…" }).click();
  const manager = page.getByRole("dialog", { name: "Markdown templates" });
  await expect(manager).toHaveAttribute("data-dialog-phase", "open");
  await manager.getByRole("button", { name: "New template" }).click();
  const create = manager.getByRole("button", { name: "Create template" });
  await expect(create).toBeDisabled();
  await manager.getByRole("textbox", { name: "Name" }).fill("Standup");
  await manager
    .getByRole("textbox", { name: "Markdown" })
    .fill("## {{title}} standup\n\n- Yesterday: {{cursor}}\n- Today:");
  await create.click();
  await expect(manager.getByRole("button", { name: /Standup/u })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await manager.getByRole("button", { name: "Close" }).click();
  await expect(manager).toHaveCount(0);
  await expect(editor).toHaveCount(1);

  // The template is inserted inline at the caret, with the caret at its marker.
  await content.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/stan");
  await expect(list.locator("li[aria-selected]")).toContainText("Standup");
  await expect(list.locator("li[aria-selected]")).toContainText("Template");
  await pressAfterCompletion(page, "Enter");
  await page.keyboard.type("tests");

  // A sized table query inserts that many body rows and columns.
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/table2x3");
  await expect(list.locator("li")).toHaveText([/Table 2×3/u]);
  await pressAfterCompletion(page, "Enter");
  await page.getByRole("button", { name: "Insert table" }).click();
  await expect(content.locator(".cm-line")).toHaveText([
    "Intro",
    "## Weekly standup",
    "",
    "- Yesterday: tests",
    "- Today:",
    "",
    "| Column 1 | Column 2 | Column 3 |",
    "| -------- | -------- | -------- |",
    "|          |          |          |",
    "|          |          |          |",
  ]);
  await pressAfterCompletion(page, "Escape");
  await expect(editor).toHaveCount(0);
  // Still a single text box: nothing was placed on the canvas besides it.
  await expectSaved(
    page,
    (canonical) =>
      canonical.canvas.length === 1 &&
      Object.values(canonical.markdown).some((source) =>
        source.includes("- Yesterday: tests\n- Today:"),
      ),
  );
});
