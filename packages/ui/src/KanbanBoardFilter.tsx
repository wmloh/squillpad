import {
  BOARD_CARD_PRIORITIES,
  BOARD_TEXT_MAX,
  boardAssignees,
  boardFilterFields,
  isBoardFilterActive,
  orderedBoardLabels,
  type BoardCanvasRecord,
  type BoardDueWindow,
  type BoardFilter,
} from "@squillpad/core-model";
import { useId } from "react";

import { Dropdown } from "./Dropdown";
import { KanbanMenu } from "./KanbanMenu";

const DUE_WINDOWS: readonly (readonly [BoardDueWindow, string])[] = [
  ["overdue", "Overdue"],
  ["soon", "Overdue or due soon"],
  ["week", "Due within a week"],
  ["none", "No due date"],
];

/** Select value for cards without an assignee; real names are never empty. */
const UNASSIGNED = "\u0000unassigned";

/**
 * The board filter menu. Filtering only dims cards for this viewer, so it is offered on boards
 * that cannot be edited too.
 */
export function KanbanBoardFilter({
  board,
  filter,
  matches,
  onChange,
}: {
  readonly board: BoardCanvasRecord;
  readonly filter: BoardFilter;
  /** Matching cards out of all cards, shown while the filter is active. */
  readonly matches: { readonly shown: number; readonly total: number };
  readonly onChange: (filter: BoardFilter) => void;
}) {
  const active = isBoardFilterActive(filter);
  return (
    <KanbanMenu
      label="Filter cards"
      className={`kanban-filter${active ? " is-active" : ""}`}
      trigger={
        <>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 5h16l-6 7.5V19l-4 1.5v-8z" />
          </svg>
          <span>Filter</span>
          {active && (
            <span
              className="kanban-filter__count"
              aria-label={`${matches.shown} of ${matches.total} cards match`}
            >
              {matches.shown}/{matches.total}
            </span>
          )}
        </>
      }
    >
      <KanbanFilterFields board={board} filter={filter} onChange={onChange} />
      <button type="button" disabled={!active} onClick={() => onChange({ text: "" })}>
        Clear filter
      </button>
    </KanbanMenu>
  );
}

/** Shared filter controls for the canvas board menu and pinned Home board tabs. */
export function KanbanFilterFields({
  board,
  filter,
  onChange,
}: {
  readonly board: BoardCanvasRecord;
  readonly filter: BoardFilter;
  readonly onChange: (filter: BoardFilter) => void;
}) {
  const id = useId();
  const labels = orderedBoardLabels(board);
  const assignees = boardAssignees(board);
  const fields = boardFilterFields(board);
  const fieldValue =
    filter.field === undefined
      ? ""
      : `${filter.field.templateId}/${filter.field.fieldId}/${filter.field.optionId}`;
  const set = <Key extends keyof BoardFilter>(key: Key, value: BoardFilter[Key] | undefined) => {
    const { [key]: _previous, ...rest } = filter;
    onChange((value === undefined ? rest : { ...rest, [key]: value }) as BoardFilter);
  };
  return (
    <div
      className="kanban-filter__fields"
      onKeyDown={(event) => {
        // Typing in the filter must not reach canvas shortcuts; Escape still closes the menu.
        if (event.key !== "Escape") event.stopPropagation();
      }}
    >
      <label className="kanban-filter__field" htmlFor={`${id}-text`}>
        <span>Text</span>
        <input
          id={`${id}-text`}
          type="search"
          maxLength={BOARD_TEXT_MAX}
          className="kanban-input"
          placeholder="Title, description, subtasks…"
          value={filter.text}
          onChange={(event) => onChange({ ...filter, text: event.currentTarget.value })}
        />
      </label>
      <label className="kanban-filter__field" htmlFor={`${id}-label`}>
        <span>Label</span>
        <Dropdown
          id={`${id}-label`}
          className="kanban-dropdown"
          value={filter.labelId ?? ""}
          disabled={labels.length === 0}
          options={[
            { value: "", label: "Any label" },
            ...labels.map(([labelId, label]) => ({
              value: labelId,
              label: label.name || "Label",
            })),
          ]}
          onChange={(value) => set("labelId", value || undefined)}
        />
      </label>
      <label className="kanban-filter__field" htmlFor={`${id}-assignee`}>
        <span>Assignee</span>
        <Dropdown
          id={`${id}-assignee`}
          className="kanban-dropdown"
          value={
            filter.assignee === undefined
              ? ""
              : filter.assignee === null
                ? UNASSIGNED
                : filter.assignee
          }
          options={[
            { value: "", label: "Anyone" },
            { value: UNASSIGNED, label: "Unassigned" },
            ...assignees.map((name) => ({ value: name, label: name })),
          ]}
          onChange={(value) =>
            set("assignee", value === "" ? undefined : value === UNASSIGNED ? null : value)
          }
        />
      </label>
      <label className="kanban-filter__field" htmlFor={`${id}-due`}>
        <span>Due</span>
        <Dropdown<BoardDueWindow | "">
          id={`${id}-due`}
          className="kanban-dropdown"
          value={filter.due ?? ""}
          options={[
            { value: "", label: "Any time" },
            ...DUE_WINDOWS.map(([value, name]) => ({ value, label: name })),
          ]}
          onChange={(value) => set("due", value || undefined)}
        />
      </label>
      <label className="kanban-filter__field" htmlFor={`${id}-priority`}>
        <span>Priority</span>
        <Dropdown
          id={`${id}-priority`}
          className="kanban-dropdown"
          value={filter.priority ?? ""}
          options={[
            { value: "", label: "Any priority" },
            ...BOARD_CARD_PRIORITIES.map((value) => ({ value, label: value })),
          ]}
          onChange={(value) => set("priority", value || undefined)}
        />
      </label>
      <label className="kanban-filter__field" htmlFor={`${id}-effort`}>
        <span>Effort</span>
        <Dropdown
          id={`${id}-effort`}
          className="kanban-dropdown"
          value={filter.effort === undefined ? "" : String(filter.effort)}
          options={[
            { value: "", label: "Any effort" },
            ...BOARD_CARD_PRIORITIES.map((value) => ({ value, label: value })),
          ]}
          onChange={(value) => set("effort", value === "" ? undefined : Number(value))}
        />
      </label>
      {fields.length > 0 && (
        <label className="kanban-filter__field" htmlFor={`${id}-field`}>
          <span>Field</span>
          <Dropdown
            id={`${id}-field`}
            className="kanban-dropdown"
            value={fieldValue}
            options={[
              { value: "", label: "Any value" },
              ...fields.flatMap(({ templateId, templateName, field }) =>
                (field.options ?? []).map((option) => ({
                  value: `${templateId}/${field.id}/${option.id}`,
                  label: option.name,
                  group: `${templateName}: ${field.name}`,
                })),
              ),
            ]}
            onChange={(value) => {
              const [templateId, fieldId, optionId] = value.split("/");
              set(
                "field",
                templateId === undefined ||
                  templateId === "" ||
                  fieldId === undefined ||
                  optionId === undefined
                  ? undefined
                  : { templateId, fieldId, optionId },
              );
            }}
          />
        </label>
      )}
    </div>
  );
}
