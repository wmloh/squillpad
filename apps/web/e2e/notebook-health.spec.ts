import { NOTEBOOK_HEALTH_ELEMENT_KINDS } from "@squillpad/core-model";
import { expect, expectSaved, gotoStarterPage, test } from "./support";

test.use({ viewport: { width: 2560, height: 1440 } });

test("reports a broken link, jumps to it and clears the runtime cache after confirming", async ({
  page,
}) => {
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 260, bounds.y + 180);
  await page.keyboard.insertText("See [[No such page]]");
  await page.keyboard.press("Escape");
  await expectSaved(page, ({ markdown }) =>
    Object.values(markdown).some((source) => source.includes("[[No such page]]")),
  );

  const summary = page.locator(".notebook-health__summary");
  const panel = page.locator(".notebook-health__panel");
  await summary.click();
  await expect(panel).toBeVisible();
  await expect(summary).toHaveAttribute("aria-label", "Notebook health: 1 issue");
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Pages: sorted by size with an expandable element breakdown.
  await page.getByRole("tab", { name: "Overview" }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Pages" })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Pages" })).toHaveAttribute("aria-selected", "true");
  const expand = panel.locator("button.notebook-health__expand").first();
  await expand.click();
  await expect(expand).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator(".notebook-health__breakdown")).toHaveCount(
    NOTEBOOK_HEALTH_ELEMENT_KINDS.length,
  );
  await expect(panel.locator(".notebook-health__breakdown", { hasText: "Markdown" })).toContainText(
    "1",
  );

  // Issues: the broken link opens its page and closes the panel.
  await page.getByRole("tab", { name: /Issues/ }).click();
  await expect(panel.locator(".notebook-health__issue")).toContainText("[[No such page]]");
  await panel.getByRole("button", { name: "Show", exact: true }).click();
  await expect(panel).toBeHidden();

  // A host repair asks first, then reports what it removed.
  await summary.click();
  await page.getByRole("tab", { name: "Overview" }).click();
  await panel.getByRole("button", { name: "Clear runtime cache", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Clear the runtime cache?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Clear cache", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole("status")).toContainText("Cleared");
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
});

test("updates the Health chip from host events without polling or measuring the full report", async ({
  page,
}) => {
  const healthReads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path.startsWith("/api/notebook-health")) {
      healthReads.push(path);
    }
  });
  await gotoStarterPage(page);
  await expect(page.getByText("Synced", { exact: true })).toBeVisible();
  const before = (await (await page.request.get("/api/notebook-health/summary")).json()) as {
    readonly issueCount: number;
  };
  const summary = page.locator(".notebook-health__summary");
  await expect.poll(() => healthReads).toContain("/api/notebook-health/summary");

  const canvas = page.getByLabel("Infinite page canvas");
  const bounds = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 520, bounds.y + 360);
  await page.keyboard.insertText("See [[Event driven nowhere]]");
  await page.keyboard.press("Escape");
  await expectSaved(page, ({ markdown }) =>
    Object.values(markdown).some((source) => source.includes("[[Event driven nowhere]]")),
  );
  const count = before.issueCount + 1;
  await expect(summary).toHaveAttribute(
    "aria-label",
    `Notebook health: ${count} issue${count === 1 ? "" : "s"}`,
  );
  expect(healthReads).not.toContain("/api/notebook-health");

  // A settled notebook makes no further health requests.
  await page.waitForTimeout(500);
  healthReads.length = 0;
  await page.waitForTimeout(2_000);
  expect(healthReads).toEqual([]);
});
