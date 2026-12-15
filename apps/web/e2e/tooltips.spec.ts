import { expect, gotoStarterPage, openToolbarMenu, test } from "./support";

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
