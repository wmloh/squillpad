import {
  HOST_STOPPED_CLOSE_CODE,
  HOST_STOPPED_CLOSE_REASON,
  PROJECT_EVENTS_PATH,
} from "@squillpad/synchronization";

import { expect, openNavigation, test, type Page } from "./support";

interface HierarchyShape {
  readonly notebook: { readonly sectionIds: readonly string[] };
  readonly sections: readonly {
    readonly manifest: {
      readonly id: string;
      readonly title: string;
      readonly pageIds: readonly string[];
      readonly metadata: Record<string, unknown>;
    };
    readonly pages: readonly {
      readonly id: string;
      readonly title: string;
      readonly metadata: Record<string, unknown>;
    }[];
  }[];
}

async function hierarchy(page: Page): Promise<HierarchyShape> {
  const response = await page.request.get("/api/hierarchy");
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape;
}

async function command(page: Page, data: Record<string, unknown>): Promise<HierarchyShape> {
  const response = await page.request.post("/api/hierarchy/commands", { data });
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape;
}

function sectionRow(page: Page, title: string) {
  return page.locator(".section-list > li[data-reorder-id]", {
    has: page.locator(".navigation-item-title", { hasText: new RegExp(`^${title}$`, "u") }),
  });
}

function pageRow(page: Page, title: string) {
  return page.locator(".page-list > li[data-reorder-id]", {
    has: page.locator(".navigation-item-title", { hasText: new RegExp(`^${title}$`, "u") }),
  });
}

async function openMenu(page: Page, row: ReturnType<typeof pageRow>) {
  await row.locator(".hierarchy-context-trigger").click();
  const menu = page.locator(".hierarchy-context-menu");
  await expect(menu).toHaveAttribute("data-context-menu-phase", "open");
  return menu;
}

test("picks, types and clears section and page icons from the menus at FHD", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNavigation(page);
  const initial = await hierarchy(page);
  const sectionId = initial.sections[0]?.manifest.id as string;
  const firstPage = initial.sections[0]?.pages[0];
  if (firstPage === undefined) throw new Error("Missing starter page");
  const row = pageRow(page, firstPage.title);

  // Search the built-in icons and pick one.
  let menu = await openMenu(page, row);
  await menu.getByRole("menuitem", { name: "Choose icon", exact: true }).click();
  const search = menu.getByRole("searchbox", { name: "Search icons or enter an emoji" });
  await expect(search).toBeFocused();
  await search.fill("experiment");
  await expect(menu.getByRole("menuitemradio")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("notebook-icon-picker-light.png") });
  await menu.getByRole("menuitemradio", { name: "Science", exact: true }).click();
  await expect(page.locator(".hierarchy-context-menu")).toHaveCount(0);
  await expect(row.locator('svg[data-notebook-icon="flask"]')).toBeVisible();
  await expect(page.locator('.page-heading svg[data-notebook-icon="flask"]')).toBeVisible();
  await expect
    .poll(async () => (await hierarchy(page)).sections[0]?.pages[0]?.metadata["squillpad:icon"])
    .toBe("flask");

  // A typed emoji is offered and Enter applies it; Escape steps back before closing.
  menu = await openMenu(page, row);
  await menu.getByRole("menuitem", { name: "Icon: Science", exact: true }).click();
  await expect(menu.getByRole("menuitemradio", { name: "Science" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(menu.getByRole("menuitem", { name: "Icon: Science", exact: true })).toBeFocused();
  await menu.getByRole("menuitem", { name: "Icon: Science", exact: true }).click();
  await menu.getByRole("searchbox").fill("🧪");
  await page.keyboard.press("Enter");
  await expect(row.locator(".notebook-icon--emoji")).toHaveText("🧪");

  // Section icons replace the bookmark until cleared, in both themes.
  const section = sectionRow(page, initial.sections[0]?.manifest.title as string);
  menu = await openMenu(page, section);
  await menu.getByRole("menuitem", { name: "Choose icon", exact: true }).click();
  await menu.getByRole("menuitemradio", { name: "Emoji 📚" }).click();
  await expect(section.locator(".section-bookmark")).toHaveText("📚");
  await expect(page.locator(".sidebar-heading__icon")).toHaveText("📚");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  menu = await openMenu(page, section);
  await menu.getByRole("menuitem", { name: "Icon: 📚", exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("notebook-icon-picker-dark.png") });
  await menu.getByRole("menuitem", { name: "Remove icon", exact: true }).click();
  await expect(section.locator("svg.section-bookmark")).toBeVisible();
  await expect
    .poll(async () => {
      const current = (await hierarchy(page)).sections.find(
        (item) => item.manifest.id === sectionId,
      );
      return current?.manifest.metadata["squillpad:icon"] ?? null;
    })
    .toBeNull();

  // Long titles still truncate beside an icon.
  await command(page, {
    action: "rename-page",
    sectionId,
    pageId: firstPage.id,
    title: "A very long page title that cannot possibly fit beside its icon in the sidebar",
  });
  const title = page.locator(".page-list .navigation-item-title").first();
  await expect(title).toHaveCSS("text-overflow", "ellipsis");
  await expect
    .poll(() => title.evaluate((element) => element.scrollWidth > element.clientWidth))
    .toBe(true);
});

test("edits the page icon directly from the page heading at QHD", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNavigation(page);
  const initial = await hierarchy(page);
  const firstPage = initial.sections[0]?.pages[0];
  if (firstPage === undefined) throw new Error("Missing starter page");
  const row = pageRow(page, firstPage.title);
  const menu = await openMenu(page, row);
  await menu.getByRole("menuitem", { name: "Choose icon" }).click();
  await menu.getByRole("menuitemradio", { name: "Science" }).click();
  await expect(menu).toHaveCount(0);

  const trigger = page.getByRole("button", { name: "Change page icon" });
  const picker = page.getByRole("menu", { name: "Choose page icon" });
  const search = picker.getByRole("searchbox");
  await expect(trigger.locator('svg[data-notebook-icon="flask"]')).toBeVisible();
  await trigger.click();
  await expect(picker).toHaveAttribute("data-context-menu-phase", "open");
  await expect(search).toBeFocused();
  await expect(picker.getByRole("menuitemradio", { name: "Science" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.screenshot({ path: testInfo.outputPath("heading-icon-light.png") });
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("button", { name: "Hide sections and pages" }).click();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(picker).toHaveAttribute("data-context-menu-phase", "open");
  // Opening during the sidebar's closing transition must keep the picker attached to the icon.
  await expect
    .poll(async () => {
      const [iconBounds, pickerBounds] = await Promise.all([
        trigger.boundingBox(),
        picker.boundingBox(),
      ]);
      if (iconBounds === null || pickerBounds === null) return Infinity;
      return Math.abs(iconBounds.x - pickerBounds.x);
    })
    .toBeLessThan(1);
  await page.screenshot({ path: testInfo.outputPath("heading-icon-dark.png") });
  await search.fill("🧪");
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  await expect(trigger.locator(".notebook-icon--emoji")).toHaveText("🧪");
  await openNavigation(page);
  await expect(row.locator(".notebook-icon--emoji")).toHaveText("🧪");

  await trigger.click();
  await expect(picker).toHaveAttribute("data-context-menu-phase", "open");
  const titleInput = page.getByRole("textbox", { name: "Page title" });
  await titleInput.click();
  await expect(picker).toHaveCount(0);
  await expect(titleInput).toBeFocused();
  await trigger.click();
  await expect(picker).toHaveAttribute("data-context-menu-phase", "open");
  await picker.getByRole("menuitemradio", { name: "Star" }).click();
  await expect(trigger.locator('svg[data-notebook-icon="star"]')).toBeVisible();
  await expect(row.locator('svg[data-notebook-icon="star"]')).toBeVisible();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await trigger.click();
  await picker.getByRole("menuitem", { name: "Remove icon" }).click();
  await expect(picker).toHaveCount(0);
  await expect(trigger).toHaveCount(0);
  await expect(row.locator(".page-icon")).toHaveCount(0);
  await expect
    .poll(
      async () => (await hierarchy(page)).sections[0]?.pages[0]?.metadata["squillpad:icon"] ?? null,
    )
    .toBeNull();

  // The title still displays an existing icon when the notebook is read-only.
  await command(page, {
    action: "set-icon",
    sectionId: initial.sections[0]?.manifest.id,
    pageId: firstPage.id,
    icon: "star",
  });
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      status: 200,
      json: {
        ...(await response.json()),
        authenticated: true,
        hostAuthorized: false,
        username: "reader",
        profileSettingsAvailable: false,
      },
    });
  });
  let stopClient: (() => Promise<void>) | undefined;
  await page.routeWebSocket(`**${PROJECT_EVENTS_PATH}`, (socket) => {
    socket.connectToServer();
    stopClient = () =>
      socket.close({ code: HOST_STOPPED_CLOSE_CODE, reason: HOST_STOPPED_CLOSE_REASON });
  });
  await page.reload();
  await expect(page.getByLabel("Infinite page canvas")).toBeVisible();
  await expect.poll(() => stopClient !== undefined).toBe(true);
  await stopClient!();
  await expect(page.getByLabel("Read-only page canvas")).toBeVisible();
  await expect(trigger.locator('svg[data-notebook-icon="star"]')).toBeVisible();
  await expect(trigger).toBeDisabled();
});

test("archives and unarchives pages and sections through the Archived filter at UWQHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const initial = await hierarchy(page);
  const mainId = initial.sections[0]?.manifest.id as string;
  const mainTitle = initial.sections[0]?.manifest.title as string;
  await command(page, { action: "create-page", sectionId: mainId, title: "Beta" });
  await command(page, { action: "create-page", sectionId: mainId, title: "Gamma" });
  let current = await command(page, { action: "create-section", title: "Old term" });
  const oldId = current.notebook.sectionIds.at(-1) as string;
  current = await command(page, { action: "create-page", sectionId: oldId, title: "Kept" });
  await command(page, { action: "create-page", sectionId: oldId, title: "Notes" });
  await page.reload();
  await openNavigation(page);
  await sectionRow(page, mainTitle).locator(".section-select").click();

  // Archiving the open page hides it and selects a listed neighbor.
  await pageRow(page, "Beta").locator(".page-select").click();
  let menu = await openMenu(page, pageRow(page, "Beta"));
  await menu.getByRole("menuitem", { name: "Archive page", exact: true }).click();
  await expect(pageRow(page, "Beta")).toHaveCount(0);
  await expect(pageRow(page, "Gamma")).toHaveClass(/is-active/u);

  // Moving a listed page keeps the hidden page where it was.
  const first = initial.sections[0]?.pages[0]?.title as string;
  await pageRow(page, first).locator(".page-select").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect
    .poll(async () => {
      const main = (await hierarchy(page)).sections.find((item) => item.manifest.id === mainId);
      return main?.manifest.pageIds.map(
        (id) => main.pages.find((candidate) => candidate.id === id)?.title,
      );
    })
    .toEqual(["Beta", "Gamma", first]);

  // An archived section hides all its pages; each page keeps its own flag.
  await sectionRow(page, "Old term").locator(".section-select").click();
  menu = await openMenu(page, pageRow(page, "Kept"));
  await menu.getByRole("menuitem", { name: "Archive page", exact: true }).click();
  await expect(pageRow(page, "Kept")).toHaveCount(0);
  menu = await openMenu(page, sectionRow(page, "Old term"));
  await menu.getByRole("menuitem", { name: "Archive section", exact: true }).click();
  await expect(sectionRow(page, "Old term")).toHaveCount(0);
  await expect(sectionRow(page, mainTitle)).toHaveClass(/is-active/u);

  const filter = page.getByRole("button", { name: "Show archived", exact: true });
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".section-rail .rail-heading")).toHaveText("Archived");
  await expect(page.getByRole("button", { name: "New section", exact: true })).toBeDisabled();
  await expect(page.locator(".section-list .navigation-item-title")).toHaveText([
    mainTitle,
    "Old term",
  ]);
  await expect(page.locator(".page-list .navigation-item-title")).toHaveText(["Beta"]);
  await expect(page.locator(".page-heading__archived")).toBeVisible();
  await page.screenshot({ path: "test-results/notebook-archived-filter.png" });

  menu = await openMenu(page, pageRow(page, "Beta"));
  await menu.getByRole("menuitem", { name: "Unarchive page", exact: true }).click();
  await expect(sectionRow(page, mainTitle)).toHaveCount(0);

  await sectionRow(page, "Old term").locator(".section-select").click();
  await expect(page.locator(".page-list .navigation-item-title")).toHaveText(["Kept", "Notes"]);
  menu = await openMenu(page, sectionRow(page, "Old term"));
  await menu.getByRole("menuitem", { name: "Unarchive section", exact: true }).click();
  // The page archived on its own stays archived.
  await expect(page.locator(".page-list .navigation-item-title")).toHaveText(["Kept"]);

  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".section-list .navigation-item-title")).toHaveText([
    mainTitle,
    "Old term",
  ]);
  await sectionRow(page, "Old term").locator(".section-select").click();
  await expect(page.locator(".page-list .navigation-item-title")).toHaveText(["Notes"]);
  const old = (await hierarchy(page)).sections.find((item) => item.manifest.id === oldId);
  expect(old?.manifest.metadata["squillpad:archived"]).toBeUndefined();
  expect(old?.pages.find((item) => item.title === "Kept")?.metadata["squillpad:archived"]).toBe(
    true,
  );
});

test("keeps a page menu opened near the bottom of a long page list on screen at FHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  await openNavigation(page);
  const pages = page.locator(".page-list > li[data-reorder-id]");
  for (let index = 0; index < 30; index += 1) {
    const count = await pages.count();
    await page.getByRole("button", { name: "New page", exact: true }).click();
    await expect(pages).toHaveCount(count + 1);
  }
  const last = pages.last();
  await last.scrollIntoViewIfNeeded();
  // The menu must be placed by its full size, not its scaled-down opening-animation size.
  const menu = await openMenu(page, last);
  const bounds = await menu.boundingBox();
  expect(bounds).not.toBeNull();
  expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(1080 - 8 + 0.5);
  await expect(menu.getByRole("menuitem", { name: "Delete page", exact: true })).toBeInViewport({
    ratio: 1,
  });
});

test("sets, rejects taken, shows and clears a page ID from the page menu at QHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNavigation(page);
  const initial = await hierarchy(page);
  const sectionId = initial.sections[0]?.manifest.id as string;
  const firstPage = initial.sections[0]?.pages[0];
  if (firstPage === undefined) throw new Error("Missing starter page");
  await command(page, {
    action: "rename-page",
    sectionId,
    pageId: firstPage.id,
    title: "Intro Notes",
  });
  const created = await command(page, { action: "create-page", sectionId, title: "Other" });
  const otherId = created.sections[0]?.pages.find(({ title }) => title === "Other")?.id as string;
  await command(page, { action: "set-page-key", sectionId, pageId: otherId, pageKey: "taken" });
  const row = pageRow(page, "Intro Notes");
  await row.locator(".page-select").click();
  const badge = page.locator(".page-heading__page-key");
  await expect(badge).toHaveCount(0);

  let menu = await openMenu(page, row);
  await menu.getByRole("menuitem", { name: "Set page ID…" }).click();
  const dialog = page.getByRole("dialog", { name: "Set page ID" });
  await expect(dialog).toHaveAttribute("data-confirmation-phase", "open");
  const input = dialog.getByRole("textbox", { name: "Page ID" });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("intro-notes");
  await input.fill("taken");
  await expect(dialog.getByText("Another page already uses this page ID.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await input.fill("Bad ID");
  await expect(input).toHaveValue("bad-id");
  await input.fill("intro");
  await page.screenshot({ path: "test-results/page-key-dialog-light.png" });
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(badge).toHaveText("#intro");
  // The badge sits just before the Favourite button.
  await expect(
    badge.evaluate((element) =>
      element.nextElementSibling?.classList.contains("page-favorite-toggle"),
    ),
  ).resolves.toBe(true);
  await expect
    .poll(async () => (await hierarchy(page)).sections[0]?.pages[0]?.metadata["squillpad:page-key"])
    .toBe("intro");

  // Escape leaves the page ID unchanged; Clear removes it.
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  menu = await openMenu(page, row);
  await menu.getByRole("menuitem", { name: "Change page ID…" }).click();
  const change = page.getByRole("dialog", { name: "Change page ID" });
  await expect(change).toHaveAttribute("data-confirmation-phase", "open");
  await page.screenshot({ path: "test-results/page-key-dialog-dark.png" });
  await page.keyboard.press("Escape");
  await expect(change).toHaveCount(0);
  await expect(badge).toHaveText("#intro");
  menu = await openMenu(page, row);
  await menu.getByRole("menuitem", { name: "Change page ID…" }).click();
  await page.getByRole("button", { name: "Clear page ID" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(badge).toHaveCount(0);
});
