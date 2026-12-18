import { PAGE_PERSISTENCE_MESSAGE, PROJECT_EVENTS_PATH } from "@squillpad/synchronization";
import { expect, gotoStarterPage, test, type Page } from "./support";

interface PendingTimer {
  readonly kind: "timeout" | "interval";
  readonly delay: number;
  readonly site: string;
}

/**
 * Tracks timers scheduled by application code, which is everything outside dependencies and the
 * development server client. Dependency timers, such as the page connection's own liveness
 * checks, are left to their libraries. Runs before the application loads.
 */
function trackApplicationTimers() {
  const pending = new Map<number, PendingTimer>();
  (window as unknown as { __applicationTimers: () => PendingTimer[] }).__applicationTimers = () => [
    ...pending.values(),
  ];
  const callSite = () => {
    const frames = (new Error().stack ?? "").split("\n").slice(3);
    const frame = frames.find((line) => /https?:\/\//.test(line)) ?? "";
    return /\/node_modules\/|\/@vite\/|\/@react-refresh/.test(frame) ? undefined : frame.trim();
  };
  const { setTimeout, setInterval, clearTimeout, clearInterval } = window;
  window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
    const site = callSite();
    let id = 0;
    const run =
      typeof handler === "function" && site !== undefined
        ? (...args: unknown[]) => {
            pending.delete(id);
            (handler as (...values: unknown[]) => unknown)(...args);
          }
        : handler;
    id = setTimeout(run, delay, ...rest);
    if (site !== undefined) pending.set(id, { kind: "timeout", delay: delay ?? 0, site });
    return id;
  }) as typeof window.setTimeout;
  window.setInterval = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
    const site = callSite();
    const id = setInterval(handler, delay, ...rest);
    if (site !== undefined) pending.set(id, { kind: "interval", delay: delay ?? 0, site });
    return id;
  }) as typeof window.setInterval;
  window.clearTimeout = ((id?: number) => {
    if (id !== undefined) pending.delete(id);
    clearTimeout(id);
  }) as typeof window.clearTimeout;
  window.clearInterval = ((id?: number) => {
    if (id !== undefined) pending.delete(id);
    clearInterval(id);
  }) as typeof window.clearInterval;
}

const applicationTimers = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __applicationTimers: () => PendingTimer[] }).__applicationTimers(),
  );

/** Records API requests, page persistence reads and open page sockets. */
function trackWork(page: Page) {
  const requests: string[] = [];
  const pageSockets = new Set<object>();
  let persistenceReads = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) requests.push(`${request.method()} ${path}`);
  });
  page.on("websocket", (socket) => {
    const path = new URL(socket.url()).pathname;
    if (!path.startsWith("/sync/") || path === PROJECT_EVENTS_PATH) return;
    pageSockets.add(socket);
    socket.on("close", () => pageSockets.delete(socket));
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" && payload[0] === PAGE_PERSISTENCE_MESSAGE)
        persistenceReads += 1;
    });
  });
  return {
    reset() {
      requests.length = 0;
      persistenceReads = 0;
    },
    get requests() {
      return [...requests];
    },
    get persistenceReads() {
      return persistenceReads;
    },
    pageSockets: () => pageSockets.size,
  };
}

const activity = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.activity ?? "");

/** Stands in for minimizing or switching away from the tab, which headless Chromium cannot do. */
async function setTabHidden(page: Page, hidden: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (value ? "hidden" : "visible"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

/** Lets the page settle, then expects no refreshes, save polling or scheduled application work. */
async function expectQuiet(page: Page, work: ReturnType<typeof trackWork>) {
  await page.waitForTimeout(500);
  work.reset();
  await page.waitForTimeout(2_000);
  expect(work.requests).toEqual([]);
  expect(work.persistenceReads).toBe(0);
  expect(await applicationTimers(page)).toEqual([]);
}

for (const efficiency of [false, true]) {
  const mode = efficiency ? "Efficiency" : "normal";
  test(`${mode} mode idles without polling or timers and keeps bounded live pages`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.addInitScript(trackApplicationTimers);
    const work = trackWork(page);
    if (efficiency) {
      expect(
        await page.request.post("/api/hierarchy/commands", {
          data: { action: "update-efficiency-mode", enabled: true },
        }),
      ).toBeOK();
    }
    await gotoStarterPage(page);
    const synced = page.getByText("Synced", { exact: true });
    const canvas = page.getByLabel("Infinite page canvas", { exact: true });
    await expect(synced).toBeVisible();
    const starter = page.url();
    await page.getByRole("button", { name: "New page", exact: true }).click();
    await expect(page).not.toHaveURL(starter);
    await expect(synced).toBeVisible();
    await page.goto(starter);
    await expect(synced).toBeVisible();
    // Normal mode keeps the previous page warm while active; Efficiency mode frees it.
    await expect.poll(work.pageSockets, { timeout: 10_000 }).toBe(efficiency ? 1 : 2);
    expect(await activity(page)).toBe("active");
    // While active, the only long-delay application timer is the idle deadline itself.
    const deadlines = (await applicationTimers(page)).filter(({ delay }) => delay >= 1_000);
    expect(deadlines).toHaveLength(1);
    expect(deadlines[0]!.delay).toBeLessThanOrEqual(efficiency ? 60_000 : 180_000);
    expect(deadlines[0]!.site).toContain("useBrowserActivity");

    // Past the idle deadline a visible page stays live, and the warm page is released.
    await page.clock.fastForward(efficiency ? 61_000 : 181_000);
    await expect.poll(() => activity(page)).toBe("idle");
    await expect(canvas).toBeVisible();
    await expect(synced).toBeVisible();
    await expect.poll(work.pageSockets, { timeout: 10_000 }).toBe(1);
    await expectQuiet(page, work);

    // A hidden idle tab frees a clean page only in Efficiency mode, and stays quiet either way.
    await setTabHidden(page, true);
    await expect.poll(work.pageSockets, { timeout: 10_000 }).toBe(efficiency ? 0 : 1);
    await expect(canvas).toHaveCount(efficiency ? 0 : 1);
    await expectQuiet(page, work);

    // Showing the tab restores the page; local input wakes the browser.
    await setTabHidden(page, false);
    await expect(canvas).toBeVisible();
    await expect(synced).toBeVisible();
    await expect.poll(work.pageSockets).toBe(1);
    await page.mouse.move(200, 300);
    await expect.poll(() => activity(page)).toBe("active");
  });
}

test("collaborator edits reach an idle Efficiency browser without waking it", async ({
  browser,
  page,
}) => {
  await page.clock.install();
  expect(
    await page.request.post("/api/hierarchy/commands", {
      data: { action: "update-efficiency-mode", enabled: true },
    }),
  ).toBeOK();
  await gotoStarterPage(page);
  const synced = page.getByText("Synced", { exact: true });
  await expect(synced).toBeVisible();
  const collaboratorContext = await browser.newContext();
  try {
    const collaborator = await collaboratorContext.newPage();
    await collaborator.goto(page.url());
    await expect(collaborator.getByText("Synced", { exact: true })).toBeVisible();
    const write = async (text: string, x: number) => {
      const bounds = (await collaborator
        .getByLabel("Infinite page canvas", { exact: true })
        .boundingBox())!;
      await collaborator.getByRole("button", { name: "Text", exact: true }).click();
      await collaborator.mouse.click(bounds.x + x, bounds.y + 160);
      await collaborator.keyboard.insertText(`# ${text}`);
      await collaborator.keyboard.press("Escape");
    };

    // A visible idle page receives live edits, and they do not count as local activity.
    await page.clock.fastForward(61_000);
    await expect.poll(() => activity(page)).toBe("idle");
    await write("While idle", 200);
    await expect(page.locator(".kind-markdown").filter({ hasText: "While idle" })).toBeVisible();
    expect(await activity(page)).toBe("idle");

    // A suspended hidden page catches up with edits made meanwhile when it is shown again.
    await setTabHidden(page, true);
    await expect(page.getByLabel("Infinite page canvas", { exact: true })).toHaveCount(0);
    await write("While hidden", 420);
    await expect(collaborator.getByText("Saved", { exact: true })).toBeVisible();
    await setTabHidden(page, false);
    await expect(synced).toBeVisible();
    await expect(page.locator(".kind-markdown").filter({ hasText: "While hidden" })).toBeVisible();
    expect(await activity(page)).toBe("idle");
  } finally {
    await collaboratorContext.close();
  }
});
