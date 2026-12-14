import type { BoardCanvasRecord } from "@squillpad/core-model";

import {
  canonicalPage,
  chooseMoreTool,
  expect,
  expectSaved,
  openNewPage,
  pageElements,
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
