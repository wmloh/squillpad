import {
  addBoardChecklistItem,
  addBoardLabel,
  BOARD_ASSIGNEE_MAX,
  BOARD_CARD_DETAIL_FIELDS,
  BOARD_CARD_PRIORITIES,
  BOARD_CHIP_GAP,
  BOARD_CHIP_HEIGHT,
  BOARD_LABEL_MAX,
  BOARD_LABEL_NAME_MAX,
  BOARD_TEXT_MAX,
  boardCardChipRows,
  boardCardTemplateInfo,
  boardDueState,
  boardLabelIdByName,
  cardBuiltinRequirement,
  cardTemplateEditBlock,
  cardTemplateViolations,
  setBoardCardField,
  withBoardTemplateSnapshot,
  type CardFieldValue,
  type CardTemplate,
  type CardTemplateDraft,
  type CardTemplateField,
  deleteBoardChecklistItem,
  deleteBoardLabel,
  moveBoardLabel,
  updateBoardLabel,
  isBoardDate,
  orderedBoardChecklist,
  orderedBoardLabels,
  renameBoardCard,
  setBoardCardDetail,
  toggleBoardCardLabel,
  updateBoardChecklistItem,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardLabel,
  type BoardCardChip,
  type BoardCardDetailField,
  type BoardCardPriority,
} from "@squillpad/core-model";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import { Dropdown } from "./Dropdown";
import { KanbanMenu } from "./KanbanMenu";
import { MarkdownPreview } from "./MarkdownPreview";
import { KanbanMarkdownInput, KanbanTimeline } from "./KanbanTimeline";
import {
  closeAnimatedMenu,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  refreshAnimatedMenuOrigin,
} from "./animated-menu";

/** What a board asks the host for when a card is added from a template. */
export interface KanbanCardTemplateRequest {
  readonly board: BoardCanvasRecord;
  readonly columnId: string;
  readonly template: CardTemplate;
}

/** The filled-in form; `template` is the template as it was when the form was submitted. */
export interface KanbanCardTemplateResult {
  readonly template: CardTemplate;
  readonly draft: CardTemplateDraft;
}

/** Board services from the host application, such as assignee suggestions. */
export interface KanbanBoardServices {
  /** Names offered for the assignee field; free text is accepted too. */
  readonly assignees: readonly string[];
  readonly username?: string | undefined;
  /** Project card templates; templated cards follow the live template with their ID. */
  readonly cardTemplates?: readonly CardTemplate[];
  /** Personal Home pin state and commands for boards on the active page. */
  readonly isPinnedToHome?: (boardId: string) => boolean;
  readonly toggleHomePin?: (boardId: string) => void;
  readonly homePinsFull?: boolean;
  /** Opens the project card template manager; absent when templates cannot be changed. */
  readonly manageCardTemplates?: (() => void) | undefined;
  /** Asks for a new card's values from a template; resolves undefined when cancelled. */
  readonly fillCardTemplate?:
    | ((request: KanbanCardTemplateRequest) => Promise<KanbanCardTemplateResult | undefined>)
    | undefined;
}

const NO_TEMPLATES: readonly CardTemplate[] = [];

export const KanbanBoardContext = createContext<KanbanBoardServices>({ assignees: [] });

type BoardUpdate = (board: BoardCanvasRecord) => BoardCanvasRecord;

/** Label and accent colors; stored as data, so they stay the same in both themes. */
export const BOARD_COLOR_PALETTE = [
  "#d94848",
  "#e08a1e",
  "#c9a614",
  "#3f9e4d",
  "#2f80d1",
  "#8656c9",
  "#c34f9b",
  "#6b7280",
] as const;

const FIELD_NAMES: Readonly<Record<BoardCardDetailField, string>> = {
  due: "Due date",
  priority: "Priority",
  labels: "Labels",
  assignee: "Assignee",
  checklist: "Subtasks",
  estimate: "Effort",
  color: "Accent color",
  notes: "Description",
};

/** Filled card details as chips laid out by the shared board layout. */
export function KanbanCardChips({
  board,
  card,
  today,
  done = false,
}: {
  readonly board: BoardCanvasRecord;
  readonly card: BoardCard;
  readonly today: string;
  /** The card is in the Done column, so its due date carries no warning. */
  readonly done?: boolean;
}) {
  const dueToday = done ? undefined : today;
  const rows = boardCardChipRows(board, card);
  if (rows.length === 0) return null;
  return (
    <div className="kanban-card__chips" role="group" aria-label="Card details">
      {rows.map((row, index) => (
        <div
          key={index}
          className="kanban-card__chip-row"
          style={{ height: BOARD_CHIP_HEIGHT, marginTop: BOARD_CHIP_GAP }}
        >
          {row.map((chip, chipIndex) => (
            <span
              key={chipIndex}
              className={chipClassName(chip, dueToday)}
              title={chipDescription(chip, dueToday)}
              style={
                {
                  left: chip.x,
                  width: chip.width,
                  ...(chip.color === undefined ? {} : { "--kanban-chip-color": chip.color }),
                } as CSSProperties
              }
            >
              <span className="visually-hidden">{chipDescription(chip, dueToday)}</span>
              <span className="kanban-chip__content" aria-hidden="true">
                <ChipIcon chip={chip} />
                {chip.text.length > 0 && <span className="kanban-chip__text">{chip.text}</span>}
              </span>
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function chipClassName(chip: BoardCardChip, today: string | undefined): string {
  const classes = ["kanban-chip", `is-${chip.kind}`];
  if (chip.due !== undefined && today !== undefined)
    classes.push(`is-${boardDueState(chip.due, today)}`);
  if (chip.priority !== undefined) classes.push(`is-${chip.priority}`);
  if (chip.complete === true) classes.push("is-complete");
  if (chip.color !== undefined) classes.push("has-color");
  return classes.join(" ");
}

function chipDescription(chip: BoardCardChip, today: string | undefined): string {
  if (chip.due === undefined || today === undefined) return chip.description;
  const state = boardDueState(chip.due, today);
  return state === "overdue"
    ? `${chip.description} (overdue)`
    : state === "soon"
      ? `${chip.description} (due soon)`
      : chip.description;
}

function ChipIcon({ chip }: { readonly chip: BoardCardChip }) {
  const kind = chip.kind;
  if (kind === "label" || (kind === "field" && chip.color !== undefined)) {
    return <span className="kanban-chip__dot" />;
  }
  const paths: Partial<Record<BoardCardChip["kind"], string>> = {
    due: "M7 3v3M17 3v3M4 9h16M5 5h14v15H5z",
    checklist: "M4 12l5 5L20 6",
    notes: "M5 4h14v16H5zM8 9h8M8 13h8M8 17h5",
  };
  const path = paths[kind];
  if (path === undefined) return null;
  return (
    <svg className="kanban-chip__icon" viewBox="0 0 24 24">
      <path d={path} />
    </svg>
  );
}

export interface KanbanCardDetailsProps {
  readonly onClose: () => void;
  readonly board: BoardCanvasRecord;
  readonly cardId: string;
  readonly card: BoardCard;
  /** Fields can be changed; otherwise the popover only shows them. */
  readonly editable: boolean;
  readonly notes: string;
  readonly today: string;
  readonly onUpdate: (update: BoardUpdate) => void;
  readonly onNotesChange?: ((source: string) => void) | undefined;
  readonly createId: () => string;
}

const PANE_FIELDS: readonly BoardCardDetailField[] = [
  "notes",
  "priority",
  "estimate",
  "checklist",
  "due",
  "labels",
  "assignee",
  "color",
];

/** The docked card details pane, including its description, subtasks and comment timeline. */
export function KanbanCardDetails({
  board,
  cardId,
  card,
  editable,
  notes,
  today,
  onClose,
  onUpdate,
  onNotesChange,
  createId,
}: KanbanCardDetailsProps) {
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Fields added in this session stay visible while they are still empty.
  const [added, setAdded] = useState<ReadonlySet<BoardCardDetailField>>(new Set());
  const [focusField, setFocusField] = useState<BoardCardDetailField>();
  const [editingNotes, setEditingNotes] = useState(false);
  const [blocked, setBlocked] = useState<string>();
  const { cardTemplates = NO_TEMPLATES, username } = useContext(KanbanBoardContext);
  const info = boardCardTemplateInfo(board, card, cardTemplates);
  const live = info?.template;
  const violations = live !== undefined ? cardTemplateViolations(live, board, card) : [];
  const requirement = (field: BoardCardDetailField) =>
    live === undefined ? "optional" : cardBuiltinRequirement(live, field);
  const shown = PANE_FIELDS.filter(
    (field) =>
      requirement(field) !== "hidden" &&
      (card[field] !== undefined ||
        added.has(field) ||
        field === "priority" ||
        field === "estimate" ||
        field === "notes" ||
        field === "checklist"),
  );
  const available = BOARD_CARD_DETAIL_FIELDS.filter(
    (field) => !shown.includes(field) && requirement(field) !== "hidden",
  );
  const title = card.title || "Untitled";
  // Edits that would add a template violation are refused with the reason.
  const update = (change: (latest: BoardCanvasRecord) => BoardCanvasRecord) => {
    if (!editable) return;
    if (live !== undefined) {
      const reason = cardTemplateEditBlock(cardTemplates, board, change(board), cardId);
      setBlocked(reason);
      if (reason !== undefined) return;
    }
    onUpdate((latest) => {
      const next = change(latest);
      if (live === undefined || next === latest) return next;
      if (cardTemplateEditBlock(cardTemplates, latest, next, cardId) !== undefined) return latest;
      return withBoardTemplateSnapshot(next, live);
    });
  };
  const startDescription = () => {
    if (card.notes !== true) {
      update((latest) => setBoardCardDetail(latest, cardId, "notes", true));
    }
    setEditingNotes(true);
  };

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      for (const menu of panelRef.current?.querySelectorAll<HTMLDetailsElement>(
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

  useEffect(() => {
    if (focusField === undefined) return;
    const field = panelRef.current?.querySelector<HTMLElement>(
      `[data-detail-field="${focusField}"]`,
    );
    (
      field?.querySelector<HTMLElement>("input, select, textarea, [role=combobox]") ??
      field?.querySelector<HTMLElement>("summary, button")
    )?.focus({ preventScroll: true });
    setFocusField(undefined);
  }, [focusField, shown.length]);

  const addField = (field: BoardCardDetailField) => {
    setAdded((current) => new Set([...current, field]));
    setFocusField(field);
    if (field === "due") update((latest) => setBoardCardDetail(latest, cardId, "due", today));
    else if (field === "color") {
      update((latest) => setBoardCardDetail(latest, cardId, "color", BOARD_COLOR_PALETTE[4]));
    }
  };

  const removeField = (field: BoardCardDetailField) => {
    setAdded((current) => new Set([...current].filter((item) => item !== field)));
    if (field === "notes") setEditingNotes(false);
    update((latest) => setBoardCardDetail(latest, cardId, field, undefined));
    requestAnimationFrame(() =>
      panelRef.current?.querySelector<HTMLElement>(".kanban-details__add summary")?.focus(),
    );
  };

  return (
    <aside
      className="kanban-details kanban-card-pane"
      data-escape-local
      ref={panelRef}
      aria-label={`Details for ${title}`}
      data-canvas-editor="active"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="kanban-card-pane__header">
        <h2 className="kanban-details__heading" aria-label={title}>
          {editable ? (
            <>
              <CommittedInput
                label="Card name"
                value={card.title}
                editable
                placeholder="Untitled"
                maxLength={BOARD_TEXT_MAX}
                onCommit={(name) =>
                  update((latest) => renameBoardCard(latest, cardId, name.trim()))
                }
              />
              <svg className="kanban-card-pane__edit-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m4 17 11-11 3 3L7 20H4zM13 8l3 3" />
              </svg>
            </>
          ) : (
            title
          )}
        </h2>
        <button
          ref={closeRef}
          type="button"
          className="kanban-detail__remove"
          aria-label="Close card details"
          title="Close card details"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="kanban-card-pane__body">
        {blocked !== undefined && (
          <p className="kanban-details__blocked" role="alert">
            {blocked}
          </p>
        )}
        {info !== undefined && (
          <section className="kanban-detail kanban-detail--template" aria-label="Template">
            <header className="kanban-detail__header">
              <span className="kanban-detail__name">Template</span>
              <span
                className="kanban-detail__template-name"
                title={
                  live === undefined
                    ? "This template is no longer in the project, so its fields are read-only"
                    : undefined
                }
              >
                {info.name}
                {live === undefined && " (removed)"}
              </span>
            </header>
            {violations.length > 0 && (
              <ul className="kanban-detail__violations" aria-label="Template problems">
                {violations.map((violation) => (
                  <li key={violation.key}>{violation.message}</li>
                ))}
              </ul>
            )}
            {info.fields.map((field) => (
              <div
                key={field.id}
                className="kanban-template-field"
                data-detail-field={`field:${field.id}`}
              >
                <span className="kanban-template-field__name">
                  {field.name}
                  {field.required === true && live !== undefined && (
                    <span className="kanban-template-field__required" title="Required">
                      {" "}
                      *
                    </span>
                  )}
                </span>
                <TemplateFieldEditor
                  field={field}
                  value={card.fields?.[field.id]}
                  editable={editable && live !== undefined}
                  onChange={(value) =>
                    update((latest) => setBoardCardField(latest, cardId, field.id, value))
                  }
                />
              </div>
            ))}
          </section>
        )}
        {shown.map((field) => (
          <section
            key={field}
            className={`kanban-detail${field === "notes" && editable && !editingNotes ? " is-click-to-edit" : ""}`}
            data-detail-field={field}
            aria-label={FIELD_NAMES[field]}
            onClick={
              field === "notes" && editable && !editingNotes
                ? (event) => {
                    // Links and the remove button keep working; any other click edits it.
                    if (event.target instanceof Element && event.target.closest("a, button"))
                      return;
                    if (window.getSelection()?.isCollapsed === false) return;
                    startDescription();
                  }
                : undefined
            }
          >
            {field !== "priority" && field !== "estimate" && (
              <header className="kanban-detail__header">
                <span className="kanban-detail__name">{FIELD_NAMES[field]}</span>
                {editable &&
                  (card[field] !== undefined || added.has(field)) &&
                  requirement(field) !== "required" && (
                    <button
                      type="button"
                      className="kanban-detail__remove"
                      aria-label={`Remove ${FIELD_NAMES[field].toLocaleLowerCase()}`}
                      title={`Remove ${FIELD_NAMES[field].toLocaleLowerCase()}`}
                      onClick={() => removeField(field)}
                    >
                      ×
                    </button>
                  )}
              </header>
            )}
            <DetailEditor
              field={field}
              template={live}
              board={board}
              cardId={cardId}
              card={card}
              editable={editable}
              notes={notes}
              editingNotes={editingNotes}
              onEditingNotesChange={setEditingNotes}
              onStartDescription={startDescription}
              onNotesChange={onNotesChange}
              update={update}
              createId={createId}
            />
          </section>
        ))}
        {editable && available.length > 0 && (
          <KanbanMenu
            label="Add detail"
            className="kanban-details__add"
            trigger={
              <>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span>Add detail</span>
              </>
            }
          >
            {available.map((field) => (
              <button key={field} type="button" onClick={() => addField(field)}>
                {FIELD_NAMES[field]}
              </button>
            ))}
          </KanbanMenu>
        )}
        <KanbanTimeline
          key={username ?? ""}
          card={card}
          cardId={cardId}
          editable={editable}
          update={update}
          createId={createId}
        />
      </div>
    </aside>
  );
}

function DetailEditor({
  field,
  template,
  board,
  cardId,
  card,
  editable,
  notes,
  editingNotes,
  onEditingNotesChange,
  onStartDescription,
  onNotesChange,
  update,
  createId,
}: {
  readonly field: BoardCardDetailField;
  /** The card's live template, which may restrict the choices. */
  readonly template: CardTemplate | undefined;
  readonly board: BoardCanvasRecord;
  readonly cardId: string;
  readonly card: BoardCard;
  readonly editable: boolean;
  readonly notes: string;
  readonly editingNotes: boolean;
  readonly onEditingNotesChange: (editing: boolean) => void;
  readonly onStartDescription: () => void;
  readonly onNotesChange: ((source: string) => void) | undefined;
  readonly update: (change: BoardUpdate) => void;
  readonly createId: () => string;
}): ReactNode {
  const { assignees } = useContext(KanbanBoardContext);
  const listId = useId();
  switch (field) {
    case "due":
      return (
        <input
          type="date"
          className="kanban-input"
          aria-label="Due date"
          disabled={!editable}
          value={card.due ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value;
            update((latest) =>
              setBoardCardDetail(latest, cardId, "due", isBoardDate(value) ? value : undefined),
            );
          }}
        />
      );
    case "priority":
      return (
        <ScoreControl
          label="Priority"
          value={card.priority}
          editable={editable}
          allowed={template?.builtins.priority?.allowed}
          required={template?.builtins.priority?.requirement === "required"}
          onChange={(value) =>
            update((latest) => setBoardCardDetail(latest, cardId, "priority", value))
          }
        />
      );
    case "labels":
      return (
        <LabelEditor
          template={template}
          board={board}
          cardId={cardId}
          card={card}
          editable={editable}
          update={update}
          createId={createId}
        />
      );
    case "assignee": {
      const allowed = template?.builtins.assignee?.allowed;
      if (allowed !== undefined) {
        const current = card.assignee?.trim() ?? "";
        const choices =
          current.length > 0 && !allowed.includes(current) ? [current, ...allowed] : allowed;
        return (
          <Dropdown
            className="kanban-dropdown"
            ariaLabel="Assignee"
            disabled={!editable}
            value={current}
            options={[
              { value: "", label: "Unassigned" },
              ...choices.map((name) => ({ value: name, label: name })),
            ]}
            onChange={(name) =>
              update((latest) =>
                setBoardCardDetail(latest, cardId, "assignee", name.length > 0 ? name : undefined),
              )
            }
          />
        );
      }
      return (
        <>
          <CommittedInput
            label="Assignee"
            value={card.assignee ?? ""}
            editable={editable}
            maxLength={BOARD_ASSIGNEE_MAX}
            placeholder="Name"
            list={listId}
            onCommit={(value) => {
              const name = value.trim();
              update((latest) =>
                setBoardCardDetail(latest, cardId, "assignee", name.length > 0 ? name : undefined),
              );
            }}
          />
          <datalist id={listId}>
            {assignees.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </>
      );
    }
    case "checklist":
      return (
        <ChecklistEditor
          cardId={cardId}
          card={card}
          editable={editable}
          update={update}
          createId={createId}
        />
      );
    case "estimate":
      return (
        <ScoreControl
          label="Effort"
          required={template?.builtins.estimate?.requirement === "required"}
          value={card.estimate}
          editable={editable}
          onChange={(value) =>
            update((latest) =>
              setBoardCardDetail(
                latest,
                cardId,
                "estimate",
                value === undefined ? undefined : Number(value),
              ),
            )
          }
        />
      );
    case "color":
      return (
        <div className="kanban-detail__accent">
          <p className="kanban-details__empty">Colors the edge of this card on the board.</p>
          <ColorChoices
            label="Accent color"
            value={card.color}
            disabled={!editable}
            onChoose={(color) =>
              update((latest) => setBoardCardDetail(latest, cardId, "color", color))
            }
          />
        </div>
      );
    case "notes":
      return editingNotes && editable ? (
        <div className="kanban-detail__notes-editor">
          <KanbanMarkdownInput
            label="Description in Markdown"
            source={notes}
            onChange={(source) => onNotesChange?.(source)}
            autoFocus
          />
          <button
            type="button"
            className="kanban-button"
            onClick={() => onEditingNotesChange(false)}
          >
            Done
          </button>
        </div>
      ) : (
        <div className="kanban-detail__notes">
          {notes.trim().length === 0 ? (
            <p className="kanban-details__empty">
              {editable ? "Add a description…" : "No description yet."}
            </p>
          ) : (
            <MarkdownPreview source={notes} profileMentions />
          )}
          {editable && (
            <button type="button" className="visually-hidden" onClick={onStartDescription}>
              Edit description
            </button>
          )}
        </div>
      );
  }
}

/**
 * The right-click menu for renaming and recoloring a board label. It is a board disclosure menu
 * whose hidden summary covers the label, so it opens from and closes back to that label.
 */
function LabelEditMenu({
  label,
  open,
  onClose,
  onSave,
}: {
  readonly label: BoardLabel;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onSave: (label: Pick<BoardLabel, "name" | "color">) => void;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState(label.color);
  // Shifts the menu left as needed so it stays inside the Labels box.
  function keepInside(details: HTMLDetailsElement) {
    const menu = details.lastElementChild;
    const box = details.closest(".kanban-detail");
    if (!(menu instanceof HTMLElement) || box === null) return;
    const anchor = menu.offsetParent;
    if (!(anchor instanceof HTMLElement)) return;
    // Layout offsets ignore the opening animation, which scales the menu down.
    const right = anchor.getBoundingClientRect().left + menu.offsetWidth;
    const overflow = right - box.getBoundingClientRect().right;
    if (overflow > 0) menu.style.setProperty("--label-edit-left", `${-Math.ceil(overflow)}px`);
    else menu.style.removeProperty("--label-edit-left");
  }
  useEffect(() => {
    const details = ref.current;
    if (details === null) return;
    if (open && !details.open) {
      setName(label.name);
      setColor(label.color);
      details.open = true;
      // Measured once the opened form has laid out, then the motion origin follows the shift.
      const frame = requestAnimationFrame(() => {
        keepInside(details);
        refreshAnimatedMenuOrigin(details);
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!open) closeAnimatedMenu(details);
    return undefined;
    // Drafts restart from the label only when the menu opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const close = (returnFocus: boolean) => {
    const details = ref.current;
    if (details !== null) closeAnimatedMenu(details);
    if (returnFocus) {
      details?.parentElement
        ?.querySelector<HTMLElement>(".kanban-label-option__toggle")
        ?.focus({ preventScroll: true });
    }
  };
  const trimmed = name.trim().slice(0, BOARD_LABEL_NAME_MAX);
  return (
    <details
      ref={ref}
      className="kanban-menu kanban-label-edit"
      onToggle={(event) => {
        const details = event.currentTarget;
        prepareAnimatedMenu(details);
        if (!details.open) onClose();
      }}
      onAnimationEnd={(event) => {
        const details = event.currentTarget;
        finishAnimatedMenu(details, event.animationName, event.target);
        if (details.dataset.menuPhase === "open" && event.target === details.lastElementChild) {
          details.querySelector<HTMLInputElement>("input")?.select();
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      // The browser's own menu stays available inside, for pasting a name.
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }}
    >
      <summary className="kanban-label-edit__origin" tabIndex={-1} aria-hidden="true" />
      <div
        className="kanban-menu__content"
        data-animated-menu
        role="group"
        aria-label={`Edit label ${label.name || "Label"}`}
      >
        {open && (
          <form
            className="kanban-detail__add-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (trimmed.length === 0) return;
              onSave({ name: trimmed, color });
              close(true);
            }}
          >
            <input
              type="text"
              className="kanban-input"
              aria-label="Label name"
              maxLength={BOARD_LABEL_NAME_MAX}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <ColorChoices label="Label color" value={color} onChoose={setColor} />
            <button type="submit" className="kanban-button" disabled={trimmed.length === 0}>
              Save label
            </button>
          </form>
        )}
      </div>
    </details>
  );
}

/** Pointer distance before a press on a label becomes a drag rather than a toggle. */
const LABEL_DRAG_THRESHOLD = 4;

/**
 * Drag-to-rearrange for the pane's label pills. A press that moves past the threshold captures
 * the pointer and shows a drop position; releasing moves the label in the board's label order.
 */
function useLabelReorder(
  ids: readonly string[],
  onMove: (id: string, anchor: { readonly before: string } | { readonly after: string }) => void,
) {
  const listRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: string; pointerId: number; x: number; y: number }>(undefined);
  const suppressClick = useRef(false);
  const [drag, setDrag] = useState<{ id: string; dropIndex: number }>();

  // The visible slot the pointer is over: before the first pill whose center lies past it.
  const dropIndexAt = (x: number, y: number) => {
    const pills = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-label-id]") ?? [])];
    const index = pills.findIndex((pill) => {
      const rect = pill.getBoundingClientRect();
      return y < rect.top || (y <= rect.bottom && x < rect.left + rect.width / 2);
    });
    return index < 0 ? pills.length : index;
  };

  const finish = (commit: boolean) => {
    const current = drag;
    press.current = undefined;
    setDrag(undefined);
    if (!commit || current === undefined) return;
    const from = ids.indexOf(current.id);
    // Slots count the dragged pill; dropping beside it changes nothing.
    if (current.dropIndex === from || current.dropIndex === from + 1) return;
    const before = ids[current.dropIndex];
    if (before !== undefined) onMove(current.id, { before });
    else onMove(current.id, { after: ids.at(-1)! });
  };

  return {
    listRef,
    dragging: drag?.id,
    dropIndex: drag?.dropIndex,
    consumeClick: () => {
      const suppressed = suppressClick.current;
      suppressClick.current = false;
      return suppressed;
    },
    handlers: (id: string) => ({
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || !event.isPrimary) return;
        // A captured drag does not always end in a click, so a new press clears the suppression.
        suppressClick.current = false;
        if (event.target instanceof Element && event.target.closest(".kanban-label-option__delete"))
          return;
        press.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        const current = press.current;
        if (current === undefined || current.pointerId !== event.pointerId) return;
        if (drag === undefined) {
          const moved = Math.hypot(event.clientX - current.x, event.clientY - current.y);
          if (moved < LABEL_DRAG_THRESHOLD) return;
          // Captured only once dragging, so a plain press still clicks the toggle.
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        event.preventDefault();
        setDrag({ id: current.id, dropIndex: dropIndexAt(event.clientX, event.clientY) });
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        if (press.current?.pointerId !== event.pointerId) return;
        if (drag !== undefined) suppressClick.current = true;
        finish(true);
      },
      onPointerCancel: () => finish(false),
      onLostPointerCapture: () => {
        if (drag !== undefined) finish(false);
      },
    }),
  };
}

function AddDetailMenu({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <KanbanMenu
      label={label}
      className="kanban-pane-add"
      form
      trigger={
        <>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>{label}</span>
        </>
      }
    >
      {children}
    </KanbanMenu>
  );
}

function closeAddMenu(form: HTMLFormElement): void {
  const menu = form.closest<HTMLDetailsElement>("details");
  if (menu === null) return;
  menu.querySelector("summary")?.focus({ preventScroll: true });
  closeAnimatedMenu(menu);
}

function LabelEditor({
  template,
  board,
  cardId,
  card,
  editable,
  update,
  createId,
}: {
  readonly template: CardTemplate | undefined;
  readonly board: BoardCanvasRecord;
  readonly cardId: string;
  readonly card: BoardCard;
  readonly editable: boolean;
  readonly update: (change: BoardUpdate) => void;
  readonly createId: () => string;
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(BOARD_COLOR_PALETTE[4]);
  const [editingLabel, setEditingLabel] = useState<string>();
  const options = template?.builtins.labels?.options ?? [];
  const restrict = template?.builtins.labels?.restrict === true;
  const sameName = (left: string, right: string) =>
    left.trim().toLocaleLowerCase("en") === right.trim().toLocaleLowerCase("en");
  const labels = orderedBoardLabels(board).filter(
    ([id, label]) =>
      !restrict ||
      card.labels?.[id] === true ||
      options.some((option) => sameName(option.name, label.name)),
  );
  const visible = editable ? labels : labels.filter(([id]) => card.labels?.[id] === true);
  const reorder = useLabelReorder(
    visible.map(([id]) => id),
    (id, anchor) =>
      update((latest) => {
        // Resolved against the latest board, whose labels may include ones this card hides.
        const others = orderedBoardLabels(latest)
          .map(([labelId]) => labelId)
          .filter((labelId) => labelId !== id);
        const index =
          "before" in anchor ? others.indexOf(anchor.before) : others.indexOf(anchor.after) + 1;
        return index < 0 || ("after" in anchor && index === 0)
          ? latest
          : moveBoardLabel(latest, id, index);
      }),
  );
  // Template labels the board does not have yet are created when first chosen.
  const missing = editable
    ? options.filter((option) => boardLabelIdByName(board, option.name) === undefined)
    : [];
  const create = () => {
    const trimmed = name.trim().slice(0, BOARD_LABEL_NAME_MAX);
    if (trimmed.length === 0) return;
    const id = createId();
    update((latest) =>
      toggleBoardCardLabel(addBoardLabel(latest, id, { name: trimmed, color }), cardId, id),
    );
    setName("");
  };
  return (
    <div className="kanban-detail__labels">
      {visible.length > 0 && (
        <div className="kanban-detail__label-list" ref={reorder.listRef}>
          {visible.map(([id, label], index) => (
            <span
              key={id}
              className={`kanban-label-option${editable ? " is-draggable" : ""}${reorder.dragging === id ? " is-dragging" : ""}${reorder.dropIndex === index ? " is-drop-before" : ""}${reorder.dropIndex === visible.length && index === visible.length - 1 ? " is-drop-after" : ""}`}
              data-label-id={id}
              style={{ "--kanban-chip-color": label.color } as CSSProperties}
              {...(editable ? reorder.handlers(id) : {})}
              onContextMenu={
                editable
                  ? (event) => {
                      event.preventDefault();
                      setEditingLabel(id);
                    }
                  : undefined
              }
            >
              <button
                type="button"
                className="kanban-label-option__toggle"
                aria-pressed={card.labels?.[id] === true}
                disabled={!editable}
                title={
                  editable
                    ? "Drag to rearrange labels on this board; right-click to rename or recolor"
                    : undefined
                }
                onClick={() => {
                  if (reorder.consumeClick()) return;
                  update((latest) => toggleBoardCardLabel(latest, cardId, id));
                }}
              >
                <span className="kanban-chip__dot" aria-hidden="true" />
                <span>{label.name || "Label"}</span>
              </button>
              {editable && (
                <button
                  type="button"
                  className="kanban-label-option__delete"
                  aria-label={`Delete label ${label.name || "Label"} from the board`}
                  title="Delete this label from the board and every card"
                  onClick={() => update((latest) => deleteBoardLabel(latest, id))}
                >
                  ×
                </button>
              )}
              {editable && (
                <LabelEditMenu
                  label={label}
                  open={editingLabel === id}
                  onClose={() =>
                    setEditingLabel((current) => (current === id ? undefined : current))
                  }
                  onSave={(next) => update((latest) => updateBoardLabel(latest, id, next))}
                />
              )}
            </span>
          ))}
        </div>
      )}
      {missing.length > 0 && Object.keys(board.labels ?? {}).length < BOARD_LABEL_MAX && (
        <div className="kanban-detail__label-list">
          {missing.map((option) => (
            <span
              key={option.name}
              className="kanban-label-option"
              style={{ "--kanban-chip-color": option.color } as CSSProperties}
            >
              <button
                type="button"
                className="kanban-label-option__toggle"
                aria-pressed={false}
                title="Adds this template label to the board"
                onClick={() => {
                  const id = createId();
                  update((latest) =>
                    toggleBoardCardLabel(
                      addBoardLabel(latest, id, { name: option.name, color: option.color }),
                      cardId,
                      id,
                    ),
                  );
                }}
              >
                <span className="kanban-chip__dot" aria-hidden="true" />
                <span>{option.name}</span>
              </button>
            </span>
          ))}
        </div>
      )}
      {editable && !restrict && Object.keys(board.labels ?? {}).length < BOARD_LABEL_MAX && (
        <AddDetailMenu label="New label">
          <form
            className="kanban-detail__add-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim().length === 0) return;
              create();
              closeAddMenu(event.currentTarget);
            }}
          >
            <input
              type="text"
              className="kanban-input"
              aria-label="New label name"
              placeholder="Label name"
              maxLength={BOARD_LABEL_NAME_MAX}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <ColorChoices label="New label color" value={color} onChoose={setColor} />
            <button type="submit" className="kanban-button" disabled={name.trim().length === 0}>
              Add label
            </button>
          </form>
        </AddDetailMenu>
      )}
    </div>
  );
}

function ChecklistEditor({
  cardId,
  card,
  editable,
  update,
  createId,
}: {
  readonly cardId: string;
  readonly card: BoardCard;
  readonly editable: boolean;
  readonly update: (change: BoardUpdate) => void;
  readonly createId: () => string;
}) {
  const [draft, setDraft] = useState("");
  const items = orderedBoardChecklist(card);
  return (
    <div className="kanban-detail__checklist">
      <ul>
        {items.map(([id, item]) => (
          <li key={id} className={item.done ? "is-done" : undefined}>
            <input
              type="checkbox"
              aria-label={`Done: ${item.text || "Untitled item"}`}
              checked={item.done}
              disabled={!editable}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                update((latest) => updateBoardChecklistItem(latest, cardId, id, { done: checked }));
              }}
            />
            <CommittedInput
              label="Subtask"
              value={item.text}
              editable={editable}
              maxLength={BOARD_TEXT_MAX}
              onCommit={(text) =>
                update((latest) => updateBoardChecklistItem(latest, cardId, id, { text }))
              }
            />
            {editable && (
              <button
                type="button"
                className="kanban-detail__remove"
                aria-label={`Delete subtask ${item.text || "Untitled item"}`}
                title="Delete item"
                onClick={() => update((latest) => deleteBoardChecklistItem(latest, cardId, id))}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      {editable && (
        <AddDetailMenu label="Add subtask">
          <form
            className="kanban-detail__add-form"
            onSubmit={(event) => {
              event.preventDefault();
              const text = draft.trim();
              if (text.length === 0) return;
              const id = createId();
              update((latest) => addBoardChecklistItem(latest, cardId, id, text));
              setDraft("");
              closeAddMenu(event.currentTarget);
            }}
          >
            <input
              type="text"
              className="kanban-input"
              aria-label="New subtask"
              placeholder="Subtask name"
              maxLength={BOARD_TEXT_MAX}
              value={draft}
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
            <button type="submit" className="kanban-button" disabled={draft.trim().length === 0}>
              Add subtask
            </button>
          </form>
        </AddDetailMenu>
      )}
    </div>
  );
}

function ScoreControl({
  label,
  value,
  editable,
  onChange,
  allowed = BOARD_CARD_PRIORITIES,
  required = false,
}: {
  readonly label: "Priority" | "Effort";
  readonly value: string | number | undefined;
  readonly editable: boolean;
  readonly onChange: (value: BoardCardPriority | undefined) => void;
  readonly allowed?: readonly BoardCardPriority[] | undefined;
  readonly required?: boolean;
}) {
  const current = String(value ?? "");
  // A template can allow nonconsecutive scores, so slider positions index its valid choices.
  const scores = BOARD_CARD_PRIORITIES.filter(
    (score) => score === current || allowed.includes(score),
  );
  const canClear = !required || value === undefined;
  const options = canClear ? [undefined, ...scores] : scores;
  const position = options.findIndex((score) => (score ?? "") === current);
  const displayValue = value === undefined ? "Not set" : `${value} / 5`;
  return (
    <label className="kanban-score">
      <span className="kanban-score__label" title={label} aria-hidden="true">
        {label[0]}
      </span>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={displayValue}
        min={canClear ? 0 : 1}
        max={scores.length}
        step={1}
        value={position + (canClear ? 0 : 1)}
        disabled={!editable || options.length < 2}
        onChange={(event) =>
          onChange(options[event.currentTarget.valueAsNumber - (canClear ? 0 : 1)])
        }
      />
      <span className="kanban-score__value" aria-hidden="true">
        {value ?? "–"}
      </span>
    </label>
  );
}

function ColorChoices({
  label,
  value,
  disabled = false,
  onChoose,
}: {
  readonly label: string;
  readonly value: string | undefined;
  readonly disabled?: boolean;
  readonly onChoose: (color: string) => void;
}) {
  return (
    <div className="kanban-color-choices" role="group" aria-label={label}>
      {BOARD_COLOR_PALETTE.map((color) => (
        <button
          key={color}
          type="button"
          className="kanban-color-choice"
          aria-label={color}
          aria-pressed={value === color}
          title={color}
          disabled={disabled}
          style={{ "--kanban-chip-color": color } as CSSProperties}
          onClick={() => onChoose(color)}
        />
      ))}
    </div>
  );
}

/** A text input that commits its draft on Enter or blur and restores it on Escape. */
function CommittedInput({
  label,
  value,
  editable,
  type = "text",
  maxLength,
  placeholder,
  list,
  min = 0,
  max = 9999,
  onCommit,
}: {
  readonly label: string;
  readonly value: string;
  readonly editable: boolean;
  readonly type?: "text" | "number";
  readonly maxLength?: number;
  readonly placeholder?: string;
  readonly list?: string;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  // Remote or undo changes show up unless the field is being edited.
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [focused, value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      type={type}
      className="kanban-input"
      aria-label={label}
      disabled={!editable}
      value={draft}
      {...(type === "number" ? { min, max, step: "any" } : {})}
      {...(maxLength === undefined ? {} : { maxLength })}
      {...(placeholder === undefined ? {} : { placeholder })}
      {...(list === undefined ? {} : { list })}
      onFocus={() => setFocused(true)}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape" && draft !== value) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(value);
        }
      }}
    />
  );
}

/** Editor for one custom field of a templated card. */
function TemplateFieldEditor({
  field,
  value,
  editable,
  onChange,
}: {
  readonly field: CardTemplateField;
  readonly value: CardFieldValue | undefined;
  readonly editable: boolean;
  readonly onChange: (value: CardFieldValue | undefined) => void;
}): ReactNode {
  const options = field.options ?? [];
  switch (field.type) {
    case "single":
      return (
        <Dropdown
          className="kanban-dropdown"
          ariaLabel={field.name}
          disabled={!editable}
          value={typeof value === "string" ? value : ""}
          options={[
            { value: "", label: "None" },
            ...(typeof value === "string" && !options.some((option) => option.id === value)
              ? [{ value, label: "Removed option" }]
              : []),
            ...options.map((option) => ({
              value: option.id,
              label: option.name,
              swatch: option.color,
            })),
          ]}
          onChange={(next) => onChange(next || undefined)}
        />
      );
    case "multi": {
      const chosen = Array.isArray(value) ? (value as readonly string[]) : [];
      return (
        <div className="kanban-detail__label-list" role="group" aria-label={field.name}>
          {options.map((option) => {
            const pressed = chosen.includes(option.id);
            return (
              <span
                key={option.id}
                className="kanban-label-option"
                style={
                  option.color === undefined
                    ? undefined
                    : ({ "--kanban-chip-color": option.color } as CSSProperties)
                }
              >
                <button
                  type="button"
                  className="kanban-label-option__toggle"
                  aria-pressed={pressed}
                  disabled={!editable}
                  onClick={() =>
                    onChange(
                      pressed
                        ? chosen.filter((item) => item !== option.id)
                        : [...chosen, option.id],
                    )
                  }
                >
                  {option.color !== undefined && (
                    <span className="kanban-chip__dot" aria-hidden="true" />
                  )}
                  <span>{option.name}</span>
                </button>
              </span>
            );
          })}
        </div>
      );
    }
    case "text":
      return (
        <CommittedInput
          label={field.name}
          value={typeof value === "string" ? value : ""}
          editable={editable}
          maxLength={BOARD_TEXT_MAX}
          onCommit={(text) => onChange(text.trim().length > 0 ? text.trim() : undefined)}
        />
      );
    case "number":
      return (
        <CommittedInput
          label={field.name}
          type="number"
          value={typeof value === "number" ? String(value) : ""}
          editable={editable}
          min={field.min}
          max={field.max}
          onCommit={(text) => {
            const number = Number(text);
            onChange(text.trim().length > 0 && Number.isFinite(number) ? number : undefined);
          }}
        />
      );
  }
}
