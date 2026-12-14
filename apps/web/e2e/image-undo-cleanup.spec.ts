import { readFile } from "node:fs/promises";

import {
  gotoStarterPage,
  canonicalPage,
  expect,
  HOST,
  openFreshClient,
  openNewPage,
  pageApiPath,
  pasteImage,
  reopenHost,
  test,
  type Page,
} from "./support";

interface PageResponse {
  readonly canvas: readonly { readonly kind: string; readonly asset?: string }[];
}

/** Flushes live pages and removes unreferenced images, as a repository snapshot does first. */
async function cleanUpAssets(page: Page) {
  const response = await page.request.post(`${HOST}/e2e/cleanup-assets`);
  expect(response.ok()).toBe(true);
}

async function exportedText(page: Page, label: "Export SVG" | "Export PNG") {
  await page.getByTitle("Import and export Markdown and images", { exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: label, exact: true }).click();
  return readFile(await (await download).path());
}

test("restores an image removed by cleanup for undo and redo in an open session", async ({
  page,
  browser,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await openNewPage(page);
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + 220, bounds.y + 160);
  await pasteImage(page, { name: "undo-cleanup.png", width: 48, height: 32, color: "#b0447a" });
  const images = page.locator("[data-canvas-element-id].kind-image");
  await expect(images).toHaveCount(1);

  const api = pageApiPath(page);
  const canonicalAssets = async () => {
    expect((await page.request.post(`${HOST}/e2e/flush`)).ok()).toBe(true);
    const stored = (await canonicalPage(page)) as PageResponse;
    return stored.canvas.flatMap((record) => (record.kind === "image" ? [record.asset] : []));
  };
  await expect.poll(canonicalAssets).toHaveLength(1);
  const [asset] = await canonicalAssets();
  const assetUrl = `${api}/${asset}`;
  const assetPresent = async () => (await page.request.head(assetUrl)).ok();
  expect(await assetPresent()).toBe(true);

  // Delete the image, then let cleanup remove its now-unreferenced file.
  await canvas.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(images).toHaveCount(0);
  await expect.poll(canonicalAssets).toEqual([]);
  await cleanUpAssets(page);
  expect(await assetPresent()).toBe(false);

  // Undo republishes the reference only after the bytes are back on the host.
  await canvas.focus();
  await page.keyboard.press("Control+z");
  await expect(images).toHaveCount(1);
  expect(await assetPresent()).toBe(true);
  await expect.poll(canonicalAssets).toEqual([asset]);
  const svg = (await exportedText(page, "Export SVG")).toString("utf8");
  expect(svg).toContain('href="data:image/png;base64,');
  const png = await exportedText(page, "Export PNG");
  expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");

  // A redone deletion leaves the file genuinely unused, so cleanup removes it again.
  await canvas.focus();
  await page.keyboard.press("Control+Shift+z");
  await expect(images).toHaveCount(0);
  await expect.poll(canonicalAssets).toEqual([]);
  await cleanUpAssets(page);
  expect(await assetPresent()).toBe(false);

  // Undo again, then undo the paste and clean up, so redo must restore the image too.
  await canvas.focus();
  await page.keyboard.press("Control+z");
  await expect(images).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(images).toHaveCount(0);
  await expect.poll(canonicalAssets).toEqual([]);
  await cleanUpAssets(page);
  expect(await assetPresent()).toBe(false);
  await canvas.focus();
  await page.keyboard.press("Control+Shift+z");
  await expect(images).toHaveCount(1);
  expect(await assetPresent()).toBe(true);
  await expect.poll(canonicalAssets).toEqual([asset]);

  // A reopened host and a fresh browser context, with no cached blobs, still load the image.
  await reopenHost(page.request);
  const { context: fresh, page: reader } = await openFreshClient(browser, page.url());
  try {
    const restored = reader.locator("[data-canvas-element-id].kind-image img");
    await expect(restored).toHaveCount(1);
    await expect
      .poll(() => restored.evaluate((image) => (image as HTMLImageElement).naturalWidth))
      .toBe(48);
  } finally {
    await fresh.close();
  }
  expect(errors).toEqual([]);
});
