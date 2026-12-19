import type { APIRequestContext } from "@playwright/test";
import { randomUUID } from "node:crypto";

import {
  createBoardRecord,
  insertBoardCardDrafts,
  orderedBoardColumns,
  updateBoardCardComment,
  type CanvasRecord,
} from "@squillpad/core-model";

import { canvasOf, expect, HOST, openNavigation, test, type Locator, type Page } from "./support";

interface HierarchyShape {
  readonly notebook: { readonly projectId: string };
  readonly sections: readonly {
    readonly manifest: { readonly id: string };
    readonly pages: readonly { readonly id: string; readonly title: string }[];
  }[];
}

/** One host's API, optionally with a bearer token for a secured host. */
function hostApi(request: APIRequestContext, base: string, token?: string) {
  const headers = token === undefined ? {} : { authorization: `Bearer ${token}` };
  const command = async (data: Record<string, unknown>) => {
    const response = await request.post(`${base}/api/hierarchy/commands`, { headers, data });
    expect(response).toBeOK();
    return (await response.json()) as HierarchyShape;
  };
  const tree = async () => {
    const response = await request.get(`${base}/api/hierarchy`, { headers });
    expect(response).toBeOK();
    return (await response.json()) as HierarchyShape;
  };
  const writePage = async (
    sectionId: string,
    pageId: string,
    canvas: readonly CanvasRecord[],
    markdown: Record<string, string> = {},
  ) => {
    const response = await request.put(`${base}/api/pages/${sectionId}/${pageId}`, {
      headers,
      data: { canvas, markdown },
    });
    expect(response).toBeOK();
  };
  return { command, tree, writePage };
}

const sourceTag = (tagId: string, header: string, position: [number, number]) =>
  ({
    id: randomUUID(),
    kind: "source-tag",
    position,
    z: 0,
    tagId,
    header,
    color: "teal",
  }) as CanvasRecord;

/**
 * Gives the starter page a sibling "Guide" whose page ID is `guide`, holding the source tag
 * `intro` ("Introduction") far from the opening view.
 */
async function seedGuide(api: ReturnType<typeof hostApi>) {
  const initial = await api.tree();
  const section = initial.sections[0]!;
  const sectionId = section.manifest.id;
  const starterId = section.pages[0]!.id;
  const created = await api.command({ action: "create-page", sectionId, title: "Guide" });
  const guideId = created.sections[0]!.pages.find((item) => item.title === "Guide")!.id;
  await api.command({ action: "set-page-key", sectionId, pageId: guideId, pageKey: "guide" });
  await api.writePage(sectionId, guideId, [sourceTag("intro", "Introduction", [2600, 1800])]);
  return { projectId: initial.notebook.projectId, sectionId, starterId, guideId };
}

async function openPage(page: Page, projectId: string, sectionId: string, pageId: string) {
  await page.goto(`/#/projects/${projectId}/sections/${sectionId}/pages/${pageId}`);
  await expect(canvasOf(page)).toBeVisible();
}

/** How far an element's centre is from the canvas centre, in screen pixels. */
async function offCentre(canvas: Locator, element: Locator) {
  const view = await canvas.boundingBox();
  const box = await element.boundingBox();
  // Either can be missing for a moment while another page opens.
  if (view === null || box === null) return Number.POSITIVE_INFINITY;
  return Math.hypot(
    box.x + box.width / 2 - (view.x + view.width / 2),
    box.y + box.height / 2 - (view.y + view.height / 2),
  );
}

/** CodeMirror ignores accept keys briefly after its menu changes. */
async function pressAfterCompletion(page: Page, key: "Enter" | "Escape") {
  await page.waitForTimeout(150);
  await page.keyboard.press(key);
}

const sourceTags = (page: Page) => page.locator(".page-workspace .canvas-source-tag");
const backPill = (page: Page) => page.getByRole("button", { name: /^Back to / });

test("inserts a tag reference with /tag and follows its preview chip at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const api = hostApi(page.request, HOST);
  const { projectId, sectionId, starterId, guideId } = await seedGuide(api);
  const markdownId = randomUUID();
  await api.writePage(
    sectionId,
    starterId,
    [
      {
        id: markdownId,
        kind: "markdown",
        position: [80, 80],
        z: 0,
        width: 520,
        height: 160,
        source: `markdown/${markdownId}.md`,
      } as CanvasRecord,
    ],
    { [markdownId]: "Read the guide." },
  );
  await page.reload();
  await openPage(page, projectId, sectionId, starterId);

  const canvas = canvasOf(page);
  await canvas.locator(".markdown-content p").dblclick();
  const editor = page.locator(".markdown-editor-popover");
  const list = editor.locator(".cm-tooltip-autocomplete");
  await expect(editor.locator(".cm-content")).toBeFocused();
  await page.keyboard.press("Control+End");
  // Mid-line, only the tag reference answers a slash.
  await page.keyboard.type(" /tag");
  await expect(list.locator("li")).toHaveText([/Tag reference/u]);
  await pressAfterCompletion(page, "Enter");
  // This page has no tags of its own, so pages come first; choosing one continues with its tags.
  await expect(list.locator("li")).toHaveText([/^guide\/Page$/u]);
  await pressAfterCompletion(page, "Enter");
  await expect(list.locator("li")).toHaveText([/^guide\/introIntroduction$/u]);
  await pressAfterCompletion(page, "Enter");
  await expect(editor.locator(".cm-line")).toHaveText(["Read the guide. {{tag:guide/intro}}"]);
  await pressAfterCompletion(page, "Escape");
  await expect(editor).toHaveCount(0);

  const chip = canvas.locator(".tag-reference-chip");
  await expect(chip).toHaveAttribute("data-tag-status", "resolved");
  await expect(chip).toHaveAttribute("data-tag-color", "teal");
  await expect(chip).toHaveText("Introduction");
  await chip.click();
  await expect(page).toHaveURL(new RegExp(`/pages/${guideId}$`, "u"));
  await expect.poll(() => offCentre(canvas, sourceTags(page))).toBeLessThan(3);
  await backPill(page).click();
  await expect(page).toHaveURL(new RegExp(`/pages/${starterId}$`, "u"));
  await expect(canvas.locator(".tag-reference-chip")).toHaveText("Introduction");
});

test("resolves board card descriptions and comments on the board's page at FHD", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const api = hostApi(page.request, HOST);
  const initial = await api.tree();
  const sectionId = initial.sections[0]!.manifest.id;
  const pageId = initial.sections[0]!.pages[0]!.id;
  await api.command({ action: "set-page-key", sectionId, pageId, pageKey: "plan" });
  const cardId = randomUUID();
  let board = createBoardRecord(randomUUID(), { x: 0, y: 0 }, randomUUID);
  board = insertBoardCardDrafts(board, orderedBoardColumns(board)[0]![0], 0, [
    [cardId, { title: "Ship" }],
  ]);
  board = updateBoardCardComment(board, cardId, randomUUID(), "local:e2e", () => ({
    author: "Local user",
    authorId: "local:e2e",
    createdAt: "2026-12-18T10:00:00.000Z",
    source: "See {{tag:plan/goal}} and {{tag:missing}}",
  }));
  board = {
    ...board,
    cards: { ...board.cards, [cardId]: { ...board.cards[cardId]!, notes: true } },
  };
  await api.writePage(sectionId, pageId, [board, sourceTag("goal", "Goal", [2600, 1600])], {
    [cardId]: "Aim for {{tag:goal}}",
  });
  await page.reload();
  await openPage(page, initial.notebook.projectId, sectionId, pageId);

  await page.getByRole("button", { name: "Card details: Ship" }).click();
  const panel = page.getByRole("complementary", { name: "Details for Ship" });
  const chips = panel.locator(".tag-reference-chip");
  await expect(chips).toHaveText(["Goal", "Goal", "missing"]);
  await expect(chips.nth(2)).toHaveAttribute("data-tag-status", "missing-tag");
  await panel.locator(".kanban-timeline .tag-reference-chip").first().click();
  await expect.poll(() => offCentre(canvasOf(page), sourceTags(page))).toBeLessThan(3);
  await expect(backPill(page)).toBeVisible();
});

test("suggests and follows page-named references in To-Do tasks at UWQHD", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  const base = "http://127.0.0.1:4274";
  const token = "e".repeat(43);
  const registered = await page.request.post(`${base}/api/auth/register`, {
    headers: { authorization: `Bearer ${token}` },
    data: { username: "tag-reader", password: "test-password" },
  });
  expect(registered.status()).toBe(201);
  const { guideId } = await seedGuide(hostApi(page.request, base, token));
  await page.goto(`${base}/#access_token=${token}`);
  await openNavigation(page);
  await page.getByRole("button", { name: "To-Do", exact: true }).click();
  await page.getByRole("textbox", { name: "New group name" }).fill("Reading");
  await page.getByRole("button", { name: "Add group" }).click();
  await page.getByRole("textbox", { name: "New task title" }).fill("Read the guide");
  await page.getByRole("button", { name: "Description", exact: true }).click();

  const description = page.getByRole("textbox", { name: "Task description" });
  const options = page
    .getByRole("listbox", { name: "Matching pages and tags" })
    .getByRole("option");
  await description.click();
  await page.keyboard.type("{{tag:");
  // Tasks belong to no page, so only page IDs are offered at first.
  await expect(options).toHaveText(["guide/Page"]);
  await page.keyboard.press("Enter");
  await expect(description).toHaveValue("{{tag:guide/}}");
  await expect(options).toHaveText(["guide/introIntroduction"]);
  await page.keyboard.press("Enter");
  await expect(description).toHaveValue("{{tag:guide/intro}}");
  await expect(options).toHaveCount(0);
  await page.keyboard.type(" then {{tag:intro}}");
  await expect(description).toHaveValue("{{tag:guide/intro}} then {{tag:intro}}");
  await page.getByRole("button", { name: "Add task" }).click();

  const chips = page.locator(".todo-task .tag-reference-chip");
  await expect(chips).toHaveText(["Introduction", "intro"]);
  await expect(chips.first()).toHaveAttribute("data-tag-color", "teal");
  await expect(chips.nth(1)).toHaveAttribute("data-tag-status", "missing-page");
  await expect(chips.nth(1)).not.toHaveAttribute("data-tag-color");
  await chips.first().click();
  await expect(page).toHaveURL(new RegExp(`/pages/${guideId}$`, "u"));
  await expect.poll(() => offCentre(canvasOf(page), sourceTags(page))).toBeLessThan(3);
  await expect(backPill(page)).toHaveCount(0);
});
