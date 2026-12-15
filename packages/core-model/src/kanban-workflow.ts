import {
  BOARD_CARD_MAX,
  BOARD_TEXT_MAX,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardCardPriority,
} from "./canonical-format.js";
import {
  addBoardCard,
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
}

export const EMPTY_BOARD_FILTER: BoardFilter = { text: "" };

export function isBoardFilterActive(filter: BoardFilter): boolean {
  return (
    filter.text.trim().length > 0 ||
    filter.labelId !== undefined ||
    filter.assignee !== undefined ||
    filter.due !== undefined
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
      if (words.length === 0) return true;
      const haystack = [
        card.title,
        card.assignee ?? "",
        ...Object.keys(card.labels ?? {}).map((labelId) => labelNames.get(labelId) ?? ""),
        ...orderedBoardChecklist(card).map(([, item]) => item.text),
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
  const target = card.pageId === undefined ? undefined : linkTarget(card.pageId);
  if (target !== undefined) details.push(`[[${target}]]`);
  if (details.length > 0) parts.push(details.join(" · "));
  if (card.notes === true && notes.trim().length > 0) parts.push(notes.trim());
  const checklist = orderedBoardChecklist(card).map(
    ([, item]) => `- [${item.done ? "x" : " "}] ${item.text.replace(/\s+/gu, " ").trim()}`,
  );
  if (checklist.length > 0) parts.push(checklist.join("\n"));
  return parts.join("\n\n");
}

/** A card to create from dropped Markdown; `notes` becomes the card's Markdown notes. */
export interface BoardCardDraft {
  readonly title: string;
  readonly notes?: string;
}

/**
 * One card from a Markdown block: its first non-empty line, without heading, quote, list or task
 * markers, is the title and the remaining text becomes notes.
 */
export function boardCardFromMarkdown(source: string): BoardCardDraft | undefined {
  const lines = source.replace(/\r\n?/gu, "\n").split("\n");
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
 */
export function insertBoardCardDrafts(
  board: BoardCanvasRecord,
  columnId: string,
  index: number,
  drafts: readonly (readonly [string, BoardCardDraft])[],
): BoardCanvasRecord {
  if (board.columns[columnId] === undefined) return board;
  let next = board;
  let position = Math.max(0, index);
  for (const [id, draft] of drafts) {
    if (Object.keys(next.cards).length >= BOARD_CARD_MAX) break;
    const added = addBoardCard(next, columnId, id, draft.title);
    if (added === next) continue;
    next = moveBoardCard(added, id, columnId, position);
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
