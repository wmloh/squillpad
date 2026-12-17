import {
  gotoStarterPage,
  drag,
  expect,
  expectSaved,
  openFreshClient,
  openNewPage,
  reopenHost,
  test,
} from "./support";

test("two browser clients converge text, ink, and offline canvas edits", async ({ browser }) => {
  const leftContext = await browser.newContext();
  const rightContext = await browser.newContext();
  const left = await leftContext.newPage();
  const right = await rightContext.newPage();
  try {
    await Promise.all([gotoStarterPage(left), gotoStarterPage(right)]);
    await Promise.all([
      expect(left.getByText("Synced", { exact: true })).toBeVisible(),
      expect(right.getByText("Synced", { exact: true })).toBeVisible(),
    ]);
    await openNewPage(left);
    await expect(left.getByText("Synced", { exact: true })).toBeVisible();
    await right.goto(left.url());
    await expect(right.getByText("Synced", { exact: true })).toBeVisible();
    const canvas = left.getByLabel("Infinite page canvas");
    const bounds = (await canvas.boundingBox())!;
    await left.getByRole("button", { name: "Text", exact: true }).click();
    await left.mouse.click(bounds.x + 180, bounds.y + 140);
    await left.keyboard.insertText("# Real-time source");
    await left.keyboard.press("Escape");
    const remoteMarkdown = right.locator(".kind-markdown").filter({ hasText: "Real-time source" });
    await expect(remoteMarkdown).toBeVisible();

    await left.getByRole("button", { name: "Pen", exact: true }).click();
    await drag(left, bounds.x + 190, bounds.y + 180, 100, 20);
    await expect(right.locator(".kind-ink")).toHaveCount(1);

    await rightContext.setOffline(true);
    await expect(right.getByText("Offline", { exact: true })).toBeVisible();
    await remoteMarkdown.dblclick();
    await expect(right.locator(".markdown-editor-popover .cm-content")).toBeVisible();
    await right.keyboard.press("Control+a");
    await right.keyboard.insertText("# Offline source");
    await right.keyboard.press("Escape");
    await expect(
      left.locator(".kind-markdown").filter({ hasText: "Real-time source" }),
    ).toBeVisible();

    await rightContext.setOffline(false);
    await expect(right.getByText("Synced", { exact: true })).toBeVisible();
    await expect(
      left.locator(".kind-markdown").filter({ hasText: "Offline source" }),
    ).toBeVisible();

    await expectSaved(left, ({ markdown }) =>
      Object.values(markdown).some((source) => source.includes("Offline source")),
    );
    await reopenHost(left.request);
    await Promise.all([
      expect(left.getByText("Synced", { exact: true })).toBeVisible(),
      expect(right.getByText("Synced", { exact: true })).toBeVisible(),
    ]);
    await expect(left.locator(".kind-ink")).toHaveCount(1);
    await expect(
      right.locator(".kind-markdown").filter({ hasText: "Offline source" }),
    ).toBeVisible();

    // A client without cached pages reads only what the reopened host restored.
    const { context: freshContext, page: fresh } = await openFreshClient(browser, left.url());
    try {
      await expect(fresh.locator(".kind-ink")).toHaveCount(1);
      await expect(
        fresh.locator(".kind-markdown").filter({ hasText: "Offline source" }),
      ).toBeVisible();
    } finally {
      await freshContext.close();
    }
  } finally {
    await leftContext.close();
    await rightContext.close();
  }
});

// A Yjs update from a version 1 client that stored ink points as nested arrays. It inserts
// ink 923e4567-e89b-42d3-a456-426614174010 at [160, 140] with points
// [[0, 0], [30, 12.5], [60, -4], [90, 20]] (Yjs 13.6.27, client ID 1).
const LEGACY_INK_ID = "923e4567-e89b-42d3-a456-426614174010";
const LEGACY_INK_UPDATE =
  "ARQBACcBB29iamVjdHMkOTIzZTQ1NjctZTg5Yi00MmQzLWE0NTYtNDI2NjE0MTc0MDEwASgAAQACaWQBdyQ5MjNlNDU2Ny1lODliLTQyZDMtYTQ1Ni00MjY2MTQxNzQwMTAoAAEABGtpbmQBdwNpbmsnAAEACHBvc2l0aW9uAAgAAQMCfaACfYwCKAABAAF6AX2oDycAAQAGcG9pbnRzAAcAAQcACAABCAJ9AH0AhwEIAAgAAQsCfR58QUgAAIcBCwAIAAEOAn08fUSHAQ4ACAABEQJ9mgF9FCcAAQAFc3R5bGUBKAABFAVjb2xvcgF3ByMxZjZmZWIoAAEUBXdpZHRoAX0EKAABFAdvcGFjaXR5AX0BKAABFAtoaWdobGlnaHRlcgF5AA==";

test("syncs offline ink a version 1 client left in this browser", async ({ page }) => {
  await gotoStarterPage(page);
  await openNewPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  const pageId = new URL(page.url()).hash.split("/")[6]!;
  await page.evaluate(
    async ({ pageId, update }) => {
      const names = (await indexedDB.databases()).map(({ name }) => name ?? "");
      const current = names.find(
        (name) => name.startsWith("squillpad.2:") && name.endsWith(pageId),
      );
      if (current === undefined) throw new Error("Missing version 2 page replica");
      const opened = indexedDB.open(`squillpad:${current.slice("squillpad.2:".length)}`);
      opened.onupgradeneeded = () => {
        opened.result.createObjectStore("updates", { autoIncrement: true });
        opened.result.createObjectStore("custom");
      };
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        opened.onsuccess = () => resolve(opened.result);
        opened.onerror = () => reject(opened.error);
      });
      const bytes = Uint8Array.from(atob(update), (character) => character.charCodeAt(0));
      const transaction = database.transaction("updates", "readwrite");
      transaction.objectStore("updates").add(bytes);
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    },
    { pageId, update: LEGACY_INK_UPDATE },
  );

  await page.reload();
  await expect(page.locator(`[data-canvas-element-id="${LEGACY_INK_ID}"]`)).toBeVisible();
  await expectSaved(page, ({ canvas }) =>
    canvas.some(
      (record) =>
        record.id === LEGACY_INK_ID &&
        JSON.stringify((record as { points?: unknown }).points) ===
          JSON.stringify([
            [0, 0],
            [30, 12.5],
            [60, -4],
            [90, 20],
          ]),
    ),
  );
});
