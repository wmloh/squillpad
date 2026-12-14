import { randomUUID } from "node:crypto";

import { canvasOf, expect, openNavigation, test, type Page } from "./support";

interface HierarchyShape {
  readonly notebook: { readonly projectId: string };
  readonly sections: readonly {
    readonly manifest: { readonly id: string; readonly title: string };
    readonly pages: readonly { readonly id: string; readonly title: string }[];
  }[];
}

async function command(page: Page, data: Record<string, unknown>): Promise<HierarchyShape> {
  const response = await page.request.post("/api/hierarchy/commands", { data });
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape & { readonly createdId?: string };
}

async function tree(page: Page): Promise<HierarchyShape> {
  const response = await page.request.get("/api/hierarchy");
  expect(response).toBeOK();
  return (await response.json()) as HierarchyShape;
}

/** Writes one Markdown block at `position` as the page's whole canonical content. */
async function writeBlock(
  page: Page,
  sectionId: string,
  pageId: string,
  source: string,
  position: readonly [number, number] = [0, 0],
): Promise<string> {
  const id = randomUUID();
  const response = await page.request.put(`/api/pages/${sectionId}/${pageId}`, {
    data: {
      canvas: [
        {
          id,
          kind: "markdown",
          position,
          z: 0,
          width: 360,
          height: 180,
          source: `markdown/${id}.md`,
        },
      ],
      markdown: { [id]: source },
    },
  });
  expect(response).toBeOK();
  return id;
}

async function canonicalMarkdown(page: Page, sectionId: string, pageId: string) {
  const response = await page.request.get(`/api/pages/${sectionId}/${pageId}`);
  expect(response).toBeOK();
  return Object.values(
    ((await response.json()) as { markdown: Record<string, string> }).markdown,
  ).join("\n");
}

/** "Alpha" holds two tasks far from the origin, "Beta" one, and archived "Hidden" one. */
async function seed(page: Page) {
  const initial = await tree(page);
  const section = initial.sections[0];
  const alpha = section?.pages[0];
  if (section === undefined || alpha === undefined) throw new Error("Missing starter page");
  const sectionId = section.manifest.id;
  await command(page, { action: "rename-page", sectionId, pageId: alpha.id, title: "Alpha" });
  const create = async (title: string) => {
    const next = (await command(page, { action: "create-page", sectionId, title })) as {
      createdId?: string;
    };
    if (next.createdId === undefined) throw new Error("Missing created page");
    return next.createdId;
  };
  const betaId = await create("Beta");
  const hiddenId = await create("Hidden");
  const alphaBlock = await writeBlock(
    page,
    sectionId,
    alpha.id,
    "## Draft\n- [ ] Write **outline**\n- [x] Pick a title\n- [ ] Review draft",
    [2400, 1800],
  );
  await writeBlock(page, sectionId, betaId, "- [ ] Book the room");
  await writeBlock(page, sectionId, hiddenId, "- [ ] Archived chore");
  await command(page, {
    action: "set-archived",
    kind: "page",
    sectionId,
    pageId: hiddenId,
    archived: true,
  });
  return {
    projectId: initial.notebook.projectId,
    sectionId,
    alphaId: alpha.id,
    betaId,
    alphaBlock,
  };
}

function tasksPanel(page: Page) {
  return page.getByRole("region", { name: "Open tasks", exact: true });
}

function taskTexts(page: Page) {
  return tasksPanel(page).locator(".notebook-home__task-text");
}

test("opens Home first, ticks tasks and centers a task's block at FHD in both themes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const { projectId, sectionId, alphaId, alphaBlock } = await seed(page);
  // A fresh tab opens the notebook on Home rather than the first page.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`#/projects/${projectId}/home$`, "u"));
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  await expect(canvasOf(page)).toHaveCount(0);
  await openNavigation(page);
  const homeEntry = page.locator(".navigation-home__button");
  await expect(homeEntry).toHaveAttribute("aria-current", "page");

  // Tasks group by page in notebook order; archived pages and checked items stay off the list.
  await expect(taskTexts(page)).toHaveText(["Write outline", "Review draft", "Book the room"]);
  await expect(tasksPanel(page).locator(".notebook-home__page-title")).toHaveText([
    "Alpha",
    "Beta",
  ]);
  const changed = page.getByRole("region", { name: "Recently changed", exact: true });
  await expect(changed.locator(".notebook-home__page-title")).toHaveText(["Beta", "Alpha"]);
  await page.screenshot({ path: "test-results/notebook-home-light.png" });

  // Ticking writes the closed page's file and refreshes the list and its changes.
  await page.getByRole("checkbox", { name: "Mark done: Write outline", exact: true }).click();
  await expect(taskTexts(page)).toHaveText(["Review draft", "Book the room"]);
  expect(await canonicalMarkdown(page, sectionId, alphaId)).toContain("- [x] Write **outline**");
  await expect(changed.locator(".notebook-home__page-title").first()).toHaveText("Alpha");

  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-theme", "dark");
  // Wait for the theme's colour transition to finish before capturing it.
  const background = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect
    .poll(
      async () =>
        (await background(".notebook-home__action")) ===
        (await background(".notebook-home__panel")),
    )
    .toBe(true);
  await page.screenshot({ path: "test-results/notebook-home-dark.png" });

  // A task opens its page with the source block centered, away from the opening fit.
  await taskTexts(page).filter({ hasText: "Review draft" }).click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Alpha");
  await expect(homeEntry).not.toHaveAttribute("aria-current", "page");
  const block = page.locator(`.page-workspace [data-canvas-element-id="${alphaBlock}"]`);
  await expect
    .poll(async () => {
      const canvas = await canvasOf(page).boundingBox();
      const target = await block.boundingBox();
      if (canvas === null || target === null) return Number.POSITIVE_INFINITY;
      return Math.abs(canvas.x + canvas.width / 2 - (target.x + target.width / 2));
    })
    .toBeLessThan(4);

  // Home returns from the sidebar entry and from Back.
  await homeEntry.click();
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  await expect(homeEntry).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Alpha");
});

test("creates pages and sections from Home and follows outside changes at QHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const { projectId, sectionId, betaId } = await seed(page);
  await page.goto(`/#/projects/${projectId}/home`);
  await expect(taskTexts(page)).toHaveCount(3);

  // Pages opened elsewhere show up under Recent on Home.
  await openNavigation(page);
  await page.locator(".page-list .navigation-item-title", { hasText: /^Beta$/u }).click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Beta");
  await page.locator(".navigation-home__button").click();
  const recent = page.getByRole("region", { name: "Recently opened", exact: true });
  await expect(recent.locator(".notebook-home__page-title")).toHaveText(["Beta"]);
  await recent.locator(".notebook-home__page").click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Beta");
  await page.locator(".navigation-home__button").click();

  // A task added by another client appears without reloading.
  await writeBlock(page, sectionId, betaId, "- [ ] Book the room\n- [ ] Send the invite");
  await expect(taskTexts(page)).toHaveText(
    ["Write outline", "Review draft", "Book the room", "Send the invite"],
    { timeout: 10_000 },
  );

  // New page goes to the selected section and opens with its title focused.
  const newPage = page.getByRole("button", { name: /^New page in /u });
  await expect(newPage).toBeEnabled();
  await newPage.click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toBeFocused();
  await expect(page.locator(".page-list > li[data-reorder-id]")).toHaveCount(3);

  await page.locator(".navigation-home__button").click();
  const sectionCount = await page.locator(".section-list > li[data-reorder-id]").count();
  await page.locator(".notebook-home__action", { hasText: "New section" }).click();
  await expect(page.locator(".section-list > li[data-reorder-id]")).toHaveCount(sectionCount + 1);
  // An empty section has no page to show, so Home stays in the workspace.
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
});

test("ticks a task on a live page and lays Home out in three columns at UWQHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const { projectId, sectionId, betaId } = await seed(page);
  await page.goto("/");
  await openNavigation(page);
  // Opening Beta loads its live room; ticking from Home then edits through that room.
  await page.locator(".page-list .navigation-item-title", { hasText: /^Beta$/u }).click();
  await expect(canvasOf(page)).toBeVisible();
  await expect(page.locator(".page-workspace").getByText("Book the room")).toBeVisible();
  await page.locator(".navigation-home__button").click();
  await expect(page).toHaveURL(new RegExp(`#/projects/${projectId}/home$`, "u"));

  const tasks = await tasksPanel(page).boundingBox();
  const changed = await page.getByRole("region", { name: "Recently changed" }).boundingBox();
  const favorites = await page.getByRole("region", { name: "Favorite pages" }).boundingBox();
  if (tasks === null || changed === null || favorites === null) throw new Error("Missing panels");
  expect(changed.x).toBeGreaterThan(tasks.x + tasks.width - 1);
  expect(favorites.x).toBeGreaterThan(changed.x + changed.width - 1);

  await page.getByRole("checkbox", { name: "Mark done: Book the room", exact: true }).click();
  await expect(taskTexts(page)).toHaveText(["Write outline", "Review draft"]);
  await expect
    .poll(() => canonicalMarkdown(page, sectionId, betaId), { timeout: 10_000 })
    .toBe("- [x] Book the room");
  await page.screenshot({ path: "test-results/notebook-home-uwqhd.png" });
});
