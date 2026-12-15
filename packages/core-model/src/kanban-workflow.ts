import {
  BOARD_ASSIGNEE_MAX,
  BOARD_CARD_MAX,
  BOARD_CARD_PRIORITIES,
  BOARD_ESTIMATE_MAX,
  BOARD_TEXT_MAX,
  isBoardDate,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardCardPriority,
} from "./canonical-format.js";
import {
  isCardFieldValueShape,
  isCardStableId,
  type CardFieldValue,
  type CardTemplate,
  type CardTemplateField,
} from "./card-template-format.js";
import { applyCardTemplateValues, type CardTemplateValues } from "./card-templates.js";
import {
  addBoardCard,
  boardCardFieldValues,
  boardCardColumnId,
  boardColumnCards,
  boardDoneColumnId,
  boardDueState,
  formatBoardDate,
  moveBoardCard,
  orderedBoardChecklist,
  orderedBoardColumns,
  orderedBoardLabels,
} from "./kanban-board.js";
import { findOpenTasks } from "./markdown-tasks.js";

/** Due-date windows a board filter can match; cards in the Done column never match them. */
export type BoardDueWindow = "overdue" | "soon" | "week" | "none";

/** Days ahead, including today, that the "this week" window covers. */
const BOARD_DUE_WEEK_DAYS = 7;

/**
 * A view-only card filter. Cards that do not match are dimmed, never hidden or changed, so the
 * filter is local to one viewer and is not stored with the board.
 */
export interface BoardFilter {
  /** Words that must all appear in the title, assignee, label names, checklist or notes. */
  readonly text: string;
  readonly labelId?: string;
  /** An assignee name compared without case, or null for cards without an assignee. */
  readonly assignee?: string | null;
  readonly due?: BoardDueWindow;
  /** A choice of a custom field: cards whose field has this option. */
  readonly field?: {
    readonly templateId: string;
    readonly fieldId: string;
    readonly optionId: string;
  };
}

export const EMPTY_BOARD_FILTER: BoardFilter = { text: "" };

export function isBoardFilterActive(filter: BoardFilter): boolean {
  return (
    filter.text.trim().length > 0 ||
    filter.labelId !== undefined ||
    filter.assignee !== undefined ||
    filter.due !== undefined ||
    filter.field !== undefined
  );
}

/** Choice fields of the card templates a board's cards use, for a filter menu. */
export function boardFilterFields(board: BoardCanvasRecord): readonly {
  readonly templateId: string;
  readonly templateName: string;
  readonly field: CardTemplateField;
}[] {
  const used = new Set(Object.values(board.cards).map((card) => card.template));
  return Object.entries(board.cardTemplates ?? {})
    .filter(([id]) => used.has(id))
    .flatMap(([templateId, snapshot]) =>
      snapshot.fields
        .filter((field) => field.type === "single" || field.type === "multi")
        .map((field) => ({ templateId, templateName: snapshot.name, field })),
    );
}

/** Distinct assignee names on a board, ignoring case, sorted for a filter menu. */
export function boardAssignees(board: BoardCanvasRecord): readonly string[] {
  const names = new Map<string, string>();
  for (const card of Object.values(board.cards)) {
    const name = card.assignee?.trim();
    if (name !== undefined && name.length > 0) {
      const key = name.toLocaleLowerCase("en");
      if (!names.has(key)) names.set(key, name);
    }
  }
  return [...names.values()].sort((left, right) =>
    left.localeCompare(right, "en", { sensitivity: "base" }),
  );
}

/**
 * IDs of the cards that match a filter; every card matches an inactive filter. `notes` holds
 * card notes by card ID, so text search can include them.
 */
export function boardFilterMatches(
  board: BoardCanvasRecord,
  filter: BoardFilter,
  today: string,
  notes: Readonly<Record<string, string>> = {},
): ReadonlySet<string> {
  const ids = Object.keys(board.cards);
  if (!isBoardFilterActive(filter)) return new Set(ids);
  const doneColumnId = boardDoneColumnId(board);
  const words = filter.text.toLocaleLowerCase("en").split(/\s+/u).filter(Boolean);
  const labelNames = new Map(orderedBoardLabels(board).map(([id, label]) => [id, label.name]));
  const assignee = filter.assignee?.trim().toLocaleLowerCase("en");
  return new Set(
    ids.filter((id) => {
      const card = board.cards[id]!;
      if (filter.labelId !== undefined && card.labels?.[filter.labelId] !== true) return false;
      if (filter.assignee !== undefined) {
        const name = card.assignee?.trim().toLocaleLowerCase("en") ?? "";
        if (filter.assignee === null ? name.length > 0 : name !== assignee) return false;
      }
      if (filter.due !== undefined) {
        const done = doneColumnId !== undefined && boardCardColumnId(board, card) === doneColumnId;
        if (!matchesDueWindow(card, filter.due, today, done)) return false;
      }
      if (filter.field !== undefined) {
        if (card.template !== filter.field.templateId) return false;
        const value = card.fields?.[filter.field.fieldId];
        const has = Array.isArray(value)
          ? value.includes(filter.field.optionId)
          : value === filter.field.optionId;
        if (!has) return false;
      }
      if (words.length === 0) return true;
      const haystack = [
        card.title,
        card.assignee ?? "",
        ...Object.keys(card.labels ?? {}).map((labelId) => labelNames.get(labelId) ?? ""),
        ...orderedBoardChecklist(card).map(([, item]) => item.text),
        ...boardCardFieldValues(board, card).map(({ text }) => text),
        card.notes === true ? (notes[id] ?? "") : "",
      ]
        .join("\n")
        .toLocaleLowerCase("en");
      return words.every((word) => haystack.includes(word));
    }),
  );
}

function matchesDueWindow(
  card: BoardCard,
  window: BoardDueWindow,
  today: string,
  done: boolean,
): boolean {
  if (window === "none") return card.due === undefined;
  if (card.due === undefined || done) return false;
  if (window === "overdue") return boardDueState(card.due, today) === "overdue";
  if (window === "soon") return boardDueState(card.due, today) !== "later";
  const days =
    (Date.parse(`${card.due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days < BOARD_DUE_WEEK_DAYS;
}

const PRIORITY_NAMES: Readonly<Record<BoardCardPriority, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
};

/**
 * Markdown for a card taken off its board: a task line, ticked in the Done column, then a line of
 * filled details, the card's notes and its checklist as task items.
 */
export function boardCardMarkdown(
  board: BoardCanvasRecord,
  cardId: string,
  notes = "",
  linkTarget: (pageId: string) => string | undefined = () => undefined,
): string {
  const card = board.cards[cardId];
  if (card === undefined) return "";
  const doneColumnId = boardDoneColumnId(board);
  const done = doneColumnId !== undefined && boardCardColumnId(board, card) === doneColumnId;
  const title = card.title.replace(/\s+/gu, " ").trim() || "Untitled";
  const parts = [`- [${done ? "x" : " "}] ${title}`];
  const details: string[] = [];
  if (card.due !== undefined) details.push(`Due ${formatBoardDate(card.due, true)}`);
  if (card.priority !== undefined) details.push(`${PRIORITY_NAMES[card.priority]} priority`);
  const assignee = card.assignee?.trim();
  if (assignee !== undefined && assignee.length > 0) details.push(`Assigned to ${assignee}`);
  const labels = orderedBoardLabels(board)
    .filter(([id]) => card.labels?.[id] === true)
    .map(([, label]) => label.name || "Label");
  if (labels.length > 0) details.push(`Labels: ${labels.join(", ")}`);
  if (card.estimate !== undefined) details.push(`Estimate ${card.estimate}`);
  for (const { field, text } of boardCardFieldValues(board, card)) {
    details.push(`${field.name}: ${text}`.replace(/\s+/gu, " ").trim());
  }
  const target = card.pageId === undefined ? undefined : linkTarget(card.pageId);
  if (target !== undefined) details.push(`[[${target}]]`);
  if (details.length > 0) parts.push(details.join(" · "));
  if (card.notes === true && notes.trim().length > 0) parts.push(notes.trim());
  const checklist = orderedBoardChecklist(card).map(
    ([, item]) => `- [${item.done ? "x" : " "}] ${item.text.replace(/\s+/gu, " ").trim()}`,
  );
  if (checklist.length > 0) parts.push(checklist.join("\n"));
  if (card.template !== undefined) {
    parts.push(
      cardTemplateComment(board, card, details.length > 0, checklist.length > 0, card.template),
    );
  }
  return parts.join("\n\n");
}

const CARD_COMMENT_PATTERN = /\n*<!--\s*squillpad-card\s+(\{[\s\S]*?\})\s*-->\s*$/u;

/**
 * A hidden comment holding a templated card's template and values, so the card can be restored
 * when its Markdown is dropped back on a board. `d` and `c` record whether a details line and a
 * checklist precede it, so they are not read back as notes.
 */
function cardTemplateComment(
  board: BoardCanvasRecord,
  card: BoardCard,
  details: boolean,
  checklist: boolean,
  templateId: string,
): string {
  const labels = Object.keys(card.labels ?? {}).flatMap((id) => {
    const label = board.labels?.[id];
    return label === undefined ? [] : [label.name];
  });
  const values: CardTemplateValues = {
    ...(card.due === undefined ? {} : { due: card.due }),
    ...(card.priority === undefined ? {} : { priority: card.priority }),
    ...(labels.length === 0 ? {} : { labels }),
    ...(card.assignee === undefined ? {} : { assignee: card.assignee }),
    ...(checklist
      ? {
          checklist: orderedBoardChecklist(card).map(([, item]) => ({
            text: item.text,
            done: item.done,
          })),
        }
      : {}),
    ...(card.estimate === undefined ? {} : { estimate: card.estimate }),
    ...(card.color === undefined ? {} : { color: card.color }),
    ...(card.fields === undefined ? {} : { fields: card.fields }),
  };
  const data = {
    t: templateId,
    ...(details ? { d: 1 } : {}),
    ...(checklist ? { c: 1 } : {}),
    v: values,
  };
  // Escaping ">" keeps text values from closing the comment early.
  return `<!-- squillpad-card ${JSON.stringify(data).replace(/>/gu, "\\u003e")} -->`;
}

/** Reads a card comment back, keeping only values of the right shape. */
function parseCardTemplateComment(json: string):
  | {
      readonly template: string;
      readonly details: boolean;
      readonly checklist: boolean;
      readonly values: CardTemplateValues;
    }
  | undefined {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof data !== "object" || data === null) return undefined;
  const { t, d, c, v } = data as Record<string, unknown>;
  if (!isCardStableId(t) || typeof v !== "object" || v === null) return undefined;
  const raw = v as Record<string, unknown>;
  const fields =
    typeof raw.fields === "object" && raw.fields !== null && !Array.isArray(raw.fields)
      ? Object.fromEntries(
          Object.entries(raw.fields as Record<string, unknown>).filter(
            (entry): entry is [string, CardFieldValue] =>
              isCardStableId(entry[0]) && isCardFieldValueShape(entry[1]),
          ),
        )
      : undefined;
  const checklist = Array.isArray(raw.checklist)
    ? raw.checklist.flatMap((item: unknown) => {
        if (typeof item !== "object" || item === null) return [];
        const { text, done } = item as Record<string, unknown>;
        return typeof text === "string" && text.length <= BOARD_TEXT_MAX
          ? [{ text, done: done === true }]
          : [];
      })
    : undefined;
  const values: CardTemplateValues = {
    ...(isBoardDate(raw.due) ? { due: raw.due } : {}),
    ...(BOARD_CARD_PRIORITIES.includes(raw.priority as BoardCardPriority)
      ? { priority: raw.priority as BoardCardPriority }
      : {}),
    ...(Array.isArray(raw.labels)
      ? { labels: raw.labels.filter((name): name is string => typeof name === "string") }
      : {}),
    ...(typeof raw.assignee === "string" && raw.assignee.length <= BOARD_ASSIGNEE_MAX
      ? { assignee: raw.assignee }
      : {}),
    ...(checklist === undefined ? {} : { checklist }),
    ...(typeof raw.estimate === "number" &&
    Number.isFinite(raw.estimate) &&
    raw.estimate >= 0 &&
    raw.estimate <= BOARD_ESTIMATE_MAX
      ? { estimate: raw.estimate }
      : {}),
    ...(typeof raw.color === "string" && /^#[0-9a-f]{6}$/iu.test(raw.color)
      ? { color: raw.color.toLowerCase() }
      : {}),
    ...(fields === undefined ? {} : { fields }),
  };
  return { template: t, details: d === 1, checklist: c === 1, values };
}

/** A card to create from dropped Markdown; `notes` becomes the card's Markdown notes. */
export interface BoardCardDraft {
  readonly title: string;
  readonly notes?: string;
  /** The template and values of a templated card dragged off a board and dropped back. */
  readonly templated?: { readonly template: string; readonly values: CardTemplateValues };
}

/**
 * One card from a Markdown block: its first non-empty line, without heading, quote, list or task
 * markers, is the title and the remaining text becomes notes.
 */
export function boardCardFromMarkdown(source: string): BoardCardDraft | undefined {
  const normalized = source.replace(/\r\n?/gu, "\n");
  const comment = CARD_COMMENT_PATTERN.exec(normalized);
  const parsed = comment === null ? undefined : parseCardTemplateComment(comment[1]!);
  if (comment !== null && parsed !== undefined) {
    const draft = plainCardFromMarkdown(normalized.slice(0, comment.index));
    if (draft === undefined) return undefined;
    const blocks = (draft.notes ?? "").split(/\n[ \t]*\n/u);
    if (parsed.details) blocks.shift();
    if (parsed.checklist) blocks.pop();
    const notes = blocks.join("\n\n").trim();
    return {
      title: draft.title,
      ...(notes.length > 0 ? { notes } : {}),
      templated: { template: parsed.template, values: parsed.values },
    };
  }
  return plainCardFromMarkdown(normalized);
}

function plainCardFromMarkdown(source: string): BoardCardDraft | undefined {
  const lines = source.split("\n");
  const first = lines.findIndex((line) => line.trim().length > 0);
  if (first < 0) return undefined;
  const title = lines[first]!.trim()
    .replace(/^(?:>\s*)+/u, "")
    .replace(/^#{1,6}\s+/u, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+/u, "")
    .replace(/^\[[ xX]\]\s+/u, "")
    .trim()
    .slice(0, BOARD_TEXT_MAX);
  const notes = lines
    .slice(first + 1)
    .join("\n")
    .trim();
  return notes.length > 0 ? { title, notes } : { title };
}

/** Cards from dropped text: one per open task line, or else one card from the whole text. */
export function boardCardsFromText(text: string): readonly BoardCardDraft[] {
  const tasks = findOpenTasks(text);
  if (tasks.length > 0) {
    return tasks
      .map((task) => ({ title: task.text.slice(0, BOARD_TEXT_MAX) }))
      .filter((draft) => draft.title.length > 0);
  }
  const card = boardCardFromMarkdown(text);
  return card === undefined ? [] : [card];
}

/**
 * Adds drafted cards to a column from `index` on, in order, stopping at the card limit. Each
 * entry pairs a new card ID with its draft; cards with notes are marked so their notes are kept.
 * A templated draft gets its template and values back when the project (`templates`) or the
 * board still has that template; otherwise it becomes a plain card.
 */
export function insertBoardCardDrafts(
  board: BoardCanvasRecord,
  columnId: string,
  index: number,
  drafts: readonly (readonly [string, BoardCardDraft])[],
  templates: readonly CardTemplate[] = [],
  createId?: () => string,
): BoardCanvasRecord {
  if (board.columns[columnId] === undefined) return board;
  let next = board;
  let position = Math.max(0, index);
  for (const [id, draft] of drafts) {
    if (Object.keys(next.cards).length >= BOARD_CARD_MAX) break;
    const added = addBoardCard(next, columnId, id, draft.title);
    if (added === next) continue;
    next = moveBoardCard(added, id, columnId, position);
    if (draft.templated !== undefined && createId !== undefined) {
      const template = templates.find((item) => item.id === draft.templated!.template);
      next = applyCardTemplateValues(
        next,
        id,
        draft.templated.template,
        draft.templated.values,
        template,
        createId,
      );
    }
    if (draft.notes !== undefined) {
      next = { ...next, cards: { ...next.cards, [id]: { ...next.cards[id]!, notes: true } } };
    }
    position += 1;
  }
  return next;
}

/** A card that is due soon or overdue, as Home lists it. */
export interface BoardDueCard {
  readonly cardId: string;
  readonly title: string;
  readonly due: string;
  readonly state: "overdue" | "soon";
  readonly columnName: string;
}

/** Cards outside the Done column that are overdue or due soon, in board reading order. */
export function dueBoardCards(board: BoardCanvasRecord, today: string): readonly BoardDueCard[] {
  const doneColumnId = boardDoneColumnId(board);
  const result: BoardDueCard[] = [];
  for (const [columnId, column] of orderedBoardColumns(board)) {
    if (columnId === doneColumnId) continue;
    for (const [cardId, card] of boardColumnCards(board, columnId)) {
      if (card.due === undefined) continue;
      const state = boardDueState(card.due, today);
      if (state === "later") continue;
      result.push({ cardId, title: card.title, due: card.due, state, columnName: column.name });
    }
  }
  return result;
}
