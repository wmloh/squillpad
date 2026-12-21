import { canvasOf, expect, openNewPage, pageElements, test, type Page } from "./support";

async function openEditor(page: Page) {
  await page.getByLabel("Diagrams", { exact: true }).click();
  await page.getByRole("button", { name: "New diagram…" }).click();
  const dialog = page.getByRole("dialog", { name: "Diagram editor" });
  await expect(dialog).toHaveAttribute("data-dialog-phase", "open");
  await expect(dialog.getByRole("searchbox", { name: "Search modules" })).toBeVisible();
  return dialog;
}

async function addModule(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name: "Diagram editor" });
  await dialog.getByRole("searchbox").fill(name);
  await dialog.getByRole("button", { name, exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Diagram drawing surface" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("status").first()).toContainText("Saved locally", {
    ignoreCase: true,
  });
}

async function closeDirty(page: Page, action: "Keep draft" | "Discard draft") {
  await page
    .getByRole("dialog", { name: "Diagram editor" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await page
    .getByRole("alertdialog", { name: "Close diagram?" })
    .getByRole("button", { name: action })
    .click();
  await expect(page.getByRole("dialog", { name: "Diagram editor" })).toHaveCount(0);
  await expect(page.getByLabel("Diagrams", { exact: true })).toBeFocused();
}

test("FHD: light editor menu, keyboard selection, local undo and discard", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  const menu = page.locator(".canvas-diagram-menu");
  await page.getByLabel("Diagrams", { exact: true }).click();
  await expect(menu).toHaveAttribute("data-menu-phase", "open");
  await expect(menu.getByRole("button", { name: "Edit diagram…" })).toBeDisabled();
  await canvasOf(page).click({ position: { x: 200, y: 180 } });
  await expect(menu).not.toHaveAttribute("open", "");
  const editor = await openEditor(page);
  await expect(editor.getByRole("button", { name: "Insert", exact: true })).toBeDisabled();
  await addModule(page, "Rectangle");
  await expect(editor.locator(".diagram-selection-outline")).toHaveCount(1);
  await testInfo.attach("light-editor", {
    body: await page.screenshot({ path: testInfo.outputPath("editor.png") }),
    contentType: "image/png",
  });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+z");
  await expect(editor.locator(".diagram-selection-outline")).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(editor.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+z");
  await expect(editor.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(1);
  await editor.getByRole("button", { name: "Inspector", exact: true }).click();
  await expect(editor.getByRole("complementary", { name: "Diagram inspector" })).toHaveCount(0);
  await editor.getByRole("button", { name: "Inspector", exact: true }).click();
  await editor.getByRole("button", { name: "Fit", exact: true }).click();
  await page.keyboard.press("Escape");
  const confirmation = page.getByRole("alertdialog", { name: "Close diagram?" });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await closeDirty(page, "Discard draft");
  await expect(pageElements(page)).toHaveCount(0);
  const fresh = await openEditor(page);
  await expect(fresh.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(fresh).toHaveCount(0);
});

test("QHD: dark editor restores a composite draft after interruption", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const editor = await openEditor(page);
  // Fail the next draft transaction only, then verify the in-memory graph can be saved on retry.
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
      if (this.name === "drafts") {
        IDBObjectStore.prototype.put = original;
        throw new DOMException("Simulated draft storage failure", "QuotaExceededError");
      }
      return original.call(this, value, key);
    };
  });
  await editor.getByRole("searchbox").fill("Transformer encoder");
  await editor.getByRole("button", { name: "Transformer encoder", exact: true }).click();
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("alert")).toContainText("Local draft storage failed");
  await editor.getByRole("button", { name: "Retry save" }).click();
  await expect(editor.getByRole("status").first()).toContainText("Draft saved locally");
  const drawing = editor.locator(".diagram-editor-surface [data-diagram-item]");
  const count = await drawing.count();
  expect(count).toBeGreaterThan(1);
  await editor.getByRole("button", { name: "Fit", exact: true }).click();
  await expect(editor).toBeVisible();
  await testInfo.attach("dark-editor", {
    body: await page.screenshot({ path: testInfo.outputPath("editor.png") }),
    contentType: "image/png",
  });
  await page.reload();
  await expect(canvasOf(page)).toBeVisible();
  const restored = await openEditor(page);
  await expect(restored.getByRole("status").first()).toContainText("Recovered draft");
  await expect(drawing).toHaveCount(count);
  await closeDirty(page, "Keep draft");
  await expect(pageElements(page)).toHaveCount(0);
  await openEditor(page);
  await expect(drawing).toHaveCount(count);
  await closeDirty(page, "Discard draft");
});

test("UWQHD: reduced motion, pointer placement, panning and zoom", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await openNewPage(page);
  const editor = await openEditor(page);
  const surface = editor.getByRole("region", { name: "Diagram drawing surface" });
  await editor.getByRole("searchbox").fill("matrix");
  await editor.getByRole("button", { name: "Matrix", exact: true }).click();
  await surface.click({ position: { x: 300, y: 240 } });
  await expect(editor.locator(".diagram-selection-outline")).toHaveCount(1);
  const initial = await surface.getAttribute("viewBox");
  await editor.getByRole("button", { name: "Pan", exact: true }).click();
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 450, box.y + 350);
  await page.mouse.down();
  await page.mouse.move(box.x + 550, box.y + 400, { steps: 4 });
  await page.mouse.up();
  await expect(surface).not.toHaveAttribute("viewBox", initial!);
  await editor.getByRole("button", { name: "Zoom in" }).click();
  await expect(editor.getByLabel("Zoom", { exact: true })).toHaveText("120%");
  await editor.getByRole("button", { name: "Library", exact: true }).click();
  await expect(editor.getByRole("complementary", { name: "Module library" })).toHaveCount(0);
  await testInfo.attach("ultrawide-editor", {
    body: await page.screenshot({ path: testInfo.outputPath("editor.png") }),
    contentType: "image/png",
  });
  await closeDirty(page, "Discard draft");
});

test("FHD: Insert and Apply retain drafts on rejection and clear them on acceptance", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "New page", exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const fixturePath = "/e2e/diagram-editor-fixture.ts";
    const { mountDiagramEditorFixture } = await import(fixturePath);
    mountDiagramEditorFixture();
  });
  const fixture = page.locator("#diagram-editor-fixture");
  const editor = page.getByRole("dialog", { name: "Diagram editor" });
  async function openCommand(name: string) {
    await fixture.getByLabel("Diagrams", { exact: true }).click();
    await fixture.getByRole("button", { name, exact: true }).click();
    await expect(editor).toHaveAttribute("data-dialog-phase", "open");
  }
  async function commitWithRetry(action: "Insert" | "Apply", identity: string) {
    const control = editor.getByRole("button", { name: action, exact: true });
    await control.click();
    await expect(editor.getByRole("alert")).toContainText("Simulated host rejection");
    await expect(fixture).toHaveAttribute("data-draft", "saved");
    await expect(editor).toBeVisible();
    await control.click();
    await expect(editor).toHaveCount(0);
    await expect(fixture).toHaveAttribute("data-accepted", identity);
    await expect(fixture).toHaveAttribute("data-draft", "cleared");
  }
  await openCommand("New diagram…");
  await addModule(page, "Rectangle");
  await commitWithRetry("Insert", "new");
  await openCommand("Edit diagram…");
  await expect(editor.locator(".diagram-editor-surface [data-diagram-item]")).toHaveCount(1);
  await commitWithRetry("Apply", "example");
  await fixture.getByRole("button", { name: "Set read-only" }).click();
  await expect(fixture.getByLabel("Diagrams", { exact: true })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});
