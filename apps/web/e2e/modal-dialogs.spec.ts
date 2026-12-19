import { gotoStarterPage, expect, openNewPage, test, type Locator, type Page } from "./support";

const pageItems = (page: Page) => page.locator(".page-list > li[data-reorder-id]");

/** Tabs both ways and asserts focus never leaves the dialog for the inert page behind it. */
async function expectTabContainment(page: Page, dialog: Locator, presses = 8) {
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let index = 0; index < presses; index += 1) {
      await page.keyboard.press(key);
      const contained = await dialog.evaluate((element) => {
        const active = document.activeElement;
        return active === null || active === document.body || element.contains(active);
      });
      expect(contained, `${key} ${index + 1} kept focus in the dialog`).toBe(true);
    }
  }
}

const isModal = (dialog: Locator) =>
  dialog.evaluate((element) => element.matches(":modal") && element.matches(":focus-within"));

test("keeps destructive confirmation modal and returns focus to a surviving control", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  await openNewPage(page);
  const target = pageItems(page).last();
  const targetId = await target.getAttribute("data-reorder-id");
  const canvas = page.locator(".page-workspace .spatial-canvas");
  const menu = page.getByRole("menu", { name: /page actions$/u });
  const confirmation = page.locator("dialog.confirmation-dialog");

  await target.locator(".page-select").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Delete page", exact: true }).click();
  await expect(confirmation).toHaveAttribute("data-confirmation-phase", "open");
  expect(await isModal(confirmation)).toBe(true);
  // The context menu that opened it is gone, and the safe choice holds focus.
  await expect(menu).toHaveCount(0);
  await expect(confirmation.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await expectTabContainment(page, confirmation);

  // Canvas shortcuts behind the modal stay idle, and Escape closes only the dialog.
  const toolBefore = await canvas.getAttribute("class");
  await page.keyboard.press("p");
  expect(await canvas.getAttribute("class")).toBe(toolBefore);
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(page.locator(`li[data-reorder-id="${targetId}"]`)).toHaveCount(1);
  await expect(
    page.locator(`li[data-reorder-id="${targetId}"] .hierarchy-context-trigger`),
  ).toBeFocused();

  // Repeated opening keeps a single modal, and a backdrop press cancels like Escape.
  for (let round = 0; round < 2; round += 1) {
    await target.locator(".page-select").click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Delete page", exact: true }).click();
    await expect(confirmation).toHaveCount(1);
    await expect(confirmation).toHaveAttribute("data-confirmation-phase", "open");
    await page.mouse.click(8, 8);
    await expect(confirmation).toHaveCount(0);
  }

  await target.locator(".page-select").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Delete page", exact: true }).click();
  await expect(confirmation).toHaveAttribute("data-confirmation-phase", "open");
  await confirmation.getByRole("button", { name: "Delete page", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(page.locator(`li[data-reorder-id="${targetId}"]`)).toHaveCount(0);
  // The deleted row cannot take focus back, so the active row does.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("li.is-active") !== null))
    .toBe(true);
});

test("layers snapshot history over synchronization with top-dialog keyboard handling", async ({
  page,
}) => {
  let releaseHistory: (() => void) | undefined;
  await page.route("**/api/repository-sync/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path.endsWith("/status")) {
      return json({
        available: true,
        configured: true,
        remoteUrl: "git@github.com:example/notebook.git",
        branch: "main",
      });
    }
    if (path.endsWith("/check")) {
      return json({ outcome: "up-to-date", message: "Up to date.", remoteUpdateAvailable: false });
    }
    if (path.endsWith("/history")) {
      // Hold the first history load so the dialog is busy while it is open.
      await new Promise<void>((resolve) => {
        releaseHistory = resolve;
      });
      return json({ commits: [] });
    }
    return json({ error: "Not available in this test" }, 503);
  });
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();

  const syncButton = page.getByRole("button", { name: "GitHub snapshots", exact: true });
  const main = page.locator("dialog.repository-sync-dialog:not(.repository-sync-history-dialog)");
  const history = page.locator("dialog.repository-sync-history-dialog");
  await syncButton.click();
  await expect(main).toHaveAttribute("data-dialog-phase", "open");
  expect(await isModal(main)).toBe(true);
  await expect(main.getByRole("button", { name: "Close GitHub snapshots" })).toBeFocused();
  await expectTabContainment(page, main, 12);

  const previous = main.getByRole("button", { name: "Snapshot history", exact: true });
  await previous.focus();
  await page.keyboard.press("Enter");
  await expect(history).toHaveAttribute("data-dialog-phase", "open");
  expect(await isModal(history)).toBe(true);
  await expectTabContainment(page, history, 4);

  // While history loads, Escape is ignored rather than closing either dialog.
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(1);
  await expect(main).toHaveCount(1);
  await expect.poll(() => releaseHistory !== undefined).toBe(true);
  releaseHistory?.();
  await expect(
    history.getByText("No snapshots yet. Sync with GitHub to record the first one."),
  ).toBeVisible();

  // Escape closes only the top dialog and focus returns to the control that opened it.
  // With no previous snapshots nothing more loads, so the dialog can be dismissed.
  await expect(history.getByRole("button", { name: "Close snapshot history" })).toBeEnabled();
  await history.focus();
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);
  await expect(main).toHaveCount(1);
  await expect(previous).toBeFocused();
  await expect(main.getByRole("button", { name: "Close GitHub snapshots" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(main).toHaveCount(0);
  await expect(syncButton).toBeFocused();
});

test("uses one centered button-only confirmation for publishing deletions and stopping hosting", async ({
  page,
}, info) => {
  const syncBodies: unknown[] = [];
  await page.route("**/api/repository-sync/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ json: body });
    if (path.endsWith("/status"))
      return json({
        available: true,
        configured: true,
        remoteUrl: "git@github.com:example/notebook.git",
        branch: "main",
      });
    if (path.endsWith("/check"))
      return json({ outcome: "up-to-date", message: "Up to date.", remoteUpdateAvailable: false });
    if (path.endsWith("/comparison")) return json({ configured: false });
    if (path.endsWith("/run")) {
      const body = route.request().postDataJSON();
      syncBodies.push(body);
      return json(
        body.confirmation === "PUBLISH DELETIONS"
          ? { outcome: "synced", message: "Published deletions." }
          : {
              outcome: "confirmation-required",
              message: "The local snapshot deletes content that currently exists on GitHub.",
              confirmation: { phrase: "PUBLISH DELETIONS", deletedPaths: ["pages/deleted.json"] },
            },
      );
    }
    return route.fulfill({ status: 503 });
  });
  await gotoStarterPage(page);
  await page.getByRole("button", { name: "GitHub snapshots", exact: true }).click();
  const main = page.getByRole("dialog", { name: "GitHub snapshots" });
  const sync = main.getByRole("button", { name: "Sync with GitHub", exact: true });
  const confirmation = page.getByRole("alertdialog", { name: "Publish deletions?" });
  await sync.click();
  await expect(confirmation).toHaveAttribute("data-confirmation-phase", "open");
  expect(await isModal(confirmation)).toBe(true);
  await expect(confirmation.getByRole("textbox")).toHaveCount(0);
  await expect(confirmation.getByText("pages/deleted.json")).toBeVisible();
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  const bounds = (await confirmation.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2)).toBeLessThan(2);
  expect(Math.abs(bounds.y + bounds.height / 2 - viewport.height / 2)).toBeLessThan(2);
  expect(bounds.width).toBeLessThan(520);
  await confirmation.screenshot({ path: info.outputPath("publish-deletions.png") });
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  expect(syncBodies).toEqual([{ note: "" }]);
  await expect(sync).toBeFocused();
  await sync.click();
  await confirmation.getByRole("button", { name: "Publish deletions" }).click();
  await expect(confirmation).toBeHidden();
  expect(syncBodies.at(-1)).toEqual({ note: "", confirmation: "PUBLISH DELETIONS" });
  await page.keyboard.press("Escape");
  await expect(main).toBeHidden();

  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  const power = page.getByRole("button", { name: "Stop hosting", exact: true });
  await power.click();
  const stop = page.getByRole("alertdialog", { name: "Stop hosting?" });
  await expect(stop).toHaveAttribute("data-confirmation-phase", "open");
  expect(await isModal(stop)).toBe(true);
  await expect(stop.getByRole("button", { name: "Sync with GitHub" })).toBeVisible();
  await stop.screenshot({ path: info.outputPath("stop-hosting.png") });
  await stop.getByRole("button", { name: "Cancel" }).click();
  await expect(stop).toBeHidden();
  await expect(power).toBeFocused();
});
