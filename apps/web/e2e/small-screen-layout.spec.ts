import { expect, openNavigation, openNewPage, test, type Page } from "./support";

const LONG_TITLE = "Quarterly planning notes with an unusually long page title for narrow screens";

async function openFreshPage(page: Page) {
  await page.goto("/");
  await openNewPage(page);
}

async function setTextScale(page: Page, value: string) {
  const settings = page.locator(".topbar-settings > summary");
  await settings.click();
  await page.getByLabel("App text scale").fill(value);
  await settings.click();
}

function layoutMetrics(page: Page) {
  return page.evaluate(() => {
    const bounds = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (element === null) throw new Error(`${selector} is unavailable`);
      return element.getBoundingClientRect();
    };
    const layout = document.querySelector<HTMLElement>(".notebook-layout");
    if (layout === null) throw new Error("Notebook layout is unavailable");
    return {
      documentOverflow: document.documentElement.scrollHeight - innerHeight,
      layoutDisplay: getComputedStyle(layout).display,
      sidebar: bounds(".navigation-sidebar").toJSON() as DOMRect,
      workspace: bounds(".page-workspace").toJSON() as DOMRect,
      canvas: bounds(".canvas-viewport").toJSON() as DOMRect,
      saveStatus: bounds(".topbar-status-group").toJSON() as DOMRect,
    };
  });
}

async function scrollWorkspaceToEnd(page: Page) {
  await page.locator(".page-workspace").evaluate((workspace) => {
    workspace.scrollTop = workspace.scrollHeight;
  });
}

function menuPlacement(page: Page, menuSelector: string) {
  return page.locator(menuSelector).evaluate((details) => {
    const summary = details.querySelector("summary");
    const menu = details.querySelector<HTMLElement>("[data-animated-menu]");
    if (summary === null || menu === null) throw new Error("Menu parts are unavailable");
    const trigger = summary.getBoundingClientRect();
    const panel = menu.getBoundingClientRect();
    const hit = document.elementFromPoint(
      panel.left + panel.width / 2,
      panel.top + Math.min(24, panel.height / 2),
    );
    return {
      gap: panel.top - trigger.bottom,
      horizontalOffset: panel.left - Math.max(8, Math.min(trigger.left, innerWidth - 208 - 8)),
      inViewport:
        panel.left >= 0 &&
        panel.right <= innerWidth &&
        panel.top >= 0 &&
        panel.bottom <= innerHeight,
      reachable: hit !== null && menu.contains(hit),
    };
  });
}

test("keeps the canvas and save status reachable around the narrow breakpoint", async ({
  page,
}) => {
  await openFreshPage(page);
  const pageTitle = page.getByLabel("Page title");
  await pageTitle.fill(LONG_TITLE);
  await pageTitle.press("Enter");
  await expect(page.locator(".page-list li.is-active")).toContainText(LONG_TITLE);

  for (const scale of ["100", "120"]) {
    await setTextScale(page, scale);
    for (const [width, height] of [
      [844, 390],
      [667, 375],
      [390, 844],
      [900, 800],
    ]) {
      await page.setViewportSize({ width, height });
      // Narrow layouts start on the canvas with navigation tucked into a closed overlay.
      await expect(page.locator(".topbar .navigation-toggle")).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(page.locator(".navigation-lists")).toBeHidden();
      await expect.poll(async () => (await layoutMetrics(page)).canvas.height).toBeGreaterThan(200);
      const narrow = await layoutMetrics(page);
      expect(narrow.workspace.left).toBeLessThanOrEqual(1);
      expect(narrow.documentOverflow).toBeLessThanOrEqual(1);

      await scrollWorkspaceToEnd(page);
      const scrolled = await layoutMetrics(page);
      expect(scrolled.canvas.top).toBeGreaterThanOrEqual(scrolled.saveStatus.bottom);
      expect(scrolled.canvas.bottom).toBeLessThanOrEqual(height);
      expect(scrolled.saveStatus.top).toBeGreaterThanOrEqual(0);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    }

    await page.setViewportSize({ width: 901, height: 800 });
    await expect(page.locator(".navigation-lists")).toBeVisible();
    const sideBySide = await layoutMetrics(page);
    expect(sideBySide.sidebar.right).toBeLessThanOrEqual(sideBySide.workspace.left + 1);
    expect(sideBySide.canvas.height).toBeGreaterThan(400);
  }
  await setTextScale(page, "100");
});

test.describe("narrow toolbar menus", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("stay attached to their triggers through scrolling, rotation and fullscreen", async ({
    page,
  }) => {
    await openFreshPage(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openNavigation(page);
    await page.getByRole("button", { name: "Switch to dark mode", exact: true }).tap();
    await expect(page.locator('.notebook-app[data-theme="dark"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".navigation-lists")).toBeHidden();

    const shapes = page.locator(".canvas-toolbar .canvas-shape-menu");
    const toolbar = page.locator(".canvas-toolbar");
    await shapes.locator("summary").scrollIntoViewIfNeeded();
    await shapes.locator("summary").tap();
    await expect(shapes.getByRole("button", { name: /Rectangle/u })).toBeVisible();
    await expect
      .poll(() => menuPlacement(page, ".canvas-toolbar .canvas-shape-menu"))
      .toMatchObject({ reachable: true, inViewport: true });
    expect((await menuPlacement(page, ".canvas-toolbar .canvas-shape-menu")).gap).toBeCloseTo(6, 0);

    // Scrolling the toolbar moves the trigger; the menu follows instead of detaching.
    await toolbar.evaluate((element) => {
      element.scrollLeft = Math.max(0, element.scrollLeft - 60);
    });
    await expect
      .poll(async () =>
        Math.abs(
          (await menuPlacement(page, ".canvas-toolbar .canvas-shape-menu")).horizontalOffset,
        ),
      )
      .toBeLessThan(1);

    // After rotation the stacked layout scrolls the trigger into view and the menu follows it.
    await page.setViewportSize({ width: 844, height: 390 });
    await shapes.locator("summary").scrollIntoViewIfNeeded();
    await expect
      .poll(() => menuPlacement(page, ".canvas-toolbar .canvas-shape-menu"))
      .toMatchObject({ reachable: true });
    expect((await menuPlacement(page, ".canvas-toolbar .canvas-shape-menu")).gap).toBeCloseTo(6, 0);
    await shapes.getByRole("button", { name: /Rectangle/u }).tap();
    await expect(shapes).not.toHaveAttribute("open");

    // Keyboard focus reveals controls that start outside the scrolled toolbar.
    await toolbar.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    const selectTool = page.getByRole("button", { name: "Select", exact: true });
    await selectTool.focus();
    await expect(selectTool).toBeFocused();
    const focusVisible = await selectTool.evaluate((button) => {
      const strip = button.closest(".canvas-toolbar")?.getBoundingClientRect();
      const control = button.getBoundingClientRect();
      return (
        strip !== undefined && control.left >= strip.left - 1 && control.right <= strip.right + 1
      );
    });
    expect(focusVisible).toBe(true);

    await page.getByRole("button", { name: "Enter fullscreen", exact: true }).tap();
    await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toBeVisible();
    const fullscreenShapes = page.locator(".canvas-toolbar.is-fullscreen .canvas-shape-menu");
    await fullscreenShapes.locator("summary").scrollIntoViewIfNeeded();
    await fullscreenShapes.locator("summary").tap();
    await expect
      .poll(() => menuPlacement(page, ".canvas-toolbar.is-fullscreen .canvas-shape-menu"))
      .toMatchObject({ reachable: true });
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
    await page.getByRole("button", { name: "Exit fullscreen", exact: true }).tap();
    await expect(page.locator(".notebook-app.is-canvas-fullscreen")).toHaveCount(0);
  });
});
