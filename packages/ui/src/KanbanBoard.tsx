import {
  addBoardCard,
  addBoardColumn,
  BOARD_CARD_LINE_HEIGHT,
  BOARD_COLUMN_GAP,
  BOARD_COLUMN_HEADER_HEIGHT,
  BOARD_COLUMN_MAX,
  BOARD_PADDING,
  BOARD_TEXT_MAX,
  BOARD_TITLE_HEIGHT,
  boardDensity,
  boardLayout,
  localIsoDate,
  deleteBoardCard,
  deleteBoardColumn,
  moveBoardCard,
  moveBoardColumn,
  renameBoard,
  renameBoardCard,
  renameBoardColumn,
  setBoardCardLink,
  setBoardDensity,
  wrapBoardCardTitle,
  type BoardCanvasRecord,
  type BoardLayout,
  type PageLinkTarget,
} from "@squillpad/core-model";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { dismissAnimatedMenuFromInteraction } from "./animated-menu";
import { KanbanCardChips, KanbanCardDetails, openKanbanCardDetails } from "./KanbanCardDetails";
import { KanbanMenu } from "./KanbanMenu";
import { usePageLinks, type PageLinkServices } from "./page-links";

/** Below this zoom, cards render as plain bars without text or controls. */
export const BOARD_LOW_DETAIL_ZOOM = 0.4;
/** Screen pixels a card must travel before a press becomes a drag. */
const CARD_DRAG_THRESHOLD = 4;

export type BoardUpdate = (board: BoardCanvasRecord) => BoardCanvasRecord;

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
}

type Editing =
  | { readonly kind: "board" }
  | { readonly kind: "column"; readonly id: string }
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
}

interface DropTarget {
  readonly columnId: string;
  readonly index: number;
  readonly indicator: { readonly x: number; readonly y: number; readonly width: number };
}

/** A Kanban board drawn from its shared layout, with inline editing and card dragging. */
export function KanbanBoard({
  board,
  editable,
  navigable,
  lowDetail,
  onUpdate,
  createId,
  noteSources = {},
  onNoteChange,
}: KanbanBoardProps) {
  const links = usePageLinks();
  const today = localIsoDate();
  const detailed = boardDensity(board) === "detailed";
  const layout = boardLayout(board);
  const rootRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<Editing>();
  const [linking, setLinking] = useState<string>();
  const [drag, setDrag] = useState<CardDrag>();
  const dragRef = useRef<CardDrag | undefined>(undefined);
  dragRef.current = drag;
  const interactive = editable && !lowDetail;

  useEffect(() => {
    if (!interactive) {
      setEditing(undefined);
      setLinking(undefined);
      setDrag(undefined);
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
    if (event.target instanceof Element && event.target.closest("button, details, input, textarea"))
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
    });
  };

  const moveCardDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const current = dragRef.current;
    if (current === undefined || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const active =
      current.active ||
      Math.hypot(event.clientX - current.startClient.x, event.clientY - current.startClient.y) >
        CARD_DRAG_THRESHOLD;
    setDrag({ ...current, active, point: boardPoint(event.clientX, event.clientY) });
  };

  const endCardDrag = (event: ReactPointerEvent<HTMLElement>, cancel = false) => {
    const current = dragRef.current;
    if (current === undefined || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    setDrag(undefined);
    if (cancel || !current.active) return;
    const target = dropTarget(layout, boardPoint(event.clientX, event.clientY), current.cardId);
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
    if (!interactive || event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === "F2") {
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

  const target = drag?.active === true ? dropTarget(layout, drag.point, drag.cardId) : undefined;

  return (
    <div
      ref={rootRef}
      className={`kanban-board${lowDetail ? " is-low-detail" : ""}${drag?.active === true ? " is-dragging" : ""}`}
      style={{ width: layout.width, height: layout.height }}
      aria-label={`Kanban board ${board.title}`}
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
      {layout.columns.map((column, columnIndex) => (
        <section
          key={column.id}
          className="kanban-column"
          aria-label={`Column ${column.column.name}`}
          data-board-column-id={column.id}
          style={{ left: column.x, top: column.y, width: column.width, height: column.height }}
        >
          <header className="kanban-column__header" style={{ height: BOARD_COLUMN_HEADER_HEIGHT }}>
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
            <span className="kanban-column__count" aria-label={`${column.cards.length} cards`}>
              {column.cards.length}
            </span>
            {interactive && (
              <KanbanMenu label={`Column actions: ${column.column.name}`}>
                <button type="button" onClick={() => setEditing({ kind: "column", id: column.id })}>
                  Rename column
                </button>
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
      ))}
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
          const accentClass = accent === undefined ? "" : " has-accent";
          if (lowDetail) {
            return (
              <div key={card.id} className={`kanban-card is-bar${accentClass}`} style={style} />
            );
          }
          const isEditing = editing?.kind === "card" && editing.id === card.id;
          const linked =
            card.card.pageId === undefined ? undefined : linkedPage(links, card.card.pageId);
          return (
            <article
              key={card.id}
              className={`kanban-card${accentClass}${dragging ? " is-dragging" : ""}${isEditing ? " is-editing" : ""}`}
              data-board-card-id={card.id}
              style={style}
              aria-label={`Card ${card.card.title || "Untitled"}`}
              tabIndex={interactive ? 0 : undefined}
              {...(interactive ? { "data-canvas-editor": "active" } : {})}
              onPointerDown={(event) => startCardDrag(event, card.id)}
              onPointerMove={moveCardDrag}
              onPointerUp={(event) => endCardDrag(event)}
              onPointerCancel={(event) => endCardDrag(event, true)}
              onLostPointerCapture={(event) => {
                if (dragRef.current?.pointerId === event.pointerId) setDrag(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && dragRef.current !== undefined) {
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
              <KanbanCardChips board={board} card={card.card} today={today} />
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
              {(interactive || navigable) && !isEditing && (
                <KanbanCardDetails
                  board={board}
                  cardId={card.id}
                  card={card.card}
                  editable={interactive}
                  notes={noteSources[card.id] ?? ""}
                  today={today}
                  onUpdate={onUpdate}
                  onNotesChange={
                    onNoteChange === undefined
                      ? undefined
                      : (source) => onNoteChange(card.id, source)
                  }
                  createId={createId}
                />
              )}
              {interactive && !isEditing && (
                <KanbanMenu label={`Card actions: ${card.card.title || "Untitled"}`}>
                  <button type="button" onClick={() => setEditing({ kind: "card", id: card.id })}>
                    Rename card
                  </button>
                  <button
                    type="button"
                    onClick={() => openKanbanCardDetails(rootRef.current, card.id)}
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
            <button
              key={`add-${column.id}`}
              type="button"
              className="kanban-button kanban-add-card"
              data-canvas-editor="active"
              style={{
                left: column.addCard.x,
                top: column.addCard.y,
                width: column.addCard.width,
                height: column.addCard.height,
              }}
              title={`Add a card to ${column.column.name}`}
              onClick={() => setEditing({ kind: "add-card", columnId: column.id })}
            >
              <PlusIcon />
              <span>Add card</span>
            </button>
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
}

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
