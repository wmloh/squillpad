import { DEFAULT_PROFILE_SETTINGS, type ProfileSettings } from "@squillpad/core-model";
import { expect, openNavigation, settleFrames, test, type Page } from "./support";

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

async function tree(page: Page): Promise<HierarchyShape> {
  const response = await page.request.get("/api/hierarchy");
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape;
}

function pageRow(page: Page, title: string) {
  return page.locator(".page-list > li[data-reorder-id]", {
    has: page.locator(".navigation-item-title", { hasText: new RegExp(`^${title}$`, "u") }),
  });
}

function shortcutTitles(page: Page, group: "Favorites" | "Recent") {
  return page.getByRole("region", { name: group, exact: true }).locator(".page-shortcuts__title");
}

function shortcut(page: Page, group: "Favorites" | "Recent", title: string) {
  return page.getByRole("region", { name: group, exact: true }).locator(".page-shortcuts__item", {
    has: page.locator(".page-shortcuts__title", { hasText: new RegExp(`^${title}$`, "u") }),
  });
}

/** A starter section with "Alpha" and "Beta", and a "Projects" section holding "Roadmap". */
async function seed(page: Page) {
  const initial = await tree(page);
  const main = initial.sections[0];
  if (main === undefined || main.pages[0] === undefined) throw new Error("Missing starter page");
  await command(page, {
    action: "rename-page",
    sectionId: main.manifest.id,
    pageId: main.pages[0].id,
    title: "Alpha",
  });
  await command(page, { action: "create-page", sectionId: main.manifest.id, title: "Beta" });
  const created = await command(page, { action: "create-section", title: "Projects" });
  const projects = created.sections.find((section) => section.manifest.title === "Projects");
  if (projects === undefined) throw new Error("Missing Projects section");
  await command(page, { action: "create-page", sectionId: projects.manifest.id, title: "Roadmap" });
  return { mainId: main.manifest.id, projectsId: projects.manifest.id };
}

test("stars pages from the heading and menu and opens them from Favorites at FHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await seed(page);
  await page.reload();
  await openNavigation(page);
  const favorites = shortcutTitles(page, "Favorites");
  await expect(page.getByText("Star a page to keep it here.")).toBeVisible();

  // The heading star favorites the open page.
  await pageRow(page, "Alpha").locator(".page-select").click();
  const star = page.getByRole("button", { name: "Favorite page", exact: true });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await expect(favorites).toHaveText(["Alpha"]);

  // The page menu adds a page from another section and closes.
  await page.locator(".section-list .navigation-item-title", { hasText: "Projects" }).click();
  await pageRow(page, "Roadmap").locator(".hierarchy-context-trigger").click();
  await page.getByRole("menuitem", { name: "Add to favorites", exact: true }).click();
  await expect(page.locator(".hierarchy-context-menu")).toHaveCount(0);
  await expect(favorites).toHaveText(["Alpha", "Roadmap"]);
  await page.screenshot({ path: "test-results/page-shortcuts-light.png" });

  // Favorites persist in this browser and open pages across sections.
  await page.reload();
  await openNavigation(page);
  await expect(favorites).toHaveText(["Alpha", "Roadmap"]);
  await shortcut(page, "Favorites", "Alpha").click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Alpha");
  await expect(pageRow(page, "Alpha")).toHaveClass(/is-active/u);
  await expect(shortcut(page, "Favorites", "Alpha")).toHaveAttribute("aria-current", "page");

  // The menu removes a favorite and the heading follows.
  await pageRow(page, "Alpha").locator(".hierarchy-context-trigger").click();
  await page.getByRole("menuitem", { name: "Remove from favorites", exact: true }).click();
  await expect(favorites).toHaveText(["Roadmap"]);
  await expect(star).toHaveAttribute("aria-pressed", "false");

  // The area folds away and stays folded after a reload; keyboard focus reaches the toggle.
  const toggle = page.getByRole("button", { name: "Favorites & recent", exact: true });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(shortcut(page, "Favorites", "Roadmap")).toBeHidden();
  await page.reload();
  await openNavigation(page);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(shortcut(page, "Favorites", "Roadmap")).toBeVisible();
  await expect(page.locator(".page-shortcuts__body")).toHaveCSS("opacity", "1");

  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await shortcut(page, "Recent", "Alpha").hover();
  await settleFrames(page);
  await page.screenshot({ path: "test-results/page-shortcuts-dark.png" });
});

test("lists recent pages, keeps archived ones and drops deleted ones at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const { mainId } = await seed(page);
  await page.reload();
  await openNavigation(page);
  const recent = shortcutTitles(page, "Recent");

  await pageRow(page, "Beta").locator(".page-select").click();
  await page.getByRole("button", { name: "Favorite page", exact: true }).click();
  await pageRow(page, "Alpha").locator(".page-select").click();
  await page.locator(".section-list .navigation-item-title", { hasText: "Projects" }).click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Roadmap");
  await expect(recent).toHaveText(["Roadmap", "Alpha", "Beta"]);

  await shortcut(page, "Recent", "Beta").click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Beta");
  await expect(recent).toHaveText(["Beta", "Roadmap", "Alpha"]);

  // An archived page stays listed with a marker.
  const alphaId = (await tree(page)).sections[0]?.pages.find((item) => item.title === "Alpha")?.id;
  await command(page, {
    action: "set-archived",
    sectionId: mainId,
    pageId: alphaId,
    archived: true,
  });
  await page.reload();
  await openNavigation(page);
  await expect(recent).toHaveText(["Beta", "Roadmap", "Alpha"]);
  await expect(shortcut(page, "Recent", "Alpha")).toContainText("Archived");
  await shortcut(page, "Recent", "Alpha").click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Alpha");

  // Deleting a page moves it to the bin and drops it from both lists.
  await shortcut(page, "Recent", "Beta").click();
  await pageRow(page, "Beta").locator(".hierarchy-context-trigger").click();
  await page.getByRole("menuitem", { name: "Delete page", exact: true }).click();
  const confirmation = page.locator("dialog.confirmation-dialog");
  await confirmation.getByRole("button", { name: "Delete page", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(recent).not.toContainText(["Beta"]);
  await expect(page.getByText("Star a page to keep it here.")).toBeVisible();
});

test("keeps favorites in profile settings when the host offers them at UWQHD", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  let saved: ProfileSettings = { ...DEFAULT_PROFILE_SETTINGS };
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    const status = (await response.json()) as Record<string, unknown>;
    // The test host has no profiles, so present one signed-in profile with settings.
    await route.fulfill({
      response,
      status: 200,
      json: {
        ...status,
        authenticated: true,
        username: "reader",
        profileSettingsAvailable: true,
        profileSettings: saved,
      },
    });
  });
  await page.route("**/api/profile/settings", async (route) => {
    const body = route.request().postDataJSON() as { settings: ProfileSettings };
    saved = body.settings;
    await route.fulfill({ json: { settings: saved } });
  });
  await page.goto("/");
  await seed(page);
  await page.reload();
  await openNavigation(page);

  await pageRow(page, "Beta").locator(".page-select").click();
  await page.getByRole("button", { name: "Favorite page", exact: true }).click();
  const betaId = (await tree(page)).sections[0]?.pages.find((item) => item.title === "Beta")?.id;
  await expect.poll(() => saved.favoritePageIds).toEqual([betaId]);

  // A different browser with the same profile sees the favorite.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await openNavigation(page);
  await expect(shortcutTitles(page, "Favorites")).toHaveText(["Beta"]);
});
