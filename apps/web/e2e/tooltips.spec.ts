import { expect, gotoStarterPage, openToolbarMenu, test } from "./support";

test("shows concise save and sync status tooltips in both themes", async ({ page }) => {
  await gotoStarterPage(page);
  const status = page.getByRole("group", { name: "Notebook status" });
  const save = status.getByRole("button", { name: "Save status: Saved" });
  const sync = status.getByText("Synced", { exact: true });
  const saveTooltip = page.locator("#save-status-tooltip");
  const syncTooltip = page.locator("#synchronization-status-tooltip");

  for (const theme of ["light", "dark"]) {
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await save.hover();
    await expect(saveTooltip).toBeVisible();
    await expect(saveTooltip).toHaveText(
      "All changes saved to disk. Saving is automatic while LAN sharing is on.",
    );
    await sync.hover();
    await expect(syncTooltip).toBeVisible();
    await expect(syncTooltip).toHaveText(
      "Connected to the notebook host. Page changes sync automatically.",
    );
    await expect(saveTooltip).toBeHidden();
    await page.locator(".navigation-footer .theme-toggle").click();
    await expect(syncTooltip).toBeHidden();
  }

  await sync.focus();
  await expect(syncTooltip).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(syncTooltip).toBeHidden();
});

test("shows the styled tooltip in place of native titles, with shortcuts", async ({ page }) => {
  await gotoStarterPage(page);
  const tooltip = page.locator(".app-tooltip");
  const pageActions = page.getByLabel("Page actions", { exact: true });
  const title = "Import and export Markdown and images, or save the page as a template";

  await pageActions.hover();
  // The browser's own tooltip has nothing to show while the styled one stands in.
  await expect(pageActions).not.toHaveAttribute("title");
  await expect(tooltip).toHaveAttribute("data-state", "open");
  await expect(tooltip).toHaveText(title);
  // It sits in the top layer, so dialogs and fullscreen canvases cannot cover it.
  expect(await tooltip.evaluate((element) => element.matches(":popover-open"))).toBe(true);
  await expect(tooltip.locator(".app-tooltip__shortcut")).toBeHidden();

  await page.mouse.move(5, 1000);
  await expect(tooltip).toHaveAttribute("data-state", "hidden");
  await expect(pageActions).toHaveAttribute("title", title);

  const copy = (await openToolbarMenu(page, "Edit")).getByRole("button", {
    name: "Copy selected objects",
  });
  await copy.hover();
  await expect(tooltip).toHaveAttribute("data-state", "open");
  await expect(tooltip.locator("span")).toHaveText("Copy selected objects");
  await expect(tooltip.locator(".app-tooltip__shortcut")).toHaveText("Ctrl/Cmd+C");
  const box = await tooltip.boundingBox();
  const anchor = await copy.boundingBox();
  expect(box !== null && anchor !== null && box.y >= anchor.y + anchor.height).toBe(true);
  await page.screenshot({ path: test.info().outputPath("light.png") });

  await page.mouse.move(5, 1000);
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await pageActions.hover();
  await expect(tooltip).toHaveAttribute("data-state", "open");
  await page.screenshot({ path: test.info().outputPath("dark.png") });
});
