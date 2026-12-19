import { describe, expect, it } from "vitest";

import { validateCanvasRecord, type BoardCanvasRecord } from "./canonical-format.js";
import {
  addBoardCard,
  addBoardChecklistItem,
  addBoardLabel,
  boardColumnCards,
  boardColumnOverLimit,
  boardDoneColumnId,
  createBoardRecord,
  orderedBoardColumns,
  setBoardCardDetail,
  setBoardColumnWipLimit,
  setBoardDoneColumn,
  toggleBoardCardLabel,
  updateBoardCardComment,
  updateBoardChecklistItem,
  orderedBoardChecklist,
} from "./kanban-board.js";
import {
  boardAssignees,
  boardCardFromMarkdown,
  boardCardMarkdown,
  boardCardsFromText,
  boardFilterMatches,
  dueBoardCards,
  insertBoardCardDrafts,
  isBoardFilterActive,
} from "./kanban-workflow.js";

let counter = 0;
const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
const BOARD_ID = "723e4567-e89b-42d3-a456-426614174007";
const TODAY = "2026-03-10";

/** A board with To do, Doing and Done columns and cards keyed by their titles. */
function board() {
  counter = 0;
  let record: BoardCanvasRecord = createBoardRecord(BOARD_ID, { x: 0, y: 0 }, nextId);
  const [todo, doing, done] = orderedBoardColumns(record).map(([id]) => id) as [
    string,
    string,
    string,
  ];
  const ids: Record<string, string> = {};
  const add = (columnId: string, title: string) => {
    ids[title] = nextId();
    record = addBoardCard(record, columnId, ids[title], title);
  };
  add(todo, "Write spec");
  add(todo, "Fix login bug");
  add(doing, "Review design");
  add(done, "Ship beta");
  const bug = nextId();
  record = addBoardLabel(record, bug, { name: "Bug", color: "#d94848" });
  record = toggleBoardCardLabel(record, ids["Fix login bug"]!, bug);
  record = setBoardCardDetail(record, ids["Fix login bug"]!, "assignee", "Alice Smith");
  record = setBoardCardDetail(record, ids["Review design"]!, "assignee", " alice smith ");
  record = setBoardCardDetail(record, ids["Fix login bug"]!, "due", "2026-03-09");
  record = setBoardCardDetail(record, ids["Review design"]!, "due", "2026-03-15");
  record = setBoardCardDetail(record, ids["Ship beta"]!, "due", "2026-03-01");
  record = addBoardChecklistItem(record, ids["Write spec"]!, nextId(), "Outline API");
  return { record, ids, columns: { todo, doing, done }, bug };
}

describe("Kanban board workflow", () => {
  it("keeps one Done column, validates WIP limits and reports the over-limit state", () => {
    const { record, columns } = board();
    const marked = setBoardDoneColumn(setBoardDoneColumn(record, columns.doing), columns.done);
    expect(boardDoneColumnId(marked)).toBe(columns.done);
    expect(marked.columns[columns.doing]?.done).toBeUndefined();
    expect(setBoardDoneColumn(marked, columns.done)).toBe(marked);
    expect(boardDoneColumnId(setBoardDoneColumn(marked, undefined))).toBeUndefined();
    // Concurrent marks can leave two; the first in column order wins.
    const both = {
      ...marked,
      columns: {
        ...marked.columns,
        [columns.doing]: { ...marked.columns[columns.doing]!, done: true },
      },
    } as BoardCanvasRecord;
    expect(boardDoneColumnId(both)).toBe(columns.doing);

    const limited = setBoardColumnWipLimit(marked, columns.todo, 1);
    expect(limited.columns[columns.todo]?.wipLimit).toBe(1);
    expect(setBoardColumnWipLimit(marked, columns.todo, 5000).columns[columns.todo]?.wipLimit).toBe(
      999,
    );
    expect(setBoardColumnWipLimit(limited, columns.todo, undefined).columns[columns.todo]).toEqual(
      marked.columns[columns.todo],
    );
    const todo = limited.columns[columns.todo]!;
    expect(boardColumnOverLimit(todo, boardColumnCards(limited, columns.todo).length)).toBe(true);
    expect(boardColumnOverLimit(todo, 1)).toBe(false);

    expect(validateCanvasRecord(limited).success).toBe(true);
    for (const column of [
      { ...todo, done: false },
      { ...todo, wipLimit: 0 },
      { ...todo, wipLimit: 2.5 },
    ]) {
      const invalid = { ...limited, columns: { ...limited.columns, [columns.todo]: column } };
      expect(validateCanvasRecord(invalid).success).toBe(false);
    }
  });

  it("filters by text, label, assignee and due window without matching the Done column", () => {
    const { ids, columns, bug, record: base } = board();
    const record = setBoardDoneColumn(base, columns.done);
    const match = (filter: Parameters<typeof boardFilterMatches>[1], notes = {}) =>
      [...boardFilterMatches(record, filter, TODAY, notes)]
        .map((id) => record.cards[id]!.title)
        .sort();
    expect(isBoardFilterActive({ text: "  " })).toBe(false);
    expect(match({ text: "" })).toHaveLength(4);
    expect(match({ text: "LOGIN fix" })).toEqual(["Fix login bug"]);
    expect(match({ text: "outline" })).toEqual(["Write spec"]);
    expect(match({ text: "bug" })).toEqual(["Fix login bug"]);
    expect(match({ text: "launch" }, { [ids["Ship beta"]!]: "Launch plan" })).toEqual([]);
    expect(match({ text: "", labelId: bug })).toEqual(["Fix login bug"]);
    expect(match({ text: "", assignee: "ALICE SMITH" })).toEqual([
      "Fix login bug",
      "Review design",
    ]);
    expect(match({ text: "", assignee: null })).toEqual(["Ship beta", "Write spec"]);
    expect(match({ text: "", due: "overdue" })).toEqual(["Fix login bug"]);
    expect(match({ text: "", due: "soon" })).toEqual(["Fix login bug"]);
    expect(match({ text: "", due: "week" })).toEqual(["Fix login bug", "Review design"]);
    expect(match({ text: "", due: "none" })).toEqual(["Write spec"]);
    expect(boardAssignees(record)).toEqual(["Alice Smith"]);
  });

  it("converts cards to Markdown and Markdown or task text to cards", () => {
    const { record: base, ids, columns } = board();
    const record = setBoardDoneColumn(base, columns.done);
    expect(boardCardMarkdown(record, ids["Fix login bug"]!, "", (pageId) => `Page ${pageId}`)).toBe(
      "- [ ] Fix login bug\n\nDue Mar 9, 2026 · Assigned to Alice Smith · Labels: Bug",
    );
    const notes = { ...record.cards[ids["Write spec"]!]!, notes: true as const };
    const withNotes = { ...record, cards: { ...record.cards, [ids["Write spec"]!]: notes } };
    expect(boardCardMarkdown(withNotes, ids["Write spec"]!, "Draft **first**\n")).toBe(
      "- [ ] Write spec\n\nDraft **first**\n\n- [ ] Outline API",
    );
    expect(boardCardMarkdown(record, ids["Ship beta"]!)).toMatch(/^- \[x\] Ship beta/);

    expect(boardCardFromMarkdown("\n## Plan launch\n\nSteps\n- one")).toEqual({
      title: "Plan launch",
      notes: "Steps\n- one",
    });
    expect(boardCardFromMarkdown("- [ ] Call Sam")).toEqual({ title: "Call Sam" });
    expect(boardCardFromMarkdown("  \n")).toBeUndefined();
    expect(
      boardCardsFromText("Notes\n- [ ] One\n- [x] Done\n```\n- [ ] code\n```\n- [ ] Two"),
    ).toEqual([{ title: "One" }, { title: "Two" }]);
    expect(boardCardsFromText("Plain idea\nmore")).toEqual([
      { title: "Plain idea", notes: "more" },
    ]);

    const inserted = insertBoardCardDrafts(record, columns.todo, 1, [
      ["10000000-0000-4000-8000-000000000001", { title: "A" }],
      ["10000000-0000-4000-8000-000000000002", { title: "B", notes: "text" }],
    ]);
    expect(boardColumnCards(inserted, columns.todo).map(([, card]) => card.title)).toEqual([
      "Write spec",
      "A",
      "B",
      "Fix login bug",
    ]);
    expect(inserted.cards["10000000-0000-4000-8000-000000000002"]?.notes).toBe(true);
    expect(validateCanvasRecord(inserted).success).toBe(true);
  });

  it("migrates legacy scores, round-trips comments and ignores old subtask scores", () => {
    const { record, ids, columns } = board();
    const cardId = ids["Write spec"]!;
    const pageId = nextId();
    const legacy = {
      ...record,
      cards: {
        ...record.cards,
        [cardId]: { ...record.cards[cardId], estimate: 12.5, priority: "high", pageId },
      },
    };
    const valid = validateCanvasRecord(legacy);
    if (!valid.success || valid.data.kind !== "board") throw new Error("Expected a valid board");
    expect(valid.data.cards[cardId]).toMatchObject({ priority: "5", estimate: 5 });

    // Subtask scores from older files still load, are not exported and drop on the next edit.
    const [subtaskId, subtask] = orderedBoardChecklist(valid.data.cards[cardId]!)[0]!;
    const scored = {
      ...valid.data,
      cards: {
        ...valid.data.cards,
        [cardId]: {
          ...valid.data.cards[cardId]!,
          checklist: { [subtaskId]: { ...subtask, priority: "2", effort: 4 } },
        },
      },
    };
    const reloaded = validateCanvasRecord(scored);
    if (!reloaded.success || reloaded.data.kind !== "board") throw new Error("Expected a board");
    const withScore = reloaded.data;
    expect(
      updateBoardChecklistItem(withScore, cardId, subtaskId, { done: true }).cards[cardId]!
        .checklist![subtaskId],
    ).toEqual({ text: subtask.text, done: true, order: subtask.order });
    const commentId = nextId();
    const comment = {
      author: "ada",
      authorId: "profile:ada",
      createdAt: "2026-12-17T10:15:00.000Z",
      source: "Status with **Markdown** and @{sam}",
    };
    const withComment = updateBoardCardComment(
      withScore,
      cardId,
      commentId,
      comment.authorId,
      () => comment,
    );
    expect(boardFilterMatches(withComment, { text: "", priority: "5", effort: 5 }, TODAY)).toEqual(
      new Set([cardId]),
    );
    const [draft] = boardCardsFromText(boardCardMarkdown(withComment, cardId));
    const restoredId = nextId();
    const restored = insertBoardCardDrafts(
      withComment,
      columns.doing,
      0,
      [[restoredId, draft!]],
      [],
      nextId,
    );
    expect(restored.cards[restoredId]).toMatchObject({
      priority: "5",
      estimate: 5,
      pageId,
      comments: { [commentId]: comment },
    });
    expect(orderedBoardChecklist(restored.cards[restoredId]!)[0]?.[1]).not.toHaveProperty(
      "priority",
    );
  });

  it("lists overdue and due-soon cards outside the Done column", () => {
    const { record: base, columns } = board();
    expect(dueBoardCards(base, TODAY).map((card) => [card.title, card.state])).toEqual([
      ["Fix login bug", "overdue"],
      ["Ship beta", "overdue"],
    ]);
    const record = setBoardDoneColumn(base, columns.done);
    expect(dueBoardCards(record, TODAY)).toEqual([
      expect.objectContaining({ title: "Fix login bug", columnName: "To do", due: "2026-03-09" }),
    ]);
    expect(dueBoardCards(record, "2026-03-13").map((card) => card.title)).toEqual([
      "Fix login bug",
      "Review design",
    ]);
  });
});
