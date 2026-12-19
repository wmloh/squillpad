import { describe, expect, it } from "vitest";

import {
  markdownSourceIds,
  validateCanvasRecord,
  validateCanvasRecords,
  type BoardCanvasRecord,
} from "./canonical-format.js";
import { duplicateElements, elementBounds } from "./canvas-elements.js";
import {
  addBoardCard,
  addBoardChecklistItem,
  addBoardColumn,
  addBoardLabel,
  boardCardChipRows,
  boardCardHeight,
  boardDueState,
  boardColumnCards,
  deleteBoardCard,
  deleteBoardChecklistItem,
  deleteBoardLabel,
  formatBoardDate,
  setBoardCardDetail,
  setBoardDensity,
  toggleBoardCardLabel,
  updateBoardChecklistItem,
  updateBoardLabel,
  BOARD_CARD_CONTENT_WIDTH,
  BOARD_CHIP_ROW_HEIGHT,
  boardLayout,
  boardMarkdown,
  createBoardRecord,
  deleteBoardColumn,
  moveBoardCard,
  moveBoardColumn,
  moveBoardLabel,
  orderedBoardColumns,
  orderedBoardLabels,
  orderKeyBetween,
  spreadOrderKeys,
  wrapBoardCardTitle,
  BOARD_CARD_MAX_LINES,
} from "./kanban-board.js";
import { linearizeMarkdownBlocks } from "./markdown-interoperability.js";

let counter = 0;
const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
const BOARD_ID = "723e4567-e89b-42d3-a456-426614174007";
const PAGE_ID = "823e4567-e89b-42d3-a456-426614174008";

function board(): BoardCanvasRecord {
  counter = 0;
  return createBoardRecord(BOARD_ID, { x: 10, y: 20 }, nextId);
}

const columnIds = (record: BoardCanvasRecord) => orderedBoardColumns(record).map(([id]) => id);
const cardTitles = (record: BoardCanvasRecord, columnId: string) =>
  boardColumnCards(record, columnId).map(([, card]) => card.title);

describe("Kanban boards", () => {
  it("validates boards and rejects malformed columns, cards and order keys", () => {
    const valid = addBoardCard(board(), columnIds(board())[0]!, nextId(), "Write spec");
    expect(validateCanvasRecord(valid).success).toBe(true);
    const [columnId] = columnIds(valid);
    const [cardId] = Object.keys(valid.cards);
    const invalid = [
      { ...valid, width: 100 },
      { ...valid, columns: { "not-a-uuid": { name: "A", order: "V" } } },
      { ...valid, columns: { [columnId!]: { name: "A", order: "V0" } } },
      { ...valid, cards: { [cardId!]: { columnId, order: "V", title: 3 } } },
      { ...valid, cards: { [cardId!]: { columnId, order: "V", title: "x", pageId: "page" } } },
      { ...valid, cards: { [cardId!]: { columnId, order: "V", title: "x", due: "today" } } },
    ];
    for (const record of invalid) expect(validateCanvasRecord(record).success).toBe(false);
    // A card left behind by a concurrent column deletion stays valid and shows in the first column.
    const orphan = {
      ...valid,
      cards: { [cardId!]: { ...valid.cards[cardId!]!, columnId: PAGE_ID } },
    };
    expect(validateCanvasRecord(orphan).success).toBe(true);
    expect(cardTitles(orphan, columnId!)).toEqual(["Write spec"]);
  });

  it("generates order keys between neighbors and spreads keys evenly", () => {
    const keys = ["V"];
    for (let index = 0; index < 40; index += 1) keys.unshift(orderKeyBetween(undefined, keys[0]));
    for (let index = 0; index < 40; index += 1) keys.push(orderKeyBetween(keys.at(-1)));
    const middle = orderKeyBetween("a", "a1");
    expect([...keys].sort()).toEqual(keys);
    expect(middle > "a" && middle < "a1").toBe(true);
    expect(() => orderKeyBetween("b", "a")).toThrow();
    const spread = spreadOrderKeys(100);
    expect(new Set(spread).size).toBe(100);
    expect([...spread].sort()).toEqual(spread);
    expect(spread.every((key) => !key.endsWith("0") && key.length <= 3)).toBe(true);
  });

  it("adds, moves and reorders cards and columns", () => {
    let record = board();
    const [todo, doing, done] = columnIds(record);
    const [a, b, c] = [nextId(), nextId(), nextId()];
    record = addBoardCard(record, todo!, a, "A");
    record = addBoardCard(record, todo!, b, "B");
    record = addBoardCard(record, todo!, c, "C");
    expect(cardTitles(record, todo!)).toEqual(["A", "B", "C"]);

    const moved = moveBoardCard(record, c, todo!, 0);
    expect(cardTitles(moved, todo!)).toEqual(["C", "A", "B"]);
    // Only the moved card changes, so a concurrent edit to another card still merges.
    expect(moved.cards[a]).toBe(record.cards[a]);
    expect(moveBoardCard(record, b, todo!, 1)).toBe(record);

    record = moveBoardCard(record, a, doing!, 0);
    expect(cardTitles(record, todo!)).toEqual(["B", "C"]);
    expect(cardTitles(record, doing!)).toEqual(["A"]);

    // Cards sharing a key after concurrent inserts are renumbered when one is placed between them.
    const tied = {
      ...record,
      cards: {
        ...record.cards,
        [b]: { ...record.cards[b]!, order: "V" },
        [c]: { ...record.cards[c]!, order: "V" },
      },
    };
    const between = moveBoardCard(tied, a, todo!, 1);
    expect(cardTitles(between, todo!)).toEqual(["B", "A", "C"]);
    expect(validateCanvasRecord(between).success).toBe(true);

    record = moveBoardColumn(record, done!, -1);
    expect(columnIds(record)).toEqual([todo, done, doing]);
    record = addBoardColumn(record, nextId(), "Later");
    expect(orderedBoardColumns(record).map(([, column]) => column.name)).toEqual([
      "To do",
      "Done",
      "Doing",
      "Later",
    ]);
    record = deleteBoardColumn(record, doing!);
    expect(record.cards[a]).toBeUndefined();
    expect(Object.keys(record.columns)).toHaveLength(3);
    const single = Object.keys(record.columns)
      .slice(1)
      .reduce((current, id) => deleteBoardColumn(current, id), record);
    expect(deleteBoardColumn(single, columnIds(single)[0]!)).toBe(single);
  });

  it("derives a deterministic layout that grows with the tallest column", () => {
    const empty = board();
    const [todo] = columnIds(empty);
    const tall = [1, 2, 3, 4, 5].reduce(
      (current, index) =>
        addBoardCard(current, todo!, nextId(), `Card ${index} `.repeat(index * 4)),
      empty,
    );
    const emptyLayout = boardLayout(empty);
    const tallLayout = boardLayout(tall);
    expect(tallLayout.width).toBe(emptyLayout.width);
    expect(tallLayout.height).toBeGreaterThan(emptyLayout.height);
    expect(
      tallLayout.columns.every((column) => column.height === tallLayout.columns[0]!.height),
    ).toBe(true);
    const cards = tallLayout.columns[0]!.cards;
    cards.slice(1).forEach((card, index) => {
      expect(card.y).toBeGreaterThan(cards[index]!.y + cards[index]!.height);
    });
    expect(boardLayout({ ...tall })).toEqual(tallLayout);
    expect(elementBounds(tall)).toEqual({
      x: 10,
      y: 20,
      width: tallLayout.width,
      height: tallLayout.height,
    });
    expect(wrapBoardCardTitle("word ".repeat(200))).toHaveLength(BOARD_CARD_MAX_LINES);
    expect(wrapBoardCardTitle("x".repeat(60))).toEqual([
      "x".repeat(26),
      "x".repeat(26),
      "x".repeat(8),
    ]);
  });

  it("duplicates boards with fresh column and card IDs", () => {
    const record = addBoardCard(board(), columnIds(board())[1]!, nextId(), "Copied");
    const result = duplicateElements([record], new Set([BOARD_ID]), nextId);
    const copy = result.elements.find((element) => element.id !== BOARD_ID) as BoardCanvasRecord;
    expect(Object.keys(copy.columns).some((id) => id in record.columns)).toBe(false);
    expect(Object.keys(copy.cards).some((id) => id in record.cards)).toBe(false);
    expect(cardTitles(copy, columnIds(copy)[1]!)).toEqual(["Copied"]);
    expect(validateCanvasRecord(copy).success).toBe(true);
  });

  it("exports boards as Markdown in reading order with linked pages", () => {
    let record = board();
    const [todo] = columnIds(record);
    const card = nextId();
    record = addBoardCard(record, todo!, card, "Plan\nlaunch");
    record = {
      ...record,
      cards: { ...record.cards, [card]: { ...record.cards[card]!, pageId: PAGE_ID } },
    };
    expect(boardMarkdown(record, (id) => (id === PAGE_ID ? "Launch" : undefined))).toBe(
      "## Board\n\n### To do\n\n- Plan launch ([[Launch]])\n\n### Doing\n\n_Empty_\n\n### Done\n\n_Empty_",
    );
    const note = {
      id: "923e4567-e89b-42d3-a456-426614174009",
      kind: "markdown" as const,
      position: [0, 0] as const,
      z: 1,
      width: 100,
      height: 100,
      source: "markdown/923e4567-e89b-42d3-a456-426614174009.md",
    };
    expect(linearizeMarkdownBlocks([record, note], { [note.id]: "Intro" })).toMatch(
      /^Intro\n\n## Board/,
    );
  });

  it("keeps new cards title-only and validates every detail field", () => {
    const [todo] = columnIds(board());
    const cardId = nextId();
    const plain = addBoardCard(board(), todo!, cardId, "Plain");
    expect(Object.keys(plain.cards[cardId]!).sort()).toEqual(["columnId", "order", "title"]);
    expect(plain.labels).toBeUndefined();
    expect(plain.density).toBeUndefined();
    expect(boardCardHeight(plain.cards[cardId]!, plain)).toBe(
      boardCardHeight(plain.cards[cardId]!),
    );

    const labelId = nextId();
    const itemId = nextId();
    let detailed = addBoardLabel(plain, labelId, { name: "Bug", color: "#d94848" });
    detailed = toggleBoardCardLabel(detailed, cardId, labelId);
    detailed = addBoardChecklistItem(detailed, cardId, itemId, "Write tests");
    for (const [field, value] of [
      ["due", "2026-02-28"],
      ["priority", "5"],
      ["assignee", "Ada"],
      ["color", "#2f80d1"],
      ["estimate", 3],
      ["notes", true],
    ] as const) {
      detailed = setBoardCardDetail(detailed, cardId, field, value);
    }
    detailed = setBoardDensity(detailed, "detailed");
    expect(validateCanvasRecord(detailed).success).toBe(true);

    const card = detailed.cards[cardId]!;
    const withCard = (change: Record<string, unknown>) => ({
      ...detailed,
      cards: { [cardId]: { ...card, ...change } },
    });
    const invalid = [
      withCard({ due: "2026-02-30" }),
      withCard({ priority: "urgent" }),
      withCard({ labels: { [labelId]: false } }),
      withCard({ assignee: "x".repeat(101) }),
      withCard({ checklist: { [itemId]: { text: "x", done: "no", order: "V" } } }),
      withCard({ color: "red" }),
      withCard({ estimate: -1 }),
      withCard({ notes: false }),
      withCard({ owner: "Ada" }),
      { ...detailed, density: "compact" },
      { ...detailed, labels: { [labelId]: { name: "Bug", color: "#d94848", order: "" } } },
      { ...detailed, labels: { [labelId]: { name: "Bug", color: "#d94848", rank: 1 } } },
    ];
    for (const record of invalid) expect(validateCanvasRecord(record).success).toBe(false);

    // Removing a field removes its key, so the card can return to title-only.
    const cleared = (
      ["due", "priority", "labels", "assignee", "checklist", "color", "estimate", "notes"] as const
    ).reduce((current, field) => setBoardCardDetail(current, cardId, field, undefined), detailed);
    expect(Object.keys(cleared.cards[cardId]!).sort()).toEqual(["columnId", "order", "title"]);
  });

  it("stores card notes as page Markdown sources keyed by card ID", () => {
    const [todo] = columnIds(board());
    const cardId = nextId();
    const record = setBoardCardDetail(
      addBoardCard(board(), todo!, cardId, "Notes"),
      cardId,
      "notes",
      true,
    );
    const block = {
      id: "023e4567-e89b-42d3-a456-426614174000",
      kind: "markdown" as const,
      position: [0, 0] as const,
      z: 1,
      width: 100,
      height: 100,
      source: "markdown/023e4567-e89b-42d3-a456-426614174000.md",
    };
    expect(markdownSourceIds([record, block])).toEqual([block.id, cardId].sort());
    expect(markdownSourceIds([deleteBoardCard(record, cardId)])).toEqual([]);
    // A note ID must not collide with another object's Markdown file.
    expect(validateCanvasRecords([record, { ...block, id: cardId }]).success).toBe(false);

    const result = duplicateElements([record], new Set([BOARD_ID]), nextId);
    const copy = result.elements.find((element) => element.id !== BOARD_ID) as BoardCanvasRecord;
    const [copiedCardId] = Object.keys(copy.cards);
    expect(copy.cards[copiedCardId!]!.notes).toBe(true);
    expect(result.sourceIds.get(copiedCardId!)).toBe(cardId);
  });

  it("edits labels and checklists by ID and cleans up removed labels", () => {
    const [todo] = columnIds(board());
    const [cardId, other, bug, docs, item] = [nextId(), nextId(), nextId(), nextId(), nextId()];
    let record = addBoardCard(addBoardCard(board(), todo!, cardId, "A"), todo!, other, "B");
    record = addBoardLabel(record, bug, { name: "Bug", color: "#d94848" });
    record = addBoardLabel(record, docs, { name: "Docs", color: "#2f80d1" });
    record = toggleBoardCardLabel(record, cardId, bug);
    record = toggleBoardCardLabel(record, cardId, docs);
    record = toggleBoardCardLabel(record, other, bug);
    expect(toggleBoardCardLabel(record, cardId, nextId())).toBe(record);

    // Labels keep one board-wide order: new ones go last, and moves reorder every card's chips.
    const alpha = nextId();
    const names = (value: BoardCanvasRecord) =>
      orderedBoardLabels(value).map(([, label]) => label.name);
    let ordered = addBoardLabel(record, alpha, { name: "Alpha", color: "#3f9e4d" });
    expect(names(ordered)).toEqual(["Bug", "Docs", "Alpha"]);
    ordered = moveBoardLabel(ordered, alpha, 0);
    expect(names(ordered)).toEqual(["Alpha", "Bug", "Docs"]);
    expect(moveBoardLabel(ordered, alpha, 0)).toBe(ordered);
    expect(names(updateBoardLabel(ordered, alpha, { name: "Zed", color: "#3f9e4d" }))).toEqual([
      "Zed",
      "Bug",
      "Docs",
    ]);
    expect(validateCanvasRecord(ordered).success).toBe(true);
    // Boards saved before labels had an order sort by name until a label is moved.
    const legacy = {
      ...ordered,
      labels: Object.fromEntries(
        Object.entries(ordered.labels!).map(([id, { name, color }]) => [id, { name, color }]),
      ),
    };
    expect(names(legacy)).toEqual(["Alpha", "Bug", "Docs"]);
    const moved = moveBoardLabel(legacy, docs, 1);
    expect(names(moved)).toEqual(["Alpha", "Docs", "Bug"]);
    expect(Object.values(moved.labels!).every((label) => label.order !== undefined)).toBe(true);

    record = deleteBoardLabel(record, bug);
    expect(record.cards[cardId]!.labels).toEqual({ [docs]: true });
    expect(record.cards[other]!.labels).toBeUndefined();
    expect(Object.keys(record.labels!)).toEqual([docs]);
    expect(deleteBoardLabel(record, docs).labels).toBeUndefined();

    record = addBoardChecklistItem(record, cardId, item, "Draft");
    const second = nextId();
    record = addBoardChecklistItem(record, cardId, second, "Review");
    record = updateBoardChecklistItem(record, cardId, item, { done: true });
    const rows = boardCardChipRows(record, record.cards[cardId]!);
    expect(rows.flat().find((chip) => chip.kind === "checklist")?.text).toBe("1/2");
    record = deleteBoardChecklistItem(record, cardId, item);
    record = deleteBoardChecklistItem(record, cardId, second);
    expect(record.cards[cardId]!.checklist).toBeUndefined();
  });

  it("lays out card chips by density and grows card height deterministically", () => {
    const [todo] = columnIds(board());
    const cardId = nextId();
    let record = addBoardCard(board(), todo!, cardId, "Chips");
    const plainHeight = boardCardHeight(record.cards[cardId]!, record);
    for (let index = 0; index < 14; index += 1) {
      const id = nextId();
      record = addBoardLabel(record, id, { name: `L${index}`, color: "#3f9e4d" });
      record = toggleBoardCardLabel(record, cardId, id);
    }
    record = setBoardCardDetail(record, cardId, "due", "2026-12-15");
    record = setBoardCardDetail(record, cardId, "assignee", "Grace Hopper");
    const card = () => record.cards[cardId]!;

    const compact = boardCardChipRows(record, card());
    expect(compact.map((row) => row.map((chip) => chip.kind))).toEqual([
      ["due", "assignee"],
      expect.arrayContaining(["label", "more"]),
    ]);
    expect(compact[1]!.at(-1)?.kind).toBe("more");
    expect(boardCardHeight(card(), record)).toBe(plainHeight + 2 * BOARD_CHIP_ROW_HEIGHT);

    record = setBoardDensity(record, "detailed");
    const detailed = boardCardChipRows(record, card());
    expect(detailed.length).toBeGreaterThan(1);
    expect(detailed.length).toBeLessThanOrEqual(4);
    for (const row of detailed) {
      const last = row.at(-1)!;
      expect(last.x + last.width).toBeLessThanOrEqual(BOARD_CARD_CONTENT_WIDTH);
    }
    const avatar = detailed[0]!.find((chip) => chip.kind === "assignee")!;
    expect(avatar.text).toBe("GH");
    expect(avatar.x + avatar.width).toBe(BOARD_CARD_CONTENT_WIDTH);
    expect(detailed.flat().some((chip) => chip.text === "L7")).toBe(true);
    expect(boardCardHeight(card(), record)).toBe(
      plainHeight + detailed.length * BOARD_CHIP_ROW_HEIGHT,
    );
    expect(boardLayout(record).columns[0]!.cards[0]!.height).toBe(boardCardHeight(card(), record));
    expect(setBoardDensity(record, "compact").density).toBeUndefined();
  });

  it("puts task metadata first, the assignee avatar on the right and labels last", () => {
    const [todo] = columnIds(board());
    const cardId = nextId();
    const labelId = nextId();
    let record = addBoardCard(board(), todo!, cardId, "Task");
    record = setBoardCardDetail(record, cardId, "priority", "5");
    record = setBoardCardDetail(record, cardId, "estimate", 3);
    record = addBoardChecklistItem(record, cardId, nextId(), "Subtask");
    record = addBoardLabel(record, labelId, { name: "Bug", color: "#d94848" });
    record = toggleBoardCardLabel(record, cardId, labelId);
    record = setBoardCardDetail(record, cardId, "assignee", "Ada Lovelace");
    record = setBoardCardDetail(record, cardId, "due", "2026-12-17");
    record = setBoardCardDetail(record, cardId, "notes", true);

    const rows = boardCardChipRows(record, record.cards[cardId]!);
    expect(rows.map((row) => row.map((chip) => chip.kind))).toEqual([
      ["priority", "estimate", "checklist", "due", "notes", "assignee"],
      ["label"],
    ]);
    expect(rows[0]?.map((chip) => chip.text)).toEqual(["P5", "E3", "0/1", "Dec 17", "", "AL"]);
    const detailed = setBoardDensity(record, "detailed");
    const allChips = boardCardChipRows(detailed, detailed.cards[cardId]!).flat();
    expect(allChips.find((chip) => chip.kind === "notes")?.text).toBe("");
  });

  it("formats due dates without a locale and classifies them against today", () => {
    expect(formatBoardDate("2026-03-05")).toBe("Mar 5");
    expect(formatBoardDate("2026-03-05", true)).toBe("Mar 5, 2026");
    expect(boardDueState("2026-12-13", "2026-12-14")).toBe("overdue");
    expect(boardDueState("2026-12-14", "2026-12-14")).toBe("soon");
    expect(boardDueState("2026-12-16", "2026-12-14")).toBe("soon");
    expect(boardDueState("2026-12-17", "2026-12-14")).toBe("later");
    expect(boardDueState("2027-01-01", "2026-12-31")).toBe("soon");
  });
});
