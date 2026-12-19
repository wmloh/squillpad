import { expect, expectSaved, gotoStarterPage, test, type Page } from "./support";

test.use({ viewport: { width: 3440, height: 1440 } });

function stage(page: Page, label: string) {
  return page.locator(".save-stages__stage").filter({ hasText: label });
}

/** Dispatches a cancelable unload prompt event and reports whether the app asked to stay. */
function leaveWarningActive(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
}

test("shows save stages through an offline edit, reconnect, disk write and snapshot", async ({
  context,
  page,
}) => {
  const committedAt = new Date().toISOString();
  // Stands in for the host's Git comparison, which the case flips once the edit is on disk.
  let snapshotState = "changed";
  await page.route("**/api/repository-sync/page-state", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ state: snapshotState, commit: "a".repeat(40), committedAt }),
    }),
  );
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();

  const summary = page.getByRole("group", { name: "Notebook status" }).locator("summary", {
    has: page.locator(".save-stages__caret"),
  });
  const panel = page.locator(".save-stages__panel");
  const saveChip = page.locator("button.save-status");
  await summary.click();
  await expect(panel).toBeVisible();
  await expect(stage(page, "In this browser")).toHaveAttribute("data-state", "reached");
  await expect(stage(page, "Received by host")).toHaveAttribute("data-state", "reached");
  await expect(stage(page, "Written to disk")).toHaveAttribute("data-state", "reached");
  await expect(stage(page, "In last snapshot")).toHaveAttribute("data-state", "pending");
  await expect(stage(page, "In last snapshot")).toContainText("Changed since the snapshot");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(summary).toBeFocused();

  // An offline edit stays in this browser: amber chip, leave warning, host stage waiting.
  await context.setOffline(true);
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 220, bounds.y + 160);
  await page.keyboard.insertText("# Offline stage edit");
  await page.keyboard.press("Escape");
  await expect(saveChip).toHaveClass(/has-browser-only-changes/);
  expect(await leaveWarningActive(page)).toBe(true);
  await summary.click();
  await expect(stage(page, "In this browser")).toHaveAttribute("data-state", "reached");
  await expect(stage(page, "Received by host")).toHaveAttribute("data-state", "pending");
  await expect(stage(page, "Received by host")).toContainText("Waiting for the host to reconnect");
  await expect(stage(page, "Written to disk")).toHaveAttribute("data-state", "pending");

  // Reconnecting delivers the edit, and its disk write makes the open popover compare again.
  snapshotState = "unchanged";
  await context.setOffline(false);
  await expect(stage(page, "Received by host")).toHaveAttribute("data-state", "reached");
  await expect(stage(page, "Written to disk")).toHaveAttribute("data-state", "reached", {
    timeout: 15_000,
  });
  await expect(stage(page, "In last snapshot")).toHaveAttribute("data-state", "reached");
  await expect(stage(page, "In last snapshot")).toContainText("Matches the snapshot");
  await expect(saveChip).not.toHaveClass(/has-browser-only-changes/);
  expect(await leaveWarningActive(page)).toBe(false);
  await expectSaved(page, ({ markdown }) =>
    Object.values(markdown).some((source) => source.includes("Offline stage edit")),
  );

  // Pointer interaction outside closes the popover.
  await page.locator(".topbar h1").click();
  await expect(panel).toBeHidden();
});
