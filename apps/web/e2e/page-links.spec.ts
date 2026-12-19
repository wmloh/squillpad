import { canvasOf, expect, expectSaved, openNavigation, test, type Page } from "./support";

interface HierarchyShape {
  readonly sections: readonly {
    readonly manifest: { readonly id: string; readonly title: string };
    readonly pages: readonly { readonly id: string; readonly title: string }[];
  }[];
}

const MARKDOWN_ID = "323e4567-e89b-42d3-a456-426614174002";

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

/** Replaces a closed page's content with one Markdown block. */
async function writeMarkdown(page: Page, sectionId: string, pageId: string, source: string) {
  const response = await page.request.put(`/api/pages/${sectionId}/${pageId}`, {
    data: {
      canvas: [
        {
          id: MARKDOWN_ID,
          kind: "markdown",
          position: [40, 40],
          z: 0,
          width: 520,
          height: 160,
          source: `markdown/${MARKDOWN_ID}.md`,
        },
      ],
      markdown: { [MARKDOWN_ID]: source },
    },
  });
  expect(response).toBeOK();
}

async function readMarkdown(page: Page, sectionId: string, pageId: string) {
  const response = await page.request.get(`/api/pages/${sectionId}/${pageId}`);
  expect(response).toBeOK();
  return ((await response.json()) as { markdown: Record<string, string> }).markdown[MARKDOWN_ID];
}

/**
 * A "Main" section with "Alpha" and "Beta", and a "Projects" section with another "Beta" and
 * "Roadmap". Returns page IDs by "Section/Title".
 */
async function seed(page: Page) {
  const initial = await tree(page);
  const main = initial.sections[0];
  const starter = main?.pages[0];
  if (main === undefined || starter === undefined) throw new Error("Missing starter page");
  const mainId = main.manifest.id;
  await command(page, { action: "rename-section", sectionId: mainId, title: "Main" });
  await command(page, {
    action: "rename-page",
    sectionId: mainId,
    pageId: starter.id,
    title: "Alpha",
  });
  await command(page, { action: "create-page", sectionId: mainId, title: "Beta" });
  const created = await command(page, { action: "create-section", title: "Projects" });
  const projects = created.sections.find((section) => section.manifest.title === "Projects");
  if (projects === undefined) throw new Error("Missing Projects section");
  await command(page, { action: "create-page", sectionId: projects.manifest.id, title: "Beta" });
  const final = await command(page, {
    action: "create-page",
    sectionId: projects.manifest.id,
    title: "Roadmap",
  });
  const ids: Record<string, string> = {};
  for (const section of final.sections) {
    for (const item of section.pages) ids[`${section.manifest.title}/${item.title}`] = item.id;
  }
  return { mainId, projectsId: projects.manifest.id, ids };
}

function link(page: Page, label: string) {
  return canvasOf(page).locator(".page-link", { hasText: new RegExp(`^${label}$`, "u") });
}

async function openPage(page: Page, sectionId: string, pageId: string) {
  const projectId = new URL(page.url()).hash.split("/")[2];
  await page.goto(`/#/projects/${projectId}/sections/${sectionId}/pages/${pageId}`);
  await expect(canvasOf(page)).toBeVisible();
}

test("shows link states and opens, chooses or restores targets at FHD", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const { mainId, projectsId, ids } = await seed(page);
  const gone = await command(page, { action: "create-page", sectionId: mainId, title: "Gone" });
  const goneId = gone.sections[0]?.pages.find((item) => item.title === "Gone")?.id ?? "";
  await command(page, {
    action: "delete-page",
    sectionId: mainId,
    pageId: goneId,
    confirmed: true,
  });
  await command(page, {
    action: "set-archived",
    sectionId: projectsId,
    pageId: ids["Projects/Roadmap"],
    archived: true,
  });
  await command(page, {
    action: "set-icon",
    sectionId: projectsId,
    pageId: ids["Projects/Roadmap"],
    icon: "flag",
  });
  const alphaId = ids["Main/Alpha"] ?? "";
  await writeMarkdown(
    page,
    mainId,
    alphaId,
    "Go to [[Roadmap]], [[Beta]], [[Gone]] and [[Nowhere]]. `[[Roadmap]]`",
  );
  await page.reload();
  await openPage(page, mainId, alphaId);

  await expect(link(page, "Roadmap")).toHaveAttribute("data-page-link-status", "resolved");
  await expect(link(page, "Roadmap")).toHaveClass(/is-archived/u);
  await expect(link(page, "Roadmap").locator('[data-notebook-icon="flag"]')).toBeVisible();
  await expect(link(page, "Roadmap").getByRole("img", { name: "Archived" })).toBeVisible();
  await expect(link(page, "Beta")).toHaveAttribute("data-page-link-status", "ambiguous");
  await expect(link(page, "Gone")).toHaveAttribute("data-page-link-status", "trashed");
  await expect(link(page, "Nowhere")).toHaveAttribute("data-page-link-status", "missing");
  await expect(canvasOf(page).locator("code")).toHaveText("[[Roadmap]]");
  const ambiguousColor = await link(page, "Beta").evaluate((el) => getComputedStyle(el).color);
  const resolvedColor = await link(page, "Roadmap").evaluate((el) => getComputedStyle(el).color);
  expect(ambiguousColor).not.toBe(resolvedColor);

  // A resolved link opens its page, archived or not.
  await link(page, "Roadmap").click();
  await expect(page).toHaveURL(new RegExp(`/pages/${ids["Projects/Roadmap"]}$`, "u"));

  // An ambiguous link offers both pages, from the link, and Escape keeps the current page.
  await openPage(page, mainId, alphaId);
  await link(page, "Beta").click();
  const dialog = page.getByRole("dialog", { name: "Choose a page" });
  await expect(dialog).toBeVisible();
  const options = dialog.locator(".page-link-dialog__option");
  await expect(options).toHaveCount(2);
  await expect(options.locator(".page-link-dialog__detail")).toHaveText(["Main", "Projects"]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/pages/${alphaId}$`, "u"));
  await link(page, "Beta").click();
  await options.filter({ hasText: "Projects" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/pages/${ids["Projects/Beta"]}$`, "u"));

  // A trashed link offers a restore that brings the page back and opens it.
  await openPage(page, mainId, alphaId);
  await link(page, "Gone").click();
  const restore = page.getByRole("alertdialog", { name: "Page in the recycle bin" });
  await restore.getByRole("button", { name: /Restore Gone/u }).click();
  await expect(restore).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/pages/${goneId}$`, "u"));
  await openNavigation(page);
  await expect(
    page.locator(".page-list .navigation-item-title", { hasText: /^Gone$/u }),
  ).toBeVisible();

  // Clicking a missing link does nothing.
  await openPage(page, mainId, alphaId);
  await link(page, "Nowhere").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/pages/${alphaId}$`, "u"));
});

test("autocompletes [[ links with section-qualified shared titles at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const { mainId, ids } = await seed(page);
  await page.reload();
  await openPage(page, mainId, ids["Main/Alpha"] ?? "");

  const bounds = await page.getByLabel("Infinite page canvas").boundingBox();
  if (bounds === null) throw new Error("Canvas bounds are unavailable");
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(bounds.x + 240, bounds.y + 140);
  const content = page.locator(".markdown-editor-popover .cm-content");
  await expect(content).toBeFocused();
  await page.keyboard.type("Plan [[ro");
  const list = page.locator(".markdown-editor-popover .cm-tooltip-autocomplete");
  await expect(list.locator("li")).toHaveCount(1);
  await expect(list.locator("li")).toContainText("Roadmap");
  await page.keyboard.press("Enter");
  await expect(content).toHaveText("Plan [[Roadmap]]");
  await expect(list).toHaveCount(0);

  // A shared title inserts the section-qualified form, replacing typed closing brackets.
  await page.keyboard.type(" and [[be]]");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+Space");
  await expect(list.locator("li")).toHaveCount(2);
  await expect(list.locator(".cm-completionDetail")).toHaveText(["Main", "Projects"]);
  await list.locator("li", { hasText: "Projects" }).click();
  await expect(content).toHaveText("Plan [[Roadmap]] and [[Projects/Beta]]");

  await page.keyboard.press("Escape");
  await expect(page.locator(".markdown-editor-popover")).toHaveCount(0);
  await expect(link(page, "Projects/Beta")).toHaveAttribute("data-page-link-status", "resolved");
  await expectSaved(page, (canonical) =>
    Object.values(canonical.markdown).includes("Plan [[Roadmap]] and [[Projects/Beta]]"),
  );
});

test("rewrites links in open and closed pages after renames at UWQHD", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const { mainId, projectsId, ids } = await seed(page);
  const alphaId = ids["Main/Alpha"] ?? "";
  const closed = await command(page, { action: "create-page", sectionId: mainId, title: "Closed" });
  const closedId = closed.sections[0]?.pages.find((item) => item.title === "Closed")?.id ?? "";
  await writeMarkdown(page, mainId, alphaId, "Open [[Roadmap]] and [[Main/Beta]]");
  await writeMarkdown(page, mainId, closedId, "Closed [[Roadmap]] and [[Projects/Beta]]");
  await page.reload();
  await openPage(page, mainId, alphaId);
  await expect(link(page, "Roadmap")).toBeVisible();

  // Renames rewrite the open page through its live room and the closed page on disk.
  await command(page, {
    action: "rename-page",
    sectionId: projectsId,
    pageId: ids["Projects/Roadmap"],
    title: "Plan 2027",
  });
  await command(page, { action: "rename-section", sectionId: projectsId, title: "Work" });
  await expect(link(page, "Plan 2027")).toHaveAttribute("data-page-link-status", "resolved");
  await expect(link(page, "Main/Beta")).toHaveAttribute("data-page-link-status", "resolved");
  await expect
    .poll(() => readMarkdown(page, mainId, closedId))
    .toBe("Closed [[Plan 2027]] and [[Work/Beta]]");
  await expectSaved(page, (canonical) =>
    Object.values(canonical.markdown).includes("Open [[Plan 2027]] and [[Main/Beta]]"),
  );
});
