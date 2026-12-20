import { gotoStarterPage, expect, openNewPage, test, type Page } from "./support";

const DRAWING_PREFERENCES_KEY = "squillpad:drawing-preferences:v1";

async function touchStroke(page: Page, x: number, y: number, dx: number, dy: number) {
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ id: 1, x, y }],
  });
  await client.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ id: 1, x: x + dx / 2, y: y + dy / 2 }],
  });
  await client.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ id: 1, x: x + dx, y: y + dy }],
  });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await client.detach();
}

test.use({ hasTouch: true, viewport: { width: 1920, height: 1080 } });

test("draws with touch in fullscreen when touch navigation is disabled", async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, JSON.stringify({ penDrawsTouchNavigates: false }));
  }, DRAWING_PREFERENCES_KEY);
  await gotoStarterPage(page);
  const canvas = await openNewPage(page);
  await page.getByRole("button", { name: "Pen", exact: true }).click();

  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await touchStroke(page, bounds.x + 180, bounds.y + 160, 100, 40);
  await expect(page.locator(".kind-ink")).toHaveCount(1);
  await expect(canvas).not.toHaveAttribute("data-canvas-gesture");

  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).tap();
  await expect(page.locator(".notebook-app[data-fullscreen-phase='open']")).toBeVisible();
  await page.getByRole("button", { name: "Hand", exact: true }).tap();
  await page.getByRole("button", { name: "Pen", exact: true }).tap();
  await expect(page.getByRole("button", { name: "Pen", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(await canvas.evaluate((element) => getComputedStyle(element).touchAction)).toBe("none");

  const fullscreenBounds = await canvas.boundingBox();
  if (fullscreenBounds === null) throw new Error("Fullscreen canvas bounds are unavailable");
  await touchStroke(page, fullscreenBounds.x + 320, fullscreenBounds.y + 260, 100, 40);
  await expect(page.locator(".kind-ink")).toHaveCount(2);
});

test("moves the fullscreen floating palette in one continuous touch drag", async ({ page }) => {
  await gotoStarterPage(page);
  await openNewPage(page);
  await page.getByRole("button", { name: "Pen", exact: true }).tap();
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).tap();
  await expect(page.locator(".notebook-app[data-fullscreen-phase='open']")).toBeVisible();
  await page.getByRole("button", { name: "Float palette", exact: true }).tap();
  const floating = page.getByRole("dialog", { name: "Floating color palette", exact: true });
  await expect(floating).toHaveClass(/\bis-open\b/);

  const handle = floating.getByRole("button", { name: "Move floating palette", exact: true });
  const before = (await floating.boundingBox())!;
  const grip = (await handle.boundingBox())!;
  await touchStroke(page, grip.x + grip.width / 2, grip.y + grip.height / 2, 260, 120);
  await expect.poll(async () => (await floating.boundingBox())!.x - before.x).toBeCloseTo(260, 0);
  await expect.poll(async () => (await floating.boundingBox())!.y - before.y).toBeCloseTo(120, 0);

  await floating.getByRole("button", { name: "Lay out palette horizontally", exact: true }).tap();
  await expect(floating).toHaveClass(/is-horizontal/);
  const horizontal = (await floating.boundingBox())!;
  const horizontalGrip = (await handle.boundingBox())!;
  await touchStroke(
    page,
    horizontalGrip.x + horizontalGrip.width / 2,
    horizontalGrip.y + horizontalGrip.height / 2,
    180,
    100,
  );
  await expect
    .poll(async () => (await floating.boundingBox())!.x - horizontal.x)
    .toBeCloseTo(180, 0);
  await expect
    .poll(async () => (await floating.boundingBox())!.y - horizontal.y)
    .toBeCloseTo(100, 0);

  await floating.getByRole("button", { name: "Dock palette in the toolbar", exact: true }).tap();
  await expect(floating).toBeHidden();
});

test.describe("two-finger double tap", () => {
  test.use({ hasTouch: true, isMobile: false, viewport: { width: 2560, height: 1440 } });

  async function twoFingerTouch(page: Page, x: number, y: number, panBy = 0, spreadBy = 0) {
    const client = await page.context().newCDPSession(page);
    const points = (offset: number, spread = 0) => [
      { id: 1, x: x - 40 + offset - spread, y },
      { id: 2, x: x + 40 + offset + spread, y },
    ];
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(0) });
    if (panBy !== 0 || spreadBy !== 0) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: points(panBy, spreadBy),
      });
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await client.detach();
  }

  test("undoes with a ripple on the focused canvas and leaves two-finger panning alone", async ({
    page,
  }) => {
    await gotoStarterPage(page);
    const canvas = await openNewPage(page);
    await page.getByRole("button", { name: "Pen", exact: true }).click();
    const bounds = await canvas.boundingBox();
    if (bounds === null) throw new Error("Canvas bounds are unavailable");
    for (const y of [200, 320]) {
      await page.mouse.move(bounds.x + 300, bounds.y + y);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 500, bounds.y + y + 40, { steps: 6 });
      await page.mouse.up();
    }
    const ink = page.locator(".kind-ink");
    await expect(ink).toHaveCount(2);
    await expect(canvas).toBeFocused();

    const ripples = await page.evaluateHandle(() => {
      const seen = { count: 0 };
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element && node.matches(".canvas-undo-ripple")) seen.count += 1;
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
      return seen;
    });
    const transform = () =>
      page.locator(".canvas-world").evaluate((element) => getComputedStyle(element).transform);
    const before = await transform();
    // Imperfect taps that spread and drift slightly undo without moving the view.
    const center = { x: bounds.x + 900, y: bounds.y + 500 };
    await twoFingerTouch(page, center.x, center.y, 3, 4);
    await twoFingerTouch(page, center.x, center.y, -2, -5);
    await expect(ink).toHaveCount(1);
    expect(await ripples.evaluate((seen) => seen.count)).toBe(1);
    await expect(page.locator(".canvas-undo-ripple")).toHaveCount(0);
    expect(await transform()).toBe(before);

    // Two quick two-finger pans move the canvas but never count as taps.
    await twoFingerTouch(page, center.x, center.y, 40);
    await twoFingerTouch(page, center.x, center.y, 40);
    await expect.poll(transform).not.toBe(before);
    await expect(ink).toHaveCount(1);
    expect(await ripples.evaluate((seen) => seen.count)).toBe(1);
  });
});
