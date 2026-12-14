import { gotoStarterPage, expect, openNewPage, pasteImage, test, type Page } from "./support";

const notification = (page: Page) => page.locator(".operation-failure-notification");

async function openFileMenu(page: Page) {
  await page.getByTitle("Import and export Markdown and images", { exact: true }).click();
}

test("reports a failed image upload once and retries without partial objects or extra history", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await openNewPage(page);
  const canvas = page.locator(".page-workspace .spatial-canvas");
  const images = page.locator("[data-canvas-element-id].kind-image");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 260, bounds.y + 180);
  await canvas.focus();

  let failUploads = true;
  await page.route("**/api/pages/*/*/assets", async (route) => {
    if (route.request().method() !== "PUT" || !failUploads) return route.fallback();
    return route.fulfill({
      status: 507,
      contentType: "application/json",
      body: JSON.stringify({ error: "Project storage limit reached" }),
    });
  });

  await pasteImage(page, { type: "image/png", name: "pasted" });
  await expect(notification(page)).toHaveCount(1);
  await expect(notification(page)).toHaveAttribute("role", "alert");
  await expect(notification(page)).toHaveAttribute("data-failure-kind", "upload");
  await expect(notification(page)).toContainText("Image was not pasted");
  await expect(notification(page)).toContainText("Project storage limit reached");
  await expect(images).toHaveCount(0);
  // The announcement does not steal focus from the canvas.
  await expect(canvas).toBeFocused();

  failUploads = false;
  const retry = notification(page).getByRole("button", { name: "Try again", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(notification(page)).toHaveCount(0);
  await expect(images).toHaveCount(1);
  await expect(canvas).toBeFocused();

  // One undo removes the image, so the retry recorded exactly one history entry.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(images).toHaveCount(0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(images).toHaveCount(1);

  // Unsupported input is distinguished from upload failures and is not offered a retry.
  await canvas.focus();
  await pasteImage(page, { type: "image/bmp", name: "pasted" });
  await expect(notification(page)).toHaveAttribute("data-failure-kind", "unsupported");
  await expect(notification(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  await notification(page).getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(notification(page)).toHaveCount(0);
  await expect(images).toHaveCount(1);
});

test("keeps import cancellation quiet and explains unsupported Markdown files", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await openNewPage(page);
  const input = page.locator('input[type="file"][accept*=".md"]');

  // A picker closed without a file is a cancellation.
  await input.setInputFiles([]);
  await expect(notification(page)).toHaveCount(0);

  await openFileMenu(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import Markdown", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name: "photo.md",
    mimeType: "text/markdown",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
  });
  await expect(notification(page)).toHaveAttribute("data-failure-kind", "unsupported");
  await expect(notification(page)).toContainText("Markdown file was not imported");
  await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
  // Escape inside the notification dismisses it without reaching canvas shortcuts.
  await notification(page).getByRole("button", { name: "Dismiss", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(notification(page)).toHaveCount(0);
});

test("shows export failures in fullscreen and retries the export for the same page", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await openNewPage(page);
  const canvas = page.locator(".page-workspace .spatial-canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 240, bounds.y + 160);
  await canvas.focus();
  await pasteImage(page, { type: "image/png", name: "pasted" });
  await expect(page.locator("[data-canvas-element-id].kind-image")).toHaveCount(1);
  const pageUrl = page.url();

  // A fresh load has no cached image bytes, so export must fetch the asset from the host.
  let failAssetLoads = true;
  await page.route("**/api/pages/*/*/assets/*", async (route) => {
    if (route.request().method() !== "GET" || !failAssetLoads) return route.fallback();
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "unavailable" }),
    });
  });
  await page.reload();
  await expect(page.locator("[data-canvas-element-id].kind-image")).toHaveCount(1);
  expect(page.url()).toBe(pageUrl);

  await openFileMenu(page);
  await page.getByRole("button", { name: "Export SVG", exact: true }).click();
  await expect(notification(page)).toHaveAttribute("data-failure-kind", "storage");
  await expect(notification(page)).toContainText("SVG export failed");

  // Fullscreen hides the ordinary chrome but keeps the notification and its actions reachable.
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
  await expect(notification(page)).toBeInViewport();
  await expect(notification(page)).toHaveCount(1);

  failAssetLoads = false;
  const download = page.waitForEvent("download");
  await notification(page).getByRole("button", { name: "Try again", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.svg$/u);
  await expect(notification(page)).toHaveCount(0);
});
