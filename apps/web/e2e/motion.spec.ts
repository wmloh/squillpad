import { canvasOf, expect, openNewPage, pageElements, settleFrames, test } from "./support";

test("reverses menus mid-motion from where they are and settles quickly", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  const menu = page.locator(".canvas-toolbar .canvas-more-tools-menu");
  const summary = menu.locator("> summary");

  const openedIn = await summary.evaluate(async (element) => {
    const started = performance.now();
    element.click();
    const details = element.parentElement!;
    while (details.dataset.menuPhase !== "open") {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return performance.now() - started;
  });
  expect(openedIn).toBeLessThan(400);

  // Close, then reopen partway through: the panel turns around instead of restarting from 0.
  const reversal = await summary.evaluate(async (element) => {
    const details = element.parentElement!;
    const panel = details.querySelector<HTMLElement>("[data-animated-menu]")!;
    element.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const before = Number(getComputedStyle(panel).opacity);
    const phaseBefore = details.dataset.menuPhase;
    element.click();
    const after = Number(getComputedStyle(panel).opacity);
    return { before, after, phaseBefore, phaseAfter: details.dataset.menuPhase };
  });
  expect(reversal.phaseBefore).toBe("closing");
  expect(reversal.phaseAfter).toBe("opening");
  expect(reversal.before).toBeGreaterThan(0.05);
  expect(Math.abs(reversal.after - reversal.before)).toBeLessThan(0.2);
  await expect(menu).toHaveAttribute("data-menu-phase", "open");
  await page.locator(".page-heading").click({ position: { x: 5, y: 5 } });
  await expect(menu).not.toHaveAttribute("open", "");

  // A page context menu reopened while it closes ends open, and Escape returns focus to its row.
  const row = page.locator(".page-list > li").last().locator(".page-select");
  const contextMenu = page.getByRole("menu", { name: /page actions$/u });
  await row.click({ button: "right" });
  await expect(contextMenu).toHaveAttribute("data-context-menu-phase", "open");
  await page.keyboard.press("Escape");
  await expect(contextMenu).toHaveAttribute("data-context-menu-phase", "closing");
  await row.click({ button: "right" });
  await expect(contextMenu).toHaveAttribute("data-context-menu-phase", "open");
  await expect(contextMenu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(contextMenu).toHaveCount(0);
});

test("keeps layout still while a canvas gesture is held", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const toggle = page.locator(".navigation-footer .navigation-toggle");
  const app = page.locator(".notebook-app");
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  const box = (await canvas.boundingBox())!;

  await page.mouse.move(box.x + 300, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 340, box.y + 230, { steps: 4 });
  await expect(canvasOf(page)).toHaveAttribute("data-canvas-gesture", "");
  const before = await canvas.boundingBox();
  // Requests from another pointer or the keyboard are ignored until the gesture ends.
  await toggle.evaluate((element: HTMLElement) => element.click());
  await page
    .getByRole("button", { name: "Enter fullscreen", exact: true })
    .evaluate((element: HTMLElement) => element.click());
  await settleFrames(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(app).toHaveAttribute("data-fullscreen-phase", "closed");
  expect(await canvas.boundingBox()).toEqual(before);
  await page.mouse.move(box.x + 380, box.y + 240, { steps: 4 });
  await page.mouse.up();
  await expect(canvasOf(page)).not.toHaveAttribute("data-canvas-gesture");
  await expect(pageElements(page)).toHaveCount(1);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  // Exiting during the opening motion turns it around and settles closed.
  const enter = page.getByRole("button", { name: "Enter fullscreen", exact: true });
  await enter.click();
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
  await expect(app).toHaveAttribute("data-fullscreen-phase", "closed");
  await expect(app).not.toHaveClass(/\bis-canvas-fullscreen\b/u);

  const openedIn = await enter.evaluate(async (element: HTMLElement) => {
    const started = performance.now();
    element.click();
    const root = document.querySelector<HTMLElement>(".notebook-app")!;
    while (root.dataset.fullscreenPhase !== "open") {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return performance.now() - started;
  });
  expect(openedIn).toBeLessThan(500);
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
  await expect(app).toHaveAttribute("data-fullscreen-phase", "closed");
});

test("settles menus, dialogs and fullscreen at once with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  const menu = page.locator(".canvas-toolbar .canvas-more-tools-menu");
  const summary = menu.locator("> summary");

  await summary.click();
  await expect(menu).toHaveAttribute("data-menu-phase", "open");
  await expect(menu.locator("[data-animated-menu]")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await expect(menu).not.toHaveAttribute("open", "");
  await expect(summary).toBeFocused();

  const row = page.locator(".page-list > li").last().locator(".page-select");
  await row.click({ button: "right" });
  const contextMenu = page.getByRole("menu", { name: /page actions$/u });
  await expect(contextMenu).toHaveAttribute("data-context-menu-phase", "open");
  await contextMenu.getByRole("menuitem", { name: "Delete page", exact: true }).click();
  const confirmation = page.locator("dialog.confirmation-dialog");
  await expect(confirmation).toHaveAttribute("data-confirmation-phase", "open");
  await expect(confirmation).toHaveCSS("opacity", "1");
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);

  const app = page.locator(".notebook-app");
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(app).toHaveAttribute("data-fullscreen-phase", "open");
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
  await expect(app).toHaveAttribute("data-fullscreen-phase", "closed");
});
