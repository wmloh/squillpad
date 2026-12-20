import {
  addBoardCard,
  addBoardCardFromTemplate,
  addBoardColumn,
  BOARD_CARD_LINE_HEIGHT,
  BOARD_CARD_MAX,
  BOARD_COLUMN_GAP,
  BOARD_COLUMN_HEADER_HEIGHT,
  BOARD_COLUMN_MAX,
  BOARD_PADDING,
  BOARD_TEXT_MAX,
  BOARD_TITLE_HEIGHT,
  BOARD_WIP_LIMIT_MAX,
  boardCardMarkdown,
  boardColumnOverLimit,
  boardDensity,
  boardDoneColumnId,
  boardFilterMatches,
  boardLayout,
  cardTemplateViolations,
  EMPTY_BOARD_FILTER,
  isBoardFilterActive,
  localIsoDate,
  deleteBoardCard,
  deleteBoardColumn,
  moveBoardCard,
  moveBoardColumn,
  renameBoard,
  renameBoardCard,
  renameBoardColumn,
  setBoardCardLink,
  setBoardColumnWipLimit,
  setBoardDensity,
  setBoardDoneColumn,
  wrapBoardCardTitle,
  type BoardCanvasRecord,
  type BoardFilter,
  type BoardLayout,
  type CardTemplate,
  type PageLinkTarget,
} from "@squillpad/core-model";
import {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { dismissAnimatedMenuFromInteraction } from "./animated-menu";
import { KanbanBoardFilter } from "./KanbanBoardFilter";
import { KanbanBoardContext, KanbanCardChips } from "./KanbanCardDetails";
import { KanbanMenu } from "./KanbanMenu";
import { usePageLinks, type PageLinkServices } from "./page-links";

/** Below this zoom, cards render as plain bars without text or controls. */
export const BOARD_LOW_DETAIL_ZOOM = 0.4;
/** Screen pixels a card must travel before a press becomes a drag. */
const CARD_DRAG_THRESHOLD = 4;

export type BoardUpdate = (board: BoardCanvasRecord) => BoardCanvasRecord;

/** Where a dragged Markdown block would land on a board, in board units. */
export interface BoardBlockDrop {
  readonly boardId: string;
  readonly point: { readonly x: number; readonly y: number };
}

/** Canvas services that move content between a board and the rest of the canvas. */
export interface KanbanCanvasServices {
  /** A Markdown block being dragged over a board column, shown as a drop indicator. */
  readonly blockDrop?: BoardBlockDrop | undefined;
  /** A card to highlight briefly after jumping to it. */
  readonly selectedCard?: { readonly boardId: string; readonly cardId: string } | undefined;
  readonly onSelectCard?: (boardId: string, cardId: string, trigger: HTMLElement) => void;
  readonly revealedCard?: { readonly boardId: string; readonly cardId: string } | undefined;
  /**
   * Replaces a card dropped outside its board with a Markdown note at the pointer, keeping the
   * pointer's offset from the card's corner (`grab`, in world units), as one undo step.
   */
  readonly moveCardToNote?: (
    boardId: string,
    cardId: string,
    source: string,
    client: { readonly x: number; readonly y: number },
    grab: { readonly x: number; readonly y: number },
  ) => void;
  /**
   * Places a copy of the board beside it, with or without its cards, as one undo step. Card
   * descriptions are copied with their cards.
   */
  readonly duplicateBoard?: (boardId: string, empty: boolean) => void;
  /** Creates cards from text dropped on a column, as one undo step. */
  readonly dropTextOnBoard?: (
    boardId: string,
    columnId: string,
    index: number,
    text: string,
  ) => void;
}

export interface KanbanBoardProps {
  readonly board: BoardCanvasRecord;
  /** Content edits are allowed: the canvas is writable, the select tool is active and the board is unlocked. */
  readonly editable: boolean;
  /** Linked pages can be opened from cards. */
  readonly navigable: boolean;
  readonly lowDetail: boolean;
  /** Applies one board edit to the latest record as one undo step. */
  readonly onUpdate: (update: BoardUpdate) => void;
  readonly createId: () => string;
  /** Page Markdown sources, which hold card notes under their card IDs. */
  readonly noteSources?: Readonly<Record<string, string>>;
  readonly onNoteChange?: ((cardId: string, source: string) => void) | undefined;
  readonly canvas?: KanbanCanvasServices | undefined;
}

type Editing =
  | { readonly kind: "board" }
  | { readonly kind: "column"; readonly id: string }
  | { readonly kind: "wip"; readonly id: string }
  | { readonly kind: "card"; readonly id: string }
  | { readonly kind: "add-card"; readonly columnId: string };

interface CardDrag {
  readonly cardId: string;
  readonly pointerId: number;
  readonly startClient: { readonly x: number; readonly y: number };
  /** Pointer offset from the card's top-left corner, in board units. */
  readonly grab: { readonly x: number; readonly y: number };
  readonly active: boolean;
  readonly point: { readonly x: number; readonly y: number };
  /** The pointer is outside the board, so a drop makes a Markdown note. */
  readonly outside: boolean;
}

/** Board units a dragged card's pointer must leave the board by before it becomes a note. */
const CARD_LEAVE_MARGIN = 8;

interface DropTarget {
  readonly columnId: string;
  readonly index: number;
  readonly indicator: { readonly x: number; readonly y: number; readonly width: number };
}

const NO_NOTES: Readonly<Record<string, string>> = {};

/**
 * A Kanban board drawn from its shared layout, with inline editing and card dragging. Callbacks
 * are kept stable, so camera moves and unrelated canvas renders skip the board's cards.
 */
export function KanbanBoard(props: KanbanBoardProps) {
  const latest = useRef(props);
  latest.current = props;
  const [stable] = useState(() => ({
    onUpdate: (update: BoardUpdate) => latest.current.onUpdate(update),
    createId: () => latest.current.createId(),
    selectCard: (cardId: string, trigger: HTMLElement) =>
      latest.current.canvas?.onSelectCard?.(latest.current.board.id, cardId, trigger),
    onNoteChange: (cardId: string, source: string) => latest.current.onNoteChange?.(cardId, source),
    moveCardToNote: ((...args) => latest.current.canvas?.moveCardToNote?.(...args)) as NonNullable<
      KanbanCanvasServices["moveCardToNote"]
    >,
    dropTextOnBoard: ((...args) =>
      latest.current.canvas?.dropTextOnBoard?.(...args)) as NonNullable<
      KanbanCanvasServices["dropTextOnBoard"]
    >,
    duplicateBoard: (boardId: string, empty: boolean) =>
      latest.current.canvas?.duplicateBoard?.(boardId, empty),
  }));
  const { board, canvas } = props;
  return (
    <KanbanBoardView
      board={board}
      editable={props.editable}
      navigable={props.navigable}
      lowDetail={props.lowDetail}
      noteSources={props.noteSources ?? NO_NOTES}
      blockPoint={canvas?.blockDrop?.boardId === board.id ? canvas.blockDrop.point : undefined}
      revealedCardId={
        canvas?.revealedCard?.boardId === board.id ? canvas.revealedCard.cardId : undefined
      }
      selectedCardId={
        canvas?.selectedCard?.boardId === board.id ? canvas.selectedCard.cardId : undefined
      }
      selectCard={canvas?.onSelectCard === undefined ? undefined : stable.selectCard}
      onUpdate={stable.onUpdate}
      createId={stable.createId}
      onNoteChange={props.onNoteChange === undefined ? undefined : stable.onNoteChange}
      moveCardToNote={canvas?.moveCardToNote === undefined ? undefined : stable.moveCardToNote}
      dropTextOnBoard={canvas?.dropTextOnBoard === undefined ? undefined : stable.dropTextOnBoard}
      duplicateBoard={canvas?.duplicateBoard === undefined ? undefined : stable.duplicateBoard}
    />
  );
}

interface KanbanBoardViewProps {
  readonly board: BoardCanvasRecord;
  readonly editable: boolean;
  readonly navigable: boolean;
  readonly lowDetail: boolean;
  readonly noteSources: Readonly<Record<string, string>>;
  readonly blockPoint: { readonly x: number; readonly y: number } | undefined;
  readonly revealedCardId: string | undefined;
  readonly selectedCardId: string | undefined;
  readonly selectCard: ((cardId: string, trigger: HTMLElement) => void) | undefined;
  readonly onUpdate: (update: BoardUpdate) => void;
  readonly createId: () => string;
  readonly onNoteChange: ((cardId: string, source: string) => void) | undefined;
  readonly moveCardToNote: KanbanCanvasServices["moveCardToNote"];
  readonly dropTextOnBoard: KanbanCanvasServices["dropTextOnBoard"];
  readonly duplicateBoard: KanbanCanvasServices["duplicateBoard"];
}

const KanbanBoardView = memo(function KanbanBoardView({
  board,
  editable,
  navigable,
  lowDetail,
  onUpdate,
  createId,
  noteSources,
  onNoteChange,
  blockPoint: externalBlockPoint,
  revealedCardId,
  selectedCardId,
  selectCard,
  moveCardToNote,
  dropTextOnBoard,
  duplicateBoard,
}: KanbanBoardViewProps) {
  const links = usePageLinks();
  const {
    cardTemplates = [],
    manageCardTemplates,
    fillCardTemplate,
    isPinnedToHome,
    toggleHomePin,
    homePinsFull,
  } = useContext(KanbanBoardContext);
  const pinned = isPinnedToHome?.(board.id) === true;
  const today = localIsoDate();
  const detailed = boardDensity(board) === "detailed";
  const layout = boardLayout(board);
  const scale = board.scale ?? 1;
  const doneColumnId = boardDoneColumnId(board);
  const rootRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<Editing>();
  const [linking, setLinking] = useState<string>();
  const [drag, setDrag] = useState<CardDrag>();
  const [filter, setFilter] = useState<BoardFilter>(EMPTY_BOARD_FILTER);
  const [textDrop, setTextDrop] = useState<DropTarget>();
  const dragRef = useRef<CardDrag | undefined>(undefined);
  dragRef.current = drag;
  const interactive = editable && !lowDetail;
  const filtering = isBoardFilterActive(filter);
  const matches = useMemo(
    () => boardFilterMatches(board, filter, today, noteSources),
    [board, filter, today, noteSources],
  );
  const cardTotal = Object.keys(board.cards).length;
  const templateChoices = fillCardTemplate === undefined ? [] : cardTemplates;

  /** Asks the host for a template card's values, then adds the card as one undo step. */
  const addFromTemplate = (columnId: string, template: CardTemplate) => {
    void fillCardTemplate?.({ board, columnId, template }).then((result) => {
      if (result === undefined) return;
      const id = createId();
      onUpdate((latest) =>
        addBoardCardFromTemplate(latest, columnId, id, result.template, result.draft, createId),
      );
      const notes = result.draft.notes.trim();
      if (notes.length > 0) onNoteChange?.(id, notes);
      focusCardSoon(rootRef.current, id);
    });
  };

  useEffect(() => {
    if (!interactive) {
      setEditing(undefined);
      setLinking(undefined);
      setDrag(undefined);
      setTextDrop(undefined);
    }
  }, [interactive]);

  // Board menus are component-owned, so they apply the outside-dismissal contract themselves.
  useEffect(() => {
    const dismiss = (event: Event) => {
      for (const menu of rootRef.current?.querySelectorAll<HTMLDetailsElement>(
        "details.kanban-menu[open]",
      ) ?? []) {
        dismissAnimatedMenuFromInteraction(menu, event.target);
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, []);

  const boardPoint = (clientX: number, clientY: number) => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect === undefined || rect.width === 0) return { x: 0, y: 0 };
    const scale = rect.width / layout.width;
    return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
  };

  const finishEditing = () => setEditing(undefined);

  const startCardDrag = (event: ReactPointerEvent<HTMLElement>, cardId: string) => {
    if (!interactive || event.button !== 0 || !event.isPrimary) return;
    if (
      event.target instanceof Element &&
      event.target.closest("button, a, details, input, textarea")
    )
      return;
    event.stopPropagation();
    // Keeps the press from starting a text selection; focus moves to the card instead.
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const card = layout.columns
      .flatMap((column) => column.cards)
      .find((item) => item.id === cardId);
    if (card === undefined) return;
    const point = boardPoint(event.clientX, event.clientY);
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      cardId,
      pointerId: event.pointerId,
      startClient: { x: event.clientX, y: event.clientY },
      grab: { x: point.x - card.x, y: point.y - card.y },
      active: false,
      point,
      outside: false,
    });
  };

  const outsideBoard = (point: { readonly x: number; readonly y: number }) =>
    moveCardToNote !== undefined &&
    (point.x < -CARD_LEAVE_MARGIN ||
      point.y < -CARD_LEAVE_MARGIN ||
      point.x > layout.width + CARD_LEAVE_MARGIN ||
      point.y > layout.height + CARD_LEAVE_MARGIN);

  const moveCardDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const current = dragRef.current;
    if (current === undefined || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const active =
      current.active ||
      Math.hypot(event.clientX - current.startClient.x, event.clientY - current.startClient.y) >
        CARD_DRAG_THRESHOLD;
    const point = boardPoint(event.clientX, event.clientY);
    setDrag({ ...current, active, point, outside: active && outsideBoard(point) });
  };

  const endCardDrag = (event: ReactPointerEvent<HTMLElement>, cancel = false) => {
    const current = dragRef.current;
    if (current === undefined || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    setDrag(undefined);
    if (cancel) return;
    if (!current.active) {
      selectCard?.(current.cardId, event.currentTarget);
      return;
    }
    const point = boardPoint(event.clientX, event.clientY);
    if (outsideBoard(point)) {
      const source = boardCardMarkdown(
        board,
        current.cardId,
        noteSources[current.cardId] ?? "",
        (pageId) => links?.index.linkTarget(pageId),
      );
      moveCardToNote?.(
        board.id,
        current.cardId,
        source,
        { x: event.clientX, y: event.clientY },
        { x: current.grab.x * scale, y: current.grab.y * scale },
      );
      return;
    }
    const target = dropTarget(layout, point, current.cardId);
    if (target !== undefined) {
      onUpdate((latest) => moveBoardCard(latest, current.cardId, target.columnId, target.index));
    }
  };

  const columnIds = layout.columns.map((column) => column.id);
  const moveCardBy = (cardId: string, columnStep: number, indexStep: number) => {
    const column = layout.columns.find((item) => item.cards.some((card) => card.id === cardId));
    if (column === undefined) return;
    const index = column.cards.findIndex((card) => card.id === cardId);
    if (columnStep !== 0) {
      const target = columnIds[columnIds.indexOf(column.id) + columnStep];
      if (target === undefined) return;
      const targetColumn = layout.columns.find((item) => item.id === target)!;
      onUpdate((latest) =>
        moveBoardCard(latest, cardId, target, Math.min(index, targetColumn.cards.length)),
      );
    } else if (index + indexStep >= 0 && index + indexStep < column.cards.length) {
      onUpdate((latest) => moveBoardCard(latest, cardId, column.id, index + indexStep));
    }
    focusCardSoon(rootRef.current, cardId);
  };

  const cardKeyDown = (event: ReactKeyboardEvent<HTMLElement>, cardId: string) => {
    if (event.target !== event.currentTarget) return;
    if ((interactive || navigable) && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopPropagation();
      selectCard?.(cardId, event.currentTarget);
      return;
    }
    if (!interactive) return;
    if (event.key === "F2") {
      event.preventDefault();
      setEditing({ kind: "card", id: cardId });
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onUpdate((latest) => deleteBoardCard(latest, cardId));
    } else if (event.altKey && event.key.startsWith("Arrow")) {
      event.preventDefault();
      const steps = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      } as const;
      const step = steps[event.key as keyof typeof steps];
      if (step !== undefined) moveCardBy(cardId, step[0], step[1]);
    }
  };

  const blockPoint = interactive ? externalBlockPoint : undefined;
  const target =
    drag?.active === true && !drag.outside
      ? dropTarget(layout, drag.point, drag.cardId)
      : blockPoint !== undefined
        ? dropTarget(layout, blockPoint, "")
        : textDrop;

  // Text dragged from a Markdown editor, a rendered note or another app becomes cards.
  const acceptsText = (event: ReactDragEvent<HTMLElement>) =>
    interactive &&
    dropTextOnBoard !== undefined &&
    event.dataTransfer.types.includes("text/plain") &&
    !event.dataTransfer.types.includes("Files");
  const textDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!acceptsText(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const allowed = event.dataTransfer.effectAllowed;
    event.dataTransfer.dropEffect = allowed === "copy" || allowed === "copyLink" ? "copy" : "move";
    const next = dropTarget(layout, boardPoint(event.clientX, event.clientY), "");
    setTextDrop((current) =>
      current?.columnId === next?.columnId && current?.index === next?.index ? current : next,
    );
  };
  const textDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    ) {
      setTextDrop(undefined);
    }
  };
  const textDropped = (event: ReactDragEvent<HTMLElement>) => {
    if (!acceptsText(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setTextDrop(undefined);
    const text = event.dataTransfer.getData("text/plain");
    const drop = dropTarget(layout, boardPoint(event.clientX, event.clientY), "");
    if (drop !== undefined && text.trim().length > 0) {
      dropTextOnBoard?.(board.id, drop.columnId, drop.index, text);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`kanban-board${lowDetail ? " is-low-detail" : ""}${drag?.active === true ? " is-dragging" : ""}${filtering ? " is-filtered" : ""}`}
      style={{
        width: layout.width,
        height: layout.height,
        transform: scale === 1 ? undefined : `scale(${scale})`,
        transformOrigin: "top left",
      }}
      aria-label={`Kanban board ${board.title}`}
      onDragOver={textDragOver}
      onDragLeave={textDragLeave}
      onDrop={textDropped}
    >
      <div
        className="kanban-board__header"
        style={{
          left: BOARD_PADDING,
          top: BOARD_PADDING,
          width: layout.width - BOARD_PADDING * 2,
          height: BOARD_TITLE_HEIGHT,
        }}
      >
        {editing?.kind === "board" ? (
          <InlineText
            className="kanban-board__title-input"
            label="Board title"
            value={board.title}
            onCommit={(title) => onUpdate((latest) => renameBoard(latest, title))}
            onDone={finishEditing}
          />
        ) : (
          <h3
            className="kanban-board__title"
            onDoubleClick={(event) => {
              if (!interactive) return;
              event.stopPropagation();
              setEditing({ kind: "board" });
            }}
          >
            {board.title || "Untitled board"}
          </h3>
        )}
        {(interactive || navigable) && !lowDetail && (
          <KanbanBoardFilter
            board={board}
            filter={filter}
            matches={{ shown: matches.size, total: cardTotal }}
            onChange={setFilter}
          />
        )}
        {interactive && (
          <button
            type="button"
            className="kanban-button kanban-board__density"
            data-canvas-editor="active"
            aria-pressed={detailed}
            title={
              detailed
                ? "Show short card details on this board"
                : "Show full card details on this board"
            }
            onClick={() =>
              onUpdate((latest) => setBoardDensity(latest, detailed ? "compact" : "detailed"))
            }
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={detailed ? "M4 6h16M4 12h16M4 18h10" : "M4 8h16M4 16h16"} />
            </svg>
            <span>Detailed</span>
          </button>
        )}
        {interactive &&
          (manageCardTemplates !== undefined ||
            toggleHomePin !== undefined ||
            duplicateBoard !== undefined) && (
            <KanbanMenu label="Board actions" className="kanban-board__menu">
              <button type="button" onClick={() => setEditing({ kind: "board" })}>
                Rename board
              </button>
              {toggleHomePin !== undefined && (
                <button
                  type="button"
                  disabled={!pinned && (board.title.trim().length === 0 || homePinsFull)}
                  title={
                    !pinned && board.title.trim().length === 0
                      ? "Name this board first"
                      : !pinned && homePinsFull
                        ? "Home has reached its pinned board limit"
                        : undefined
                  }
                  onClick={() => toggleHomePin(board.id)}
                >
                  {pinned ? "Unpin from Home" : "Pin to Home"}
                </button>
              )}
              {manageCardTemplates !== undefined && (
                <button type="button" onClick={() => manageCardTemplates()}>
                  Card templates…
                </button>
              )}
              {duplicateBoard !== undefined && (
                <>
                  <button
                    type="button"
                    title="Copy this board with its cards beside it"
                    onClick={() => duplicateBoard(board.id, false)}
                  >
                    Duplicate board
                  </button>
                  <button
                    type="button"
                    title="Copy this board's columns, labels and settings beside it, without cards"
                    onClick={() => duplicateBoard(board.id, true)}
                  >
                    Duplicate empty board
                  </button>
                </>
              )}
            </KanbanMenu>
          )}
        {interactive && (
          <button
            type="button"
            className="kanban-button kanban-board__add-column"
            data-canvas-editor="active"
            disabled={layout.columns.length >= BOARD_COLUMN_MAX}
            title="Add a column at the right"
            onClick={() => {
              const id = createId();
              onUpdate((latest) =>
                addBoardColumn(latest, id, `Column ${Object.keys(latest.columns).length + 1}`),
              );
              setEditing({ kind: "column", id });
            }}
          >
            <PlusIcon />
            <span>Column</span>
          </button>
        )}
      </div>
      {layout.columns.map((column, columnIndex) => {
        const done = column.id === doneColumnId;
        const limit = column.column.wipLimit;
        const overLimit = boardColumnOverLimit(column.column, column.cards.length);
        const shownCount = filtering
          ? column.cards.filter((card) => matches.has(card.id)).length
          : column.cards.length;
        return (
          <section
            key={column.id}
            className={`kanban-column${done ? " is-done" : ""}${overLimit ? " is-over-limit" : ""}${target?.columnId === column.id && (blockPoint !== undefined || textDrop !== undefined) ? " is-drop-target" : ""}`}
            aria-label={`Column ${column.column.name}`}
            data-board-column-id={column.id}
            style={{ left: column.x, top: column.y, width: column.width, height: column.height }}
          >
            <header
              className="kanban-column__header"
              style={{ height: BOARD_COLUMN_HEADER_HEIGHT }}
            >
              {done && (
                <svg
                  className="kanban-column__done"
                  viewBox="0 0 24 24"
                  aria-label="Done column"
                  data-tooltip="Done column: its cards count as finished"
                >
                  <path d="M4 12.5l5 5L20 6.5" />
                </svg>
              )}
              {editing?.kind === "column" && editing.id === column.id ? (
                <InlineText
                  className="kanban-column__name-input"
                  label="Column name"
                  value={column.column.name}
                  onCommit={(name) =>
                    onUpdate((latest) => renameBoardColumn(latest, column.id, name))
                  }
                  onDone={finishEditing}
                />
              ) : (
                <h4
                  className="kanban-column__name"
                  onDoubleClick={(event) => {
                    if (!interactive) return;
                    event.stopPropagation();
                    setEditing({ kind: "column", id: column.id });
                  }}
                >
                  {column.column.name || "Untitled"}
                </h4>
              )}
              {editing?.kind === "wip" && editing.id === column.id ? (
                <InlineText
                  numeric
                  className="kanban-column__wip-input"
                  label={`Work-in-progress limit for ${column.column.name || "Untitled"}`}
                  placeholder="None"
                  value={limit === undefined ? "" : String(limit)}
                  onCommit={(value) => {
                    const parsed = Number.parseInt(value, 10);
                    onUpdate((latest) =>
                      setBoardColumnWipLimit(
                        latest,
                        column.id,
                        Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
                      ),
                    );
                  }}
                  onDone={finishEditing}
                />
              ) : (
                <span
                  className={`kanban-column__count${overLimit ? " is-over" : ""}`}
                  aria-label={columnCountLabel(column.cards.length, shownCount, filtering, limit)}
                  title={
                    limit === undefined
                      ? undefined
                      : overLimit
                        ? `Over the work-in-progress limit of ${limit}`
                        : `Work-in-progress limit ${limit}`
                  }
                >
                  {filtering ? `${shownCount} of ${column.cards.length}` : column.cards.length}
                  {limit !== undefined && !filtering && `/${limit}`}
                </span>
              )}
              {interactive && (
                <KanbanMenu label={`Column actions: ${column.column.name}`}>
                  <button
                    type="button"
                    onClick={() => setEditing({ kind: "column", id: column.id })}
                  >
                    Rename column
                  </button>
                  <button
                    type="button"
                    title={
                      done
                        ? "Stop treating this column as Done"
                        : "Cards here count as finished: no due warnings and not listed on Home"
                    }
                    onClick={() =>
                      onUpdate((latest) => setBoardDoneColumn(latest, done ? undefined : column.id))
                    }
                  >
                    {done ? "Unmark Done column" : "Mark as Done column"}
                  </button>
                  <button type="button" onClick={() => setEditing({ kind: "wip", id: column.id })}>
                    {limit === undefined ? "Set WIP limit…" : "Change WIP limit…"}
                  </button>
                  {limit !== undefined && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdate((latest) => setBoardColumnWipLimit(latest, column.id, undefined))
                      }
                    >
                      Remove WIP limit
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={columnIndex === 0}
                    onClick={() => onUpdate((latest) => moveBoardColumn(latest, column.id, -1))}
                  >
                    Move column left
                  </button>
                  <button
                    type="button"
                    disabled={columnIndex === layout.columns.length - 1}
                    onClick={() => onUpdate((latest) => moveBoardColumn(latest, column.id, 1))}
                  >
                    Move column right
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    disabled={layout.columns.length <= 1}
                    title={
                      layout.columns.length <= 1
                        ? "A board keeps at least one column"
                        : "Delete this column and its cards"
                    }
                    onClick={() => onUpdate((latest) => deleteBoardColumn(latest, column.id))}
                  >
                    Delete column
                  </button>
                </KanbanMenu>
              )}
            </header>
          </section>
        );
      })}
      {layout.columns.flatMap((column) =>
        column.cards.map((card) => {
          const dragging = drag?.active === true && drag.cardId === card.id;
          const accent = card.card.color;
          const style = {
            ...(dragging
              ? {
                  left: drag.point.x - drag.grab.x,
                  top: drag.point.y - drag.grab.y,
                  width: card.width,
                  height: card.height,
                }
              : { left: card.x, top: card.y, width: card.width, height: card.height }),
            ...(accent === undefined ? {} : { "--kanban-card-accent": accent }),
          } as CSSProperties;
          const stateClass = `${accent === undefined ? "" : " has-accent"}${filtering && !matches.has(card.id) ? " is-filtered-out" : ""}${revealedCardId === card.id ? " is-revealed" : ""}`;
          const inDone = column.id === doneColumnId;
          if (lowDetail) {
            return (
              <div
                key={card.id}
                className={`kanban-card is-bar${stateClass}`}
                data-board-card-id={card.id}
                style={style}
              />
            );
          }
          const isEditing = editing?.kind === "card" && editing.id === card.id;
          const template =
            card.card.template === undefined
              ? undefined
              : cardTemplates.find((item) => item.id === card.card.template);
          const problems =
            template === undefined ? [] : cardTemplateViolations(template, board, card.card);
          const linked =
            card.card.pageId === undefined ? undefined : linkedPage(links, card.card.pageId);
          return (
            <article
              key={card.id}
              className={`kanban-card${stateClass}${selectedCardId === card.id ? " is-details-selected" : ""}${dragging ? " is-dragging" : ""}${dragging && drag.outside ? " is-leaving" : ""}${isEditing ? " is-editing" : ""}`}
              data-board-card-id={card.id}
              style={style}
              aria-label={`Card ${card.card.title || "Untitled"}`}
              tabIndex={interactive || navigable ? 0 : undefined}
              {...(interactive ? { "data-canvas-editor": "active" } : {})}
              onClick={(event) => {
                if (
                  interactive ||
                  !navigable ||
                  (event.target instanceof Element && event.target.closest("button, a, details"))
                )
                  return;
                selectCard?.(card.id, event.currentTarget);
              }}
              onPointerDown={(event) => startCardDrag(event, card.id)}
              onPointerMove={moveCardDrag}
              onPointerUp={(event) => endCardDrag(event)}
              onPointerCancel={(event) => endCardDrag(event, true)}
              onLostPointerCapture={(event) => {
                if (dragRef.current?.pointerId === event.pointerId) setDrag(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && dragRef.current !== undefined) {
                  event.preventDefault();
                  setDrag(undefined);
                  return;
                }
                cardKeyDown(event, card.id);
              }}
              onDoubleClick={(event) => {
                if (!interactive) return;
                event.stopPropagation();
                setEditing({ kind: "card", id: card.id });
              }}
            >
              {problems.length > 0 && (
                <span
                  className="kanban-card__warning"
                  role="img"
                  aria-label={`Does not follow template ${template!.name}: ${problems.map((problem) => problem.message).join("; ")}`}
                  title={`Does not follow template ${template!.name}:\n${problems.map((problem) => `• ${problem.message}`).join("\n")}`}
                >
                  !
                </span>
              )}
              {isEditing ? (
                <InlineText
                  multiline
                  className="kanban-card__title-input"
                  label="Card title"
                  value={card.card.title}
                  onCommit={(title) =>
                    onUpdate((latest) => renameBoardCard(latest, card.id, title))
                  }
                  onDone={() => {
                    finishEditing();
                    focusCardSoon(rootRef.current, card.id);
                  }}
                />
              ) : (
                <p
                  className="kanban-card__title"
                  style={{ maxHeight: card.lines * BOARD_CARD_LINE_HEIGHT }}
                >
                  {wrapBoardCardTitle(card.card.title).join("\n") || "Untitled"}
                </p>
              )}
              <KanbanCardChips board={board} card={card.card} today={today} done={inDone} />
              {card.card.pageId !== undefined && (
                <CardPageLink
                  links={links}
                  page={linked}
                  navigable={navigable}
                  onRemove={
                    interactive
                      ? () => onUpdate((latest) => setBoardCardLink(latest, card.id, undefined))
                      : undefined
                  }
                />
              )}
              {interactive && !isEditing && (
                <KanbanMenu label={`Card actions: ${card.card.title || "Untitled"}`}>
                  <button type="button" onClick={() => setEditing({ kind: "card", id: card.id })}>
                    Rename card
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      const article = event.currentTarget.closest("article");
                      if (article !== null) selectCard?.(card.id, article);
                    }}
                  >
                    Edit details…
                  </button>
                  {linked !== undefined && navigable && (
                    <button
                      type="button"
                      onClick={(event) => openPage(links, linked, event.currentTarget)}
                    >
                      Open linked page
                    </button>
                  )}
                  {links !== undefined && (
                    <button type="button" onClick={() => setLinking(card.id)}>
                      {card.card.pageId === undefined ? "Link to page…" : "Change linked page…"}
                    </button>
                  )}
                  {card.card.pageId === undefined && links?.createPage !== undefined && (
                    <button
                      type="button"
                      title="Create a page named after this card and link the card to it"
                      onClick={() => {
                        const title = card.card.title.trim() || "Untitled Page";
                        void links.createPage?.(title).then((pageId) => {
                          if (pageId !== undefined) {
                            onUpdate((latest) => setBoardCardLink(latest, card.id, pageId));
                          }
                        });
                      }}
                    >
                      Promote to new page
                    </button>
                  )}
                  {card.card.pageId !== undefined && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdate((latest) => setBoardCardLink(latest, card.id, undefined))
                      }
                    >
                      Remove page link
                    </button>
                  )}
                  {layout.columns
                    .filter((other) => other.id !== column.id)
                    .map((other) => (
                      <button
                        key={other.id}
                        type="button"
                        onClick={() =>
                          onUpdate((latest) =>
                            moveBoardCard(latest, card.id, other.id, Number.POSITIVE_INFINITY),
                          )
                        }
                      >
                        Move to {other.column.name || "Untitled"}
                      </button>
                    ))}
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => onUpdate((latest) => deleteBoardCard(latest, card.id))}
                  >
                    Delete card
                  </button>
                </KanbanMenu>
              )}
              {linking === card.id && links !== undefined && (
                <PageLinkChooser
                  links={links}
                  onChoose={(pageId) => {
                    setLinking(undefined);
                    onUpdate((latest) => setBoardCardLink(latest, card.id, pageId));
                    focusCardSoon(rootRef.current, card.id);
                  }}
                  onCancel={() => {
                    setLinking(undefined);
                    focusCardSoon(rootRef.current, card.id);
                  }}
                />
              )}
            </article>
          );
        }),
      )}
      {interactive &&
        layout.columns.map((column) =>
          editing?.kind === "add-card" && editing.columnId === column.id ? (
            <div
              key={`add-${column.id}`}
              className="kanban-add-card is-editing"
              style={{
                left: column.addCard.x,
                top: column.addCard.y,
                width: column.addCard.width,
              }}
            >
              <InlineText
                multiline
                keepOpen
                className="kanban-card__title-input"
                label={`New card in ${column.column.name}`}
                placeholder="Card title"
                value=""
                onCommit={(title) => {
                  if (title.trim().length === 0) return;
                  const id = createId();
                  onUpdate((latest) => addBoardCard(latest, column.id, id, title.trim()));
                }}
                onDone={finishEditing}
              />
            </div>
          ) : (
            <div
              key={`add-${column.id}`}
              className={`kanban-add-card-group${templateChoices.length > 0 ? " has-templates" : ""}`}
              style={{
                left: column.addCard.x,
                top: column.addCard.y,
                width: column.addCard.width,
                height: column.addCard.height,
              }}
            >
              <button
                type="button"
                className="kanban-button kanban-add-card"
                data-canvas-editor="active"
                title={`Add a blank card to ${column.column.name}`}
                onClick={() => setEditing({ kind: "add-card", columnId: column.id })}
              >
                <PlusIcon />
                <span>Add card</span>
              </button>
              {templateChoices.length > 0 && (
                <KanbanMenu
                  label={`Add a card to ${column.column.name} from a template`}
                  className="kanban-add-card__templates"
                  trigger={
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  }
                >
                  <button
                    type="button"
                    onClick={() => setEditing({ kind: "add-card", columnId: column.id })}
                  >
                    Blank card
                  </button>
                  {templateChoices.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      disabled={cardTotal >= BOARD_CARD_MAX}
                      title={template.description || `New ${template.name} card`}
                      onClick={() => addFromTemplate(column.id, template)}
                    >
                      {template.name}
                    </button>
                  ))}
                </KanbanMenu>
              )}
            </div>
          ),
        )}
      {target !== undefined && (
        <span
          className="kanban-drop-indicator"
          aria-hidden="true"
          style={{
            left: target.indicator.x,
            top: target.indicator.y,
            width: target.indicator.width,
          }}
        />
      )}
    </div>
  );
});

/** Finds the column and position under a board point, ignoring the dragged card. */
export function dropTarget(
  layout: BoardLayout,
  point: { readonly x: number; readonly y: number },
  cardId: string,
): DropTarget | undefined {
  if (layout.columns.length === 0) return undefined;
  const column =
    layout.columns.find((item) => point.x < item.x + item.width + BOARD_COLUMN_GAP / 2) ??
    layout.columns.at(-1)!;
  const cards = column.cards.filter((card) => card.id !== cardId);
  let index = cards.findIndex((card) => point.y < card.y + card.height / 2);
  if (index < 0) index = cards.length;
  const before = cards[index - 1];
  const after = cards[index];
  const y =
    before === undefined
      ? (after?.y ?? column.addCard.y) - 4
      : after === undefined
        ? before.y + before.height + 4
        : (before.y + before.height + after.y) / 2;
  return {
    columnId: column.id,
    index,
    indicator: { x: column.addCard.x, y, width: column.addCard.width },
  };
}

function InlineText({
  className,
  label,
  value,
  placeholder,
  multiline = false,
  keepOpen = false,
  numeric = false,
  onCommit,
  onDone,
}: {
  readonly className: string;
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  /** Clears and stays open after Enter, for entering several items in a row. */
  readonly keepOpen?: boolean;
  /** A whole number from 1 to the WIP limit maximum; empty means none. */
  readonly numeric?: boolean;
  readonly onCommit: (value: string) => void;
  readonly onDone: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const doneRef = useRef(false);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  const finish = (commit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (commit && draft !== value) onCommit(draft.slice(0, BOARD_TEXT_MAX));
    onDone();
  };
  const props = {
    ref,
    className: `kanban-input ${className}`,
    "aria-label": label,
    "data-canvas-editor": "active",
    maxLength: BOARD_TEXT_MAX,
    value: draft,
    ...(placeholder === undefined ? {} : { placeholder }),
    onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
    onDoubleClick: (event: { stopPropagation(): void }) => event.stopPropagation(),
    onChange: (event: { currentTarget: { value: string } }) => setDraft(event.currentTarget.value),
    onBlur: () => finish(true),
    onKeyDown: (event: ReactKeyboardEvent) => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      } else if (event.key === "Enter" && !(multiline && event.shiftKey)) {
        event.preventDefault();
        if (keepOpen) {
          if (draft.trim().length > 0) onCommit(draft.slice(0, BOARD_TEXT_MAX));
          setDraft("");
        } else finish(true);
      }
    },
  };
  if (numeric) {
    return (
      <input
        type="number"
        min={1}
        max={BOARD_WIP_LIMIT_MAX}
        step={1}
        inputMode="numeric"
        {...props}
        maxLength={undefined}
      />
    );
  }
  return multiline ? <textarea rows={2} {...props} /> : <input type="text" {...props} />;
}

function CardPageLink({
  links,
  page,
  navigable,
  onRemove,
}: {
  readonly links: PageLinkServices | undefined;
  readonly page: PageLinkTarget | undefined;
  readonly navigable: boolean;
  readonly onRemove: (() => void) | undefined;
}) {
  if (page === undefined) {
    return (
      <span className="kanban-card__link is-missing" title="The linked page no longer exists">
        <LinkIcon />
        <span>Missing page</span>
        {onRemove !== undefined && (
          <button
            type="button"
            className="kanban-card__unlink"
            data-canvas-editor="active"
            aria-label="Remove missing page link"
            title="Remove missing page link"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={onRemove}
          >
            ×
          </button>
        )}
      </span>
    );
  }
  return (
    <a
      className={`kanban-card__link${page.archived ? " is-archived" : ""}`}
      href={links?.hrefFor?.(page) ?? "#"}
      data-canvas-editor={navigable ? "active" : undefined}
      title={`Open ${page.sectionTitle} / ${page.title}`}
      tabIndex={navigable ? undefined : -1}
      onPointerDown={(event) => {
        if (navigable) event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        if (!navigable || event.metaKey || event.ctrlKey || event.shiftKey) return;
        openPage(links, page, event.currentTarget);
      }}
    >
      <LinkIcon />
      <span>{page.title}</span>
    </a>
  );
}

function PageLinkChooser({
  links,
  onChoose,
  onCancel,
}: {
  readonly links: PageLinkServices;
  readonly onChoose: (pageId: string) => void;
  readonly onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);
  const needle = query.trim().toLocaleLowerCase();
  const matches = links.index.pages
    .filter(
      (page) =>
        !page.archived &&
        (needle.length === 0 ||
          page.title.toLocaleLowerCase().includes(needle) ||
          page.sectionTitle.toLocaleLowerCase().includes(needle)),
    )
    .slice(0, 8);
  return (
    <div
      className="kanban-link-chooser"
      role="dialog"
      aria-label="Link card to page"
      data-canvas-editor="active"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      onBlur={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          onCancel();
      }}
    >
      <input
        ref={inputRef}
        type="search"
        className="kanban-input"
        aria-label="Find a page"
        placeholder="Find a page"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && matches[0] !== undefined) {
            event.preventDefault();
            onChoose(matches[0].pageId);
          }
        }}
      />
      <div className="kanban-link-chooser__results" role="listbox" aria-label="Pages">
        {matches.length === 0 ? (
          <span className="kanban-link-chooser__empty">No matching pages</span>
        ) : (
          matches.map((page) => (
            <button
              key={page.pageId}
              type="button"
              role="option"
              aria-selected="false"
              onClick={() => onChoose(page.pageId)}
            >
              <span>{page.title}</span>
              <small>{page.sectionTitle}</small>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

function linkedPage(
  links: PageLinkServices | undefined,
  pageId: string,
): PageLinkTarget | undefined {
  return links?.index.pages.find((page) => page.pageId === pageId);
}

function openPage(links: PageLinkServices | undefined, page: PageLinkTarget, trigger: HTMLElement) {
  if (links === undefined) return;
  const target = links.index.linkTarget(page.pageId, { qualified: true }) ?? page.title;
  links.onActivate(target, { status: "resolved", target: page }, trigger);
}

function columnCountLabel(
  total: number,
  shown: number,
  filtering: boolean,
  limit: number | undefined,
): string {
  const count = filtering ? `${shown} of ${total} cards match` : `${total} cards`;
  if (limit === undefined) return count;
  return total > limit
    ? `${count}, over the work-in-progress limit of ${limit}`
    : `${count}, work-in-progress limit ${limit}`;
}

function focusCardSoon(root: HTMLElement | null, cardId: string) {
  requestAnimationFrame(() =>
    root
      ?.querySelector<HTMLElement>(`[data-board-card-id="${cardId}"]`)
      ?.focus({ preventScroll: true }),
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
    </svg>
  );
}
