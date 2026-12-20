import { expect, openNavigation, test, type Page } from "./support";

interface HierarchyShape {
  readonly sections: readonly {
    readonly manifest: { readonly id: string; readonly title: string };
    readonly pages: readonly { readonly id: string; readonly title: string }[];
  }[];
}

async function command(page: Page, data: Record<string, unknown>): Promise<HierarchyShape> {
  const response = await page.request.post("/api/hierarchy/commands", { data });
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape;
}

async function trashIds(page: Page): Promise<readonly string[]> {
  const response = await page.request.get("/api/hierarchy/trash");
  expect(response).toBeOK();
  return ((await response.json()) as { items: { id: string }[] }).items.map((item) => item.id);
}

function pageTitles(page: Page) {
  return page.locator(".page-list > li[data-reorder-id] .navigation-item-title");
}

function sectionTitles(page: Page) {
  return page.locator(".section-list > li[data-reorder-id] .navigation-item-title");
}

async function deleteFromMenu(page: Page, kind: "page" | "section", title: string) {
  const list = kind === "page" ? ".page-list" : ".section-list";
  const row = page.locator(`${list} > li[data-reorder-id]`, {
    has: page.locator(".navigation-item-title", { hasText: new RegExp(`^${title}$`, "u") }),
  });
  await row.locator(".hierarchy-context-trigger").click();
  const label = kind === "page" ? "Delete page" : "Delete section";
  await page.getByRole("menuitem", { name: label, exact: true }).click();
  const confirmation = page.locator("dialog.confirmation-dialog");
  await expect(confirmation).toContainText("to the recycle bin");
  await expect(confirmation).not.toContainText("cannot be undone");
  await confirmation.getByRole("button", { name: label, exact: true }).click();
  await expect(confirmation).toBeHidden();
}

/** Opens the footer bin and waits for its menu to finish opening from the trigger. */
async function openBin(page: Page) {
  const bin = page.locator("details.recycle-bin");
  await bin.locator("summary").click();
  await expect(bin).toHaveAttribute("open", "");
  await expect(bin).toHaveAttribute("data-menu-phase", "open");
  const menu = bin.getByRole("group", { name: "Recycle bin" });
  await expect(menu).toBeVisible();
  await expect(menu).not.toContainText("Loading…");
  return { bin, menu };
}

test("moves a deleted page to the bin and restores it in place at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNavigation(page);
  const initial = await command(page, {
    action: "rename-page",
    ...starter(await tree(page)),
    title: "First",
  });
  const sectionId = initial.sections[0]!.manifest.id;
  await command(page, { action: "create-page", sectionId, title: "Second" });
  await command(page, { action: "create-page", sectionId, title: "Third" });
  await expect(pageTitles(page)).toHaveText(["First", "Second", "Third"]);

  await deleteFromMenu(page, "page", "Second");
  await expect(pageTitles(page)).toHaveText(["First", "Third"]);

  const { bin, menu } = await openBin(page);
  const item = menu.getByRole("listitem").filter({ hasText: "Second" });
  await expect(item).toContainText(/Page from .* deleted/u);
  await expect(menu.getByRole("button", { name: "Delete Second forever" })).toBeVisible();
  await page.screenshot({ path: "test-results/recycle-bin-light.png" });

  // Escape closes the bin and returns focus to its trigger; a click outside also dismisses it.
  await page.keyboard.press("Escape");
  await expect(bin).not.toHaveAttribute("open", "");
  await openBin(page);
  await page.locator(".page-heading").click();
  await expect(bin).not.toHaveAttribute("open", "");

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await openBin(page);
  await page.screenshot({ path: "test-results/recycle-bin-dark.png" });
  await menu.getByRole("button", { name: "Restore Second" }).click();
  await expect(pageTitles(page)).toHaveText(["First", "Second", "Third"]);
  await expect(page.locator(".page-list > li.is-active .navigation-item-title")).toHaveText(
    "Second",
  );
  await expect(bin).not.toHaveAttribute("open", "");
  const reopened = await openBin(page);
  await expect(reopened.menu).toContainText("The recycle bin is empty.");
  expect(await trashIds(page)).toEqual([]);
});

test("restores a deleted section and empties the bin on the host at UWQHD", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await openNavigation(page);
  const created = await command(page, { action: "create-section", title: "Projects" });
  const projects = created.sections.at(-1)!.manifest.id;
  await command(page, { action: "create-page", sectionId: projects, title: "Roadmap" });
  const starterSection = created.sections[0]!.manifest.title;
  await expect(sectionTitles(page)).toHaveText([starterSection, "Projects"]);

  await deleteFromMenu(page, "section", "Projects");
  await expect(sectionTitles(page)).toHaveText([starterSection]);
  const extra = await command(page, {
    action: "create-page",
    sectionId: created.sections[0]!.manifest.id,
    title: "Scratch",
  });
  await command(page, {
    action: "delete-page",
    sectionId: created.sections[0]!.manifest.id,
    pageId: extra.sections[0]!.pages.at(-1)!.id,
    confirmed: true,
  });

  const { menu } = await openBin(page);
  await expect(menu.getByRole("listitem")).toHaveCount(2);
  await expect(menu.getByRole("listitem").first()).toContainText("Scratch");
  await expect(menu.getByRole("listitem").filter({ hasText: "Projects" })).toContainText(
    "Section, 1 page",
  );

  // Deleting forever asks first; cancelling keeps the item.
  await menu.getByRole("button", { name: "Delete Scratch forever" }).click();
  const confirmation = page.locator("dialog.confirmation-dialog");
  await expect(confirmation).toContainText("cannot be undone");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toBeHidden();
  const reopened = await openBin(page);
  await reopened.menu.getByRole("button", { name: "Delete Scratch forever" }).click();
  await confirmation.getByRole("button", { name: "Delete forever", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(await trashIds(page)).toEqual([projects]);

  await openBin(page);
  await reopened.menu.getByRole("button", { name: "Restore Projects" }).click();
  await expect(sectionTitles(page)).toHaveText([starterSection, "Projects"]);
  await expect(pageTitles(page)).toHaveText(["Roadmap"]);

  await deleteFromMenu(page, "section", "Projects");
  await openBin(page);
  await reopened.menu.getByRole("button", { name: "Empty recycle bin" }).click();
  await expect(confirmation).toContainText("Permanently delete the item");
  await confirmation.getByRole("button", { name: "Empty bin", exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(await trashIds(page)).toEqual([]);
  await openBin(page);
  await expect(reopened.menu).toContainText("The recycle bin is empty.");
  await expect(reopened.menu.getByRole("button", { name: "Empty recycle bin" })).toBeDisabled();
});

test("offers restore but not permanent deletion to LAN clients at FHD", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.route("**/api/hierarchy/trash", async (route) => {
    const response = await route.fetch();
    const listing = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...listing, canPurge: false } });
  });
  await page.goto("/");
  await openNavigation(page);
  await command(page, { action: "delete-page", ...starter(await tree(page)), confirmed: true });

  const { menu } = await openBin(page);
  await expect(menu).toContainText("Only the host can delete them forever.");
  await expect(menu.getByRole("button", { name: /^Restore / })).toBeEnabled();
  await expect(menu.getByRole("button", { name: /forever$/u })).toHaveCount(0);
  await expect(menu.getByRole("button", { name: "Empty recycle bin" })).toHaveCount(0);

  // Hiding the panel closes the bin and leaves only the Show panel button; the bin reopens
  // inside the viewport once the panel is back.
  await page.getByRole("button", { name: "Hide sections and pages" }).click();
  await expect(page.locator(".navigation-footer .recycle-bin > summary")).toBeHidden();
  await expect(page.locator(".navigation-footer .recycle-bin")).not.toHaveAttribute("open", "");
  await page.getByRole("button", { name: "Show sections and pages" }).click();
  const reopened = await openBin(page);
  const bounds = await reopened.menu.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(1080);
  await page.screenshot({ path: "test-results/recycle-bin-collapsed.png" });
});

async function tree(page: Page): Promise<HierarchyShape> {
  const response = await page.request.get("/api/hierarchy");
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape;
}

function starter(hierarchy: HierarchyShape) {
  const section = hierarchy.sections[0]!;
  return { sectionId: section.manifest.id, pageId: section.pages[0]!.id };
}
