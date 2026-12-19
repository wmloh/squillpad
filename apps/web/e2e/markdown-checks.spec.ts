import { canvasOf, expect, openNewPage, test } from "./support";

test("checks, marks and steps through Markdown issues in the editor at FHD", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 320, bounds.y + 200);
  const editor = page.locator(".markdown-editor-popover");
  const content = editor.locator(".cm-content");
  const marks = content.locator(".cm-markdown-issue");
  const status = editor.locator(".markdown-editor-check-status");
  const check = editor.getByRole("button", { name: "Check Markdown" });
  const next = editor.getByRole("button", { name: "Next Markdown issue" });
  const selected = () => page.evaluate(() => document.getSelection()?.toString() ?? "");
  await expect(content).toBeFocused();

  for (const line of ["# Title", "### Skipped", "A [](https://example.com) link"]) {
    await page.keyboard.type(line);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.type("Costs $5");
  await expect(next).toBeDisabled();

  await check.click();
  await expect(status).toHaveText("3 issues");
  await expect(marks).toHaveText(["###", "[](https://example.com)", "$"]);
  await expect(content).toBeFocused();
  await expect(canvasOf(page).locator(".markdown-preview-layer .cm-markdown-issue")).toHaveCount(0);

  await marks.nth(1).hover();
  await expect(editor.locator(".cm-tooltip-hover")).toHaveText("Link has no text");

  // The caret ends the text, so the next issue wraps to the first and previous goes back.
  await next.click();
  expect(await selected()).toBe("###");
  await page.keyboard.press("Alt+F8");
  expect(await selected()).toBe("[](https://example.com)");
  await page.keyboard.press("Shift+Alt+F8");
  await page.keyboard.press("Shift+Alt+F8");
  expect(await selected()).toBe("$");
  await expect(content).toBeFocused();

  // Replacing a marked range drops only its mark; a re-check finds what is left.
  await page.keyboard.type("USD");
  await expect(marks).toHaveCount(2);
  await expect(status).toHaveText("2 issues");
  await page.keyboard.press("Shift+Alt+F8");
  expect(await selected()).toBe("[](https://example.com)");
  await page.keyboard.type("[a link](https://example.com)");
  await page.keyboard.press("Alt+F8");
  await page.keyboard.type("##");
  await expect(marks).toHaveCount(0);
  await expect(status).toHaveText("Edited; check again");
  await check.click();
  await expect(status).toHaveText("No issues");
  await expect(next).toBeDisabled();

  // Marks from a check do not survive closing the editor.
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("**");
  await check.click();
  await expect(marks).toHaveCount(1);
  // A completion query still pending from typing would consume Escape.
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await canvasOf(page).locator("h2", { hasText: "Skipped" }).dblclick();
  await expect(content).toBeFocused();
  await expect(marks).toHaveCount(0);
  await expect(status).toHaveText("");
});
