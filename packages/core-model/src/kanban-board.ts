import {
  BOARD_COLUMN_MAX,
  BOARD_ORDER_KEY_MAX,
  canonicalCoordinate,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardColumn,
} from "./canonical-format.js";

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

/** Card height in world units. */
export function boardCardHeight(card: BoardCard): number {
  return (
    BOARD_CARD_PADDING_Y * 2 +
    boardCardLines(card.title) * BOARD_CARD_LINE_HEIGHT +
    (card.pageId === undefined ? 0 : BOARD_CARD_LINK_HEIGHT)
  );
}

const layoutCache = new WeakMap<BoardCanvasRecord, BoardLayout>();

/** Lays out columns side by side at a fixed width; the board grows to its tallest column. */
export function boardLayout(board: BoardCanvasRecord): BoardLayout {
  const cached = layoutCache.get(board);
  if (cached !== undefined) return cached;
  const top = BOARD_PADDING + BOARD_TITLE_HEIGHT;
  const columns = orderedBoardColumns(board).map(([id, column], index): BoardColumnLayout => {
    const x = BOARD_PADDING + index * (BOARD_COLUMN_WIDTH + BOARD_COLUMN_GAP);
    let y = top + BOARD_COLUMN_HEADER_HEIGHT;
    const cards = boardColumnCards(board, id).map(([cardId, card]) => {
      const height = boardCardHeight(card);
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
    title,
    columns: Object.fromEntries(
      DEFAULT_BOARD_COLUMN_NAMES.map((name, index) => [createId(), { name, order: keys[index]! }]),
    ),
    cards: {},
  };
}

export function renameBoard(board: BoardCanvasRecord, title: string): BoardCanvasRecord {
  return board.title === title ? board : { ...board, title };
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
  return {
    ...board,
    columns: rest,
    cards: Object.fromEntries(Object.entries(board.cards).filter(([id]) => !removedCards.has(id))),
  };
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
  return { ...board, cards };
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

/** Gives a duplicated board fresh column and card IDs, keeping order and links. */
export function remapBoardIds(board: BoardCanvasRecord, createId: () => string): BoardCanvasRecord {
  const columnIds = new Map(Object.keys(board.columns).map((id) => [id, createId()]));
  const firstColumnId = orderedBoardColumns(board)[0]?.[0];
  return {
    ...board,
    columns: Object.fromEntries(
      Object.entries(board.columns).map(([id, column]) => [columnIds.get(id)!, column]),
    ),
    cards: Object.fromEntries(
      Object.entries(board.cards).flatMap(([, card]) => {
        const columnId =
          columnIds.get(card.columnId) ??
          (firstColumnId === undefined ? undefined : columnIds.get(firstColumnId));
        return columnId === undefined ? [] : [[createId(), { ...card, columnId }]];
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
      return `- ${title}${target === undefined ? "" : ` ([[${target}]])`}`;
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
