import {
  BOARD_COLUMN_MAX,
  BOARD_CHECKLIST_MAX,
  BOARD_LABEL_MAX,
  BOARD_ORDER_KEY_MAX,
  BOARD_TEXT_MAX,
  BOARD_WIP_LIMIT_MAX,
  canonicalCoordinate,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardCardComment,
  type BoardCardPriority,
  type BoardChecklistItem,
  type BoardColumn,
  type BoardDensity,
  type BoardLabel,
} from "./canonical-format.js";
import { cardFieldValueText, type CardTemplateField } from "./card-template-format.js";

/** Fixed board metrics in world units; every client derives the same layout from them. */
export const BOARD_PADDING = 12;
export const BOARD_TITLE_HEIGHT = 40;
export const BOARD_COLUMN_WIDTH = 240;
export const BOARD_COLUMN_GAP = 12;
export const BOARD_COLUMN_HEADER_HEIGHT = 40;
export const BOARD_COLUMN_PADDING = 8;
export const BOARD_CARD_GAP = 8;
export const BOARD_CARD_PADDING_Y = 10;
export const BOARD_CARD_LINE_HEIGHT = 20;
export const BOARD_CARD_LINK_HEIGHT = 22;
export const BOARD_CARD_MAX_LINES = 6;
export const BOARD_ADD_CARD_HEIGHT = 32;
/** Card face chips: one row is a chip plus the gap above it. */
export const BOARD_CHIP_HEIGHT = 18;
export const BOARD_CHIP_GAP = 4;
export const BOARD_CHIP_ROW_HEIGHT = BOARD_CHIP_HEIGHT + BOARD_CHIP_GAP;
const BOARD_CHIP_ROWS_DETAILED = 4;
/** Conservative width of one chip character, so estimated chips rarely clip their text. */
const BOARD_CHIP_CHARACTER_WIDTH = 7;
/** Plain details use regular-weight text, which runs narrower than bold label names. */
const BOARD_CHIP_PLAIN_CHARACTER_WIDTH = 6.5;
/** Horizontal padding of filled chips (labels) and of plain icon-and-text details. */
const BOARD_CHIP_PADDING_X = 5;
const BOARD_CHIP_PLAIN_PADDING_X = 1;
const BOARD_CHIP_ICON_WIDTH = 11;
const BOARD_CHIP_DOT_WIDTH = 8;
/** Square-ish priority badge and the assignee's round initials avatar. */
const BOARD_CHIP_PRIORITY_WIDTH = 22;
const BOARD_CHIP_AVATAR_WIDTH = BOARD_CHIP_HEIGHT;
/** A label without its name is a small square around its color dot. */
const BOARD_CHIP_DOT_ONLY_WIDTH = 16;
/** Usable card width inside its padding and border. */
export const BOARD_CARD_CONTENT_WIDTH = 190;
/** Conservative characters per wrapped card line, so the estimate rarely undercounts lines. */
const BOARD_CARD_LINE_CHARACTERS = 26;
const BOARD_MIN_COLUMN_HEIGHT = 160;

export const DEFAULT_BOARD_COLUMN_NAMES = ["To do", "Doing", "Done"] as const;

const ORDER_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Keys longer than this are rebalanced before they approach the validation limit. */
const ORDER_KEY_REBALANCE_LENGTH = BOARD_ORDER_KEY_MAX / 2;

export interface BoardRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BoardCardLayout extends BoardRect {
  readonly id: string;
  readonly card: BoardCard;
  /** Title lines shown; longer titles are clamped. */
  readonly lines: number;
}

export interface BoardColumnLayout extends BoardRect {
  readonly id: string;
  readonly column: BoardColumn;
  readonly cards: readonly BoardCardLayout[];
  /** The add-card row below the last card. */
  readonly addCard: BoardRect;
}

/** Board-relative geometry for rendering, hit testing and drop targeting. */
export interface BoardLayout {
  readonly width: number;
  readonly height: number;
  readonly columns: readonly BoardColumnLayout[];
}

/** Returns a key strictly between two keys; either side may be open. */
export function orderKeyBetween(before?: string, after?: string): string {
  if (before !== undefined && after !== undefined && compareCodeUnits(before, after) >= 0) {
    throw new Error("Order keys must be increasing");
  }
  return midpoint(before ?? "", after);
}

/** Returns `count` increasing, evenly spaced keys of minimal length. */
export function spreadOrderKeys(count: number): readonly string[] {
  let width = 1;
  while (ORDER_DIGITS.length ** width <= count * 2) width += 1;
  const span = ORDER_DIGITS.length ** width;
  const step = Math.floor(span / (count + 1));
  return Array.from({ length: count }, (_, index) => {
    let value = (index + 1) * step;
    let key = "";
    for (let digit = 0; digit < width; digit += 1) {
      key = ORDER_DIGITS[value % ORDER_DIGITS.length] + key;
      value = Math.floor(value / ORDER_DIGITS.length);
    }
    return key.replace(/0+$/u, "");
  });
}

/** Columns in display order. */
export function orderedBoardColumns(
  board: BoardCanvasRecord,
): readonly (readonly [string, BoardColumn])[] {
  return Object.entries(board.columns).sort(compareOrdered);
}

/** Cards of one column in display order; cards of a missing column belong to the first one. */
export function boardColumnCards(
  board: BoardCanvasRecord,
  columnId: string,
): readonly (readonly [string, BoardCard])[] {
  const firstColumnId = orderedBoardColumns(board)[0]?.[0];
  return Object.entries(board.cards)
    .filter(
      ([, card]) =>
        card.columnId === columnId ||
        (columnId === firstColumnId && board.columns[card.columnId] === undefined),
    )
    .sort(compareOrdered);
}

/** The column a card shows in: its own, or the first column when its column was deleted. */
export function boardCardColumnId(board: BoardCanvasRecord, card: BoardCard): string | undefined {
  return board.columns[card.columnId] === undefined
    ? orderedBoardColumns(board)[0]?.[0]
    : card.columnId;
}

/** The board's Done column: the first column in display order that is marked as Done. */
export function boardDoneColumnId(board: BoardCanvasRecord): string | undefined {
  return orderedBoardColumns(board).find(([, column]) => column.done === true)?.[0];
}

/** Whether a column holds more cards than its work-in-progress limit allows. */
export function boardColumnOverLimit(column: BoardColumn, cardCount: number): boolean {
  return column.wipLimit !== undefined && cardCount > column.wipLimit;
}

/**
 * Wraps a card title by character counts, independent of fonts, clamped to the visible line
 * limit; a clamped final line ends with an ellipsis.
 */
export function wrapBoardCardTitle(title: string): readonly string[] {
  const lines: string[] = [];
  for (const paragraph of title.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      let rest = word;
      if (line.length > 0 && line.length + 1 + rest.length > BOARD_CARD_LINE_CHARACTERS) {
        lines.push(line);
        line = "";
      }
      while (rest.length > BOARD_CARD_LINE_CHARACTERS) {
        if (line.length > 0) {
          lines.push(line);
          line = "";
        }
        lines.push(rest.slice(0, BOARD_CARD_LINE_CHARACTERS));
        rest = rest.slice(BOARD_CARD_LINE_CHARACTERS);
      }
      line = line.length > 0 ? `${line} ${rest}` : rest;
    }
    lines.push(line);
  }
  if (lines.length <= BOARD_CARD_MAX_LINES) return lines;
  const shown = lines.slice(0, BOARD_CARD_MAX_LINES);
  shown[shown.length - 1] = `${shown[shown.length - 1]!.slice(0, BOARD_CARD_LINE_CHARACTERS - 1)}…`;
  return shown;
}

/** Wrapped title lines shown on a card. */
export function boardCardLines(title: string): number {
  return wrapBoardCardTitle(title).length;
}

/** Card height in world units; chips are laid out for the board's density and labels. */
export function boardCardHeight(card: BoardCard, board?: BoardCanvasRecord): number {
  const chipRows = board === undefined ? 0 : boardCardChipRows(board, card).length;
  return (
    BOARD_CARD_PADDING_Y * 2 +
    boardCardLines(card.title) * BOARD_CARD_LINE_HEIGHT +
    chipRows * BOARD_CHIP_ROW_HEIGHT +
    (card.pageId === undefined ? 0 : BOARD_CARD_LINK_HEIGHT)
  );
}

export type BoardCardChipKind =
  | "label"
  | "due"
  | "priority"
  | "checklist"
  | "estimate"
  | "assignee"
  | "notes"
  | "field"
  | "more";

/** One filled detail as shown on a card face. */
export interface BoardCardChip {
  readonly kind: BoardCardChipKind;
  /** Visible text; empty for icon-only chips. */
  readonly text: string;
  /** Full description for tooltips and assistive technology. */
  readonly description: string;
  readonly color?: string;
  readonly due?: string;
  readonly priority?: BoardCardPriority;
  /** A checklist with every item done. */
  readonly complete?: boolean;
}

export interface PlacedBoardCardChip extends BoardCardChip {
  /** Offset from the content's left edge, in world units. */
  readonly x: number;
  readonly width: number;
}

export function boardDensity(board: BoardCanvasRecord): BoardDensity {
  return board.density ?? "compact";
}

/** Board labels in display order: unordered labels by name, then ordered labels by key. */
export function orderedBoardLabels(
  board: BoardCanvasRecord,
): readonly (readonly [string, BoardLabel])[] {
  return Object.entries(board.labels ?? {}).sort(
    ([leftId, left], [rightId, right]) =>
      Number(left.order !== undefined) - Number(right.order !== undefined) ||
      compareCodeUnits(left.order ?? "", right.order ?? "") ||
      compareCodeUnits(left.name.toLocaleLowerCase("en"), right.name.toLocaleLowerCase("en")) ||
      compareCodeUnits(leftId, rightId),
  );
}

/** Checklist items in display order. */
export function orderedBoardChecklist(
  card: BoardCard,
): readonly (readonly [string, BoardChecklistItem])[] {
  return Object.entries(card.checklist ?? {}).sort(compareOrdered);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Formats a `YYYY-MM-DD` date the same way on every client, independent of locale. */
export function formatBoardDate(date: string, withYear = false): string {
  const [year, month, day] = date.split("-");
  const text = `${MONTHS[Number(month) - 1] ?? "?"} ${Number(day)}`;
  return withYear ? `${text}, ${year}` : text;
}

/** A local calendar date as `YYYY-MM-DD`; today by default. */
export function localIsoDate(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type BoardDueState = "overdue" | "soon" | "later";

/** Days before the due date, inclusive of the due day itself, that count as due soon. */
export const BOARD_DUE_SOON_DAYS = 2;

/** Classifies a due date against today's local date, both as `YYYY-MM-DD`. */
export function boardDueState(due: string, today: string): BoardDueState {
  if (due < today) return "overdue";
  const days = (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days <= BOARD_DUE_SOON_DAYS ? "soon" : "later";
}

/** Filled card details in card-face order; the board's density chooses short or full text. */
export function boardCardChips(board: BoardCanvasRecord, card: BoardCard): BoardCardChip[] {
  const detailed = boardDensity(board) === "detailed";
  const chips: BoardCardChip[] = [];
  if (card.priority !== undefined) {
    chips.push({
      kind: "priority",
      text: `P${card.priority}`,
      description: `Priority ${card.priority}/5`,
      priority: card.priority,
    });
  }
  if (card.estimate !== undefined) {
    chips.push({
      kind: "estimate",
      text: `E${card.estimate}`,
      description: `Effort ${card.estimate}/5`,
    });
  }
  const checklist = Object.values(card.checklist ?? {});
  if (checklist.length > 0) {
    const done = checklist.filter((item) => item.done).length;
    chips.push({
      kind: "checklist",
      text: `${done}/${checklist.length}`,
      description: `Subtasks ${done} of ${checklist.length} done`,
      complete: done === checklist.length,
    });
  }
  if (card.labels !== undefined) {
    for (const [id, label] of orderedBoardLabels(board)) {
      if (card.labels[id] !== true) continue;
      const name = label.name || "Label";
      chips.push({
        kind: "label",
        text: detailed ? name : "",
        description: `Label ${name}`,
        color: label.color,
      });
    }
  }
  if (card.assignee !== undefined && card.assignee.trim().length > 0) {
    const name = card.assignee.trim();
    chips.push({
      kind: "assignee",
      text: initials(name),
      description: `Assigned to ${name}`,
    });
  }
  if (card.due !== undefined) {
    chips.push({
      kind: "due",
      text: formatBoardDate(card.due, detailed),
      description: `Due ${formatBoardDate(card.due, true)}`,
      due: card.due,
    });
  }
  if (card.notes === true) {
    chips.push({
      kind: "notes",
      text: "",
      description: "Has description",
    });
  }
  for (const { field, text } of boardCardFieldValues(board, card)) {
    if (field.chip !== true) continue;
    const value = card.fields![field.id]!;
    const option =
      field.type === "single" ? field.options?.find((item) => item.id === value) : undefined;
    chips.push({
      kind: "field",
      text: truncate(detailed ? `${field.name}: ${text}` : text, detailed ? 28 : 14),
      description: `${field.name}: ${text}`,
      ...(option?.color === undefined ? {} : { color: option.color }),
    });
  }
  return chips;
}

/**
 * A card's filled custom fields in template order, read with the field definitions the board
 * keeps for the card's template.
 */
export function boardCardFieldValues(
  board: BoardCanvasRecord,
  card: BoardCard,
): readonly { readonly field: CardTemplateField; readonly text: string }[] {
  if (card.template === undefined || card.fields === undefined) return [];
  const fields = board.cardTemplates?.[card.template]?.fields ?? [];
  return fields.flatMap((field) => {
    const value = card.fields?.[field.id];
    return value === undefined ? [] : [{ field, text: cardFieldValueText(field, value) }];
  });
}

/** Labels and colored custom fields share the bottom label row; the rest are task metadata. */
function isLabelChip(chip: BoardCardChip): boolean {
  return chip.kind === "label" || (chip.kind === "field" && chip.color !== undefined);
}

/**
 * Task metadata comes first, with the assignee's avatar pinned to the right of its first row,
 * and labels come last. Compact boards give each part one row; detailed boards wrap within a
 * shared row limit. A final `+n` chip counts what does not fit in a part.
 */
export function boardCardChipRows(
  board: BoardCanvasRecord,
  card: BoardCard,
): readonly (readonly PlacedBoardCardChip[])[] {
  const chips = boardCardChips(board, card);
  const assignee = chips.find((chip) => chip.kind === "assignee");
  const meta = chips.filter((chip) => chip.kind !== "assignee" && !isLabelChip(chip));
  const labels = chips.filter(isLabelChip);
  const detailed = boardDensity(board) === "detailed";
  const rows: PlacedBoardCardChip[][] = [];
  if (meta.length > 0 || assignee !== undefined) {
    const reserve = assignee === undefined ? 0 : BOARD_CHIP_AVATAR_WIDTH + BOARD_CHIP_GAP;
    const metaRows = detailed ? BOARD_CHIP_ROWS_DETAILED - (labels.length > 0 ? 1 : 0) : 1;
    const placed = flowBoardChips(meta, metaRows, BOARD_CARD_CONTENT_WIDTH - reserve);
    if (assignee !== undefined) {
      const avatar = {
        ...assignee,
        x: BOARD_CARD_CONTENT_WIDTH - BOARD_CHIP_AVATAR_WIDTH,
        width: BOARD_CHIP_AVATAR_WIDTH,
      };
      if (placed.length === 0) placed.push([avatar]);
      else placed[0]!.push(avatar);
    }
    rows.push(...placed);
  }
  if (labels.length > 0) {
    const labelRows = detailed ? BOARD_CHIP_ROWS_DETAILED - rows.length : 1;
    rows.push(...flowBoardChips(labels, labelRows, BOARD_CARD_CONTENT_WIDTH));
  }
  return rows;
}

/** Wraps chips into at most `maximumRows` rows; the first row may be narrower than the rest. */
function flowBoardChips(
  chips: readonly BoardCardChip[],
  maximumRows: number,
  firstRowWidth: number,
): PlacedBoardCardChip[][] {
  if (chips.length === 0) return [];
  const rows: PlacedBoardCardChip[][] = [];
  let row: PlacedBoardCardChip[] = [];
  let x = 0;
  let limit = firstRowWidth;
  for (let index = 0; index < chips.length; index += 1) {
    const chip = chips[index]!;
    const width = boardChipWidth(chip);
    if (row.length > 0 && x + width > limit) {
      if (rows.length + 1 >= maximumRows) {
        rows.push(withOverflowChip(row, chips.length - index, limit));
        return rows;
      }
      rows.push(row);
      row = [];
      x = 0;
      limit = BOARD_CARD_CONTENT_WIDTH;
    }
    row.push({ ...chip, x, width: Math.min(width, limit) });
    x += width + BOARD_CHIP_GAP;
  }
  rows.push(row);
  return rows;
}

function withOverflowChip(
  row: readonly PlacedBoardCardChip[],
  hidden: number,
  limit: number,
): PlacedBoardCardChip[] {
  const placed = [...row];
  let count = hidden;
  for (;;) {
    const more: BoardCardChip = {
      kind: "more",
      text: `+${count}`,
      description: `${count} more details`,
    };
    const width = boardChipWidth(more);
    const last = placed.at(-1);
    const x = last === undefined ? 0 : last.x + last.width + BOARD_CHIP_GAP;
    if (last === undefined || x + width <= limit) {
      placed.push({ ...more, x, width });
      return placed;
    }
    placed.pop();
    count += 1;
  }
}

function boardChipWidth(chip: BoardCardChip): number {
  if (chip.kind === "priority") return BOARD_CHIP_PRIORITY_WIDTH;
  if (chip.kind === "assignee") return BOARD_CHIP_AVATAR_WIDTH;
  if (isLabelChip(chip)) {
    if (chip.text.length === 0) return BOARD_CHIP_DOT_ONLY_WIDTH;
    // Slack for font differences, so text rarely clips.
    const width =
      BOARD_CHIP_PADDING_X * 2 +
      BOARD_CHIP_DOT_WIDTH +
      4 +
      chip.text.length * BOARD_CHIP_CHARACTER_WIDTH +
      2;
    return Math.min(BOARD_CARD_CONTENT_WIDTH, Math.ceil(width));
  }
  const icon =
    chip.kind === "estimate" || chip.kind === "more" || chip.kind === "field"
      ? 0
      : BOARD_CHIP_ICON_WIDTH + (chip.text.length > 0 ? 3 : 0);
  const width =
    BOARD_CHIP_PLAIN_PADDING_X * 2 +
    icon +
    // Slack for font differences, so short text such as "E2" rarely clips.
    (chip.text.length === 0 ? 0 : chip.text.length * BOARD_CHIP_PLAIN_CHARACTER_WIDTH + 2) +
    // Urgent due dates gain a fill with a little more padding.
    (chip.kind === "due" ? 2 : 0);
  return Math.min(BOARD_CARD_CONTENT_WIDTH, Math.ceil(width));
}

function initials(name: string): string {
  const words = name.split(/\s+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? [words[0]!, words.at(-1)!].map((word) => [...word][0])
      : [...name].slice(0, 2);
  return letters.join("").toLocaleUpperCase("en");
}

function truncate(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

const layoutCache = new WeakMap<BoardCanvasRecord, BoardLayout>();

/** Lays out columns at a fixed width in unscaled board units, growing to the tallest column. */
export function boardLayout(board: BoardCanvasRecord): BoardLayout {
  const cached = layoutCache.get(board);
  if (cached !== undefined) return cached;
  const top = BOARD_PADDING + BOARD_TITLE_HEIGHT;
  const columns = orderedBoardColumns(board).map(([id, column], index): BoardColumnLayout => {
    const x = BOARD_PADDING + index * (BOARD_COLUMN_WIDTH + BOARD_COLUMN_GAP);
    let y = top + BOARD_COLUMN_HEADER_HEIGHT;
    const cards = boardColumnCards(board, id).map(([cardId, card]) => {
      const height = boardCardHeight(card, board);
      const layout = {
        id: cardId,
        card,
        lines: boardCardLines(card.title),
        x: x + BOARD_COLUMN_PADDING,
        y,
        width: BOARD_COLUMN_WIDTH - BOARD_COLUMN_PADDING * 2,
        height,
      };
      y += height + BOARD_CARD_GAP;
      return layout;
    });
    const addCard = {
      x: x + BOARD_COLUMN_PADDING,
      y,
      width: BOARD_COLUMN_WIDTH - BOARD_COLUMN_PADDING * 2,
      height: BOARD_ADD_CARD_HEIGHT,
    };
    return {
      id,
      column,
      cards,
      addCard,
      x,
      y: top,
      width: BOARD_COLUMN_WIDTH,
      height: y + BOARD_ADD_CARD_HEIGHT + BOARD_COLUMN_PADDING - top,
    };
  });
  const columnHeight = Math.max(BOARD_MIN_COLUMN_HEIGHT, ...columns.map((column) => column.height));
  const count = Math.max(1, columns.length);
  const layout = {
    width: BOARD_PADDING * 2 + count * BOARD_COLUMN_WIDTH + (count - 1) * BOARD_COLUMN_GAP,
    height: top + columnHeight + BOARD_PADDING,
    columns: columns.map((column) => ({ ...column, height: columnHeight })),
  };
  layoutCache.set(board, layout);
  return layout;
}

/** Creates a titled board with the default columns. */
export function createBoardRecord(
  id: string,
  position: { readonly x: number; readonly y: number },
  createId: () => string,
  title = "Board",
): BoardCanvasRecord {
  const keys = spreadOrderKeys(DEFAULT_BOARD_COLUMN_NAMES.length);
  return {
    id,
    kind: "board",
    position: [canonicalCoordinate(position.x), canonicalCoordinate(position.y)],
    z: 0,
    title: title.trim() || "Board",
    columns: Object.fromEntries(
      DEFAULT_BOARD_COLUMN_NAMES.map((name, index) => [createId(), { name, order: keys[index]! }]),
    ),
    cards: {},
  };
}

export function renameBoard(board: BoardCanvasRecord, title: string): BoardCanvasRecord {
  const name = title.trim();
  return name.length === 0 || board.title === name ? board : { ...board, title: name };
}

/**
 * The board to copy when duplicating it: named as a copy and, for an empty copy, without cards.
 * Columns, labels, card templates and board settings are kept either way.
 */
export function boardDuplicateSource(board: BoardCanvasRecord, empty: boolean): BoardCanvasRecord {
  const title = board.title.trim().length === 0 ? board.title : `${board.title} copy`;
  return {
    ...board,
    title: title.slice(0, BOARD_TEXT_MAX),
    ...(empty ? { cards: {} } : {}),
  };
}

/** Appends a column; returns the board unchanged at the column limit. */
export function addBoardColumn(
  board: BoardCanvasRecord,
  id: string,
  name: string,
): BoardCanvasRecord {
  const columns = orderedBoardColumns(board);
  if (columns.length >= BOARD_COLUMN_MAX || board.columns[id] !== undefined) return board;
  const next = withColumnKeys(board, columns.length);
  const last = orderedBoardColumns(next).at(-1)?.[1].order;
  return { ...next, columns: { ...next.columns, [id]: { name, order: orderKeyBetween(last) } } };
}

export function renameBoardColumn(
  board: BoardCanvasRecord,
  columnId: string,
  name: string,
): BoardCanvasRecord {
  const column = board.columns[columnId];
  if (column === undefined || column.name === name) return board;
  return { ...board, columns: { ...board.columns, [columnId]: { ...column, name } } };
}

/**
 * Marks one column as the board's Done column and clears the mark from every other column; an
 * undefined `columnId` clears the mark.
 */
export function setBoardDoneColumn(
  board: BoardCanvasRecord,
  columnId: string | undefined,
): BoardCanvasRecord {
  if (columnId !== undefined && board.columns[columnId] === undefined) return board;
  let changed = false;
  const columns = Object.fromEntries(
    Object.entries(board.columns).map(([id, column]) => {
      const done = id === columnId;
      if ((column.done === true) === done) return [id, column];
      changed = true;
      const { done: _previous, ...rest } = column;
      return [id, done ? { ...rest, done: true as const } : rest];
    }),
  );
  return changed ? { ...board, columns } : board;
}

/** Sets a column's work-in-progress limit, clamped to 1–999, or removes it when undefined. */
export function setBoardColumnWipLimit(
  board: BoardCanvasRecord,
  columnId: string,
  limit: number | undefined,
): BoardCanvasRecord {
  const column = board.columns[columnId];
  if (column === undefined) return board;
  const next =
    limit === undefined || !Number.isFinite(limit)
      ? undefined
      : Math.min(BOARD_WIP_LIMIT_MAX, Math.max(1, Math.round(limit)));
  if (column.wipLimit === next) return board;
  const { wipLimit: _previous, ...rest } = column;
  return {
    ...board,
    columns: {
      ...board.columns,
      [columnId]: next === undefined ? rest : { ...rest, wipLimit: next },
    },
  };
}

/** Moves a column one place left (-1) or right (1). */
export function moveBoardColumn(
  board: BoardCanvasRecord,
  columnId: string,
  direction: -1 | 1,
): BoardCanvasRecord {
  const ids = orderedBoardColumns(board).map(([id]) => id);
  const index = ids.indexOf(columnId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= ids.length) return board;
  ids.splice(index, 1);
  ids.splice(target, 0, columnId);
  const order = placeKey(ids, target, (id) => board.columns[id]!.order);
  if (order === undefined) {
    const keys = spreadOrderKeys(ids.length);
    return {
      ...board,
      columns: Object.fromEntries(
        ids.map((id, position) => [id, { ...board.columns[id]!, order: keys[position]! }]),
      ),
    };
  }
  return {
    ...board,
    columns: { ...board.columns, [columnId]: { ...board.columns[columnId]!, order } },
  };
}

/** Deletes a column and its cards; the last column is kept. */
export function deleteBoardColumn(board: BoardCanvasRecord, columnId: string): BoardCanvasRecord {
  const columns = orderedBoardColumns(board);
  if (board.columns[columnId] === undefined || columns.length <= 1) return board;
  const removedCards = new Set(boardColumnCards(board, columnId).map(([id]) => id));
  const { [columnId]: _removed, ...rest } = board.columns;
  return pruneBoardTemplateSnapshots({
    ...board,
    columns: rest,
    cards: Object.fromEntries(Object.entries(board.cards).filter(([id]) => !removedCards.has(id))),
  });
}

/** Appends a card to a column. */
export function addBoardCard(
  board: BoardCanvasRecord,
  columnId: string,
  id: string,
  title: string,
): BoardCanvasRecord {
  if (board.columns[columnId] === undefined || board.cards[id] !== undefined) return board;
  return moveCardTo(
    { ...board, cards: { ...board.cards, [id]: { columnId, order: "V", title } } },
    id,
    columnId,
    Number.POSITIVE_INFINITY,
  );
}

export function renameBoardCard(
  board: BoardCanvasRecord,
  cardId: string,
  title: string,
): BoardCanvasRecord {
  const card = board.cards[cardId];
  if (card === undefined || card.title === title) return board;
  return { ...board, cards: { ...board.cards, [cardId]: { ...card, title } } };
}

export function deleteBoardCard(board: BoardCanvasRecord, cardId: string): BoardCanvasRecord {
  if (board.cards[cardId] === undefined) return board;
  const { [cardId]: _removed, ...cards } = board.cards;
  return pruneBoardTemplateSnapshots({ ...board, cards });
}

/** Drops kept template definitions that no card on the board uses any more. */
export function pruneBoardTemplateSnapshots(board: BoardCanvasRecord): BoardCanvasRecord {
  if (board.cardTemplates === undefined) return board;
  const used = new Set(Object.values(board.cards).map((card) => card.template));
  const kept = Object.entries(board.cardTemplates).filter(([id]) => used.has(id));
  if (kept.length === Object.keys(board.cardTemplates).length) return board;
  const { cardTemplates: _previous, ...rest } = board;
  return kept.length === 0 ? rest : { ...rest, cardTemplates: Object.fromEntries(kept) };
}

export type BoardCardDetailField =
  | "due"
  | "priority"
  | "labels"
  | "assignee"
  | "checklist"
  | "color"
  | "estimate"
  | "notes";

/** Detail fields in the order the card detail popover lists them. */
export const BOARD_CARD_DETAIL_FIELDS: readonly BoardCardDetailField[] = [
  "due",
  "priority",
  "labels",
  "assignee",
  "checklist",
  "estimate",
  "color",
  "notes",
];

/** Sets one detail field of a card, or removes it when `value` is undefined. */
export function setBoardCardDetail<Field extends BoardCardDetailField>(
  board: BoardCanvasRecord,
  cardId: string,
  field: Field,
  value: BoardCard[Field] | undefined,
): BoardCanvasRecord {
  return updateCard(board, cardId, (card) => {
    if (card[field] === value) return card;
    const { [field]: _previous, ...rest } = card;
    return (value === undefined ? rest : { ...rest, [field]: value }) as BoardCard;
  });
}

/** Adds or removes one board label on a card; an empty label set is removed. */
export function toggleBoardCardLabel(
  board: BoardCanvasRecord,
  cardId: string,
  labelId: string,
): BoardCanvasRecord {
  if (board.labels?.[labelId] === undefined) return board;
  return updateCard(board, cardId, (card) => {
    const { [labelId]: present, ...others } = card.labels ?? {};
    const labels = present === true ? others : { ...others, [labelId]: true as const };
    const { labels: _previous, ...rest } = card;
    return Object.keys(labels).length === 0 ? rest : { ...rest, labels };
  });
}

/** Defines a board label after the others; returns the board unchanged at the label limit. */
export function addBoardLabel(
  board: BoardCanvasRecord,
  id: string,
  label: Pick<BoardLabel, "name" | "color">,
): BoardCanvasRecord {
  const labels = board.labels ?? {};
  if (labels[id] !== undefined || Object.keys(labels).length >= BOARD_LABEL_MAX) return board;
  const ordered = orderedBoardLabels(board);
  const last = ordered.at(-1)?.[1].order;
  if (last !== undefined && last.length < ORDER_KEY_REBALANCE_LENGTH) {
    return { ...board, labels: { ...labels, [id]: { ...label, order: orderKeyBetween(last) } } };
  }
  // Unordered or crowded keys: give every label a fresh key so the new one lands last.
  const keys = spreadOrderKeys(ordered.length + 1);
  return {
    ...board,
    labels: {
      ...Object.fromEntries(
        ordered.map(([labelId, item], index) => [labelId, { ...item, order: keys[index]! }]),
      ),
      [id]: { ...label, order: keys.at(-1)! },
    },
  };
}

export function updateBoardLabel(
  board: BoardCanvasRecord,
  id: string,
  label: Pick<BoardLabel, "name" | "color">,
): BoardCanvasRecord {
  const current = board.labels?.[id];
  if (current === undefined || (current.name === label.name && current.color === label.color)) {
    return board;
  }
  return { ...board, labels: { ...board.labels, [id]: { ...current, ...label } } };
}

/** Moves a label to `index` in the board's label order, shared by every card. */
export function moveBoardLabel(
  board: BoardCanvasRecord,
  id: string,
  index: number,
): BoardCanvasRecord {
  const labels = board.labels;
  if (labels?.[id] === undefined) return board;
  const ids = orderedBoardLabels(board).map(([labelId]) => labelId);
  const from = ids.indexOf(id);
  const target = Math.max(0, Math.min(ids.length - 1, Math.trunc(index)));
  if (from === target) return board;
  ids.splice(from, 1);
  ids.splice(target, 0, id);
  const allOrdered = ids.every((labelId) => labels[labelId]!.order !== undefined);
  const order = allOrdered
    ? placeKey(ids, target, (labelId) => labels[labelId]!.order!)
    : undefined;
  if (order === undefined) {
    const keys = spreadOrderKeys(ids.length);
    return {
      ...board,
      labels: Object.fromEntries(
        ids.map((labelId, position) => [labelId, { ...labels[labelId]!, order: keys[position]! }]),
      ),
    };
  }
  return { ...board, labels: { ...labels, [id]: { ...labels[id], order } } };
}

/** Deletes a board label and removes it from every card. */
export function deleteBoardLabel(board: BoardCanvasRecord, id: string): BoardCanvasRecord {
  if (board.labels?.[id] === undefined) return board;
  const { [id]: _removed, ...labels } = board.labels;
  const { labels: _previous, ...rest } = board;
  const cards = Object.fromEntries(
    Object.entries(board.cards).map(([cardId, card]) => {
      if (card.labels?.[id] === undefined) return [cardId, card];
      const { [id]: _label, ...remaining } = card.labels;
      const { labels: _cardLabels, ...cardRest } = card;
      return [
        cardId,
        Object.keys(remaining).length === 0 ? cardRest : { ...cardRest, labels: remaining },
      ];
    }),
  );
  return Object.keys(labels).length === 0 ? { ...rest, cards } : { ...rest, labels, cards };
}

/** Stores the card face density; compact is the default and is not stored. */
export function setBoardDensity(
  board: BoardCanvasRecord,
  density: BoardDensity,
): BoardCanvasRecord {
  if (boardDensity(board) === density) return board;
  const { density: _previous, ...rest } = board;
  return density === "detailed" ? { ...rest, density } : rest;
}

/** Appends a checklist item; returns the board unchanged at the item limit. */
export function addBoardChecklistItem(
  board: BoardCanvasRecord,
  cardId: string,
  itemId: string,
  text: string,
): BoardCanvasRecord {
  return updateCard(board, cardId, (card) => {
    const checklist = card.checklist ?? {};
    if (checklist[itemId] !== undefined || Object.keys(checklist).length >= BOARD_CHECKLIST_MAX) {
      return card;
    }
    let ordered = orderedBoardChecklist(card);
    let last = ordered.at(-1)?.[1].order;
    let items = checklist;
    if (last !== undefined && last.length >= ORDER_KEY_REBALANCE_LENGTH) {
      const keys = spreadOrderKeys(ordered.length);
      items = Object.fromEntries(
        ordered.map(([id, item], index) => [id, { ...item, order: keys[index]! }]),
      );
      ordered = Object.entries(items);
      last = keys.at(-1);
    }
    return {
      ...card,
      checklist: { ...items, [itemId]: { text, done: false, order: orderKeyBetween(last) } },
    };
  });
}

export function updateBoardChecklistItem(
  board: BoardCanvasRecord,
  cardId: string,
  itemId: string,
  change: Partial<Pick<BoardChecklistItem, "text" | "done">>,
): BoardCanvasRecord {
  return updateCard(board, cardId, (card) => {
    const item = card.checklist?.[itemId];
    if (item === undefined) return card;
    const next = { ...item, ...change };
    if (next.text === item.text && next.done === item.done) return card;
    // Scores from older files are dropped once the subtask changes.
    const { text, done, order } = next;
    return { ...card, checklist: { ...card.checklist, [itemId]: { text, done, order } } };
  });
}

/** Posts, edits, or deletes one timeline entry without replacing other entries. */
export function updateBoardCardComment(
  board: BoardCanvasRecord,
  cardId: string,
  commentId: string,
  authorId: string,
  change: (previous: BoardCardComment | undefined) => BoardCardComment | undefined,
): BoardCanvasRecord {
  return updateCard(board, cardId, (card) => {
    const previous = card.comments?.[commentId];
    if (previous !== undefined && previous.authorId !== authorId) return card;
    const next = change(previous);
    if (next === previous || (next !== undefined && next.authorId !== authorId)) return card;
    const comments = { ...card.comments };
    if (next === undefined) delete comments[commentId];
    else comments[commentId] = next;
    const { comments: _previous, ...rest } = card;
    return Object.keys(comments).length === 0 ? rest : { ...rest, comments };
  });
}

/** Deletes a checklist item; an empty checklist is removed. */
export function deleteBoardChecklistItem(
  board: BoardCanvasRecord,
  cardId: string,
  itemId: string,
): BoardCanvasRecord {
  return updateCard(board, cardId, (card) => {
    if (card.checklist?.[itemId] === undefined) return card;
    const { [itemId]: _removed, ...checklist } = card.checklist;
    const { checklist: _previous, ...rest } = card;
    return Object.keys(checklist).length === 0 ? rest : { ...rest, checklist };
  });
}

function updateCard(
  board: BoardCanvasRecord,
  cardId: string,
  update: (card: BoardCard) => BoardCard,
): BoardCanvasRecord {
  const card = board.cards[cardId];
  if (card === undefined) return board;
  const next = update(card);
  return next === card ? board : { ...board, cards: { ...board.cards, [cardId]: next } };
}

/** Links a card to a page, or removes the link when `pageId` is undefined. */
export function setBoardCardLink(
  board: BoardCanvasRecord,
  cardId: string,
  pageId: string | undefined,
): BoardCanvasRecord {
  const card = board.cards[cardId];
  if (card === undefined || card.pageId === pageId) return board;
  const { pageId: _previous, ...rest } = card;
  return {
    ...board,
    cards: { ...board.cards, [cardId]: pageId === undefined ? rest : { ...rest, pageId } },
  };
}

/**
 * Moves a card to `index` among the other cards of a column; an index past the end appends.
 * Only the moved card changes unless its neighbors' keys are exhausted.
 */
export function moveBoardCard(
  board: BoardCanvasRecord,
  cardId: string,
  columnId: string,
  index: number,
): BoardCanvasRecord {
  if (board.cards[cardId] === undefined || board.columns[columnId] === undefined) return board;
  const current = boardColumnCards(board, columnId).map(([id]) => id);
  const currentIndex = current.indexOf(cardId);
  const sameColumn = board.cards[cardId].columnId === columnId && currentIndex >= 0;
  const others = current.filter((id) => id !== cardId);
  const target = Math.max(0, Math.min(others.length, index));
  if (sameColumn && currentIndex === target) return board;
  return moveCardTo(board, cardId, columnId, target);
}

/**
 * Gives a duplicated board fresh column and card IDs, keeping order, links and details. When
 * given, `cardIds` receives each original card ID mapped to its copy, so notes can follow.
 */
export function remapBoardIds(
  board: BoardCanvasRecord,
  createId: () => string,
  cardIds?: Map<string, string>,
): BoardCanvasRecord {
  const columnIds = new Map(Object.keys(board.columns).map((id) => [id, createId()]));
  const firstColumnId = orderedBoardColumns(board)[0]?.[0];
  return {
    ...board,
    columns: Object.fromEntries(
      Object.entries(board.columns).map(([id, column]) => [columnIds.get(id)!, column]),
    ),
    cards: Object.fromEntries(
      Object.entries(board.cards).flatMap(([originalId, card]) => {
        const columnId =
          columnIds.get(card.columnId) ??
          (firstColumnId === undefined ? undefined : columnIds.get(firstColumnId));
        if (columnId === undefined) return [];
        const id = createId();
        cardIds?.set(originalId, id);
        return [[id, { ...card, columnId }]];
      }),
    ),
  };
}

/**
 * Renders a board as Markdown: a heading, one subheading per column and a list of cards. Linked
 * cards become `[[target]]` links when `linkTarget` names the page.
 */
export function boardMarkdown(
  board: BoardCanvasRecord,
  linkTarget: (pageId: string) => string | undefined = () => undefined,
): string {
  const sections = [`## ${singleLine(board.title) || "Board"}`];
  for (const [id, column] of orderedBoardColumns(board)) {
    const cards = boardColumnCards(board, id).map(([, card]) => {
      const title = singleLine(card.title);
      const target = card.pageId === undefined ? undefined : linkTarget(card.pageId);
      const fields = boardCardFieldValues(board, card)
        .map(({ field, text }) => `${singleLine(field.name)}: ${singleLine(text)}`)
        .join("; ");
      return `- ${title}${target === undefined ? "" : ` ([[${target}]])`}${fields.length > 0 ? ` — ${fields}` : ""}`;
    });
    sections.push(
      [`### ${singleLine(column.name) || "Untitled"}`, cards.length ? cards.join("\n") : "_Empty_"]
        .filter(Boolean)
        .join("\n\n"),
    );
  }
  return sections.join("\n\n");
}

function moveCardTo(
  board: BoardCanvasRecord,
  cardId: string,
  columnId: string,
  index: number,
): BoardCanvasRecord {
  const others = boardColumnCards(board, columnId)
    .map(([id]) => id)
    .filter((id) => id !== cardId);
  const target = Math.max(0, Math.min(others.length, index));
  const ids = [...others];
  ids.splice(target, 0, cardId);
  const order = placeKey(ids, target, (id) => board.cards[id]!.order);
  if (order !== undefined) {
    return {
      ...board,
      cards: { ...board.cards, [cardId]: { ...board.cards[cardId]!, columnId, order } },
    };
  }
  // Neighbors share a key or keys grew long: renumber this column once.
  const keys = spreadOrderKeys(ids.length);
  const cards = { ...board.cards };
  ids.forEach((id, position) => {
    cards[id] = { ...cards[id]!, columnId, order: keys[position]! };
  });
  return { ...board, cards };
}

/** A key placing `ids[index]` between its neighbors, or undefined when they leave no room. */
function placeKey(
  ids: readonly string[],
  index: number,
  orderOf: (id: string) => string,
): string | undefined {
  const before = index > 0 ? orderOf(ids[index - 1]!) : undefined;
  const after = index < ids.length - 1 ? orderOf(ids[index + 1]!) : undefined;
  if (before !== undefined && after !== undefined && compareCodeUnits(before, after) >= 0) {
    return undefined;
  }
  const key = orderKeyBetween(before, after);
  return key.length > ORDER_KEY_REBALANCE_LENGTH ? undefined : key;
}

function withColumnKeys(board: BoardCanvasRecord, count: number): BoardCanvasRecord {
  const last = orderedBoardColumns(board).at(-1)?.[1].order;
  if (last === undefined || last.length < ORDER_KEY_REBALANCE_LENGTH) return board;
  const keys = spreadOrderKeys(count);
  return {
    ...board,
    columns: Object.fromEntries(
      orderedBoardColumns(board).map(([id, column], index) => [
        id,
        { ...column, order: keys[index]! },
      ]),
    ),
  };
}

function midpoint(before: string, after: string | undefined): string {
  if (after !== undefined) {
    let shared = 0;
    while ((before[shared] ?? "0") === after[shared]) shared += 1;
    if (shared > 0) {
      return after.slice(0, shared) + midpoint(before.slice(shared), after.slice(shared));
    }
  }
  const low = before.length > 0 ? ORDER_DIGITS.indexOf(before[0]!) : 0;
  const high = after !== undefined ? ORDER_DIGITS.indexOf(after[0]!) : ORDER_DIGITS.length;
  if (high - low > 1) return ORDER_DIGITS[Math.round((low + high) / 2)]!;
  if (after !== undefined && after.length > 1) return after.slice(0, 1);
  return ORDER_DIGITS[low]! + midpoint(before.slice(1), undefined);
}

function compareOrdered(
  left: readonly [string, { readonly order: string }],
  right: readonly [string, { readonly order: string }],
): number {
  return compareCodeUnits(left[1].order, right[1].order) || compareCodeUnits(left[0], right[0]);
}

function singleLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
