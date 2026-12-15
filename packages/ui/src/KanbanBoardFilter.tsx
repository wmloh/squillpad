import {
  boardAssignees,
  boardFilterFields,
  isBoardFilterActive,
  orderedBoardLabels,
  type BoardCanvasRecord,
  type BoardDueWindow,
  type BoardFilter,
} from "@squillpad/core-model";
import { useId } from "react";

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
  const id = useId();
  const active = isBoardFilterActive(filter);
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
            className="kanban-input"
            placeholder="Title, notes, checklist…"
            value={filter.text}
            onChange={(event) => onChange({ ...filter, text: event.currentTarget.value })}
          />
        </label>
        <label className="kanban-filter__field" htmlFor={`${id}-label`}>
          <span>Label</span>
          <select
            id={`${id}-label`}
            className="kanban-input"
            value={filter.labelId ?? ""}
            disabled={labels.length === 0}
            onChange={(event) => set("labelId", event.currentTarget.value || undefined)}
          >
            <option value="">Any label</option>
            {labels.map(([labelId, label]) => (
              <option key={labelId} value={labelId}>
                {label.name || "Label"}
              </option>
            ))}
          </select>
        </label>
        <label className="kanban-filter__field" htmlFor={`${id}-assignee`}>
          <span>Assignee</span>
          <select
            id={`${id}-assignee`}
            className="kanban-input"
            value={
              filter.assignee === undefined
                ? ""
                : filter.assignee === null
                  ? UNASSIGNED
                  : filter.assignee
            }
            onChange={(event) => {
              const value = event.currentTarget.value;
              set("assignee", value === "" ? undefined : value === UNASSIGNED ? null : value);
            }}
          >
            <option value="">Anyone</option>
            <option value={UNASSIGNED}>Unassigned</option>
            {assignees.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="kanban-filter__field" htmlFor={`${id}-due`}>
          <span>Due</span>
          <select
            id={`${id}-due`}
            className="kanban-input"
            value={filter.due ?? ""}
            onChange={(event) =>
              set("due", (event.currentTarget.value || undefined) as BoardDueWindow | undefined)
            }
          >
            <option value="">Any time</option>
            {DUE_WINDOWS.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {fields.length > 0 && (
          <label className="kanban-filter__field" htmlFor={`${id}-field`}>
            <span>Field</span>
            <select
              id={`${id}-field`}
              className="kanban-input"
              value={fieldValue}
              onChange={(event) => {
                const [templateId, fieldId, optionId] = event.currentTarget.value.split("/");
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
            >
              <option value="">Any value</option>
              {fields.map(({ templateId, templateName, field }) => (
                <optgroup
                  key={`${templateId}/${field.id}`}
                  label={`${templateName}: ${field.name}`}
                >
                  {(field.options ?? []).map((option) => (
                    <option key={option.id} value={`${templateId}/${field.id}/${option.id}`}>
                      {option.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}
      </div>
      <button type="button" disabled={!active} onClick={() => onChange({ text: "" })}>
        Clear filter
      </button>
    </KanbanMenu>
  );
}
