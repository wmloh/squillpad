import { expect, test, type Page } from "@playwright/test";

const HOST = "http://127.0.0.1:4273";

interface SyncStatus {
  readonly activeRooms: number;
  readonly connectedClients: number;
}

async function hostStatus(page: Page): Promise<SyncStatus> {
  const { activeRooms, connectedClients } = (await (
    await page.request.get(`${HOST}/api/sync/status`)
  ).json()) as SyncStatus;
  return { activeRooms, connectedClients };
}

/** Counts page synchronization sockets the browser currently holds open. */
function trackSyncSockets(page: Page): () => number {
  const open = new Set<object>();
  page.on("websocket", (socket) => {
    if (!new URL(socket.url()).pathname.startsWith("/sync")) return;
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  return () => open.size;
}

test("releases inactive pages to a stable count and delivers a pinned offline edit once", async ({
  browser,
}) => {
  const leftContext = await browser.newContext();
  const peerContext = await browser.newContext();
  const left = await leftContext.newPage();
  const peer = await peerContext.newPage();
  const openSockets = trackSyncSockets(left);
  try {
    await left.goto("/");
    await expect(left.getByText("Synchronized", { exact: true })).toBeVisible();
    const pages = left.locator(".page-list > li > .page-select");
    const firstNew = await pages.count();
    for (let index = 0; index < 6; index += 1) {
      await left.getByRole("button", { name: "New page", exact: true }).click();
      await expect(pages).toHaveCount(firstNew + index + 1);
      await expect(left.locator(".page-list > li").nth(firstNew + index)).toHaveClass(/is-active/);
      await expect(left.getByText("Synchronized", { exact: true })).toBeVisible();
    }
    const items = left.locator(".page-list > li");
    const visit = async (index: number) => {
      await pages.nth(firstNew + index).click();
      await expect(items.nth(firstNew + index)).toHaveClass(/is-active/);
      await expect(left.getByLabel("Infinite page canvas")).toBeVisible();
      // A page may wait for a host client slot until earlier pages are released.
      await expect(left.getByText("Synchronized", { exact: true })).toBeVisible({
        timeout: 15_000,
      });
    };

    // The selected page plus one warm page stay connected; the host unloads idle rooms.
    const settled: SyncStatus[] = [];
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (let index = 0; index < 6; index += 1) await visit(index);
      await expect.poll(openSockets, { timeout: 15_000 }).toBe(2);
      await expect
        .poll(() => hostStatus(left), { timeout: 15_000 })
        .toEqual({ activeRooms: 2, connectedClients: 2 });
      settled.push(await hostStatus(left));
    }
    expect(settled[1]).toEqual(settled[0]);
    expect(settled[1]!.connectedClients).toBe(2);

    // An offline edit pins its page while the user visits others, then reaches a peer once.
    await visit(0);
    await peer.goto(left.url());
    await expect(peer.getByText("Synchronized", { exact: true })).toBeVisible();
    await leftContext.setOffline(true);
    await expect(left.getByText("Offline — editing locally", { exact: true })).toBeVisible();
    const canvas = left.getByLabel("Infinite page canvas");
    const bounds = (await canvas.boundingBox())!;
    await left.getByRole("button", { name: "Text", exact: true }).click();
    await left.mouse.click(bounds.x + 180, bounds.y + 140);
    await left.keyboard.insertText("# Pinned offline edit");
    await left.keyboard.press("Escape");
    for (let index = 1; index < 6; index += 1) {
      await pages.nth(firstNew + index).click();
      await expect(items.nth(firstNew + index)).toHaveClass(/is-active/);
      await expect(left.getByLabel("Infinite page canvas")).toBeVisible();
    }
    // Allow the navigation-triggered release pass to run while the edit is still undelivered.
    await left.waitForTimeout(2_500);
    const edit = (page: Page) =>
      page.locator(".kind-markdown").filter({ hasText: "Pinned offline edit" });
    await expect(edit(peer)).toHaveCount(0);

    await leftContext.setOffline(false);
    await expect(edit(peer)).toHaveCount(1);
    await visit(0);
    await expect(edit(left)).toHaveCount(1);
    await peer.waitForTimeout(500);
    await expect(edit(peer)).toHaveCount(1);
  } finally {
    await leftContext.close();
    await peerContext.close();
  }
});

test("retries after releasing the warm page that holds the only host slot", async ({ page }) => {
  const sharing = `${HOST}/api/sharing`;
  const { clientLimit } = (await (await page.request.get(sharing)).json()) as {
    readonly clientLimit: number;
  };
  const setLimit = async (limit: number) => {
    expect((await page.request.post(sharing, { data: { clientLimit: limit } })).ok()).toBe(true);
  };
  await setLimit(1);
  try {
    await page.goto("/");
    const synchronized = page.getByText("Synchronized", { exact: true });
    await expect(synchronized).toBeVisible();
    const firstPage = page.url();

    await page.getByRole("button", { name: "New page", exact: true }).click();
    await expect(page).not.toHaveURL(firstPage);
    await expect(page.getByText("Waiting for a connection slot…", { exact: true })).toBeVisible();
    await expect(synchronized).toBeVisible();
    await expect.poll(async () => (await hostStatus(page)).connectedClients).toBe(1);
  } finally {
    await setLimit(clientLimit);
  }
});
