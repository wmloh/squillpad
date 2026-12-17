import {
  createBoardRecord,
  insertBoardCardDrafts,
  orderedBoardColumns,
  type BoardCanvasRecord,
} from "@squillpad/core-model";
import { randomUUID } from "node:crypto";

import {
  canonicalPage,
  chooseMoreTool,
  HOST,
  expect,
  expectSaved,
  openNavigation,
  openNewPage,
  pageApiPath,
  pageElements,
  reopenHost,
  test,
  type CanonicalPage,
  type Page,
} from "./support";

function savedBoard(canonical: CanonicalPage): BoardCanvasRecord | undefined {
  return canonical.canvas.find((record): record is BoardCanvasRecord => record.kind === "board");
}

function columnIdNamed(board: BoardCanvasRecord, name: string): string | undefined {
  return Object.entries(board.columns).find(([, column]) => column.name === name)?.[0];
}

function cardColumn(canonical: CanonicalPage, title: string): string | undefined {
  const board = savedBoard(canonical);
  if (board === undefined) return undefined;
  const card = Object.values(board.cards).find((candidate) => candidate.title === title);
  return card === undefined ? undefined : board.columns[card.columnId]?.name;
}

async function dragTo(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

const center = (box: { x: number; y: number; width: number; height: number }) => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

test("creates a board, edits and drags cards, undoes a move and promotes a card", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  const pages = page.locator(".page-list > li > .page-select");
  const pageCount = await pages.count();

  await chooseMoreTool(page, "Board");
  const board = page.locator(".canvas-element.kind-board");
  await expect(board).toHaveCount(1);
  await expect(board.getByRole("region")).toHaveCount(3);
  await expectSaved(page, (canonical) => savedBoard(canonical) !== undefined);

  // Several cards can be entered in a row; Escape closes the entry without an empty card.
  const todo = board.getByRole("region", { name: "Column To do" });
  await board.getByRole("button", { name: "Add card" }).first().click();
  const entry = board.getByRole("textbox", { name: "New card in To do" });
  await entry.fill("First card");
  await entry.press("Enter");
  await entry.fill("Second card");
  await entry.press("Enter");
  await entry.press("Escape");
  const cards = board.getByRole("article");
  await expect(cards).toHaveCount(2);
  await expect(todo).toBeVisible();

  const first = board.getByRole("article", { name: "Card First card" });
  await first.dblclick();
  const title = board.getByRole("textbox", { name: "Card title" });
  await title.fill("Renamed card");
  await title.press("Enter");
  await expect(board.getByRole("article", { name: "Card Renamed card" })).toBeVisible();
  await expectSaved(page, (canonical) => cardColumn(canonical, "Renamed card") === "To do");

  // Dragging a card onto another column moves it there and is one undo step.
  const second = board.getByRole("article", { name: "Card Second card" });
  const doing = board.getByRole("region", { name: "Column Doing" });
  const doingBox = (await doing.boundingBox())!;
  await dragTo(page, center((await second.boundingBox())!), {
    x: doingBox.x + doingBox.width / 2,
    y: doingBox.y + 80,
  });
  await expectSaved(page, (canonical) => cardColumn(canonical, "Second card") === "Doing");
  // The board stays where it was: dragging a card never moves the board itself.
  const before = savedBoard(await canonicalPage(page))!;
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expectSaved(page, (canonical) => cardColumn(canonical, "Second card") === "To do");
  expect(savedBoard(await canonicalPage(page))!.position).toEqual(before.position);
  expect(Object.keys(savedBoard(await canonicalPage(page))!.cards)).toHaveLength(2);

  // Promoting a card creates a linked page beside this one without leaving the board.
  const renamed = board.getByRole("article", { name: "Card Renamed card" });
  await renamed.hover();
  await renamed.locator('summary[aria-label="Card actions: Renamed card"]').click();
  await renamed.getByRole("button", { name: "Promote to new page" }).click();
  const link = renamed.getByRole("link", { name: "Renamed card" });
  await expect(link).toBeVisible();
  await expect(pages).toHaveCount(pageCount + 1);
  await expect(pageElements(page)).toHaveCount(1);
  await expectSaved(page, (canonical) => {
    const saved = savedBoard(canonical);
    return Object.values(saved?.cards ?? {}).some((card) => card.pageId !== undefined);
  });
  expect(columnIdNamed(savedBoard(await canonicalPage(page))!, "To do")).toBeDefined();

  await link.click();
  await expect(page.locator(".page-list > li.is-active")).toContainText("Renamed card");
  expect(errors).toEqual([]);
});

test("rescales the whole board with canvas handles and keeps card interactions working", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  await chooseMoreTool(page, "Board");
  const board = page.locator(".canvas-element.kind-board");
  await board.getByRole("button", { name: "Add card" }).first().click();
  const entry = board.getByRole("textbox", { name: "New card in To do" });
  await entry.fill("Scale me");
  await entry.press("Enter");
  await entry.press("Escape");
  const card = board.getByRole("article", { name: "Card Scale me" });
  await expectSaved(page, (canonical) => cardColumn(canonical, "Scale me") === "To do");
  const original = savedBoard(await canonicalPage(page))!;

  await board.click({ position: { x: 5, y: 5 } });
  const handle = board.getByRole("button", { name: "Resize board element", exact: true });
  await expect(handle).toBeVisible();
  const bounds = (await board.boundingBox())!;
  const cardBounds = (await card.boundingBox())!;
  const corner = center((await handle.boundingBox())!);
  await dragTo(page, corner, {
    x: corner.x - bounds.width / 4,
    y: corner.y - bounds.height / 4,
  });
  await expectSaved(page, (canonical) => (savedBoard(canonical)?.scale ?? 1) < 1);
  const resized = savedBoard(await canonicalPage(page))!;
  const scale = resized.scale!;
  expect(scale).toBeCloseTo(0.75, 2);
  expect(resized.position).toEqual(original.position);
  expect((await board.boundingBox())!.height / bounds.height).toBeCloseTo(scale, 2);
  expect((await card.boundingBox())!.width / cardBounds.width).toBeCloseTo(scale, 2);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expectSaved(page, (canonical) => (savedBoard(canonical)?.scale ?? 1) === 1);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expectSaved(page, (canonical) => savedBoard(canonical)?.scale === scale);

  await reopenHost(page.request);
  await page.reload();
  const content = board.locator(".kanban-board");
  await expect(content).toBeVisible();
  expect(
    await content.evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).a),
  ).toBeCloseTo(scale, 5);
  const doing = (await board.getByRole("region", { name: "Column Doing" }).boundingBox())!;
  await dragTo(page, center((await card.boundingBox())!), {
    x: doing.x + doing.width / 2,
    y: doing.y + 60,
  });
  await expectSaved(page, (canonical) => cardColumn(canonical, "Scale me") === "Doing");

  const scaledBounds = (await board.boundingBox())!;
  await dragTo(page, center((await card.boundingBox())!), {
    x: scaledBounds.x + scaledBounds.width + 120,
    y: scaledBounds.y + 60,
  });
  const note = page.locator(".canvas-element.kind-markdown");
  await expect(note).toContainText("Scale me");
  const noteBounds = (await note.boundingBox())!;
  const done = board.getByRole("region", { name: "Column Done" });
  const doneBounds = (await done.boundingBox())!;
  await dragTo(
    page,
    { x: noteBounds.x + 30, y: noteBounds.y + 12 },
    { x: doneBounds.x + doneBounds.width / 2, y: doneBounds.y + 60 },
  );
  await expect(note).toHaveCount(0);
  await expectSaved(page, (canonical) => cardColumn(canonical, "Scale me") === "Done");

  await page.locator(".theme-toggle").click();
  await board.click({ position: { x: 5, y: 5 } });
  await expect(handle).toBeVisible();
  await handle.focus();
  await expect(handle).toBeFocused();
  const darkBounds = (await board.boundingBox())!;
  const darkCorner = center((await handle.boundingBox())!);
  await dragTo(page, darkCorner, {
    x: darkCorner.x + darkBounds.width / 3,
    y: darkCorner.y + darkBounds.height / 3,
  });
  await expectSaved(page, (canonical) => (savedBoard(canonical)?.scale ?? 0) > scale);
});

test("adds opt-in card details, shows them as chips and keeps notes with the card", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/");
  await openNewPage(page);
  await chooseMoreTool(page, "Board");
  const board = page.locator(".canvas-element.kind-board");
  await board.getByRole("button", { name: "Add card" }).first().click();
  const entry = board.getByRole("textbox", { name: "New card in To do" });
  await entry.fill("Plan");
  await entry.press("Enter");
  await entry.press("Escape");
  const card = board.getByRole("article", { name: "Card Plan" });
  const savedCard = (canonical: CanonicalPage) =>
    Object.entries(savedBoard(canonical)?.cards ?? {})[0];
  // A new card is a title only.
  await expectSaved(page, (canonical) => {
    const entryValue = savedCard(canonical);
    return (
      entryValue !== undefined &&
      Object.keys(entryValue[1]).sort().join() === "columnId,order,title"
    );
  });
  const plainHeight = (await card.boundingBox())!.height;

  // The popover opens from its trigger, shows only added fields and closes on Escape.
  await card.hover();
  const trigger = card.locator('summary[aria-label="Card details: Plan"]');
  await trigger.click();
  const panel = card.getByRole("group", { name: "Details for Plan" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("No details yet.", { exact: false })).toBeVisible();
  await expect(panel.locator(".kanban-detail")).toHaveCount(0);
  await panel.press("Escape");
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  const addDetail = async (name: string) => {
    await panel.locator('summary[title="Add detail"]').click();
    await panel.getByRole("button", { name, exact: true }).click();
  };
  await addDetail("Due date");
  await panel.getByRole("textbox", { name: "Due date" }).fill("2020-01-02");
  await addDetail("Checklist");
  const newItem = panel.getByRole("textbox", { name: "New checklist item" });
  await newItem.fill("Draft");
  await newItem.press("Enter");
  await newItem.fill("Review");
  await newItem.press("Enter");
  await panel.getByRole("checkbox", { name: "Done: Draft" }).check();
  await addDetail("Labels");
  const labelName = panel.getByRole("textbox", { name: "New label name" });
  await labelName.fill("Bug");
  await labelName.press("Enter");
  await expect(panel.getByRole("button", { name: "Bug", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await addDetail("Assignee");
  const assignee = panel.getByRole("combobox", { name: "Assignee" });
  await assignee.fill("Ada Lovelace");
  await assignee.press("Enter");
  await addDetail("Notes");
  await panel.getByRole("textbox", { name: "Notes in Markdown" }).fill("Ship **soon**");
  await panel.getByRole("button", { name: "Done", exact: true }).click();
  await expect(panel.locator("strong", { hasText: "soon" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Add detail" })).toHaveCount(0);
  await expect(panel.locator('summary[title="Add detail"]')).toBeVisible();

  await expectSaved(page, (canonical) => {
    const [id, saved] = savedCard(canonical) ?? [];
    return (
      saved?.due === "2020-01-02" &&
      Object.values(saved.checklist ?? {}).filter((item) => item.done).length === 1 &&
      Object.keys(saved.labels ?? {}).length === 1 &&
      saved.assignee === "Ada Lovelace" &&
      saved.notes === true &&
      canonical.markdown[id!] === "Ship **soon**"
    );
  });

  // Outside interaction dismisses the popover; filled fields show as compact chips.
  await page.mouse.click(40, 700);
  await expect(panel).toBeHidden();
  await expect(card.locator(".kanban-chip.is-due.is-overdue")).toBeVisible();
  await expect(card.locator(".kanban-chip.is-checklist")).toHaveText(/1\/2/);
  // Compact cards keep one chip row; details that do not fit are counted.
  await expect(card.locator(".kanban-chip.is-more")).toHaveText(/\+2/);
  await expect(card.locator(".kanban-chip.is-assignee")).toHaveCount(0);
  await expect(card.locator(".kanban-chip.is-label .kanban-chip__text")).toHaveCount(0);
  const compactHeight = (await card.boundingBox())!.height;
  expect(compactHeight).toBeGreaterThan(plainHeight);

  // The detailed density shows full text and is stored on the board.
  await board.getByRole("button", { name: "Detailed" }).click();
  await expect(card.locator(".kanban-chip.is-label")).toContainText("Bug");
  await expect(card.locator(".kanban-chip.is-assignee")).toContainText("Ada Lovelace");
  await expectSaved(page, (canonical) => savedBoard(canonical)?.density === "detailed");

  // Details and notes survive a host restart from canonical files.
  await reopenHost(page.request);
  await page.reload();
  const reloaded = page.locator(".canvas-element.kind-board").getByRole("article", {
    name: "Card Plan",
  });
  await expect(reloaded.locator(".kanban-chip.is-notes")).toBeVisible();
  await expect(reloaded.locator(".kanban-chip.is-label")).toContainText("Bug");

  // Removing notes removes their Markdown file with the flag.
  await reloaded.hover();
  await reloaded.locator('summary[aria-label="Card details: Plan"]').click();
  await reloaded.getByRole("button", { name: "Remove notes" }).click();
  await expectSaved(page, (canonical) => {
    const [id, saved] = savedCard(canonical) ?? [];
    return saved?.notes === undefined && canonical.markdown[id!] === undefined;
  });
  expect(errors).toEqual([]);
});

test("limits columns, filters cards, moves content between board and canvas and lists due cards", async ({
  page,
}) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  await chooseMoreTool(page, "Board");
  const board = page.locator(".canvas-element.kind-board");
  await board.getByRole("button", { name: "Add card" }).first().click();
  const entry = board.getByRole("textbox", { name: "New card in To do" });
  for (const title of ["Alpha", "Beta task", "Gamma"]) {
    await entry.fill(title);
    await entry.press("Enter");
  }
  await entry.press("Escape");
  const cards = board.getByRole("article");
  await expect(cards).toHaveCount(3);

  // A WIP limit below the card count marks the column; the Done mark moves between columns.
  const todo = board.getByRole("region", { name: "Column To do" });
  const columnMenu = async (name: string, action: string) => {
    const column = board.getByRole("region", { name: `Column ${name}` });
    await column.locator(`summary[aria-label="Column actions: ${name}"]`).click();
    await column.getByRole("button", { name: action, exact: true }).click();
  };
  await columnMenu("To do", "Set WIP limit…");
  const limit = board.getByRole("spinbutton", { name: "Work-in-progress limit for To do" });
  await limit.fill("2");
  await limit.press("Enter");
  await expect(todo).toHaveClass(/is-over-limit/);
  await expect(todo.locator(".kanban-column__count")).toHaveText("3/2");
  await columnMenu("Done", "Mark as Done column");
  await expect(board.getByRole("region", { name: "Column Done" })).toHaveClass(/is-done/);
  await expectSaved(page, (canonical) => {
    const saved = savedBoard(canonical);
    const columns = Object.values(saved?.columns ?? {});
    return (
      columns.find((column) => column.name === "To do")?.wipLimit === 2 &&
      columns.find((column) => column.name === "Done")?.done === true
    );
  });

  // The filter only dims cards, counts matches and is never saved.
  await board.locator("summary", { hasText: "Filter" }).click();
  await board.getByRole("searchbox", { name: "Text" }).fill("beta");
  await expect(board.locator(".kanban-card.is-filtered-out")).toHaveCount(2);
  await expect(board.locator(".kanban-filter__count")).toHaveText("1/3");
  await expect(todo.locator(".kanban-column__count")).toHaveText("1 of 3");
  await board.screenshot({ path: "test-results/kanban-board-workflow.png" });
  await board.getByRole("button", { name: "Clear filter" }).click();
  await expect(board.locator(".kanban-card.is-filtered-out")).toHaveCount(0);

  // Dragging a card off the board leaves a Markdown note there, undone in one step.
  const boardBox = (await board.boundingBox())!;
  const gamma = board.getByRole("article", { name: "Card Gamma" });
  await dragTo(page, center((await gamma.boundingBox())!), {
    x: boardBox.x + boardBox.width + 120,
    y: boardBox.y + 60,
  });
  const notes = page.locator(".canvas-element.kind-markdown");
  await expect(notes).toHaveCount(1);
  await expect(notes).toContainText("Gamma");
  await expect(cards).toHaveCount(2);
  await expectSaved(
    page,
    (canonical) =>
      Object.keys(savedBoard(canonical)?.cards ?? {}).length === 2 &&
      Object.values(canonical.markdown).some((source) => source === "- [ ] Gamma"),
  );
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(notes).toHaveCount(0);
  await expect(cards).toHaveCount(3);

  // A Markdown block dropped on a column becomes a card with the rest as notes.
  const canvasBox = (await canvas.boundingBox())!;
  await page.getByRole("button", { name: "Text", exact: true }).click();
  await page.mouse.click(canvasBox.x + 60, boardBox.y + boardBox.height + 60);
  await page.keyboard.insertText("## Plan launch\n\nInvite the team");
  await page.getByRole("button", { name: "Close Markdown editor", exact: true }).click();
  await expect(notes).toHaveCount(1);
  const doing = board.getByRole("region", { name: "Column Doing" });
  const doingBox = (await doing.boundingBox())!;
  const blockBox = (await notes.boundingBox())!;
  await page.mouse.move(blockBox.x + 30, blockBox.y + 12);
  await page.mouse.down();
  await page.mouse.move(doingBox.x + doingBox.width / 2, doingBox.y + 70, { steps: 12 });
  await expect(doing).toHaveClass(/is-drop-target/);
  await page.mouse.up();
  await expect(notes).toHaveCount(0);
  const plan = doing.page().locator(".kanban-card", { hasText: "Plan launch" });
  await expect(plan).toBeVisible();
  await expect(plan.locator(".kanban-chip.is-notes")).toHaveCount(1);
  await expectSaved(page, (canonical) => {
    const entryValue = Object.entries(savedBoard(canonical)?.cards ?? {}).find(
      ([, card]) => card.title === "Plan launch",
    );
    return entryValue !== undefined && canonical.markdown[entryValue[0]] === "Invite the team";
  });

  // Dropped text makes one card per open task line.
  await doing.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const data = new DataTransfer();
    data.setData("text/plain", "Notes\n- [ ] Call Sam\n- [x] Old\n- [ ] Book room");
    const init = {
      bubbles: true,
      cancelable: true,
      dataTransfer: data,
      clientX: rect.left + rect.width / 2,
      clientY: rect.bottom - 20,
    };
    element.dispatchEvent(new DragEvent("dragover", init));
    element.dispatchEvent(new DragEvent("drop", init));
  });
  await expect(doing.page().locator(".kanban-card", { hasText: "Call Sam" })).toBeVisible();
  await expect(cards).toHaveCount(6);
  await expectSaved(page, (canonical) => cardColumn(canonical, "Book room") === "Doing");

  // An overdue card outside the Done column is listed on Home and jumps back to its board.
  const alpha = board.getByRole("article", { name: "Card Alpha" });
  await alpha.hover();
  await alpha.locator('summary[aria-label="Card details: Alpha"]').click();
  const panel = alpha.getByRole("group", { name: "Details for Alpha" });
  await panel.locator('summary[title="Add detail"]').click();
  await panel.getByRole("button", { name: "Due date", exact: true }).click();
  await panel.getByRole("textbox", { name: "Due date" }).fill("2020-01-02");
  await panel.press("Escape");
  await expectSaved(page, (canonical) =>
    Object.values(savedBoard(canonical)?.cards ?? {}).some((card) => card.due === "2020-01-02"),
  );
  await openNavigation(page);
  await page.locator(".navigation-home__button").click();
  const due = page.getByRole("region", { name: "Due cards", exact: true });
  await expect(due.locator(".notebook-home__card-title")).toHaveText(["Alpha"]);
  await expect(due.locator(".notebook-home__due-state")).toHaveClass(/is-overdue/);
  await page.screenshot({ path: "test-results/kanban-home-due-cards.png" });
  await due.locator(".notebook-home__card").click();
  await expect(
    page.locator(".canvas-element.kind-board .kanban-card.is-revealed", { hasText: "Alpha" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Switch to dark mode", exact: true }).click();
  await expect(page.locator(".notebook-app")).toHaveAttribute("data-theme", "dark");
  await page.waitForTimeout(600);
  await page
    .locator(".canvas-element.kind-board")
    .screenshot({ path: "test-results/kanban-board-workflow-dark.png" });
  expect(errors).toEqual([]);
});

test("renders and filters a 1000-card board within interactive time at UWQHD", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/");
  const canvas = await openNewPage(page);
  let board = createBoardRecord(randomUUID(), { x: 0, y: 0 }, randomUUID);
  orderedBoardColumns(board).forEach(([columnId], column) => {
    const drafts = Array.from({ length: column === 2 ? 332 : 334 }, (_, index) => {
      const title = `Card ${column}-${index}${index % 50 === 0 ? " release" : ""}`;
      return [randomUUID(), { title }] as const;
    });
    board = insertBoardCardDrafts(board, columnId, 0, drafts);
  });
  const response = await page.request.put(`${HOST}${pageApiPath(page)}`, {
    data: { canvas: [board], markdown: {} },
  });
  expect(response).toBeOK();

  const started = Date.now();
  await page.reload();
  const cards = page.locator(".canvas-element.kind-board .kanban-card");
  await expect(cards).toHaveCount(1000, { timeout: 15_000 });
  const loadMs = Date.now() - started;
  // The opening fit shows the whole tall board at low zoom, where cards are plain bars.
  await expect(page.locator(".kanban-card.is-bar")).toHaveCount(1000);

  // Wheel zoom over the cards reaches the canvas; zooming at the board's corner keeps its header
  // in view, and the filter then dims every non-matching card in one pass.
  const boardBox = (await page.locator(".canvas-element.kind-board").boundingBox())!;
  const canvasBox = (await canvas.boundingBox())!;
  await page.mouse.move(boardBox.x + 8, Math.max(boardBox.y, canvasBox.y + 120) + 8);
  await page.keyboard.down("Control");
  let zoomMs = 0;
  for (let step = 0; step < 40; step += 1) {
    const stepStarted = Date.now();
    await page.mouse.wheel(0, -200);
    const zoom = Number.parseInt((await page.getByLabel("Zoom level").textContent()) ?? "0", 10);
    zoomMs = Math.max(zoomMs, Date.now() - stepStarted);
    if (zoom >= 60) break;
  }
  await page.keyboard.up("Control");
  // Space with the wheel pans over the cards until the board header is in view.
  const filter = page.locator(".canvas-element.kind-board summary", { hasText: "Filter" });
  await expect(filter).toBeVisible();
  await page.keyboard.down("Space");
  for (let step = 0; step < 20; step += 1) {
    if ((await filter.boundingBox())!.y > canvasBox.y + 80) break;
    await page.mouse.wheel(0, -300);
  }
  await page.keyboard.up("Space");
  await filter.click();
  const filterStarted = Date.now();
  await page
    .locator(".canvas-element.kind-board")
    .getByRole("searchbox", { name: "Text", exact: true })
    .fill("release");
  await expect(page.locator(".kanban-card.is-filtered-out")).toHaveCount(979);
  const filterMs = Date.now() - filterStarted;
  test.info().annotations.push({
    type: "large board",
    description: `load ${loadMs} ms, slowest zoom step ${zoomMs} ms, filter ${filterMs} ms`,
  });
  expect(loadMs).toBeLessThan(10_000);
  expect(filterMs).toBeLessThan(2_000);
  expect(zoomMs).toBeLessThan(1_000);
});
