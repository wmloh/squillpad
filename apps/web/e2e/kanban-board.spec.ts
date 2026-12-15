import type { BoardCanvasRecord } from "@squillpad/core-model";

import {
  canonicalPage,
  chooseMoreTool,
  expect,
  expectSaved,
  openNewPage,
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
