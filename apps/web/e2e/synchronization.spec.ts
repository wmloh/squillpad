import {
  drag,
  expect,
  expectSaved,
  openFreshClient,
  openNewPage,
  reopenHost,
  test,
} from "./support";

test("two browser clients converge text, ink, and offline canvas edits", async ({ browser }) => {
  const leftContext = await browser.newContext();
  const rightContext = await browser.newContext();
  const left = await leftContext.newPage();
  const right = await rightContext.newPage();
  try {
    await Promise.all([left.goto("/"), right.goto("/")]);
    await Promise.all([
      expect(left.getByText("Synchronized", { exact: true })).toBeVisible(),
      expect(right.getByText("Synchronized", { exact: true })).toBeVisible(),
    ]);
    await openNewPage(left);
    await expect(left.getByText("Synchronized", { exact: true })).toBeVisible();
    await right.goto(left.url());
    await expect(right.getByText("Synchronized", { exact: true })).toBeVisible();
    const canvas = left.getByLabel("Infinite page canvas");
    const bounds = (await canvas.boundingBox())!;
    await left.getByRole("button", { name: "Text", exact: true }).click();
    await left.mouse.click(bounds.x + 180, bounds.y + 140);
    await left.keyboard.insertText("# Real-time source");
    await left.keyboard.press("Escape");
    const remoteMarkdown = right.locator(".kind-markdown").filter({ hasText: "Real-time source" });
    await expect(remoteMarkdown).toBeVisible();

    await left.getByRole("button", { name: "Pen", exact: true }).click();
    await drag(left, bounds.x + 190, bounds.y + 180, 100, 20);
    await expect(right.locator(".kind-ink")).toHaveCount(1);

    await rightContext.setOffline(true);
    await expect(right.getByText("Offline — editing locally", { exact: true })).toBeVisible();
    await remoteMarkdown.dblclick();
    await expect(right.locator(".markdown-editor-popover .cm-content")).toBeVisible();
    await right.keyboard.press("Control+a");
    await right.keyboard.insertText("# Offline source");
    await right.keyboard.press("Escape");
    await expect(
      left.locator(".kind-markdown").filter({ hasText: "Real-time source" }),
    ).toBeVisible();

    await rightContext.setOffline(false);
    await expect(right.getByText("Synchronized", { exact: true })).toBeVisible();
    await expect(
      left.locator(".kind-markdown").filter({ hasText: "Offline source" }),
    ).toBeVisible();

    await expectSaved(left, ({ markdown }) =>
      Object.values(markdown).some((source) => source.includes("Offline source")),
    );
    await reopenHost(left.request);
    await Promise.all([
      expect(left.getByText("Synchronized", { exact: true })).toBeVisible(),
      expect(right.getByText("Synchronized", { exact: true })).toBeVisible(),
    ]);
    await expect(left.locator(".kind-ink")).toHaveCount(1);
    await expect(
      right.locator(".kind-markdown").filter({ hasText: "Offline source" }),
    ).toBeVisible();

    // A client without cached pages reads only what the reopened host restored.
    const { context: freshContext, page: fresh } = await openFreshClient(browser, left.url());
    try {
      await expect(fresh.locator(".kind-ink")).toHaveCount(1);
      await expect(
        fresh.locator(".kind-markdown").filter({ hasText: "Offline source" }),
      ).toBeVisible();
    } finally {
      await freshContext.close();
    }
  } finally {
    await leftContext.close();
    await rightContext.close();
  }
});
