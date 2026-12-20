import { randomUUID } from "node:crypto";
import {
  addBoardCard,
  createBoardRecord,
  DEFAULT_PROFILE_SETTINGS,
  orderedBoardColumns,
  setBoardCardDetail,
  type ProfileSettings,
} from "@squillpad/core-model";

import {
  HOST_STOPPED_CLOSE_CODE,
  HOST_STOPPED_CLOSE_REASON,
  PROJECT_EVENTS_PATH,
} from "@squillpad/synchronization";

import { canvasOf, chooseOption, expect, openNavigation, test, type Page } from "./support";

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
    [0, 0],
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

async function writeBoard(page: Page, sectionId: string, pageId: string, title: string) {
  let board = createBoardRecord(randomUUID(), { x: 0, y: 0 }, randomUUID, title);
  const [todo, doing, done] = orderedBoardColumns(board).map(([id]) => id);
  const cardId = randomUUID();
  board = setBoardCardDetail(
    addBoardCard(board, todo!, cardId, `${title} urgent`),
    cardId,
    "priority",
    "5",
  );
  board = setBoardCardDetail(board, cardId, "due", "2020-01-02");
  board = addBoardCard(board, doing!, randomUUID(), `${title} ongoing`);
  board = addBoardCard(board, done!, randomUUID(), `${title} finished`);
  const response = await page.request.get(`/api/pages/${sectionId}/${pageId}`);
  const content = (await response.json()) as {
    canvas: { kind: string }[];
    markdown: Record<string, string>;
  };
  board = {
    ...board,
    position: [0, 250 + content.canvas.filter((record) => record.kind === "board").length * 400],
  };
  expect(
    await page.request.put(`/api/pages/${sectionId}/${pageId}`, {
      data: { ...content, canvas: [...content.canvas, board] },
    }),
  ).toBeOK();
  return { board, cardId, todo };
}

const pinned = (page: Page) => page.getByRole("region", { name: "Pinned boards", exact: true });
const cardTitles = (page: Page) => pinned(page).locator(".notebook-home__card-title");

async function pinBoard(page: Page, title: string) {
  const board = page.getByLabel(`Kanban board ${title}`, { exact: true });
  await board.locator('summary[aria-label="Board actions"]').click();
  await board.getByRole("button", { name: "Pin to Home", exact: true }).click();
  await expect(board.locator("details.kanban-board__menu")).not.toHaveAttribute("open", "");
}

async function openPage(page: Page, title: string) {
  await openNavigation(page);
  await page
    .locator(".page-list .navigation-item-title", { hasText: new RegExp(`^${title}$`, "u") })
    .click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue(title);
}

const home = (page: Page) => page.locator(".navigation-home__button");

test("shows only pinned boards, saves independent filters and reveals cards at FHD", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const { projectId, sectionId, alphaId, betaId } = await seed(page);
  const alpha = await writeBoard(page, sectionId, alphaId, "Planning");
  await writeBoard(page, sectionId, betaId, "Operations");
  await writeBoard(page, sectionId, betaId, "Unpinned");
  await page.evaluate(() => sessionStorage.clear());
  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`#/projects/${projectId}/home$`, "u"));
  await expect(canvasOf(page)).toHaveCount(0);
  await expect(pinned(page).getByRole("tab")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Open tasks", exact: true })).toHaveCount(0);
  await expect(cardTitles(page)).toHaveCount(0);
  await openPage(page, "Alpha");
  await pinBoard(page, "Planning");
  const board = page.getByLabel("Kanban board Planning", { exact: true });
  const menu = board.locator('summary[aria-label="Board actions"]');
  await menu.click();
  await expect(board.getByRole("button", { name: "Unpin from Home", exact: true })).toBeVisible();
  await menu.press("Escape");
  await expect(board.locator("details.kanban-board__menu")).not.toHaveAttribute("open", "");
  await menu.click();
  await board.getByRole("button", { name: "Rename board", exact: true }).click();
  const title = board.getByRole("textbox", { name: "Board title", exact: true });
  await title.fill("   ");
  await title.press("Enter");
  await expect(board.getByRole("heading", { name: "Planning", exact: true })).toBeVisible();
  await menu.click();
  await board.getByRole("button", { name: "Rename board", exact: true }).click();
  await title.fill("Roadmap");
  await title.press("Enter");
  await expect(page.getByLabel("Kanban board Roadmap", { exact: true })).toBeVisible();

  await openPage(page, "Beta");
  await pinBoard(page, "Operations");
  await home(page).click();
  await expect(pinned(page).getByRole("tab")).toHaveText(["Roadmap", "Operations"]);
  await expect(cardTitles(page)).toHaveText([
    "Planning urgent",
    "Planning ongoing",
    "Planning finished",
  ]);
  await chooseOption(pinned(page).getByRole("combobox", { name: "Priority" }), "5");
  await chooseOption(pinned(page).getByRole("combobox", { name: "Due" }), "Overdue");
  await expect(cardTitles(page)).toHaveText(["Planning urgent"]);
  await pinned(page).getByRole("checkbox", { name: "To do", exact: true }).uncheck();
  await expect(cardTitles(page)).toHaveCount(0);
  await pinned(page).getByRole("checkbox", { name: "To do", exact: true }).check();
  await expect(cardTitles(page)).toHaveText(["Planning urgent"]);
  await pinned(page).getByRole("tab", { name: "Operations" }).click();
  await expect(cardTitles(page)).toHaveText([
    "Operations urgent",
    "Operations ongoing",
    "Operations finished",
  ]);
  await pinned(page).getByRole("tab", { name: "Operations" }).press("ArrowLeft");
  await expect(cardTitles(page)).toHaveText(["Planning urgent"]);
  // A canonical edit to a pinned board refreshes the open Home without navigation.
  const canonicalUrl = `/api/pages/${sectionId}/${alphaId}`;
  const content = await (await page.request.get(canonicalUrl)).json();
  expect(
    await page.request.put(canonicalUrl, {
      data: {
        ...content,
        canvas: content.canvas.map((record: { id: string }) =>
          record.id === alpha.board.id ? { ...record, title: "Updated roadmap" } : record,
        ),
      },
    }),
  ).toBeOK();
  await expect(pinned(page).getByRole("tab", { name: "Updated roadmap" })).toBeVisible();
  await page.reload();
  await expect(cardTitles(page)).toHaveText(["Planning urgent"]);
  await page.screenshot({ path: testInfo.outputPath("home-pinned-light.png") });
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    path: testInfo.outputPath("home-pinned-dark.png"),
    animations: "disabled",
  });
  await pinned(page)
    .getByRole("button", { name: /Planning urgent/u })
    .click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Alpha");
  await expect(
    page.locator(`[data-canvas-element-id="${alpha.board.id}"] .kanban-card.is-revealed`),
  ).toContainText("Planning urgent");
  await home(page).click();
  await pinned(page).getByRole("button", { name: "Unpin" }).click();
  await expect(pinned(page).getByRole("tab")).toHaveText(["Operations"]);
  await page.reload();
  await expect(pinned(page).getByRole("tab")).toHaveText(["Operations"]);
});

test("creates pages and sections and shows recently changed pages at QHD", async ({ page }) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  const { projectId, sectionId, betaId } = await seed(page);
  await page.goto(`/#/projects/${projectId}/home`);
  const changed = page.getByRole("region", { name: "Recently changed", exact: true });
  await expect(changed.locator(".notebook-home__page-title")).toHaveText(["Beta", "Alpha"]);
  await openPage(page, "Beta");
  await home(page).click();
  const recent = page.getByRole("region", { name: "Recently opened", exact: true });
  await expect(recent.locator(".notebook-home__page-title")).toHaveText(["Beta"]);
  await recent.locator(".notebook-home__page").click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toHaveValue("Beta");
  await home(page).click();
  await writeBlock(page, sectionId, betaId, "- [ ] Send the invite");
  await expect(page.getByText("Send the invite", { exact: true })).toHaveCount(0);
  const newPage = page.getByRole("button", { name: /^New page in /u });
  await expect(newPage).toBeEnabled();
  await newPage.click();
  await expect(page.getByRole("textbox", { name: "Page title" })).toBeFocused();
  await expect(page.locator(".page-list > li[data-reorder-id]")).toHaveCount(3);
  await home(page).click();
  const sectionCount = await page.locator(".section-list > li[data-reorder-id]").count();
  await page.locator(".notebook-home__action", { hasText: "New section" }).click();
  await expect(page.locator(".section-list > li[data-reorder-id]")).toHaveCount(sectionCount + 1);
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
});

test("keeps board pins and filters in a profile at UWQHD", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  let saved: ProfileSettings = { ...DEFAULT_PROFILE_SETTINGS };
  let stopClient: (() => Promise<void>) | undefined;
  await page.routeWebSocket(`**${PROJECT_EVENTS_PATH}`, (socket) => {
    socket.connectToServer();
    stopClient = () =>
      socket.close({ code: HOST_STOPPED_CLOSE_CODE, reason: HOST_STOPPED_CLOSE_REASON });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/auth/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      status: 200,
      json: {
        ...(await response.json()),
        authenticated: true,
        username: "reader",
        hostAuthorized: false,
        profileSettingsAvailable: true,
        profileSettings: saved,
      },
    });
  });
  await page.route("**/api/profile/settings", async (route) => {
    saved = (route.request().postDataJSON() as { settings: ProfileSettings }).settings;
    await route.fulfill({ json: { settings: saved } });
  });
  await page.goto("/");
  const { sectionId, betaId } = await seed(page);
  const { board } = await writeBoard(page, sectionId, betaId, "Operations");
  await page.reload();
  await openPage(page, "Beta");
  await pinBoard(page, "Operations");
  await home(page).click();
  await chooseOption(pinned(page).getByRole("combobox", { name: "Due" }), "Overdue");
  await expect
    .poll(() => saved.homeBoardPins)
    .toEqual([{ pageId: betaId, boardId: board.id, filter: { text: "", due: "overdue" } }]);
  await page.evaluate(() => localStorage.clear());
  stopClient = undefined;
  await page.reload();
  await expect(cardTitles(page)).toHaveText(["Operations urgent"]);
  const panel = await pinned(page).boundingBox();
  const changed = await page.getByRole("region", { name: "Recently changed" }).boundingBox();
  const favorites = await page.getByRole("region", { name: "Favorite pages" }).boundingBox();
  if (panel === null || changed === null || favorites === null) throw new Error("Missing panels");
  expect(changed.x).toBeGreaterThan(panel.x + panel.width - 1);
  expect(favorites.x).toBeGreaterThan(changed.x + changed.width - 1);
  await page.screenshot({ path: testInfo.outputPath("home-pinned-uwqhd.png") });
  await expect.poll(() => stopClient !== undefined).toBe(true);
  await stopClient!();
  await expect(cardTitles(page)).toHaveText(["Operations urgent"]);
  await expect(pinned(page).getByRole("button", { name: "Unpin" })).toBeDisabled();
  await expect(pinned(page).getByRole("combobox", { name: "Due" })).toBeDisabled();
  await expect(pinned(page).getByRole("checkbox", { name: "To do" })).toBeDisabled();
});
