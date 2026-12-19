import { describe, expect, it } from "vitest";

import { validateCanvasRecord, type BoardCanvasRecord } from "./canonical-format.js";
import { isCardTemplate, parseCardTemplate, type CardTemplate } from "./card-template-format.js";
import {
  addBoardCardFromTemplate,
  type CardTemplateDraft,
  cardTemplateDraftViolations,
  cardTemplateEditBlock,
  cardTemplateViolations,
  createCardTemplateDraft,
  readCardTemplates,
  withCardTemplate,
  withoutCardTemplate,
} from "./card-templates.js";
import {
  boardCardChips,
  boardMarkdown,
  createBoardRecord,
  deleteBoardCard,
  orderedBoardColumns,
  setBoardCardDetail,
} from "./kanban-board.js";
import {
  boardCardFromMarkdown,
  boardCardMarkdown,
  boardFilterMatches,
  insertBoardCardDrafts,
} from "./kanban-workflow.js";

let counter = 0;
const nextId = () => `00000000-0000-4000-8000-${(counter++).toString(16).padStart(12, "0")}`;
const id = (n: number) => `10000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const TODAY = "2026-03-10";

const SEVERITY = id(1);
const S1 = id(2);
const S2 = id(3);
const PLATFORMS = id(4);
const IOS = id(5);
const WEB = id(6);
const POINTS = id(7);

const BUG: CardTemplate = {
  id: id(100),
  name: "Bug report",
  title: "Bug {{date}}: ",
  builtins: {
    due: { requirement: "optional", offsetDays: 7 },
    priority: { requirement: "required", default: "3", allowed: ["3", "5"] },
    labels: {
      requirement: "optional",
      options: [{ name: "Bug", color: "#d94848" }],
      default: ["Bug"],
      restrict: true,
    },
    assignee: { requirement: "optional", allowed: ["Alice", "Bo"] },
    checklist: { requirement: "optional", default: ["Reproduce", "Fix"] },
    color: { requirement: "hidden" },
  },
  fields: [
    {
      id: SEVERITY,
      name: "Severity",
      type: "single",
      required: true,
      chip: true,
      options: [
        { id: S1, name: "S1", color: "#d94848" },
        { id: S2, name: "S2" },
      ],
    },
    {
      id: PLATFORMS,
      name: "Platforms",
      type: "multi",
      options: [
        { id: IOS, name: "iOS" },
        { id: WEB, name: "Web" },
      ],
    },
    { id: POINTS, name: "Points", type: "number", min: 1, max: 13 },
  ],
  rules: [
    {
      id: id(200),
      conditions: [
        { subject: `field:${SEVERITY}`, operator: "is", value: S1 },
        { subject: `field:${PLATFORMS}`, operator: "contains", value: IOS },
      ],
      deny: { subject: "assignee", operator: "empty" },
      message: "S1 iOS bugs need an assignee",
    },
  ],
};

function emptyBoard(): { board: BoardCanvasRecord; columnId: string } {
  counter = 0;
  const board = createBoardRecord(id(999), { x: 0, y: 0 }, nextId);
  return { board, columnId: orderedBoardColumns(board)[0]![0] };
}

function createBug(fields: CardTemplateDraft["fields"]) {
  const { board, columnId } = emptyBoard();
  const draft = {
    ...createCardTemplateDraft(BUG, TODAY),
    title: "Crash on launch",
    fields,
  };
  const cardId = nextId();
  return {
    board: addBoardCardFromTemplate(board, columnId, cardId, BUG, draft, nextId),
    cardId,
    columnId,
  };
}

describe("card template validation and storage", () => {
  it("migrates legacy priority choices, rule values and effort defaults", () => {
    const legacy = {
      ...BUG,
      builtins: {
        ...BUG.builtins,
        priority: { requirement: "required", default: "medium", allowed: ["medium", "high"] },
        estimate: { requirement: "optional", default: 2.5 },
      },
      rules: [
        {
          ...BUG.rules[0]!,
          conditions: [{ subject: "priority", operator: "is", value: "high" }],
        },
      ],
    };
    expect(parseCardTemplate(legacy)).toMatchObject({
      builtins: {
        priority: { default: "3", allowed: ["3", "5"] },
        estimate: { default: 3 },
      },
      rules: [{ conditions: [{ subject: "priority", value: "5" }] }],
    });
  });

  it("accepts a complete template and rejects rules naming unknown fields or options", () => {
    expect(isCardTemplate(BUG)).toBe(true);
    const unknownField = {
      ...BUG,
      rules: [{ ...BUG.rules[0]!, deny: { subject: `field:${id(55)}`, operator: "empty" } }],
    };
    expect(isCardTemplate(unknownField)).toBe(false);
    const badOption = {
      ...BUG,
      rules: [
        {
          ...BUG.rules[0]!,
          conditions: [{ subject: `field:${SEVERITY}`, operator: "is", value: IOS }],
        },
      ],
    };
    expect(isCardTemplate(badOption)).toBe(false);
    const wrongOperator = {
      ...BUG,
      rules: [{ ...BUG.rules[0]!, deny: { subject: "due", operator: "is", value: "x" } }],
    };
    expect(isCardTemplate(wrongOperator)).toBe(false);
  });

  it("upserts and deletes templates by ID and refuses duplicate names", () => {
    let metadata = withCardTemplate({}, BUG);
    metadata = withCardTemplate(metadata, { ...BUG, description: "Edited" });
    expect(readCardTemplates(metadata)).toEqual([{ ...BUG, description: "Edited" }]);
    expect(() => withCardTemplate(metadata, { ...BUG, id: id(101), name: "bug REPORT" })).toThrow(
      /already has this name/,
    );
    expect(readCardTemplates(withoutCardTemplate(metadata, BUG.id))).toEqual([]);
  });
});

describe("cards from templates", () => {
  it("applies defaults, creates missing labels by name and keeps a valid board record", () => {
    const { board, cardId } = createBug({ [SEVERITY]: S2 });
    const card = board.cards[cardId]!;
    expect(card).toMatchObject({
      title: "Crash on launch",
      template: BUG.id,
      priority: "3",
      due: "2026-03-17",
      fields: { [SEVERITY]: S2 },
    });
    expect(Object.values(board.labels ?? {})).toMatchObject([{ name: "Bug", color: "#d94848" }]);
    expect(Object.values(card.checklist ?? {}).map((item) => item.text)).toEqual([
      "Reproduce",
      "Fix",
    ]);
    expect(board.cardTemplates?.[BUG.id]?.name).toBe("Bug report");
    expect(validateCanvasRecord(board).success).toBe(true);
    expect(createCardTemplateDraft(BUG, TODAY).title).toBe("Bug 2026-03-10: ");
  });

  it("reports required fields, disallowed values and AND rules for drafts", () => {
    const { board, columnId } = emptyBoard();
    const draft = { ...createCardTemplateDraft(BUG, TODAY), title: "" };
    expect(cardTemplateDraftViolations(board, columnId, BUG, draft).map((v) => v.message)).toEqual([
      "Title is required",
      "Severity is required",
    ]);
    const ruleBreaking = {
      ...draft,
      title: "Crash",
      priority: "1" as const,
      assignee: "Zed",
      fields: { [SEVERITY]: S1, [PLATFORMS]: [IOS], [POINTS]: 20 },
    };
    expect(
      cardTemplateDraftViolations(board, columnId, BUG, ruleBreaking).map((v) => v.message),
    ).toEqual([
      "Priority 1 is not allowed",
      "Zed is not an allowed assignee",
      "Points must be from 1 to 13",
    ]);
    const unassigned = {
      ...ruleBreaking,
      priority: "5" as const,
      fields: { [SEVERITY]: S1, [PLATFORMS]: [IOS, WEB] },
    };
    const { assignee: _removed, ...withoutAssignee } = unassigned;
    expect(
      cardTemplateDraftViolations(board, columnId, BUG, withoutAssignee).map((v) => v.message),
    ).toEqual(["S1 iOS bugs need an assignee"]);
  });

  it("blocks only edits that add a violation", () => {
    const { board, cardId } = createBug({ [SEVERITY]: S1, [PLATFORMS]: [IOS] });
    expect(cardTemplateViolations(BUG, board, board.cards[cardId]!).map((v) => v.key)).toEqual([
      `rule:${BUG.rules[0]!.id}`,
    ]);
    // The card already breaks the rule, so unrelated edits still go through.
    const dated = setBoardCardDetail(board, cardId, "due", "2026-04-01");
    expect(cardTemplateEditBlock([BUG], board, dated, cardId)).toBeUndefined();
    const lowered = setBoardCardDetail(board, cardId, "priority", "1");
    expect(cardTemplateEditBlock([BUG], board, lowered, cardId)).toBe("Priority 1 is not allowed");
    const cleared = setBoardCardDetail(board, cardId, "priority", undefined);
    expect(cardTemplateEditBlock([BUG], board, cleared, cardId)).toBe("Priority is required");
    // Without the live template nothing is enforced.
    expect(cardTemplateEditBlock([], board, lowered, cardId)).toBeUndefined();
  });

  it("shows chip fields, exports them and filters by choice", () => {
    const { board, cardId } = createBug({ [SEVERITY]: S1, [PLATFORMS]: [WEB] });
    expect(
      boardCardChips(board, board.cards[cardId]!).find((chip) => chip.kind === "field"),
    ).toMatchObject({
      text: "S1",
      description: "Severity: S1",
      color: "#d94848",
    });
    expect(boardMarkdown(board)).toContain("- Crash on launch — Severity: S1; Platforms: Web");
    const filter = { text: "", field: { templateId: BUG.id, fieldId: PLATFORMS, optionId: WEB } };
    expect([...boardFilterMatches(board, filter, TODAY)]).toEqual([cardId]);
    const other = { text: "", field: { ...filter.field, optionId: IOS } };
    expect(boardFilterMatches(board, other, TODAY).size).toBe(0);
    expect(boardFilterMatches(board, { text: "web" }, TODAY).has(cardId)).toBe(true);
  });

  it("round-trips a templated card through Markdown and drops kept definitions when unused", () => {
    const { board, cardId, columnId } = createBug({ [SEVERITY]: S2, [POINTS]: 3 });
    const withNotes = {
      ...board,
      cards: { ...board.cards, [cardId]: { ...board.cards[cardId]!, notes: true as const } },
    };
    const markdown = boardCardMarkdown(withNotes, cardId, "Seen on **launch**.\n\nTwice.");
    expect(markdown).toContain("Severity: S2 · Points: 3");
    const draft = boardCardFromMarkdown(markdown)!;
    expect(draft).toMatchObject({
      title: "Crash on launch",
      notes: "Seen on **launch**.\n\nTwice.",
    });
    const removed = deleteBoardCard(board, cardId);
    expect(removed.cardTemplates).toBeUndefined();
    const restored = insertBoardCardDrafts(removed, columnId, 0, [[cardId, draft]], [BUG], nextId);
    const card = restored.cards[cardId]!;
    expect(card).toMatchObject({
      template: BUG.id,
      priority: "3",
      fields: { [SEVERITY]: S2, [POINTS]: 3 },
      notes: true,
    });
    expect(Object.values(card.checklist ?? {}).map((item) => item.text)).toEqual([
      "Reproduce",
      "Fix",
    ]);
    expect(validateCanvasRecord(restored).success).toBe(true);
    // Without the template anywhere, the card comes back plain.
    const plain = insertBoardCardDrafts(removed, columnId, 0, [[cardId, draft]], [], nextId);
    expect(plain.cards[cardId]?.template).toBeUndefined();
  });
});
