import { gotoStarterPage, expect, HOST, openNavigation, test } from "./support";

test("configures the host-only client limit from the Sharing panel", async ({ page }) => {
  await gotoStarterPage(page);
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();

  const sharingSummary = page.locator(".lan-sharing > summary");
  await expect(sharingSummary).toBeVisible();
  await sharingSummary.click();

  const limitInput = page.getByLabel("Maximum connections (including host)");
  await expect(limitInput).toHaveValue("5");
  await expect(limitInput).toHaveAttribute("min", "1");
  await expect(limitInput).toHaveAttribute("max", "20");
  const capacity = page.locator(".lan-sharing__capacity");
  await expect(capacity).toHaveText(/1 of 5 connections in use, including this host\./);
  await expect(capacity).toHaveAttribute("title", /including this host/);

  await limitInput.fill("6");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(limitInput).toHaveValue("6");
  await expect(capacity).toHaveText(/\d+ of 6 connections in use, including this host\./);

  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(page.locator('.notebook-app[data-theme="dark"]')).toBeVisible();
  await sharingSummary.click();
  await expect(limitInput).toBeVisible();
  await expect(page.locator(".lan-sharing__content")).toBeVisible();

  await limitInput.fill("5");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(limitInput).toHaveValue("5");
});

test("applies the LAN hosting setting when the notebook host reopens", async ({ page }) => {
  const settings = page.locator(".section-settings");
  const settingsTrigger = settings.locator("summary").first();
  const sharing = page.locator(".lan-sharing > summary");
  const hosting = page.getByRole("checkbox", { name: "Allow LAN hosting" });
  const liveSharing = page.getByRole("checkbox", { name: "LAN sharing", exact: true });

  await gotoStarterPage(page);
  await expect(sharing).toHaveAccessibleName("LAN sharing on");
  await settingsTrigger.click();
  await expect(settings).toHaveAttribute("data-menu-phase", "open");
  await expect(hosting).toBeChecked();
  await expect(hosting).toHaveAccessibleDescription("Applies after restarting the notebook host.");
  await hosting.press("Space");
  await expect(hosting).not.toBeChecked();
  await expect(sharing).toHaveAccessibleName("LAN sharing on");

  await sharing.click();
  await expect(liveSharing).toBeChecked();
  await liveSharing.press("Space");
  await expect(sharing).toHaveAccessibleName("LAN sharing off");
  await liveSharing.press("Space");
  await expect(sharing).toHaveAccessibleName("LAN sharing on");

  expect(await page.request.post(`${HOST}/e2e/reopen`)).toBeOK();
  await page.reload();
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();
  await expect(sharing).toBeHidden();
  await page.setViewportSize({ width: 3440, height: 1440 });
  await openNavigation(page);
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await settingsTrigger.press("Enter");
  await expect(settings).toHaveAttribute("data-menu-phase", "open");
  await expect(hosting).toBeEnabled();
  await expect(hosting).not.toBeChecked();
  await hosting.press("Space");
  await expect(hosting).toBeChecked();
  await expect(sharing).toBeHidden();
  await page.getByRole("textbox", { name: "Project title" }).click();
  await expect(hosting).toBeHidden();

  expect(await page.request.post(`${HOST}/e2e/reopen`)).toBeOK();
  await page.reload();
  await expect(sharing).toHaveAccessibleName("LAN sharing on");
});
