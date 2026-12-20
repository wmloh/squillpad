import {
  chooseMoreTool,
  drag,
  expect,
  openNewPage,
  openToolbarMenu,
  pageElements,
  settleFrames,
  test,
  type Locator,
  type Page,
} from "./support";

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (bounds === null) throw new Error("Layout geometry is unavailable");
  return bounds;
}

/** Whether every visible toolbar control lies inside the toolbar without horizontal scrolling. */
function toolbarFits(page: Page) {
  return page.locator(".canvas-toolbar").evaluate((toolbar) => {
    const bounds = toolbar.getBoundingClientRect();
    const clipped = [...toolbar.querySelectorAll<HTMLElement>("button, summary, input, select")]
      .filter((control) => control.getClientRects().length > 0)
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.left < bounds.left - 1 || rect.right > bounds.right + 1;
      })
      .map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim());
    return {
      clipped,
      scrolls: toolbar.scrollWidth > toolbar.clientWidth + 1,
      density: toolbar.dataset.density,
    };
  });
}

test("keeps the workspace beside docked navigation as it resizes and collapses at QHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const layout = page.locator(".notebook-layout");
  const sidebar = page.locator(".navigation-sidebar");
  const workspace = page.locator(".page-workspace");
  const toggle = page.locator(".navigation-footer .navigation-toggle");
  await expect(layout).not.toHaveClass(/\bis-navigation-overlay\b/u);

  await page.getByRole("button", { name: "Pen", exact: true }).click();
  const start = await box(canvas);
  await drag(page, start.x + 300, start.y + 300, 200, 0);
  await expect(pageElements(page)).toHaveCount(1);
  // The ink keeps its place relative to the canvas edge whatever the sidebar does.
  const inkOffset = async () => (await box(pageElements(page).first())).x - (await box(canvas)).x;
  const offset = await inkOffset();

  const handle = page.getByRole("separator", { name: "Resize navigation sidebar" });
  for (const key of ["End", "Home"] as const) {
    await handle.focus();
    await handle.press(key);
    await expect
      .poll(async () => (await box(sidebar)).width)
      .toBeCloseTo(key === "End" ? 440 : 208, 0);
    const side = await box(sidebar);
    await expect
      .poll(async () => (await box(workspace)).x)
      .toBeGreaterThanOrEqual(side.x + side.width - 1);
    const area = await box(canvas);
    expect(area.x + area.width).toBeLessThanOrEqual(2560);
    expect(await inkOffset()).toBeCloseTo(offset, 0);
  }

  // Choosing a page leaves docked navigation open, unlike the narrow overlay.
  const rows = page.locator(".page-list > li > .page-select");
  const inkedRow = (await rows.count()) - 1;
  await openNewPage(page);
  await rows.nth(inkedRow).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(pageElements(page)).toHaveCount(1);

  // The reopened page settles its camera after the switch, so compare settled offsets only.
  let previousOffset: number | undefined;
  await expect
    .poll(async () => {
      const current = await inkOffset();
      const settled = previousOffset !== undefined && Math.abs(current - previousOffset) < 0.5;
      previousOffset = current;
      return settled;
    })
    .toBe(true);
  const docked = await box(canvas);
  const reopenedOffset = await inkOffset();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await box(canvas)).width).toBeGreaterThan(docked.width + 180);
  await expect.poll(inkOffset).toBeCloseTo(reopenedOffset, 0);

  // Collapsed, the floating footer holds only the toggle, in the bottom-left corner.
  await expect(page.locator(".section-settings > summary")).toBeHidden();
  const floating = await box(toggle);
  expect(floating.x).toBeLessThan(40);
  expect(floating.y + floating.height).toBeGreaterThan(1440 - 40);
  await toggle.click();
  await expect.poll(async () => (await box(sidebar)).width).toBeCloseTo(208, 0);
});

test("fits whole toolbar groups in the tightest FHD layout and its overflow menus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNewPage(page);
  const handle = page.getByRole("separator", { name: "Resize navigation sidebar" });
  await handle.focus();
  await handle.press("End");
  await page.getByRole("button", { name: "Pen", exact: true }).click();
  await expect(page.getByRole("group", { name: "Ink style" })).toBeVisible();

  for (const fullscreen of [false, true]) {
    if (fullscreen) {
      await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
      await expect(page.locator(".notebook-app")).toHaveAttribute("data-fullscreen-phase", "open");
    }
    await expect.poll(() => toolbarFits(page)).toMatchObject({ clipped: [], scrolls: false });
    const toolbar = await box(page.locator(".canvas-toolbar"));
    expect((await box(page.locator(".canvas-viewport"))).y).toBeGreaterThanOrEqual(
      toolbar.y + toolbar.height - 1,
    );

    // A tool chosen from overflow stays evident, and both menus open inside the viewport.
    await chooseMoreTool(page, "Laser");
    await expect(page.locator(".canvas-more-tools-menu > summary")).toHaveAttribute(
      "aria-label",
      "More tools: Laser",
    );
    for (const name of ["More tools", "Edit"] as const) {
      const menu = await openToolbarMenu(page, name);
      const panel = await box(menu.locator("[data-animated-menu]"));
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.y).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(1920);
      expect(panel.y + panel.height).toBeLessThanOrEqual(1080);
      await page.keyboard.press("Escape");
      await expect(menu).not.toHaveAttribute("open", "");
    }
    await page.getByRole("button", { name: "Pen", exact: true }).click();
  }
  await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-fullscreen-phase", "closed");
});

test("closes notebook menus with Escape and returns focus to their triggers at UWQHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await openNewPage(page);

  for (const selector of [".lan-sharing", ".section-settings", ".canvas-export-menu"]) {
    const menu = page.locator(`details${selector}`);
    const summary = menu.locator("> summary");
    await summary.click();
    await expect(menu).toHaveAttribute("data-menu-phase", "open");
    // Escape from a control inside the panel, not only from the trigger.
    const inner = menu.locator("[data-animated-menu] :is(button, input, select):visible").first();
    if ((await inner.count()) > 0) await inner.focus();
    await page.keyboard.press("Escape");
    await expect(menu).not.toHaveAttribute("open", "");
    await expect(summary).toBeFocused();
  }

  const stopTrigger = page.getByRole("button", { name: "Stop hosting", exact: true });
  await stopTrigger.click();
  const stopDialog = page.getByRole("alertdialog", { name: "Stop hosting?" });
  await expect(stopDialog).toHaveAttribute("data-confirmation-phase", "open");
  await page.keyboard.press("Escape");
  await expect(stopDialog).toBeHidden();
  await expect(stopTrigger).toBeFocused();

  // In fullscreen, Escape closes an open toolbar menu first and only then leaves fullscreen.
  const app = page.locator(".notebook-app");
  await page.getByRole("button", { name: "Enter fullscreen", exact: true }).click();
  await expect(app).toHaveAttribute("data-fullscreen-phase", "open");
  const edit = await openToolbarMenu(page, "Edit");
  await page.keyboard.press("Escape");
  await expect(edit).not.toHaveAttribute("open", "");
  await settleFrames(page);
  await expect(app).toHaveAttribute("data-fullscreen-phase", "open");

  // Fullscreen, then a Markdown editor, then its table editor: Escape closes the newest first,
  // even with focus moved back to the canvas, and a confirmation is its own step.
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 400, bounds.y + 300);
  const editor = page.locator(".markdown-editor-popover");
  await expect(editor.locator(".cm-content")).toBeFocused();
  await page.keyboard.type("Notes\n/table");
  await expect(editor.locator(".cm-tooltip-autocomplete li[aria-selected]")).toContainText("Table");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  const table = page.getByRole("dialog", { name: "New table" });
  await expect(table).toBeVisible();
  await table.locator('[data-row="0"][data-column="0"]').click();
  await page.keyboard.type("Item\n");
  await canvas.focus();
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "Discard this table?" });
  await expect(discard).toHaveAttribute("data-confirmation-phase", "open");
  await page.keyboard.press("Escape");
  await expect(discard).toBeHidden();
  await expect(table).toBeVisible();
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Discard" }).click();
  await expect(table).toHaveCount(0);
  await expect(editor).toHaveClass(/is-open/);
  await expect(app).toHaveAttribute("data-fullscreen-phase", "open");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await expect(app).toHaveAttribute("data-fullscreen-phase", "open");
  await page.keyboard.press("Escape");
  await expect(app).toHaveAttribute("data-fullscreen-phase", "closed");
});

test("settles navigation, Settings and the Markdown editor at once with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  const sidebar = page.locator(".navigation-sidebar");
  const toggle = page.locator(".navigation-footer .navigation-toggle");

  await toggle.click();
  await settleFrames(page);
  expect((await sidebar.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
  await toggle.click();
  await settleFrames(page);
  expect((await box(sidebar)).width).toBeCloseTo(264, 0);

  const settings = page.locator(".section-settings");
  await settings.locator("> summary").click();
  await expect(settings).toHaveAttribute("data-menu-phase", "open");
  await expect(page.locator(".section-settings__menu")).toHaveCSS("opacity", "1");
  await page.getByLabel("Arrow key panning speed").focus();
  await page.keyboard.press("Escape");
  await expect(settings).not.toHaveAttribute("open", "");
  await expect(settings.locator("> summary")).toBeFocused();

  const bounds = await box(canvas);
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 200, bounds.y + 160);
  const editor = page.locator(".markdown-editor-popover.is-open");
  await expect(editor).toBeVisible();
  await expect(editor).toHaveCSS("opacity", "1");
  await page.keyboard.insertText("Reduced motion note");
  await page.getByRole("button", { name: "Close Markdown editor", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".canvas-element.kind-markdown")).toContainText("Reduced motion note");
});

test.describe("without a saved theme", () => {
  test.use({ lightThemeSeed: false });

  test("starts dark and keeps inline labels the size of their controls at QHD", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const canvas = await openNewPage(page);
    await expect(page.locator(".notebook-app")).toHaveAttribute("data-theme", "dark");
    await expect(
      page.getByRole("button", { name: "Switch to light mode", exact: true }),
    ).toBeVisible();

    const bounds = await canvas.boundingBox();
    if (bounds === null) throw new Error("Canvas bounds are unavailable");
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await page.mouse.click(bounds.x + 200, bounds.y + 160);
    const styleSelect = page.locator(".markdown-editor-style-select");
    const styleChoice = styleSelect.getByRole("combobox", { name: "Markdown color style" });
    await expect(styleChoice).toBeVisible();
    for (const part of [styleSelect.locator("> span"), styleChoice]) {
      await expect(part).toHaveCSS("font-size", "14px");
    }
  });
});
