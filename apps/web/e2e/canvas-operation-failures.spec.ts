import { expect, test, type Page } from "@playwright/test";

const notification = (page: Page) => page.locator(".operation-failure-notification");

async function newPage(page: Page) {
  const pages = page.locator(".page-list > li > .page-select");
  await expect(pages.first()).toBeVisible();
  const count = await pages.count();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await expect(pages).toHaveCount(count + 1);
  await pages.last().click();
  await expect(page.locator("[data-canvas-element-id]")).toHaveCount(0);
}

/** Dispatches a paste of one generated file at the canvas, as a system paste would. */
async function pasteFile(page: Page, type: string) {
  await page.evaluate(async (fileType) => {
    const source = document.createElement("canvas");
    source.width = 40;
    source.height = 24;
    const context = source.getContext("2d");
    if (context === null) throw new Error("Canvas context is unavailable");
    context.fillStyle = "#3a7bd5";
    context.fillRect(0, 0, source.width, source.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      source.toBlob(
        (value) => (value === null ? reject(new Error("PNG encoding failed")) : resolve(value)),
        "image/png",
      ),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "pasted", { type: fileType }));
    document
      .querySelector<HTMLElement>(".page-workspace .spatial-canvas")
      ?.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }),
      );
  }, type);
}

async function openFileMenu(page: Page) {
  await page.getByTitle("Import and export Markdown and images", { exact: true }).click();
}

test("reports a failed image upload once and retries without partial objects or extra history", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("Synchronized", { exact: true })).toBeVisible();
  await newPage(page);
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

  await pasteFile(page, "image/png");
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
  await pasteFile(page, "image/bmp");
  await expect(notification(page)).toHaveAttribute("data-failure-kind", "unsupported");
  await expect(notification(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  await notification(page).getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(notification(page)).toHaveCount(0);
  await expect(images).toHaveCount(1);
});

test("keeps import cancellation quiet and explains unsupported Markdown files", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("Synchronized", { exact: true })).toBeVisible();
  await newPage(page);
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
  await page.goto("/");
  await expect(page.getByText("Synchronized", { exact: true })).toBeVisible();
  await newPage(page);
  const canvas = page.locator(".page-workspace .spatial-canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 240, bounds.y + 160);
  await canvas.focus();
  await pasteFile(page, "image/png");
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
