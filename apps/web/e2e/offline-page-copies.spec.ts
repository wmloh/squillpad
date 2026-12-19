import {
  canonicalPage,
  canvasOf,
  expect,
  expectSaved,
  gotoStarterPage,
  HOST,
  openFreshClient,
  openNewPage,
  pasteImage,
  test,
  type Page,
} from "./support";

/** Reads the page copies and image names this browser stored for offline viewing. */
function storedCopies(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ readonly pages: string[]; readonly assets: string[] }>((resolve, reject) => {
        const request = indexedDB.open("squillpad-page-content");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("pages")) {
            database.close();
            resolve({ pages: [], assets: [] });
            return;
          }
          const transaction = database.transaction(["pages", "assets"]);
          const pages = transaction.objectStore("pages").getAll();
          const assets = transaction.objectStore("assets").getAll();
          transaction.oncomplete = () => {
            database.close();
            resolve({
              pages: (pages.result as { pageId: string }[]).map(({ pageId }) => pageId),
              assets: (assets.result as { asset: string; blob: Blob }[])
                .filter(({ blob }) => blob.size > 0)
                .map(({ asset }) => asset),
            });
          };
        };
      }),
  );
}

function selectedPageId(page: Page): string {
  return new URL(page.url()).hash.split("/")[6]!;
}

test("opens pages on demand and shows stored copies while offline", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const requestedPages = new Set<string>();
  page.on("request", (request) => {
    const match = /\/api\/pages\/[^/]+\/([^/]+)$/u.exec(new URL(request.url()).pathname);
    if (match !== null && request.method() === "GET") requestedPages.add(match[1]!);
  });
  try {
    await gotoStarterPage(page);
    await expect(page.getByText("Synced", { exact: true })).toBeVisible();
    const starterId = selectedPageId(page);
    const listed = await page.locator(".page-list > li > .page-select").count();

    // A page with an image, later released while other pages are opened.
    const canvas = await openNewPage(page);
    const imagePageId = selectedPageId(page);
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + 220, bounds.y + 160);
    await pasteImage(page, { name: "offline-copy.png", width: 48, height: 32, color: "#2f8f6b" });
    await expect(page.locator("[data-canvas-element-id].kind-image")).toHaveCount(1);
    await expectSaved(page, ({ canvas: records }) => records.some(({ kind }) => kind === "image"));
    const asset = (await canonicalPage(page)).canvas.find((record) => record.kind === "image")!;

    await openNewPage(page);
    const thirdId = selectedPageId(page);
    await openNewPage(page);
    const fourthId = selectedPageId(page);
    await expect(page.getByText("Synced", { exact: true })).toBeVisible();
    // Only pages this browser opened were read, never the whole notebook.
    expect([...requestedPages].sort()).toEqual([starterId, imagePageId, thirdId, fourthId].sort());

    // The released image page and its image bytes are kept in browser storage.
    const imageAsset = (asset as { readonly asset: string }).asset;
    await expect
      .poll(async () => {
        const stored = await storedCopies(page);
        return stored.pages.includes(imagePageId) && stored.assets.includes(imageAsset);
      })
      .toBe(true);

    // A peer adds a page this browser has never opened.
    const peer = await openFreshClient(browser, page.url());
    const peerPages = peer.page.locator(".page-list > li > .page-select");
    const before = await peerPages.count();
    try {
      await peer.page.getByRole("button", { name: "New page", exact: true }).click();
      await expect(peerPages).toHaveCount(before + 1);
    } finally {
      await peer.context.close();
    }
    const pageItems = page.locator(".page-list > li > .page-select");
    await expect(pageItems).toHaveCount(before + 1);

    await context.setOffline(true);
    await expect(page.getByText("Offline", { exact: true })).toBeVisible();
    await page.locator(".page-list > li").nth(listed).locator(".page-select").click();
    await expect(page).toHaveURL(new RegExp(imagePageId, "u"));
    await expect(canvasOf(page)).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator("[data-canvas-element-id].kind-image img")
          .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth),
      )
      .toBe(48);

    await pageItems.last().click();
    await expect(
      page.getByText("This page has not been opened in this browser", { exact: false }),
    ).toBeVisible();

    await context.setOffline(false);
    await expect(canvasOf(page)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Synced", { exact: true })).toBeVisible();
    expect((await page.request.get(`${HOST}/health`)).ok()).toBe(true);
  } finally {
    await context.close();
  }
});
