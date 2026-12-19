import { PROJECT_EVENTS_PATH } from "@squillpad/synchronization";
import {
  canvasOf,
  expect,
  gotoStarterPage,
  pageElements,
  settleFrames,
  test,
  type Page,
} from "./support";

/** Counts page synchronization sockets the browser currently holds open. */
function trackSyncSockets(page: Page): () => number {
  const open = new Set<object>();
  page.on("websocket", (socket) => {
    const path = new URL(socket.url()).pathname;
    if (!path.startsWith("/sync/") || path === PROJECT_EVENTS_PATH) return;
    open.add(socket);
    socket.on("close", () => open.delete(socket));
  });
  return () => open.size;
}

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

const activity = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.activity ?? "");

test("Efficiency mode frees warm and hidden idle pages and restores the view on return", async ({
  page,
}, testInfo) => {
  await page.clock.install();
  const openSockets = trackSyncSockets(page);
  await gotoStarterPage(page);
  const synced = page.getByText("Synced", { exact: true });
  await expect(synced).toBeVisible();
  const starter = page.url();

  // Normal mode keeps the previous page warm while active.
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await expect(page).not.toHaveURL(starter);
  await expect(synced).toBeVisible();
  const second = page.url();
  await page.goto(starter);
  await expect(synced).toBeVisible();
  await expect.poll(openSockets).toBe(2);

  await page.locator("summary[aria-label='Settings']").click();
  const toggle = page.getByRole("checkbox", { name: "Efficiency mode" });
  await expect(toggle).not.toBeChecked();
  await page.getByText("Efficiency mode", { exact: true }).click();
  await expect(toggle).toBeChecked();
  await toggle.focus();
  await page.clock.runFor(1_000);
  await page.screenshot({ path: testInfo.outputPath("settings.png") });
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get("/api/hierarchy")).json()) as {
            notebook: { settings: { metadata: Record<string, unknown> } };
          }
        ).notebook.settings.metadata["squillpad:efficiency-mode"],
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  // Efficiency mode keeps only the selected page, even while active.
  await expect.poll(openSockets, { timeout: 10_000 }).toBe(1);

  // Select an element and pan so the view differs from the opening fit.
  const canvas = canvasOf(page);
  const bounds = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 400, bounds.y + 300);
  await page.keyboard.insertText("# Kept in view");
  await page.keyboard.press("Escape");
  const element = pageElements(page).first();
  await expect(element).toContainText("Kept in view");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await element.click();
  await expect(element).toHaveClass(/is-selected/);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(140, 90);
  await settleFrames(page);
  const viewed = await element.boundingBox();

  // An idle tab stays live and editable while visible; the working Todo glow freezes.
  expect(await activity(page)).toBe("active");
  await page.clock.fastForward(61_000);
  await expect.poll(() => activity(page)).toBe("idle");
  // The new text box saves before the page counts as clean.
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const playState = await page.evaluate(() => {
    const card = document.createElement("div");
    card.className = "todo-task is-working";
    document.body.append(card);
    const state = getComputedStyle(card, "::before").animationPlayState;
    card.remove();
    return state;
  });
  expect(playState).toBe("paused");
  await expect(canvas).toBeVisible();
  expect(openSockets()).toBe(1);

  // Hidden while idle: the clean selected page is freed.
  await setTabHidden(page, true);
  await expect(canvas).toHaveCount(0);
  await expect.poll(openSockets, { timeout: 10_000 }).toBe(0);

  // Shown again: the page reconnects with its camera and selection.
  await setTabHidden(page, false);
  await expect(canvas).toBeVisible();
  await expect(synced).toBeVisible();
  await expect.poll(openSockets).toBe(1);
  await expect(pageElements(page).first()).toHaveClass(/is-selected/);
  await settleFrames(page);
  expect(await pageElements(page).first().boundingBox()).toEqual(viewed);

  // Local input wakes the browser at once, and the page accepts edits.
  await page.mouse.move(bounds.x + 30, bounds.y + 30);
  await expect.poll(() => activity(page)).toBe("active");
  const before = await pageElements(page).count();
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 220, bounds.y + 160);
  await page.keyboard.insertText("# After wake");
  await page.keyboard.press("Escape");
  await expect(pageElements(page)).toHaveCount(before + 1);

  // Pending edits keep a hidden idle page live.
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 260, bounds.y + 260);
  await page.keyboard.insertText("# Offline edit");
  await page.keyboard.press("Escape");
  await page.clock.fastForward(61_000);
  await expect.poll(() => activity(page)).toBe("idle");
  await setTabHidden(page, true);
  await page.clock.fastForward(1_000);
  await settleFrames(page);
  await expect(canvas).toBeVisible();
  await page.context().setOffline(false);
  await setTabHidden(page, false);
  await expect(synced).toBeVisible();

  // Navigation still works after the round trip.
  await page.goto(second);
  await expect(synced).toBeVisible();
});
